import { sessionMessageId, bindSessionMessageId } from './sessionMessageIdentity.js';
import { readPartialReceipt } from './partialReceipt.js';
import { isSubRunRecord, markSubRunRecord, readSummaryRecord } from './contextSummary.js';
import { maskSensitiveData } from '../../core/index.js';
/**
 * activeSessionFormat.js - JEDNO ŹRÓDŁO kontraktu pliku `sessions/active/<agent>_*.md`.
 *
 * Plik aktywnej sesji ma DWÓCH pisarzy o nieprzystających formatach:
 *
 *  - **format A (event-log)** - `AgentMemory.appendToActiveSession` → `formatSessionEvent()`:
 *    DOPISUJE blok `## <ISO> - <typ zdarzenia>` + pola `**content:**` / `**tool:**` / `**args:**` /
 *    `**result:**` / `**model:**` / `**tokens:**` / `**duration_ms:**` / `**role:**` /
 *    `**prompt:**` / `**seq:**` (pełna lista i kolejność: `EVENT_FIELDS`).
 *    Niesie telemetrię narzędzi, której transkrypt nie ma.
 *  - **format B (transkrypt)** - `sessionParser.formatToMarkdown`: nagłówki `## User` /
 *    `## Assistant` / `## System` / `## Tool`. To format `sessions/archive/`
 *    i draftów, a NIE pliku active.
 *
 * ⚠️ **Pisarzem pliku active jest TYLKO event-log (A).** `saveSession` nie
 * nadpisuje pliku transkryptem - DOPISUJE brakujący ogon jako eventy, a transkrypt powstaje
 * dopiero przy archiwizacji (`archiveActiveSession` konwertuje event-log → format B).
 *
 * Czytnik `parseActiveSession()` mimo to zostaje NA ZAWSZE trójformatowy (A + B + MIESZANY):
 * u userów leżą pliki zrobione starą sekwencją (append × N → autozapis nadpisywał
 * transkryptem → dalsze appendy), a te muszą się czytać do końca świata. Dlatego klasyfikuje
 * KAŻDY blok `## ` osobno, zamiast wybierać jeden parser na cały plik.
 *
 * **Dlaczego ten plik istnieje:** kontrakt był rozsmarowany po trzech miejscach
 * (`AgentMemory._formatSessionEvent`, `sessionParser.formatToMarkdown`,
 * `AgentMemory._parseActiveSessionFile`) i nikt go nie pilnował testem. Brak takiego testu
 * pozwolił przeżyć utratę rozmowy usera przy hotfiksie bez pokrycia testowego.
 *
 * Test kontraktowy: `activeSessionFormat.test.js` (round-trip `formatSessionEvent` →
 * `parseActiveSession`, plik mieszany, wsteczna zgodność z legacy event-logiem bez escapów).
 */

/**
 * Wersja kontraktu event-logu (format A). Bump TYLKO gdy zmienia się kształt bloku
 * (nagłówek, nazwy pól, sposób escapowania) w sposób, którego `parseActiveSession`
 * nie czyta identycznie jak dotąd.
 *
 * v1: nagłówek `## <ISO> - <typ>`, pola `**<label>:**` + pusta linia
 * + treść, treść pól escapowana przez `escapeActiveText`.
 * v2: doszło pole `**seq:**` (numer zdarzenia w pliku) + escapowanie linii
 * treści, które są etykietą znanego pola (`\**result:**`).
 * v3: doszły pola `**tool_call_id:**` (na evencie `tool_result`) i `**tool_calls:**`
 * (JSON, na evencie `agent_message`, gdy odpowiedź asystenta wołała narzędzia) - bez nich
 * restore po restarcie Obsidiana odtwarzał `assistant`/`tool` bez id, więc
 * `sanitizeToolTranscript` widział sierotę (`tool_call_id="undefined"`) i kasował KAŻDY
 * wynik narzędzia z sesji sprzed restartu. Pola są ADDYTYWNE i opcjonalne - plik bez nich
 * (legacy, v1, v2) czyta się identycznie jak dotąd, tyle że
 * `ActiveSessionMessage.toolCallId`/`toolCalls` zostają nieobecne (nie `null` - klucz
 * w ogóle nie istnieje na obiekcie wiadomości, żeby nie zmieniać kształtu dla wołaczy,
 * którzy porównują wiadomość 1:1).
 *
 * ⚠️ Nie jest zapisywana do pliku - pliki usera sprzed v2 nie mają żadnego znacznika
 * wersji, a czytnik musi rozumieć je NA ZAWSZE: **v2/v3 czytają v1 i legacy
 * identycznie jak dotąd.** Stała jest jawną kotwicą kontraktu w kodzie.
 */
// v4: session_epoch carries identity metadata, never a model message.
export const ACTIVE_SESSION_FORMAT_VERSION = 4;

export type SessionEpoch = string & { readonly __sessionEpoch: unique symbol };

export function parseSessionEpoch(value: unknown): SessionEpoch | null {
    return typeof value === 'string' && value.length === 32 && /^[0-9a-f]{32}$/.test(value) ? value as SessionEpoch : null;
}

/**
 * Rola wiadomości uznawana przez format sesji za granicę bloku (`## Rola`).
 * Zbiór jest zamknięty CELOWO: parser bez whitelisty brał każdy nagłówek
 * `## X` z treści za nową wiadomość, a API odrzuca nieznane role.
 */
import type { QuestionResolution } from '../sub-agents/index.js';

export type SessionQuestion = { text: string; resolution: Exclude<QuestionResolution, { kind: 'answered' }>; note?: string };

export type SessionRole = 'system' | 'user' | 'assistant' | 'tool';

/**
 * Nazwa pola bloku event-logu (format A). Kolejność zapisu trzyma `EVENT_FIELDS`.
 */
export type EventFieldName =
    | 'epoch'
    | 'message_id'
    | 'removed_messages'
    | 'removed_ranges'
    | 'parent_conversation_text'
    | 'content'
    | 'tool'
    | 'args'
    | 'result'
    | 'model'
    | 'tokens'
    | 'duration_ms'
    | 'role'
    | 'prompt'
    | 'tool_call_id'
    | 'tool_calls'
    | 'sub_task_history'
    | 'question'
    | 'seq'
    | 'context_block';

/**
 * Surowe zdarzenie podawane pisarzowi A (`formatSessionEvent`).
 *
 * Wartości są WIELOKSZTAŁTNE z premedytacją: wołacze wrzucają stringi (`content`,
 * `result`), obiekty (`args` narzędzia) i liczby (`duration_ms`, `tokens`). Pisarz
 * robi `JSON.stringify` wszystkiemu, co nie jest stringiem - poza `seq`, które MUSI
 * być skończoną liczbą (inaczej pole nie powstaje). Pola spoza `EVENT_FIELDS` są
 * po cichu ignorowane; index signature odwzorowuje to, że wołacze podają całe
 * obiekty zdarzeń (`{ ...event, seq }` w testach kontraktowych).
 */
export type SessionEvent = {
    [K in Exclude<EventFieldName, 'seq'>]?: unknown;
} & {
    seq?: number;
    [key: string]: unknown;
};

/**
 * Wywołanie narzędzia odzyskane z pola `**tool_calls:**` (kształt OpenAI, ten sam,
 * który `AgentLoop._streamOnce` składa jako `apiToolCalls` - `id` + `function.name` +
 * `function.arguments` jako STRING JSON, nie obiekt). Minimalny kształt STRUKTURALNY,
 * nie import z `modules/chat` - `modules/memory` nie zależy od chatu (patrz CLAUDE.md).
 */
