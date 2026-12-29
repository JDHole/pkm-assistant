import { Notice } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import type { AttachmentManager, MentionAutocomplete } from '../../ui-components/index.js';
import type { ChatTab, ChatViewLike } from './chatViewShape.js';
import { _freeTabId, _tabKey } from './chat_tabs.js';
import type { FrozenTurnOwner } from './turnOwner.js';
import type { RollingMessage, RollingWindow } from './RollingWindow.js';
import { beginMessageEdit, cancelMessageEdit, hasPendingMessageEdit, isOriginalText, isUntouchedEdit, releaseMessageEdit } from './messageEdit.js';
import { queuedDraft } from './queuedMessage.js';
import { TokenTracker, docOf, probeFile } from '../../../core/index.js';
import { isSameConversation, readUnsent, removeExpiredUnsent, writeUnsent } from '../unsentStore.js';
import type { UnsentEntry, UnsentOwner } from '../unsentStore.js';
import { rememberOpenTabs } from './openTabs.js';
import { goneAgentName } from '../conversationAgent.js';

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
    /** Pliki, których treść zniknęła razem z Obsidianem. */
    missingFiles?: string[];
};
const waiting = new WeakMap<RollingWindow, SubmittedDraft[]>();

/** A failed/background submission belongs to its window, never the currently selected input. */
export function recoverSendDraft(view: ChatViewLike, owner: Pick<FrozenTurnOwner, 'rollingWindow' | 'tab'>, draft: SubmittedDraft): void {
    const window = owner.rollingWindow;
    if (!window) return;
    waiting.set(window, [...(waiting.get(window) ?? []), draft]);
    if (view.rollingWindow === window && (!owner.tab || owner.tab.isActive)) restoreSendDraft(view);
}

type FieldContent = Omit<SubmittedDraft, 'editedMessage'>;

function readField(view: ChatViewLike): FieldContent {
    return { text: view.input_area?.value ?? '', attachments: view.attachmentManager?.snapshotAttachments?.() ?? [],
        mentions: view.mentionAutocomplete?.getMentions?.() ?? [] };
}

function writeField(view: ChatViewLike, { text, attachments, mentions }: FieldContent): void {
    view.input_area.value = text;
    view.attachmentManager?.restoreAttachments?.(attachments);
    view.mentionAutocomplete?.restoreMentions?.(mentions);
    view.handleInputResize?.();
}

const EMPTY: FieldContent = { text: '', attachments: [], mentions: [] };

const isEmpty = ({ text, attachments, mentions }: FieldContent) => !text.trim() && !attachments.length && !mentions.length;

/** Wiadomości, których edycja zajęła pole ze szkicem. Wysłana poprawka oddaje mu pole, a nieudana znów go potrzebuje. */
const editedOverDraft = new WeakSet<RollingMessage>();

function setAside(window: RollingWindow, content: FieldContent): void {
    if (isEmpty(content)) return;
    waiting.set(window, [...(waiting.get(window) ?? []), { ...content, editedMessage: undefined }]);
}

/** Po anulowaniu wraca to, co czekało na koniec edycji, a porzuconą poprawkę oddaje strzałka w górę. */
function openEdit(view: ChatViewLike, window: RollingWindow, message: RollingMessage, isCurrent: () => boolean): void {
    beginMessageEdit(window, message, view.input_area, isCurrent, () => {
        if (view.rollingWindow !== window) return;
        const text = view.input_area.value;
        if (text.trim() && !isOriginalText(message, text)) view.inputHistory?.push(text);
        writeField(view, EMPTY);
        restoreSendDraft(view);
    });
}

/** Edycja pożycza pole: to, co w nim stało, czeka na jej koniec razem z innymi szkicami rozmowy (`restoreSendDraft`). */
export function editInField(view: ChatViewLike, window: RollingWindow, message: RollingMessage, content: FieldContent, isCurrent: () => boolean): void {
    cancelMessageEdit(window); // wcześniejsza edycja najpierw oddaje polu swój szkic
    const before = readField(view);
    if (isEmpty(before)) editedOverDraft.delete(message);
    else editedOverDraft.add(message);
    setAside(window, before);
    openEdit(view, window, message, isCurrent);
    writeField(view, content);
}

