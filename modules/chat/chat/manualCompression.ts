/** Skracanie rozmowy na prośbę: ta sama droga dla okienka kontekstu, komendy `/compress` i menu telefonu. */
import { Notice } from 'obsidian';
import { confirmModal } from '../../ui-components/index.js';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import { formatTokens } from './contextUsage.js';
import { askCloudConsent, compressionNeedsConsent } from './modelGate.js';
import type { ChatViewLike } from './chatViewShape.js';

const running = new WeakSet<ChatViewLike['rollingWindow']>();
const NOTICE_MS = 8000;

export function isCompressing(view: ChatViewLike): boolean {
    return running.has(view.rollingWindow);
}

/**
 * Streszcza starsze wiadomości niezależnie od progu, po jednym potwierdzeniu, i mówi, z ilu na ile.
 * @returns `false`, gdy skracanie nie ruszyło (nic do skrócenia, już trwa albo user się rozmyślił)
 */
export async function runManualCompression(view: ChatViewLike): Promise<boolean> {
    const window = view.rollingWindow;
    if (running.has(window)) return false;
    if (window.summarizableCount <= 0) {
        new Notice(t('chat.compress.nothing'), NOTICE_MS);
        return false;
    }
    if (!await confirmModal(view.app, {
        title: t('chat.compress.confirm_title'),
        message: t('chat.compress.confirm_body', { count: window.summarizableCount }),
        confirmText: t('chat.compress.confirm_action'),
    })) return false;
    if (view.rollingWindow === window && compressionNeedsConsent(view) && !await askCloudConsent(view)) return false;
    // Okno potwierdzenia nie blokuje zakładek: zgoda dotyczyła tamtej rozmowy.
    if (view.rollingWindow !== window || running.has(window)) return false;

    const visible = () => view.rollingWindow === window;
    const before = window.getCurrentTokenCount();
    running.add(window);
    view._refreshComposer?.();
    view.showTypingIndicator?.(t('chat.compress.working'));
    try {
        window.sessionPath = view.chatTabs?.find(tab => tab.isActive)?.sessionPath || '';
        const result = await window.performTwoPhaseCompression(false, true);
        const sizes = { before: formatTokens(before), after: formatTokens(window.getCurrentTokenCount()) };
        const shorter = window.getCurrentTokenCount() < before;
        const outcome = result.summaryFailed ? (result.trimmed > 0 && shorter ? 'only_tools' : 'failed') : shorter ? 'done' : 'not_shorter';
        new Notice(t(`chat.compress.${outcome}`, sizes), NOTICE_MS);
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