export interface SessionToolCall {
    id: string;
    type?: string;
    function: { name: string; arguments: string };
    // Lustro index signature `ToolCall` (`modules/chat/chat/RollingWindow.ts`) - bez niej TS
    // odmawia przypisania `SessionToolCall[]` do `RollingMessage['tool_calls']` przy restore
    // w `chat_session.ts` (typ z index signature wymaga jej też po stronie źródła).
    [key: string]: unknown;
}

/**
 * Jedna wiadomość odzyskana z pliku sesji. `seq` = numer ZDARZENIA z pola `**seq:**`
 * albo `null` (wiadomość transkryptowa / blok legacy sprzed numeracji).
 *
 * `toolCallId`/`toolCalls` są OPCJONALNE (klucz nieobecny, nie `null`) - present TYLKO
 * gdy blok event-logu niósł pole `**tool_call_id:**`/`**tool_calls:**` (format v3, patrz
 * `ACTIVE_SESSION_FORMAT_VERSION`). Blok transkryptowy (format B) i legacy event bez tych
 * pól nie dokładają klucza wcale - wołacz, który porównuje wiadomość 1:1
 * (`t.deepEqual`), nie widzi zmiany kształtu.
 */
export interface ActiveSessionMessage {
    parentConversationText?: string;
    role: SessionRole;
    content: string;
    seq: number | null;
    toolCallId?: string;
    toolCalls?: SessionToolCall[];
    question?: SessionQuestion;
    /** Zamrożony blok `<context>`/`<kontekst>` wiadomości użytkownika (v2.8); nieobecny w starszych sesjach. */
    contextBlock?: string;
    timezoneOffset?: number;
    /** Jawne pochodzenie maszyny z `context_block`; `human` nigdy nie jest odtwarzane z pliku. */
    origin?: 'machine';
    /** Kto napisał odpowiedź (pole `**model:**`); `platform: null` = zapis sprzed dopisania dostawcy. */
    writtenBy?: SessionAuthor;
}

/** Autor odpowiedzi. Strukturalnie, bez importu z `modules/models`. */
export interface SessionAuthor {
    platform: string | null;
    model: string;
}

/**
 * Frontmatter pliku sesji po sparsowaniu. Wartości są WIELOKSZTAŁTNE, bo taki jest
 * plik na dysku: skalary (`created`, `agent`, `covered_by_l1`), booleany/null po
 * `JSON.parse`, oraz listy `- item` zbierane do tablicy stringów.
 */
export type SessionFrontmatter = Record<string, string | number | boolean | null | string[]>;

/** Streszczenie starszej części rozmowy, które miał w oknie agent (zdarzenie `context_summary`). */
export interface SessionContextSummary {
    text: string;
    /** Które to streszczenie tej rozmowy. */
    count: number;
    emergency: boolean;
    /** Ile wiadomości zostało wtedy w oknie. */
    kept: number;
    /** Ile początkowych wiadomości z `messages` zastępuje; reszta idzie do okna. */
    covered: number;
}

/** Wynik czytania pliku aktywnej sesji (kanon formatu). */
export interface ParsedActiveSession {
    subTaskHistory?: unknown[];
    /** Biegi pomocników, których wynik prowadzący już dostał (`sub-result:<runId>`), także gdy wiadomość potem usunięto. */
    deliveredResults?: string[];
    contextSummary?: SessionContextSummary;
    messages: ActiveSessionMessage[];
    metadata: SessionFrontmatter;
    summary: string | null;
}

/**
 * Role, które format sesji traktuje jako granice wiadomości (nagłówki `## Rola`).
 * Wspólne dla OBU czytników (`parseActiveSession` tu, `parseSessionFile` w `sessionParser.js`),
 * żeby nie rozjechały się w czasie.
 *
 * Parser BEZ whitelisty brał KAŻDY nagłówek `## X` z TREŚCI wiadomości
 * (np. sekcję "## Wyniki" w odpowiedzi agenta) za nową wiadomość z rolą "wyniki"
 * - a API odrzuca nieznane role (DeepSeek: "unknown variant 'wyniki'").
 */
export const KNOWN_ROLES = new Set<string>(['system', 'user', 'assistant', 'tool']);

/**
 * Nazwy pól event-logu, w kolejności zapisu. Nagłówek bloku jest granicą wiadomości,
 * pola są jego zawartością.
 *
 * To jest JEDNA lista dla trzech rzeczy: (1) kolejność pól w `formatSessionEvent`,
 * (2) escapowanie linii treści, które udają etykietę pola. Czytnik oddziela nowe
 * pola nagłówka (HEADER_FIELDS) od starych delimiterów treści (BODY_LABELS_ALT),
 * aby dodana nazwa metadanych nie ucinała nieescapowanej wiadomości legacy.
 */
export const EVENT_FIELDS: EventFieldName[] = [
    'epoch',
    'message_id',
    'removed_messages',
    'removed_ranges',
    'parent_conversation_text',
    'content',
    'tool',
    'args',
    'result',
    'model',
    'tokens',
    'duration_ms',
    'role',
    'prompt',
    'tool_call_id',
    'tool_calls',
    'sub_task_history',
    'question',
    'seq',
    'context_block',
];

/** context_block is found via its role prefix, so its label remains literal in user text. */
const EVENT_DELIMITERS = EVENT_FIELDS.filter(field => field !== 'context_block');
const FIELD_LABELS_ALT = EVENT_DELIMITERS.join('|');
export const HEADER_FIELDS = new Set(['epoch', 'message_id', 'removed_messages', 'removed_ranges', 'parent_conversation_text']);
const BODY_LABELS_ALT = EVENT_DELIMITERS.filter(field => !HEADER_FIELDS.has(field)).join('|');

/**
 * Linia będąca DOKŁADNIE etykietą znanego pola (`**result:**`, z opcjonalnymi spacjami
 * na końcu). Tylko taka linia jest granicą pola w bloku eventu, więc tylko taką
 * escapujemy - `**result:** coś jeszcze` w treści nic nie psuje.
 */
const FIELD_LABEL_LINE_RE = new RegExp(
    `(^|\\n)(\\*\\*(?:${FIELD_LABELS_ALT}):\\*\\*[ \\t]*)(?=\\n|$)`,
    'g',
);

/** Lustro `FIELD_LABEL_LINE_RE` dla treści już zescapowanej (`\\**result:**`). */
const ESCAPED_FIELD_LABEL_LINE_RE = new RegExp(
    `(^|\\n)\\\\(\\*\\*(?:${FIELD_LABELS_ALT}):\\*\\*[ \\t]*)(?=\\n|$)`,
    'g',
);

/**
 * Lookahead kończący treść: następna etykieta starego pola, sama w linii.
 * Nowe pola nagłówka są rozpoznawane wyłącznie w prefiksie eventu.
 * Zawężenie do znanych etykiet ma skutek uboczny na plikach legacy:
 * nieznana bold-etykieta w treści (np. `**Uwaga:**`) PRZESTAJE ucinać pole. To poprawa.
 */
const FIELD_END_LOOKAHEAD = `(?=\\n\\*\\*(?:${BODY_LABELS_ALT}):\\*\\*[ \\t]*(?:\\n|$)|\\s*$)`;