/** Porzuć edycję, ale nie tekst: w polu zostaje szkic sprzed niej, a za nim poprawka, jeśli user ją zaczął. */
export function leaveEdit(view: ChatViewLike): void {
    if (!hasPendingMessageEdit(view.rollingWindow)) return;
    // Nietknięta kopia starej wiadomości nie jest szkicem.
    if (isUntouchedEdit(view.rollingWindow, view.input_area.value)) cancelMessageEdit(view.rollingWindow);
    else {
        releaseMessageEdit(view.rollingWindow);
        restoreSendDraft(view);
    }
}

/**
 * Zejście z zakładki: pole, załączniki i wzmianki `@` czekają na powrót do SWOJEJ rozmowy, a pole
 * następnej zakładki zaczyna się puste. Wraca tą samą drogą co nieudana wysyłka (`restoreSendDraft`).
 *
 * @param window - rozmowa, która zostaje otwarta; `null` = zakładkę właśnie zamknięto, więc jej tekst
 *   idzie do historii pola (strzałka w górę), zamiast przepaść albo wejść do cudzej rozmowy
 */
export function stashDraft(view: ChatViewLike, window: RollingWindow | null): void {
    leaveEdit(view);
    const { text, attachments, mentions } = readField(view);
    if (window) setAside(window, { text, attachments, mentions });
    else if (text.trim()) view.inputHistory?.push(text);
    if (text) {
        view.input_area.value = '';
        view.historyIndex = -1;
    }
    if (attachments.length) view.attachmentManager!.clear();
    if (mentions.length) view.mentionAutocomplete!.clear();
    view.handleInputResize?.();
}

/**
 * Niewysłane teksty przeżywają zamknięcie zakładki, panelu i Obsidiana. Wpis na urządzeniu ma stały identyfikator, bo
 * rozmowa dostaje plik i zmienia okno w trakcie życia. Pełny szkic, z plikami, zostaje w pamięci do restartu.
 */
const entryIds = new WeakMap<RollingWindow, string>();
const missing = new WeakMap<RollingWindow, string[]>();
type KeptDrafts = Map<string, { entry: Omit<UnsentEntry, 'at'>; draft: SubmittedDraft }>;
const keptByApp = new WeakMap<object, KeptDrafts>();
function keptDrafts(view: ChatViewLike): KeptDrafts {
    const key = view.app ?? view;
    const kept: KeptDrafts = keptByApp.get(key) ?? new Map<string, never>();
    keptByApp.set(key, kept);
    return kept;
}
/** Wpisy, które ten widok właśnie prowadzi. Drugi widok tej samej rozmowy nie zabiera ich ani nie kasuje. */
const led = new Map<ChatViewLike, Set<string>>();
const REMEMBER_DELAY_MS = 400;

/** Wszystko, co z tej rozmowy nie poszło, w kolejności, w jakiej wróciłoby do pola: kolejka, szkice, pole. */
function unsentDraft(view: ChatViewLike, window: RollingWindow): SubmittedDraft {
    const field = view.rollingWindow === window ? readField(view) : EMPTY;
    const queue = queuedDraft(window);
    // Nietknięta kopia edytowanej wiadomości, razem z jej plikami, nie jest szkicem.
    const parts: FieldContent[] = [...(queue ? [queue] : []), ...[...(waiting.get(window) ?? [])].reverse(),
        isUntouchedEdit(window, field.text) ? EMPTY : field];
    const attachments = parts.flatMap(part => part.attachments);
    return {
        text: parts.map(part => part.text).filter(text => text.trim()).join('\n\n'), attachments,
        mentions: parts.flatMap(part => part.mentions), editedMessage: undefined,
        missingFiles: [...missing.get(window) ?? [], ...parts.flatMap(part => part.missingFiles ?? [])]
            .filter((name, index, all) => all.indexOf(name) === index && !attachments.some(file => file.name === name)),
    };
}

