/** Kopiowanie i ponowienie odpowiedzi: wspólne dla dymka agenta i dla odpowiedzi przerwanej, która ma tylko kafelek. */
import { UiIcons, setSvg } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { readPartialReceipt } from '../../memory/index.js';
import type { ChatViewLike } from './chatViewShape.js';
import type { MachineView } from './machineMessage.js';
import { renderMachineTile } from './machineTile.js';
import type { RollingMessage } from './RollingWindow.js';

export function addCopyButton(row: HTMLElement, text: string): void {
    const button = row.createEl('button', { cls: 'cs-message__meta-btn cs-message__copy' });
    setSvg(button, UiIcons.copy(12));
    button.setAttribute('aria-label', t('chat.msg.copy'));
    button.onclick = async (e: MouseEvent) => {
        e.stopPropagation();
        await navigator.clipboard.writeText(text);
        setSvg(button, UiIcons.check(12));
        window.setTimeout(() => { setSvg(button, UiIcons.copy(12)); }, 2000);
    };
}

export function addRegenerateButton(view: ChatViewLike, row: HTMLElement): void {
    const button = row.createEl('button', { cls: 'cs-message__meta-btn cs-message__regenerate' });
    setSvg(button, UiIcons.refresh(12));
    button.setAttribute('aria-label', t('chat.msg.regenerate'));
    button.onclick = (e: MouseEvent) => { e.stopPropagation(); void view.regenerateLastResponse(); };
}

/** Po nowym pytaniu guziki przy starszych odpowiedziach ponowiłyby to nowe. */
export function dropRegenerateButtons(list: HTMLElement): void {
    for (const button of Array.from(list.querySelectorAll?.('.cs-message__regenerate') ?? [])) button.remove();
}

/** Kafelek przerwanej odpowiedzi z guzikami. `tile` ma swoją treść, a kopiuje się sam tekst agenta. */
export function renderPartialAnswer(view: ChatViewLike, container: HTMLElement, receipt: RollingMessage, tile: MachineView): Promise<void> {
    container.empty();
    const drawn = renderMachineTile(container, view.plugin, tile); // bez akcji „Otwórz" kafelek stoi od razu, więc guziki są pod nim
    const { answer, closesWithAnswer } = (typeof receipt.content === 'string' ? readPartialReceipt(receipt.content) : null) ?? { answer: null, closesWithAnswer: false };
    // Bez tekstu agenta zostają odpowiedzi narzędzi; po samym Stopie nie ma czego kopiować.
    const text = answer ?? (tile.summary ? tile.details : null);
    const messages = view.rollingWindow.messages;
    const last = !closesWithAnswer && !messages.slice(messages.indexOf(receipt) + 1).some(message => message.role === 'user' || message.role === 'assistant');
    if (text || last) {
        const row = container.createDiv({ cls: 'cs-message__meta' });
        if (text) addCopyButton(row, text);
        if (last) addRegenerateButton(view, row);
    }
    return drawn;
}
