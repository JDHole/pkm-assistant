/**
 * Progressive Summarizer — kompresuje rozmowę w trakcie sesji.
 *
 * Produkuje STRUKTURALNE podsumowanie (jak Claude Code compaction):
 * - Sekcje: Cel, Przebieg, Wiadomości usera, Pliki/narzędzia, Problemy, Ustalenia, Stan pracy, Otwarte wątki
 * - Progressive: nowe streszczenie buduje na poprzednim (nie nadpisuje)
 * - W JĘZYKU INTERFEJSU (szkielet z `config/default_prompts.ts`, główka dynamiczna z
 *   `summarizer.*` w i18n), maks ~800 słów
 */
import { streamToComplete } from '../../memory/index.js';
import type { StreamChatModelLike } from '../../memory/index.js';
import type { ChatModel } from '../../models/index.js';
import { tm } from '../../../core/i18n/index.js';
import { defaultCompressionPrompt } from './compressionPrompt.js';
import { isLegacyMachineContent } from './machineMessage.js';
import { log } from '../../../core/utils/Logger.js';

// Bloki treści i wywołania narzędzi przychodzą od RÓŻNYCH dostawców — modelujemy kształt,
// który ten plik realnie czyta (`type`/`text`, `function.name`), reszta zostaje `unknown`.
type ContentBlock = { type?: string; text?: string; [key: string]: unknown };
type SummarizerToolCall = { function?: { name?: string } };
type ChatMessage = {
    role: string;
    content?: string | ContentBlock[];
    tool_calls?: SummarizerToolCall[];
    tool_call_id?: string;
    origin?: 'human' | 'machine';
    _nudge?: boolean;
    _subTaskNotification?: boolean;
    _artifactSummon?: boolean;
};
/**
 * Model, którym Summarizer strzela do LLM. `ChatModel` (modules/models) i `StreamChatModelLike`
 * (modules/memory) opisują TEN SAM adapter dwoma kontraktami — różnią się kształtem `content`
 * wiadomości, więc żaden nie jest przypisywalny do drugiego. Summarizer tylko PRZEKAZUJE
 * instancję do `streamToComplete`; sam nie czyta jej pól.
 */
export type SummarizerModel = ChatModel | StreamChatModelLike;
type SummarizerOptions = { triggerThreshold?: number; chatModel?: SummarizerModel | null; compressionPrompt?: string };
export type SummaryOptions = { isEmergency?: boolean; activeTaskContext?: string; sessionPath?: string; memoryIndex?: string; keptCount?: number; signal?: AbortSignal };

// Obca treść (notatka, wynik narzędzia, odpowiedź modelu) nie może dopisać linii udającej
// etykietę transkryptu (`USER:`, `User:`, `**USER:**`, `ASSISTANT (called: read):`, `PLUGIN:`, `TOOL_RESULT:`).
const LABEL_LIKE_LINE = /^\s*(?:[*_]{1,2})?(?:USER|ASSISTANT|PLUGIN|TOOL_RESULT)\b(?:\s*\([^)]*\))?(?:[*_]{1,2})?\s*:/i;

/** Cytuje linie wyglądające jak etykieta roli (także po samym `\r`); zwykły tekst z dwukropkiem zostaje bez zmian. */
function neutralizeLabelLikeLines(text: string): string {
    if (!text) return text;
    return text.split(/(\r\n|\r|\n)/)
        .map((part, index) => (index % 2 === 0 && LABEL_LIKE_LINE.test(part) ? `> ${part}` : part))
        .join('');
}

/** Stop, zastąpienie strumienia albo anulowanie w kolejce: ktoś przerwał zapytanie, model nie zawiódł. */
export function isInterruptedStream(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    return ('code' in error && error.code === 'aborted') || ('_aborted' in error && error._aborted === true)
        || ('_queueCancelled' in error && error._queueCancelled === true);
}

export class Summarizer {
    declare triggerThreshold: number;
    declare chatModel: SummarizerModel | null | undefined;
    declare compressionPrompt: string;
    /**
     * @param {Object} options
     * @param {number} options.triggerThreshold - % limitu (0.9 = 90%)
     * @param {Object} options.chatModel - ChatModel instance
     * @param {string} [options.compressionPrompt] - Resolved compression skeleton
     *   (agent>global>factory). chat_session resolves it (Summarizer doesn't know the active
     *   agent). Puste = fabryka rozstrzygana DOPIERO PRZY UŻYCIU (`getSummaryPrompt`), bo
     *   `defaultCompressionPrompt()` idzie za językiem instrukcji modelu i wybór przy konstrukcji
     *   obiektu zamroziłby język na czas życia okna.
     */
    constructor(options: SummarizerOptions = {}) {
        this.triggerThreshold = options.triggerThreshold || 0.9;
        this.chatModel = options.chatModel;
        this.compressionPrompt = options.compressionPrompt || '';
    }

