import { sessionMessageId, bindSessionMessageId } from '../../memory/index.js';
import { isExpandedUserContent } from './messageEdit.js';
import type { AttachmentManager, MentionAutocomplete } from '../../ui-components/index.js';
import { fenceUntrusted, countTokensFromStats, countNonAsciiChars } from '../../../core/index.js';
import { ParentConversationProjection } from '../../sub-agents/index.js';
import { Summarizer, isInterruptedStream } from './Summarizer.js';
import { tm } from '../../../core/i18n/index.js';
// Prosto z DOMU sanitizera (modules/agent-loop) - żaden pass-through pośrednik go nie osłania.
import { sanitizeToolTranscript } from '../../agent-loop/index.js';
import { parseMemoryCandidates } from './memoryCandidates.js';
import { isArchiving } from '../archiveLock.js';
import { conversationFile, forgetConversationFile } from './conversationFile.js';
import { log } from '../../../core/utils/Logger.js';
import type { MobileEnvironment } from '../../prompts/index.js';
import type { SessionContextSummary, SessionHandoff } from '../../memory/index.js';
import type { LoopMessage } from '../../agent-loop/index.js';
import type { MemoryCandidate } from './memoryCandidates.js';
import { isForeignReasoning, isLocalPlatform } from '../../models/index.js';
import type { CacheMetadata, MessageAuthor, ModelRef } from '../../models/index.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';
import type { SummarizerModel, SummaryOptions } from './Summarizer.js';

/**
 * Blok treści multimodalnej. Dostawcy różnią się polami, więc typ opisuje DOKŁADNIE to, co
 * okno i czat realnie czytają (`type`, `text`, `image_url.url`); wszystkie pola opcjonalne,
 * bo ten sam typ przyjmuje bloki od każdego z nich. Zawężenie do konkretnego wariantu robią
 * predykaty w miejscu użycia (`b is TextContentBlock`).
 */
export interface ContentBlock {
    type?: string;
    text?: string;
    image_url?: { url: string };
}
/** Blok, który PRZESZEDŁ już kontrolę `type === 'text'`. */
export type TextContentBlock = ContentBlock & { text: string };
/** Blok, który PRZESZEDŁ już kontrolę `type === 'image_url'`. */
export type ImageContentBlock = ContentBlock & { image_url: { url: string } };

// SUFIT na wycenę obrazu w oknie kontekstu - realny koszt wizji u providerów to ~85-1600
// tokenów/obraz, nie proporcja do długości base64. Bez sufitu pełna długość base64 wysadzałaby
// `maxTokens` produkcyjny (100k) w JEDNYM `addMessage` dla obrazu 1,5 MB → hard limit →
// `_trimToolResultsAggressive` → `performSummarization(true)` (sztuczny strzał LLM) →
// `_trimOldestMessages` wycina obraz i całą rozmowę, zanim model je zobaczy. `_contentSize`
// (character-based, do decyzji "czy trimować stary wynik") to osobna oś od wyceny tokenów.
const IMAGE_TOKEN_CEILING = 1600;
function estimateImageTokens(url: string): number {
    return Math.min(Math.ceil(url.length / 4 / 1.2), IMAGE_TOKEN_CEILING);
}

const READ_CONTINUATION_MARKER = '[read continuation] ';
/** Tyle ostatnich wiadomości zostaje dosłownie po streszczeniu starszych. */
const KEPT_AFTER_SUMMARY = 4;
type ReadContinuation = {
    scope: 'vault' | 'memory';
    path: string;
    source_version: string;
    source_length: number;
    offset: number;
    effective_limit: number;
    next_offset: number;
    has_more: true;
    truncated: true;
};

function parseReadContinuation(text: string): ReadContinuation | null {
    let markerAt = -1;
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        // After a prior trim, only accept a standalone final continuation line. Parsing the
        // original JSON first prevents file content containing the marker from being trusted.
        const marker = new RegExp(`(?:^|\\r?\\n)\\[read continuation\\] ([^\\r\\n]+)$`).exec(text);
        if (!marker) return null;
        markerAt = marker.index;
        try { parsed = JSON.parse(marker[1]); } catch { return null; }
    }
    try {
        if (!parsed || typeof parsed !== 'object') return null;
        const record = parsed as Record<string, unknown>;
        const continuation = markerAt >= 0
            ? record
            : (record.success === true && record.has_more === true ? record : null);
        if (!continuation
            || (continuation.scope !== 'vault' && continuation.scope !== 'memory')
            || typeof continuation.path !== 'string'
            || typeof continuation.source_version !== 'string'
            || !/^sha256:[a-f0-9]{64}$/.test(continuation.source_version)
            || !Number.isInteger(continuation.source_length)
            || (continuation.source_length as number) < 0
            || !Number.isInteger(continuation.offset)
            || (continuation.offset as number) < 0
            || !Number.isInteger(continuation.effective_limit)
            || (continuation.effective_limit as number) < 1
            || !Number.isInteger(continuation.next_offset)
            || (continuation.next_offset as number) <= (continuation.offset as number)
            || (continuation.next_offset as number) > (continuation.source_length as number)
            || continuation.has_more !== true || continuation.truncated !== true) return null;
        return {
            scope: continuation.scope,
            path: continuation.path,
            source_version: continuation.source_version,
            source_length: continuation.source_length as number,
            offset: continuation.offset as number,
            effective_limit: continuation.effective_limit as number,
            next_offset: continuation.next_offset as number,
            has_more: true,
            truncated: true,
        };
    } catch {
        return null;
    }
}

function readContinuationSuffix(content: string): string {
    const continuation = parseReadContinuation(content);
    return continuation ? `\n${READ_CONTINUATION_MARKER}${JSON.stringify(continuation)}` : '';
}

/**
 * STATYSTYKI TEKSTU zamiast samego tekstu.
 *
 * Estymator (`core/utils/tokenCounter.ts`) potrzebuje z materiału dokładnie dwóch liczb:
 * długości i liczby znaków spoza ASCII. Obie są ADDYTYWNE po konkatenacji, więc okno kontekstu
 * może je trzymać per wiadomość i sumować, zamiast sklejać całą historię w jeden string
 * i skanować go od nowa przy KAŻDYM dopisku (`addMessage` robi to po każdym wyniku narzędzia!)
 * i przy KAŻDYM obrocie pętli awaryjnego przycinania (mierzone 590 ms przy 800 wiadomościach).
 * Wynik jest identyczny co do tokena — patrz `countTokensFromStats`.
 */
interface TextStats {
    chars: number;
    nonAscii: number;
}

/** Statystyki JEDNEJ wiadomości + odciski palca materiału, z którego powstały. */
interface MessageStats extends TextStats {
    imageTokens: number;
    /** Odciski: gdy któryś się zmieni, statystyki tej wiadomości liczymy od nowa. */
    contentRef: unknown;
    contentLen: number;
    toolCallsRef: unknown;
    toolCallsLen: number;
    reasoningRef: unknown;
    contextBlockRef: string | undefined;
    roleRef: string;
}

export interface ToolCall {
    id?: string;
    /** Nazwa narzędzia, gdy dostawca nie pakuje jej w `function`. */
    name?: string;
    /** Argumenty: string JSON albo już sparsowany obiekt — zależnie od dostawcy. */
    arguments?: string | Record<string, unknown>;
    function?: { name?: string; arguments?: string };
    [key: string]: unknown;
}

export interface RollingMessage extends LoopMessage {
    /** Przypomnienie dla modelu, które pętla dopisała z rolą `user`. */
    _nudge?: boolean;
    /** Proweniencja wiadomości (`core/security/messageOrigin.ts`); brak = maszyna. */
    origin?: 'human' | 'machine';
    /** Zamrożony blok `<context>`/`<kontekst>` doklejany do wiadomości użytkownika dopiero w `getMessagesForAPI`. */
    contextBlock?: string;
    /** Offset strefy czasowej (`Date.getTimezoneOffset()`) z chwili wysłania. */
    timezoneOffset?: number;
    userAttachments?: AttachmentManager['attachments'];
    userMentions?: ReturnType<MentionAutocomplete['getMentions']>;
    /** Tekst dla dymka, gdy różni się od treści wysyłanej do modelu (komentarz z notatki, delegacja). */
    displayText?: string;
    sessionMessageId?: string;
    tool_call_id?: string;
    content?: string | null | ContentBlock[];
    tool_calls?: ToolCall[];
    reasoning_content?: string;
    cache?: Partial<CacheMetadata> | null;
    /** Który model napisał tę odpowiedź. */
    writtenBy?: MessageAuthor;
    /** Godzina dopisana przez czat (render dymka). */
    timestamp?: string;
    /** Reakcje usera (kciuki) — pisane przez `chat_messages.addMessageActions`. */
    metadata?: { reaction?: 'positive' | 'negative' };
}

