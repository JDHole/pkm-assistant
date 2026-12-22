/**
 * Kto pisał: mała nazwa modelu nad odpowiedzią i kreska „od teraz: X" w miejscu zmiany.
 * Obie wynikają z autorów zapisanych przy odpowiedziach i z bieżącego wyboru, więc po ponownym
 * otwarciu rozmowy wychodzą te same co na żywo.
 */
import { Platform } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import type { MessageAuthor } from '../../models/index.js';
import { describeCurrentModel, getMessageModel, modelFullName, shortModelName } from './modelChoice.js';
import type { ChatViewLike } from './chatViewShape.js';
import type { RollingMessage } from './RollingWindow.js';

type Messages = readonly Pick<RollingMessage, 'role' | 'writtenBy'>[];

/** Stare zapisy znają tylko nazwę modelu, bez dostawcy. */
function sameAuthor(a: MessageAuthor, b: MessageAuthor): boolean {
    return a.model === b.model && (!a.platform || !b.platform || a.platform === b.platform);
}

function previousAuthor(messages: Messages, before: number): MessageAuthor | null {
    for (let i = before - 1; i >= 0; i--) {
        const author = getMessageModel(messages[i]);
        if (author) return author;
    }
    return null;
}

/** Indeks wiadomości, PRZED którą stoi kreska, i nowy model. */
export function modelChanges(messages: Messages): Map<number, MessageAuthor> {
    const changes = new Map<number, MessageAuthor>();
    let previous: MessageAuthor | null = null, question = -1;
    messages.forEach((message, index) => {
        if (message.role === 'user') question = index;
        const author = getMessageModel(message);
        if (!author) return;
        if (previous && !sameAuthor(previous, author)) changes.set(question >= 0 ? question : index, author);
        previous = author;
        question = -1;
    });
    return changes;
}

/** Telefon pokazuje model tylko tam, gdzie dotąd: przy „Modelach tego urządzenia". */
function labelsEnabled(view: ChatViewLike): boolean {
    return !Platform.isPhone || view.env?.settings?.pkmAssistant?.useDeviceModels === true;
}

/** Ostatni podpis na ekranie. Wspólny dla historii i strumienia, więc powrót w trakcie odpowiedzi go nie dubluje. */
const lastLabels = new WeakMap<ChatViewLike, { window: unknown; question: number; author: MessageAuthor }>();

/**
 * Podpis stoi raz na odpowiedź: kolejne kroki narzędzi tego samego modelu go nie powtarzają.
 * @param index - miejsce odpowiedzi w oknie; strumień podaje koniec rozmowy
 */
export function renderModelLabel(view: ChatViewLike, container: HTMLElement, index: number, author: MessageAuthor | null | undefined): void {
    if (!author?.model || !labelsEnabled(view)) return;
    const window = view.rollingWindow;
    let question = index - 1;
    while (question >= 0 && window.messages[question].role !== 'user') question--;
    const last = lastLabels.get(view);
    if (last && last.window === window && last.question === question && sameAuthor(last.author, author)) return;
    lastLabels.set(view, { window, question, author });
    container.createDiv({
        cls: 'cs-model-label', text: shortModelName(author.model),
        attr: { title: author.platform ? modelFullName({ platform: author.platform, model: author.model }) : author.model },
    });
}

function renderModelChange(view: ChatViewLike, model: MessageAuthor): HTMLElement {
    const line = view.messages_container.createDiv({ cls: 'cs-model-change', attr: { role: 'separator' } });
    line.style.setProperty('--cs-agent-color-rgb', view._getAgentRgb());
    line.createSpan({ text: t('chat.model_choice.from_now', { model: shortModelName(model.model) }) });
    return line;
}

/** Kreska, po której nie padła jeszcze żadna wiadomość: kolejna zmiana ją zastępuje albo cofa. */
const pendingLines = new WeakMap<ChatViewLike, { el: HTMLElement; window: unknown; count: number }>();

/** Zmiany do narysowania razem z historią; ostatnią (bieżącą) stawia {@link syncPendingModelChange}. */
export function historyModelChanges(view: ChatViewLike): (index: number) => void {
    pendingLines.delete(view);
    lastLabels.delete(view);
    if (Platform.isPhone) return () => {};
    const changes = modelChanges(view.rollingWindow.messages);
    return index => {
        const change = changes.get(index);
        if (change) renderModelChange(view, change);
    };
}

/** Na żywo: kreska na końcu rozmowy, gdy następna wiadomość pójdzie innym modelem niż ostatnia odpowiedź. */
export function syncPendingModelChange(view: ChatViewLike): void {
    // W trakcie odpowiedzi kreska wpadłaby w jej środek; `set_generating(false)` woła to ponownie.
    if (Platform.isPhone || view.is_generating || !view.messages_container) return;
    const { messages } = view.rollingWindow;
    const shown = pendingLines.get(view);
    if (shown?.window === view.rollingWindow && shown.count === messages.length) shown.el.remove();
    pendingLines.delete(view);
    const last = previousAuthor(messages, messages.length), current = last && describeCurrentModel(view);
    if (!last || !current || sameAuthor(last, current)) return;
    pendingLines.set(view, { el: renderModelChange(view, current), window: view.rollingWindow, count: messages.length });
}