function entryOf(id: string, owner: UnsentOwner, draft: SubmittedDraft): Omit<UnsentEntry, 'at'> {
    return { id, ...owner, text: draft.text, mentions: draft.mentions.map(mention => ({ ...mention })),
        files: [...draft.attachments.map(file => file.name), ...draft.missingFiles ?? []] };
}

/** Czy w tej rozmowie coś czeka na wysłanie: w polu, w kolejce albo odłożone. */
export function hasUnsentText(view: ChatViewLike, window: RollingWindow): boolean {
    return !isEmpty(unsentDraft(view, window));
}

/** Zapisz na urządzeniu to, co w tej chwili nie jest wysłane. Synchronicznie, więc zdąży także w zamykanym oknie. */
function rememberUnsent(view: ChatViewLike): void {
    const mine = led.get(view);
    if (!mine) return;
    const kept = keptDrafts(view);
    const current: Omit<UnsentEntry, 'at'>[] = [];
    for (const tab of view.chatTabs) {
        const window = tab.isActive ? view.rollingWindow : view._agentStates.get(_tabKey(tab))?.rollingWindow;
        if (!window) continue;
        const draft = unsentDraft(view, window);
        const known = entryIds.get(window);
        if (isEmpty(draft)) {
            missing.delete(window);
            if (known) kept.delete(known);
            continue;
        }
        const id = known ?? crypto.randomUUID();
        entryIds.set(window, id);
        mine.add(id);
        const entry = entryOf(id, { path: tab.sessionPath ?? null, epoch: tab.sessionEpoch ?? null, agent: tab.agentName }, draft);
        kept.set(id, { entry, draft });
        current.push(entry);
    }
    // Rozmowa wymieniona na nową (archiwizacja) albo zamknięta: jej wpis zniknie z urządzenia, więc nie wraca i z pamięci.
    for (const id of mine) if (!current.some(entry => entry.id === id)) kept.delete(id);
    if (mine.size) writeUnsent(view.app, mine, current);
}

/** Od pierwszego rysowania widoku do jego zamknięcia. */
export interface UnsentWatch {
    /** Pole, kolejka, załączniki albo zakładki się zmieniły. */
    note(): void;
    remember(): void;
    /** Widok się zamyka: jego teksty czekają na następny. */
    release(): void;
}

/** Niewysłane teksty i układ zakładek. Oprócz zmian zapisuje w ostatniej chwili przed zamknięciem okna i przed uśpieniem telefonu. */
export function watchUnsent(view: ChatViewLike): UnsentWatch {
    led.set(view, new Set());
    const doc = docOf(view.container);
    const remember = () => { rememberUnsent(view); rememberOpenTabs(view); };
    const onHidden = () => { if (doc.hidden) remember(); };
    window.addEventListener('beforeunload', remember);
    doc.addEventListener('visibilitychange', onHidden);
    let timer: number | null = null;
    return {
        remember,
        note() { timer ??= window.setTimeout(() => { timer = null; remember(); }, REMEMBER_DELAY_MS); },
        release() {
            remember();
            if (timer !== null) window.clearTimeout(timer);
            window.removeEventListener('beforeunload', remember);
            doc.removeEventListener('visibilitychange', onHidden);
            led.delete(view);
        },
    };
}

/** Zamykana zakładka: pole razem z kolejką, którą właśnie oddał Stop. Samo pole czyści `stashDraft`. */
export function parkDraft(view: ChatViewLike, owner: UnsentOwner): void {
    leaveEdit(view);
    const window = view.rollingWindow;
    const draft = unsentDraft(view, window);
    const known = entryIds.get(window);
    if (isEmpty(draft)) return;
    const id = known ?? crypto.randomUUID(), entry = entryOf(id, owner, draft);
    keptDrafts(view).set(id, { entry, draft });
    led.get(view)?.delete(id);
    entryIds.delete(window);
    writeUnsent(view.app, new Set([id]), [entry]);
}