    /**
     * Generuje progressive summary: łączy stare streszczenie z nowymi wiadomościami.
     * @param {Array} messages - [{role, content, tool_calls?, tool_call_id?}...]
     * @param {string} previousSummary - Dotychczasowe streszczenie (puste przy pierwszej sumaryzacji)
     * @param {Object} options - Opcje: { isEmergency, activeTaskContext }
     * @returns {Promise<string|null>} Nowe streszczenie lub null przy błędzie. Przerwanie rzuca:
     *   wołacz nie może go wziąć za milczący model.
     */
    async summarize(messages: ChatMessage[], previousSummary = '', options: SummaryOptions = {}) {
        if (!this.chatModel) {
            log.warn('Summarizer', 'No chat model provided.');
            return null;
        }

        try {
            const summaryPrompt = this.getSummaryPrompt(messages, previousSummary, options);
            const apiMessages = [
                { role: 'user', content: summaryPrompt }
            ];

            const mode = options.isEmergency ? 'EMERGENCY structured' : 'structured';
            log.debug('Summarizer', `Generating ${mode} summary from`, messages.length, 'messages...');
            const response = await streamToComplete(this.chatModel as StreamChatModelLike, apiMessages, { signal: options.signal });
            const text = response.text || null;
            if (text) {
                log.debug('Summarizer', 'Summary generated:', text.length, 'chars');
            }
            return text;
        } catch (error) {
            if (isInterruptedStream(error)) throw error;
            log.error('Summarizer', 'Error generating summary:', error);
            return null;
        }
    }

    /**
     * Wyciąga tekst z wiadomości (obsługa string / Array multimodal).
     * @param {Object} msg - Message object {role, content, tool_calls?...}
     * @returns {string}
     */
    _extractContent(msg: ChatMessage) {
        if (!msg.content) return '';
        if (typeof msg.content === 'string') return msg.content;
        if (Array.isArray(msg.content)) {
            return msg.content
                .filter((b: ContentBlock) => b.type === 'text')
                .map((b: ContentBlock) => b.text)
                .join('\n');
        }
        return String(msg.content || '');
    }

    /**
     * Wyciąga nazwy narzędzi użytych w rozmowie (z tool_calls).
     * @param {Array} messages
     * @returns {string[]} Unikalne nazwy tooli
     */
    _extractToolNames(messages: ChatMessage[]) {
        const tools = new Set<string>();
        for (const msg of messages) {
            if (msg.tool_calls) {
                for (const tc of msg.tool_calls) {
                    if (tc.function?.name) tools.add(tc.function.name);
                }
            }
        }
        return [...tools];
    }

    /** Czy wiadomość pochodzi od wtyczki/maszyny (po pochodzeniu, a w starych sesjach po znanym nagłówku). */
    _isPluginMessage(msg: ChatMessage): boolean {
        if (msg.role === 'system') return true;
        if (msg.role !== 'user') return false;
        if (msg.origin === 'human') return false;
        return msg.origin === 'machine'
            || msg._nudge === true
            || msg._subTaskNotification === true
            || msg._artifactSummon === true
            || isLegacyMachineContent(msg.role, this._extractContent(msg));
    }

    /**
     * Wyciąga wiadomości usera (do zachowania w podsumowaniu; pomija wiadomości maszyny).
     * @param {Array} messages
     * @returns {string[]} Treści wiadomości usera
     */
    _extractUserMessages(messages: ChatMessage[]) {
        return messages
            .filter((m: ChatMessage) => m.role === 'user' && !m.tool_call_id && !this._isPluginMessage(m))
            .map((m: ChatMessage) => {
                const text = neutralizeLabelLikeLines(this._extractContent(m));
                // Skracaj bardzo długie wiadomości (np. wklejony kod) ale zachowaj sens
                if (text.length > 300) {
                    return text.slice(0, 300) + '...';
                }
                return text;
            })
            .filter((t: string) => t.length > 0);
    }

