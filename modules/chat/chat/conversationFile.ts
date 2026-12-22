/**
 * @module conversationFile
 * Co okno rozmowy wie o swoim pliku. Okno się skraca, a plik ma mieć wszystko, więc tej wiedzy nie da się
 * odczytać z samych `messages`.
 *
 * Bez `obsidian` i bez I/O: pisze `chat_session.ts`, okno i tura tylko zgłaszają, co się stało.
 */
import { bindSessionMessageId, sessionMessageId } from '../../memory/index.js';
import type { RollingMessage } from './RollingWindow.js';

/** Paragon przerwanej tury dopisuje jego obserwator, a pełny zapis tylko wtedy, gdy obserwatorowi się nie udało. */
const writtenElsewhere = (message: RollingMessage) => message._loopPartial === true && !message._loopPartialStorageError;

class ConversationFile {
    /** Wiadomości, które zastąpiło streszczenie. Przycięte bez streszczenia tu nie trafiają: nic o nich nie mówi. */
    readonly replaced = new Set<string>();
    /** Streszczenie z okna czeka jeszcze na zapis. */
    summaryWaits = false;
    private readonly saved = new Set<string>();
    /** Zeszły z okna (streszczenie, przycięcie), zanim plik je dostał. Zawsze starsze od okna. */
    private waiting: RollingMessage[] = [];
    /** Pełne wyniki narzędzi, które okno skróciło przed zapisem. */
    private readonly originals = new Map<RollingMessage, RollingMessage['content']>();
    /** Wpisy trwającej tury, które są już w oknie, a w pliku jeszcze nie. */
    private readonly unwritten = new Set<string>();
    private refusals = 0;
    /** Numer odmowy, po której pliku nie uzupełniono; `0` = plik jest pełny. */
    private openRefusal = 0;

    /**
     * Plik nie przyjął wpisu. Zanim dostanie nowszy, trzeba go uzupełnić, inaczej brakujące trafią za nowsze.
     * Osobno od serii komunikatów (`saveFailure.ts`), którą potrafi zamknąć sama próba zapisu.
     */
    refused(): void { this.openRefusal = ++this.refusals; }

    get incomplete(): boolean { return this.openRefusal > 0; }

    /** Pętla dopisała do okna rundę narzędzi. Plik dostaje ją dopiero potem, a po Stopie wcale. */
    noteRound(messages: readonly RollingMessage[], toolCallIds: ReadonlySet<string | undefined>): void {
        for (const message of this.withWaiting(messages)) {
            const id = sessionMessageId(message);
            const inRound = toolCallIds.has(message.tool_call_id ?? '') || message.tool_calls?.some(call => toolCallIds.has(call.id));
            if (inRound && !this.saved.has(id)) this.unwritten.add(id);
        }
    }

    /** Tura wkłada do okna wiadomość i dopiero potem ją dopisuje, a między nimi mieści się streszczanie i Stop. */
    noteUnwritten(id: string): void { this.unwritten.add(id); }

    /**
     * Wołać przed wpisem, który w rozmowie stoi po tamtych. Przerwana Stopem tura mogła ich nie dopisać albo dopisze je
     * za późno i ten wpis stanąłby przed nimi. Spóźniony dopisek pominie wtedy sam plik (ten sam `message_id`).
     */
    requireWritten(): void { if (this.unwritten.size) this.refused(); }

    noteReplaced(messages: readonly object[]): void {
        for (const message of messages) this.replaced.add(sessionMessageId(message));
    }

    noteSaved(ids: Iterable<unknown>): void {
        for (const id of ids) if (typeof id === 'string') { this.saved.add(id); this.unwritten.delete(id); }
        const missing = (message: RollingMessage) => !this.saved.has(sessionMessageId(message));
        this.waiting = this.waiting.filter(missing);
        for (const message of this.originals.keys()) if (!missing(message)) this.originals.delete(message);
    }

    /** Okno traci te wiadomości. Czego plik jeszcze nie ma, czeka tu na następny pełny zapis. */
    leaveWindow(messages: readonly RollingMessage[]): void {
        this.waiting.push(...messages.filter(message => !this.saved.has(sessionMessageId(message))));
    }

    /** Wołać PRZED skróceniem treści wiadomości w oknie. */
    keepOriginal(message: RollingMessage): void {
        if (!this.saved.has(sessionMessageId(message)) && !this.originals.has(message)) this.originals.set(message, message.content);
    }

    /** Niezapisane, które zeszły z okna, a za nimi samo okno. */
    withWaiting(messages: readonly RollingMessage[]): RollingMessage[] {
        return [...this.waiting, ...messages];
    }

    /** Pełny zapis: co ma być w pliku, w kolejności rozmowy. `done()` dopiero po udanym zapisie. */
    begin(messages: readonly RollingMessage[]): { messages: RollingMessage[]; done(): void } {
        const refusal = this.openRefusal;
        const all = this.withWaiting(messages);
        return {
            messages: all.map(message => {
                if (!this.originals.has(message)) return message;
                const full = { ...message, content: this.originals.get(message) };
                bindSessionMessageId(full, sessionMessageId(message));
                return full;
            }),
            done: () => {
                this.noteSaved(all.filter(message => !writtenElsewhere(message)).map(sessionMessageId));
                // Odmowa w trakcie tego zapisu dotyczy czegoś, czego on nie objął.
                if (this.openRefusal === refusal) this.openRefusal = 0;
            },
        };
    }
}

const files = new WeakMap<object, ConversationFile>();

export function conversationFile(window: object): ConversationFile {
    let file = files.get(window);
    if (!file) files.set(window, file = new ConversationFile());
    return file;
}

export function forgetConversationFile(window: object): void {
    files.delete(window);
}