interface SummarizerLike {
    triggerThreshold: number;
    summarize(messages: RollingMessage[], previousSummary: string, options: SummaryOptions): Promise<string | null>;
}

/**
 * `interrupted` = Stop, zastąpienie strumienia albo rozmowa zmieniona w trakcie. `needs_consent` = zostało
 * tylko streszczenie w chmurze, na które użytkownik się nie zgodził. W obu okno zostało nietknięte.
 */
type CompressionOutcome = 'applied' | 'failed' | 'interrupted' | 'needs_consent';

/** Tura, która właśnie trwa na tym oknie. */
interface WindowTurn {
    signal: AbortSignal;
    /** Wybór zamrożony przy wysłaniu. */
    choice?: ConversationModelChoice;
}

interface TrimDetail { toolName: string; originalSize: number }

/** Wiadomość człowieka albo stara wiadomość z tekstem źródłowym wymaga `parentConversationText`. */
function parentConversationNeedsSource(message: { origin?: unknown; parentConversationText?: unknown; content?: unknown }): boolean {
    if (message.origin !== 'machine') return true;
    return typeof message.parentConversationText === 'string' || isExpandedUserContent(message.content);
}
interface TrimInfo {
    trimmed: number;
    details: TrimDetail[];
    savedChars: number;
    tokensBefore: number;
    tokensAfterTrim: number;
    totalTrimmed: number;
}
interface ContextTokenSources {
    system_tools?: number;
    systemTools?: number;
    mcp_tools_active?: number;
    mcpToolsActive?: number;
}
interface RollingWindowOptions {
    maxTokens?: number;
    systemPrompt?: string;
    summarizer?: SummarizerLike | null;
    modelProvider?: (() => SummarizerModel | null | undefined) | null;
    /** Drugi model do streszczenia, gdy pierwszy nie odpowiedział; `null` = nie ma innego. */
    fallbackModelProvider?: (() => SummarizerModel | null | undefined) | null;
    /** `true` = streszczenie wysłałoby tę rozmowę tam, na co użytkownik jeszcze się nie zgodził. */
    compressionBlocked?: (() => boolean) | null;
    /** Rozmowa tylko do odczytu (usunięty agent): nikt jej już nie streszcza. */
    isReadOnly?: (() => boolean) | null;
    /** Model w chmurze, którego streszczenie wymaga zgody; `null` = o nic nie trzeba pytać. */
    summaryConsent?: (() => ModelRef | null) | null;
    compressionPrompt?: string | null;
    triggerThreshold?: number;
    toolTrimThreshold?: number;
    onSummarized?: ((summary: string, count: number, messagesKept: number, isEmergency: boolean) => void) | null;
    onToolsTrimmed?: ((info: TrimInfo) => void) | null;
    emergencyContextProvider?: (() => string) | null;
    onMemoryCandidates?: ((candidates: MemoryCandidate[]) => unknown) | null;
    memoryIndexProvider?: (() => Promise<string>) | null;
}

/**
 * Rolling Window — zarządza historią rozmowy z limitem tokenów.
 *
 * DWUFAZOWA KOMPRESJA (jak Claude Code):
 * Faza 1: Skróć stare wyniki narzędzi — DARMOWE, bez API call.
 * Faza 2: Pełna sumaryzacja — DROGIE, API call. Tylko gdy Faza 1 nie wystarczyła.
 *
 * TRZY PROGI:
 * 1. toolTrimThreshold (0.7) — Faza 1: skróć tool results
 * 2. triggerThreshold (0.9) — Faza 2: pełna sumaryzacja
 * 3. HARD (100%) — awaryjna, w addMessage() gdy kontekst pełny
 *
 * LICZENIE TOKENÓW:
 * getCurrentTokenCount() liczy: system prompt + wiadomości + tool_calls + reasoning_content
 * + definicje narzędzi (tools schema) — cache'owane przez setToolDefinitionsTokens().
 * To jest osobny system od TokenTracker (który liczy in/out API usage).
 */
export class RollingWindow {
    removedMessageIds: string[] = [];
    removedMessageRanges: Array<{ from: string; to: string }> = [];
    parentConversation = new ParentConversationProjection();
    declare maxTokens: number;
    declare baseSystemPrompt: string;
    declare conversationSummary: string;
    declare summarizer: SummarizerLike | null;
    declare _modelProvider: (() => SummarizerModel | null | undefined) | null;
    declare _fallbackModelProvider: (() => SummarizerModel | null | undefined) | null;
    declare _compressionBlocked: (() => boolean) | null;
    declare _isReadOnly: (() => boolean) | null;
    declare _summaryConsent: (() => ModelRef | null) | null;
    declare _compressionPrompt: string | null;
    declare _triggerThreshold: number;
    declare _toolTrimThreshold: number;
    declare messages: RollingMessage[];
    declare _summarizationCount: number;
    declare _toolTrimCount: number;
    declare _toolDefinitionsTokens: number;
    declare _contextTokenSources: Required<Pick<ContextTokenSources, 'system_tools' | 'mcp_tools_active'>>;
    declare _lastSummarizationWasEmergency: boolean;
    declare onSummarized: RollingWindowOptions['onSummarized'];
    declare onToolsTrimmed: RollingWindowOptions['onToolsTrimmed'];
    declare emergencyContextProvider: RollingWindowOptions['emergencyContextProvider'];
    declare onMemoryCandidates: RollingWindowOptions['onMemoryCandidates'];
    declare memoryIndexProvider: RollingWindowOptions['memoryIndexProvider'];
    declare sessionPath: string;
    mobileEnvironment: MobileEnvironment | null | undefined;
    /**
     * Przekazanie z poprzedniej rozmowy. Decyzja zapada raz na okno: `undefined` = jeszcze nie
     * sprawdzono, `null` = ta rozmowa go nie dostaje. Idzie do promptu systemowego, nie do
     * `messages`: nie trafia więc do pliku sesji, streszczeń ani subów.
     */
    previousHandoff: SessionHandoff | null | undefined;
    /** Model i siła wybrane dla tej rozmowy; brak = domyślne. Zapis wyłącznie przez `setModelChoice`. */
    modelChoice: ConversationModelChoice | undefined;
    /** Wybór zmieniono w tym oknie, zanim rozmowa dostała plik; do zapisania przy pierwszej wysłanej wiadomości. */
    modelChoiceUnsaved = false;
    /** Jedyna kompresja w toku; następni chętni czekają na jej wynik. */
    _compression: { promise: Promise<CompressionOutcome>; abort: AbortController } | null = null;
    /** Ile wiadomości zostawiła ostatnia udana kompresja: przy tylu następna nic już nie zwolni. */
    _keptByCompression = 0;
    _turn: WindowTurn | null = null;
    /**
     * Kto napisał ostatnią odpowiedź tej rozmowy. Osobno od `messages`, bo kompresja potrafi wyciąć
     * wszystkie odpowiedzi, a pytanie „czy treść była już w chmurze" zostaje.
     */
    lastAuthor: MessageAuthor | undefined;
    /** Ostatni model lokalny, który odpowiadał w tej rozmowie. Raz ustawiony nie znika: treść sprzed chmury dalej tu jest. */
    localAuthor: ModelRef | undefined;
    /** Statystyki per wiadomość (klucz = obiekt wiadomości). */
    declare _msgStatsCache: WeakMap<object, MessageStats>;
    /** Statystyki promptu systemowego + odciski, z których powstały. */
    declare _promptStatsCache: (TextStats & { base: string; summary: string; emergency: boolean }) | null;
    /** Diagnostyka/testy: ile ZNAKÓW faktycznie przeskanowano od startu okna (dowód przyrostowości). */
    declare _statsScannedChars: number;
    /**
     * @param {Object} options
     * @param {number} options.maxTokens - Limit tokenów (default: 100000)
     * @param {string} options.systemPrompt - Opcjonalny prompt systemowy
     * @param {Object} options.summarizer - Opcjonalna instancja Summarizer (eager)
     * @param {Function} options.modelProvider - () => chatModel — lazy provider (gdy summarizer nie podany)
     * @param {number} options.triggerThreshold - Próg sumaryzacji Faza 2 (0.9 = 90%)
     * @param {number} options.toolTrimThreshold - Próg trimowania tool results Faza 1 (0.7 = 70%)
     * @param {Function} options.onSummarized - Callback(summary, count, messagesKept, isEmergency)
     * @param {Function} options.onToolsTrimmed - Callback(trimmedCount, totalTrimmed) — po Fazie 1
     * @param {Function} options.emergencyContextProvider - () => string — zwraca kontekst aktywnego taska (todos, plan)
     */
    constructor(options: RollingWindowOptions = {}) {
        this.maxTokens = options.maxTokens || 100000;
        this.baseSystemPrompt = options.systemPrompt || '';
        this.conversationSummary = '';
        this.summarizer = options.summarizer || null;
        this._modelProvider = options.modelProvider || null;
        this._fallbackModelProvider = options.fallbackModelProvider || null;
        this._compressionBlocked = options.compressionBlocked || null;
        this._isReadOnly = options.isReadOnly || null;
        this._summaryConsent = options.summaryConsent || null;
        // Resolved compression skeleton (agent>global>factory) - passed to the lazily-created
        // Summarizer. null → Summarizer uses its factory default.
        this._compressionPrompt = options.compressionPrompt || null;
        this._triggerThreshold = options.triggerThreshold || 0.9;
        this._toolTrimThreshold = options.toolTrimThreshold || 0.7;
        this.messages = [];
        this._summarizationCount = 0;
        this._toolTrimCount = 0;
        this._toolDefinitionsTokens = 0;
        // Tylko realnie zasilane źródła. memory_files/skills siedzą w system_prompt
        // (nie osobno), a *_deferred nigdy nie były zasilane — usunięte (nie kłam wierszem 0).
        this._contextTokenSources = {
            system_tools: 0,
            mcp_tools_active: 0,
        };
        this._lastSummarizationWasEmergency = false;
        this.onSummarized = options.onSummarized || null;
        this.onToolsTrimmed = options.onToolsTrimmed || null;
        this.emergencyContextProvider = options.emergencyContextProvider || null;
        // Rescue durable facts before compaction. Both injected from chat_session so
        // RollingWindow never reaches into modules/memory to WRITE - the callback does the save.
        this.onMemoryCandidates = options.onMemoryCandidates || null;   // (candidates) => Promise
        this.memoryIndexProvider = options.memoryIndexProvider || null; // () => Promise<string> brain.md index
        this.sessionPath = ''; // Ustawiane przez chat_view — ścieżka do zapisanej sesji
        // Pamięć statystyk (patrz `TextStats` na górze pliku).
        this._msgStatsCache = new WeakMap();
        this._promptStatsCache = null;
        this._statsScannedChars = 0;
    }

