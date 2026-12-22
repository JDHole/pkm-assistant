/**
 * sessionHandoff - przekazanie: kilka linii o tym, co zostało otwarte w zarchiwizowanej rozmowie
 * i od czego zacząć następną.
 *
 * Leży w `.state.json` agenta (`handoff: {text, archived_at}`), zapisywane razem z licznikiem
 * archiwizacji. Każda archiwizacja je zastępuje albo usuwa, "Wyrzuć" go nie dotyka.
 *
 * Nie jest częścią `brain.md`: "Na teraz" to stan, który się kumuluje i jest w każdej rozmowie,
 * dopóki ktoś go nie usunie. Przekazanie dotyczy jednej, ostatniej rozmowy.
 */
import { maskSensitiveData } from '../../core/index.js';
import { parseObject } from './stateConflict.js';

/** Ile linii bierzemy z odpowiedzi modelu. */
const MAX_LINES = 5;
/** Długość jednej linii z odpowiedzi modelu. */
const MAX_LINE_CHARS = 200;
/** Twardy limit całości (linie + znaki nowej linii), także po edycji w oknie zapisu i przy odczycie z dysku. */
export const HANDOFF_MAX_CHARS = MAX_LINES * (MAX_LINE_CHARS + 1);

export interface SessionHandoff {
    text: string;
    /** ISO, chwila archiwizacji rozmowy, z której pochodzi. */
    archivedAt: string;
}

/**
 * Zdania, którymi modele mówią "nic", zamiast zwrócić pustą listę. Porównujemy CAŁĄ linię, nigdy
 * jej początek: "Brak zgody na termin" to prawdziwa sprawa.
 */
const NOTHING_OPEN = new Set([
    'brak', 'nic', 'nic otwartego', 'nie ma nic otwartego', 'nic nie zostało', 'nic nie zostało otwarte',
    'nic nie jest otwarte', 'brak otwartych spraw', 'brak innych otwartych spraw', 'brak otwartych wątków',
    'brak otwartych tematów', 'nie ma otwartych spraw', 'nie ma żadnych otwartych spraw',
    'none', 'nothing', 'nothing open', 'nothing is open', 'nothing left open', 'nothing is left open',
    'nothing was left open', 'nothing else is open', 'there is nothing open', 'no open items', 'no open matters',
    'no open issues', 'no open questions', 'n/a', 'na', 'null',
]);
const saysNothingOpen = (line: string): boolean => NOTHING_OPEN.has(line.toLowerCase().replace(/[.!\s]+$/, ''));

function cut(text: string, limit: number): string {
    if (text.length <= limit) return text;
    // Nie zostawiaj połówki pary zastępczej (emoji) na końcu.
    return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
}

/**
 * Pole `handoff` z odpowiedzi modelu -> tekst do okna zapisu; '' = nie ma przekazania.
 * Kontrakt promptu to lista linii, ale zwykły tekst też przyjmujemy. Każdy inny kształt jest
 * pomijany bez błędu: zepsute przekazanie nie może zabrać propozycji notatek. Błąd składni JSON-a
 * w tym polu obsługuje `parseAroundBrokenHandoff`.
 */
export function parseHandoffField(value: unknown): string {
    const raw: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? value.split('\n') : [];
    return raw
        .filter((line): line is string => typeof line === 'string')
        .map(line => line.replace(/\s+/g, ' ').replace(/^\s*(?:[-*•]\s+)+/, '').trim())
        .filter(line => /[\p{L}\p{N}]/u.test(line) && !saysNothingOpen(line))
        .slice(0, MAX_LINES)
        .map(line => `- ${cut(line, MAX_LINE_CHARS - 2)}`)
        .join('\n');
}

/**
 * Pierwszy obiekt w tekście (`text[0]` to `{`): gdzie się domyka (0 = nigdzie) i gdzie zaczyna się
 * w nim pole `handoff`. Słowo w treści notatki się nie liczy: pole to klucz na pierwszym poziomie.
 * Odpowiedź ucięta przed polem albo w jego nazwie wskazuje miejsce ucięcia.
 */
