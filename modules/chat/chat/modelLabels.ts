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

/** Zapowiedź „od teraz: X": wybrany model jeszcze nic tu nie napisał. Najwyżej jedna na widok. */
const pendingLines = new WeakMap<ChatViewLike, { el: HTMLElement; window: unknown; model: MessageAuthor }>();
/** Za którym elementem zaczyna się pytanie bez odpowiedzi: tam staje kreska, gdy odpowie na nie nowy model. */
const openQuestions = new WeakMap<ChatViewLike, { window: unknown; after: Element | null }>();

/** Nie są częścią rozmowy: linię łączącą kafelki czat co chwilę zdejmuje i stawia na końcu od nowa. */
const PASSING = ['cs-connector-line', 'cs-typing', 'cs-selection-menu'];

/** Ostatni element rozmowy na liście albo ostatni przed podanym. */
function lastElement({ children }: HTMLElement, before?: Element): Element | null {
    let i = children.length - 1;
    if (before) i = Array.from(children).indexOf(before) - 1;
    while (i >= 0 && PASSING.some(cls => children[i].classList.contains(cls))) i--;
    return children[i] ?? null;
}

/** Wołać tuż przed narysowaniem wiadomości z roli `user`. */
export function markQuestion(view: ChatViewLike): void {
    if (Platform.isPhone || !view.messages_container) return;
    openQuestions.set(view, { window: view.rollingWindow, after: lastElement(view.messages_container) });
}

/** Kto napisał ostatnią odpowiedź na ekranie. Przerwanej w połowie nie ma w oknie rozmowy, a user ją widzi. */
function lastShownAuthor(view: ChatViewLike): MessageAuthor | null {
    const shown = lastLabels.get(view), { messages } = view.rollingWindow;
    return shown?.window === view.rollingWindow ? shown.author : previousAuthor(messages, messages.length);
}

function dropPending(view: ChatViewLike): void {
    const pending = pendingLines.get(view), question = openQuestions.get(view);
    if (!pending) return;
    if (question?.after === pending.el) question.after = lastElement(view.messages_container, pending.el);
    pending.el.remove();
    pendingLines.delete(view);
}

/**
 * Model zaczął odpowiadać: podpis nad odpowiedzią, a jeśli to inny model niż przed nią, także kreska przed
 * pytaniem, na które odpowiada. Zapowiedź staje się wtedy kreską na stałe.
 */
export function renderAnswerLabel(view: ChatViewLike, container: HTMLElement, author: MessageAuthor): void {
    if (!Platform.isPhone && author.model) {
        const question = openQuestions.get(view), last = lastShownAuthor(view);
        dropPending(view);
        if (last && !sameAuthor(last, author)) {
            const after = question?.window === view.rollingWindow ? question.after : lastElement(view.messages_container, container);
            const line = renderModelChange(view, author);
            view.messages_container.insertBefore(line, after ? after.nextSibling : view.messages_container.firstChild);
        }
        openQuestions.delete(view);
    }
    renderModelLabel(view, container, view.rollingWindow.messages.length, author);
}

/** Zmiany do narysowania razem z historią; ostatnią (bieżącą) stawia {@link syncPendingModelChange}. */
export function historyModelChanges(view: ChatViewLike): (index: number) => void {
    pendingLines.delete(view);
    openQuestions.delete(view);
    lastLabels.delete(view);
    if (Platform.isPhone) return () => {};
    const { messages } = view.rollingWindow;
    const changes = modelChanges(messages);
    return index => {
        const change = changes.get(index);
        if (change) renderModelChange(view, change);
        const { role } = messages[index];
        if (role === 'user') markQuestion(view);
        else if (role === 'assistant') openQuestions.delete(view);
    };
}

/** Na żywo: jedna zapowiedź na końcu rozmowy, gdy następna wiadomość pójdzie innym modelem niż ostatnia odpowiedź. */
export function syncPendingModelChange(view: ChatViewLike): void {
    // W trakcie odpowiedzi wpadłaby w jej środek; `set_generating(false)` woła to ponownie.
    if (Platform.isPhone || view.is_generating || !view.messages_container) return;
    const last = lastShownAuthor(view), current = last && describeCurrentModel(view);
    const wanted = last && current && !sameAuthor(last, current) ? current : null;
    const shown = pendingLines.get(view);
    if (shown && wanted && shown.window === view.rollingWindow && sameAuthor(shown.model, wanted)
        && lastElement(view.messages_container) === shown.el) return;
    dropPending(view);
    if (wanted) pendingLines.set(view, { el: renderModelChange(view, wanted), window: view.rollingWindow, model: { platform: wanted.platform, model: wanted.model } });
}