    // ─── STATYSTYKI TEKSTU (baza licznika tokenów) ───

    /** Dolicza tekst do akumulatora statystyk. JEDYNE miejsce, które skanuje znaki. */
    _addTextStats(acc: TextStats, text: string): void {
        if (!text) return;
        acc.chars += text.length;
        acc.nonAscii += countNonAsciiChars(text);
        this._statsScannedChars += text.length;
    }

    /**
     * Statystyki JEDNEJ wiadomości — z pamięci, gdy materiał się nie zmienił.
     *
     * Ważność sprawdzamy po TOŻSAMOŚCI pól (`content`, `tool_calls`, `reasoning_content`) plus
     * długości tablic: `content` bywa mutowany W MIEJSCU (Oczko dokłada blok obrazu do ostatniej
     * wiadomości usera przez `push`), a wtedy referencja zostaje ta sama, ale długość rośnie.
     * Podmiana treści (trim wyników narzędzi) daje nową referencję i też unieważnia wpis.
     */
    _messageStats(msg: RollingMessage): MessageStats {
        const contentLen = Array.isArray(msg.content) ? msg.content.length : -1;
        const toolCallsLen = Array.isArray(msg.tool_calls) ? msg.tool_calls.length : -1;
        const cached = this._msgStatsCache.get(msg);
        if (cached
            && cached.contentRef === msg.content
            && cached.contentLen === contentLen
            && cached.toolCallsRef === msg.tool_calls
            && cached.toolCallsLen === toolCallsLen
            && cached.reasoningRef === msg.reasoning_content
            && cached.contextBlockRef === msg.contextBlock && cached.roleRef === msg.role) {
            return cached;
        }

        const stats: MessageStats = {
            chars: 0,
            nonAscii: 0,
            imageTokens: this._contentImageTokens(msg.content),
            contentRef: msg.content,
            contentLen,
            toolCallsRef: msg.tool_calls,
            toolCallsLen,
            reasoningRef: msg.reasoning_content,
            contextBlockRef: msg.contextBlock,
            roleRef: msg.role,
        };
        this._addTextStats(stats, this._contentToTokenText(msg.content));
        if (msg.role === 'user' && msg.contextBlock) {
            const hasText = typeof msg.content === 'string'
                ? msg.content.length > 0
                : Array.isArray(msg.content) && msg.content.some(block => block.type === 'text' && typeof block.text === 'string' && block.text.length > 0);
            this._addTextStats(stats, msg.contextBlock + (hasText ? '\n\n' : ''));
        }
        if (msg.tool_calls) {
            for (const tc of msg.tool_calls) {
                if (tc.function?.arguments) this._addTextStats(stats, tc.function.arguments);
                if (tc.function?.name) this._addTextStats(stats, tc.function.name);
            }
        }
        if (msg.reasoning_content) this._addTextStats(stats, msg.reasoning_content);
        this._msgStatsCache.set(msg, stats);
        return stats;
    }

    /**
     * Statystyki promptu systemowego — z pamięci, dopóki nie zmienił się ani prompt bazowy,
     * ani streszczenie, ani tryb (te trzy składają `get systemPrompt`).
     * ⚠️ Zmiana JĘZYKA w trakcie sesji nie unieważnia wpisu (nagłówek `tm()` to kilka tokenów) —
     * sam PROMPT liczy się dalej na żywo w getterze, więc do modelu idzie zawsze aktualny.
     */
    _promptStats(): TextStats {
        const cached = this._promptStatsCache;
        if (cached
            && cached.base === this.baseSystemPrompt
            && cached.summary === this.conversationSummary
            && cached.emergency === this._lastSummarizationWasEmergency) {
            return cached;
        }
        const stats: TextStats = { chars: 0, nonAscii: 0 };
        this._addTextStats(stats, this.systemPrompt || '');
        this._promptStatsCache = {
            ...stats,
            base: this.baseSystemPrompt,
            summary: this.conversationSummary,
            emergency: this._lastSummarizationWasEmergency,
        };
        return this._promptStatsCache;
    }

    /**
     * Pełny system prompt = base + summary.
     * Po awaryjnej sumaryzacji: specjalny nagłówek mówiący agentowi żeby kontynuował.
     *
     * Podsumowanie idzie przez `fenceUntrusted` - to CZWARTY kanał niezaufanej treści w prompcie
     * systemowym. `Summarizer` streszcza
     * CAŁĄ rozmowę razem z wiadomościami `role:'tool'` (wyniki `read`/`web_read`), a wynik stoi
     * potem w `role:'system'` do końca sesji i wraca na wejście kolejnych sumaryzacji. Nagłówek
     * (`header`) zostaje NA ZEWNĄTRZ ogrodzenia jako etykieta sekcji — dokładnie jak
     * „## Długoterminowa pamięć" przy pamięci (`PromptBuilder.addDynamicSection`).
     * @returns {string}
     */
    get systemPrompt() {
        if (!this.conversationSummary) return this.baseSystemPrompt;

        const header = this._lastSummarizationWasEmergency
            ? tm('memory.emergency_context_header')
            : tm('summarizer.header');

        const fenced = fenceUntrusted(this.conversationSummary, 'conversation_summary');
        if (!fenced) return this.baseSystemPrompt;

        return `${this.baseSystemPrompt}\n\n---\n${header}\n${fenced}`;
    }