function scanObject(text: string): { end: number; handoffAt: number } {
    let depth = 0, quote = -1, lastTopQuote = -1, handoffAt = -1;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quote >= 0) {
            if (char === '\\') i++;
            else if (char === '"') {
                if (depth === 1 && handoffAt < 0 && text.slice(quote, i + 1) === '"handoff"'
                    && /^\s*:/.test(text.slice(i + 1))) handoffAt = quote;
                quote = -1;
            }
        } else if (char === '"') {
            quote = i;
            if (depth === 1) lastTopQuote = i;
        } else if (char === '{' || char === '[') depth++;
        else if ((char === '}' || char === ']') && --depth === 0) return { end: i + 1, handoffAt };
    }
    if (handoffAt < 0) {
        const nameCut = depth === 1 && lastTopQuote >= 0 && '"handoff"'.startsWith(text.slice(lastTopQuote).trimEnd());
        handoffAt = nameCut ? lastTopQuote : text.length;
    }
    return { end: 0, handoffAt };
}

/**
 * Ratunek dla odpowiedzi modelu, której `JSON.parse` nie przyjął. Cały poprawny obiekt oddaje bez
 * zmian. Gdy zepsute albo ucięte jest `handoff`, oddaje pola przed nim i za nim, a samo przekazanie
 * pomija. `null` = zepsute jest coś innego albo nie ma czego ratować.
 */
export function parseAroundBrokenHandoff(reply: string): Record<string, unknown> | null {
    const start = reply.indexOf('{');
    if (start < 0) return null;
    const text = reply.slice(start);
    const { end, handoffAt } = scanObject(text);
    const whole = end > 0 ? parseObject(text.slice(0, end)) : null;
    if (whole) return whole;
    if (handoffAt < 0) return null;
    const before = parseObject(text.slice(0, handoffAt).replace(/,\s*$/, '') + '}');
    if (!before) return null;
    // Końca zepsutego pola nie da się wyznaczyć po cudzysłowach, więc szukamy następnego znanego
    // pola, od którego reszta odpowiedzi jest poprawna.
    let after: Record<string, unknown> | null = null;
    for (const match of text.slice(handoffAt).matchAll(/"(?:new_notes|na_teraz)"\s*:/g)) {
        const rest = '{' + text.slice(handoffAt + match.index);
        after = parseObject(rest.slice(0, scanObject(rest).end));
        if (after) break;
    }
    const kept = { ...after, ...before };
    return 'new_notes' in kept || 'na_teraz' in kept ? kept : null;
}

/** Wpisz przekazanie do stanu agenta albo usuń poprzednie, gdy nie ma nowego. Mutuje `state`. */
export function setStateHandoff(state: Record<string, unknown>, text: string | null | undefined, archivedAt: string): void {
    const clean = cut(maskSensitiveData((text ?? '').trim()), HANDOFF_MAX_CHARS);
    if (clean) state.handoff = { text: clean, archived_at: archivedAt };
    else delete state.handoff;
}

/**
 * Przekazanie z OSTATNIEJ archiwizacji albo `null`. Wpis z inną datą niż `last_archive_at` jest
 * nieaktualny (po nim archiwizowała starsza wersja wtyczki, która tego pola nie zna).
 */
export function readStateHandoff(state: Record<string, unknown>): SessionHandoff | null {
    const value = state.handoff;
    if (!value || typeof value !== 'object') return null;
    const { text, archived_at: archivedAt } = value as { text?: unknown; archived_at?: unknown };
    if (typeof text !== 'string' || !text.trim()) return null;
    if (typeof archivedAt !== 'string' || archivedAt !== state.last_archive_at || !Number.isFinite(Date.parse(archivedAt))) return null;
    return { text: cut(text.trim(), HANDOFF_MAX_CHARS), archivedAt };
}
