/**
 * contextSummary - streszczenie skróconej rozmowy w pliku sesji (zdarzenie `context_summary`).
 *
 * Streszczenie zasłania początek pliku, więc musi wiedzieć DOKŁADNIE który. Pisarz zapisuje liczbę zastąpionych
 * wiadomości i odcisk ich treści, a czytnik uznaje streszczenie tylko wtedy, gdy plik nadal zaczyna się od tych samych.
 * Wiadomość z drugiego urządzenia, wstawiona scaleniem konfliktu między nie, zmienia odcisk i rozmowa wraca cała.
 * Wstawiona za nimi zostaje widoczna. Wpis bez odcisku (wydania testowe 2.6) jest z tego powodu nieważny.
 */
import { fingerprint, sameFingerprint } from './textFingerprint.js';
import { sessionMessageId } from './sessionMessageIdentity.js';
import type { ActiveSessionMessage, SessionContextSummary } from './activeSessionFormat.js';

/** Streszczenie z okna rozmowy, zanim plik powie, co ono obejmuje. */
export interface NewContextSummary {
    text: string;
    count: number;
    emergency: boolean;
    /** Ile wiadomości zostało w oknie. */
    kept: number;
    /** Identyfikatory wszystkich wiadomości, które to i poprzednie streszczenia zastąpiły. */
    replaced: ReadonlySet<string>;
}

/** Wpisy o biegach sub-agentów: rozmowa ich nie ma, bo wynik biegu zna z narzędzia albo powiadomienia. */
const subRunRecords = new WeakSet<object>();
export function markSubRunRecord(message: object): void {
    subRunRecords.add(message);
}
export function isSubRunRecord(message: object): boolean {
    return subRunRecords.has(message);
}

function prefixPrint(messages: readonly ActiveSessionMessage[], count: number) {
    return fingerprint(JSON.stringify(messages.slice(0, count).map(message => [message.role, sessionMessageId(message), message.content])));
}

/**
 * Pole `result` zdarzenia: ile początkowych wiadomości pliku zastępuje streszczenie. Pierwsza nieznana kończy zakres.
 *
 * @param stableIds - `false` = numery `legacy:N` mogły się przesunąć i nie wskazują już tych samych wiadomości
 * @returns `null` = nie ma czego zasłonić, więc wpis nie powstaje
 */
export function summaryRecord(messages: readonly ActiveSessionMessage[], summary: NewContextSummary, stableIds: boolean): string | null {
    const known = (message: ActiveSessionMessage) => {
        const id = sessionMessageId(message);
        return subRunRecords.has(message) || summary.replaced.has(id) && (stableIds || !id.startsWith('legacy:'));
    };
    const stop = messages.findIndex(message => !known(message));
    let covered = stop < 0 ? messages.length : stop;
    // Bieg zapisuje się przed swoją rundą, więc ostatnie takie wpisy należą do zachowanej części.
    while (covered && !summary.replaced.has(sessionMessageId(messages[covered - 1]))) covered--;
    if (!covered) return null;
    const { count, emergency, kept } = summary;
    return JSON.stringify({ covered, print: prefixPrint(messages, covered), count, emergency, kept });
}

/** `null` = wpis uszkodzony albo plik zaczyna się już od czegoś innego, więc wraca pełna rozmowa. */
export function readSummaryRecord(text: string, record: string, before: readonly ActiveSessionMessage[]): SessionContextSummary | null {
    if (!text) return null;
    try {
        const data = JSON.parse(record) as Partial<Record<'covered' | 'print' | 'count' | 'emergency' | 'kept', unknown>> | null;
        const { covered, print, count, kept } = data ?? {};
        if (typeof covered !== 'number' || !Number.isInteger(covered) || covered < 1 || covered > before.length) return null;
        if (!print || typeof print !== 'object' || !('hash' in print) || !('hash2' in print) || !('length' in print)) return null;
        const written = { length: Number(print.length), hash: Number(print.hash), hash2: Number(print.hash2) };
        if (!sameFingerprint(written, prefixPrint(before, covered))) return null;
        return {
            text, covered, emergency: data?.emergency === true,
            kept: typeof kept === 'number' && kept > 0 ? kept : 0,
            count: typeof count === 'number' && count > 0 ? count : 1,
        };
    } catch { return null; }
}