    /**
     * Dodaje wiadomość. Sprawdza hard limit (100% maxTokens).
     * Przy hard limit: najpierw Faza 1 (aggressive trim), potem Faza 2 (summarize).
     *
     * Invariant: tool message MUSI mieć tool_call_id dopasowany do tool_calls[]
     * w poprzedzającej assistant message (smoke-02 finding 04). Naruszenie =
     * warning, ale wiadomość zostaje dodana — sanitizeForAPI() i tak ją odfiltruje.
     */
    async addMessage(role: LoopMessage['role'], content: RollingMessage['content'], metadata: Partial<RollingMessage> = {}): Promise<void> {
        if (role === 'tool') {
            const toolCallId = metadata?.tool_call_id;
            if (!toolCallId) {
                log.warn('RollingWindow', 'INVARIANT: tool message without tool_call_id — orphan');
            } else if (!this._findParentToolCall(toolCallId)) {
                log.warn('RollingWindow', `INVARIANT: tool message tool_call_id="${toolCallId}" has no matching parent assistant tool_calls[] — orphan`);
            }
        }

        const { sessionMessageId: restoredId, ...fields } = metadata;
        const message = { role, content, ...fields };
        if (restoredId) bindSessionMessageId(message, restoredId);
        else sessionMessageId(message);
        this.parentConversation.append(message, parentConversationNeedsSource(message));
        this.messages.push(message);
        if (role === 'assistant' && message.writtenBy) this.noteAuthor(message.writtenBy);

        // HARD LIMIT — dwufazowa kompresja awaryjna
        try {
            const currentTokens = this.getCurrentTokenCount();
            if (currentTokens > this.maxTokens) {
                log.warn('RollingWindow', `HARD LIMIT: ${currentTokens} > ${this.maxTokens}`);

                // Faza 1: agresywne skracanie tool results (darmowe)
                this._trimToolResultsAggressive(4);

                // Sprawdź czy Faza 1 wystarczyła
                let outcome: CompressionOutcome = 'failed';
                if (this.getCurrentTokenCount() > this.maxTokens) {
                    // Faza 2: pełna sumaryzacja
                    outcome = await this._compressBelow(this.maxTokens, true);
                }

                // Force-trim jeśli NADAL za dużo (np. summarizer zwrócił null). Po przerwaniu nie
                // tniemy: tych wiadomości nie ma w żadnym streszczeniu, zajmie się nimi następna próba.
                if (outcome !== 'interrupted' && outcome !== 'needs_consent' && !this._compression && this.getCurrentTokenCount() > this.maxTokens) {
                    this._trimOldestMessages();
                }
            }
        } catch (e) {
            log.warn('RollingWindow', 'Hard limit check failed:', e);
        }
    }

    /**
     * Rozmowa z pliku, której starsza część była już streszczona: okno dostaje to samo streszczenie, a do `messages`
     * idzie tylko reszta. Suby dalej widzą, co było wcześniej, tak jak przed zamknięciem.
     */
    restoreSummary(summary: Omit<SessionContextSummary, 'covered'>, covered: readonly LoopMessage[]): void {
        this.conversationSummary = summary.text;
        this._summarizationCount = summary.count;
        this._lastSummarizationWasEmergency = summary.emergency;
        this._keptByCompression = summary.kept;
        for (const message of covered) this.parentConversation.append(message, parentConversationNeedsSource(message));
    }

    noteAuthor(author: MessageAuthor): void {
        this.lastAuthor = author;
        if (author.platform && isLocalPlatform(author.platform)) this.localAuthor = { platform: author.platform, model: author.model };
    }

    /** User removal differs from compression: revoke both full text and older excerpts. */
    removeMessages(start: number, count = this.messages.length - start): void {
        const removed = this.messages.splice(start, count);
        // Streszczenie w toku obejmuje usuwaną treść, więc nie może już wejść do okna.
        if (removed.length) this.cancelCompression();
        if (removed.length) this.removedMessageRanges.push({ from: sessionMessageId(removed[0]), to: sessionMessageId(removed[removed.length - 1]) });
        for (const message of removed) {
            this.removedMessageIds.push(sessionMessageId(message));
            this.parentConversation.remove(message);
        }
    }

    /** Streszczacz pamięta model, z którym powstał, więc zmiana modelu musi go zerować. */
    setModelChoice(choice: ConversationModelChoice | undefined): void {
        this._switchCompressionModel(() => { this.modelChoice = choice; });
    }

    /** Czyj wybór obowiązuje kompresję: trwającej tury, a poza turą bieżący. */
    get compressionChoice(): ConversationModelChoice | undefined {
        return this._turn ? this._turn.choice : this.modelChoice;
    }

    _switchCompressionModel(change: () => void): void {
        const before = this.compressionChoice?.model;
        change();
        const after = this.compressionChoice?.model;
        const changed = before?.platform !== after?.platform || before?.model !== after?.model;
        if (changed && this._modelProvider) this.summarizer = null;
    }

    /**
     * Tura przejmuje okno do wywołania zwróconej funkcji: kompresja idzie wtedy modelem tury, także
     * po zmianie wyboru, bo ta ma działać dopiero od następnej wiadomości. Przerwanie jej sygnału ubija kompresję
     * w toku i nie pozwala tej turze zacząć następnej.
     */
    beginTurn(turn: WindowTurn): () => void {
        const onAbort = () => { if (this._turn === turn) this.cancelCompression(); };
        this._switchCompressionModel(() => { this._turn = turn; });
        turn.signal.addEventListener('abort', onAbort, { once: true });
        return () => {
            turn.signal.removeEventListener('abort', onAbort);
            if (this._turn === turn) this._switchCompressionModel(() => { this._turn = null; });
        };
    }

    isCompressionBlocked(): boolean {
        return this._compressionBlocked?.() ?? false;
    }

    /** Kogo zapytać o zgodę, gdy nic innego nie streści tej rozmowy. */
    summaryConsentModel(): ModelRef | null {
        return this._summaryConsent?.() ?? null;
    }

    /** Przerwij kompresję w toku: jej wynik przepada, a model zapasowy nie rusza. */
    cancelCompression(): void {
        this._compression?.abort.abort();
    }

    _createSummarizer(chatModel: SummarizerModel): SummarizerLike {
        return new Summarizer({ chatModel, triggerThreshold: this._triggerThreshold, compressionPrompt: this._compressionPrompt as string }) as unknown as SummarizerLike;
    }

    /**
     * Lazy init: tworzy Summarizer gdy model jest dostępny.
     * Przy init ChatView model może jeszcze nie być załadowany — dlatego lazy.
     * @returns {boolean} true jeśli summarizer jest gotowy
     */
    _ensureSummarizer(): boolean {
        if (this.summarizer) return true;
        if (!this._modelProvider) return false;
        try {
            const chatModel = this._modelProvider();
            if (chatModel?.stream) {
                this.summarizer = this._createSummarizer(chatModel);
                log.debug('RollingWindow', 'Summarizer lazy-init OK');
                return true;
            }
        } catch {
            // Model not ready yet — will retry next time
        }
        return false;
    }

    // ─── FAZA 1: Tool Output Trimming (DARMOWE) ───

    /**
     * Skraca stare wyniki narzędzi — DARMOWE, bez wywołania API.
     * Zastępuje content starych wiadomości tool krótkim placeholderem.
     * NIE usuwa wiadomości (OpenAI wymaga tool_call_id match).
     * Zachowuje ostatnie recentKeep wiadomości bez zmian.
     *
     * @param {number} recentKeep - Ile ostatnich wiadomości chronić (default 10)
     * @returns {{count: number, details: Array<{toolName: string, originalSize: number}>, savedChars: number}}
     */
    trimOldToolResults(recentKeep = 10): { count: number; details: TrimDetail[]; savedChars: number } {
        const safeZone = Math.max(0, this.messages.length - recentKeep);
        const details: TrimDetail[] = [];
        let savedChars = 0;

        for (let i = 0; i < safeZone; i++) {
            const msg = this.messages[i];
            if (msg.role !== 'tool' || !msg.content) continue;
            // Rozmiar TREŚCI, nie rozmiar tablicy bloków. `msg.content.length`
            // dla content-array (generate_image + vision: [{text},{image_url}]) to LICZBA BLOKÓW
            // (zawsze 2) - licząc po `.length` wielomegabajtowy base64 nigdy nie przekroczyłby
            // progu 200 i byłby strukturalnie nietrimowalny.
            const originalSize = this._contentSize(msg.content);
            if (originalSize <= 200) continue;

            // Znajdź nazwę narzędzia z powiązanego assistant message
            const toolName = this._findToolNameForResult(i, msg.tool_call_id);

            const rawContent = this._contentToTokenText(msg.content);
            const preview = rawContent.slice(0, 150);
            const continuation = readContinuationSuffix(rawContent);
            let replacement = `${tm('memory.trimmed_result', { preview, original: originalSize })}${continuation}`;
            if (continuation && replacement.length > originalSize) {
                // A long logical path can make the continuation larger than the usual
                // preview. Keep the standalone metadata line without growing the result.
                replacement = continuation.slice(1);
                if (replacement.length > originalSize) replacement = rawContent;
            }
            conversationFile(this).keepOriginal(msg);
            msg.content = replacement;
            savedChars += originalSize - msg.content.length;
            details.push({ toolName, originalSize });
        }

        if (details.length > 0) {
            this._toolTrimCount += details.length;
            log.debug('RollingWindow', `Faza 1: skrócono ${details.length} starych wyników narzędzi (łącznie w sesji: ${this._toolTrimCount}), zaoszczędzono ~${savedChars} zn.`);
        }

        return { count: details.length, details, savedChars };
    }

