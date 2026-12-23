/**
 * conversationText - materiał rozmowy dla streszczeń: co z pliku sesji idzie do modelu
 * i jak dzielimy rozmowę, która nie mieści się w jednym zapytaniu.
 *
 * Dwaj konsumenci: podsumowania L1 (`ArchiveWorkflow`) i streszczenie robione na miejscu przy
 * otwieraniu starej rozmowy (`modules/chat/chat/sessionSummary.ts`).
 *
 * Zasada: nic nie znika po cichu. Do modelu idą słowa użytkownika i agenta, także odpowiedź
 * przerwana Stopem, limitem czasu albo błędem (z paragonu tury, z jawnym znacznikiem). Za długi
 * materiał jest dzielony, nigdy przycinany. Wyniki narzędzi i wstawiony kontekst (rola `system`)
 * odpadają świadomie. Paragon sam trzyma najwyżej ok. 2000 znaków odpowiedzi i kończy ją wtedy
 * wielokropkiem; więcej w pliku nie ma.
 */
import { parseActiveSession, unrecognizedSessionText } from './activeSessionFormat.js';
import type { SessionToolCall } from './activeSessionFormat.js';
import { readPartialReceipt } from './partialReceipt.js';
import type { PartialReceipt } from './partialReceipt.js';

/** Jedna wypowiedź. `document` = tekst pliku, w którym parser nie znalazł żadnej wiadomości. */
export interface ConversationTurn {
    role: 'user' | 'assistant' | 'document';
    content: string;
    /** Dalszy ciąg wypowiedzi rozciętej, bo sama nie mieściła się w budżecie. */
    continued?: boolean;
}

/** Wiadomość z dowolnego czytnika sesji (`parseActiveSession`, `parseSessionFile`). */
interface SourceMessage {
    role: string;
    content: string;
    toolCalls?: SessionToolCall[];
}

/** Znacznik dla modelu, po angielsku jak `[tools used: ...]`. */
const INTERRUPTED = "[the agent's answer was interrupted here]";

/** Domyślne okno kontekstu - ta sama wartość co w Ustawieniach i w oknie czatu. */
const DEFAULT_CONTEXT_TOKENS = 100000;
/**
 * Ile znaków materiału przypada na token okna: polski tekst liczymy ostrożnie po 2 znaki na
 * token i oddajemy mu 60% okna; reszta zostaje na prompt, odpowiedź i błąd szacunku.
 */
const CHARS_PER_CONTEXT_TOKEN = 1.2;
/** Tyle szło w jednym zapytaniu, zanim streszczenie zaczęło czytać całe rozmowy (5 × 5000). */
const MIN_BUDGET_CHARS = 25000;

/** Dodatnia liczba tokenów albo `null` (brak, śmieć). */
function tokenCount(value: unknown): number | null {
    const tokens = Number(value);
    return Number.isFinite(tokens) && tokens > 0 ? tokens : null;
}

/**
 * Budżet znaków jednego zapytania: mniejsza z wartości `pkmAssistant.maxContextTokens`
 * i ZNANEGO okna modelu (`modelContextTokens`; nieznane = `undefined`, liczy się samo ustawienie).
 *
 * Dolny próg `MIN_BUDGET_CHARS` chroni przed zbyt niskim ustawieniem, ale nie przed fizyką:
 * znane okno modelu tnie także próg.
 */
export function conversationCharBudget(maxContextTokens?: unknown, modelContextTokens?: number): number {
    const chars = (tokens: number) => Math.max(1, Math.floor(tokens * CHARS_PER_CONTEXT_TOKEN));
    const budget = Math.max(MIN_BUDGET_CHARS, chars(tokenCount(maxContextTokens) ?? DEFAULT_CONTEXT_TOKENS));
    const model = tokenCount(modelContextTokens);
    return model === null ? budget : Math.min(budget, chars(model));
}

/**
 * Czy wypowiedź zapisana w pliku to ten sam tekst, co w paragonie. Runda z narzędziami bywa zapisana
 * osobno; paragon przycina długi tekst wielokropkiem.
 */
function sameAnswer(saved: string, receipt: string): boolean {
    return saved === receipt || saved.startsWith(`${receipt}\n[tools used: `)
        || (receipt.endsWith('…') && saved.startsWith(receipt.slice(0, -1)));
}