    /**
     * Buduje prompt do progressive summarization.
     * W trybie emergency: dodaje sekcję `summarizer.in_progress` z aktywnym todo/planem.
     * @param {Array} messages
     * @param {string} previousSummary
     * @param {Object} options - { isEmergency, activeTaskContext, sessionPath, memoryIndex, keptCount }
     */
    getSummaryPrompt(messages: ChatMessage[], previousSummary = '', options: SummaryOptions = {}) {
        const { isEmergency = false, activeTaskContext = '', sessionPath = '', memoryIndex = '', keptCount } = options;

        // Buduj tekst rozmowy
        const conversationText = messages
            .filter((m: ChatMessage) => m.role === 'user' || m.role === 'assistant' || m.role === 'tool' || m.role === 'system')
            .map((m: ChatMessage) => {
                let content = neutralizeLabelLikeLines(this._extractContent(m));

                // Skracaj bardzo długie wyniki tooli (zachowaj esencję)
                if (m.role === 'tool' && content.length > 800) {
                    content = content.slice(0, 800) + tm('summarizer.truncated');
                }

                // Oznacz tool_calls w assistant messages
                let toolCallInfo = '';
                if (m.tool_calls) {
                    const names = m.tool_calls.map((tc: SummarizerToolCall) => tc.function?.name).filter(Boolean);
                    if (names.length > 0) {
                        toolCallInfo = tm('summarizer.called', { names: names.join(', ') });
                    }
                }

                const label = m.role === 'tool'
                    ? 'TOOL_RESULT'
                    : this._isPluginMessage(m)
                        ? 'PLUGIN'
                        : m.role.toUpperCase();
                return `${label}${toolCallInfo}: ${content}`;
            })
            .join('\n\n');

        // Wyciągnij wiadomości usera osobno
        const userMessages = this._extractUserMessages(messages);
        const userMessagesSection = userMessages.length > 0
            ? `\n${tm('summarizer.user_messages_header')}\n${userMessages.map((m, i) => `${i + 1}. "${m}"`).join('\n')}\n`
            : '';

        // Wyciągnij użyte narzędzia
        const toolNames = this._extractToolNames(messages);
        const toolsSection = toolNames.length > 0
            ? `\n${tm('summarizer.tools_used', { names: toolNames.join(', ') })}\n`
            : '';

        const keptSection = (typeof keptCount === 'number' && keptCount > 0)
            ? `\n${tm('summarizer.kept_messages', { count: keptCount })}\n`
            : '';

        const previousSection = previousSummary
            ? `\n${tm('summarizer.previous_summary_header')}\n---\n${previousSummary}\n---\n`
            : '';

        // Dedup context for MEMORY_CANDIDATES - pass only the brain.md index
        // (pointers), never full note bodies, to keep the token budget tight.
        const memoryIndexSection = memoryIndex
            ? `\n${tm('summarizer.memory_index_header')}\n---\n${memoryIndex}\n---\n`
            : '';

        // Emergency: kontekst aktywnego zadania (todos, plany)
        const taskContextSection = (isEmergency && activeTaskContext)
            ? `\n${tm('summarizer.task_context_header')}\n---\n${activeTaskContext}\n---\n`
            : '';

        // Emergency: dodatkowa sekcja w formacie
        const emergencySection = isEmergency
            ? `\n${tm('summarizer.in_progress')}\n`
            : '';

        const emergencyWarning = isEmergency
            ? `\n${tm('summarizer.emergency_warning')}\n`
            : '';

        const sessionPathSuffix = sessionPath
            ? `\n\n${tm('summarizer.session_path', { path: sessionPath })}`
            : '';

        // The fixed skeleton lives in compressionPrompt.js and is overridable (agent>global>factory).
        // The dynamic pieces below are still composed here and injected into the placeholders
        // (including legacy {{SESSION_PATH}} for user overrides).
        const values: Record<string, string> = {
            DYNAMIC_HEADER: `${emergencyWarning}${previousSection}${memoryIndexSection}${userMessagesSection}${toolsSection}${keptSection}${taskContextSection}`,
            CONVERSATION: conversationText,
            EMERGENCY_SECTION: emergencySection,
            SESSION_PATH: sessionPathSuffix,
        };
        const skeleton = this.compressionPrompt || defaultCompressionPrompt();
        return skeleton.replace(/\{\{(DYNAMIC_HEADER|CONVERSATION|EMERGENCY_SECTION|SESSION_PATH)\}\}/g,
            (_match, key: string) => values[key]);
    }
}