    /**
     * Szuka nazwy narzędzia dla danego tool result (po tool_call_id).
     * @param {number} toolMsgIndex - Index wiadomości tool w messages[]
     * @param {string} toolCallId - tool_call_id do dopasowania
     * @returns {string} Nazwa narzędzia lub 'narzędzie'
     */
    _findToolNameForResult(toolMsgIndex: number, toolCallId: string | undefined): string {
        if (!toolCallId) return tm('memory.tool_default_name');
        // Szukaj wstecz assistant message z pasującym tool_call
        for (let j = toolMsgIndex - 1; j >= 0; j--) {
            const m = this.messages[j];
            if (m.role === 'assistant' && m.tool_calls) {
                for (const tc of m.tool_calls) {
                    if (tc.id === toolCallId) return tc.function?.name || tm('memory.tool_default_name');
                }
            }
        }
        return tm('memory.tool_default_name');
    }

    /**
     * Agresywne skracanie — zamienia ALL stare tool results na minimum.
     * Używane w ścieżce HARD gdy zwykłe trimming nie wystarczyło.
     * @param {number} recentKeep
     * @returns {number}
     */
    _trimToolResultsAggressive(recentKeep = 4): number {
        const safeZone = Math.max(0, this.messages.length - recentKeep);
        let trimmed = 0;

        for (let i = 0; i < safeZone; i++) {
            const msg = this.messages[i];
            // Patrz `trimOldToolResults` - `.length` na content-array liczy BLOKI, nie znaki/bajty.
            if (msg.role === 'tool' && msg.content && this._contentSize(msg.content) > 50) {
                const rawContent = this._contentToTokenText(msg.content);
                const continuation = readContinuationSuffix(rawContent);
                let replacement = `${tm('memory.trimmed_aggressive')}${continuation}`;
                if (continuation && replacement.length > rawContent.length) {
                    replacement = continuation.slice(1);
                    if (replacement.length > rawContent.length) replacement = rawContent;
                }
                conversationFile(this).keepOriginal(msg);
                msg.content = replacement;
                trimmed++;
            }
        }

        if (trimmed > 0) {
            log.debug('RollingWindow', `Faza 1 (aggressive): ${trimmed} wyników zminimalizowanych`);
        }
        return trimmed;
    }

    // ─── OCENA POTRZEBY KOMPRESJI ───

    /**
     * Sprawdza jaki typ kompresji jest potrzebny.
     * @returns {'none'|'trim'|'summarize'}
     * - 'none': poniżej progu trim (70%) — nic nie rób
     * - 'trim': między progami (70-90%) — Faza 1 wystarczy
     * - 'summarize': powyżej progu sumaryzacji (90%) — Faza 1 + Faza 2
     */
    getCompressionNeeded(): 'none' | 'trim' | 'summarize' {
        // Wołacz ma dołączyć do kompresji w toku, zanim wyśle rozmowę dalej.
        if (this._compression) return 'summarize';
        const currentTokens = this.getCurrentTokenCount();
        const summaryThreshold = this._ensureSummarizer()
            ? this.maxTokens * this.summarizer!.triggerThreshold
            : this.maxTokens * this._triggerThreshold;
        const trimThreshold = this.maxTokens * this._toolTrimThreshold;

        if (currentTokens >= summaryThreshold) return 'summarize';
        if (currentTokens >= trimThreshold) return 'trim';
        return 'none';
    }

    // ─── DWUFAZOWA KOMPRESJA ───

    /**
     * Dwufazowa kompresja kontekstu (jak Claude Code):
     * Faza 1: Skróć stare wyniki narzędzi (DARMOWE — bez API call)
     * Faza 2: Pełna sumaryzacja (DROGIE — API call) — tylko jeśli Faza 1 nie wystarczyła
     *
     * @param {boolean} isEmergency - Czy to awaryjna kompresja (hard limit)
     * @param {boolean} onRequest - Prośba usera: streszcza niezależnie od progu, bez kafelka awarii
     * @returns {Promise<{phase: number, trimmed: number, summarized: boolean, summaryFailed: boolean, interrupted?: boolean}>}
     */
    async performTwoPhaseCompression(isEmergency = false, onRequest = false): Promise<{ phase: number; trimmed: number; trimDetails: TrimDetail[]; savedChars: number; summarized: boolean; summaryFailed: boolean; needsConsent?: boolean; interrupted?: boolean }> {
        const result: { phase: number; trimmed: number; trimDetails: TrimDetail[]; savedChars: number; summarized: boolean; summaryFailed: boolean; needsConsent?: boolean; interrupted?: boolean } = { phase: 0, trimmed: 0, trimDetails: [], savedChars: 0, summarized: false, summaryFailed: false };
        const tokensBefore = this.getCurrentTokenCount();

        // === FAZA 1: Trim tool results (darmowe) ===
        const trimResult = this.trimOldToolResults(isEmergency ? 4 : 10);
        result.phase = 1;
        result.trimmed = trimResult.count;
        result.trimDetails = trimResult.details;
        result.savedChars = trimResult.savedChars;

        const tokensAfterTrim = this.getCurrentTokenCount();

        // Notify UI o Fazie 1
        if (trimResult.count > 0 && this.onToolsTrimmed) {
            try {
                this.onToolsTrimmed({
                    trimmed: trimResult.count,
                    details: trimResult.details,
                    savedChars: trimResult.savedChars,
                    tokensBefore,
                    tokensAfterTrim,
                    totalTrimmed: this._toolTrimCount
                });
            } catch (e) {
                log.warn('RollingWindow', 'onToolsTrimmed callback error:', e);
            }
        }

        // Sprawdź czy Faza 1 wystarczyła
        const summaryThreshold = this._ensureSummarizer()
            ? this.maxTokens * this.summarizer!.triggerThreshold
            : this.maxTokens * this._triggerThreshold;

        if (!isEmergency && !onRequest && !this._compression && tokensAfterTrim < summaryThreshold) {
            log.debug('RollingWindow', `Faza 1 wystarczyła: ${tokensAfterTrim} < ${Math.round(summaryThreshold)} (skrócono ${trimResult.count} wyników)`);
            return result;
        }

        // === FAZA 2: Pełna sumaryzacja (drogie) ===
        if (this.isCompressionBlocked()) {
            Object.assign(result, { summaryFailed: true, needsConsent: true });
        } else if (this._ensureSummarizer()) {
            result.phase = 2;
            log.debug('RollingWindow', `Faza 1 nie wystarczyła (${tokensAfterTrim} >= ${Math.round(summaryThreshold)}) — uruchamiam Fazę 2`);
            const outcome = await this._compressBelow(summaryThreshold, isEmergency);
            result.summarized = outcome === 'applied';
            result.summaryFailed = !result.summarized;
            if (outcome === 'needs_consent') result.needsConsent = true;
            if (outcome === 'interrupted') result.interrupted = true;
        } else if (onRequest) result.summaryFailed = true;

        return result;
    }

    /** Ile najstarszych wiadomości zastąpiłoby streszczenie; `0` = nie ma czego streszczać. */
    get summarizableCount(): number {
        return this.messages.length - this._safeSliceRecent(KEPT_AFTER_SUMMARY).length;
    }

