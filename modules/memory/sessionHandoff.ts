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

/** Linie, którymi modele mówią "nic", zamiast zwrócić pustą listę. */
const NOTHING_OPEN = /^(brak|nic|nic otwartego|none|nothing|nothing open|n\/?a|null)[.!]?$/i;

function cut(text: string, limit: number): string {
    if (text.length <= limit) return text;
    // Nie zostawiaj połówki pary zastępczej (emoji) na końcu.
    return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
}

/**
 * Pole `handoff` z odpowiedzi modelu -> tekst do okna zapisu; '' = nie ma przekazania.
 * Kontrakt promptu to lista linii, ale zwykły tekst też przyjmujemy. Każdy inny kształt jest
 * pomijany bez błędu: zepsute przekazanie nie może zabrać propozycji notatek.
 */
export function parseHandoffField(value: unknown): string {
    const raw: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? value.split('\n') : [];
    return raw
        .filter((line): line is string => typeof line === 'string')
        .map(line => line.replace(/\s+/g, ' ').replace(/^\s*(?:[-*•]\s+)+/, '').trim())
        .filter(line => /[\p{L}\p{N}]/u.test(line) && !NOTHING_OPEN.test(line))
        .slice(0, MAX_LINES)
        .map(line => `- ${cut(line, MAX_LINE_CHARS - 2)}`)
        .join('\n');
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
