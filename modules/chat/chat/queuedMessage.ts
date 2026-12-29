/**
 * @module queuedMessage
 * Kolejka wiadomości czatu: to, co user wysłał w trakcie tury i co czeka na jej koniec.
 *
 * KOLEJKA NALEŻY DO OKNA ROZMOWY (`RollingWindow`), nie do widoku ani do klucza zakładki. Klucz zmienia się
 * w trakcie tury (nowy plik, archiwizacja), a okno nie, więc wiadomość nie może trafić do cudzej rozmowy.
 *
 * KAŻDY WPIS NIESIE SWOJĄ PIECZĄTKĘ POCHODZENIA. Do kolejki trafia też tekst maszynowy: guzik artefaktu,
 * propozycja delegacji i komentarz inline (`sendPluginMessage`). Gdyby dren nadawał mu `human`, treść artefaktu
 * wracałaby z przywilejami usera (adresy dla `web_read`, `@@skill:`, komendy `/`). Dlatego wiadomość maszynowa
 * nigdy nie skleja się z ludzką, tylko idzie osobno, w swoim miejscu.
 *
 * Wpis niesie też swoje załączniki, wzmianki i edycję: od wysłania należą do niego, nie do pola. Ponowienie odpowiedzi
 * to wpis, który podmienia własne pytanie (`regeneration.ts`).
 *
 * Bez `obsidian` i bez DOM-u, żeby reguły miały testy jednostkowe (`queuedMessage.test.ts`).
 */
import { resolveMessageOrigin } from '../../../core/index.js';
import type { MessageOriginMeta } from '../../../core/index.js';
import type { AttachmentManager, MentionAutocomplete } from '../../ui-components/index.js';
import type { ActiveNoteContext } from '../../multimodal/index.js';
import { isRegeneration } from './regeneration.js';
import type { RollingMessage } from './RollingWindow.js';

/** Czas i otwarta notatka uchwycone w chwili wysłania wiadomości do kolejki. */
export interface CapturedSendContext {
    sentAt: Date;
    openNotePath?: string | null;
    artifactId?: string | null;
    noteContextPromise?: Promise<{ kind: 'ready'; value: ActiveNoteContext | null } | { kind: 'error'; error: unknown }>;
}

/** To, co wysłano razem z tekstem. */
interface QueuedParts {
    attachments: ReturnType<AttachmentManager['snapshotAttachments']>;
    mentions: ReturnType<MentionAutocomplete['getMentions']>;
    /** Wiadomość z historii, którą ta wysyłka zastępuje. */
    editedMessage?: RollingMessage;
    /** Uchwycony czas i notatka z chwili wysłania do kolejki. */
    capturedContext?: CapturedSendContext;
}

export interface QueuedChatMessage extends QueuedParts {
    readonly text: string;
    readonly meta: MessageOriginMeta;
}

/** Jedna wysyłka z kolejki: kilka kolejnych zwykłych wiadomości razem albo jedna, która musi iść sama. */
export interface QueuedBatch extends QueuedChatMessage {
    readonly entries: readonly QueuedChatMessage[];
}

const queues = new WeakMap<object, QueuedChatMessage[]>();

/** Dopisz na koniec kolejki tej rozmowy. Brak jawnego `origin: 'human'` = maszyna (fail-closed). */
export function queueChatMessage(window: object, text: string, meta?: unknown, parts: Partial<QueuedParts> = {}): QueuedChatMessage {
    const extra = meta && typeof meta === 'object' ? (meta as Record<string, unknown>) : {};
    const entry: QueuedChatMessage = {
        text, meta: { ...extra, origin: resolveMessageOrigin(meta) },
        attachments: parts.attachments ?? [], mentions: parts.mentions ?? [],
        ...(parts.editedMessage ? { editedMessage: parts.editedMessage } : {}),
        ...(parts.capturedContext ? { capturedContext: parts.capturedContext } : {}),
    };
    queues.set(window, [...queuedMessages(window), entry]);
    return entry;
}

export function queuedMessages(window: object | null | undefined): readonly QueuedChatMessage[] {
    return (window && queues.get(window)) || [];
}

export function dropQueuedMessages(window: object, entries: readonly QueuedChatMessage[]): void {
    const left = queuedMessages(window).filter(entry => !entries.includes(entry));
    if (left.length) queues.set(window, left);
    else queues.delete(window);
}

/** Zabierz całą kolejkę jako jedną paczkę, w kolejności wysłania; `null` = nic nie czekało. */
export function takeQueuedMessages(window: object): QueuedBatch | null {
    const entries = queuedMessages(window);
    queues.delete(window);
    return entries.length ? mergeQueued(entries) : null;
}

/**
 * Co z oddanej kolejki wraca do pola. Wyłącznie tekst człowieka: z pola wszystko idzie jako `human`. Pliki i wzmianki,
 * które wiadomość wtyczki zabrała z pola, należą do człowieka i wracają. Ponowienie nie wraca wcale: nie wyszło z pola,
 * a pytanie nadal jest w rozmowie.
 */
export function splitForDraft(queue: QueuedBatch): { draft: QueuedBatch | null; machine: QueuedChatMessage[] } {
    const isHuman = (entry: QueuedChatMessage) => entry.meta.origin === 'human';
    const kept = queue.entries.filter(entry => !isRegeneration(entry.meta)
        && (isHuman(entry) || entry.attachments.length + entry.mentions.length > 0));
    return {
        draft: kept.length ? { ...mergeQueued(kept), text: kept.filter(isHuman).map(entry => entry.text).join('\n\n') } : null,
        machine: queue.entries.filter(entry => !isHuman(entry)),
    };
}

/** To, co z tej kolejki należy do człowieka, bez ruszania samej kolejki; `null` = nic. */
export function queuedDraft(window: object): QueuedBatch | null {
    const entries = queuedMessages(window);
    return entries.length ? splitForDraft(mergeQueued(entries)).draft : null;
}

/**
 * Co wysłać teraz. Wpisy zostają w kolejce, dopóki wysyłka ich nie przejmie (`dropQueuedMessages`).
 *
 * @param isCommand - czy ten wpis uruchomi komendę `/`; komenda wykonuje się osobno, w swoim miejscu
 */
export function nextQueuedBatch(window: object, isCommand: (entry: QueuedChatMessage) => boolean): QueuedBatch | null {
    const queue = queuedMessages(window);
    if (!queue.length) return null;
    const alone = queue.findIndex(entry => !isPlain(entry) || isCommand(entry));
    return mergeQueued(alone < 0 ? queue : queue.slice(0, Math.max(1, alone)));
}

/** Zwykła wiadomość człowieka: bez edycji i bez pól, które opisują tylko ją (ponowienie, wynik suba). */
function isPlain({ meta, editedMessage }: QueuedChatMessage): boolean {
    return meta.origin === 'human' && !editedMessage && Object.keys(meta).every(key => key === 'origin');
}

function mergeQueued(entries: readonly QueuedChatMessage[]): QueuedBatch {
    const editedMessage = entries.find(entry => entry.editedMessage)?.editedMessage;
    const capturedContext = entries.at(-1)?.capturedContext;
    return {
        entries,
        text: entries.map(entry => entry.text).join('\n\n'),
        meta: entries.at(-1)!.meta,
        attachments: entries.flatMap(entry => entry.attachments),
        mentions: entries.flatMap(entry => entry.mentions)
            .filter((mention, index, all) => all.findIndex(other => other.type === mention.type && other.path === mention.path) === index),
        ...(editedMessage ? { editedMessage } : {}),
        ...(capturedContext ? { capturedContext } : {}),
    };
}