/** Czy to nowsza wersja tego samego paragonu. Limit rund domyka jeszcze ta sama tura, a tekst tury tylko rośnie. */
function isRevision(earlier: PartialReceipt, later: PartialReceipt): boolean {
    const start = earlier.answer?.replace(/…$/, '');
    return earlier.closesWithAnswer || !start || !!later.answer?.startsWith(start);
}

/**
 * Wypowiedzi użytkownika i agenta z odczytanej sesji.
 *
 * - `tool`: pomijane. Wywołanie zostaje jako znacznik z nazwą, jeśli plik ją zna (archiwum jej
 *   nie przechowuje).
 * - `system`: paragon przerwanej tury (`partialReceipt.ts`) oddaje tekst agenta ze znacznikiem
 *   przerwania, bez wyników narzędzi. Reszta (kontekst wstawiony przy otwarciu starej rozmowy:
 *   cudze streszczenia, brain.md) jest pomijana, bo streszczałaby drugi raz inne rozmowy.
 */
export function conversationTurns(messages: readonly SourceMessage[]): ConversationTurn[] {
    const turns: ConversationTurn[] = [];
    // Paragon ma kolejne rewizje, a po nim mogą dojść wiadomości tej samej tury. Rozstrzyga
    // ostatnia rewizja, dopiero na końcu tury. Paragon innej odpowiedzi to już następna tura, której pytanie usunięto.
    let partial: { receipt: PartialReceipt; at: number } | null = null;
    let turnStart = 0;
    const closeTurn = () => {
        if (partial && !(partial.receipt.closesWithAnswer && turns.length > partial.at)) {
            const { answer } = partial.receipt;
            // Wiadomość wtrącona w trakcie tury przesuwa `turnStart`, a paragon może nieść tekst
            // sprzed niej, więc patrzymy też na ostatnią wypowiedź agenta przed nią.
            const from = Math.min(turnStart, Math.max(0, turns.map(turn => turn.role).lastIndexOf('assistant')));
            const saved = answer && turns.slice(from).some(turn => turn.role === 'assistant' && sameAnswer(turn.content, answer));
            turns.push({ role: 'assistant', content: answer && !saved ? `${answer}\n${INTERRUPTED}` : INTERRUPTED });
        }
        partial = null;
        turnStart = turns.length;
    };
    for (const { role, content, toolCalls } of messages) {
        const receipt = role === 'system' ? readPartialReceipt(content) : null;
        if (receipt) {
            if (partial && !isRevision((partial as { receipt: PartialReceipt }).receipt, receipt)) closeTurn();
            partial = { receipt, at: turns.length };
        }
        if (role !== 'user' && role !== 'assistant') continue;
        if (role === 'user') closeTurn();
        const tools = [...new Set((toolCalls ?? []).map(call => call.function.name))];
        const text = [content.trim(), tools.length ? `[tools used: ${tools.join(', ')}]` : ''].filter(Boolean).join('\n');
        if (text) turns.push({ role, content: text });
    }
    closeTurn();
    return turns;
}

/** Rozmowa z treści pliku sesji w dowolnym z trzech formatów (zdarzenia, transkrypt, mieszany). */
export function readConversation(file: string): ConversationTurn[] {
    const { messages } = parseActiveSession(file);
    if (messages.length > 0) return conversationTurns(messages);
    const raw = unrecognizedSessionText(file);
    return raw ? [{ role: 'document', content: raw }] : [];
}

const LABELS = { user: 'User', assistant: 'Agent' } as const;

function renderTurn(turn: ConversationTurn): string {
    if (turn.role === 'document') return turn.content;
    return `${LABELS[turn.role]}${turn.continued ? ' (continued)' : ''}:\n${turn.content}`;
}

export function renderConversation(turns: readonly ConversationTurn[]): string {
    return turns.map(renderTurn).join('\n\n');
}

/** Rozmiar tekstu w zapytaniu: materiał jedzie w JSON-ie, więc liczą się też jego escapy. */
function jsonSize(text: string): number {
    return JSON.stringify(text).length;
}