/**
 * Escapuje linie, które w pliku sesji wyglądałyby jak granica wiadomości.
 * `\## ` renderuje się w Markdown jako zwykłe "## ", a `unescapeActiveText` to odkręca.
 *
 * ⚠️ ZNANA, ŚWIADOMA NIEDOSKONAŁOŚĆ: schemat nie escapuje samego backslasha, więc treść
 * z LITERALNYM `\## ` na początku linii wróci z odczytu jako `## `. Naprawa wymagałaby zmiany
 * formatu po stronie pisarza B (i tym samym odczytu starych plików).
 *
 */
export function escapeActiveText(text: string): string {
    return text.replace(/(^|\n)## /g, '$1\\## ');
}

/**
 * Odwrotność `escapeActiveText`. Na treści bez escapów to no-op (dlatego wolno ją
 * puszczać także na LEGACY blokach event-logu, które nigdy nie były escapowane).
 */
export function unescapeActiveText(text: string): string {
    return text.replace(/(^|\n)\\## /g, '$1## ');
}

/**
 * Escape treści JEDNEGO pola eventu: najpierw granice bloku (`## `), potem linie, które
 * są dokładnie etykietą znanego pola (`**result:**` → `\**result:**`).
 *
 * Ta druga rzecz to domknięcie dziury bliźniaczej do `## `:
 * wynik narzędzia zawierający linię `**result:**` UCINAŁ pole przy odczycie, bo lookahead
 * `extractEventField` brał ją za początek następnego pola.
 */
export function escapeEventFieldText(text: string): string {
    return escapeActiveText(text).replace(FIELD_LABEL_LINE_RE, '$1\\$2');
}

/**
 * Odwrotność części „etykiety pól" z `escapeEventFieldText`. Osobno od
 * `unescapeActiveText`, bo kolejność odkręcania musi być odwrotna do escapowania:
 * pisarz robi (`## ` → etykiety), czytnik (etykiety → `## `).
 * Na treści bez escapów to no-op (legacy bloki), jak cała para.
 */
export function unescapeEventFieldLabels(text: string): string {
    return text.replace(ESCAPED_FIELD_LABEL_LINE_RE, '$1$2');
}

function sizeInKb(length: number): number {
    return Math.max(1, Math.round(length * 3 / 4 / 1024));
}

/** Redaguje obrazowe data-URL w tekstowej wartości pola. */
export function redactInlineImages(value: string): string {
    return value.replace(/data:image(?:\\\/|\/)([A-Za-z0-9.+-]+);base64,((?:[A-Za-z0-9+=]|\\\/|\/)+)/g,
        (_match, subtype: string, base64: string) => `[image image/${subtype} ~${sizeInKb(base64.replace(/\\/g, '').length)} kB]`);
}

function redactSessionValue(this: Record<string, unknown>, key: string, value: unknown): unknown {
    if (key === 'base64' && typeof value === 'string' && value.length >= 16) {
        const mime = typeof this.mime === 'string' && this.mime.startsWith('image/') ? this.mime
            : typeof this.format === 'string' ? `image/${this.format}` : null;
        return mime ? `[image ${mime} ~${sizeInKb(value.length)} kB]` : `[binary ~${sizeInKb(value.length)} kB]`;
    }
    return typeof value === 'string' ? redactInlineImages(value) : value;
}

/**
 * Mask the context block text BEFORE it becomes JSON: once JSON.stringify escapes quotes
 * (`password: \"secret\"`), the field-name mask no longer recognises the value. Only the
 * serialized copy for disk is masked; the in-memory event keeps the original text.
 */
function maskContextBlockForDisk(value: unknown): unknown {
    if (typeof value === 'string') return maskSensitiveData(value);
    if (value && typeof value === 'object' && !Array.isArray(value) && 'text' in value && typeof value.text === 'string') {
        return { ...value, text: maskSensitiveData(value.text) };
    }
    return value;
}

const CONTEXT_BLOCK_SECTION_RE = /(^|\r?\n)(\*\*role:\*\*\r?\n\r?\nuser\r?\n\r?\n\*\*context_block:\*\*\r?\n\r?\n)([\s\S]*?)(?=\r?\n## |$)/g;
const CONTEXT_BLOCK_KEYS = new Set(['text', 'timezoneOffset', 'origin']);

function isSerializedContextBlock(raw: string): boolean {
    try {
        const value: unknown = JSON.parse(raw.trim());
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        if (!('text' in value) || typeof value.text !== 'string') return false;
        return Object.keys(value).every(key => CONTEXT_BLOCK_KEYS.has(key));
    } catch {
        return false;
    }
}

/**
 * Maskuje gotowy tekst zdarzenia albo pliku sesji, pomijając już zamaskowane pole `context_block`.
 * Drugie maskowanie na gotowym JSON-ie skleiłoby hasło z końcowymi znacznikami (`\n</vault_content>\n</context>`).
 */
export function maskSessionContent(text: string): string {
    if (!text.includes('**context_block:**')) return maskSensitiveData(text);
    CONTEXT_BLOCK_SECTION_RE.lastIndex = 0;
    let out = '';
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = CONTEXT_BLOCK_SECTION_RE.exec(text)) !== null) {
        const prefix = match[1] + match[2];
        const payload = match[3];
        const blockStart = match.index + prefix.length;
        if (!isSerializedContextBlock(payload)) continue;
        out += maskSensitiveData(text.slice(last, blockStart));
        out += payload;
        last = blockStart + payload.length;
    }
    if (last === 0) return maskSensitiveData(text);
    return out + maskSensitiveData(text.slice(last));
}

/**
 * Formatuje JEDEN blok event-logu (format A).
 *
 * Treść KAŻDEGO pola (po ewentualnym `JSON.stringify`) przechodzi przez
 * `escapeEventFieldText`, więc żadna treść nie może udawać ani granicy bloku (`## `),
 * ani granicy pola (`**result:**`). Bez tego `## User` w cytowanym tekście rozbijał
 * wiadomość na dwie, a linia `**result:**` ucinała pole.
 *
 * Nagłówek (`## <ISO> - <typ>`) NIE jest escapowany - to nasza własna, kontrolowana linia,
 * a `type` pochodzi z kodu (nie od usera ani modelu). `seq` też NIE przechodzi przez escape:
 * to nasza liczba, nie treść.
 *
 * @param type - typ zdarzenia (`user_message`, `agent_message`, `mcp_call`, ...)
 * @param event - surowe zdarzenie (pola wg `EVENT_FIELDS`; `seq` = numer w pliku)
 * @param timestamp - ISO timestamp zdarzenia
 * @returns blok gotowy do dopisania (kończy się `\n`)
 */
export function formatSessionEvent(
    type: string,
    event: SessionEvent | null | undefined,
    timestamp: string,
): string {
    const title = String(type).replace(/_/g, ' ');
    const lines: string[] = [`## ${timestamp} — ${title}`, ''];
    const add = (label: EventFieldName, value: unknown) => {
        if (value === undefined || value === null || value === '') return;
        // `seq` jest liczbą pisarza, nie treścią - bez escape, bez JSON.stringify.
        if (label === 'seq') {
            if (typeof value !== 'number' || !Number.isFinite(value)) return;
            lines.push('**seq:**', '', String(value), '');
            return;
        }
        const redact = !(label === 'content' && (type === 'user_message' || type === 'agent_message'));
        const prepared = label === 'context_block' ? maskContextBlockForDisk(value) : value;
        const serialized = typeof prepared === 'string' ? prepared : JSON.stringify(prepared, redact ? redactSessionValue : undefined, 2);
        const text = redact ? redactInlineImages(serialized) : serialized;
        lines.push(`**${label}:**`);
        lines.push('');
        lines.push(escapeEventFieldText(text));
        lines.push('');
    };

    for (const field of EVENT_FIELDS) {
        if (type === 'user_message' && event?.context_block !== undefined) {
            // 2.7.1 does not recognize context_block. Its last known field absorbs the
            // extension, so give it a role field that user_message readers do not need.
            if (field === 'role') continue;
            if (field === 'context_block') add('role', 'user');
        } else if (field === 'context_block') continue;
        add(field, event?.[field]);
    }
    return `${lines.join('\n')}\n`;
}

/**
 * Największy `**seq:**` w pliku (0 = brak numeracji, np. plik legacy albo świeży).
 *
 * Służy do inicjalizacji licznika numeracji po restarcie Obsidiana - dalej numer
 * idzie z cache w pamięci (`AgentMemory._nextSeq`), bez ponownego skanu.
 *
 * Wymaga BLOKOWEGO kształtu pola (etykieta sama w linii, wartość niżej), więc linia
 * `**seq:** 5` wklejona w treść wiadomości nie podbija licznika, a linia będąca samą
 * etykietą jest w treści zescapowana (`\**seq:**`) i też nie łapie się na `^`.
 *
 * @param text - zawartość pliku sesji
 */
export function maxSeq(text: string | null | undefined): number {
    const body = (text || '').replace(/\r\n/g, '\n');
    const re = /^\*\*seq:\*\*[ \t]*\n\s*(\d+)/gm;
    let max = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(body)) !== null) {
        const value = Number(match[1]);
        if (Number.isFinite(value) && value > max) max = value;
    }
    return max;
}