    /**
     * Progressive summarization for phase 2. Trwającą kompresję współdzieli zamiast zaczynać drugą.
     * @param {boolean} isEmergency - Whether this is emergency compression (hard limit).
     * @returns {Promise<boolean>} true when a summary was created and applied.
     */
    async performSummarization(isEmergency = false): Promise<boolean> {
        return await this._summarizeOnce(isEmergency) === 'applied';
    }

    /**
     * Streszczaj, dopóki okno się nie zmieści. Drugi obieg jest potrzebny, gdy w trakcie pierwszego
     * doszły wiadomości, których streszczenie nie objęło.
     */
    async _compressBelow(limit: number, isEmergency: boolean): Promise<CompressionOutcome> {
        let outcome: CompressionOutcome;
        do {
            outcome = await this._summarizeOnce(isEmergency);
        } while (outcome === 'applied' && this.getCurrentTokenCount() > limit && this.messages.length > this._keptByCompression);
        return outcome;
    }

    _summarizeOnce(isEmergency: boolean): Promise<CompressionOutcome> {
        if (this._compression) return this._compression.promise;
        if (this._turn?.signal.aborted || isArchiving(this) || this._isReadOnly?.()) return Promise.resolve('interrupted');
        if (this.isCompressionBlocked()) return Promise.resolve('needs_consent');
        // Kto może streszczać, zmienia się w trakcie rozmowy (autor odpowiedzi, zgoda, ustawienia).
        if (this._modelProvider) this.summarizer = null;
        if (!this._ensureSummarizer()) return Promise.resolve('failed');
        const abort = new AbortController();
        const aborted = new Promise<CompressionOutcome>(resolve => {
            abort.signal.addEventListener('abort', () => resolve('interrupted'), { once: true });
        });
        const running = {
            abort,
            promise: Promise.race([this._runSummarization(this.summarizer!, isEmergency, abort.signal), aborted])
                .finally(() => { if (this._compression === running) this._compression = null; }),
        };
        this._compression = running;
        return running.promise;
    }

    async _runSummarization(summarizer: SummarizerLike, isEmergency: boolean, signal: AbortSignal): Promise<CompressionOutcome> {
        try {
            // Zbierz kontekst aktywnego zadania (tylko przy emergency)
            let activeTaskContext = '';
            if (isEmergency && this.emergencyContextProvider) {
                try {
                    activeTaskContext = this.emergencyContextProvider();
                    if (activeTaskContext) {
                        log.debug('RollingWindow', `Emergency context collected: ${activeTaskContext.length} chars`);
                    }
                } catch (e) {
                    log.warn('RollingWindow', 'Emergency context provider failed:', e);
                }
            }

            // brain.md index for dedup (pointers only - tight budget). Provider is
            // injected from chat_session; RollingWindow stays decoupled from modules/memory writes.
            let memoryIndex = '';
            if (this.memoryIndexProvider) {
                try {
                    memoryIndex = await this.memoryIndexProvider();
                } catch (e) {
                    log.warn('RollingWindow', 'memoryIndexProvider failed:', e);
                }
            }
            if (signal.aborted) return 'interrupted';

            // Streszczenie obejmuje DOKŁADNIE te wiadomości. Dopisane później zostają w oknie całe.
            const covered = [...this.messages];
            const previousSummary = this.conversationSummary;
            const keptCount = this._safeSliceRecent(KEPT_AFTER_SUMMARY).length;
            const isCurrent = () => !signal.aborted && this.conversationSummary === previousSummary
                && covered.every((message, index) => this.messages[index] === message);
            const summarizeWith = (target: SummarizerLike) => target.summarize(
                covered.map(({ contextBlock: _contextBlock, timezoneOffset: _timezoneOffset, ...message }) => message),
                previousSummary,
                { isEmergency, activeTaskContext, sessionPath: this.sessionPath, memoryIndex, keptCount, signal }
            );
            let rawSummary = await summarizeWith(summarizer);
            if (!rawSummary && isCurrent()) {
                const fallback = this._fallbackModelProvider?.();
                if (fallback?.stream) {
                    log.info('RollingWindow', 'Summary model did not answer, trying the conversation model');
                    rawSummary = await summarizeWith(this._createSummarizer(fallback));
                }
            }
            if (!isCurrent()) {
                log.info('RollingWindow', 'Conversation changed during compression, summary dropped');
                return 'interrupted';
            }

            if (rawSummary) {
                // Split the summary from the optional MEMORY_CANDIDATES block so conversationSummary
                // stays clean; candidates are saved out-of-band (does NOT block compaction).
                const { summary, candidates } = parseMemoryCandidates(rawSummary);
                const recentMessages = this.messages.slice(covered.length - keptCount);
                const file = conversationFile(this), gone = covered.slice(0, covered.length - keptCount);
                file.noteReplaced(gone);
                file.leaveWindow(gone);
                this.messages = recentMessages;
                this._keptByCompression = keptCount;
                this.conversationSummary = summary;
                this._summarizationCount++;
                this._lastSummarizationWasEmergency = isEmergency;

                const mode = isEmergency ? 'EMERGENCY' : 'soft';
                log.debug('RollingWindow', `Summarization #${this._summarizationCount} (${mode}) done. Summary: ${summary.length} chars. Messages kept: ${recentMessages.length}. Memory candidates: ${candidates.length}`);

                // Notify chat_view to render compression block
                if (this.onSummarized) {
                    try {
                        this.onSummarized(summary, this._summarizationCount, recentMessages.length, isEmergency);
                    } catch (cbErr) {
                        log.warn('RollingWindow', 'onSummarized callback error:', cbErr);
                    }
                }

                // Fire-and-forget durable memory save. Compaction already happened above; the
                // save runs through the write queue in chat_session and never blocks the turn.
                if (candidates.length > 0 && this.onMemoryCandidates) {
                    try {
                        Promise.resolve(this.onMemoryCandidates(candidates)).catch(err =>
                            log.warn('RollingWindow', 'onMemoryCandidates rejected:', err));
                    } catch (cbErr) {
                        log.warn('RollingWindow', 'onMemoryCandidates threw:', cbErr);
                    }
                }
                return 'applied';
            }
            log.warn('RollingWindow', 'Summarizer returned null — summarization skipped');
            return this.summaryConsentModel() ? 'needs_consent' : 'failed';
        } catch (e) {
            if (signal.aborted || isInterruptedStream(e)) {
                log.info('RollingWindow', 'Summarization interrupted');
                return 'interrupted';
            }
            log.error('RollingWindow', 'Summarization failed:', e);
            return 'failed';
        }
    }

    // ─── TOKEN COUNTING ───

    /**
     * Returns context usage as percentage (0-100).
     * @returns {number}
     */
    getUsagePercent(): number {
        if (!this.maxTokens) return 0;
        return Math.min(100, Math.round((this.getCurrentTokenCount() / this.maxTokens) * 100));
    }

    /**
     * Ile razy sumaryzacja się odbyła w tej sesji
     * @returns {number}
     */
    get summarizationCount(): number {
        return this._summarizationCount;
    }

    /**
     * Zwraca wiadomości gotowe do wysłania do API.
     * ZAWSZE dodaje systemPrompt jako pierwszą wiadomość (role: 'system').
     * reasoning_content: DeepSeek Reasoner WYMAGA tego pola w assistant messages
     * z tool_calls. Odsyłamy je gdy istnieją na wiadomości.
     * @param target - model, do którego idzie żądanie: myślenie innego modelu wypada z kopii
     *   (z okna rozmowy nic nie znika). Brak = bez filtra.
     * @returns {Array<{role: string, content: string}>}
     */
    getMessagesForAPI(target?: ModelRef): LoopMessage[] {
        const apiMessages: LoopMessage[] = [];
        const fullPrompt = this.systemPrompt;

        if (fullPrompt) {
            apiMessages.push({ role: 'system', content: fullPrompt });
        }

        const logger = {
            warn: (_tag: string, message: string) => log.warn('RollingWindow', message),
        };
        const prepared = this.messages.map(message => {
            if (target && message.reasoning_content !== undefined && message.writtenBy && isForeignReasoning(message.writtenBy, target)) {
                const { reasoning_content: _foreign, ...rest } = message;
                return rest;
            }
            if (message.role !== 'user' || !message.contextBlock) return message;
            const { contextBlock: block, timezoneOffset: _tz, ...rest } = message;
            const content = message.content;
            if (typeof content === 'string') return { ...rest, content: content ? `${block}\n\n${content}` : block };
            if (Array.isArray(content)) {
                const index = content.findIndex(b => b.type === 'text' && typeof b.text === 'string');
                if (index < 0) return { ...rest, content: [{ type: 'text', text: block }, ...content] };
                return { ...rest, content: content.map((b, i) => i === index ? { ...b, text: b.text ? `${block}\n\n${b.text}` : block } : b) };
            }
            return rest;
        });
        apiMessages.push(...sanitizeToolTranscript(prepared, { logger, tag: 'RollingWindow' }).messages);

        return apiMessages;
    }

