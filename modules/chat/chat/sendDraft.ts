import type { AttachmentManager, MentionAutocomplete } from '../../ui-components/index.js';
import type { ChatViewLike } from './chatViewShape.js';
import type { FrozenTurnOwner } from './turnOwner.js';
import type { RollingMessage, RollingWindow } from './RollingWindow.js';
import { beginMessageEdit, isUntouchedEdit } from './messageEdit.js';

type SubmittedDraft = {
    text: string;
    attachments: ReturnType<AttachmentManager['snapshotAttachments']>;
    mentions: ReturnType<MentionAutocomplete['getMentions']>;
    editedMessage: RollingMessage | undefined;
};
const waiting = new WeakMap<RollingWindow, SubmittedDraft[]>();

/** A failed/background submission belongs to its window, never the currently selected input. */
export function recoverSendDraft(view: ChatViewLike, owner: Pick<FrozenTurnOwner, 'rollingWindow' | 'tab'>, draft: SubmittedDraft): void {
    const window = owner.rollingWindow;
    if (!window) return;
    waiting.set(window, [...(waiting.get(window) ?? []), draft]);
    if (view.rollingWindow === window && (!owner.tab || owner.tab.isActive)) restoreSendDraft(view);
}

/**
 * Zejście z zakładki: pole, załączniki i wzmianki `@` czekają na powrót do SWOJEJ rozmowy, a pole
 * następnej zakładki zaczyna się puste. Wraca tą samą drogą co nieudana wysyłka (`restoreSendDraft`).
 *
 * @param window - rozmowa, która zostaje otwarta; `null` = zakładkę właśnie zamknięto, więc jej tekst
 *   idzie do historii pola (strzałka w górę), zamiast przepaść albo wejść do cudzej rozmowy
 */
export function stashDraft(view: ChatViewLike, window: RollingWindow | null): void {
    const text = view.input_area?.value ?? '';
    const attachments = view.attachmentManager?.snapshotAttachments?.() ?? [];
    const mentions = view.mentionAutocomplete?.getMentions?.() ?? [];
    // Przełączenie porzuca edycję, a nietknięta kopia starej wiadomości nie jest szkicem.
    if (!isUntouchedEdit(view.rollingWindow, text)) {
        if (!window && text.trim()) view.inputHistory?.push(text);
        else if (window && (text.trim() || attachments.length || mentions.length)) {
            waiting.set(window, [...(waiting.get(window) ?? []), { text, attachments, mentions, editedMessage: undefined }]);
        }
    }
    if (text) {
        view.input_area.value = '';
        view.historyIndex = -1;
    }
    if (attachments.length) view.attachmentManager!.clear();
    if (mentions.length) view.mentionAutocomplete!.clear();
    view.handleInputResize?.();
}

/** Rozmowa w tle dostała nowe okno (nowy chat, archiwizacja): szkic należy do zakładki i idzie za nią. */
export function moveDraft(from: RollingWindow, to: RollingWindow): void {
    const drafts = waiting.get(from);
    if (!drafts) return;
    waiting.delete(from);
    waiting.set(to, [...(waiting.get(to) ?? []), ...drafts]);
}

/** Zakładka zamknięta w tle: jej tekst idzie do historii pola, tak jak przy zamknięciu widocznej. */
export function retireDraft(view: ChatViewLike, window: RollingWindow): void {
    for (const { text } of waiting.get(window) ?? []) if (text.trim()) view.inputHistory?.push(text);
    waiting.delete(window);
}

/** Called on recovery and when the owning tab becomes visible again. Preserve a newer draft too. */
export function restoreSendDraft(view: ChatViewLike): void {
    const window = view.rollingWindow;
    const drafts = waiting.get(window);
    if (!drafts) return;
    waiting.delete(window);
    for (const draft of drafts) {
        const current = view.input_area.value;
        view.input_area.value = current && current !== draft.text ? `${draft.text}\n\n${current}` : draft.text;
        view.attachmentManager?.restoreAttachments([...draft.attachments, ...(view.attachmentManager.snapshotAttachments() ?? [])]);
        view.mentionAutocomplete?.restoreMentions([...draft.mentions, ...view.mentionAutocomplete.getMentions()]);
        if (draft.editedMessage && window.messages.includes(draft.editedMessage)) {
            beginMessageEdit(window, draft.editedMessage, view.input_area, () => view.rollingWindow === window);
        }
    }
    view.handleInputResize?.();
}