function normalizeSessionText(text: string): string {
    return text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

/** Shared physical block boundaries for identity resolution and message parsing. */
export const SESSION_BLOCK_BOUNDARY = /(?:^|\n)## /;

function* sessionBlocks(text: string): Generator<{ rawHeader: string; rawBody: string }> {
    const body = normalizeSessionText(text).replace(/^---\n[\s\S]*?\n---\n*/, '');
    for (const part of body.split(SESSION_BLOCK_BOUNDARY).slice(1)) {
        if (!part.trim()) continue;
        const splitIndex = part.indexOf('\n');
        yield {
            rawHeader: splitIndex === -1 ? part : part.slice(0, splitIndex),
            rawBody: splitIndex === -1 ? '' : part.slice(splitIndex + 1),
        };
    }
}

/** Nagłówek bloku zdarzenia: `<ISO> — <typ>`. */
function isEventHeader(header: string): boolean {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\s[—-]\s/.test(header.trim());
}

function isSessionEpochEvent(header: string): boolean {
    return isEventHeader(header) && eventTypeFromHeader(header) === 'session_epoch';
}

/** L1 working projection: normalize like the parser, retaining unknown text. */
export function withoutSessionEpochEvents(content: string): string {
    return normalizeSessionText(content).split(/(?=^## )/m).filter(block => {
        if (!block.startsWith('## ')) return true;
        return !isSessionEpochEvent(block.split('\n', 1)[0].slice(3));
    }).join('');
}

/**
 * Tekst pliku, którego parser NIE rozumie: bez frontmattera, bloków zdarzeń i bloków ról.
 * Dla pliku bez ani jednej wiadomości to jedyny materiał na streszczenie. Rozpoznane bloki
 * odpadają, bo parser już zdecydował, że nie są rozmową (audyt narzędzi, wiadomości usunięte
 * przez użytkownika).
 */
export function unrecognizedSessionText(content: string): string {
    // Archiwum bez wiadomości trzyma surowe body razem z BOM-em, więc BOM bywa też ZA frontmatterem.
    const body = normalizeSessionText(normalizeSessionText(content).replace(/^---\n[\s\S]*?\n---\n*/, ''));
    return body.split(/(?=^## )/m).filter(block => {
        if (!block.startsWith('## ')) return true;
        const header = block.split('\n', 1)[0].slice(3);
        return !isEventHeader(header) && !KNOWN_ROLES.has(header.trim().toLowerCase());
    }).join('').trim();
}

/** Treść ostatniego zdarzenia o tym `message_id`; `undefined` = pliku jeszcze go nie ma. */
export function recordedEventContent(content: string, messageId: string): string | undefined {
    // Tani test przed rozbiorem bloków: prawie każdy dopisek jest nowy.
    if (!messageId || !content.includes(messageId)) return undefined;
    let found: string | undefined;
    for (const { rawBody } of sessionBlocks(content)) {
        if (rawBody.includes(messageId) && extractEventField(rawBody, 'message_id') === messageId) {
            found = unescapeActiveText(extractEventField(rawBody, 'content'));
        }
    }
    return found;
}

/** Valid frontmatter wins; otherwise the first valid event in file order wins. */
export function resolveSessionEpoch(content: string): SessionEpoch | null {
    const frontmatterEpoch = parseSessionEpoch(parseFrontmatter(normalizeSessionText(content)).epoch);
    if (frontmatterEpoch) return frontmatterEpoch;
    for (const { rawHeader, rawBody } of sessionBlocks(content)) {
        if (!isSessionEpochEvent(rawHeader)) continue;
        const epoch = parseSessionEpoch(extractEventField(rawBody, 'epoch'));
        const seq = seqFromEvent(rawBody);
        if (epoch && seq !== null && Number.isSafeInteger(seq) && seq > 0) return epoch;
    }
    return null;
}

/**
 * Czyta plik aktywnej sesji JEDNYM przebiegiem, klasyfikując KAŻDY blok `## ...` osobno.
 *
 * Dlaczego jeden przebieg, a nie „dwa parsery i sklej": produkcyjna sekwencja to
 * append × N → autozapis NADPISUJE plik transkryptem → dalsze appendy doklejają eventy,
 * czyli plik jest MIESZANY (B + ogon A). Parser samego formatu A na takim pliku zwróciłby
 * sam ogon eventów (na format B spada dopiero przy ZERZE wiadomości), a pierwszy autozapis
 * po restore nadpisałby plik tą okrojoną wersją = TRWAŁA UTRATA rozmowy. Sklejanie dwóch
 * parserów też nie działa: parser B wciąga bloki eventowe do treści ostatniej wiadomości,
 * więc te same zdania wracałyby podwójnie.
 *
 * Kolejność klasyfikacji bloku:
 *  a) SUROWY nagłówek jest znaną rolą (`user`/`assistant`/`system`/`tool`) → wiadomość
 *     transkryptowa (z unescape `\## ` → `## `). Sprawdzane PRZED `_eventTypeFromHeader`,
 *     bo jego regex ucina w nagłówku wszystko do myślnika włącznie.
 *  b) blok niesie pole eventowe (`**content:**` / `**result:**` / `**prompt:**`) → wiadomość
 *     eventowa (rola z typu eventu albo z pola `**role:**`), treść przez unescape -
 *     lustro escapowania z `formatSessionEvent`. Na legacy blokach (nigdy nie escapowanych)
 *     unescape jest no-opem.
 *  c) ani rola, ani pole eventowe → to NIE jest granica wiadomości, tylko nagłówek w treści
 *     poprzedniej (np. `## Wyniki` w odpowiedzi agenta). Doklejamy go tam z powrotem -
 *     zasada „nic nie ginie".
 *
 * Plik pusty / sam frontmatter daje 0 wiadomości - na tym stoi pruning naprawdę pustych
 * wpisów (`_pruneEmptyActiveSessionFromState` w modules/chat). Kontrakt nietykalny.
 *
 * Dziennik pomocników zostaje w pliku, ale wiadomością nie jest (`parseSessionRecords`).
 *
 * Każda wiadomość niesie DODATKOWO `seq`: numer zdarzenia z pola `**seq:**`
 * albo `null` (wiadomość transkryptowa, blok legacy bez numeracji). Rozszerzenie jest
 * ADDYTYWNE - konsument `{role, content}` (`_restoreActiveSession` → `addMessage`) nie
 * wymagał zmian.
 *
 * @param text - zawartość pliku
 */
export function parseActiveSession(text: string | null | undefined): ParsedActiveSession {
    const { messages, contextSummary, ...rest } = parseSessionRecords(text);
    const conversation = messages.filter(message => !isSubRunRecord(message));
    // Zakres streszczenia jest w pliku policzony razem z dziennikiem pomocników.
    const covered = messages.slice(0, contextSummary?.covered ?? 0).filter(message => !isSubRunRecord(message)).length;
    return { ...rest, ...(contextSummary && covered ? { contextSummary: { ...contextSummary, covered } } : {}), messages: conversation };
}

/**
 * Wszystkie wpisy, którym należy się miejsce i numer `legacy:N`: rozmowa razem z dziennikiem pomocników
 * (`isSubRunRecord`). Tylko dla pisarza pliku i zakresu streszczenia, bo oba zapisują pozycje z tej listy
 * i czyta je też starsza wtyczka. Rozmowę daje `parseActiveSession`.
 */
export function parseSessionRecords(text: string | null | undefined): ParsedActiveSession {
    const result: ParsedActiveSession = {
        messages: [],
        metadata: {},
        summary: null
    };
    if (!text) return result;

    result.metadata = parseFrontmatter(normalizeSessionText(text));
    result.metadata.epoch = resolveSessionEpoch(text);
    // Ostatnia wiadomość była transkryptowa? (decyduje, czy doklejka idzie przez unescape)
    let lastWasTranscript = false;
    // Ostatni rozpoznany blok to `mcp_call`: na telefonie jest on ukrytą wiadomością `tool`, więc
    // doklejka po nim trafiała do niej, nie do poprzedniej widocznej wiadomości. Tu odrzucamy ją.
    let afterMcpCall = false;
    let ordinal = 0;
    const deleted = new Set<string>();
    // Numeracja `legacy:N` jest licznikiem WSZYSTKICH rozpoznanych bloków (także tych, które
    // nie wracają do transkryptu): telefon zapisuje te numery w `messages_removed`.
    const takeId = (explicitId = '') => {
        const id = explicitId || `legacy:${++ordinal}`;
        if (explicitId) ordinal++;
        return id;
    };
    const recorded = new Map<string, ActiveSessionMessage>();
    // Paragony tur bez identyfikatora (zapis sprzed 2.6) z numerem swojej tury.
    const oldTurnRuns = new Map<ActiveSessionMessage, string>();
    const addMessage = (message: ActiveSessionMessage, explicitId = '', transcript = false) => {
        const id = takeId(explicitId);
        bindSessionMessageId(message, id);
        if (deleted.has(id)) return;
        const earlier = explicitId ? recorded.get(explicitId) : undefined;
        if (explicitId) recorded.set(explicitId, message);
        const place = earlier ? result.messages.indexOf(earlier) : -1;
        if (place >= 0) {
            // Paragon rośnie w trakcie tury i zostawia w pliku kolejne wersje; każda inna powtórka jest tą samą wiadomością.
            if (isTurnReceipt(earlier) && isTurnReceipt(message)) result.messages[place] = message;
            else recorded.set(explicitId, earlier!);
            return;
        }
        // Dwa sąsiednie paragony bez identyfikatorów to zapis sprzed 2.6: dwie wersje tego samego, liczy się ostatnia.
        // Transkrypt (archiwum) nie zna identyfikatorów, a paragony dwóch tur stają w nim obok siebie, gdy pytanie między
        // nimi usunięto, więc tam scala je tylko ta sama treść. Numer `legacy:N` zużywają oba, bo używają go usunięcia.
        const previous = result.messages.at(-1);
        if (previous && isTurnReceipt(message) && isTurnReceipt(previous)) {
            const named = [id, sessionMessageId(previous)].filter(one => !one.startsWith('legacy:')).length;
            const oldEvents = !named && !transcript && !lastWasTranscript;
            if (oldEvents || named < 2 && previous.content === message.content) result.messages.pop();
        }
        // Te same dwie wersje, gdy między nie zapisał się dziennik pomocnika. Wcześniejsza znika z rozmowy, ale zostaje na
        // liście wpisów: od pozycji na niej zależą numery `legacy:N` i odcisk streszczeń, a zdjęta wróciłaby po usunięciu późniejszej.
        const run = oldTurnRuns.get(message);
        if (run && previous && isSubRunRecord(previous)) {
            const earlierTurn = result.messages.filter(one => !isSubRunRecord(one)).at(-1);
            if (earlierTurn && oldTurnRuns.get(earlierTurn) === run) markSubRunRecord(earlierTurn);
        }
        result.messages.push(message);
    };

    for (const { rawHeader, rawBody } of sessionBlocks(text)) {
        // Identity control records never become messages, even with corrupt fields.
        if (isSessionEpochEvent(rawHeader)) continue;

        // (a) transkrypt
        const role = rawHeader.trim().toLowerCase();
        // `KNOWN_ROLES` to Set<string> (zbiór dzielony z sessionParser), więc `has`
        // nie zawęża typu - asercja przywraca wiedzę, którą właśnie sprawdziliśmy.
        if (KNOWN_ROLES.has(role)) {
            addMessage({ role: role as SessionRole, content: unescapeActiveText(rawBody.trim()), seq: null }, '', true);
            lastWasTranscript = true;
            afterMcpCall = false;
            continue;
        }

        if (eventTypeFromHeader(rawHeader) === 'messages_removed') {
            try {
                const ranges: unknown = JSON.parse(extractEventField(rawBody, 'removed_ranges') || '[]');
                if (Array.isArray(ranges)) for (const range of ranges as unknown[]) {
                    if (!range || typeof range !== 'object' || !('from' in range) || !('to' in range) || typeof range.from !== 'string' || typeof range.to !== 'string') continue;
                    const from = result.messages.findIndex(message => sessionMessageId(message) === range.from);
                    const to = result.messages.map(sessionMessageId).lastIndexOf(range.to);
                    if (from >= 0 && to >= from) for (const message of result.messages.slice(from, to + 1)) deleted.add(sessionMessageId(message));
                }
                const ids: unknown = JSON.parse(extractEventField(rawBody, 'removed_messages'));
                if (Array.isArray(ids) && ids.every((id: unknown): id is string => typeof id === 'string' && id.length > 0)) {
                    for (const id of ids) deleted.add(id);
                    // Streszczenie nadal mówiłoby o tym, co user usunął. Bez niego wraca pełna rozmowa.
                    if (result.messages.slice(0, result.contextSummary?.covered).some(message => deleted.has(sessionMessageId(message)))) delete result.contextSummary;
                    result.messages = result.messages.filter(message => !deleted.has(sessionMessageId(message)));
                }
            } catch { /* Corrupt control records are not model messages. */ }
            continue;
        }

        // Structural history never becomes a model message, even when corrupt.
        if (eventTypeFromHeader(rawHeader) === 'sub_task_history') {
            try {
                const record: unknown = JSON.parse(unescapeActiveText(extractEventField(rawBody, 'sub_task_history')));
                (result.subTaskHistory ??= []).push(record);
            } catch { /* A damaged history record must not destroy the conversation. */ }
            continue;
        }

        // Starsza wtyczka zna pole `content`, ale nie tę rolę, więc pomija cały blok i też nie liczy go do `legacy:N`.
        if (eventTypeFromHeader(rawHeader) === 'context_summary') {
            const summary = readSummaryRecord(unescapeActiveText(extractEventField(rawBody, 'content')),
                unescapeActiveText(extractEventField(rawBody, 'result')), result.messages);
            if (summary) result.contextSummary = summary;
            continue;
        }

        // (b) event-log
        const contentValue = extractEventField(rawBody, 'content')
            || extractEventField(rawBody, 'result')
            || extractEventField(rawBody, 'prompt');
        // v3: dwa pola bez `contentValue` liczą się MIMO TO jako wiadomość:
        //  - `tool_call_id` na `tool_result`, gdy narzędzie zwróciło PUSTY string (`result`
        //    znika z pliku - `formatSessionEvent` pomija pola `''` - ale wpis MUSI zostać, bo
        //    `assistant.tool_calls[]` obiecał odpowiedź dla tego id; bez tej gałęzi drugi
        //    tool_call z pary [call_1, call_2] zostawał NIEODPOWIEDZIANY, co provider odbija
        //    błędem 400, kod review BLOCKER #1),
        //  - `tool_calls` na `agent_message` wołającym WYŁĄCZNIE narzędzia (typowy kształt
        //    tool-calling, `content` puste) - bez tej gałęzi CAŁY blok znikał z restore, więc
        //    kolejny `tool_result` i tak zostawał sierotą (scenariusz z logu 2026-08-09,
        //    "every tool call ... was cut").
        const parentTextRaw = extractEventField(rawBody, 'parent_conversation_text');
        let parentConversationText: string | undefined;
        try {
            const parsed: unknown = JSON.parse(unescapeActiveText(parentTextRaw));
            if (parsed && typeof parsed === 'object' && 'text' in parsed && typeof parsed.text === 'string') parentConversationText = parsed.text;
        } catch { /* Legacy or invalid source text: omit it, never infer from attachment content. */ }
        const toolCallIdRaw = extractEventField(rawBody, 'tool_call_id');
        const toolCalls = parseSessionToolCalls(extractEventField(rawBody, 'tool_calls'));
        if (contentValue || toolCallIdRaw || toolCalls || parentConversationText !== undefined) {
            const eventRole = roleFromEvent(eventTypeFromHeader(rawHeader), rawBody);
            if (eventRole) {
                const question = parseSessionQuestion(extractEventField(rawBody, 'question'));
                const context = eventTypeFromHeader(rawHeader) === 'user_message' ? readMessageContext(rawBody) : undefined;
                const writtenBy = eventTypeFromHeader(rawHeader) === 'agent_message'
                    ? parseSessionAuthor(extractEventField(rawBody, 'model')) : undefined;
                // v3: `tool_call_id` (event `tool_result`) i `tool_calls` (event `agent_message`
                // z wywołaniami narzędzi) - klucz dokładany TYLKO gdy pole realnie jest w bloku,
                // żeby wiadomość bez nich zostawała bit w bit takim samym obiektem jak przed v3
                // (kontrakt: `t.deepEqual` na `{role, content, seq}` gdzie indziej w tym pliku).
                const messageId = extractEventField(rawBody, 'message_id');
                const message: ActiveSessionMessage = {
                    ...(parentConversationText !== undefined ? { parentConversationText } : {}),
                    role: eventRole,
                    content: unescapeActiveText(contentValue.trim()) + (question && eventTypeFromHeader(rawHeader) === 'agent_loop_partial'
                        ? `\n\n[Sub-agent question]\n${question.text}\n[Resolution]\n${JSON.stringify(question.resolution)}` : ''),
                    seq: seqFromEvent(rawBody),
                    ...(toolCallIdRaw ? { toolCallId: toolCallIdRaw } : {}),
                    ...(toolCalls ? { toolCalls } : {}),
                    ...(question ? { question } : {}),
                    ...context,
                    ...(writtenBy ? { writtenBy } : {}),
                };
                if (isSubRunEvent(eventTypeFromHeader(rawHeader), rawBody)) markSubRunRecord(message);
                else if (!messageId && isTurnReceipt(message)) {
                    const run = /^ {2}"run": (\d+)/m.exec(extractEventField(rawBody, 'result'))?.[1];
                    if (run) oldTurnRuns.set(message, run);
                }
                if (messageId.startsWith(SUB_RESULT_ID)) (result.deliveredResults ??= []).push(messageId.slice(SUB_RESULT_ID.length));
                addMessage(message, messageId);
                lastWasTranscript = false;
                afterMcpCall = false;
                continue;
            }
            // `mcp_call` to zdarzenie audytowe (nie wraca do transkryptu), ale zużywa numer
            // `legacy:N` dokładnie tam, gdzie linia telefonowa tworzyła z niego wiadomość
            // (ten sam warunek wejścia co wyżej) - inaczej numery z `messages_removed`
            // zapisane na dysku wskazywałyby po scaleniu inny blok.
            if (eventTypeFromHeader(rawHeader) === 'mcp_call') {
                takeId(extractEventField(rawBody, 'message_id'));
                lastWasTranscript = false;
                afterMcpCall = true;
                continue;
            }
            // Rola nierozpoznana. Blok z prawdziwym polem eventowym (`content`/`result`/
            // `prompt`) jest NIEDWUZNACZNIE zamierzonym eventem (`user_message`/`agent_message`/
            // `tool_result`/`mcp_call`/`subagent_*` ZAWSZE rozwiązują rolę - patrz
            // `roleFromEvent` - więc nierozpoznanie tu znaczy typ naprawdę nieznany), więc
            // pomijamy go jak dotąd, NIE doklejając do poprzedniej wiadomości (kontrakt:
            // "event z jawną rolą i nieznanym typem" test wyżej).
            //
            // Blok, który dostał się tutaj TYLKO przez `toolCallIdRaw`/`toolCalls` (bez
            // żadnego realnego pola treści) i którego rola się NIE rozwiązała, prawie na
            // pewno NIE jest prawdziwym v3 eventem - `agent_message`/`tool_result` MAJĄ
            // zawsze rozwiązywalną rolę wprost z typu (pierwsza gałąź `roleFromEvent`), więc
            // rola nierozpoznana tu oznacza w praktyce legacy treść, która przypadkiem
            // zawiera literalny fragment `**tool_calls:**`/`**tool_call_id:**` (pre-v3 pliki
            // nigdy nie escapowały tych etykiet, bo `EVENT_FIELDS` ich jeszcze nie znało).
            // Kod review MINOR #5: taki fragment ma wrócić do poprzedniej wiadomości jak
            // KAŻDY inny nierozpoznany nagłówek (case (c) niżej), nie zniknąć bezpowrotnie.
            if (contentValue) continue;
        }

        // (c) nagłówek z treści wiadomości - wraca tam, skąd przyszedł
        // Wyjątek: nagłówek z ISO-timestampem to EVENT bez pola treści (np. `mcp call`,
        // którego narzędzie zwróciło pustkę - `formatSessionEvent` pomija puste pola).
        // Taki blok pomijamy jak dotąd - doklejka zaśmieciłaby poprzednią wiadomość.
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawHeader.trim())) continue;
        if (afterMcpCall) continue; // doklejka należała do ukrytej wiadomości `tool` (telefon)
        const prev = result.messages[result.messages.length - 1];
        if (!prev) continue; // śmieć przed pierwszą wiadomością - pomijamy jak dotąd
        const head = rawHeader.trim();
        const tail = rawBody.trim();
        const restored = `## ${head}${tail ? `\n${tail}` : ''}`;
        const addition = lastWasTranscript ? unescapeActiveText(restored) : restored;
        prev.content = prev.content ? `${prev.content}\n${addition}` : addition;
    }

    return result;
}