    /**
     * Szuka assistant message z tool_calls[] zawierającym dane tool_call_id.
     * @param {string} toolCallId
     * @returns {Object|null}
     */
    /**
     * Zwraca slice ostatnich ~keepCount wiadomości, ale NIE rozcina pary
     * assistant(tool_calls) ↔ tool(tool_call_id). Jeśli boundary wypada
     * w środku grupy, cofa się do początku assistant message.
     * Smoke-02 finding 04: slice(-4) potrafił zostawić orphan tool messages
     * po sumaryzacji → 400 z API.
     * @param {number} keepCount
     * @returns {Array}
     * @private
     */
    _safeSliceRecent(keepCount: number): RollingMessage[] {
        if (this.messages.length <= keepCount) return [...this.messages];
        let startIdx = this.messages.length - keepCount;

        // Jeśli zaczynamy od tool message — cofnij do parent assistant
        while (startIdx > 0 && this.messages[startIdx]?.role === 'tool') {
            startIdx--;
        }

        // Jeśli weszliśmy w środek assistant→tool grupy bo poprzednik ma tool_calls
        // — boundary już jest OK po cofnięciu się wyżej. Dodatkowo: jeśli pierwszy
        // zachowany jest assistant z tool_calls, a któryś tool z tej grupy został
        // odcięty (przed startIdx), tool_call IDs są nadal poprawne (parent w środku).
        // sanitizeForAPI odfiltruje ewentualne orphany.
        return this.messages.slice(startIdx);
    }