/** Wpisy, których nie prowadzi żaden otwarty widok. */
function freeEntries(view: ChatViewLike): Omit<UnsentEntry, 'at'>[] {
    const busy = new Set([...led.values()].flatMap(ids => [...ids]));
    const stored = readUnsent(view.app);
    // Bez pamięci lokalnej szkice przeżywają przynajmniej zamknięcie panelu.
    const unstored = [...keptDrafts(view).values()].map(item => item.entry).filter(entry => !stored.some(item => item.id === entry.id));
    return [...stored, ...unstored].filter(entry => !busy.has(entry.id));
}

/** @param entries - od najstarszego */
function claim(view: ChatViewLike, entries: readonly Omit<UnsentEntry, 'at'>[], window: RollingWindow): void {
    if (!entries.length) return;
    const kept = keptDrafts(view);
    const drafts = entries.map((entry): SubmittedDraft => kept.get(entry.id)?.draft
        ?? { text: entry.text, attachments: [], mentions: entry.mentions, editedMessage: undefined, missingFiles: entry.files });
    // Pole składa się od końca: każdy następny szkic staje przed poprzednim.
    waiting.set(window, [...(waiting.get(window) ?? []), ...drafts.reverse()]);
    if (!entryIds.has(window)) entryIds.set(window, entries[0].id);
    for (const { id } of entries) led.get(view)?.add(id);
}

/** Rozmowa znowu ma okno: jej niewysłany tekst czeka na wejście do pola (`restoreSendDraft`). */
export function unparkDraft(view: ChatViewLike, conversation: Pick<UnsentOwner, 'path' | 'epoch'>, window: RollingWindow): void {
    claim(view, freeEntries(view).filter(entry => isSameConversation(entry, conversation)), window);
}

/**
 * Po odtworzeniu zakładek: teksty wracają do swoich rozmów. Tekst rozmowy, która nie ma pliku (świeża albo zarchiwizowana
 * w międzyczasie), dostaje pustą rozmowę tego samego agenta. Usuniętego agenta zastępuje aktywny, choćby plik rozmowy został:
 * bez agenta nikt jej już nie otworzy.
 */
export async function unparkAll(view: ChatViewLike): Promise<void> {
    removeExpiredUnsent(view.app);
    for (const tab of view.chatTabs) {
        const window = tab.isActive ? view.rollingWindow : view._agentStates.get(_tabKey(tab))?.rollingWindow;
        if (window && tab.sessionPath) unparkDraft(view, { path: tab.sessionPath, epoch: tab.sessionEpoch ?? null }, window);
    }
    const manager = view.plugin?.agentManager;
    const adapter = view.app?.vault?.adapter;
    const homeless: Omit<UnsentEntry, 'at'>[] = [];
    const unclaimed = new Map<RollingWindow, Omit<UnsentEntry, 'at'>[]>();
    const collect = (window: RollingWindow, entry: Omit<UnsentEntry, 'at'>) => { unclaimed.set(window, [...unclaimed.get(window) ?? [], entry]); };
    const orphaned = (entry: UnsentOwner) => !!manager?.getAgent && !manager.getAgent(entry.agent);
    for (const entry of freeEntries(view)) {
        if (!entry.path || orphaned(entry) || await probeFile(adapter, entry.path) === 'missing') homeless.push(entry);
    }
    let added = false;
    const explained = new Set<string>();
    for (const entry of homeless) {
        const agentName = manager?.getAgent?.(entry.agent) ? entry.agent : manager?.getActiveAgent?.()?.name;
        if (!agentName) continue;
        if (orphaned(entry) && !explained.has(entry.agent)) {
            explained.add(entry.agent);
            new Notice(t('chat.draft_agent_gone', { from: entry.agent, to: agentName }), 10000);
        }
        const tab = view.chatTabs.find(item => item.agentName === agentName && !item.sessionPath);
        const open = tab?.isActive ? view.rollingWindow : tab && view._agentStates.get(_tabKey(tab))?.rollingWindow;
        if (open) { collect(open, entry); continue; }
        const window = view._createRollingWindow(agentName), sessionId = _freeTabId.call(view, agentName);
        view.chatTabs.push({ agentName, sessionId, isActive: false });
        view._agentStates.set(sessionId, { rollingWindow: window, tokenTracker: new TokenTracker(), scrollTop: 0, isGenerating: false,
            autonomy: view._getDefaultAutonomy(manager?.getAgent?.(agentName)) });
        collect(window, entry);
        added = true;
    }
    for (const [window, entries] of unclaimed) claim(view, entries, window);
    if (added && view._tabBarContainer) view._renderTabBar(view._tabBarContainer);
    restoreSendDraft(view);
}