/**
 * Wpis dziennika pomocnika (pisze go `SubAgentRunner`), a nie wypowiedź w rozmowie. Paragon dzieli typ z przerwaną turą
 * prowadzącego i różni się polem `run`: bieg pomocnika ma napis, tura numer. Nagłówek treści się nie nadaje, bo zależy
 * od języka i wersji. Paragon bez tego pola zostaje w rozmowie.
 */
function isSubRunEvent(type: string, body: string): boolean {
    return type === 'subagent_call' || type === 'subagent_error'
        || type === 'agent_loop_partial' && /^ {2}"run": "/m.test(extractEventField(body, 'result'));
}

/** Stały identyfikator powiadomienia o wyniku pomocnika; nadaje go dostawa w `modules/chat/chat/chat_streaming.ts`. */
const SUB_RESULT_ID = 'sub-result:';

function isTurnReceipt(message: ActiveSessionMessage | undefined): boolean {
    return message?.role === 'system' && readPartialReceipt(message.content) !== null;
}

/**
 * Typ zdarzenia z nagłówka bloku: `## 2026-07-30T10:32:41.240Z - user message` → `user_message`.
 */
export function eventTypeFromHeader(header: unknown): string {
    const normalized = String(header)
        .replace(/^.*\s[—-]\s*/, '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '_');
    return normalized || 'event';
}

/**
 * Wyciąga jedno pole `**<field>:**` z ciała bloku event-logu.
 *
 * Zwraca treść po odkręceniu escapów ETYKIET (`\**result:**` → `**result:**`), ale BEZ
 * odkręcania `## ` - to robi `parseActiveSession` na końcu (kolejność odwrotna do pisarza).
 * Koniec pola wyznacza wyłącznie ZNANA etykieta stojąca sama w linii (`FIELD_END_LOOKAHEAD`).
 *
 * Początek pola jest zakotwiczony na początku linii (`(?:^|\n)`, bez flagi `i`) - DOKŁADNIE
 * tak samo jak `FIELD_LABEL_LINE_RE`, którego używa pisarz (`escapeEventFieldText`) do
 * escapowania linii-etykiet w treści. Bez tej kotwicy i tej samej wielkości liter etykieta
 * pola WCZEŚNIEJSZEGO w `EVENT_FIELDS` osadzona w środku treści pola PÓŹNIEJSZEGO (np. wynik
 * narzędzia niosący linię `**Content:**`) była brana za prawdziwy początek pola - i to nawet
 * gdy pisarz linię zescapował, bo escape sam nie blokował dopasowania bez kotwicy.
 *
 * @returns treść pola albo ''
 */
export function extractEventField(body: string, field: string): string {
    // New metadata is a contiguous prefix BEFORE any old event field. A literal
    // metadata label in content is never a delimiter, even in an unescaped legacy event.
    if (HEADER_FIELDS.has(field)) {
        let rest = body.trimStart();
        while (rest) {
            const label = rest.match(/^\*\*([a-z_]+):\*\*\n\n/);
            if (!label || !HEADER_FIELDS.has(label[1])) return '';
            const value = rest.slice(label[0].length);
            const end = value.search(new RegExp(`\\n\\*\\*(?:${FIELD_LABELS_ALT}):\\*\\*[ \\t]*(?:\\n|$)`));
            const raw = end < 0 ? value : value.slice(0, end);
            if (label[1] === field) return unescapeEventFieldLabels(raw).trim();
            if (end < 0) return '';
            rest = value.slice(end).trimStart();
        }
        return '';
    }
    const pattern = new RegExp(`(?:^|\\n)\\*\\*${field}:\\*\\*\\n\\n([\\s\\S]*?)${FIELD_END_LOOKAHEAD}`);
    const match = body.match(pattern);
    if (!match) return '';
    return unescapeEventFieldLabels(match[1]).trim();
}

/**
 * Numer zdarzenia z pola `**seq:**` bloku event-logu. `null` = brak numeracji
 * (blok legacy sprzed v2 albo pole w nieznanym kształcie).
 */
function seqFromEvent(body: string): number | null {
    const raw = extractEventField(body, 'seq');
    if (!/^\d+$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
}

/**
 * Parsuje pole `**tool_calls:**` (JSON, pisany przez `formatSessionEvent` jako
 * `JSON.stringify(value, null, 2)` - patrz gałąź generyczna `add()`). Fail-soft:
 * JSON niepoprawny, nie-tablica, albo wpis bez `id`/`function.name` → `null` (blok
 * traktowany tak, jakby pola w ogóle nie było - restore nie ma prawa rzucić na
 * uszkodzonym/ręcznie edytowanym pliku sesji).
 */
function readMessageContext(body: string): Pick<ActiveSessionMessage, 'contextBlock' | 'timezoneOffset' | 'origin'> | undefined {
    // Read only the extension after the compatibility role field. A literal
    // context_block label inside a legacy message does not delimit its content.
    const raw = /^\*\*role:\*\*\n\nuser\n\n\*\*context_block:\*\*\n\n([\s\S]+)$/m.exec(body)?.[1];
    if (!raw) return undefined;
    try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== 'object' || !('text' in value) || typeof value.text !== 'string' || !value.text) return undefined;
        const timezoneOffset = 'timezoneOffset' in value && typeof value.timezoneOffset === 'number' && Number.isFinite(value.timezoneOffset)
            ? value.timezoneOffset : undefined;
        // Tylko `machine` jest odczytywane; brak znacznika i `human` dają dzisiejsze zachowanie,
        // bez nadawania przywilejów człowieka z pliku.
        const origin = 'origin' in value && value.origin === 'machine' ? 'machine' as const : undefined;
        return {
            contextBlock: value.text,
            ...(timezoneOffset !== undefined ? { timezoneOffset } : {}),
            ...(origin ? { origin } : {}),
        };
    } catch { return undefined; }
}