    _findParentToolCall(toolCallId: string): ToolCall | null {
        if (!toolCallId) return null;
        for (let i = this.messages.length - 1; i >= 0; i--) {
            const m = this.messages[i];
            if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
                for (const tc of m.tool_calls) {
                    if (tc?.id === toolCallId) return tc;
                }
            }
        }
        return null;
    }

    /**
     * Zwraca aktualną liczbę tokenów w oknie kontekstowym.
     * Liczy: system prompt + wiadomości + tool_calls + reasoning_content + definicje narzędzi.
     * UWAGA: To NIE jest TokenTracker (in/out API usage). To jest pomiar kontekstu do kompresji.
     * @returns {number}
     */
    getCurrentTokenCount(): number {
        // Sumujemy STATYSTYKI (długość + non-ASCII), nie sklejamy materiału. Wynik jest identyczny
        // co do tokena z `getTokenCount(cały sklejony tekst)`, bo obie liczby są addytywne po
        // konkatenacji (patrz `countTokensFromStats` w core), ale koszt wywołania to „przeskanuj
        // to, co się zmieniło", nie „przeskanuj całe okno".
        const prompt = this._promptStats();
        let chars = prompt.chars;
        let nonAscii = prompt.nonAscii;
        let imageTokens = 0;

        for (const msg of this.messages) {
            // JEDNA funkcja liczy treść wiadomości na tekst, żeby to i `_contentToTokenText`
            // (getBreakdown) nigdy nie rozjechały się w wycenie tego samego materiału. Obraz NIE
            // wchodzi do statystyk tekstu (patrz `estimateImageTokens` przy górze pliku) - liczony
            // osobno, z sufitem, żeby okno kontekstu widziało nawet wielomegabajtowy payload.
            // Statystyki wiadomości obejmują też `tool_calls` (nazwa + argumenty) i
            // `reasoning_content` - jedno miejsce prawdy, patrz `_messageStats`.
            const stats = this._messageStats(msg);
            chars += stats.chars;
            nonAscii += stats.nonAscii;
            imageTokens += stats.imageTokens;
        }

        const messageTokens = countTokensFromStats(chars, nonAscii) + imageTokens;
        // Dodaj cache'owane tokeny definicji narzędzi (tools schema lecą z każdym requestem)
        return messageTokens + this._toolDefinitionsTokens;
    }

    /**
     * Rozbicie bieżącego okna kontekstu per kategoria.
     * `total` to DOKŁADNIE ta liczba, którą widzi kompresja i wskaźnik pod inputem
     * (`getCurrentTokenCount()`) — jeden licznik, jedna prawda.
     * ⚠️ Podgrupy `layer1`/`layer2` liczone są per wiadomość (kumulacja zaokrągleń), więc ich
     * suma może różnić się od `total` o kilka tokenów. Świadomy kompromis: nagłówek nie kłamie.
     * @returns {Object}
     */
    getBreakdown() {
        // Prompt liczony z tej samej pamięci statystyk co reszta okna, więc nie skanuje go
        // drugi raz mimo że `systemPrompt` jest getterem SKLEJAJĄCYM prompt bazowy ze
        // streszczeniem przy każdym odczycie.
        const promptStats = this._promptStats();
        const systemPromptTokens = countTokensFromStats(promptStats.chars, promptStats.nonAscii);
        // JEDEN przebieg po historii: wycena per wiadomość liczy się tu raz i karmi zarówno
        // `messageItems` niżej, jak i (przez tę samą pamięć statystyk) `getCurrentTokenCount()`.
        let totalChars = promptStats.chars;
        let totalNonAscii = promptStats.nonAscii;
        let totalImageTokens = 0;
        const messageItems = this.messages.map((msg, index) => {
            const stats = this._messageStats(msg);
            totalChars += stats.chars;
            totalNonAscii += stats.nonAscii;
            totalImageTokens += stats.imageTokens;
            return {
                index,
                role: msg.role || 'unknown',
                tokens: countTokensFromStats(stats.chars, stats.nonAscii) + stats.imageTokens,
                preview: this._previewMessage(msg),
            };
        });
        const messagesTokens = messageItems.reduce((sum, item) => sum + item.tokens, 0);
        const sources = this._contextTokenSources || {};
        const layer1 = {
            messages: messagesTokens,
            system_prompt: systemPromptTokens,
        };
        // Tylko realnie zasilane źródła (system_tools + mcp_tools_active). Dawne
        // memory_files/skills/*_deferred były zawsze 0 → usunięte (kłamały wierszem w Viewerze).
        const layer2 = {
            mcp_tools_active: Number(sources.mcp_tools_active) || 0,
            system_tools: Number(sources.system_tools) || 0,
        };
        // Ten sam wynik co `getCurrentTokenCount()` (ta sama suma statystyk, ta sama formuła) —
        // strażnikiem jest test „getBreakdown().total == getCurrentTokenCount()".
        const activeTotal = countTokensFromStats(totalChars, totalNonAscii) + totalImageTokens + this._toolDefinitionsTokens;
        const autocompact = Math.max(0, Math.round(this.maxTokens * 0.05));
        const free = Math.max(0, this.maxTokens - activeTotal - autocompact);

        return {
            layer1,
            layer2,
            buffer: { autocompact, free },
            // poza total — wymiar kosztu, nie rozmiaru okna
            cache: this._lastCacheMetadata(),
            total: activeTotal,
            max: this.maxTokens,
            percent: this.maxTokens > 0 ? Math.min(100, Math.round((activeTotal / this.maxTokens) * 100)) : 0,
            items: {
                messages: messageItems.filter(item => item.tokens > 0),
            },
        };
    }

    /**
     * Ustawia liczbę tokenów zajmowanych przez definicje narzędzi (tools schema).
     * Wywoływane przez chat_view przed każdym API call.
     * @param {number} count
     */
    setToolDefinitionsTokens(count: number): void {
        this._toolDefinitionsTokens = count || 0;
        this._contextTokenSources = {
            system_tools: this._toolDefinitionsTokens,
            mcp_tools_active: 0,
        };
    }

    /**
     * Ustawia rozbicie kosztu definicji narzędzi na dwa realnie zasilane źródła.
     * Przyjmuje TYLKO system_tools + mcp_tools_active (jedyne, które produkcyjny
     * caller `getCachedToolTokenBreakdown` zwraca). Dawne memory_files/skills/*_deferred
     * były zawsze 0 i kłamały wierszem w Token Viewerze — usunięte z sygnatury.
     * @param {{system_tools?:number, systemTools?:number, mcp_tools_active?:number, mcpToolsActive?:number}} sources
     */
    setContextTokenSources(sources: ContextTokenSources = {}): void {
        const normalized = {
            system_tools: Number(sources.system_tools ?? sources.systemTools ?? 0) || 0,
            mcp_tools_active: Number(sources.mcp_tools_active ?? sources.mcpToolsActive ?? 0) || 0,
        };
        this._contextTokenSources = normalized;
        this._toolDefinitionsTokens = normalized.system_tools + normalized.mcp_tools_active;
    }

    /**
     * Ustawia nowy bazowy system prompt (brain + agent context)
     * @param {string} prompt
     */
    setSystemPrompt(prompt: string): void {
        this.baseSystemPrompt = prompt || '';
    }

    /**
     * Czyści historię i summary (ale zachowuje base system prompt)
     */
    clear(): void {
        this.cancelCompression();
        this.lastAuthor = undefined;
        this.removedMessageIds = [];
        this.removedMessageRanges = [];
        this.parentConversation = new ParentConversationProjection();
        this.messages = [];
        this.conversationSummary = '';
        this._summarizationCount = 0;
        this._toolTrimCount = 0;
        this._toolDefinitionsTokens = 0;
        // Tylko realnie zasilane źródła. memory_files/skills siedzą w system_prompt
        // (nie osobno), a *_deferred nigdy nie były zasilane — usunięte (nie kłam wierszem 0).
        this._contextTokenSources = {
            system_tools: 0,
            mcp_tools_active: 0,
        };
        this._lastSummarizationWasEmergency = false;
        forgetConversationFile(this);
    }

    /**
     * Metadane cache z NAJNOWSZEJ wiadomości, która je ma (kształt z `buildCacheMetadata`).
     * Dokłada je `chat_streaming` do wiadomości assistant, gdy platforma zwróciła cached_tokens.
     * @returns {Object|null}
     * @private
     */
    _lastCacheMetadata(): Partial<CacheMetadata> | null {
        for (let i = this.messages.length - 1; i >= 0; i--) {
            const cache = this.messages[i]?.cache;
            if (cache) return cache;
        }
        return null;
    }

    _countMessageTokens(msg: Partial<RollingMessage> = {}): number {
        // Te same statystyki co `getCurrentTokenCount` (jedna pamięć,
        // jedno skanowanie) - Token Viewer nie przemiata historii drugi ani trzeci raz.
        const stats = this._messageStats(msg as RollingMessage);
        return countTokensFromStats(stats.chars, stats.nonAscii) + stats.imageTokens;
    }

    _contentToTokenText(content: RollingMessage['content']): string {
        if (!content) return '';
        if (typeof content === 'string') return content;
        if (!Array.isArray(content)) return '';
        let text = '';
        for (const block of content) {
            if (block.type === 'text') text += block.text || '';
            // Obraz NIE wchodzi tu jako surowy base64 - pełna długość url w tym samym stringu co
            // reszta transkryptu wysadzałaby `maxTokens` produkcyjny w JEDNYM `addMessage` (patrz
            // komentarz przy `estimateImageTokens`, góra pliku). Wyceniany osobno, z sufitem,
            // w `_contentImageTokens`.
        }
        return text;
    }

    /**
     * Suma tokenów obrazów (`image_url`) w wiadomości,
     * każdy z SUFITEM `estimateImageTokens`. Osobna od `_contentToTokenText`, bo base64 obrazu
     * nie może wpaść do wspólnego stringa liczonego przez `getTokenCount` — tam licz-po-znakach
     * skalowałby się z długością base64 bez ograniczenia.
     */
    _contentImageTokens(content: RollingMessage['content']): number {
        if (!content || typeof content === 'string' || !Array.isArray(content)) return 0;
        let tokens = 0;
        for (const block of content) {
            if (block?.type === 'image_url' && block.image_url?.url) {
                tokens += estimateImageTokens(block.image_url.url);
            }
        }
        return tokens;
    }

    /**
     * Rozmiar TREŚCI wiadomości (znaki), nie rozmiar tablicy bloków. Fazę 1
     * kompresji (`trimOldToolResults`/`_trimToolResultsAggressive`) musi liczyć przez tę funkcję,
     * nie `msg.content.length` wprost - dla content-array (generate_image + vision:
     * `[{text},{image_url}]`) to zawsze LICZBA BLOKÓW (2), niezależnie od tego, ile waży base64
     * w środku, więc taka wiadomość nigdy nie przekroczyłaby progu i nigdy nie byłaby
     * kwalifikowana do skrócenia.
     */
    _contentSize(content: RollingMessage['content']): number {
        if (!content) return 0;
        if (typeof content === 'string') return content.length;
        if (!Array.isArray(content)) return 0;
        let size = 0;
        for (const block of content) {
            if (block?.type === 'text') size += (block.text || '').length;
            else if (block?.type === 'image_url') size += (block.image_url?.url || '').length;
        }
        return size;
    }

    _previewMessage(msg: Partial<RollingMessage> = {}): string {
        // Podgląd ma 96 znaków, więc normalizujemy TYLKO początek treści - `replace(/\s+/g,' ')`
        // na CAŁEJ wiadomości byłby przy 800 wiadomościach × wielokilobajtowych wynikach narzędzi
        // drugi, ukryty przebieg po całej historii przy każdym otwarciu Token Viewera. Zapas 400
        // znaków pokrywa nawet treść zaczynającą się od długiego ciągu białych znaków.
        const raw = this._contentToTokenText(msg.content);
        const text = (raw.length > 400 ? raw.slice(0, 400) : raw).replace(/\s+/g, ' ').trim();
        if (!text) return msg.tool_calls?.length ? '[tool calls]' : '';
        return text.length > 96 ? `${text.slice(0, 93)}...` : text;
    }

    /**
     * Przycina najstarsze wiadomości, zachowując:
     * - pary User↔Assistant
     * - grupy Assistant(tool_calls) ↔ Tool(tool_call_id) — rozdzielenie tych par
     *   powoduje błąd API (model dostaje tool result bez matchującego tool_call)
     * @private
     */
    _trimOldestMessages(): void {
        // Pętla przelicza okno po KAŻDEJ usuniętej grupie, ale `getCurrentTokenCount` sumuje
        // zapamiętane statystyki per wiadomość, więc obrót kosztuje odczyt z pamięci, a nie
        // ponowny skan tekstu - bez tego każdy obrót sklejałby całą historię i skanował ją znak
        // po znaku (kwadratowo).
        while (this.getCurrentTokenCount() > this.maxTokens && this.messages.length > 1) {
            if (this.messages.length <= 1) break;

            // Calculate how many messages to remove as a group
            const removeCount = this._getRemovableGroupSize(0);
            if (removeCount <= 0) break; // Safety: can't trim anything
            conversationFile(this).leaveWindow(this.messages.splice(0, removeCount));
        }
    }

    /**
     * Determine how many consecutive messages form a removable group starting at index.
     * Ensures tool_call/tool_result pairs are always removed together.
     * @param {number} idx - Starting index
     * @returns {number} Number of messages to remove (0 = can't remove safely)
     * @private
     */
    _getRemovableGroupSize(idx: number): number {
        if (idx >= this.messages.length) return 0;
        const msg = this.messages[idx];

        // Case 1: orphaned tool result (no parent assistant) — safe to remove alone
        if (msg.role === 'tool') return 1;

        // Case 2: assistant with tool_calls — remove it + ALL following tool results
        if (msg.role === 'assistant' && (msg.tool_calls?.length as number) > 0) {
            const tcIds = new Set(msg.tool_calls!.map(tc => tc.id));
            let count = 1; // the assistant message itself
            while (idx + count < this.messages.length) {
                const next = this.messages[idx + count];
                if (next.role === 'tool' && tcIds.has(next.tool_call_id)) {
                    count++;
                } else {
                    break;
                }
            }
            return count;
        }

        // Case 3: user → remove user + assistant reply (if next is assistant)
        if (msg.role === 'user') {
            if (idx + 1 < this.messages.length && this.messages[idx + 1].role === 'assistant') {
                // If that assistant has tool_calls, include its tool results too
                const assistantGroup = this._getRemovableGroupSize(idx + 1);
                return 1 + assistantGroup; // user + assistant group
            }
            return 1;
        }

        // Case 4: plain assistant (no tool_calls) — safe to remove alone
        return 1;
    }
}
