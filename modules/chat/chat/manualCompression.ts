/** Skracanie rozmowy na prośbę: ta sama droga dla okienka kontekstu, komendy `/compress` i menu telefonu. */
import { Notice } from 'obsidian';
import { confirmModal } from '../../ui-components/index.js';
import { countTokens } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import { formatTokenChange } from './contextUsage.js';
import { compressWithConsent } from './modelGate.js';
import type { ChatViewLike } from './chatViewShape.js';
import { refuseWithoutAgent } from './agentChanges.js';
import type { RollingMessage } from './RollingWindow.js';

const running = new WeakSet<ChatViewLike['rollingWindow']>();
const NOTICE_MS = 8000;

export function isCompressing(view: ChatViewLike): boolean {
    return running.has(view.rollingWindow);
}

/** Ile zajmują wskazane wiadomości razem ze streszczeniem tych, które już zastąpiło. */
function occupied(window: ChatViewLike['rollingWindow'], covered: ReadonlySet<RollingMessage>): number {
    const messages = window.getBreakdown().items.messages
        .reduce((sum, item) => sum + (covered.has(window.messages[item.index]) ? item.tokens : 0), 0);
    return messages + countTokens(window.systemPrompt) - countTokens(window.baseSystemPrompt);
}

/**
 * Streszcza starsze wiadomości niezależnie od progu, po jednym potwierdzeniu, i mówi, z ilu na ile.
 * @returns `false`, gdy skracanie nie ruszyło (nic do skrócenia, już trwa albo user się rozmyślił)
 */
export async function runManualCompression(view: ChatViewLike): Promise<boolean> {
    const window = view.rollingWindow;
    if (running.has(window) || refuseWithoutAgent(view)) return false;
    if (window.summarizableCount <= 0) {
        new Notice(t('chat.compress.nothing'), NOTICE_MS);
        return false;
    }
    if (!await confirmModal(view.app, {
        title: t('chat.compress.confirm_title'),
        message: t('chat.compress.confirm_body', { count: window.summarizableCount }),
        confirmText: t('chat.compress.confirm_action'),
    })) return false;
    // Okno potwierdzenia nie blokuje zakładek: zgoda dotyczyła tamtej rozmowy.
    if (view.rollingWindow !== window || running.has(window)) return false;

    const visible = () => view.rollingWindow === window;
    // W trakcie user może wysłać następną wiadomość, a z nią przyjdą instrukcje; to nie wynik skracania.
    const covered = new Set(window.messages);
    const total = window.getCurrentTokenCount(), before = occupied(window, covered);
    running.add(window);
    view._refreshComposer?.();
    view.showTypingIndicator?.(t('chat.compress.working'));
    try {
        window.sessionPath = view.chatTabs?.find(tab => tab.isActive)?.sessionPath || '';
        const result = await compressWithConsent(view, () => window.performTwoPhaseCompression(false, true));
        if (!result) return false;
        const after = total - before + occupied(window, covered), shorter = after < total;
        const unfinished = result.interrupted ? 'interrupted' : 'failed';
        const outcome = result.summaryFailed ? (result.trimmed > 0 && shorter ? `${unfinished}_only_tools` : unfinished) : shorter ? 'done' : 'not_shorter';
        new Notice(t(`chat.compress.${outcome}`, formatTokenChange(total, after)), NOTICE_MS);
    } catch (error) {
        log.error('Chat', 'Manual compression failed:', error);
        new Notice(t('chat.compress.failed'), NOTICE_MS);
    } finally {
        running.delete(window);
        if (visible()) {
            view.hideTypingIndicator?.();
            view.updateTokenCounter();
        }
    }
    return true;
}