/** Rozmowa w tle dostała nowe okno (nowy chat, archiwizacja): szkic należy do zakładki i idzie za nią. */
export function moveDraft(from: RollingWindow, to: RollingWindow): void {
    const id = entryIds.get(from);
    if (id && !entryIds.has(to)) entryIds.set(to, id);
    entryIds.delete(from);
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

/** Rozmowa poszła do archiwum razem z zakładką: jej szkic nie ma dokąd wrócić, więc następny panel go nie zakłada. */
export function forgetDraft(view: ChatViewLike, window: RollingWindow): void {
    const id = entryIds.get(window);
    if (id) keptDrafts(view).delete(id);
    entryIds.delete(window);
}

/** Zakładka zamknięta w tle: jej tekst idzie do historii pola, tak jak przy zamknięciu widocznej. */
export function retireDraft(view: ChatViewLike, window: RollingWindow): void {
    for (const { text } of waiting.get(window) ?? []) if (text.trim()) view.inputHistory?.push(text);
    waiting.delete(window);
    forgetDraft(view, window);
    view._unsent?.note();
}

/**
 * Called on recovery, after an edit and when the owning tab becomes visible again. Preserve a newer draft too.
 * Otwarta edycja ma pole dla siebie: reszta czeka na jej koniec, zamiast skleić się z poprawką i pójść razem z nią.
 */
export function restoreSendDraft(view: ChatViewLike): void {
    const window = view.rollingWindow;
    const drafts = waiting.get(window);
    if (!drafts || hasPendingMessageEdit(window)) return;
    waiting.delete(window);
    const files = drafts.flatMap(draft => draft.missingFiles ?? []);
    if (files.length) {
        missing.set(window, files);
        new Notice(t('chat.draft_files_missing', { files: files.join(', ') }), 10000);
    }
    for (const [index, draft] of drafts.entries()) {
        // Bez agenta nie ma czego edytować: oddana poprawka zostaje w polu jak zwykły tekst.
        const edited = draft.editedMessage && !goneAgentName(view) && window.messages.includes(draft.editedMessage)
            ? draft.editedMessage : undefined;
        if (edited && editedOverDraft.has(edited)) {
            setAside(window, readField(view));
            writeField(view, EMPTY);
        }
        const current = view.input_area.value;
        view.input_area.value = current === draft.text ? current : [draft.text, current].filter(Boolean).join('\n\n');
        view.attachmentManager?.restoreAttachments([...draft.attachments, ...(view.attachmentManager.snapshotAttachments() ?? [])]);
        view.mentionAutocomplete?.restoreMentions([...draft.mentions, ...view.mentionAutocomplete.getMentions()]);
        if (edited) {
            waiting.set(window, [...(waiting.get(window) ?? []), ...drafts.slice(index + 1).map(rest => ({ ...rest, missingFiles: undefined }))]);
            openEdit(view, window, edited, () => view.rollingWindow === window);
            break;
        }
    }
    view.handleInputResize?.();
}