function parseSessionQuestion(raw: string): SessionQuestion | undefined {
    if (!raw) return undefined;
    try {
        const value: unknown = JSON.parse(unescapeActiveText(raw));
        if (!value || typeof value !== 'object' || !('text' in value) || typeof value.text !== 'string'
            || !('resolution' in value) || !value.resolution || typeof value.resolution !== 'object'
            || !('kind' in value.resolution)) return undefined;
        const resolution = value.resolution;
        const note = 'note' in value && typeof value.note === 'string' ? { note: value.note } : {};
        if (resolution.kind === 'no-answer') return { text: value.text, resolution: { kind: 'no-answer' }, ...note };
        if (resolution.kind === 'cancelled' && 'by' in resolution && 'reason' in resolution
            && (resolution.by === 'user' || resolution.by === 'lead' || resolution.by === 'system')
            && (resolution.reason === 'stop' || resolution.reason === 'unload' || resolution.reason === 'run-ended')) {
            return { text: value.text, resolution: { kind: 'cancelled', by: resolution.by, reason: resolution.reason }, ...note };
        }
    } catch { /* uszkodzone pole nie blokuje odczytu reszty sesji */ }
    return undefined;
}

/**
 * Pole `**model:**` ma dwa kształty: starszy to goła nazwa modelu, nowszy obiekt
 * `{platform, model}`. Dostawca siedzi w TYM SAMYM polu, a nie w nowej etykiecie, bo starsza
 * wtyczka na drugim urządzeniu nie zna nowych etykiet i dokleiłaby je do sąsiedniego pola.
 */