/** Tnie tekst na kawałki do `budget`; sklejone z powrotem dają dokładnie ten sam tekst. */
function splitText(text: string, budget: number): string[] {
    const pieces: string[] = [];
    let rest = text;
    while (jsonSize(rest) > budget) {
        let end = Math.min(rest.length, budget);
        while (end > 1 && jsonSize(rest.slice(0, end)) > budget) {
            end = Math.max(1, Math.min(end - 1, Math.floor(end * budget / jsonSize(rest.slice(0, end)))));
        }
        const head = rest.slice(0, end);
        // Granica akapitu, a gdy jej nie ma: linii, słowa, na końcu sam limit znaków.
        const separator = ['\n\n', '\n', ' '].find(mark => head.lastIndexOf(mark) > 0);
        if (separator) end = head.lastIndexOf(separator) + separator.length;
        else if (end > 1 && /[\uD800-\uDBFF]/.test(head[end - 1])) end--;
        pieces.push(rest.slice(0, end));
        rest = rest.slice(end);
    }
    if (rest) pieces.push(rest);
    return pieces;
}

/**
 * Dzieli rozmowę na części do `budget` znaków, na granicach wypowiedzi. Wypowiedź większa od
 * budżetu jest rozcinana na granicy akapitu. Każda wypowiedź trafia do dokładnie jednej części
 * (rozcięta: w całości do kolejnych). Pusta rozmowa = zero części.
 */
export function splitConversation(turns: readonly ConversationTurn[], budget: number): ConversationTurn[][] {
    const parts: ConversationTurn[][] = [];
    let part: ConversationTurn[] = [];
    let used = 0;
    for (const turn of turns) {
        const label = jsonSize(renderTurn({ ...turn, content: '', continued: true }));
        splitText(turn.content, Math.max(1, budget - label)).forEach((content, index) => {
            const piece: ConversationTurn = index === 0 ? { ...turn, content } : { ...turn, content, continued: true };
            const size = jsonSize(renderTurn(piece)) + 4; // 4 = separator "\n\n" po escapowaniu
            if (part.length > 0 && used + size > budget) {
                parts.push(part);
                part = [];
                used = 0;
            }
            part.push(piece);
            used += size;
        });
    }
    if (part.length > 0) parts.push(part);
    return parts;
}

export interface ConversationDocument {
    filename: string;
    content: string;
}

export interface ConversationPart extends ConversationDocument {
    part: number;
    parts: number;
}

/** Notatki z notatek robimy najwyżej raz - dalej to już nie jest streszczanie, tylko pętla. */
const MAX_CONDENSE_ROUNDS = 2;

/**
 * Składa rozmowy w dokumenty mieszczące się razem w `budget`.
 *
 * Mieszczą się: wracają w całości, bez żadnego dodatkowego zapytania. Nie mieszczą się: kolejno
 * najdłuższa rozmowa jest zastępowana notatkami (`takeNotes` dla każdej jej części), dopóki
 * całość się nie zmieści. Krótkie rozmowy zostają więc dosłowne. Gdy notatki ze wszystkiego dalej
 * się nie mieszczą, funkcja RZUCA - nigdy nie obcina.
 */
export async function fitConversations(
    conversations: ReadonlyArray<{ filename: string; turns: ConversationTurn[] }>,
    budget: number,
    takeNotes: (part: ConversationPart) => Promise<string>,
): Promise<ConversationDocument[]> {
    const documents = conversations.map(({ filename, turns }) =>
        ({ filename, turns, content: renderConversation(turns), rounds: 0 }));
    const total = () => documents.reduce((sum, item) => sum + jsonSize(item.content), 0);
    while (total() > budget) {
        const open = documents.filter(item => item.rounds < MAX_CONDENSE_ROUNDS && item.content);
        if (open.length === 0) throw new Error(`Conversation notes exceed the request budget (${total()} > ${budget})`);
        const longest = open.reduce((a, b) => jsonSize(b.content) > jsonSize(a.content) ? b : a);
        const parts = splitConversation(longest.turns, budget);
        const notes: string[] = [];
        for (const [index, turns] of parts.entries()) {
            const text = await takeNotes({
                filename: longest.filename, part: index + 1, parts: parts.length, content: renderConversation(turns),
            });
            notes.push(`[Notes from part ${index + 1}/${parts.length}]\n${text}`);
        }
        const content = notes.join('\n\n');
        longest.rounds++;
        // Notatki dłuższe od oryginału nic nie dają - zostaje oryginał.
        if (jsonSize(content) < jsonSize(longest.content)) {
            longest.content = content;
            longest.turns = [{ role: 'document', content }];
        } else longest.rounds = MAX_CONDENSE_ROUNDS;
    }
    return documents.map(({ filename, content }) => ({ filename, content }));
}
