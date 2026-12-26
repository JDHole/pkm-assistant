import type { RollingMessage, RollingWindow } from './RollingWindow.js';
import { t } from '../../../core/i18n/index.js';
import { derivedDisplayText } from './displayText.js';

// An edit belongs to one window and the exact original message, never its array index.
const pending = new WeakMap<RollingWindow, {
    message: RollingMessage; isCurrent(): boolean; cleanup(): void; onCancel?: () => void;
}>();
/** Zakończ edycję bez ruszania pola: poprawka poszła, straciła cel albo zostaje zwykłym szkicem. */
export function releaseMessageEdit(window: RollingWindow): void {
    pending.get(window)?.cleanup();
    pending.delete(window);
}
export function cancelMessageEdit(window: RollingWindow): void {
    const edit = pending.get(window);
    releaseMessageEdit(window);
    edit?.onCancel?.();
}
export function beginMessageEdit(window: RollingWindow, message: RollingMessage, input?: HTMLTextAreaElement, isCurrent = () => true, onCancel?: () => void): void {
    cancelMessageEdit(window);
    const row = input?.parentElement;
    const indicator = row?.parentElement?.createDiv({ cls: 'cs-message-edit-indicator', text: t('chat.msg.editing'), attr: { role: 'status' } });
    if (indicator) row?.parentElement?.insertBefore(indicator, row);
    const onInput = () => { if (!input?.value.trim()) cancelMessageEdit(window); };
    const onKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
            event.preventDefault();
            cancelMessageEdit(window);
        }
    };
    // Popup listeners run first and may consume Escape before the edit is cancelled.
    input?.addEventListener?.('input', onInput);
    input?.addEventListener?.('keydown', onKey);
    pending.set(window, { message, isCurrent, onCancel, cleanup() {
        indicator?.remove();
        input?.removeEventListener?.('input', onInput);
        input?.removeEventListener?.('keydown', onKey);
    } });
}
export function hasPendingMessageEdit(window: RollingWindow): boolean {
    const edit = pending.get(window);
    if (edit && (!edit.isCurrent() || !window.messages.includes(edit.message))) releaseMessageEdit(window);
    return pending.has(window);
}
export function editedMessageOf(window: RollingWindow): RollingMessage | undefined {
    return hasPendingMessageEdit(window) ? pending.get(window)?.message : undefined;
}
/** Edycja otwarta i nietknięta: w polu stoi treść starej wiadomości, a nie szkic usera. */
export function isUntouchedEdit(window: RollingWindow, text: string): boolean {
    const message = editedMessageOf(window);
    return !!message && isOriginalText(message, text);
}
export function isOriginalText(message: RollingMessage, text: string): boolean {
    return text === messageEditText(message, typeof message.content === 'string' ? message.content : '');
}
/** Detach a submitted edit from input/tab cancellation; commit only after slash dispatch. */
export function takeMessageEdit(window: RollingWindow): () => void {
    const message = takeMessageEditSubmission(window);
    return () => {
        if (!message) return;
        const index = window.messages.indexOf(message);
        if (index >= 0) window.removeMessages(index);
    };
}

/** Capture the message without mutating its window; send persists the edit before removal. */
export function takeMessageEditSubmission(window: RollingWindow): RollingMessage | undefined {
    const message = editedMessageOf(window);
    releaseMessageEdit(window);
    return message;
}

export function commitMessageEdit(window: RollingWindow): void {
    takeMessageEdit(window)();
}

/** Rozwinięta treść załączników/wzmianek bez źródła nie nadaje się do pola ani do projekcji rodzica. */
export function isExpandedUserContent(content: unknown): boolean {
    if (Array.isArray(content)) {
        const blocks: unknown[] = content;
        return blocks.some(block => !block || typeof block !== 'object' || !('type' in block) || block.type !== 'text');
    }
    if (typeof content !== 'string') return false;
    return /(?:^|\n)📎 [^\n]+\n```/.test(content)
        || /^(?:User wskazał następujące pliki\/foldery|User pointed to the following files\/folders)/.test(content);
}

/** Legacy plain text stays editable. Only evidence of expanded attachments needs an empty draft. */
export function messageEditText(message: RollingMessage, originalContent: string): string {
    if (typeof message.displayText === 'string') return message.displayText;
    if (typeof message.parentConversationText === 'string') return message.parentConversationText;
    const content = message.content;
    const blocks = Array.isArray(content) ? content : [];
    const text = typeof content === 'string' ? content : blocks.filter(b => b.type === 'text').map(b => b.text || '').join('\n');
    const derived = derivedDisplayText(text);
    if (derived !== undefined) return derived;
    const expanded = !!message.userAttachments?.length || !!message.userMentions?.length
        || isExpandedUserContent(content);
    return expanded ? '' : originalContent;
}
