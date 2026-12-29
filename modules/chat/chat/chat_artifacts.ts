/**
 * @module chat_artifacts
 * Wiadomości, które wtyczka wysyła po kliknięciu usera spoza pola (`sendPluginMessage`), i guzik propozycji delegacji.
 *
 * Artefakty mają własne UI (zakładka panelu agenta + lista pod plusem + chip aktywnego
 * artefaktu), a `todo` - live-widok nad inputem (`_renderTodoPanel`). Ten moduł trzyma tylko
 * przycisk propozycji delegacji (nie-artefaktowy, wołany z `chat_streaming._pendingDelegation`).
 */
import { t, tm } from '../../../core/i18n/index.js';
import { AccessGuard, MACHINE_MESSAGE_META, machineMeta } from '../../../core/index.js';
import { isArchiving } from '../archiveLock.js';
import { queueChatMessage, queuedMessages } from './queuedMessage.js';
import { reportUnsent } from './unsentMachine.js';
import { conversationAgent, goneAgentName } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';
// Receiver mixina = ZŁOŻONY widok (`ChatViewLike`: klasa + osiem paczek mixinów).
// interfejs). Cykl typów chat_view ↔ mixin jest legalny i znika w buildzie (`import type`).
import type { ChatViewLike } from './chatViewShape.js';

/** Propozycja delegacji z wyniku narzędzia `agent_delegate` (czyta ją `chat_streaming`). */
export type DelegationProposal = {
    reason?: string;
    to_name: string;
    /** Nazwa agenta-adresata — jedzie wprost do `handleAgentChange`. */
    to_agent: string;
    context_summary?: string;
};

/**
 * Wiadomość z pominięciem pola: szkic, załączniki i wzmianki usera zostają nietknięte i nie jadą razem z nią. Idzie
 * drogą kolejki rozmowy, więc w trakcie odpowiedzi czeka, pyta o zgodę i mówi o porażce.
 */
export async function sendPastInput(view: ChatViewLike, text: string, meta: Record<string, unknown>,
    parts?: Parameters<typeof queueChatMessage>[3]): Promise<void> {
    const conversation = view.rollingWindow;
    const mustFollow = queuedMessages(conversation).length > 0;
    const entry = queueChatMessage(conversation, text, meta, parts);
    view._showQueuedIndicator();
    // Starsze wiadomości tej rozmowy idą pierwsze; ich dren zabierze po nich i tę.
    if (!mustFollow) await view.send_message({ meta: entry.meta, queued: { ...entry, entries: [entry] } });
}

/** Czy ta rozmowa przyjmie teraz tekst wtyczki. Kolejka archiwizowanego okna już nie ruszy, a usunięty agent nie odpowie. */
export function acceptsPluginMessage(this: ChatViewLike): boolean {
    return !goneAgentName(this) && !isArchiving(this.rollingWindow);
}

/**
 * Tekst wtyczki (guzik w notatce, przypięty artefakt, komentarz z notatki, delegacja). `injectedText` jest dla wyników
 * subów, które na zajętej rozmowie przepadają po cichu, bo czekają we własnej kolejce.
 */
export async function sendPluginMessage(this: ChatViewLike, text: string, meta?: Record<string, unknown>): Promise<void> {
    const content = text.trim();
    if (!content) return;
    const stamp = machineMeta({ ...meta });
    if (!acceptsPluginMessage.call(this)) {
        reportUnsent(this, [{ text: content, meta: stamp }]);
        return;
    }
    const rawPath = this.env?.settings?.pkmAssistant?.enableOczko !== false
        ? this.app?.workspace?.getActiveFile?.()?.path ?? null
        : null;
    const openNotePath = rawPath && !AccessGuard.isNoGoFor(conversationAgent<Agent>(this), rawPath) ? rawPath : null;
    await sendPastInput(this, content, stamp, { capturedContext: { sentAt: new Date(), openNotePath } });
}

export function _renderDelegationButton(
    this: ChatViewLike,
    container: HTMLElement,
    data: DelegationProposal,
): void {
    const div = container.createDiv({ cls: 'pkm-delegation-proposal' });
    div.createEl('p', {
        text: data.reason || t('chat.artifact.delegation_proposal', { agent: data.to_name }),
        cls: 'pkm-delegation-reason'
    });
    const btn = div.createEl('button', {
        text: t('chat.artifact.go_to_agent', { agent: data.to_name }),
        cls: 'pkm-delegation-btn'
    });
    btn.addEventListener('click', () => {
        void (async () => {
            btn.disabled = true;
            btn.textContent = t('chat.artifact.switching');
            if (this.rollingWindow.messages.length > 0) {
                await this.handleSaveSession();
            }
            await this.handleAgentChange(data.to_agent);
            const switched = !!this.plugin.agentManager?.getActiveAgent();
            if (!switched) return;

            const delegationMsg = data.context_summary || data.reason || tm('chat.artifact.delegation_from');
            const displayMsg = data.context_summary || data.reason || t('chat.artifact.delegation_from');
            // `context_summary` pisze MODEL - ta wysyłka jest maszynowa, choć klika ją user. Bez
            // tego znacznika marker `@@skill:` z tekstu modelu wjeżdżałby do promptu systemowego
            // nowego agenta z ramką „użytkownik uruchomił skill".
            await this.sendPluginMessage(
                tm('chat.artifact.delegation_msg', { message: delegationMsg, artifacts: '' }),
                { ...MACHINE_MESSAGE_META, displayText: t('chat.artifact.delegation_msg', { message: displayMsg, artifacts: '' }) },
            );
        })();
    });
}
