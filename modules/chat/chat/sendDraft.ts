import { Notice } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import type { AttachmentManager, MentionAutocomplete } from '../../ui-components/index.js';
import type { ChatTab, ChatViewLike } from './chatViewShape.js';
import { _tabKey } from './chat_tabs.js';
import type { FrozenTurnOwner } from './turnOwner.js';
import type { RollingMessage, RollingWindow } from './RollingWindow.js';
import { beginMessageEdit, isUntouchedEdit } from './messageEdit.js';

/** Rozmowa, do której należy coś, co dopiero powstaje: wczytywany plik, dyktowanie. */
export interface DraftOwner {
    tab: ChatTab | null;
    window: RollingWindow;
}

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

/** Szkice zamkniętych zakładek, po ścieżce rozmowy: wracają, gdy user otworzy ją z profilu agenta. */
const closed = new WeakMap<ChatViewLike, Map<string, SubmittedDraft>>();

/** Pole zamykanej zakładki, razem z kolejką, którą właśnie oddał Stop. Samo pole czyści `stashDraft`. */
export function parkDraft(view: ChatViewLike, path: string): void {
    const text = view.input_area?.value ?? '';
    const attachments = view.attachmentManager?.snapshotAttachments?.() ?? [];
    const mentions = view.mentionAutocomplete?.getMentions?.() ?? [];
    if (!text.trim() && !attachments.length || isUntouchedEdit(view.rollingWindow, text)) return;
    const drafts = closed.get(view) ?? new Map<string, SubmittedDraft>();
    closed.set(view, drafts.set(path, { text, attachments, mentions, editedMessage: undefined }));
}

export function unparkDraft(view: ChatViewLike, path: string, window: RollingWindow): void {
    const draft = closed.get(view)?.get(path);
    if (!draft) return;
    closed.get(view)!.delete(path);
    waiting.set(window, [draft]);
}

/** Rozmowa w tle dostała nowe okno (nowy chat, archiwizacja): szkic należy do zakładki i idzie za nią. */
export function moveDraft(from: RollingWindow, to: RollingWindow): void {
    const drafts = waiting.get(from);
    if (!drafts) return;
    waiting.delete(from);
    waiting.set(to, [...(waiting.get(to) ?? []), ...drafts]);
}

export function captureDraftOwner(view: ChatViewLike): DraftOwner {
    return { tab: view.chatTabs?.find(tab => tab.isActive) ?? null, window: view.rollingWindow };
}

/**
 * Dopisz gotowy tekst albo plik do szkicu rozmowy, w której się zaczął. Szkic należy do zakładki, więc po
 * nowym czacie lub archiwizacji trafia do jej nowej rozmowy.
 *
 * @returns `false` = ta rozmowa jest na wierzchu i wołacz sam dopisuje do pola
 */
export function addToStoredDraft(view: ChatViewLike, { tab, window: started }: DraftOwner, part: { text?: string; attachment?: SubmittedDraft['attachments'][number] }): boolean {
    const open = tab ? view.chatTabs.includes(tab) : view.rollingWindow === started;
    if (open && (!tab || tab.isActive)) return false;
    const window = open && tab ? view._agentStates.get(_tabKey(tab))?.rollingWindow : undefined;
    if (!window) {
        // Zakładki już nie ma. Tekst da się jeszcze oddać strzałką w górę, plik wraca do użytkownika tylko z dysku.
        if (part.text) view.inputHistory?.push(part.text);
        return true;
    }
    const drafts = waiting.get(window) ?? [];
    const last = drafts.at(-1) ?? { text: '', attachments: [], mentions: [], editedMessage: undefined };
    waiting.set(window, [...drafts.slice(0, -1), { ...last,
        text: [last.text, part.text].filter(Boolean).join(' '),
        attachments: [...last.attachments, ...(part.attachment ? [part.attachment] : [])] }]);
    new Notice(t('chat.draft_elsewhere', { agent: tab?.agentName ?? '' }), 5000);
    return true;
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
        view.input_area.value = current === draft.text ? current : [draft.text, current].filter(Boolean).join('\n\n');
        view.attachmentManager?.restoreAttachments([...draft.attachments, ...(view.attachmentManager.snapshotAttachments() ?? [])]);
        view.mentionAutocomplete?.restoreMentions([...draft.mentions, ...view.mentionAutocomplete.getMentions()]);
        if (draft.editedMessage && window.messages.includes(draft.editedMessage)) {
            beginMessageEdit(window, draft.editedMessage, view.input_area, () => view.rollingWindow === window);
        }
    }
    view.handleInputResize?.();
}