function parseSessionAuthor(raw: string): SessionAuthor | undefined {
    const text = raw.trim();
    if (!text) return undefined;
    if (!text.startsWith('{')) return text.length <= 200 && !text.includes('\n') ? { platform: null, model: text } : undefined;
    try {
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== 'object' || !('model' in value) || typeof value.model !== 'string' || !value.model) return undefined;
        const platform = 'platform' in value && typeof value.platform === 'string' && value.platform ? value.platform : null;
        return { platform, model: value.model };
    } catch { return undefined; }
}

function parseSessionToolCalls(raw: string): SessionToolCall[] | null {
    if (!raw) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const calls: SessionToolCall[] = [];
    for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') return null;
        const id = (entry as Record<string, unknown>).id;
        const fn = (entry as Record<string, unknown>).function;
        if (typeof id !== 'string' || !id) return null;
        if (!fn || typeof fn !== 'object') return null;
        const name = (fn as Record<string, unknown>).name;
        const args = (fn as Record<string, unknown>).arguments;
        if (typeof name !== 'string' || !name) return null;
        // Kod review MAJOR #2: `type` MUSI przetrwać round-trip - kanoniczny kształt
        // (`AgentLoop._streamOnce`, `apiToolCalls`) zawsze pisze `type: 'function'`, a
        // dostawcy OpenAI-compatible przepuszczają `tool_calls[]` do API bez zmian. Domyślne
        // `'function'`, gdy pole brakuje (plik ręczny / bardzo stary v3) - to jedyny typ, jaki
        // kontrakt OpenAI tool_calls dziś zna.
        const rawType = (entry as Record<string, unknown>).type;
        const type = typeof rawType === 'string' && rawType ? rawType : 'function';
        calls.push({
            id,
            type,
            function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) },
        });
    }
    return calls;
}

/**
 * Rola wiadomości dla bloku event-logu: z typu zdarzenia, a w ostatniej instancji
 * z jawnego pola `**role:**`. `null` = rola nierozpoznana (blok pomijany).
 *
 * Rola wpisu biegu suba służy już tylko miejscu na liście wpisów (`parseSessionRecords`); do rozmowy on nie wraca.
 *
 * ⚠️ **`subagent_error` MUSI mieć mapowanie z typu.** Oba zdarzenia biegu suba
 * niosą w polu `**role:**` ETYKIETĘ suba (`researcher`, `strategist`, czasem `system` z YAML-a),
 * a nie rolę wiadomości. Dla `subagent_call` typ rozstrzygał wcześniej niż pole, więc kolizja
 * była niewidoczna - `subagent_error` mapowania NIE MIAŁ, spadał do gałęzi `**role:**` i przy
 * etykiecie spoza `KNOWN_ROLES` dawał `null`, czyli parser POMIJAŁ cały blok: padnięty bieg
 * suba znikał z odtworzonej rozmowy, z konsolidacji, a przez `archiveActiveSession`
 * (transkrypt z `parsed.messages` + kasacja oryginału) także z dysku. Przy etykiecie `system`
 * było jeszcze gorzej - treść błędu wracała jako wiadomość SYSTEMOWA.
 */
function roleFromEvent(type: string, body: string): SessionRole | null {
    if (type === 'user_message') return 'user';
    if (type === 'agent_message') return 'assistant';
    if (type === 'mcp_call') return null;
    if (type === 'tool_result') return 'tool';
    if (type === 'subagent_call' || type === 'subagent_error') return 'assistant';
    const explicit = extractEventField(body, 'role').toLowerCase();
    if (KNOWN_ROLES.has(explicit)) return explicit as SessionRole;
    return null;
}

/**
 * Parse YAML frontmatter from a markdown file.
 * Returns an object with frontmatter fields, or {} if none.
 *
 * Mieszka tu, bo blok frontmattera jest częścią kontraktu pliku sesji (`created`/`updated`/
 * `messageCount`/`covered_by_l1`), a `parseActiveSession` musi go czytać bez `this`.
 * `AgentMemory._parseFrontmatter` DELEGUJE tutaj - jedno źródło, zero kopii
 * (metoda zostaje, bo wołają ją też `ArchiveWorkflow`, `chat_session` i `ReadTool`).
 *
 * BOM i CRLF (Windows, edytory zewnętrzne) czytane są jak zwykły LF: inaczej notatka traci
 * `description` i `type`.
 *
 * @param content - File content
 */
export function parseFrontmatter(content: string): SessionFrontmatter {
    const match = normalizeSessionText(content).match(/^---\n([\s\S]*?)\n---/);
    if (!match) return {};
    // `_lastKey` to pole ROBOCZE parsera (kotwica dla list `- item`), kasowane na końcu -
    // stąd osobny wariant typu, a nie zanieczyszczanie kontraktu `SessionFrontmatter`.
    const result: SessionFrontmatter & { _lastKey?: string } = {};
    for (const line of match[1].split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('- ')) {
            // Array item - append to last key
            if (result._lastKey) {
                if (!Array.isArray(result[result._lastKey])) {
                    result[result._lastKey] = [];
                }
                (result[result._lastKey] as string[]).push(trimmed.slice(2).trim());
            }
        } else if (trimmed.includes(':')) {
            const idx = trimmed.indexOf(':');
            const key = trimmed.slice(0, idx).trim();
            const val = trimmed.slice(idx + 1).trim();
            result[key] = val ? parseFrontmatterScalar(val) : [];
            result._lastKey = key;
        }
    }
    delete result._lastKey;
    result.epoch = parseSessionEpoch(result.epoch);
    return result;
}

/**
 * Skalar frontmattera: zdejmuje cudzysłowy, rozumie `true`/`false`/`null`.
 */
function parseFrontmatterScalar(value: string): string | boolean | null {
    const raw = value.trim();
    if (!raw) return '';
    if (
        (raw.startsWith('"') && raw.endsWith('"')) ||
        (raw.startsWith("'") && raw.endsWith("'")) ||
        raw === 'true' ||
        raw === 'false' ||
        raw === 'null'
    ) {
        try {
            // `JSON.parse` oddaje `any` - zawężamy do kształtów, które ta gałąź
            // realnie produkuje (cudzysłowy → string, `true`/`false` → boolean, `null`).
            return JSON.parse(raw) as string | boolean | null;
        } catch {
            return raw.replace(/^['"]|['"]$/g, '');
        }
    }
    return raw;
}
