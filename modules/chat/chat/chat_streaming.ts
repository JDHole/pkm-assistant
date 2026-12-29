import { completeSessionFile, saveSendMessage } from './chat_session.js';
import { cancelMessageEdit, takeMessageEditSubmission, hasPendingMessageEdit } from './messageEdit.js';
import { leaveEdit, recoverSendDraft, restoreSendDraft } from './sendDraft.js';
import { beginSendAdmission, sendAdmission, SendIdentityConflictError } from './sendAdmission.js';
import { BatchSessionWriteError, ForeignSessionError, SessionFileReplacedError, sessionMessageId, bindSessionMessageId } from '../../memory/index.js';
/**
 * @module chat_streaming
 * Streaming, tool-call handling and generation control methods extracted from ChatView.
 * All functions use `this` - they are mixed into ChatView.prototype via Object.assign.
 *
 * Mechanika pętli narzędziowej żyje w modules/agent-loop (runAgentLoop). Ten plik jest TWARZĄ
 * tury czatu: przygotowanie tury (send_message),
 * rendering (handle_chunk), placeholdery/UI narzędzi (hooki) i finalizacja (_finalizeTurn).
 * Iteracje, backstop, sanityzacja transkryptu i obcinanie wyników robi pętla.
 */

import { Notice, Platform } from 'obsidian';
import { SkinManager, hexToRgbTriplet } from '../../crystal-soul/index.js';
import { PROVIDER_INFO, buildCacheMetadata, getModelDisplayName, isLocalPlatform, needsReasoningHistory, supportsEffort, usesAccount } from '../../models/index.js';
import { askCloudConsent, noModelError, chosenModelUnavailable, conversationModelProblem } from './modelGate.js';
import { pendingCloudConsent, storeWindowChoice } from './modelChoice.js';
import { asToolMedia, mediaTextPart, toToolMessageContent } from '../../tools/index.js';
import { log } from '../../../core/utils/Logger.js';
// Status narzędzia i warunek linku „otwórz zapisany plik" liczy JEDNA czysta funkcja z core
// (tę samą czyta MCPClient przy normalizacji i runner subów).
import { docOf, buildContextBlock, extractLastContextSnapshots, fenceContextPayload, sanitizeContextInline, probeFile, countTokens, calibrate, StreamWatchdog, resolveMessageOrigin, toolResultStatus, shouldLinkWrittenFile, AccessGuard } from '../../../core/index.js';
import { buildActiveArtifactBlock } from '../../prompts/index.js';
import type { ActiveNoteContext } from '../../multimodal/index.js';
import {
    createCompactToolChip,
    createToolCallDisplay,
    createThinkingBlock,
    updateThinkingBlock,
    finalizeThinkingBlock,
    createSubAgentBlock,
    createPendingSubAgentBlock,
    createNoteLink,
    isVaultNotePath,
    renderUntrustedMarkdown,
} from '../../ui-components/index.js';
import { getDateLocale, t, tm } from '../../../core/i18n/index.js';
import { buildParentConversationView } from './parentConversationView.js';
import type { ParentConversationMetadata } from '../../sub-agents/index.js';
import { buildDelegateBlockOptions, selectionTextFromArgs } from './delegateBlockView.js';
import { subAgentCallView } from './subAgentCallView.js';
import { findOpenSubQuestion, answeredSubQuestion, renderAnsweredSubQuestion } from './subQuestionView.js';
import streamingManager, { shouldUseFreshModel } from './StreamingManager.js';
import { _tabKey } from './chat_tabs.js';
import { matchTabForOrigin } from './subTaskNotification.js';
import { buildSubTaskResultDelivery } from './subTaskResultDelivery.js';
import { buildSubTaskQuestionDelivery } from './subTaskQuestionDelivery.js';
// Wiadomości maszynowe (spec A3) - dren kolejki niżej renderuje bezpośrednio (bez
// `append_message`), więc musi widzieć ten sam klasyfikator co historia/render na żywo
// (`chat_messages.ts`), inaczej powiadomienie/przywołanie zakolejkowane w trakcie trwającej
// tury wracałoby jako goły dymek usera z surowym JSON-em. Sam KAFELEK (`renderMachineTile`,
// uwaga 5 spec A3-fix) jest TRZECIM plikiem w module, importowanym przez oba mixiny (ten i
// `chat_messages.ts`) - ten plik już importuje `buildBackgroundReceiptText` STAMTĄD, więc import
// w drugą stronę (z `chat_messages.ts`) tworzyłby cykl wartości między dwoma mixinami; trzeci
// plik usuwa duplikat bez tego problemu.
import { buildMachineView, getSubTaskNotificationTaskId, isLegacyMachineContent } from './machineMessage.js';
import { renderMachineTile } from './machineTile.js';
import { historyRenderMark } from './historyRender.js';
import { conversationFile } from './conversationFile.js';
import { endSaveFailures, refuseWhileArchiving, reportSaveFailure } from './saveFailure.js';
import { isArchiving } from '../archiveLock.js';
import { buildBackgroundReceiptText, renderNotificationWithReceipt } from './backgroundReceipt.js';
export { buildBackgroundReceiptText } from './backgroundReceipt.js';
// Krysztal agenta jako CSS var `--cs-agent-crystal` (2.3.0, kolumna dymkow) - ten sam trzeci
// plik (zero cyklu) co `machineMessage.js`/`machineTile.js` wyzej, jeden producent dla
// `_ensureAgentMessageContainer` TU i append_message/render_messages w `chat_messages.ts`.
import { agentCrystalCssVar } from './agentCrystal.js';
import { stripInlineTriggers, buildInlineTriggerInstruction, getInlineTriggerSummary } from './InlineChipPlugin.js';
import { parseTriggersIfHuman, mayRunSlashCommand, registerUrlsIfHuman } from './messagePrivileges.js';
import { dropQueuedMessages, nextQueuedBatch, queueChatMessage, queuedMessages, splitForDraft, takeQueuedMessages } from './queuedMessage.js';
import { reportUnsent } from './unsentMachine.js';
import { isRegeneration, lastQuestion } from './regeneration.js';
import type { CapturedSendContext, QueuedBatch, QueuedChatMessage } from './queuedMessage.js';
import { evaluateSubTaskDelivery, isTabClosing } from './subTaskDelivery.js';
import { safeErrorText } from './safeErrorText.js';
import { addDeviceModelHint } from './deviceModelUi.js';
import { idlePlaceholder } from './inputLifecycle.js';
import { renderAnswerLabel } from './modelLabels.js';
import { followAnswer, shouldFollowAnswer } from './answerScroll.js';
import { accountProblem, accountProblemText, clearAccountTiles, currentSignIn } from './accountTile.js';
import { cutOffNotice } from './cutOffNotice.js';
import { keepErrorForTab, showErrorTile } from './errorTile.js';
import type { ChatError } from './errorTile.js';
import { countDelegationResult, countFinishedRun } from './subUsage.js';
import { registerUrlsFromText } from '../../web/index.js';
import { getCachedToolTokenBreakdown } from './ToolTokenCache.js';
import { getLimits } from '../../../config/limits.js';
import type { ParentConversationProjection } from '../../sub-agents/index.js';
import { freezeParentConversation } from '../../sub-agents/index.js';
import { runAgentLoop } from '../../agent-loop/index.js';
import { RollingWindowMessageStore } from './RollingWindowMessageStore.js';
import { createTurnAbort, stopSubTasksForOwners } from './turnAbort.js';
import { ChatTurnPartialState } from './turnPartial.js';
import { renderPartialAnswer } from './answerActions.js';
import type { ActiveSessionEventInput } from '../../memory/index.js';
import { freezeTurnOwner, ensureTurnSessionEpoch, isFrozenTurnOwnerCurrent } from './turnOwner.js';
import { conversationAgent, goneAgentName } from '../conversationAgent.js';
import { refuseWithoutAgent } from './agentChanges.js';
import { evaluateAutoTurnChain, resetAutoTurnChain } from './autoTurnChain.js';
import { RenderThrottle, shouldPaintFrame } from './renderThrottle.js';
import type { StreamFrame } from './renderThrottle.js';
// Receiver mixina = ZŁOŻONY widok (`ChatViewLike`: klasa + osiem paczek mixinów).
import type { ChatServerManager, ChatTab, ChatViewLike } from './chatViewShape.js';

/**
 * Definicja narzędzia w formacie OpenAI. Nazwa siedzi w `function.name`, ale część
 * dostawców (i stare wpisy rejestru) trzyma ją płasko w `name` - czat czyta OBIE.
 */
type ChatToolDefinition = OpenAiToolDefinition & { name?: string };
import type { Agent } from '../../agents/index.js';
import type { AutonomyMode, StreamWatchdog as StreamWatchdogType, TokenTracker } from '../../../core/index.js';
import type { CacheMetadata, ChatModel, MessageAuthor, ProviderId, ResolverAgentLike } from '../../models/index.js';
import type { OpenAiToolDefinition, ToolDefinition } from '../../tools/index.js';
import type { LoopMessage, ParsedToolCall, RunAgentLoopOptions, RunAgentLoopResult, ToolExecutionContext, ToolResultEntry, Usage } from '../../agent-loop/index.js';
import type { ToolCall as ToolsToolCall } from '../../tools/index.js';
import type { SubAgentToolCallDetail } from '../../ui-components/index.js';
import type { RuntimeSequence, SubTask, SubTaskOrigin, ParentQuestion, SubTaskNoticeClaim } from '../../sub-agents/index.js';
import type { ContentBlock, RollingMessage, RollingWindow } from './RollingWindow.js';
import type { FrozenTurnOwner } from './turnOwner.js';
import type { DelegationProposal } from './chat_artifacts.js';
import type { TurnAbortHandle } from './turnAbort.js';

/**
 * Opcje `send_message`. ⚠️ Funkcja bywa wpięta WPROST jako listener kliknięcia, więc
 * pierwszym argumentem potrafi być `MouseEvent` - dlatego oba pola są `unknown` i czytane
 * z jawnym `typeof` / `resolveMessageOrigin`, nigdy jako „nasz obiekt".
 */
interface SendMessageOptions {
    injectedText?: unknown;
    clock?: () => Date;
    meta?: unknown;
    onAccepted?: () => void;
    deliveryMessageId?: string;
    /** Wysyłka z kolejki: tekst, załączniki, wzmianki i edycja idą stąd, a pole zostaje nietknięte. */
    queued?: QueuedBatch;
    questionDelivery?: { question: ParentQuestion; token: object; claim: SubTaskNoticeClaim; window: RollingWindow; tab: ChatTab; owner: FrozenTurnOwner; abort: TurnAbortHandle };
    resultDelivery?: { taskId: string; owner: FrozenTurnOwner; abort: TurnAbortHandle; key: string; reservation: ResultReservation };
}

function savedResultQuestion(meta: unknown): unknown {
    if (!meta || typeof meta !== 'object' || !('_subTaskResult' in meta)) return undefined;
    const result = meta._subTaskResult;
    return result && typeof result === 'object' && 'question' in result ? result.question : undefined;
}

/**
 * Wynik wywołania narzędzia w zakresie, jaki czyta czat (render bloku, token tracking,
 * side-effecty). Kształt należy do SERWERA narzędzia, więc wszystko jest opcjonalne,
 * a indeks zostaje otwarty na `unknown`.
 */
interface ChatToolResult {
    parentConversation?: ParentConversationMetadata;
    isError?: boolean;
    error?: string;
    success?: boolean;
    /** Delegacja w tle: pokwitowanie startu zamiast wyniku. */
    started?: boolean;
    task_id?: string;
    name?: string;
    sub_id?: string;
    tasks?: Array<{ task_id?: string; name?: string; sub_id?: string; queued?: boolean; parentConversation?: ParentConversationMetadata }>;
    queued?: number;
    result?: string;
    aspect?: string;
    aspect_type?: string;
    /** Leci PROSTO do bloku subagenta (`modules/ui-components`) - jego typy, nie nasze. */
    tools_used?: string[];
    tool_call_details?: Array<SubAgentToolCallDetail & { resultPreview?: string }>;
    duration_ms?: number;
    usage?: Usage;
    base64?: string;
    format?: string;
    path?: string;
    revised_prompt?: string;
    delegation?: boolean;
    [key: string]: unknown;
}

/** Argumenty wywołania narzędzia po sparsowaniu (kształt zależny od narzędzia). */
interface ChatToolArgs {
    task?: string;
    aspect?: string;
    sub_id?: string;
    action?: unknown;
    path?: string;
    [key: string]: unknown;
}

/** Placeholder UI jednego wywołania narzędzia (Faza 1 → Faza 3). */
interface PendingToolEntry {
    toolCall: ParsedToolCall;
    toolDisplay: HTMLElement | null;
    args: ChatToolArgs;
    askUserChannel?: import('../../tools/index.js').AskUserChannel;
}

/** Zakumulowana odpowiedź modelu, w zakresie, jaki maluje `handle_chunk`. */
interface StreamResponse {
    choices?: Array<{ message?: { content?: string; reasoning_content?: string; tool_calls?: unknown[] } }>;
}

/**
 * Kontekst TURY - zamknięcie `send_message`. Zastępuje dawny bogaty wpis `_streamCtxMap`;
 * wszystko, co tura trzyma na własność, żyje TUTAJ, nie na widoku (patrz CLAUDE.md modułu).
 */
interface ChatTurn {
    agentName: string;
    agent: Agent | null;
    owner: FrozenTurnOwner;
    turnId: number;
    abort: TurnAbortHandle;
    partial?: ChatTurnPartialState;
    origin: SubTaskOrigin;
    turnKind: 'user' | 'machine';
    turnStartedSeq?: RuntimeSequence;
    rw: RollingWindow;
    parentConversation?: ParentConversationProjection;
    tt: TokenTracker;
    chatModel: ChatModel;
    model: string;
    /** Dostawca modelu TEJ tury; ustawienie globalne tylko, gdy model go nie podaje. */
    platform: string;
    /** Podpis odpowiedzi tej tury. */
    author?: MessageAuthor;
    /** Myślenie ostatniej odpowiedzi: pętla oddaje na końcu sam tekst. */
    lastReasoning?: string;
    autonomy: AutonomyMode | undefined;
    hasUsedDelegate: boolean;
    delegateNudgeAdded?: boolean;
    skillActiveAt: number | null;
    skillArtifactCreated: boolean;
    skillTodoNudgeAdded?: boolean;
    cacheTelemetryEnabled: boolean;
    rawResults: Map<string | undefined, { result: ChatToolResult | undefined; error: Error | null }>;
    pendingEntries: PendingToolEntry[];
    toolCallsContainer: HTMLElement | null | undefined;
    lastRoundToolResults: Array<{ id: string | undefined; content: string | unknown[] }>;
    lastApiInput: number;
    lastApiOutput: number;
    lastCacheMeta: CacheMetadata | null;
    responseRecorded: boolean;
    lastInputTokens: number;
    lastInputChars: number;
    watchdog?: StreamWatchdogType;
    streamId?: string;
    /** Wynik zapisu zdarzeń tury dla usera: `false` = dysk odmówił. */
    onSaved?: (ok: boolean, events?: readonly ActiveSessionEventInput[]) => void;
    /** Uzupełnij plik po awarii dysku; rzuca, gdy nadal nie przyjmuje zapisu. */
    completeFile?: () => Promise<void>;
}

/** Najpierw to, czego dysk nie przyjął wcześniej. `false` = nadal odmawia i nic nowszego nie wolno dopisać. */
async function completeFileFirst(turn: ChatTurn): Promise<boolean> {
    const file = conversationFile(turn.rw);
    if (!file.incomplete && !file.summaryWaits || !turn.completeFile) return true;
    try {
        await turn.completeFile();
        return true;
    } catch {
        turn.onSaved?.(false);
        return false;
    }
}

async function appendTurnSessionEvent(turn: ChatTurn, event: ActiveSessionEventInput): Promise<void> {
    const memory = turn.owner.memory;
    const path = turn.origin.sessionPath;
    if (!memory || !path || !await completeFileFirst(turn)) return;
    try {
        await memory.appendSessionEvent(path, event, turn.origin.sessionEpoch ?? null);
        turn.onSaved?.(true, [event]);
    } catch {
        log.warn('Chat', 'Frozen turn session event could not be persisted');
        turn.onSaved?.(false);
    }
}

async function appendTurnSessionEvents(turn: ChatTurn, events: ActiveSessionEventInput[]): Promise<void> {
    if (events.length === 0) return;
    const memory = turn.owner.memory;
    const path = turn.origin.sessionPath;
    if (!memory || !path || !await completeFileFirst(turn)) return;
    const expectedEpoch = turn.origin.sessionEpoch ?? null;
    let retryFrom = 0;
    if (typeof memory.appendSessionEvents === 'function') {
        try {
            await memory.appendSessionEvents(path, events, expectedEpoch);
            turn.onSaved?.(true, events);
            return;
        } catch (err) {
            if (!(err instanceof BatchSessionWriteError) || err.writtenCount === null) {
                log.warn('Chat', 'Frozen turn session event could not be persisted');
                turn.onSaved?.(false);
                return;
            }
            retryFrom = err.writtenCount;
        }
    }
    for (const event of events.slice(retryFrom)) {
        await appendTurnSessionEvent(turn, event);
    }
}

function dedupeToolDefinitions(definitions: ChatToolDefinition[]) {
    const seen = new Set();
    const out = [];
    for (const def of definitions || []) {
        const name = def?.function?.name || def?.name;
        if (!name || seen.has(name)) continue;
        seen.add(name);
        out.push(def);
    }
    return out;
}

function getAgentServerFilter(serverManager: ChatServerManager | undefined, agent: Agent | null) {
    if (serverManager?.getAllowedServerNamesForAgent) {
        return serverManager.getAllowedServerNamesForAgent(agent);
    }
    return agent?.preferredServers || [];
}

/**
 * `toolCall.arguments` bywa stringiem JSON zależnie od platformy. Musi być JEDNA kopia
 * wzorca „string → JSON.parse w try/catch, inaczej obiekt" dla czterech call-site'ów
 * (parsowanie placeholdera i wyniku współdzieli argumenty; osobne są odczyty vault_read i vault_write).
 * Cztery osobne kopie dawałyby okazję do pominięcia jednej przy przyszłej poprawce, po cichu
 * zwracając `{}`.
 */
function parseToolCallArgs(toolCall: ParsedToolCall): ChatToolArgs {
    // TS-boundary: argumenty wypisuje MODEL - string JSON (OpenAI) albo obiekt (Anthropic);
    // czytamy z nich wyłącznie pola opisane w `ChatToolArgs`.
    return (typeof toolCall.arguments === 'string'
        ? (() => { try { return JSON.parse(toolCall.arguments) as ChatToolArgs; } catch { return {}; } })()
        : (toolCall.arguments || {})) as ChatToolArgs;
}

function isSendWindowActive(view: ChatViewLike, owner: FrozenTurnOwner): boolean {
    return view.rollingWindow === owner.rollingWindow && (!owner.tab || owner.tab.isActive);
}

/** Komenda `/`, którą wolno wykonać z tego tekstu; zwykły tekst i nieznane `/…` dają `null`. */
function slashCommandIn(view: ChatViewLike, text: string, meta: unknown) {
    return mayRunSlashCommand(meta) && text.startsWith('/') ? view.slashCommands?.match?.(text) ?? null : null;
}

function nextQueued(view: ChatViewLike, window: RollingWindow): QueuedBatch | null {
    return nextQueuedBatch(window, entry => !!slashCommandIn(view, entry.text, entry.meta));
}

/** Strzałka w górę pokazuje wiadomości tak, jak user je wysłał, a nie sklejoną paczkę. */
function rememberInput(view: ChatViewLike, texts: string[]): void {
    for (const text of texts) view.inputHistory?.push(text);
    while (view.inputHistory?.length > 20) view.inputHistory.shift();
}

/** Licznik tur w procesie - tożsamość tury, żeby watchdog nie ubił cudzej tury po nazwie agenta. */
let _turnSeq = 0;

/**
 * Oczko: otwartego pliku ze strefy No-Go nie wysyłamy wcale, także jego nazwy (wyjątek: `admin_access`).
 * Liczy się tylko strefa, nie pełna bramka `read`: plik otworzył sam użytkownik. Bez ścieżki nie da się
 * ustalić strefy, więc odpowiedź brzmi „nie".
 */
function mayShowOpenFile(view: ChatViewLike, path?: string): boolean {
    return !!path && !AccessGuard.isNoGoFor(conversationAgent<Agent>(view), path);
}

function previousTimezoneOffset(messages: readonly RollingMessage[]): number | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].timezoneOffset !== undefined) return messages[i].timezoneOffset;
    }
    return undefined;
}

function imageUrlOf(block: ContentBlock): string | undefined {
    return block.type === 'image_url' && typeof block.image_url?.url === 'string' ? block.image_url.url : undefined;
}

/** Obrazy Oczka z podmienianej wiadomości: wszystko poza obrazami załączników usera, bo te wracają przez `userAttachments`. */
function preservedNoteImages(message: RollingMessage | undefined, attachments: RollingMessage['userAttachments']): ContentBlock[] {
    if (!message || !Array.isArray(message.content)) return [];
    const attachmentUrls = new Set<string>();
    for (const attachment of attachments ?? []) {
        if (attachment.type === 'image') attachmentUrls.add(`data:${attachment.mimeType};base64,${attachment.content}`);
    }
    return message.content.filter(block => {
        const url = imageUrlOf(block);
        return typeof url === 'string' && !attachmentUrls.has(url);
    });
}

function messageCarryingNoteSnapshot(
    messages: readonly RollingMessage[],
    snapshot: { path: string; content: string } | undefined,
): RollingMessage | undefined {
    if (!snapshot) return undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
        const found = extractLastContextSnapshots([messages[i].contextBlock]).activeNote;
        if (found && found.path === snapshot.path && found.content === snapshot.content) return messages[i];
    }
    return undefined;
}

function messageHasImages(message: RollingMessage | undefined, images: readonly ContentBlock[]): boolean {
    if (!message || !Array.isArray(message.content)) return false;
    const urls = new Set<string>();
    for (const block of message.content) {
        const url = imageUrlOf(block);
        if (url) urls.add(url);
    }
    return images.every(image => {
        const url = imageUrlOf(image);
        return typeof url === 'string' && urls.has(url);
    });
}

/**
 * Uchwyć otwarty plik i bramkę No-Go synchronicznie, zanim oddamy sterowanie `await`.
 * Dla wyłączonego Oczka i plików ze strefy No-Go zwraca `null` (brak ścieżki, treści i obrazów).
 */
function captureOczkoNote(view: ChatViewLike, isHuman: boolean): Omit<CapturedSendContext, 'sentAt' | 'artifactId'> {
    if (view.env?.settings?.pkmAssistant?.enableOczko === false) {
        return { openNotePath: null };
    }
    const path = view.app?.workspace?.getActiveFile?.()?.path;
    if (!path || !mayShowOpenFile(view, path)) return { openNotePath: null };
    if (!isHuman) return { openNotePath: path };
    const noteContextPromise: NonNullable<CapturedSendContext['noteContextPromise']> = (async () => {
        try {
            const value = await view._buildActiveNoteContext();
            return { kind: 'ready', value };
        } catch (error: unknown) {
            return { kind: 'error', error };
        }
    })();
    return { openNotePath: path, noteContextPromise };
}

/**
 * Zbuduj zamrożony blok `<context>`/`<kontekst>` dla pojedynczej wiadomości użytkownika/maszyny.
 * - Wiadomości człowieka: zawsze `Now` + ścieżka otwartej notatki (gdy Oczko włączone i poza No-Go);
 *   treść i obrazy notatki oraz aktywny artefakt tylko wtedy, gdy zmieniły się od ostatniego dołączenia
 *   obecnego jeszcze w oknie; nieprzeczytana poczta tylko gdy `count > 0`.
 * - Wiadomości maszyny: samo `Now` + ewentualna ścieżka otwartej notatki (bez treści, obrazów, poczty i artefaktu).
 * - Ponowienie (`preservedBlock`): zachowuje pierwotny blok 1:1.
 */
async function composeMessageContext(
    view: ChatViewLike,
    owner: { agent?: Agent | null; artifactId?: unknown },
    priorMessages: readonly RollingMessage[],
    opts: {
        isHuman: boolean;
        sentAt: Date;
        openNotePath?: string | null;
        noteResult?: Awaited<CapturedSendContext['noteContextPromise']>;
        preservedBlock?: string;
        preservedTimezoneOffset?: number;
        preservedNoteImages?: readonly ContentBlock[];
    },
): Promise<{ contextBlock: string; timezoneOffset: number; noteImages: ContentBlock[] }> {
    if (opts.preservedBlock) {
        return {
            contextBlock: opts.preservedBlock,
            timezoneOffset: opts.preservedTimezoneOffset ?? opts.sentAt.getTimezoneOffset(),
            noteImages: [...(opts.preservedNoteImages ?? [])],
        };
    }

    let noteCtx: ActiveNoteContext | null = null;
    if (opts.noteResult?.kind === 'error') {
        log.warn('Chat', 'Oczko context failed:', opts.noteResult.error);
    } else {
        noteCtx = opts.noteResult?.value ?? null;
    }

    const prevTz = previousTimezoneOffset(priorMessages);
    const resolvedPath = noteCtx?.path ?? opts.openNotePath ?? null;
    if (!opts.isHuman) {
        return {
            contextBlock: buildContextBlock({
                date: opts.sentAt,
                previousTimezoneOffset: prevTz,
                openNotePath: resolvedPath,
            }),
            timezoneOffset: opts.sentAt.getTimezoneOffset(),
            noteImages: [],
        };
    }

    const [inboxPing, artifactRaw] = await Promise.all([
        (async () => {
            try {
                return await view.plugin?.agentManager?.getInboxPing?.(owner.agent) ?? null;
            } catch (e) {
                log.debug('Chat', 'Could not get inbox ping for context block:', e);
                return null;
            }
        })(),
        (async () => {
            const artifactId = typeof owner.artifactId === 'string' ? owner.artifactId : '';
            if (!artifactId || !view.plugin?.artifactStore?.read) return '';
            try {
                const thin = await view.plugin.artifactStore.read(artifactId);
                return thin ? buildActiveArtifactBlock(thin) : '';
            } catch (e) {
                log.debug('Chat', 'Could not read active artifact for context block:', e);
                return '';
            }
        })(),
    ]);

    const snapshots = extractLastContextSnapshots(priorMessages.map(m => m.contextBlock));
    const cleanPath = sanitizeContextInline(resolvedPath);
    const fencedNote = noteCtx?.text ? fenceContextPayload(noteCtx.text, 'active_note') : '';
    const noteSnapshotMessage = messageCarryingNoteSnapshot(priorMessages, snapshots.activeNote);
    const noteImagesStillInWindow = !noteCtx?.images?.length || messageHasImages(noteSnapshotMessage, noteCtx.images);
    const noteChanged = !!fencedNote && (
        !snapshots.activeNote
        || snapshots.activeNote.path !== cleanPath
        || snapshots.activeNote.content !== fencedNote
        || !noteImagesStillInWindow
    );
    const fencedArtifact = artifactRaw ? fenceContextPayload(artifactRaw, 'active_artifact') : '';
    const artifactChanged = !!fencedArtifact && snapshots.activeArtifact !== fencedArtifact;

    const contextBlock = buildContextBlock({
        date: opts.sentAt,
        previousTimezoneOffset: prevTz,
        openNotePath: resolvedPath,
        activeNoteContent: noteChanged ? fencedNote : undefined,
        inboxPing,
        activeArtifactContent: artifactChanged ? fencedArtifact : undefined,
    });
    return {
        contextBlock,
        timezoneOffset: opts.sentAt.getTimezoneOffset(),
        noteImages: noteChanged && noteCtx?.images?.length ? [...noteCtx.images] : [],
    };
}
interface ResultReservation { owner: FrozenTurnOwner; abort: TurnAbortHandle; key: string; started: boolean }
const resultReservations = new WeakMap<ChatViewLike, ResultReservation>();
/**
 * Rozmowy, których plik nie przyjął wiadomości od suba (przejęta na innym urządzeniu, pełny dysk). Dostawa z timera
 * ponawiałaby się bez końca, więc czeka na dowód, że zapis działa: przyjętą wiadomość człowieka.
 */
const refusedDeliveries = new WeakSet<RollingWindow>();
function refusedDeliveryError(error: unknown, name: string): Error {
    if (error instanceof ForeignSessionError) return new Error(t('chat.streaming.delivery_foreign', { name }));
    if (error instanceof SessionFileReplacedError || error instanceof SendIdentityConflictError) return new Error(t('chat.streaming.delivery_file_gone', { name }));
    return new Error(t('chat.streaming.delivery_refused', { name, reason: safeErrorText(error) }));
}

function ownerViewIsActive(view: ChatViewLike, owner: FrozenTurnOwner): boolean {
    return owner.tab?.isActive === true && view.rollingWindow === owner.rollingWindow;
}

function hasActiveResultReservation(view: ChatViewLike): boolean {
    const reservation = resultReservations.get(view);
    return !!reservation && !reservation.abort.isAborted() && ownerViewIsActive(view, reservation.owner);
}

/**
 * Nowa wiadomość człowieka przyjęta przez agenta zdejmuje jego pamięć odmów, więc następna próba
 * znów pokazuje okno zgody. Niczego nie zatwierdza. Tury maszynowe tego nie wołają.
 */
function forgetDenials(view: ChatViewLike, agentName: string): void {
    // Pusta nazwa wyczyściłaby w `clearDenials` pamięć WSZYSTKICH agentów.
    if (agentName) view.plugin?.mcpClient?.clearDenials?.(agentName);
}

/**
 * @param opts - `injectedText` = treść tury, która NIE pochodzi z pola wpisywania
 *   (powiadomienie o wyniku suba z tła). Wtedy `input_area` jest NIETYKANE - user może mieć
 *   tam własny szkic - a ścieżki „to pisał człowiek" (historia inputu, wzmianki `@`, załączniki,
 *   komendy `/`) są pominięte. `meta` ląduje na wiadomości w oknie kontekstu (znacznik
 *   pochodzenia). Kolejka wiadomości jest dla wstrzykniętej tury pomijana z innego
 *   powodu - wynik suba czeka w kolejce notifiera, nie w kolejce usera.
 *
 *   ⚠️ `send_message` bywa wpięte jako listener kliknięcia, więc pierwszym argumentem potrafi
 *   być `MouseEvent`. Dlatego czytamy z `opts` wyłącznie `injectedText` (z jawnym
 *   `typeof === 'string'`) i `meta` - nigdy nie zakładamy, że to NASZ obiekt.
 *
 *   `meta.origin` to PROWENIENCJA - kto napisał tekst. `'human'` nadają
 *   wyłącznie ścieżki z pola wpisywania (guzik Wyślij, Enter, kolejka); brak znacznika =
 *   maszyna (fail-closed). To OSOBNA oś od `injectedText`: ta mówi tylko „tekst NIE pochodzi
 *   z pola wpisywania" (mechanika inputu: historia, załączniki, czyszczenie pola). Guzik artefaktu,
 *   propozycja delegacji i komentarz inline idą przez `sendPluginMessage`, czyli jako `queued`
 *   z pieczątką maszyny. Nie mylić też z `turnOrigin` niżej
 *   - tamto jest adresem zwrotnym delegacji w tle.
 */
/**
 * Wyznacza pochodzenie zapisywane w oknie i pliku sesji. Brak przywilejów człowieka
 * (`resolveMessageOrigin(...) === 'machine'`) nie oznacza sam z siebie „napisała maszyna":
 * nieznane pochodzenie (np. ponowienie po wczytaniu) zostaje nieznane, chyba że oryginał
 * miał jawny znacznik `'machine'` albo treść ma rozpoznany nagłówek maszynowy.
 */
function resolveStoredOrigin(rawMeta: object, content: string): 'human' | 'machine' | undefined {
    if ('_unknownOrigin' in rawMeta && rawMeta._unknownOrigin === true) {
        return isLegacyMachineContent('user', content) ? 'machine' : undefined;
    }
    if ('origin' in rawMeta && rawMeta.origin === 'human') return 'human';
    if ('origin' in rawMeta && rawMeta.origin === 'machine') return 'machine';
    return isLegacyMachineContent('user', content) ? 'machine' : undefined;
}

function withStoredOrigin(meta: Record<string, unknown>, storedOrigin: 'human' | 'machine' | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = { ...meta };
    delete out._unknownOrigin;
    if (storedOrigin) out.origin = storedOrigin;
    else delete out.origin;
    return out;
}

export async function send_message(this: ChatViewLike, opts: SendMessageOptions = {}) {
    const questionDelivery = opts?.questionDelivery;
    const resultDelivery = opts?.resultDelivery;
    const injectedText = typeof opts?.injectedText === 'string' ? opts.injectedText.trim() : '';
    const isInjected = injectedText.length > 0;

    // Proweniencja liczona RAZ i doklejana do meta wiadomości - dalej pytamy już tylko o nią.
    const messageOrigin = resolveMessageOrigin(opts?.meta);
    const isHuman = messageOrigin === 'human';
    const turnKind = messageOrigin === 'human' ? 'user' : 'machine';
    const rawMeta = opts?.meta && typeof opts.meta === 'object' ? opts.meta : {};
    const messageMeta: Record<string, unknown> = { ...rawMeta, origin: messageOrigin };
    const preservedContextBlock = 'contextBlock' in rawMeta && typeof rawMeta.contextBlock === 'string' && rawMeta.contextBlock
        ? rawMeta.contextBlock
        : undefined;
    const preservedTimezoneOffset = 'timezoneOffset' in rawMeta && typeof rawMeta.timezoneOffset === 'number'
        ? rawMeta.timezoneOffset
        : undefined;
    const queued = isInjected ? undefined : opts?.queued;
    const submissionTime = queued?.capturedContext?.sentAt ?? (opts.clock ?? (() => new Date()))();
    const rawText = isInjected ? injectedText : queued?.text ?? this.input_area.value.trim();
    // Markery `@@skill:` parsujemy TYLKO w tekście od człowieka - treść artefaktu, `context_summary`
    // z propozycji delegacji czy wynik suba to cudzy tekst, nie polecenie usera.
    const inlineTriggers = parseTriggersIfHuman(rawText, messageMeta);
    const text = inlineTriggers.length > 0 ? (stripInlineTriggers(rawText) || rawText) : rawText;
    if (!text) {
        if (!isInjected) cancelMessageEdit(this.rollingWindow);
        return;
    }
    const sendWindow = this.rollingWindow;

    // Agenta usunięto. Tekst człowieka zostaje w polu, a o tekście wtyczki mówi ten sam komunikat co po Stopie.
    if (goneAgentName(this)) {
        if (isHuman && !isInjected) refuseWithoutAgent(this);
        else if (!isInjected) reportUnsent(this, [{ text: rawText, meta: messageMeta }]);
        return;
    }

    // Tekst zostaje w polu, a pole przechodzi do nowej rozmowy. Wynik suba zostaje w swojej kolejce.
    if (isArchiving(sendWindow)) {
        if (isHuman && !isInjected) refuseWhileArchiving(sendWindow);
        else if (!isInjected && !queued) {
            if (this.input_area.value.trim() === rawText) this.resetInputArea();
            reportUnsent(this, [{ text: rawText, meta: messageMeta }]);
        }
        return;
    }

    // Przed kolejką, więc w trakcie odpowiedzi tekst też zostaje w polu.
    const refusedCommand = !isInjected && slashCommandIn(this, text, messageMeta) ? this.slashCommands.refused?.(text) : null;
    if (refusedCommand) {
        new Notice(t('chat.command.no_argument', { command: refusedCommand.name }), 8000);
        return;
    }

    if (!isInjected && slashCommandIn(this, text, messageMeta)?.duringTurn) {
        await this.slashCommands.execute(text, { view: this, plugin: this.plugin });
        return;
    }

    const reservationOwner = this._questionAutoTurn?.kind === 'reserved' && isQuestionOwnerCurrent(this, this._questionAutoTurn);
    if (isHuman && reservationOwner && this._questionAutoTurn?.kind === 'reserved' && !this._questionAutoTurn.accepted) {
        const key = _tabKey(this.chatTabs.find(tab => tab.isActive));
        // Przerwanie przygotowania pytania idzie torem Stopu: gdy trwa jego przyjęcie (zapis wiadomości
        // i sesji), czeka na `admission.finish()`, a wiadomość człowieka zostaje w kolejce.
        const preparing = this._preparingTurns.get(key);
        if (preparing) {
            const stopPreparing = () => preparing.abort.abort('manual-stop');
            if (!sendAdmission(preparing.rollingWindow)?.deferStop(stopPreparing)) stopPreparing();
        }
        this._questionAutoTurn = { kind: 'idle' };
        this._subTaskTurnPending = false;
    }

    // A human message that arrives before the reserved result delivery has started wins:
    // the reservation is dropped and the result stays in the notifier for the next drain.
    const unstartedResult = isHuman && !isInjected ? resultReservations.get(this) : undefined;
    if (unstartedResult && !unstartedResult.started && !unstartedResult.abort.isAborted() && ownerViewIsActive(this, unstartedResult.owner)) {
        unstartedResult.abort.abort('manual-stop');
        if (this._preparingTurns.get(unstartedResult.key)?.abort === unstartedResult.abort) this._preparingTurns.delete(unstartedResult.key);
        resultReservations.delete(this);
        if (this._questionAutoTurn?.kind !== 'reserved') this._subTaskTurnPending = false;
    }

    // ── MESSAGE QUEUE: if generating, queue message for after completion ──
    const busy = this.is_generating || (!isInjected && hasActiveResultReservation(this)) || [...this._preparingTurns.values()].some(turn => turn.rollingWindow === sendWindow && (!turn.abort.isAborted() || !!sendAdmission(turn.rollingWindow)) && turn.abort !== (resultDelivery?.abort ?? questionDelivery?.abort))
        || (isHuman && reservationOwner && this._questionAutoTurn?.kind === 'reserved' && this._questionAutoTurn.accepted);
    if (busy || (!isInjected && !queued && queuedMessages(sendWindow).length > 0)) {
        if (isInjected) {
            // Dostawca wyniku sprawdza `is_generating` PRZED wstrzyknięciem, więc tu nie
            // powinniśmy trafić. Jak jednak trafimy - wynik ZOSTAJE w kolejce notifiera
            // (claim jest potwierdzany dopiero po przyjęciu wiadomości), a do kolejki
            // usera nie wolno wkładać powiadomienia.
            if (!questionDelivery) this._subTaskTurnPending = false;
            log.warn('Chat', 'Powiadomienie o subie trafiło na trwającą turę - pomijam wstrzyknięcie');
            return;
        }
        // Dren zastał rozmowę zajętą: jego wpisy nadal czekają na początku kolejki.
        if (queued) return;
        // Komenda nie zabiera załączników: czekają na wiadomość, tak jak przy wysyłce wprost.
        const command = !!slashCommandIn(this, rawText, messageMeta);
        const corrected = isHuman ? takeMessageEditSubmission(sendWindow) : undefined;
        const captured = command ? undefined : {
            sentAt: submissionTime,
            artifactId: this.currentArtifactId ?? null,
            ...captureOczkoNote(this, isHuman),
        };
        queueChatMessage(sendWindow, rawText, messageMeta, {
            attachments: command ? [] : this.attachmentManager?.snapshotAttachments?.() ?? [],
            mentions: command ? [] : this.mentionAutocomplete?.getMentions?.() ?? [],
            editedMessage: corrected,
            ...(captured ? { capturedContext: captured } : {}),
        });
        this.resetInputArea();
        if (!command || corrected) {
            if (this.attachmentManager?.hasAttachments?.()) this.attachmentManager.clear();
            if (this.mentionAutocomplete?.hasMentions?.()) this.mentionAutocomplete.clear();
        }
        restoreSendDraft(this);
        refreshQueueBar(this);
        // Rozmowa jest już wolna, ale starsze wiadomości jeszcze czekają na dren: ta staje za nimi.
        if (!busy) scheduleQueueDrain(this);
        log.info('Chat', `Wiadomość zakolejkowana (${messageOrigin}): "${text.slice(0, 60)}..."`);
        return;
    }

    if (queued) {
        dropQueuedMessages(sendWindow, queued.entries);
        refreshQueueBar(this);
        // Po ponawianym pytaniu stanęło nowsze albo go nie ma: wysłane teraz zdublowałoby się albo skasowało tamto.
        if (isRegeneration(messageMeta) && queued.editedMessage !== lastQuestion(sendWindow)) {
            new Notice(t('chat.regenerate_outdated'), 8000);
            if (queuedMessages(sendWindow).length) scheduleQueueDrain(this);
            return;
        }
    }
    // Bind the whole submission before the first yield, including edit intent and input data.
    // Later awaits may change the selected tab, agent and memory cursor. Use this owner for
    // writes/model context, and isOwnerActive only for painting. Keep the tab key as a value:
    // archive_new may change the tab's sessionPath in place while this turn is running.
    if (resultDelivery && resultReservations.get(this) === resultDelivery.reservation) resultDelivery.reservation.started = true;
    const owner = freezeTurnOwner(this);
    if (resultDelivery || questionDelivery) Object.assign(owner, resultDelivery?.owner ?? questionDelivery?.owner);
    const ownerTabKey = resultDelivery?.key ?? _tabKey(owner.tab);
    const rw = owner.rollingWindow!;
    const turnAbort = resultDelivery?.abort ?? questionDelivery?.abort ?? createTurnAbort();
    owner.signal = turnAbort.signal;
    const isOwnerActive = () => isSendWindowActive(this, owner);
    // Edycja z kolejki dotyczy wiadomości, która mogła w międzyczasie zniknąć z okna.
    const queuedEdit = queued?.editedMessage && sendWindow.messages.includes(queued.editedMessage) ? queued.editedMessage : undefined;
    // Z kolejki podmienia też ponowienie, a ono bywa maszynowe.
    const editing = !isInjected && (queued ? !!queuedEdit : isHuman && hasPendingMessageEdit(sendWindow));
    const editedMessage = queued ? queuedEdit : isHuman && !isInjected ? takeMessageEditSubmission(sendWindow) : undefined;
    const hasAttachments = !isInjected && (queued ? queued.attachments.length > 0 : this.attachmentManager?.hasAttachments());
    const userAttachments = queued ? (hasAttachments ? queued.attachments : undefined)
        : hasAttachments ? this.attachmentManager?.snapshotAttachments?.() : undefined;
    const userMentions = queued ? queued.mentions
        : !isInjected ? this.mentionAutocomplete?.getMentions().map(mention => ({ ...mention })) : undefined;
    const attachmentManager = this.attachmentManager;
    // Start while A still owns the mention chips/permissions. Observe rejection immediately;
    // persistence below can itself yield or fail before we await this result.
    const mentions = (isInjected ? Promise.resolve({ displayText: text, contextText: '' }) : this._resolveMentions(text, queued?.mentions))
        .then(value => ({ kind: 'ready' as const, value }), (error: unknown) => ({ kind: 'error' as const, error }));
    // Capture Oczko's file and permission predicate while the submitting tab is selected.
    const capturedNote = queued?.capturedContext ?? (preservedContextBlock ? {} : captureOczkoNote(this, isHuman));
    const slash = mayRunSlashCommand(messageMeta) && text.startsWith('/');
    let commandHandled = false;
    let submittedChipsCleared = false;
    const clearSubmittedChips = () => {
        if (isInjected || queued || !isOwnerActive()) return;
        submittedChipsCleared = true;
        if (hasAttachments) this.attachmentManager!.clear();
        if (this.mentionAutocomplete?.hasMentions()) this.mentionAutocomplete.clear();
    };
    const clearSubmittedInput = () => {
        if (isInjected || queued || !isOwnerActive() || this.input_area.value.trim() !== rawText) return;
        this.resetInputArea();
        // Commands such as /save do not consume the attachments waiting for a message.
        // Te z edytowanej wiadomości na żadną nie czekają: należą do historii.
        if (!slash || editedMessage) clearSubmittedChips();
    };
    let userMessageId: string | undefined;
    let accepted = false;
    let admission: ReturnType<typeof beginSendAdmission> | undefined;
    let persisted = false;
    let turnSessionPath = '';
    const acknowledge = () => {
        if (accepted) return;
        accepted = true;
        this._autoTurnChainCounts ??= new Map();
        if (isHuman) this._autoTurnChainCounts?.set(owner.agentName, resetAutoTurnChain());
        if (isHuman) {
            refusedDeliveries.delete(rw);
            forgetDenials(this, owner.agentName);
            this._autoTurnChainGenerations ??= new Map();
            this._autoTurnChainGenerations.set(owner.agentName, (this._autoTurnChainGenerations.get(owner.agentName) ?? 0) + 1);
        }
        opts.onAccepted?.();
        if (questionDelivery) {
            questionDelivery.claim.ack();
            if (this._questionAutoTurn?.kind === 'reserved' && this._questionAutoTurn.token === questionDelivery.token) {
                this._questionAutoTurn.accepted = true;
            }
        }
    };
    let recovered = false;
    const recoverDraft = () => {
        if (accepted || recovered || isInjected || commandHandled) return;
        recovered = true;
        // Co wysłano po tej wiadomości, wraca razem z nią. Oddajemy od końca, bo każdy oddany tekst staje na początku pola.
        returnQueue(this, rw);
        if (!isHuman) reportUnsent(this, [{ text: rawText, meta: messageMeta }]);
        // Ponowienie niczego z pola nie wzięło, a pytanie z odpowiedzią nadal są w rozmowie.
        if (isRegeneration(messageMeta)) return;
        const chipsTaken = submittedChipsCleared || !!queued;
        // Tekst wtyczki do pola nie wraca, ale to, co zabrała z niego człowiekowi, tak.
        if (!isHuman && (!chipsTaken || !userAttachments?.length && !userMentions?.length)) return;
        recoverSendDraft(this, owner, { text: isHuman ? rawText : '',
            attachments: chipsTaken ? userAttachments ?? [] : [],
            mentions: chipsTaken ? userMentions ?? [] : [], editedMessage });
    };
    turnAbort.signal.addEventListener('abort', recoverDraft, { once: true });
    clearSubmittedInput();
    // Poprawka wyszła z pola, więc wraca to, co stało w nim przed edycją. Przed komendą, bo `/clear` wymienia okno.
    if (!isInjected && !queued) restoreSendDraft(this);
    // Stop/close own the preparation from the first I/O, not merely prompt construction.
    let settle!: () => void;
    const settled = new Promise<void>(resolve => { settle = resolve; });
    this._preparingTurns.set(ownerTabKey, { tab: owner.tab, rollingWindow: rw, abort: turnAbort });
    const preparation = this._preparingTurns.get(ownerTabKey)!;
    preparation.settled = settled;
    let liveTurn: ChatTurn | undefined;
    const followAgent = (agentName: string, memory: FrozenTurnOwner['memory'], path: string): void => {
        owner.agentName = agentName;
        owner.memory = memory;
        owner.sessionPath = path;
        owner.sessionWriter = undefined;
        owner.acceptedIdentity = { id: owner.tab?.sessionId, path: owner.tab?.sessionPath, epoch: owner.tab?.sessionEpoch };
        turnSessionPath = path;
        if (liveTurn) {
            liveTurn.agentName = agentName;
            Object.assign(liveTurn.origin, { agentName }, path ? { sessionPath: path } : {});
        }
    };
    preparation.followAgent = followAgent;
    const releaseWindow = rw.beginTurn?.({ signal: turnAbort.signal, choice: owner.modelChoice });
    if (isOwnerActive()) {
        this.set_generating(true);
        clearAccountTiles(this);
    }
    const turnStartedSeq = this.plugin?.subTaskRegistry?.issueTurnStartSequence();
    const sendStart = Date.now();
    const activeAgentName = owner.agentName || '?';
    log.info('Chat', `[${activeAgentName}] send_message → "${text.slice(0, 80)}${text.length > 80 ? '...' : ''}"`);
    // Keep the existing turn body indentation to avoid obscuring its history in this diff.
    try {
    if (slash) {
        preparation.command = true;
        commandHandled = await this.slashCommands?.execute(text, { view: this, plugin: this.plugin }) ?? false;
        if (commandHandled) return;
        preparation.command = false;
    }
    if (turnAbort.isAborted()) return;
    if (slash && !submittedChipsCleared && !this.input_area.value.trim()) clearSubmittedChips();
    // Przed zapisem: pytanie wraca do pola i czeka na inny model. Wstrzyknięty wynik suba nie ma
    // dokąd wrócić (dren podawałby go w kółko), więc on dowie się dopiero przy doborze modelu.
    // Edycja usuwa dalszą część rozmowy, więc pyta także o model domyślny.
    if (!isInjected && (owner.modelChoice?.model || editing)) {
        const problem = conversationModelProblem(this, owner.agent, owner.modelChoice);
        if (problem) throw problem;
    }
    if (pendingCloudConsent(this, rw, owner.agent)) {
        // Auto-tura nie ma kogo zapytać. Wynik suba zostaje w kolejce do wiadomości człowieka.
        if (isInjected) return;
        if (!await askCloudConsent(this, rw)) { recoverDraft(); return; }
        if (turnAbort.isAborted()) return;
        // Zgoda jest częścią wyboru tej rozmowy; model tury się przez nią nie zmienia.
        owner.modelChoice = rw.modelChoice;
    }

    // Retry preserves the pre-attachment source; null explicitly marks inseparable legacy content.
    // Tekst maszyny nie jest rozmową rodzica: nie dostaje `parentConversationText`, tylko opcjonalny `displayText`.
    const parentConversationText = 'parentConversationText' in rawMeta
        ? (typeof rawMeta.parentConversationText === 'string' ? rawMeta.parentConversationText : undefined)
        : isHuman ? text : undefined;
    delete messageMeta.parentConversationText;
    const mentionResult = await mentions;
    if (turnAbort.isAborted()) return;
    if (mentionResult.kind === 'error') throw mentionResult.error;
    const { displayText: mentionDisplayText, contextText: mentionContextText } = mentionResult.value;
    userMessageId = opts.deliveryMessageId ?? crypto.randomUUID();
    const combinedText = mentionContextText ? mentionContextText + '\n\n' + mentionDisplayText : mentionDisplayText;
    const attachmentResult = hasAttachments ? attachmentManager!.buildMessageContent(combinedText, userAttachments) : null;
    const hasImageAttachments = Array.isArray(attachmentResult?.content)
        && attachmentResult.content.some(b => b.type === 'image_url');
    let hasActiveNoteImages = false;

    // Phase A: finish every read before changing the conversation or writing its file.
    const noteResult = await capturedNote.noteContextPromise;
    if (turnAbort.isAborted()) return;
    // Agent usunięty na innym urządzeniu: menedżer zgłasza to czatowi, a ten przerywa tę wysyłkę i oddaje tekst do pola.
    await this.plugin?.agentManager?.checkAgentFiles?.();
    if (turnAbort.isAborted()) return;
    if (owner.sessionPath && owner.memory?.loadActiveSession && owner.memory.vault?.adapter) {
        const probe = await probeFile(owner.memory.vault.adapter, owner.sessionPath);
        if (turnAbort.isAborted()) return;
        if (probe === 'unknown') throw new SendIdentityConflictError();
        if (probe === 'exists') {
            const parsed = await owner.memory.loadActiveSession(owner.sessionPath);
            if (turnAbort.isAborted()) return;
            if ((parsed.metadata.epoch ?? null) !== owner.sessionEpoch) throw new SendIdentityConflictError();
        }
    }
    // Raz na okno: usunięcie wszystkich wiadomości opróżnia je, a to nadal ta sama
    // rozmowa. Okna odtworzone z pliku mają `null` od początku. Awaria odczytu nie zatrzymuje
    // wysyłki, rozmowa startuje wtedy bez przekazania.
    if (rw.previousHandoff === undefined) {
        const handoff = rw.messages.length === 0
            ? await owner.memory?.getSessionHandoff?.().catch(() => null) ?? null
            : null;
        if (turnAbort.isAborted()) return;
        rw.previousHandoff = handoff;
    }
    const editIndex = editedMessage ? rw.messages.indexOf(editedMessage) : -1;
    const priorMessages = editIndex >= 0 ? rw.messages.slice(0, editIndex) : rw.messages;
    const artifactId = queued?.capturedContext?.artifactId;
    const composedContext = await composeMessageContext(this, { agent: owner.agent, artifactId: artifactId === undefined ? owner.artifactId : artifactId }, priorMessages, {
        isHuman,
        sentAt: submissionTime,
        openNotePath: capturedNote.openNotePath,
        noteResult,
        preservedBlock: preservedContextBlock,
        preservedTimezoneOffset,
        preservedNoteImages: preservedContextBlock ? preservedNoteImages(editedMessage, userAttachments) : undefined,
    });
    if (questionDelivery) {
        const { question, token, window, tab } = questionDelivery;
        const reservation = this._questionAutoTurn;
        const activeTab = matchTabForOrigin(this.chatTabs, question.owner, _tabKey);
        const valid = !isTabClosing(tab) && reservation?.kind === 'reserved' && reservation.token === token
            && activeTab === tab && tab.isActive === true && isOwnerActive() && sendWindow === window
            && isQuestionOwnerCurrent(this, question)
            && !this._streamCtxMap.has(ownerTabKey) && !this._drainSuppressed
            && evaluateAutoTurnChain(this._autoTurnChainCounts?.get(question.owner.agentName) || 0,
                getLimits(this.env?.settings).max_consecutive_auto_turns).allowed
            && this.plugin?.subTaskRegistry?.isQuestionOpen(question.taskId, question.id) === true;
        if (!valid) return;
    }
    if (turnAbort.isAborted()) return;
    if (!isFrozenTurnOwnerCurrent(this, owner)) { recoverDraft(); return; }
    if (opts.deliveryMessageId && (!owner.memory || !owner.sessionPath)) throw new SendIdentityConflictError();
    messageMeta.contextBlock = composedContext.contextBlock;
    messageMeta.timezoneOffset = composedContext.timezoneOffset;
    const removed = editIndex >= 0 ? rw.messages.slice(editIndex) : [];
    const removedIds = [...(rw.removedMessageIds ?? []), ...removed.map(sessionMessageId)];
    const removedRanges = [...(rw.removedMessageRanges ?? []), ...(removed.length ? [{
        from: sessionMessageId(removed[0]), to: sessionMessageId(removed[removed.length - 1]),
    }] : [])];
    const savedUserContent = hasAttachments && attachmentResult ? mentionDisplayText : combinedText;
    const storedOrigin = resolveStoredOrigin(rawMeta, savedUserContent);
    const storedMeta = withStoredOrigin(messageMeta, storedOrigin);
    const userEvent: ActiveSessionEventInput = {
        type: 'user_message', message_id: userMessageId, agentName: activeAgentName,
        content: savedUserContent, timestamp: new Date().toISOString(),
        context_block: {
            text: composedContext.contextBlock,
            timezoneOffset: composedContext.timezoneOffset,
            ...(storedOrigin === 'machine' ? { origin: 'machine' } : {}),
        },
        ...(parentConversationText !== undefined ? { parent_conversation_text: { text: parentConversationText } } : {}),
        ...(savedResultQuestion(messageMeta) ? { question: savedResultQuestion(messageMeta) } : {}),
    };
    // Phase B: Stop and lifecycle operations wait for disk, RAM and the receipt together.
    // No await separates the final cancellation check above from entering this section.
    admission = beginSendAdmission(rw);
    if (opts.deliveryMessageId) {
        const existing = rw.messages.find(message => sessionMessageId(message) === opts.deliveryMessageId
            || 'subTaskId' in rawMeta && typeof rawMeta.subTaskId === 'string' && message.subTaskId === rawMeta.subTaskId
            || 'questionId' in rawMeta && typeof rawMeta.questionId === 'string' && message.questionId === rawMeta.questionId);
        if (existing) bindSessionMessageId(existing, userMessageId);
    }
    if (owner.sessionPath) conversationFile(rw).requireWritten();
    /** Cała rozmowa razem z tą wiadomością, jednym zapisem. */
    const saveWhole = async (changes: Parameters<typeof saveSendMessage>[3], newFile = false) => {
        const savedMessage = {
            role: 'user', content: savedUserContent,
            ...(parentConversationText !== undefined ? { parentConversationText } : {}),
            ...storedMeta,
        };
        bindSessionMessageId(savedMessage, userMessageId!);
        const write = conversationFile(rw).begin((editIndex >= 0 ? rw.messages.slice(0, editIndex) : rw.messages)
            .filter(message => sessionMessageId(message) !== userMessageId));
        await saveSendMessage.call(this, userEvent, owner, [...write.messages, savedMessage], { ...changes, newMessageId: userMessageId }, newFile);
        write.done();
    };
    if ((removedIds.length || opts.deliveryMessageId) && owner.memory?.saveSession) {
        await saveWhole({ removedMessageIds: removedIds, removedRanges });
    } else if (questionDelivery || resultDelivery) {
        if (!await completeSessionFile.call(this, owner.agentName, rw, { path: owner.sessionPath, epoch: owner.sessionEpoch })) throw new SessionFileReplacedError();
        await owner.memory?.appendSessionEvent(owner.sessionPath, userEvent, owner.sessionEpoch);
    } else if (!owner.sessionPath || await completeSessionFile.call(this, owner.agentName, rw, { path: owner.sessionPath, epoch: owner.sessionEpoch })) {
        // Wpisy, których dysk nie przyjął w poprzedniej turze, stoją już w pliku przed tym pytaniem.
        await this.appendToActiveSession?.(userEvent, owner);
    } else await saveWhole({}, true);
    persisted = true;
    conversationFile(rw).noteSaved([userMessageId]);
    if (!questionDelivery && !await ensureTurnSessionEpoch(this, owner)) throw new SendIdentityConflictError();
    if (editIndex >= 0) rw.removeMessages(editIndex);
    const acknowledged = new Set(removedIds);
    rw.removedMessageIds = (rw.removedMessageIds ?? []).filter(id => !acknowledged.has(id));
    rw.removedMessageRanges = (rw.removedMessageRanges ?? []).filter(range => !acknowledged.has(range.from));
    if (!rw.messages.some(message => sessionMessageId(message) === userMessageId)) await this.append_message('user', attachmentResult?.content ?? combinedText,
        hasAttachments || mentionContextText ? mentionDisplayText : undefined,
        { ...storedMeta, ...(parentConversationText !== undefined ? { parentConversationText } : {}), userAttachments, userMentions, sessionMessageId: userMessageId }, owner);
    // The compatibility fallback also creates durable state, so it belongs to B.
    const ownerTabSessionPath = owner.tab?.sessionPath;
    const ownerTabSessionEpoch = owner.tab?.sessionEpoch ?? null;
    turnSessionPath = owner.sessionPath || (owner.memory ? await owner.memory.startActiveSession(owner.agentName).catch(() => '') : '');
    const turnSessionEpoch = owner.sessionPath === turnSessionPath
        ? owner.sessionEpoch
        : (owner.memory?.activeSessionPath === turnSessionPath ? owner.memory.sessionEpoch ?? null : null);
    if (!turnAbort.isAborted() && isFrozenTurnOwnerCurrent(this, owner)
        && turnSessionPath && owner.tab && owner.memory?.activeSessionPath === turnSessionPath
        && (owner.memory.sessionEpoch ?? null) === turnSessionEpoch
        && owner.tab.sessionPath === ownerTabSessionPath
        && (owner.tab.sessionEpoch ?? null) === ownerTabSessionEpoch
        && _tabKey(owner.tab) === ownerTabKey) {
        // Po Nowej sesji klucz stanu to agentName, a sessionId jest pusty.
        // Zachowaj ten klucz, zanim sessionPath zmieni wynik _tabKey w trakcie tury.
        if (!owner.tab.sessionId) owner.tab.sessionId = ownerTabKey;
        owner.tab.sessionPath = turnSessionPath;
        owner.tab.sessionEpoch = turnSessionEpoch;
    }

    storeWindowChoice(this, rw, { path: turnSessionPath, epoch: turnSessionEpoch });
    acknowledge();
    if (editing && isOwnerActive()) await this.render_messages();
    if (!isInjected && isHuman) rememberInput(this, queued ? queued.entries.map(entry => entry.text) : [rawText]);
    this.lastMessageTimestamp = Date.now();
    admission.finish();
    if (turnAbort.isAborted()) return;
    // Przechwycone okno + tracker tury: store pętli i cała finalizacja operują na TYM oknie,
    // nawet jeśli user przełączy zakładkę.
    // Konstruktor widoku zakłada oba pola i żadna ścieżka ich nie zeruje - zamrożenie je tylko kopiuje.
    const parentConversation = rw.parentConversation;
    const tt = owner.tokenTracker!;

    // Toggle UI state + show immediate visual feedback
    if (isOwnerActive()) {
        this.set_generating(true);
        this.showTypingIndicator(t('chat.streaming.preparing'));
    } else {
        const state = this._agentStates.get(ownerTabKey ?? '');
        if (state) state.isGenerating = true;
    }
    // Preparation already owns the generating state; release the delivery reservation
    // once the accepted message has a session identity.
    const currentResultReservation = resultReservations.get(this);
    if (resultDelivery && currentResultReservation === resultDelivery.reservation) resultReservations.delete(this);
    if (!resultReservations.get(this) || resultReservations.get(this)?.abort.isAborted()) {
        if (this._questionAutoTurn?.kind !== 'reserved' || questionDelivery) this._subTaskTurnPending = false;
    }
    if (questionDelivery && this._questionAutoTurn?.kind === 'reserved' && this._questionAutoTurn.token === questionDelivery.token) {
        this._questionAutoTurn = { kind: 'idle' };
    }

    // Get system prompt for the TURN OWNER (includes memory: brain + active context)
    const agentManager = this.plugin?.agentManager;
    if (agentManager) {
        const t1 = Date.now();
        const platform = this.env?.settings?.pkmAssistant?.chat?.platform || '';
        const isLocalModel = isLocalPlatform(platform);
        // Nie ma sekcji trybu w promptcie - workMode nie istnieje.
        // Drugi argument = agent-WŁAŚCICIEL. Bez niego prompt składałby się z persony i pamięci
        // agenta, który akurat jest na wierzchu.
        if (rw.mobileEnvironment === undefined) {
            rw.mobileEnvironment = agentManager.getMobileEnvironment?.() ?? null;
        }
        const basePrompt = await agentManager.getActiveSystemPromptWithMemory({
            mobileEnvironment: rw.mobileEnvironment ?? undefined,
            previousHandoff: rw.previousHandoff,
            isLocalModel,
            // AgentManager w 2.7.1 jeszcze dopełniał prompt pocztą. W czacie należy ona do wiadomości.
            inboxPing: null,
        }, owner.agent);
        rw.setSystemPrompt(basePrompt);
        if (inlineTriggers.length > 0) {
            // Marker @@skill: nie woła skill_execute. Resolwujemy skill TU (async/plugin-zależne)
            // z overridami per-agent - „doczepki nie giną" (prompt_append) - i wstrzykujemy
            // PEŁNY przepis do instrukcji tury. Nieznany skill → krótka nota.
            const resolvedSkills: Record<string, { name: string; prompt?: string }> = {};
            for (const m of inlineTriggers) {
                if (m.type !== 'skill') continue;
                const cfg = agentManager.resolveSkillConfig?.(m.name, owner.agent!);
                if (cfg) resolvedSkills[m.name] = { name: cfg.name, prompt: cfg.prompt };
            }
            const triggerInstruction = buildInlineTriggerInstruction(inlineTriggers, resolvedSkills);
            rw.setSystemPrompt(`${rw.baseSystemPrompt || basePrompt}\n\n${triggerInstruction}`);
            log.info('Chat', `Inline triggers: ${getInlineTriggerSummary(inlineTriggers)}`);
        }
        log.timing('Chat', `System prompt build (${basePrompt.length} znaków, local=${isLocalModel})`, t1);
    }

    // Oczko: obrazy nowej lub zmienionej notatki trafiają tylko do tej wiadomości (treść jest już w bloku kontekstu).
    if (composedContext.noteImages.length > 0) {
        const msgs = rw.messages;
        const lastUserIdx = msgs.findIndex(message => sessionMessageId(message) === userMessageId);
        if (lastUserIdx >= 0 && msgs[lastUserIdx].role === 'user') {
            const msg = msgs[lastUserIdx];
            if (typeof msg.content === 'string') {
                msg.content = [{ type: 'text', text: msg.content }];
            }
            if (Array.isArray(msg.content)) msg.content = [...msg.content, ...composedContext.noteImages];
            hasActiveNoteImages = true;
        }
        log.debug('Chat', `Oczko: "${capturedNote.openNotePath || this.app?.workspace?.getActiveFile?.()?.name || ''}" (${composedContext.noteImages.length} images)`);
    }

    // Profil i nazwa właściciela - z zamrożenia sprzed budowy promptu, nie z lustra.
    const activeAgent = owner.agent;
    const streamAgentName = owner.agentName;
    if (turnAbort.isAborted()) {
        if (this._preparingTurns.get(ownerTabKey)?.abort === turnAbort) this._preparingTurns.delete(ownerTabKey);
        return;
    }

    // === STREAMING CONTEXT (per-tab) - MINIMALNY wpis ===
    // Mechanika tury żyje w zamknięciu `turn` niżej. _streamCtxMap trzyma tylko to, co czytają
    // INNE metody: handle_chunk (ctx.agent → nagłówek/kolor) oraz needsFreshModel (size > 1 =
    // współbieżny stream w tym ChatView).
    //
    // Klucz należy do zakładki, a turnId chroni nową turę tej samej zakładki.
    if (turnAbort.isAborted()) {
        if (this._preparingTurns.get(ownerTabKey)?.abort === turnAbort) this._preparingTurns.delete(ownerTabKey);
        return;
    }
    const turnId = ++_turnSeq;
    // Uchwyt przerwania TEJ tury (`turnAbort`, założony wyżej razem z guzikiem Stop) wchodzi
    // teraz do wpisu `_streamCtxMap` - stamtąd sięga po niego `stop_generation(ownerTabKey)`
    // i zamknięcie widoku. Ten sam obiekt niesie `turn` (czyta go pętla i watchdog) - nie kopia.
    const preparing = this._preparingTurns.get(ownerTabKey);
    this._streamCtxMap.set(ownerTabKey, {
        tab: preparing?.abort === turnAbort ? preparing.tab : owner.tab,
        agentName: streamAgentName,
        agent: activeAgent,
        rollingWindow: rw,
        tokenTracker: tt,
        turnId,
        startedAt: sendStart,
        own: isHuman,
        signIn: currentSignIn(this),
        abort: turnAbort,
        settled,
        followAgent,
        ...(owner.modelChoice ? { modelChoice: owner.modelChoice } : {}),
    });
    // Tura ma już wpis w mapie - skrzynka kontaktowa na czas przygotowania nie jest potrzebna.
    if (this._preparingTurns.get(ownerTabKey)?.abort === turnAbort) this._preparingTurns.delete(ownerTabKey);

    // === SNAPSHOT for "Pokaż prompt" in Settings ===
    if (this.plugin) {
        this.plugin._lastSentSnapshot = {
            systemPrompt: rw.baseSystemPrompt,
            conversationSummary: rw.conversationSummary || '',
            lastUserMessage: text,
            timestamp: Date.now(),
            agentName: streamAgentName,
            agentEmoji: '',
        };
    }

    try {
        // Get or create chat model - fresh instance if another stream is already active.
        // ChatModel.stream() is NOT concurrent-safe on the same instance.
        //
        // Sprawdzać trzeba plugin-globalnie przez StreamingManager, nie tylko po rozmiarze
        // `_streamCtxMap` tego ChatView: przy wielu tabach każdy widziałby swój lokalny size=1
        // i używałby shared cache → cross-tab race. Fresh instance gdy jakikolwiek inny stream
        // już leci albo gdy w obrębie tego ChatView jest współbieżność.
        // Sama decyzja („lokalna współbieżność ALBO jakikolwiek inny stream") mieszka w
        // `StreamingManager.ts` - pliku bez `obsidian`, z testami obu stron.
        const needsFreshModel = shouldUseFreshModel(this._streamCtxMap.size, streamingManager.getActiveStreams().length);
        // Model rozwiązywany dla agenta-WŁAŚCICIELA. Bez `agent` `get_chat_model` czyta
        // `getActiveAgent()`, więc tura zaczęta u A jechałaby modelem (i kluczem) agenta B.
        const chat_model = this.get_chat_model({ skipCache: needsFreshModel, agent: owner.agent, choice: owner.modelChoice ?? null });
        if (!chat_model?.stream) {
            if (owner.modelChoice?.model) throw chosenModelUnavailable(this, owner.modelChoice.model);
            throw noModelError(this, owner.agent);
        }
        const sCtx = this._streamCtxMap.get(ownerTabKey);
        if (sCtx) sCtx.chatModel = chat_model;

        // Dopiero teraz znamy faktyczną instancję tury (także przy skipCache).
        // Ostrzeżenia i adapter czytają jej ten sam katalog, bez pobierania go z sieci.
        try {
            const modelName = usesAccount(chat_model.providerId)
                ? getModelDisplayName(this.plugin, { platform: chat_model.providerId, model: chat_model.modelId }) : chat_model.modelKey || 'model';
            if (hasImageAttachments && !this._isCurrentModelVision(owner.agent, chat_model)) {
                new Notice(t('chat.streaming.model_no_vision', { model: modelName }), 6000);
            }
            if (hasActiveNoteImages && !this._isCurrentModelVision(owner.agent, chat_model)) {
                new Notice(t('chat.streaming.oczko_no_vision', { model: modelName }), 6000);
            }
        } catch (error) { void error; /* Advisory only; the adapter strips unsupported images. */ }

        log.timing('Chat', `TOTAL send→loop (model: ${chat_model.modelKey || 'unknown'}, parallel: ${needsFreshModel})`, sendStart);

        // Start streaming - closured callbacks know which agent they belong to
        // Ostatnia treść namalowana przez handle_chunk (cykl życia jak current_message_container) -
        // czyta to _finalizeTurn, żeby wiedzieć czy finalna wersja różni się od tego, co widzi user.
        if (isOwnerActive()) this._lastPaintedContent = null;
        if (isOwnerActive()) this.showTypingIndicator();

        // Extended thinking: universal flag for all providers that support it.
        // Liczony RAZ na turę, nie per kontynuację.
        const showThinking = this.env?.settings?.pkmAssistant?.showThinking ?? true;
        const thinkingFlag = showThinking ? true : undefined;
        const chosenEffort = owner.modelChoice?.effort;
        const effort = chosenEffort && supportsEffort(chat_model.providerId, chat_model.modelId, chat_model.models) ? chosenEffort : undefined;

        // ADRES ZWROTNY TURY: dokąd ma wrócić wynik suba odpalonego w tle.
        // Liczony RAZ na turę (nie per tool call), bo user może w trakcie przełączyć zakładkę
        // albo agent może zacząć nową sesję - powiadomienie ma trafić tam, SKĄD wyszło zlecenie.
        // Sesja i zakładka MUSZĄ pochodzić z zamrożenia sprzed budowy promptu: czytanie ich
        // tutaj, czyli już po awaitach, po przełączeniu zakładki celowałoby w cudzą zakładkę.

        // `ownerTabKey` - liczony RAZ, na samym starcie send_message, przed pierwszym awaitem
        // (patrz komentarz przy jego deklaracji). Reużyty tu zamiast ponownego
        // `_tabKey(owner.tab)`, żeby nie było DWÓCH miejsc liczących ten sam klucz w jednej turze.
        const turnOrigin = {
            agentName: streamAgentName,
            ...(turnSessionPath ? { sessionPath: turnSessionPath } : {}),
            // Nieznana epoka = brak pola (jak w `SubTaskOrigin`), nigdy `null`.
            ...(turnSessionEpoch ? { sessionEpoch: turnSessionEpoch } : {}),
            ...(!turnSessionEpoch && owner.sessionEpochFailure ? { sessionEpochFailure: owner.sessionEpochFailure } : {}),
            ...(ownerTabKey ? { tabKey: ownerTabKey } : {}),
        };

        if (sCtx) sCtx.origin = turnOrigin;

        // Kontekst tury (zamknięcie). Zastępuje dawny bogaty wpis _streamCtxMap.
        const turn: ChatTurn = {
            agentName: owner.agentName,
            agent: activeAgent,
            owner,                       // zamrożony właściciel tury
            turnId,                      // tożsamość tury (patrz _streamCtxMap wyżej)
            abort: turnAbort,            // przerwanie TEJ tury (zatrzask, patrz turnAbort.ts)
            origin: turnOrigin,          // adres zwrotny dla delegacji w tle
            turnKind,
            turnStartedSeq,
            rw,
            parentConversation,
            tt,
            chatModel: chat_model,
            model: chat_model?.modelKey || '',
            platform: chat_model.providerId || this.env?.settings?.pkmAssistant?.chat?.platform || '',
            ...(chat_model.providerId && chat_model.modelId ? { author: { platform: chat_model.providerId, model: chat_model.modelId } } : {}),
            // Tryb PYTAŃ per-czat → egzekutor, z zamrożenia: `_switchTab` przestawia
            // `this.currentAutonomy`, więc bez zamrożenia zlecenie wydane w `edge` kończyłoby w `yolo`.
            autonomy: owner.autonomy,
            hasUsedDelegate: false,
            // Tura z markerem @@skill: startuje z aktywnym skillem (iteracja 0) - przepis
            // wstrzyknięty do promptu, więc nie ma tu wywołania narzędzia do wykrycia.
            skillActiveAt: inlineTriggers.some(m => m.type === 'skill') ? 0 : null,
            skillArtifactCreated: false,         // czy po skillu stworzono todo/plan
            cacheTelemetryEnabled: this.env?.settings?.pkmAssistant?.cacheTelemetryEnabled !== false,
            // per-response stash (nadpisywane per iterację):
            rawResults: new Map(),               // toolCall.id → { result, error } dla onToolResults
            pendingEntries: [],                  // placeholdery UI z onToolCallsParsed (kolejność = tool_calls)
            toolCallsContainer: null,
            lastRoundToolResults: [],            // { id, content } do journala tool_result
            lastApiInput: 0,
            lastApiOutput: 0,
            lastCacheMeta: null,
            responseRecorded: false,             // czy onUsage już zapisał tę odpowiedź do TokenTracker
            // Estymata wejścia PER TURA (_captureInputEstimate), nie per widok - inaczej dwie
            // tury naraz w jednym ChatView dzieliłyby jedno pole `this._lastInputTokens`.
            lastInputTokens: 0,
            lastInputChars: 0,
            onSaved: (ok, events = []) => {
                if (!ok) conversationFile(rw).refused();
                else conversationFile(rw).noteSaved(events.map(event => event.message_id));
                if (ok) endSaveFailures(rw);
                // Tura przerwana albo bez okna w czacie kończy się po archiwizacji lub koszu: jej pliku ma nie być.
                else if (!turnAbort.isAborted() && (isOwnerActive() || [...this._agentStates.values()].some(state => state.rollingWindow === rw))) {
                    reportSaveFailure(rw, streamAgentName);
                }
            },
        };

        liveTurn = turn;
        turn.completeFile = async () => {
            // Zamrożona tura nie zakłada nowego pliku; zrobi to następna wiadomość.
            if (!await completeSessionFile.call(this, owner.agentName, rw, { path: turnSessionPath, epoch: turnSessionEpoch })) throw new SessionFileReplacedError();
        };

        // Watchdog martwego streamu: zdechnięty lokalny most/serwer potrafi trzymać
        // połączenie bez ANI JEDNEGO chunka (log "[ChatAdapter] no chunk") - bez watchdoga tura
        // wisiała aż do ręcznego Stopa (twardy timeout XHR to dopiero 600 s). Zbrojony na start
        // każdego wywołania modelu (onIterationStart/onBackstop), karmiony chunkami, rozbrajany
        // na tool calls i koniec pętli - czas pracy narzędzi się NIE liczy (osobne timeouty w
        // modules/tools/). Dostawca bez strumienia (xAI) woła chunk raz, po pełnym complete() -
        // cisza mid-flight jest tam normalna, watchdog wyłączony. Konto ChatGPT na telefonie też
        // oddaje całe ciało naraz, więc `onStall` milczy przy `answersAtOnce`. Pyta o dostawcę i model TEJ tury.
        const stallTimeoutMs = PROVIDER_INFO[turn.platform as ProviderId]?.streamMode === 'complete'
            ? 0
            : getLimits(this.env?.settings).chat_stream_stall_timeout_ms;
        turn.watchdog = new StreamWatchdog({
            timeoutMs: stallTimeoutMs,
            // Pytamy w chwili ciszy, bo połączenie może przejść na odpowiedź w jednym kawałku w trakcie tury (komputer za proxy).
            onStall: (silentMs) => { if (!chat_model.answersAtOnce) this._onStreamStall(turn, silentMs); },
        });
        let partialTile: HTMLElement | undefined;
        turn.partial = new ChatTurnPartialState({
            agentName: streamAgentName, ownerTabKey, sessionPath: turnSessionPath, turnId, rw,
            memory: owner.memory && {
                appendSessionEvent: async (_path, event) => {
                    try {
                        await turn.completeFile!();
                        const saved = await owner.memory!.appendSessionEvent(turnSessionPath, event);
                        conversationFile(rw).noteSaved([event.message_id]);
                        return saved;
                    } catch (error) {
                        conversationFile(rw).refused();
                        throw error;
                    }
                },
            },
            onChange: (receipt) => {
                const live = this._streamCtxMap.get(ownerTabKey);
                if (live && live.turnId !== turnId) return;
                if (!this._isTurnActiveTab(turn)) return;
                const view = buildMachineView(receipt, { t,
                    getTask: id => this.plugin?.subTaskRegistry?.getTask?.(id),
                    getThread: id => this.plugin?.subTaskRegistry?.getThread?.(id),
                });
                if (!view) return;
                // Guziki stoją pod kafelkiem, więc idziemy za nim na sam dół. Kto przewinął w górę, zostaje tam, gdzie czyta.
                const follows = shouldFollowAnswer(this);
                partialTile ??= this.messages_container.createDiv({ cls: 'cs-message cs-message--system' });
                void renderPartialAnswer(this, partialTile, receipt, view);
                if (follows) this.scrollToBottom(false);
            },
        });
        if (sCtx) sCtx.partial = turn.partial;
        if (sCtx) sCtx.watchdog = turn.watchdog; // stop_generation / onClose rozbrajają przez ctx

        // Tracking multi-tab (StreamingManager).
        // `WorkspaceLeaf.id` nie jest w `obsidian.d.ts`, ale jest w runtime - stąd węższy odczyt.
        const streamId = `${(this.leaf as { id?: string })?.id || 'main'}::${ownerTabKey}`;
        turn.streamId = streamId; // _onStreamStall wyrejestrowuje stream sam (finally może nie ruszyć)
        const modelId = chat_model?.modelKey || chat_model?.modelId || null;
        streamingManager.startStream(streamId, {
            agent: streamAgentName,
            modelId,
            meta: {}
        });

        // resolveTools jest wołane na START KAŻDEJ iteracji. Asymetria enabledTools zachowana:
        // 1. wywołanie (start tury) BEZ filtra enabledTools (parytet z dawnym send_message),
        // kolejne (kontynuacje) Z filtrem (parytet z dawnym continueWithToolResults).
        let toolIterIdx = 0;
        // Trace pętli → .pkm-assistant/logs/trace.log. Label chat/<agent>#<8 znaków id sesji>
        // (id sesji z basename activeSessionPath; brak sesji → sam label agenta).
        // Ta sama ścieżka sesji, którą niesie `turn.origin` - liczona raz, wyżej.
        const _sessionId = turnSessionPath ? (turnSessionPath.split('/').pop() || '').replace(/\.md$/, '') : '';
        const _traceLabel = _sessionId
            ? `chat/${streamAgentName || '?'}#${_sessionId.slice(0, 8)}`
            : `chat/${streamAgentName || '?'}`;
        const trace = this.plugin?.traceLog?.scope?.(_traceLabel);
        let result;
        try {
            await _consumeUserStoppedSubTasks.call(this, turn);
            // `model`/`resolveTools` niżej: pętla opisuje model i narzędzia WŁASNYMI, węższymi
            // kontraktami (`RunAgentLoopOptions`) - zawężenie stoi w miejscu przekazania.
            result = await runAgentLoop({
                model: chat_model as unknown as RunAgentLoopOptions['model'],
                store: new RollingWindowMessageStore(rw, turn.author && { platform: chat_model.providerId, model: chat_model.modelId }),
                resolveTools: () => this._chatResolveTools(turn, toolIterIdx++ > 0) as ReturnType<NonNullable<RunAgentLoopOptions['resolveTools']>>,
                executeToolCall: (toolCall, context) => this._chatExecuteToolCall(turn, toolCall, context),
                trace,
                limits: {
                    // maxIterations liczone RAZ na turę, nie per kontynuację.
                    maxIterations: getLimits(this.env?.settings).chat_max_iterations,
                    maxToolResultLength: getLimits(this.env?.settings).max_tool_result_length,
                    // Wynik suba = deliverable, nie zrzut narzędzia. Wspólny sufit 15k ucinałby
                    // deep-research suba w połowie.
                    maxToolResultLengthPerTool: {
                        delegate: getLimits(this.env?.settings).subagent_result_max_chars,
                        agent_delegate: getLimits(this.env?.settings).subagent_result_max_chars,
                    },
                    // Pas ostateczny per wywołanie modelu. Watchdog ciszy łapie brak chunków, ale
                    // NIE łapie promisy ubitej z zewnątrz (xhr.abort nie emituje zdarzenia - await
                    // wisiałby wiecznie). Kolejka bramki mostu się nie liczy (gate_admitted).
                    perCallTimeoutMs: getLimits(this.env?.settings).chat_model_call_timeout_ms,
                    synthesisTimeoutMs: getLimits(this.env?.settings).model_synthesis_timeout_ms,
                },
                // Każde pole poza `maxTokens`, `thinking` i `agentName` pętla wkłada do żądania, a dostawcy
                // zgodni z OpenAI przepisują nieznane pola do ciała (OpenAI i Groq odrzucają je błędem 400).
                // `agentName` służy tylko logom pętli: dostawca bierze nazwę agenta z własnego kontekstu.
                modelOptions: { thinking: thinkingFlag, agentName: streamAgentName, ...(effort ? { effort } : {}) },
                hooks: {
                    onIterationStart: () => this._chatOnIterationStart(turn),
                    onToolCallsParsed: (toolCalls) => this._chatOnToolCallsParsed(turn, toolCalls),
                    onToolResults: (results, i) => {
                        conversationFile(rw).noteRound(rw.messages, new Set(results.map(result => result.toolCall.id)));
                        return this._chatOnToolResults(turn, results, i);
                    },
                    beforeContinue: (i) => this._chatBeforeContinue(turn, i),
                    onUsage: (usage) => this._chatOnUsage(turn, usage as Usage),
                    onBackstop: () => this._chatOnBackstop(turn),
                },
                // Chunki przerwanej tury nie mogą nic namalować - bramka stoi PRZED
                // `handle_chunk`, bo wpis `_streamCtxMap` znika przy Stopie (a to on niesie
                // uchwyt dla widoku).
                callbacks: { chunk: (resp) => { if (turnAbort.isAborted()) return;
                    if (this._streamCtxMap.get(ownerTabKey)?.turnId !== turnId) return;
                    turn.watchdog!.feed();
                    turn.lastReasoning = (resp as StreamResponse)?.choices?.[0]?.message?.reasoning_content;
                    if (this._isTurnActiveTab(turn)) this.handle_chunk(resp as StreamResponse, ownerTabKey);
                }, partial: (snapshot) => turn.partial!.publish(snapshot) },
                knownSecrets: Object.values(this.env?.settings?.pkmAssistant?.chat?.apiKeys || {}).filter((v): v is string => typeof v === 'string' && v.length > 0),
                abortSignal: turnAbort.signal,
                abortReason: () => turnAbort.reason() === 'stall'
                    ? { kind: 'silence', stage: turn.partial?.latest?.synthesis === 'pending' ? 'synthesis' : 'work' }
                    : turnAbort.reason() === 'superseded' ? 'superseded' : 'manual-stop',
                // Watchdog ciszy MUSI zbroić się dopiero, gdy request WEJDZIE na slot bramki
                // mostu, nie w onIterationStart: czekanie w kolejce za długą syntezą suba nie
                // jest ciszą modelu, a zbrojenie wcześniej ubijałoby turę usera po długim
                // staniu w kolejce. Chmura emituje gate_admitted natychmiast (kontrakt
                // ChatModel), więc tam nic się nie zmienia; pas ostateczny na „sygnał nigdy nie
                // przyszedł" to perCallTimeoutMs wyżej.
                onGateAdmitted: () => {
                    const live = this._streamCtxMap.get(ownerTabKey);
                    if (turnAbort.isAborted() || live?.turnId !== turnId) return;
                    live.signIn = currentSignIn(this);
                    turn.watchdog?.arm();
                },
                shouldAbort: () => turnAbort.isAborted(),
            });
        } finally {
            turn.watchdog.disarm();
            this._cleanupAskUser?.(turnId);
            const live = this._streamCtxMap.get(ownerTabKey);
            if (!live || live.turnId === turnId) streamingManager.stopStream(streamId);
        }

        await turn.partial.persisted();
        if (this._streamCtxMap.get(ownerTabKey)?.turnId !== turnId) return;
        if (result.stoppedBy === 'abort') {
            // Przerwane przez usera - stop_generation zrobił już UI cleanup. Nie renderujemy finalnej odpowiedzi.
            this._releaseStreamCtx(ownerTabKey, turnId);
            log.info('Chat', `[${streamAgentName}] tura przerwana (abort)`);
        } else {
            await this._finalizeTurn(turn, result);
        }
    } catch (error) {
        // Abort mid-stream (stopStream → XHR abort) potrafi rozjechać stream - traktuj flagę abort
        // jako przerwanie (nie błąd), żeby nie renderować "Error:".
        if (turnAbort.isAborted()) {
            this._releaseStreamCtx(ownerTabKey, turnId);
            log.info('Chat', `[${streamAgentName}] stream aborted (mid-request)`);
        } else {
            // Log tury też przez maskę - Logger pisze do pliku w vaultcie.
            log.error('Chat', `[${streamAgentName}] send_message ERROR:`, safeErrorText(error));
            // `ownerTabKey` (string, zamrożony przy starcie tury) - nie obiekt `owner.tab`, żeby
            // `handle_error` nie musiał go sam przeliczać leniwie (patrz sygnatura niżej).
            this.handle_error(error, streamAgentName, turnId, ownerTabKey, isHuman);
        }
    }
    log.debug('Chat', `[${streamAgentName}] send_message END (${Date.now() - sendStart}ms)`);
    } catch (error: unknown) {
        // Rendering may fail after addMessage. A receipt requires BOTH the completed
        // durable write and this exact message in RAM; RAM alone never proves delivery.
        if (persisted && userMessageId && rw.messages.some(message => sessionMessageId(message) === userMessageId)) acknowledge();
        recoverDraft();
        if (!turnAbort.isAborted()) {
            const refused = !accepted && (resultDelivery ? this.plugin?.subTaskRegistry?.getTask(resultDelivery.taskId)?.name ?? '?' : questionDelivery?.question.name);
            if (refused) refusedDeliveries.add(rw);
            this.handle_error(refused ? refusedDeliveryError(error, refused) : error, owner.agentName, undefined, ownerTabKey, isHuman);
        }
    } finally {
        admission?.finish();
        releaseWindow?.();
        turnAbort.signal.removeEventListener('abort', recoverDraft);
        const preparing = this._preparingTurns.get(ownerTabKey);
        if (preparing?.abort === turnAbort) {
            this._preparingTurns.delete(ownerTabKey);
            syncTabGenerating(this, preparing.tab, ownerTabKey, sendWindow);
        }
        settle();
    }
}

export function handle_chunk(this: ChatViewLike, response: StreamResponse, tabKey: string) {
    const ctx = tabKey ? this._streamCtxMap.get(tabKey) : null;
    // Chunk przerwanej tury nie ma prawa nic namalować. Główną bramką jest domknięcie
    // `callbacks.chunk` w `send_message` (ono ma uchwyt tury nawet po skasowaniu wpisu);
    // to jest pas zapasowy dla dowolnego innego wołacza.
    if (ctx?.abort?.isAborted()) return;
    // If user switched to a different tab, skip rendering (finalization will save full content)
    const currentTab = this.chatTabs.find((t: ChatTab) => t.isActive);
    if (tabKey && (!ctx || ctx.tab !== currentTab || ctx.rollingWindow !== this.rollingWindow)) return;

    const showThinking = this.env?.settings?.pkmAssistant?.showThinking ?? true;
    // Pierwszy kawałek bywa pusty, a model, który nic nie napisał, nie ma podpisu ani kreski. Ukryte myślenie
    // to sam znak życia dla strażnika ciszy: wskaźnik pisania zostaje aż do treści.
    const first = response?.choices?.[0]?.message;
    if (first && !first.content && !first.tool_calls?.length && (first.reasoning_content ? !showThinking : !this.current_message_container)) return;

    this.hideTypingIndicator();
    if (!this.current_message_container) {
        // Budowa kontenera wiadomości agenta MUSI iść przez `_ensureAgentMessageContainer`
        // (poniżej), nie mieć własnej kopii ciała - jedyna różnica jest w SKĄD bierze się agent
        // (tu: kontekst streamu, tam: parametr wołacza). Kontener bez tekstu poprzedzającego
        // (tool calls bez czatu) idzie tą samą drogą przez `_ensureAgentMessageContainer`.
        // Use captured agent, not getActiveAgent()
        const streamAgent = ctx?.agent || conversationAgent<Agent>(this);
        this._ensureAgentMessageContainer(streamAgent);
    }

    // Get content from response
    const content = response?.choices?.[0]?.message?.content || '';
    const reasoningContent = response?.choices?.[0]?.message?.reasoning_content || '';

    // NIE malujemy per chunk. `response` niesie treść ZAKUMULOWANĄ (adapter dokłada deltę do
    // `message.content`), więc malowanie na każdą ramkę SSE dawałoby koszt kwadratowy względem
    // długości odpowiedzi, a chunki z samą deltą `tool_calls` przemalowywałyby bajt-w-bajt to
    // samo. Zgłaszamy klatkę do throttle'a (`renderThrottle.ts`): maluje najwyżej raz na okno,
    // zawsze OSTATNIĄ treścią, a klatkę identyczną pomija.
    this._streamRenderThrottle().request({
        text: content,
        reasoning: showThinking ? reasoningContent : '',
        // Klatka wozi WŁAŚCICIELA. Timer uzbrojony ≤80 ms przed przełączeniem zakładki
        // wystrzeliwałby już na cudzej bez tego znacznika - malowanie nie miałoby jak poznać,
        // że jego zakładka zeszła z wierzchu.
        owner: tabKey || '',
    });
}

/** Okno koalescencji malowania strumienia (ms) - patrz `renderThrottle.ts`. */
const STREAM_PAINT_INTERVAL_MS = 80;

/** Throttle malowania TEGO widoku (leniwy, cykl życia jak `current_message_container`). */
export function _streamRenderThrottle(this: ChatViewLike): RenderThrottle {
    if (!this._renderThrottle) {
        this._renderThrottle = new RenderThrottle({
            intervalMs: STREAM_PAINT_INTERVAL_MS,
            paint: (frame: StreamFrame) => this._paintStreamFrame(frame),
        });
    }
    return this._renderThrottle;
}

/**
 * Jedno malowanie strumienia: blok myśli → dymek tekstu → przewinięcie.
 * Kolejność DOM (thinking → tools → text) i treść są dokładnie te, co przed throttlem -
 * zmienia się wyłącznie CZĘSTOTLIWOŚĆ wywołania.
 *
 * ⚠️ Cel malowania mógł zniknąć między zgłoszeniem klatki a jej wystrzałem (Stop, przełączenie
 * zakładki, `_resetPaintTargets` w przerwie na wyniki narzędzi) - wtedy nie malujemy nic.
 */
export function _paintStreamFrame(this: ChatViewLike, frame: StreamFrame) {
    if (!this.current_message_container || !this.current_message_text) return;
    // Sama niepustość wskaźników NIE wystarcza - po `_switchTab` celują one w węzły WYPIĘTE
    // z DOM-u starej zakładki (tekst poszedłby w nicość), ale skutek uboczny malowania -
    // `scrollToBottom` - przewinąłby NOWĄ zakładkę i skasował przywrócony `scrollTop`.
    const activeTab = this.chatTabs?.find((tab: ChatTab) => tab.isActive);
    const activeKey = [...this._streamCtxMap.entries()].find(([, ctx]) => ctx.tab === activeTab && ctx.rollingWindow === this.rollingWindow)?.[0];
    if (!shouldPaintFrame(frame, activeKey)) return;

    // Render thinking block if reasoning_content present
    const reasoningContent = frame.reasoning || '';
    if (reasoningContent.length > 0) {
        if (!this._currentThinkingBlock) {
            this._currentThinkingBlock = createThinkingBlock(reasoningContent, true, null, docOf(this.current_message_container));
            // Insert thinking row BEFORE tool calls wrapper (correct order: thinking → tools → text)
            this.current_message_container.insertBefore(
                this._currentThinkingBlock,
                this.current_message_bubble
            );
            // Nowa kotwica łącznika (kafelek `.cs-tile--agent` dostaje kryształ, patrz
            // `chat_view.css`) - zaplanuj przerysowanie ZAMIAST czekać do `_finalizeTurn`. Tylko
            // przy WSTAWIENIU, i to raz na RUNDĘ narzędzi, nie raz na całą turę (poprawka
            // nieścisłości z recenzji niezależnej) - `_chatBeforeContinue` zeruje
            // `_currentThinkingBlock` (i `_lastPaintedContent` przez `_resetPaintTargets`) przed
            // KAŻDĄ kolejną rundą tej samej tury, więc druga/trzecia runda z własnym blokiem
            // myślenia trafia tu ponownie jako "wstawienie" - `updateThinkingBlock` w gałęzi else
            // dopisuje samą treść W RAMACH jednej rundy, bez zmiany zbioru kotwic, więc NIE
            // planuje kolejnego przerysowania (throttle malowania i tak woła tę funkcję
            // dziesiątki razy na sekundę w trakcie streamu).
            this._scheduleConnectorRedraw();
        } else {
            updateThinkingBlock(this._currentThinkingBlock, reasoningContent);
        }
    }

    // Dymek tekstu traci `:empty` (CSS `display:none`) dopiero TERAZ, przy PIERWSZEJ niepustej
    // treści - dopóki był pusty, `_drawConnectorLines` go pomijał jako kotwicę (zero wysokości).
    // Zaplanuj przerysowanie WYŁĄCZNIE przy tym przejściu (pusty -> niepusty), nie przy każdej
    // klatce: rosnący tekst W TEJ SAMEJ turze nie przesuwa środka kryształu (stały offset od
    // GÓRY dymka, patrz `_crystalCenterY`), więc kolejne klatki NIE muszą przerysowywać - to
    // właśnie dlatego `scrollToBottom` niżej dostaje `drawConnectors: false`.
    const hadTextBefore = !!this._lastPaintedContent;

    // Update text (render as markdown)
    // The target holds image consent across frames and the final render.
    void renderUntrustedMarkdown(
        this.app,
        frame.text,
        this.current_message_text,
        '',
        this
    );
    this._lastPaintedContent = frame.text;
    if (!hadTextBefore && frame.text) {
        this._scheduleConnectorRedraw();
    }

    // Scroll to bottom, BEZ przerysowania łączników - rosnący tekst ostatniej wiadomości nie
    // przesuwa ani kryształu, ani wierszy akcji, a przerysowanie ciągnęłoby skan całej listy
    // wiadomości z przeplotem odczytów layoutu.
    this.scrollToBottom(true, { drawConnectors: false });
}

// ─────────────────────────────────────────────────────────────────────────────
// HOOKI PĘTLI (runAgentLoop) - cała UI/side-effect logika dawnego handle_done.
// Każdy dostaje `turn` (kontekst tury z zamknięcia send_message).
// ─────────────────────────────────────────────────────────────────────────────

/** Czy tura dzieje się na aktualnie aktywnej zakładce (może się zmienić w trakcie streamu). */
export function _isTurnActiveTab(this: ChatViewLike, turn: ChatTurn) {
    const live = this._streamCtxMap.get(turn.origin.tabKey ?? '');
    if (typeof turn.turnId === 'number' && live?.turnId !== turn.turnId) return false;
    const tab = this.chatTabs.find((tab: ChatTab) => tab.isActive);
    return turn.rw === this.rollingWindow && (turn.owner.tab ? tab === turn.owner.tab : tab?.agentName === turn.agentName);
}

/** Consume only results ready at the start of this user turn, into its frozen window. */
async function _consumeUserStoppedSubTasks(this: ChatViewLike, turn: ChatTurn): Promise<void> {
    if (turn.turnKind !== 'user' || turn.turnStartedSeq === undefined) return;
    const notifier = this.plugin?.subTaskNotifier;
    if (!notifier?.claimPending) return;
    const frozenTab = {
        agentName: turn.agentName,
        sessionPath: turn.origin.sessionPath,
        sessionEpoch: turn.origin.sessionEpoch,
        sessionId: turn.origin.tabKey,
        isActive: true,
        // Adresy sprzed zmiany nazwy agenta. Bez epoki nie wiadomo, czy to ta sama rozmowa.
        formerSessions: turn.origin.sessionEpoch ? turn.owner.tab?.formerSessions : undefined,
    };
    const claims = notifier.claimPending(task => {
        if (task.userStopSeq === undefined || task.userStopSeq >= turn.turnStartedSeq!) return false;
        const origin = { ...task.origin, agentName: task.origin?.agentName || task.agentName };
        // Do not let a reused tab key bypass the frozen session identity.
        if (![frozenTab, ...frozenTab.formerSessions ?? []].some(own => origin.agentName === own.agentName && origin.sessionPath === own.sessionPath)
            || origin.sessionEpoch !== turn.origin.sessionEpoch) return false;
        return matchTabForOrigin([frozenTab], origin, _tabKey) !== null;
    });
    const markRefresh = () => {
        const tab = turn.owner.tab;
        if (tab && this.chatTabs.includes(tab) && _tabKey(tab) === turn.origin.tabKey
            && tab.sessionPath === turn.origin.sessionPath && (tab.sessionEpoch ?? undefined) === turn.origin.sessionEpoch) {
            tab._needsRefresh = true;
        }
    };
    for (const claim of claims) {
        const task = claim.task;
        let resultPersisted = false;
        try {
            const { text, meta } = buildSubTaskResultDelivery(task, this.plugin?.subTaskRegistry,
                getLimits(this.env?.settings).subagent_result_max_chars);
            if (turn.abort.isAborted()) { claim.release(); continue; }
            const admission = beginSendAdmission(turn.rw);
            const id = `sub-result:${task.id}`;
            try {
                const existing = turn.rw.messages.find(message => message.subTaskId === task.id || sessionMessageId(message) === id);
                const message = existing ?? { role: 'user', content: text, ...meta };
                bindSessionMessageId(message, id);
                const memory = turn.owner.memory;
                if (!memory || !turn.origin.sessionPath) throw new Error('Missing result session');
                if (memory.saveSession) {
                    await memory.saveSession([message], {}, { expectedSession: {
                        path: turn.origin.sessionPath, epoch: turn.origin.sessionEpoch ?? null,
                    } });
                } else {
                    await memory.appendSessionEvent(turn.origin.sessionPath, {
                        type: 'user_message', message_id: id, agentName: turn.agentName, content: text,
                        ...(savedResultQuestion(meta) ? { question: savedResultQuestion(meta) } : {}),
                    }, turn.origin.sessionEpoch ?? null);
                }
                resultPersisted = true;
                if (!existing) await turn.rw.addMessage('user', text, { ...meta, sessionMessageId: id });
                claim.ack();
                this._renderSubTaskStrip?.(); // odbiór nie jest zdarzeniem rejestru, a pasek mówiłby dalej „czeka na doręczenie"
                countFinishedRun(turn.tt, task);
            } finally { admission.finish(); }
            const tab = turn.owner.tab;
            const isOwnerActive = () => this._isTurnActiveTab(turn) && tab?.isActive === true
                && tab.sessionPath === turn.origin.sessionPath && (tab.sessionEpoch ?? undefined) === turn.origin.sessionEpoch;
            if (isOwnerActive()) {
                const view = buildMachineView({ role: 'user', content: text, ...meta }, { t,
                    getTask: id => this.plugin?.subTaskRegistry?.getTask?.(id),
                    getThread: id => this.plugin?.subTaskRegistry?.getThread?.(id),
                });
                if (view) {
                    if (!await renderNotificationWithReceipt(this.messages_container, this.plugin, view, task.id,
                        () => this._scheduleConnectorRedraw?.(), isOwnerActive)) markRefresh();
                } else markRefresh();
            } else markRefresh();
        } catch (e) {
            if (resultPersisted) markRefresh();
            claim.release();
            log.warn('Chat', `Odbiór wyniku suba ${task.id} padł: ${(e as Error)?.message || String(e)}`);
        }
    }
}

/**
 * JEDNO miejsce prawdy o wskaźnikach malowania.
 *
 * `handle_chunk` maluje do ISTNIEJĄCEGO `current_message_container`, więc każde wyjście z tury
 * musi je wyzerować - inaczej następna odpowiedź trafia do dymka poprzedniej wiadomości (albo,
 * po przerysowaniu listy, do węzła wypiętego z DOM-u, czyli w nicość). Ścieżka sukcesu
 * (`_finalizeTurn`) i Stop robiły to od zawsze; ścieżka BŁĘDU wychodziła bez zerowania.
 *
 * ⚠️ Wołać wyłącznie na ścieżce AKTYWNEJ zakładki. Pola są per-WIDOK, nie per-zakładka, więc
 * zerowanie z tury kończącej się w tle wyrwałoby dymek żywej turze na wierzchu.
 */
export function _resetPaintTargets(this: ChatViewLike) {
    this.current_message_container = null;
    this.current_message_bubble = null;
    this.current_message_text = null;
    this._lastPaintedContent = null;
    // Throttle malowania trzyma WŁASNĄ pamięć ostatniej klatki i potrafi mieć uzbrojony timer.
    // Zerujemy razem ze wskaźnikami - inaczej klatka poprzedniej tury
    // wystrzeliłaby w nieistniejący już dymek. Ścieżki, które chcą ZACHOWAĆ ostatni fragment
    // (koniec tury, Stop, przerwa na wyniki narzędzi), wołają `flush()` PRZED tym helperem.
    this._renderThrottle?.reset();
}

/**
 * Zwolnij wpis mapy tur TYLKO wtedy, gdy nadal należy do TEJ tury.
 *
 * Pod tym samym kluczem zakładki może już działać nowa tura. Stara nie może usunąć jej uchwytu.
 *
 * Wzór porównania tożsamości jest ten sam, co u watchdoga w `_onStreamStall`.
 */
export function _releaseStreamCtx(this: ChatViewLike, tabKey: string, turnId?: number) {
    const live = this._streamCtxMap.get(tabKey);
    if (!live) return;
    if (typeof turnId === 'number' && typeof live.turnId === 'number' && live.turnId !== turnId) {
        log.warn('Chat', `[${tabKey}] tura #${turnId} domyka się, ale w mapie żyje #${live.turnId} - zostawiam jej uchwyt`);
        return;
    }
    this._streamCtxMap.delete(tabKey);
    syncTabGenerating(this, live.tab, tabKey, live.rollingWindow);
}

function hasTabWork(view: ChatViewLike, tab: ChatTab, exceptStreamKey?: string) {
    return [...view._streamCtxMap.entries()].some(([key, ctx]) => key !== exceptStreamKey && ctx.tab === tab)
        || [...view._preparingTurns.values()].some(ctx => ctx.tab === tab);
}

function syncTabGenerating(view: ChatViewLike, tab: ChatTab | null | undefined, oldKey?: string, oldWindow?: RollingWindow) {
    if (!tab) {
        const activeTab = view.chatTabs.find(item => item.isActive);
        const activeWork = activeTab && hasTabWork(view, activeTab);
        const windowWork = [...view._streamCtxMap.values(), ...view._preparingTurns.values()]
            .some(ctx => ctx.rollingWindow === view.rollingWindow);
        if (oldWindow === view.rollingWindow && !activeWork && !windowWork) view.set_generating(false);
        return;
    }
    if (!view.chatTabs.includes(tab)) return;
    if (hasTabWork(view, tab)) return;
    if (tab.isActive) view.set_generating(false);
    else {
        const state = view._agentStates.get(_tabKey(tab)) || (oldKey ? view._agentStates.get(oldKey) : undefined);
        if (state && !view._agentStates.has(_tabKey(tab)) && state.rollingWindow !== oldWindow) return;
        if (state) state.isGenerating = false;
    }
}

/** Rozbraja timer drenu kolejki (Stop / przełączenie zakładki / zamknięcie widoku). */
export function _clearQueuedDrainTimer(this: ChatViewLike) {
    if (this._queuedDrainTimer) {
        window.clearTimeout(this._queuedDrainTimer);
        this._queuedDrainTimer = null;
    }
}

/** Tworzy kontener wiadomości agenta (gdy handle_chunk go nie stworzył - np. tool calls bez tekstu). */
export function _ensureAgentMessageContainer(this: ChatViewLike, streamAgent: Agent | null | undefined) {
    const streamColor = SkinManager.getAgentColor(streamAgent || 'default');
    const agName = streamAgent?.name || 'Agent';

    // Kolumna dymkow (2.3.0, kolejna faza "Czat bez scian"): naglowek serii znikl calkiem -
    // krysztal siedzi teraz przy KAZDYM elemencie agenta (kafelek/dymek tekstu), rysowany CSS
    // pseudo-elementem `::after` sterowanym ta zmienna (patrz `chat_view.css`).
    this.current_message_container = this.messages_container.createDiv({
        cls: 'cs-message cs-message--agent'
    });
    this.current_message_container.style.setProperty('--cs-agent-color-rgb', hexToRgbTriplet(streamColor));
    this.current_message_container.style.setProperty('--cs-agent-crystal', agentCrystalCssVar(streamAgent || agName, streamColor));

    const chatModel = [...(this._streamCtxMap?.values() ?? [])].find(ctx =>
        ctx.rollingWindow === this.rollingWindow && ctx.agent === streamAgent)?.chatModel;
    if (chatModel?.providerId && chatModel.modelId) {
        renderAnswerLabel(this, this.current_message_container, { platform: chatModel.providerId, model: chatModel.modelId });
    }
    this.current_message_bubble = this.current_message_container.createDiv({ cls: 'cs-tool-calls-wrapper' });
    this.current_message_text = this.current_message_container.createDiv({ cls: 'cs-message__text' });
}

/**
 * Przelicza estymatę tokenów wejścia (kalibracja + fallback token trackingu) z okna tury.
 *
 * Estymata MUSI żyć w OBIEKCIE TURY (`turn.lastInputTokens`/`lastInputChars`), nie na widoku:
 * dwie tury naraz w jednym `ChatView` (`needsFreshModel`, `_streamCtxMap` per agent) dzieliłyby
 * `this._lastInputTokens`, więc tura A czytałaby estymatę nadpisaną przez turę B
 * (`_chatOnUsage`, `_chatBeforeContinue`, `_finalizeTurn`), co psułoby zarówno TokenTracker
 * agenta A, jak i globalną kalibrację chars→token (`calibrate`, `core/utils/tokenCounter.ts`).
 */
export function _captureInputEstimate(this: ChatViewLike, turn: ChatTurn) {
    const messages = turn.rw.getMessagesForAPI();
    const inputText = messages.map((m: LoopMessage) => {
        if (typeof m.content === 'string') return m.content;
        if (Array.isArray(m.content)) return (m.content as ContentBlock[]).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        return '';
    }).join('\n');
    turn.lastInputTokens = countTokens(inputText);
    turn.lastInputChars = inputText.length;
}

/**
 * resolveTools - świeża whitelista narzędzi na start iteracji + aktualizacja rozbicia tokenów okna.
 * @param {boolean} _applyEnabledFilter - IGNOROWANY: jedyna oś to `disabled_tools` przez
 *   filterByAgent. Param zostaje w kontrakcie hooka pętli.
 */
export function _chatResolveTools(this: ChatViewLike, turn: ChatTurn, _applyEnabledFilter: boolean) {
    const agent = turn.agent;
    let tools: ChatToolDefinition[] = [];
    let systemTools: ChatToolDefinition[] = [];
    let mcpActiveTools: ChatToolDefinition[] = [];

    if (agent && this.plugin?.toolRegistry) {
        // JEDNA OŚ NARZĘDZIOWA. filterByAgent = wszystkie built-in − disabled_tools (+ user-serwery
        // wg mcp_servers). Nie ma master-gate `permissions.mcp` (pole nie istnieje), nie ma filtra
        // `enabled_tools`, nie ma filtra memory-tools po permissions.memory: memory_save/delete
        // rządzi disabled_tools, read scope=memory bramkuje sam tool fail-closed.
        const mcpAllowed = this.plugin.toolRegistry.filterByAgent(agent);
        const mcpAllowedNames = new Set<string | undefined>(mcpAllowed.map((t: ToolDefinition) => t.name));

        systemTools = (this.plugin.toolRegistry.getToolDefinitions() as ChatToolDefinition[])
            .filter((t: ChatToolDefinition) => mcpAllowedNames.has(t.function?.name || t.name));

        if (mcpAllowedNames.has('delegate') && !mcpAllowedNames.has('sub_agent')) {
            systemTools.push({ type: 'function', function: { name: 'sub_agent',
                description: 'Answer an open question from your own sub-agent using its question_id.',
                parameters: { type: 'object', properties: { action: { type: 'string', enum: ['message'] },
                    sub_id: { type: 'string' }, question_id: { type: 'string' }, text: { type: 'string' } },
                required: ['action', 'sub_id', 'question_id', 'text'] } } });
        }

        // Layer 2: active user/custom MCP server tools. Odfiltruj wyłączone (disabled_tools).
        const preferredServers = getAgentServerFilter(this.plugin.serverManager, agent);
        const disabledSet = new Set<string | undefined>(Array.isArray(agent.disabled_tools) ? agent.disabled_tools : []);
        mcpActiveTools = (this.plugin.serverManager?.getActiveToolDefinitions(preferredServers) || [])
            .filter((t: ChatToolDefinition) => !disabledSet.has(t.function?.name || t.name));
        tools = dedupeToolDefinitions([...systemTools, ...mcpActiveTools]);

        log.debug('Chat', `Tools: ${tools.length} narzędzi`);
    }

    // Cache tool definitions token count w RollingWindow (do dokładnego liczenia kontekstu)
    turn.rw.setContextTokenSources(getCachedToolTokenBreakdown(agent, { systemTools, mcpToolsActive: mcpActiveTools }));
    return tools;
}

/** onIterationStart - reset per-response stash + estymata wejścia (przed wywołaniem modelu). */
export function _chatOnIterationStart(this: ChatViewLike, turn: ChatTurn) {
    // Watchdog NIE może zbroić się tutaj - zbroi go `onGateAdmitted` pętli (wejście requestu
    // na slot bramki). Zbrojenie przed kolejką liczyłoby czekanie za subem jako ciszę modelu
    // i ubijałoby żywą turę usera.
    turn.lastReasoning = undefined;
    turn.responseRecorded = false;
    turn.lastApiInput = 0;
    turn.lastApiOutput = 0;
    turn.lastCacheMeta = null;
    turn.rawResults.clear(); // surowe wyniki poprzedniej iteracji już zużyte (onToolResults)
    this._captureInputEstimate(turn);
}

/** onBackstop - finalna iteracja bez narzędzi. Reset per-response stash (brak onIterationStart). */
export function _chatOnBackstop(this: ChatViewLike, turn: ChatTurn) {
    // Finalne wywołanie też pilnowane, ale zbrojenie robi `onGateAdmitted` (jak wyżej).
    turn.lastReasoning = undefined;
    turn.responseRecorded = false;
    turn.lastApiInput = 0;
    turn.lastApiOutput = 0;
    turn.lastCacheMeta = null;
    this._captureInputEstimate(turn);
}

/** onUsage - TokenTracker record (rola main) + cache badge z usage odpowiedzi. */
export function _chatOnUsage(this: ChatViewLike, turn: ChatTurn, usage: Usage | null | undefined) {
    const isActiveTab = this._isTurnActiveTab(turn);
    const apiInput = usage?.prompt_tokens || 0;
    const apiOutput = usage?.completion_tokens || 0;

    // Kalibracja estymatora okna kontekstu: gdy API zwróciło realne prompt_tokens, ucz
    // chars-per-token per platforma.
    if (apiInput > 0 && turn.lastInputChars > 0) {
        calibrate(turn.platform, apiInput, turn.lastInputChars);
    }
    turn.lastApiInput = apiInput;
    turn.lastApiOutput = apiOutput;
    turn.lastCacheMeta = turn.cacheTelemetryEnabled ? buildCacheMetadata(usage || {}) : null;

    // Token tracking: API values gdy są; input fallback = estymata z kontekstu. Output fallback
    // (countTokens(content)) robimy przy zapisie wiadomości (beforeContinue/_finalizeTurn), bo tu
    // nie mamy treści odpowiedzi.
    const inputTokens = apiInput > 0 ? apiInput : (turn.lastInputTokens || 0);
    const outputTokens = apiOutput;
    if (inputTokens > 0 || outputTokens > 0) {
        // AUD-<risk-register>: gdy API nie oddało prompt_tokens, input jest ESTYMATĄ
        // (turn.lastInputTokens z _captureInputEstimate) - oznacz ją, żeby Token Viewer
        // pokazywał `~` zamiast twierdzić, że to pomiar z API.
        const estimated = apiInput === 0 && inputTokens > 0;
        turn.tt.record('main', inputTokens, outputTokens, { estimated });
        turn.responseRecorded = true;
        if (isActiveTab) this._updateTokenPanel();
    }
}

/**
 * onToolCallsParsed (SYNC względem egzekucji) - Faza 1: placeholdery UI dla wszystkich tool_calls.
 * ask_user wymaga kanału utworzonego przed egzekucją. NIE filtruje (zwraca undefined).
 */
export function _chatOnToolCallsParsed(this: ChatViewLike, turn: ChatTurn, toolCalls: ParsedToolCall[]) {
    turn.watchdog?.disarm(); // model skończył mówić - narzędzia mogą trwać minuty, cisza legalna
    const isActiveTab = this._isTurnActiveTab(turn);
    const streamAgent = turn.agent;

    // Ensure container (CS agent message) - only if on active tab (tool calls bez poprzedzającego tekstu)
    if (isActiveTab && !this.current_message_container) {
        this._ensureAgentMessageContainer(streamAgent);
    }

    const toolCallsContainer = isActiveTab
        ? (this.current_message_bubble || this.current_message_container?.createDiv({ cls: 'cs-tool-calls-wrapper' }))
        : null;

    // Tool status messages (i18n)
    const TOOL_STATUS = {
        vault_search: t('chat.tool_status.vault_search'),
        vault_read: t('chat.tool_status.vault_read'),
        vault_list: t('chat.tool_status.vault_list'),
        vault_write: t('chat.tool_status.vault_write'),
        vault_delete: t('chat.tool_status.vault_delete'),
        vault_create_folder: t('chat.tool_status.vault_create_folder'),
        memory_save: t('chat.tool_status.memory_save'),
        memory_read: t('chat.tool_status.memory_read'),
        memory_delete: t('chat.tool_status.memory_delete'),
        memory_sessions: t('chat.tool_status.memory_sessions'),
        memory_summaries: t('chat.tool_status.memory_summaries'),
        memory_list_summaries: t('chat.tool_status.memory_summaries'),
        memory_read_summary: t('chat.tool_status.memory_read'),
        // Brak `skill_list`/`skill_execute` tutaj: oba narzędzia nie istnieją w modules/tools,
        // i żaden alias nie mapuje na nie żywego narzędzia.
        delegate: t('chat.tool_status.delegate'),
        sub_agent: t('chat.tool_status.sub_agent'),
        todo: t('chat.tool_status.todo'),
        generate_image: t('chat.tool_status.generate_image'),
        web_search: t('chat.tool_status.web_search'),
        web_read: t('chat.tool_status.web_read'),
        ask_user: t('chat.tool_status.ask_user'),
        agent_message: t('chat.tool_status.agent_message'),
        agent_delegate: t('chat.tool_status.agent_delegate'),
        connect_to_server: t('chat.tool_status.connect_to_server'),
    };

    // Faza 1: Create ALL pending UI blocks (sync) - only on active tab
    turn.pendingEntries = toolCalls.map(toolCall => {
        const args = parseToolCallArgs(toolCall);
        const isSubAgent = subAgentCallView(toolCall.name || '', args, undefined, 'pending') === 'block';
        const isAskUser = toolCall.name === 'ask_user';
        let toolDisplay = null;
        let askUserChannel: import('../../tools/index.js').AskUserChannel | undefined;
        if (isActiveTab && toolCallsContainer) {
            if (isAskUser && this.plugin._askUserChannels) {
                this.hideTypingIndicator();
                askUserChannel = this.plugin._askUserChannels.open({
                    agentName: turn.origin.agentName,
                    sessionPath: turn.origin.sessionPath || '',
                    sessionEpoch: turn.origin.sessionEpoch || '',
                });
                this._askUserTurnChannels ??= new Map();
                const channels = this._askUserTurnChannels.get(turn.turnId) ?? new Set();
                channels.add(askUserChannel);
                this._askUserTurnChannels.set(turn.turnId, channels);
                toolDisplay = this._renderAskUserBlock(toolCall, toolCallsContainer, askUserChannel);
            } else if (isSubAgent) {
                this.hideTypingIndicator();
                const _subName = args.aspect || args.sub_id || '';
                toolDisplay = createPendingSubAgentBlock(toolCall.name as string, _subName);
            } else {
                const statusMsg = (TOOL_STATUS as Record<string, string>)[toolCall.name as string] || `${toolCall.name}...`;
                this.showTypingIndicator(statusMsg);
                const makeDisplay = this.env?.settings?.pkmAssistant?.compactToolChips === false ? createToolCallDisplay : createCompactToolChip;
                toolDisplay = makeDisplay({
                    name: toolCall.name as string,
                    input: toolCall.arguments,
                    status: 'pending'
                }, docOf(toolCallsContainer));
            }
            toolCallsContainer.appendChild(toolDisplay);
            if (isSubAgent || isAskUser) toolDisplay.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        return { toolCall, toolDisplay, args, askUserChannel };
    });
    turn.toolCallsContainer = toolCallsContainer;
    // Nowe kotwice łącznika (kafelki/ask_user właśnie wstawione wyżej) - jeden raz na rundę
    // narzędzi, nie w pętli per tool_call (planowanie się dławi samo, patrz
    // `_scheduleConnectorRedraw`, ale wołanie go 1x tutaj zamiast N razy w pętli jest tańsze).
    if (isActiveTab) this._scheduleConnectorRedraw();
    // brak return → pętla nie filtruje
}

/**
 * executeToolCall - egzekucja jednego narzędzia (Faza 2). Zwraca wartość do zapisania w store
 * (string albo tablica multimodalna dla generate_image+vision). Surowy wynik + błąd stashuje w
 * turn.rawResults (id → {result, error}) dla onToolResults (UI + side effects).
 */
export async function _chatExecuteToolCall(
    this: ChatViewLike,
    turn: ChatTurn,
    toolCall: ParsedToolCall,
    context: ToolExecutionContext = { resultBudgetChars: 0, shouldAbort: () => false },
) {
    const parentConversation = toolCall.name === 'delegate' && turn.parentConversation && !context.shouldAbort()
        ? freezeParentConversation('lead', turn.origin, turn.turnId, turn.chatModel?.providerId,
            turn.parentConversation.snapshot(context.assistantText)) : undefined;
    const toolSource = this.plugin.toolRegistry?.getTool?.(toolCall.name ?? '')?.source ?? 'user';
    let raw: ChatToolResult | undefined;
    let error: Error | null = null;
    const pending = toolCall.name === 'ask_user'
        ? turn.pendingEntries?.find(entry => entry.toolCall.id === toolCall.id && entry.toolCall.name === 'ask_user' && entry.askUserChannel)
        : undefined;
    const channel = pending?.askUserChannel;
    const args = parseToolCallArgs(toolCall);
    const subQuestion = toolCall.name === 'sub_agent' && args.action === 'message'
        ? findOpenSubQuestion(this.plugin.subTaskRegistry, args.question_id, {
            agentName: turn.origin.agentName, sessionPath: turn.origin.sessionPath || '', sessionEpoch: turn.origin.sessionEpoch || '',
        }) : undefined;
    if (pending) pending.askUserChannel = undefined;
    try {
        // Odczyt nie jest racjonowany limiterem per turę: narzędzia = uprawnienia agenta,
        // nie tryb pracy.
        log.debug('Chat', `Wykonuję tool (parallel): ${toolCall.name}`, toolCall.arguments);
        // `origin` = adres zwrotny tury (policzony raz w send_message). MCPClient wstrzykuje go
        // jako zaufany znacznik `_invocationOrigin`, a `delegate` przenosi do rejestru biegów -
        // dzięki temu wynik suba z tła wie, do której zakładki/sesji ma wrócić.
        // TS-boundary: wynik narzędzia należy do SERWERA, który je wykonał - czat czyta z niego
        // wyłącznie pola opisane w `ChatToolResult`, bez walidacji schematem (ta byłaby zmianą runtime).
        raw = await this.plugin.mcpClient!.executeToolCall(toolCall as ToolsToolCall, turn.agentName, {
            parentConversation,
            conversationModel: turn.owner?.modelChoice?.model,
            autonomy: turn.autonomy,
            origin: turn.origin,
            turnKind: turn.turnKind,
            turnStartedSeq: turn.turnStartedSeq,
            askUserChannelId: channel?.id,
            resultBudgetChars: context.resultBudgetChars,
            shouldAbort: context.shouldAbort,
            abortSignal: turn.abort?.signal,
        }) as ChatToolResult;
        if (raw?.success === true && subQuestion && args.sub_id === subQuestion.question.subId && typeof args.text === 'string') {
            raw = { ...raw, sub_question_view: { name: subQuestion.question.name, question: subQuestion.question.text, answer: args.text } };
        }
    } catch (err) {
        raw = { isError: true, error: (err as Error).message };
        error = err as Error;
    } finally {
        if (channel) {
            this.plugin._askUserChannels?.forget(channel.id);
            this._askUserTurnChannels?.get(turn.turnId)?.delete(channel);
        }
    }
    turn.rawResults.set(toolCall.id, { result: raw, error });

    // Media trafiają do modelu właściciela tury; surowy wynik pozostaje dla UI.
    const media = asToolMedia(toolCall.name ?? '', raw, toolSource);
    if (media) {
        return toToolMessageContent(media, {
            vision: this._isCurrentModelVision(turn.agent, turn.chatModel),
            textPart: mediaTextPart(toolCall.name ?? '', raw),
        });
    }
    // The one-character budget sentinel must stay a token, not become the three-character JSON string `"B"`.
    return (raw as unknown) === 'B' ? 'B' : JSON.stringify(raw);
}

/**
 * onToolResults (Faza 3, w kolejności tool_calls) - journal mcp_call, aktualizacja UI, token tracking
 * sub-agentów, side effects (delegate/skill/artefakty/reactory/vault_write/kom). NIE zapisuje wiadomości
 * do store (robi to pętla) i NIE journaluje agent_message/tool_result (to beforeContinue).
 * @param {number} i - indeks iteracji (dla skillActiveAt).
 */
export async function _chatOnToolResults(this: ChatViewLike, turn: ChatTurn, results: ToolResultEntry[], i: number, createDelegateBlock: typeof createSubAgentBlock = createSubAgentBlock) {
    const isActiveTab = this._isTurnActiveTab(turn);
    const toolCallsContainer = turn.toolCallsContainer;
    const agentName = turn.agentName;

    // Wywołania uciętego przez limit pętla nie oddaje egzekutorowi, więc surowego wyniku nie ma, jest tylko powód.
    const stashOf = (entry: ToolResultEntry): { result: ChatToolResult | undefined; error: Error | null } => turn.rawResults.get(entry.toolCall.id)
        ?? (typeof entry.error === 'string' ? { result: { isError: true, error: entry.error }, error: new Error(entry.error) } : { result: undefined, error: null });

    // Zapamiętaj wyniki do journala tool_result (beforeContinue). r.result = finalna zawartość store.
    turn.lastRoundToolResults = results.map(r => ({ id: r.toolCall.id, content: r.result }));

    const auditEvents: ActiveSessionEventInput[] = [];
    for (let ti = 0; ti < results.length; ti++) {
        const toolCall = results[ti].toolCall as ParsedToolCall & { name: string };
        const stash = stashOf(results[ti]);
        auditEvents.push({
            type: stash.error ? 'mcp_error' : 'mcp_call',
            agentName,
            tool: toolCall.name,
            args: toolCall.arguments,
            result: stash.error ? stash.error.message : stash.result,
            timestamp: new Date().toISOString()
        });
    }
    await appendTurnSessionEvents(turn, auditEvents);

    for (let ti = 0; ti < results.length; ti++) {
        const r = results[ti];
        // TS-boundary: `ParsedToolCall.name` (modules/agent-loop) jest opcjonalne, bo dostawca
        // potrafi nie podać nazwy przy PARSOWANIU. Tutaj jesteśmy po WYKONANIU - pętla dispatchuje
        // narzędzia po nazwie, więc wynik bez niej nie istnieje; rendery bloków
        // (`modules/ui-components`) słusznie żądają `string`, a nie `string | undefined`.
        const toolCall = r.toolCall as ParsedToolCall & { name: string };
        const pending = turn.pendingEntries?.[ti] || {};
        const toolDisplay = pending.toolDisplay;
        const toolArgs = pending.args || parseToolCallArgs(toolCall);
        const stash = stashOf(r);
        const result = stash.result;
        const error = stash.error;
        const isPendingSubAgent = subAgentCallView(toolCall.name, toolArgs, undefined, 'pending') === 'block';
        const isSubAgent = error
            ? isPendingSubAgent
            : subAgentCallView(toolCall.name, toolArgs, result, 'result') === 'block';

        // --- UI updates (only on active tab) ---
        if (isActiveTab && toolDisplay) {
            if (error) {
                if (isSubAgent) {
                    // Blad transportu (np. wyjatek w trakcie executeToolCall, przed dotarciem do
                    // wyniku sub-agenta) - bez `query`/`agentName` (w odroznieniu od gałęzi
                    // `!result.success`/sukces niżej): wyjątek używa wcześniej sparsowanych argumentów,
                    // więc obsługa transportu nie dokłada kolejnego parsowania.
                    // `SubAgentBlock.ts` renderuje wtedy sam akapit "Result" (komunikat bledu),
                    // bez "Task".
                    toolDisplay.replaceWith(createSubAgentBlock({
                        type: toolCall.name,
                        selectionText: selectionTextFromArgs(toolArgs),
                        status: 'error',
                        response: t('chat.streaming.error_prefix', { message: error.message }),
                    }));
                } else {
                    const makeDisplay = this.env?.settings?.pkmAssistant?.compactToolChips === false ? createToolCallDisplay : createCompactToolChip;
                    toolDisplay.replaceWith(makeDisplay({
                        name: toolCall.name,
                        input: toolCall.arguments,
                        status: 'error',
                        error: error.message
                    }, docOf(toolDisplay)));
                }
            } else if (toolCall.name === 'sub_agent' && toolArgs.action === 'message' && result?.success === true && answeredSubQuestion(result.sub_question_view)) {
                toolDisplay.replaceWith(renderAnsweredSubQuestion(answeredSubQuestion(result.sub_question_view)!));
            } else if (isSubAgent && result?.started === true) {
                // Delegacja W TLE. Nie ma wyniku do pokazania - jest pokwitowanie startu.
                // Bez tej gałęzi leciała gałąź „success" niżej i rysowała PUSTĄ ramkę
                // (brak `result.result`, `tools_used`, `duration_ms`) z zielonym „gotowe".
                const startedList = Array.isArray(result.tasks)
                    ? result.tasks
                    : [{ task_id: result.task_id, name: result.name, queued: result.queued, selection: result.selection, parentConversation: result.parentConversation }];
                // Identyfikator zadania idzie WYŁĄCZNIE do details, jako ostatnia linia
                // (spec A2, sekcja 1 - werdykt właściciela: nigdy w nagłówku). Nagłówek dostaje
                // stały tekst "wynik wróci powiadomieniem" (`SubAgentBlock.ts`, `opts.pending`),
                // więc `buildBackgroundReceiptText` (uwaga 5, spec A2-fix) sklada TYLKO linie pod
                // skrótem zadania: ewentualne "W kolejce: N", potem identyfikator(y) - zawsze na
                // samym końcu. Ta sama funkcja renderuje pokwitowanie odtworzone z HISTORII
                // (`chat_messages.ts`, uwaga 10).
                const blocks = startedList.filter(item => typeof item.task_id === 'string' && item.task_id.length > 0).map(item => {
                    const bgBlock = createSubAgentBlock({
                    type: toolCall.name,
                    conversation: buildParentConversationView(this.plugin?.subTaskRegistry?.getTask?.(item.task_id!)?.parentConversation ?? item.parentConversation),
                    selectionText: selectionTextFromArgs(toolArgs, item),
                    pending: true,
                    status: 'success',
                    agentName: item.name || result.name || (toolCall.name === 'sub_agent' ? result.sub_id : toolArgs.aspect || result.sub_id) || '',
                    query: toolArgs.task || '',
                    response: buildBackgroundReceiptText([item], item.queued ? 1 : startedList.length === 1 ? result.queued : undefined),
                });
                    bgBlock.setAttribute('data-subtask-receipt-id', item.task_id!);
                    return bgBlock;
                });
                toolDisplay.replaceWith(...blocks);
                blocks.at(-1)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } else if (isSubAgent && (result?.success === true || result?.success === false)) {
                const name = result.aspect || (toolCall.name === 'sub_agent' ? result.sub_id : toolArgs.aspect || result.sub_id) || '';
                const options = buildDelegateBlockOptions(result, { type: toolCall.name, agentName: name, query: toolArgs.task || '', selectionText: selectionTextFromArgs(toolArgs, result) }, this.plugin?.subTaskRegistry);
                const fullBlock = createDelegateBlock(options);
                toolDisplay.replaceWith(fullBlock);
                fullBlock.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } else if (isSubAgent && !result?.success) {
                const errorBlock = createSubAgentBlock({
                    type: toolCall.name,
                    selectionText: selectionTextFromArgs(toolArgs, result),
                    status: 'error',
                    agentName: toolArgs.aspect || toolArgs.sub_id || result?.sub_id || '',
                    query: toolArgs.task || '',
                    response: t('chat.streaming.error_prefix', { message: result?.error || t('chat.subagent_notification.unknown_error') }),
                    duration: 0,
                });
                toolDisplay.replaceWith(errorBlock);
                errorBlock.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } else {
                const makeDisplay = this.env?.settings?.pkmAssistant?.compactToolChips === false ? createToolCallDisplay : createCompactToolChip;
                toolDisplay.replaceWith(makeDisplay({
                    name: toolCall.name,
                    input: toolCall.arguments,
                    output: result,
                    // Status z JEDNEJ reguły. Sam `result.isError` zna wyłącznie konwencję
                    // artefaktów i MCPClienta, więc bez tej reguły odmowa `write`/`kom_send`/
                    // `memory_save` (`{success:false}`) dostawałaby zielony kryształ „zrobione".
                    status: toolResultStatus(result),
                    error: (result as ChatToolResult).error
                }, docOf(toolDisplay)));
            }

            // Render generated image inline
            if (toolCall.name === 'generate_image' && result?.success && result?.base64 && toolCallsContainer) {
                const imgContainer = createDiv();
                imgContainer.className = 'pkm-generated-image-container';
                const img = createEl('img');
                img.className = 'pkm-generated-image';
                img.src = `data:image/${result.format || 'png'};base64,${result.base64}`;
                img.alt = result.revised_prompt || t('chat.streaming.generated_image');
                img.addEventListener('click', () => this._showImageOverlay(img.src));
                imgContainer.appendChild(img);
                if (result.path) {
                    const link = createEl('a');
                    link.className = 'pkm-generated-image-link';
                    link.textContent = `📁 ${result.path}`;
                    link.href = '#';
                    link.addEventListener('click', (e) => {
                        e.preventDefault();
                        void this.app.workspace.openLinkText(result.path as string, '');
                    });
                    imgContainer.appendChild(link);
                }
                toolCallsContainer.appendChild(imgContainer);
            }
        }

        // --- Sub-agent token tracking (always, using captured tracker) ---
        // Bieg w tle (`started`) NIE ma tu czego liczyć - zwrotka to pokwitowanie, więc
        // fallback estymaty policzyłby tokeny samego pokwitowania i wpisał je jako pracę suba
        // (śmieciowy słupek w Token Viewerze). Prawdziwe zużycie przyjdzie z wynikiem biegu.
        // Resztę (role, listy zadań, każdy bieg raz) rozstrzyga `subUsage.ts`.
        if (!error && isSubAgent && result && countDelegationResult(turn.tt, result, toolArgs.task || '') && isActiveTab) {
            this._updateTokenPanel();
        }

        // --- Side effects (always run, regardless of tab) ---
        if (toolCall.name === 'agent_delegate') {
            try {
                // TS-boundary: wynik `agent_delegate` pisze narzędzie - czat czyta z niego tylko
                // pola `DelegationProposal` (guzik „przekaż rozmowę agentowi X”).
                const parsed = (typeof result === 'object' ? result : JSON.parse(JSON.stringify(result))) as DelegationProposal & { delegation?: boolean };
                if (parsed.delegation === true) this._pendingDelegation = parsed;
            } catch (e) {
                // `_pendingDelegation` to JEDYNE wejście do `_renderDelegationButton` - cichy
                // `catch {}` tutaj sprawiałby, że guzik „przekaż rozmowę agentowi X" po prostu
                // nie powstawałby, bez śladu ani w UI, ani w logu. Tekst przez maskę: w wyniku
                // narzędzia potrafi siedzieć cudza treść.
                log.warn('Chat', 'Nie udało się odczytać propozycji delegacji:', safeErrorText(e));
            }
        }
        // Track skill activation for todo/plan enforcement.
        // Skill uruchamia się przez read przepisu (.pkm-assistant/skills/**), nie przez
        // skill_execute (nie istnieje). Wykrywamy udany read pod tą ścieżką jako aktywację
        // skilla (marker @@skill: ustawia skillActiveAt=0 osobno, na starcie tury).
        if (toolCall.name === 'read' && !error) {
            const readArgs = parseToolCallArgs(toolCall);
            const readPath = String(readArgs.path || '');
            if (readPath.startsWith('.pkm-assistant/skills/')) {
                turn.skillActiveAt = i;
                turn.skillArtifactCreated = false;
            }
        }
        // Track todo/artifact creation after skill.
        if (['artifact_create', 'todo'].includes(toolCall.name)) {
            turn.skillArtifactCreated = true;
        }
        await this.toolReactors?.run(toolCall.name, result, {
            view: this,
            plugin: this.plugin,
            toolCall,
            agentName,
            toolCallsContainer,
            isActiveTab
        });
        // Warunek MUSI objąć DZISIEJSZĄ nazwę `write` (nie tylko `vault_write`) - inaczej
        // przeładowanie skilli po zapisie przepisu i link do zapisanego pliku byłyby martwe.
        // ⚠️ `toolCall.name` to nazwa, którą wypisał MODEL: alias vault_write→write remapuje
        // LOKALNIE w `MCPClient.executeToolCall` (`toolCall = {...toolCall, name}` - rebind, nie
        // mutacja), a `results[].toolCall` z pętli niesie oryginał. Stara nazwa nadal tu dociera,
        // więc sprawdzamy obie.
        if (toolCall.name === 'write' || toolCall.name === 'vault_write') {
            // `arguments` bywa stringiem JSON (zależnie od platformy) - jak przy `read` wyżej.
            const writeArgs = parseToolCallArgs(toolCall);
            const writePath = String(writeArgs.path || '');
            if (writePath.includes('/skills/')) {
                await this.plugin?.agentManager?.reloadSkills();
                if (isActiveTab) this._refreshComposer?.();
            }
            // NIE dodawaj analogicznych gałęzi dla `/minions/` czy `playbook.md`/`vault_map.md`:
            //  - `agentManager.reloadMinions()` NIE ISTNIEJE w repo - rzucałaby TypeError.
            //    Sub-agenci mieszkają w `.pkm-assistant/sub-agents/` i nie mają hot-reloadu.
            //  - `this._playbookDirty = true` byłaby flagą write-only - zero czytelników w repo.
            // Link wisi na POWODZENIU zapisu, nie na braku jednej flagi - `writePath` pochodzi
            // z argumentów wywołania, czyli z tego, co model CHCIAŁ zapisać.
            if (isActiveTab && shouldLinkWrittenFile(result, writePath) && toolCallsContainer) {
                // Jeden mechanizm otwierania notatek w calym repo (spec C, "Czat bez scian"
                // 2.3.0) - `createNoteLink` woła opener zarejestrowany przez `chat_ui.ts`'s
                // `renderView` (nowa karta w glownym obszarze), zamiast wlasnego
                // `openLinkText(writePath, '')` (biezaca karta - podmienialoby panel czatu).
                const linkDiv = createDiv();
                linkDiv.addClass('cs-vault-link');
                if (isVaultNotePath(writePath)) createNoteLink(linkDiv, writePath, writePath);
                else linkDiv.setText(writePath);
                toolCallsContainer.appendChild(linkDiv);
            }
        }
    }

    // Podmiana kafelka (`toolDisplay.replaceWith(...)` powyżej, per wynik) ZMIENIA wysokość -
    // kafelek błędu startuje rozwinięty (`Tile.ts`, `status:'error'`), bloki sub-agenta (wynik/
    // błąd/pokwitowanie w tle) mają inną wysokość niż placeholder "w toku", obrazek wygenerowany
    // dokłada własny blok. Raz na CAŁĄ rundę (po pętli, nie w jej środku - wywołań bywa kilka)
    // i tylko na aktywnej zakładce, tak jak nowe kotwice w `_chatOnToolCallsParsed` wyżej
    // (naprawa recenzji niezależnej - poprzednia runda pomijała ten wyzwalacz błędnie).
    if (isActiveTab) this._scheduleConnectorRedraw();
}

/**
 * beforeContinue - po dopisaniu przez pętlę assistant+tool do store, przed kolejnym wywołaniem modelu.
 * Journal agent_message + tool_result (kolejność: mcp_call z onToolResults, potem tu agent_message,
 * potem tool_result - parytet z dawnym handle_done), token economy (nudges + mid-loop compression),
 * reset kontenera, wstrzyknięcie zakolejkowanej wiadomości.
 */
export async function _chatBeforeContinue(this: ChatViewLike, turn: ChatTurn, i: number) {
    turn.watchdog?.disarm(); // defensywnie: kompresja mid-loop może chwilę trwać, nie pilnujemy jej
    const isActiveTab = () => this._isTurnActiveTab(turn);
    const rw = turn.rw;
    const agentName = turn.agentName;
    const streamAgent = turn.agent;

    // Treść ostatnio dopisanej wiadomości assistant (pętla dopisała ją tuż przed tym hookiem). Duży wynik narzędzia
    // potrafi wypchnąć z okna własną rundę, zanim trafi ona do pliku.
    const newestFirst = conversationFile(rw).withWaiting(rw.messages).reverse();
    const asstMsg = newestFirst.find(message => message.role === 'assistant') ?? null;
    const assistantContent = (asstMsg && typeof asstMsg.content === 'string') ? asstMsg.content : '';

    // Cache telemetry na wiadomości pośredniej (tool-call) - parytet z dawnym toolMsgMeta.cache.
    // Historia (chat_messages) renderuje badge z msg.cache przy re-renderze, więc musi być zapisane.
    if (asstMsg && (turn.lastCacheMeta?.cached_tokens as number) > 0) {
        asstMsg.cache = turn.lastCacheMeta;
    }

    // Token tracking dla tej odpowiedzi, jeśli onUsage nie zapisał (modele bez usage) - parytet
    // z per-response record w dawnym handle_done. Ta gałąź to ZAWSZE fallback (input z estymaty
    // kontekstu, output z countTokens lokalnie) - oznacz jako estimated, żeby Token Viewer nie
    // pokazywał tych liczb jako pomiaru z API.
    if (!turn.responseRecorded) {
        const inp = turn.lastInputTokens || 0;
        const out = countTokens(assistantContent);
        if (inp > 0 || out > 0) {
            turn.tt.record('main', inp, out, { estimated: true });
            if (isActiveTab()) this._updateTokenPanel();
        }
    }

    const inputTokens = turn.lastApiInput > 0 ? turn.lastApiInput : (turn.lastInputTokens || 0);
    const outputTokens = turn.lastApiOutput > 0 ? turn.lastApiOutput : countTokens(assistantContent);

    // `tool_calls` jedzie do event-logu TYLKO gdy runda faktycznie wołała narzędzia - bez tej
    // bramki `formatSessionEvent` pisałby `**tool_calls:** []` na KAŻDEJ odpowiedzi (tablica
    // pusta jest truthy). Round-trip po restarcie Obsidiana potrzebuje tego pola, żeby
    // `sanitizeToolTranscript` odzyskał dopasowanie assistant.tool_calls ↔ tool.tool_call_id
    // (patrz `modules/memory/activeSessionFormat.ts`, `ACTIVE_SESSION_FORMAT_VERSION` v3).
    const roundEvents: ActiveSessionEventInput[] = [{
        type: 'agent_message',
        ...(asstMsg ? { message_id: sessionMessageId(asstMsg) } : {}),
        agentName,
        content: assistantContent,
        model: turn.author ?? turn.model ?? '',
        tokens: { input: inputTokens, output: outputTokens },
        ...(asstMsg?.tool_calls?.length ? { tool_calls: asstMsg.tool_calls } : {}),
        timestamp: new Date().toISOString()
    }];
    for (const tr of (turn.lastRoundToolResults || [])) {
        const message = newestFirst.find(item => item.role === 'tool' && item.tool_call_id === tr.id);
        roundEvents.push({
            type: 'tool_result',
            ...(message ? { message_id: sessionMessageId(message) } : {}),
            agentName,
            // `tr.id` to `tool_call_id` (patrz `turn.lastRoundToolResults` w `_chatOnToolResults`:
            // `{id: r.toolCall.id, content: r.result}`) - MUSI przetrwać restore, żeby ta sama
            // wiadomość dopasowała się z powrotem do `assistant.tool_calls[]` po restarcie.
            tool_call_id: tr.id,
            result: tr.content,
            timestamp: new Date().toISOString()
        });
    }
    await appendTurnSessionEvents(turn, roundEvents);

    // ── TOKEN ECONOMY: Track iterations + delegation nudge + skill nudge ──
    const iterCount = i + 1;
    const usedDelegate = (turn.pendingEntries || []).some((p) => p.toolCall.name === 'delegate');
    if (usedDelegate) turn.hasUsedDelegate = true;

    const hasDelegates = (turn.agent?.getActiveDelegates?.()?.length as number) > 0;

    // Delegation nudge - agent has delegates, must delegate
    if (hasDelegates && !turn.hasUsedDelegate && !turn.delegateNudgeAdded && iterCount >= 2) {
        const nudgeLevel = iterCount >= 4 ? 'strong' : 'soft';
        const nudgeMsg = nudgeLevel === 'strong'
            ? tm('chat.streaming.delegation_nudge_strong', { count: iterCount })
            : tm('chat.streaming.delegation_nudge_soft', { count: iterCount });
        await rw.addMessage('user', nudgeMsg, { _nudge: true });
        turn.delegateNudgeAdded = true;
        log.info('Chat', `Delegation nudge (${nudgeLevel}) po ${iterCount} iteracjach`);
    }

    // Skill → todo/plan enforcement nudge
    if (turn.skillActiveAt != null && !turn.skillArtifactCreated && !turn.skillTodoNudgeAdded) {
        const sinceSkill = iterCount - turn.skillActiveAt;
        if (sinceSkill >= 2) {
            await rw.addMessage('user', tm('chat.streaming.skill_todo_nudge'), { _nudge: true });
            turn.skillTodoNudgeAdded = true;
            log.info('Chat', `Skill todo nudge po ${sinceSkill} iteracjach od aktywacji skilla`);
        }
    }

    // Opcja 4: Mid-loop compression - proactive, not just on hard limit
    const compressionNeeded = rw.getCompressionNeeded();
    if (compressionNeeded !== 'none') {
        log.info('Chat', `Token Economy: mid-loop compression (${compressionNeeded}) po iteracji ${iterCount}`);
        if (isActiveTab()) this.showTypingIndicator(t('chat.streaming.compressing_context'));
        if (compressionNeeded === 'summarize') {
            // Sama ścieżka co end-of-turn (_finalizeTurn) - bez tego pierwsze przekroczenie
            // progu 90% wypadające W ŚRODKU pętli (przed jakąkolwiek kompresją end-of-turn
            // w tym oknie) leciałoby z `rw.sessionPath === ''`, a Summarizer.getSummaryPrompt
            // gubiłby podpowiedź „📂 Pełna rozmowa zapisana w: …". Zdarzenia tury są już dopisane
            // na bieżąco przez `appendToActiveSession`, więc `activeSessionPath` jest tu żywy
            // bez dodatkowego zapisu.
            rw.sessionPath = turn.origin.sessionPath || rw.sessionPath || '';
        }
        await rw.performTwoPhaseCompression(false);
    }

    // Reset current container before continuing
    if (isActiveTab()) {
        // Ostatnia zebrana klatka MUSI trafić na ekran, zanim zerujemy wskaźniki malowania -
        // inaczej ogon tekstu sprzed wywołania narzędzia by zniknął.
        this._renderThrottle?.flush();
        if (this.current_message_bubble) {
            this.current_message_bubble.classList.remove('streaming');
        }
        if (this._currentThinkingBlock) {
            finalizeThinkingBlock(this._currentThinkingBlock);
            this._currentThinkingBlock = null;
            // Zwinięcie bloku myślenia (`finalizeThinkingBlock` woła `expand(false)`, `ThinkingBlock.ts`)
            // zmienia wysokość SYNCHRONICZNIE - bez przerysowania łącznik zostawałby z geometrią
            // sprzed zwinięcia do końca tury (naprawa recenzji niezależnej, ta sama przyczyna co
            // `onMessagesContainerActivity`/rozwinięcie kafelka klikiem, patrz `connectorActivity.ts`).
            this._scheduleConnectorRedraw();
        }
        this._resetPaintTargets();

        // Show thinking indicator while model processes tool results
        this.showTypingIndicator(t('chat.streaming.analyzing_results'));
    }

    await injectQueuedMessages(this, turn, isActiveTab, streamAgent);
}

/**
 * Wiadomości z kolejki TEJ rozmowy wchodzą do trwającej tury między rundami narzędzi, w kolejności wysłania.
 * Komenda, edycja i wiadomość po zmianie modelu czekają na koniec tury, a z nimi wszystko, co wysłano po nich:
 * model dostałby komendę jako zwykły tekst, edycja przepisuje historię, a nowy model ma dostać całe pytanie.
 */
async function injectQueuedMessages(view: ChatViewLike, turn: ChatTurn, isActiveTab: () => boolean, streamAgent: Agent | null): Promise<void> {
    const rw = turn.rw;
    for (;;) {
        const batch = nextQueued(view, rw);
        if (!batch || batch.editedMessage || slashCommandIn(view, batch.text, batch.meta) || rw.modelChoice !== turn.owner?.modelChoice) return;
        // Najpierw odczyty, potem zdjęcie z kolejki: Stop w tym czasie oddaje ją całą do pola.
        const contextText = batch.mentions.length ? (await view._resolveMentions(batch.text, batch.mentions, turn.agent)).contextText : '';
        if (turn.abort?.isAborted()) return;
        const { capturedContext } = batch;
        const noteResult = await capturedContext?.noteContextPromise;
        if (turn.abort?.isAborted()) return;
        const artifactId = capturedContext?.artifactId;
        const context = await composeMessageContext(view, { agent: turn.agent, artifactId: artifactId === undefined ? turn.owner?.artifactId : artifactId }, rw.messages, {
            isHuman: batch.meta.origin === 'human',
            sentAt: capturedContext?.sentAt ?? new Date(),
            openNotePath: capturedContext?.openNotePath,
            noteResult,
        });
        if (turn.abort?.isAborted()) return;
        const waiting = queuedMessages(rw);
        if (batch.entries.some((entry, index) => waiting[index] !== entry)) continue;
        dropQueuedMessages(rw, batch.entries);
        await injectQueuedBatch(view, turn, batch, contextText, context, isActiveTab, streamAgent);
    }
}

async function injectQueuedBatch(view: ChatViewLike, turn: ChatTurn, batch: QueuedBatch, contextText: string,
    composedContext: Awaited<ReturnType<typeof composeMessageContext>>, isActiveTab: () => boolean, streamAgent: Agent | null): Promise<void> {
    const { rw, agentName } = turn;
    const { text, meta, attachments, mentions } = batch;
    const isHuman = resolveMessageOrigin(meta) === 'human';
    const display = typeof meta.displayText === 'string' ? meta.displayText : text;
    const fullText = contextText ? contextText + '\n\n' + text : text;
    let content: RollingMessage['content'] = attachments.length && view.attachmentManager ? view.attachmentManager.buildMessageContent(fullText, attachments).content : fullText;
    const plain = !attachments.length && !mentions.length;
    log.info('Chat', `Injecting queued message into context (${meta.origin}): "${text.slice(0, 60)}..."`);

    if (composedContext.noteImages.length > 0) {
        if (typeof content === 'string') content = [{ type: 'text', text: content }];
        content = [...content, ...composedContext.noteImages];
    }

    // Ta ścieżka omija `append_message`, więc rejestr adresów musi być zasilony tu osobno -
    // inaczej `web_read` odrzucałby link, który user sam wkleił i wpisał do pola.
    // Pieczątka jest ZAPAMIĘTANA z chwili wysłania: do kolejki wpada też tekst maszynowy, a twarde
    // `human` w tym miejscu nadawałoby mu przywileje człowieka.
    registerUrlsIfHuman(text, meta, registerUrlsFromText);
    // `...meta` (nie tylko `origin`) - bez znaczników `_subTaskNotification`/`_artifactSummon` klasyfikator
    // maszynowy (`machineMessage.ts`) musiałby zgadywać WYŁĄCZNIE po treści, nawet w tej samej sesji.
    const historyMark = historyRenderMark(view);
    const injectedId = crypto.randomUUID();
    conversationFile(rw).noteUnwritten(injectedId);
    const storedOrigin = resolveStoredOrigin(meta, text);
    const storedMeta = withStoredOrigin(meta, storedOrigin);
    await rw.addMessage('user', content, {
        sessionMessageId: injectedId,
        timestamp: new Date().toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit' }),
        ...storedMeta,
        contextBlock: composedContext.contextBlock,
        timezoneOffset: composedContext.timezoneOffset,
        ...(isHuman ? { parentConversationText: text } : {}),
        ...(plain ? {} : { userAttachments: attachments, userMentions: mentions }),
    });
    if (meta.origin === 'human') forgetDenials(view, agentName);
    rememberInput(view, meta.origin === 'human' ? batch.entries.map(entry => entry.text) : []);
    await appendTurnSessionEvent(turn, {
        type: 'user_message',
        agentName,
        // Tak jak przy zwykłej wysyłce: treść plików nie wchodzi do zapisu rozmowy.
        content: attachments.length ? text : fullText,
        context_block: {
            text: composedContext.contextBlock,
            timezoneOffset: composedContext.timezoneOffset,
            ...(storedOrigin === 'machine' ? { origin: 'machine' } : {}),
        },
        ...(isHuman ? { parent_conversation_text: { text } } : {}),
        message_id: injectedId,
        timestamp: new Date().toISOString()
    });

    // Render in UI (only on active tab)
    if (!isActiveTab()) return;
    refreshQueueBar(view);
    if (meta.origin === 'human') followAnswer(view);
    if (historyRenderMark(view) !== historyMark) return;
    // Spec A3: wiadomość z kolejki może być maszynowa (guzik przywołania artefaktu wypełnia pole i woła
    // `send_message` bez `injectedText`) - kafelek systemowy zamiast dymka.
    const message = { role: 'user' as const, content: text, ...meta };
    const machineView = buildMachineView(message, { t,
        getTask: id => view.plugin?.subTaskRegistry?.getTask?.(id),
        getThread: id => view.plugin?.subTaskRegistry?.getThread?.(id),
    });
    const notificationId = machineView ? getSubTaskNotificationTaskId(message) : undefined;
    if (machineView && notificationId) {
        await renderNotificationWithReceipt(view.messages_container, view.plugin, machineView, notificationId,
            () => view._scheduleConnectorRedraw?.(), () => view._isTurnActiveTab(turn));
        return;
    }
    if (machineView) {
        const detached = createDiv();
        await renderMachineTile(detached, view.plugin, machineView);
        if (isActiveTab()) while (detached.firstChild) view.messages_container.appendChild(detached.firstChild);
    } else {
        const userDiv = view.messages_container.createDiv({ cls: 'cs-message cs-message--user' });
        const agentColor = SkinManager.getAgentColor(streamAgent || 'default');
        userDiv.style.setProperty('--cs-agent-color-rgb', hexToRgbTriplet(agentColor));
        const textDiv = userDiv.createDiv({ cls: 'cs-message__text' });
        if (Array.isArray(content)) view._renderMultimodalUserContent(textDiv, content, display);
        else view._renderUserText(textDiv, display);
    }
    if (isActiveTab()) view.scrollToBottom();
}

/**
 * _finalizeTurn - po zakończeniu pętli (natural / backstop). Odtwarza „no tool calls" branch dawnego
 * handle_done: crystal notice, zapis finalnej wiadomości + journal, timestamp/akcje, restore mode,
 * cleanup, dwufazowa kompresja end-of-turn.
 */
export async function _finalizeTurn(this: ChatViewLike, turn: ChatTurn, result: RunAgentLoopResult) {
    if (this._streamCtxMap.get(turn.origin.tabKey ?? '')?.turnId !== turn.turnId) return;
    const isActiveTab = this._isTurnActiveTab(turn);
    const rw = turn.rw;
    const streamAgent = turn.agent;
    const streamAgentName = turn.agentName;
    const content = result.finalText || '';

    if (isActiveTab) this.hideTypingIndicator();
    // Domalowanie ostatniej zebranej klatki MUSI stać PRZED porównaniem finalnej treści
    // z `_lastPaintedContent` niżej. Bez tego throttle zostawałby z niepomalowanym ogonem, a
    // porównanie widziałoby treść starszą niż to, co user faktycznie ma na ekranie.
    if (isActiveTab) this._renderThrottle?.flush();

    // Token tracking dla finalnej odpowiedzi, jeśli onUsage nie zapisał (modele bez usage).
    // Zawsze fallback (patrz komentarz w _chatBeforeContinue) - estimated: true.
    if (!turn.responseRecorded) {
        const inp = turn.lastInputTokens || 0;
        const out = countTokens(content);
        if (inp > 0 || out > 0) {
            turn.tt.record('main', inp, out, { estimated: true });
            if (isActiveTab) this._updateTokenPanel();
        }
    }
    const cacheMeta = turn.lastCacheMeta;
    const inputTokens = turn.lastApiInput > 0 ? turn.lastApiInput : (turn.lastInputTokens || 0);
    const outputTokens = turn.lastApiOutput > 0 ? turn.lastApiOutput : countTokens(content);

    log.info('Chat', `Odpowiedź GOTOWA: ${content.length} znaków (stop: ${result.stoppedBy})`);

    // Notify user when agent finishes on background tab or window not focused
    if (!isActiveTab || !docOf(this.container).hasFocus()) {
        const agentColor = SkinManager.getAgentColor(streamAgent || 'default');
        this.plugin.showCrystalNotice(
            t('chat.streaming.agent_finished', { emoji: streamAgent?.emoji || '◆', name: streamAgentName }),
            { type: 'agent', timeout: 5000, agentColor }
        );
    }
    const timestamp = new Date().toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit' });
    const idx = rw.messages.length; // Will be the index after adding
    const assistantMessageId = crypto.randomUUID();
    const historyMark = historyRenderMark(this);
    const keepReasoning = turn.lastReasoning && turn.author && needsReasoningHistory(turn.platform, turn.author.model);
    conversationFile(rw).requireWritten();
    conversationFile(rw).noteUnwritten(assistantMessageId);
    await rw.addMessage('assistant', content, { sessionMessageId: assistantMessageId, timestamp,
        ...(turn.author ? { writtenBy: turn.author } : {}),
        ...(keepReasoning ? { reasoning_content: turn.lastReasoning } : {}),
        ...((cacheMeta?.cached_tokens as number) > 0 ? { cache: cacheMeta } : {}) });
    await appendTurnSessionEvent(turn, {
        type: 'agent_message',
        message_id: assistantMessageId,
        agentName: streamAgentName,
        content,
        model: turn.author ?? turn.model ?? '',
        tokens: { input: inputTokens, output: outputTokens },
        timestamp: new Date().toISOString()
    });
    if (this._streamCtxMap.get(turn.origin.tabKey ?? '')?.turnId !== turn.turnId) return;
    if (this._isTurnActiveTab(turn)) this.updateTokenCounter();

    // Dorysowujemy gdy final ≠ ostatnio namalowane: albo stream w ogóle nie miał chunków, albo
    // finalna treść przyszła dopiero w zwrotce `done` (rollback niedomkniętego <think>, strip
    // halucynowanych tagów) - a `done` nie leci przez handlers.chunk, więc DOM został stary.
    if (this._isTurnActiveTab(turn) && content && content !== this._lastPaintedContent && historyRenderMark(this) === historyMark) {
        // _ensureAgentMessageContainer NIE jest idempotentny (zawsze tworzy nowy node) - tylko gdy brak.
        if (!this.current_message_container) this._ensureAgentMessageContainer(streamAgent);
        void renderUntrustedMarkdown(this.app, content, this.current_message_text!, '', this);
        this._lastPaintedContent = content;
    }

    // Komunikat jest dla użytkownika: rozmowa i plik sesji dostały wyżej sam tekst modelu.
    if (result.cutOff) {
        const notice = cutOffNotice(result.cutOff, turn, this.env?.settings);
        const tab = this.chatTabs.find((tab: ChatTab) => tab === turn.owner.tab);
        if (this._isTurnActiveTab(turn)) showErrorTile(this, notice, false, this.current_message_container ?? this.messages_container);
        else if (tab) keepErrorForTab(tab, notice);
    }

    // Add timestamp and actions to the streamed message (only if on active tab)
    if (this._isTurnActiveTab(turn) && this.current_message_container) {
        const meta = this.current_message_container.createDiv({ cls: 'cs-message__meta' });
        meta.createSpan({ text: timestamp });
        this._renderCacheSavingsBadge(meta, cacheMeta);
        this.addMessageActions(meta, content, 'assistant', idx);

        if (this._pendingDelegation) {
            // Uśpione 2.3.0, wraca jako inicjatywa 2.4+ (werdykt właściciela: mechanizm
            // przekazania rozmowy INNEMU AGENTOWI - nie sub-agentom, `delegate` zostaje bez
            // zmian - jest "stary i niepotrzebny" do czasu przemyślenia). Guzik "Przejdź do
            // agenta X" (`chat_artifacts.ts`'s `_renderDelegationButton`) i klucze i18n ZOSTAJĄ
            // nietknięte - tylko to wywołanie jest zablokowane. `DORMANT_TOOLS` (`ToolRegistry`,
            // `filterByAgent`) chowa `agent_delegate` przed modelem (warstwa widoczności, nie
            // egzekucji - `checkToolAxis` przepuszcza wywołanie po nazwie), więc ten guard jest
            // realną drugą warstwą: stary transkrypt albo wywołanie po nazwie nie narysuje przycisku.
            // this._renderDelegationButton(this.current_message_container, this._pendingDelegation);
            this._pendingDelegation = null;
        }
    }

    // Finalize streaming state
    if (this._isTurnActiveTab(turn)) {
        if (this.current_message_bubble) {
            this.current_message_bubble.classList.remove('streaming');
        }
        if (this._currentThinkingBlock) {
            finalizeThinkingBlock(this._currentThinkingBlock);
            this._currentThinkingBlock = null;
        }
        this._resetPaintTargets();
        this.scrollToFinalMessage();
        // Malowanie strumienia świadomie NIE rysuje łączników - tu, po dołożeniu wiersza meta
        // i akcji, przerysowujemy je raz, na koniec tury.
        this._scheduleConnectorRedraw();
    } else {
        // Stan generowania synchronizuje zwolnienie wpisu poniżej.
        const tab = this.chatTabs.find((t: ChatTab) => t === turn.owner.tab);
        if (tab) tab._needsRefresh = true;
    }

    // Zwolnij tylko wpis tej tury, nie następnej tury tej samej zakładki.
    this._releaseStreamCtx(turn.origin.tabKey ?? '', turn.turnId);

    // DWUFAZOWA KOMPRESJA PO zakończeniu taska (jak Claude Code):
    // Use captured `rw` - even if user switched tabs, compress the right conversation
    const autoCompression = this.env?.settings?.pkmAssistant?.enableAutoSummarization !== false;
    const compressionNeeded = autoCompression ? rw.getCompressionNeeded() : 'none';
    if (compressionNeeded !== 'none') {
        log.info('Chat', `Kompresja (${compressionNeeded}) - kontekst: ${rw.getCurrentTokenCount()} / ${rw.maxTokens} tokenów`);

        if (compressionNeeded === 'summarize') {
            // Kompresja końca tury leci TAKŻE dla zakładki w tle, więc i zapis transkryptu,
            // i ścieżka sesji w prompcie kompresji muszą celować w agenta TEJ tury, a nie
            // w tego, który akurat jest globalnie aktywny.
            // Pamięć agenta ma jeden wskaźnik sesji, który inne zakładki mogą przestawić.
            // Zapis awaryjnego ogona jest bezpieczny tylko dla ścieżki tej tury.
            if (turn.origin.sessionPath && turn.owner.memory?.activeSessionPath === turn.origin.sessionPath) {
                await this.handleSaveSession(turn.agentName, rw);
            }
            rw.sessionPath = turn.origin.sessionPath || '';
        }

        const compResult = await rw.performTwoPhaseCompression(false);

        if (compResult.trimmed > 0 && compResult.phase === 1) {
            log.info('Chat', `Faza 1 wystarczyła: skrócono ${compResult.trimmed} wyników, bez API call`);
        }

        if (isSendWindowActive(this, turn.owner)) {
            this.updateTokenCounter();
            this._updateTokenPanel();
        }
    }

    // If stream finished on a background tab, mark the tab for refresh. The turn's map entry is
    // already released here, so `_isTurnActiveTab` would call every finished turn a background one.
    if (!isSendWindowActive(this, turn.owner) && streamAgentName) {
        const tab = this.chatTabs.find((t: ChatTab) => t === turn.owner.tab);
        if (tab) tab._needsRefresh = true;
    }
}

/**
 * Linie pokwitowania delegacji zleconej w tle (uwaga 5, spec A2-fix): ewentualne "W kolejce: N"
 * (tylko gdy `queued > 0`), potem identyfikator KAZDEGO wystartowanego zadania, ZAWSZE jako
 * OSTATNIE linie - `SubAgentBlock.ts`'s `_buildBackgroundDetails` dokleja ten tekst na koncu
 * `details`, wiec kolejnosc tutaj decyduje o kolejnosci w kafelku (werdykt wlasciciela:
 * identyfikator nigdy w naglowku, zawsze na samym koncu ciala). Czysta funkcja - ten sam kod
 * skleja receipt na ZYWO (`_chatOnToolResults` nizej) i przy odtwarzaniu z HISTORII
 * (`chat_messages.ts`, uwaga 10) - "ta sama funkcja co na zywo".
 */
export function handle_error(this: ChatViewLike, error: unknown, agentName?: string, turnId?: number, ownerTabKey?: string, ownMessage = false) {
    if (ownerTabKey && typeof turnId === 'number' && this._streamCtxMap.get(ownerTabKey)?.turnId !== turnId) return;
    // Tekst błędu idzie do DOM-u czatu i do loga (który pisze też do pliku). Na sieciowym
    // padzie strumienia `error.message` bywa zrzutem całego zdarzenia streamera razem z
    // `source.headers.Authorization` - czyli SUROWYM kluczem API. Obrona w głąb: normalizacja
    // → maska → sufit, niezależnie od tego, co robi źródło zdarzenia.
    const modelContext = ownerTabKey ? this._streamCtxMap.get(ownerTabKey) : undefined;
    const plainText = safeErrorText(error) || 'Unknown error occurred';
    // Podpowiedź mówi o modelu agenta, a ta tura szła modelem wybranym w rozmowie.
    const safeText = modelContext?.modelChoice?.model ? plainText : addDeviceModelHint(plainText,
        this.env?.settings?.pkmAssistant, modelContext?.agent as ResolverAgentLike, modelContext?.chatModel, error);
    log.error('Chat', 'Chat error:', safeErrorText(error));

    // Determine which tab this error belongs to
    const ctx = ownerTabKey ? this._streamCtxMap.get(ownerTabKey) ?? this._preparingTurns.get(ownerTabKey) : null;
    const activeTab = this.chatTabs.find((tab: ChatTab) => tab.isActive);
    const isActiveTab = !agentName || (ctx ? ctx.rollingWindow === this.rollingWindow && (ctx.tab ? activeTab === ctx.tab : activeTab?.agentName === agentName) : activeTab?.agentName === agentName);
    if (isActiveTab) this.hideTypingIndicator();
    // Następna wiadomość trafiłaby w ten sam błąd, więc kolejka wraca do pola i decyduje user.
    const failedWindow = ctx?.rollingWindow ?? (isActiveTab ? this.rollingWindow : undefined);
    if (failedWindow) returnQueue(this, failedWindow);

    const account = accountProblem(error, modelContext?.signIn !== undefined ? modelContext.signIn : currentSignIn(this));
    const tile: ChatError = { titleKey: 'chat.tile.error.title', ...(account ? { account, text: accountProblemText(account.kind) } : { text: t('chat.streaming.error_prefix', { message: safeText }) }) };
    if (isActiveTab) {
        // Kafelek systemowy zamiast dymka agenta (spec A2, sekcja 4) - logika ownerTabKey/karta
        // w tle/set_generating(false)/_cleanupAskUser NIŻEJ zostaje bez zmian, zmienia się TYLKO
        // render. `current_message_container` (jeśli jest - tura miała już zaczęty strumień)
        // dostaje kafelek W SOBIE zamiast martwego, pustego dymka obok; bez niego (błąd PRZED
        // pierwszym chunkiem) kafelek idzie prosto do `messages_container`, tak jak dziś dymek.
        if (this.current_message_container) {
            // Wskazniki malowania powstaja i gasna RAZEM (`_resetPaintTargets`).
            this.current_message_text!.empty();
            showErrorTile(this, tile, ownMessage, this.current_message_container);
        } else {
            showErrorTile(this, tile, ownMessage);
        }
        // Ścieżka błędu MUSI zerować wskaźniki malowania DOKŁADNIE tak, jak ścieżka sukcesu
        // (`_finalizeTurn`) i Stop. Bez tego `handle_chunk` następnej tury widziałby niepusty
        // `current_message_container` i malowałby odpowiedź do dymka poprzedniej wiadomości -
        // fizycznie NAD nowym pytaniem, bez nagłówka agenta; a po przerysowaniu listy
        // (przełączenie zakładki) do węzła wypiętego z drzewa, czyli w nicość.
        // To obejmuje też `_currentThinkingBlock`, nie tylko wskaźniki malowania tekstu -
        // inaczej blok myśli następnej tury wpadałby do dymka poprzedniej wiadomości
        // (`insertBefore` w `_paintStreamFrame` celuje w stary kontener). Zerujemy tak samo
        // jak `_finalizeTurn`, `_chatBeforeContinue` i `stop_generation`.
        if (this._currentThinkingBlock) {
            finalizeThinkingBlock(this._currentThinkingBlock);
            this._currentThinkingBlock = null;
        }
        // Przerysowanie łącznika na KOŃCU całej gałęzi aktywnej zakładki, nie tylko wewnątrz
        // `if (this._currentThinkingBlock)` (naprawa recenzji niezależnej, dogrywka) - TA SAMA
        // gałąź zawsze czyści `current_message_text` (dymek wraca do `:empty`, znika przez CSS)
        // i wstawia kafelek błędu wyżej, więc geometria zmienia się ZAWSZE, nawet bez bloku
        // myślenia w locie. Bez tego łącznik kończył się obok kafelka aż do następnej tury.
        this._scheduleConnectorRedraw();
        this._resetPaintTargets();
        if (!ctx) this.set_generating(false);
    } else {
        // Stan generowania synchronizuje zwolnienie wpisu poniżej.
        const tab = this.chatTabs.find((t: ChatTab) => t === ctx?.tab);
        if (tab) {
            tab._needsRefresh = true;
            keepErrorForTab(tab, tile);
            this.plugin?.showCrystalNotice?.(`${tab.agentName}: ${tile.text}`, { type: 'agent', timeout: 8000,
                agentColor: SkinManager.getAgentColor(ctx && 'agent' in ctx && ctx.agent || tab.agentName) });
        }
    }

    // Resolve hanging ask_user promise to unblock tool execution
    if (turnId !== undefined) this._cleanupAskUser?.(turnId);

    // Always clear streaming context on error - ale wyłącznie wpis TEJ tury.
    if (ownerTabKey) this._releaseStreamCtx(ownerTabKey, turnId);
}

/**
 * _onStreamStall - watchdog wystrzelił: model milczy (zero chunków) dłużej niż
 * `chat_stream_stall_timeout_ms`. Przerywa turę TĄ SAMĄ ścieżką co ręczny Stop
 * (stop_generation z agentem tury) + pisze uczciwy komunikat w czacie. Tura na
 * zakładce w tle dostaje cleanup stanu jak w handle_error + crystal notice.
 *
 * Wiszący XHR po abort NIE rozstrzyga promisy pętli (transport strumienia nie emituje
 * zdarzenia na abort), więc finally w send_message może nigdy nie ruszyć - dlatego
 * stream jest wyrejestrowywany ze StreamingManagera tutaj.
 */
export function _onStreamStall(this: ChatViewLike, turn: ChatTurn, silentMs: number) {
    const agentName = turn.agentName;
    const tabKey = turn.origin.tabKey ?? '';
    // Tura już zatrzymana (ręczny Stop) albo zakończona/wyczyszczona - watchdog milczy.
    // Pytamy o stan TEJ tury, nie o pole widoku (które po Stopie innej tury kłamałoby).
    if (turn.abort?.isAborted()) return;
    if (!this._streamCtxMap.has(tabKey)) return;

    // Nowa tura tej samej zakładki może już mieć wpis pod tym kluczem.
    const liveCtx = this._streamCtxMap.get(tabKey);
    if (typeof turn.turnId === 'number' && typeof liveCtx?.turnId === 'number' && liveCtx.turnId !== turn.turnId) {
        log.warn('Chat', `[${agentName}] Watchdog porzuconej tury #${turn.turnId} (żywa: #${liveCtx.turnId}) - sprzątam bez strzelania`);
        return;
    }

    const seconds = Math.round(silentMs / 1000);
    log.warn('Chat', `[${agentName}] Watchdog: model milczy od ${seconds}s - przerywam turę jak ręczny Stop`);

    const isActiveTab = this._isTurnActiveTab(turn);
    if (isActiveTab) {
        this.stop_generation(tabKey, 'stall');
    } else {
        // Tura w tle: przerwanie TEJ tury + przerwanie XHR właściwej instancji + cleanup stanu
        // zakładki (wzór handle_error) - bez dotykania UI aktywnej zakładki.
        turn.abort?.abort('stall');
        this._cleanupAskUser?.(turn.turnId);
        // Parytet z ręcznym Stopem: po przerwaniu nie sięgamy sami po zaległe wyniki subów
        // (auto-tura poleciałaby w ten sam martwy serwer).
        this._drainSuppressed = true;
        const bgModel = this._streamCtxMap.get(tabKey)?.chatModel || this.env.chatModel;
        if (!turn.abort?.signal) bgModel?.stopStream?.();
        // Milczący serwer nie odpowie też na kolejkę tej rozmowy.
        returnQueue(this, turn.rw);
        // Po archive_new zakładka jest ta sama, ale okno tury już inne. Zwolnienie ostatniej tury
        // uruchomi dren nowego okna, więc oddajemy też jego kolejkę.
        const activeTab = this.chatTabs.find((tab: ChatTab) => tab.isActive);
        if (activeTab && turn.owner.tab === activeTab && !hasTabWork(this, activeTab, tabKey)) returnQueue(this, this.rollingWindow);
        this._releaseStreamCtx(tabKey, turn.turnId);
        const bgTab = this.chatTabs.find((tab: ChatTab) => tab === turn.owner.tab);
        if (bgTab) {
            bgTab._needsRefresh = true;
            keepErrorForTab(bgTab, { titleKey: 'chat.tile.error.stall', text: t('chat.streaming.stall_aborted', { seconds }) });
        }
    }
    if (turn.streamId) streamingManager.stopStream(turn.streamId);

    const msg = t('chat.streaming.stall_aborted', { seconds });
    if (isActiveTab) {
        // Kafelek systemowy zamiast dymka agenta (spec A2, sekcja 4) - ten sam wzorzec co
        // `handle_error`. `msg` to już gotowy, bezpieczny tekst i18n (szablon, nie surowy błąd),
        // więc idzie wprost jako `safeText`.
        showErrorTile(this, { titleKey: 'chat.tile.error.stall', text: msg }, turn.turnKind === 'user');
        this.scrollToBottom();
    } else {
        const agentColor = SkinManager.getAgentColor(turn.agent || 'default');
        this.plugin?.showCrystalNotice?.(msg, { type: 'agent', timeout: 8000, agentColor });
    }
}

/**
 * Oddaj całą kolejkę rozmowy do jej pola, w kolejności wysłania i przed szkic, który tam stoi. Rozmowa w tle
 * dostaje ją przy powrocie na zakładkę.
 *
 * @param home - okno, które zajęło miejsce tamtej rozmowy w zakładce; bez niego tekst wraca do niej samej
 */
function returnQueue(view: ChatViewLike, window: RollingWindow, home: RollingWindow = window): void {
    if (view.rollingWindow === home) view._clearQueuedDrainTimer?.();
    const queue = takeQueuedMessages(window);
    if (!queue) return;
    const { draft, machine } = splitForDraft(queue);
    log.info('Chat', `Kolejka wraca do pola (${queue.entries.length}, w tym wtyczki, bez powrotu: ${machine.length})`);
    if (draft) recoverSendDraft(view, { rollingWindow: home, tab: null }, { text: draft.text, attachments: draft.attachments,
        mentions: draft.mentions, editedMessage: draft.editedMessage });
    reportUnsent(view, machine);
    refreshQueueBar(view);
}

export function stop_generation(this: ChatViewLike, tabKey?: string, reason = 'stop') {
    // Przerwanie ZATRZASKUJEMY na uchwycie TEJ tury - pętla (`shouldAbort`) i bramka chunków
    // czytają stan swojej tury, nie pole widoku. Nowa tura
    // dostaje własny uchwyt, więc kolejna wiadomość usera (ani auto-tura z wynikiem suba,
    // ani drain przy przełączeniu zakładki) nie ma jak odkręcić tego przerwania.
    // Klucz opcjonalny: watchdog podaje klucz swojej tury, przycisk działa na aktywnej zakładce.
    // Pas zapasowy na wołaczy z UI: `stop_generation` bywa wpinane jako listener kliknięcia,
    // więc pierwszym argumentem potrafi być MouseEvent (wzór ostrzeżenia przy `send_message`).
    // Nie-string traktujemy jak brak klucza - czyli turę aktywnej zakładki.
    const activeTab = this.chatTabs.find((tab: ChatTab) => tab.isActive);
    const requested = typeof tabKey === 'string';
    const activeKey = [...this._streamCtxMap.entries(), ...this._preparingTurns.entries()]
        .find(([, ctx]) => ctx.tab === activeTab)?.[0] ?? _tabKey(activeTab);
    const targetKey = requested ? tabKey : activeKey;
    const candidate = this._streamCtxMap.get(targetKey);
    const pending = this._preparingTurns.get(targetKey);
    const sCtx = requested || candidate?.tab === activeTab ? candidate : undefined;
    const preparing = requested || pending?.tab === activeTab ? pending : undefined;
    if (!requested && !sCtx && !preparing && (candidate || pending)) return;
    const targetTab = sCtx?.tab || preparing?.tab;
    const selectedTab = targetTab ?? (requested ? this.chatTabs.find(tab => _tabKey(tab) === targetKey) : activeTab);
    const activeAgent = sCtx?.origin?.agentName || selectedTab?.agentName || '';
    log.info('Chat', `Stop: aborting stream for tab "${targetKey}" (${reason})`);

    // Suppress delivery BEFORE Stop callbacks can synchronously publish a late result.
    if (!targetTab || targetTab === activeTab) this._drainSuppressed = true;
    const stopped = sCtx?.rollingWindow ?? preparing?.rollingWindow;
    // Przed odroczeniem: przyjęcie wiadomości potrafi czekać na jej streszczenie, a Stop na przyjęcie.
    stopped?.cancelCompression?.();
    if (sendAdmission(stopped)?.deferStop(() => this.stop_generation(targetKey, reason))) {
        if (!targetTab || targetTab === activeTab) this.showTypingIndicator(t('chat.substrip.stopping'));
        return;
    }
    if (reason === 'stop') {
        // Żądania, które oddaje odpowiedź w całości, nie da się cofnąć: ukrywamy tylko wynik.
        if (sCtx?.chatModel?.answersAtOnce && usesAccount(sCtx.chatModel.providerId)) new Notice(t('chat.waiting.stopped'), 6000);
        const tab = selectedTab;
        stopSubTasksForOwners(this.plugin?.subTaskRegistry, {
            tabKeys: [...new Set([targetKey, tab ? _tabKey(tab) : ''].filter(Boolean))],
            agentNames: activeAgent ? [activeAgent] : [],
            owners: sCtx?.origin ? [sCtx.origin] : tab ? [{ agentName: tab.agentName, sessionPath: tab.sessionPath, sessionEpoch: tab.sessionEpoch ?? undefined }] : [],
        }, 'user');
    }

    if (sCtx) this._cleanupAskUser?.(sCtx.turnId);
    // Tura w locie ma uchwyt we wpisie mapy; tura w przygotowaniu (prompt się jeszcze buduje) -
    // w `_preparingTurns`. Bez tej drugiej gałęzi Stop kliknięty w oknie przygotowania trafiałby
    // w próżnię i tura ruszyłaby mimo niego.
    (sCtx?.abort || preparing?.abort)?.abort(reason);
    if (preparing && this._preparingTurns.get(targetKey) === preparing) this._preparingTurns.delete(targetKey);
    if (targetTab && targetTab !== activeTab) {
        if (stopped) returnQueue(this, stopped);
        sCtx?.watchdog?.disarm();
        this._releaseStreamCtx(targetKey, sCtx?.turnId);
        if (preparing) syncTabGenerating(this, preparing.tab, targetKey, preparing.rollingWindow);
        return;
    }
    // Po Stopie nie sięgamy sami po zaległe wyniki subów (patrz `_deliverSubTaskResult`) - to
    // była rola dawnej flagi widoku, dziś osobny, jawny bezpiecznik na czas do następnej tury.
    this._drainSuppressed = true;

    // Stop zatrzymuje TEŻ kolejkę. Bez tego `set_generating(false)` na końcu tej funkcji wysłałby ją
    // 100 ms po kliknięciu: user przerywałby WSZYSTKO, a ruszałaby pełna tura (przy autonomii `yolo` razem
    // z zapisami i delegacjami). Tekst wraca do pola, więc user widzi, co przerwał, i decyduje sam.
    if (stopped && stopped !== this.rollingWindow) returnQueue(this, stopped, this.rollingWindow);
    if (this.rollingWindow) returnQueue(this, this.rollingWindow);
    this._clearQueuedDrainTimer();
    // Watchdog tej tury nie może już wystrzelić po Stopie.
    sCtx?.watchdog?.disarm();

    // Przerwij XHR WŁAŚCIWEJ instancji modelu - równoległa tura (needsFreshModel) używa
    // świeżej instancji, której env.chatModel nie zna.
    if (sCtx?.abort?.signal) {
        // Native signal lets the loop cancel its own request exactly once.
    } else if (sCtx?.chatModel?.stopStream) {
        sCtx.chatModel.stopStream();
    } else if (this.env.chatModel?.stopStream) {
        this.env.chatModel.stopStream();
    }

    // Clean up streaming state (natychmiastowy feedback - pętla może jeszcze wisieć na przerwanym XHR;
    // finalizacja jest pominięta bo shouldAbort → stoppedBy='abort' albo catch łapie flagę).
    // Stop zatrzymuje strumień, ale NIE kasuje tego, co user już dostał - ostatnia zebrana
    // klatka jest domalowana przed wyzerowaniem wskaźników (żaden fragment odpowiedzi sprzed
    // kliknięcia nie ginie).
    if (!sCtx || sCtx.rollingWindow === this.rollingWindow) this._renderThrottle?.flush();
    this._releaseStreamCtx(targetKey, sCtx?.turnId);
    if (this.current_message_bubble) {
        this.current_message_bubble.classList.remove('streaming');
    }
    if (this._currentThinkingBlock) {
        finalizeThinkingBlock(this._currentThinkingBlock);
        this._currentThinkingBlock = null;
        // Zwinięcie synchroniczne zmienia wysokość - przerysuj łącznik (naprawa recenzji
        // niezależnej, ten sam powód co w `_chatBeforeContinue`/`handle_error`). Bez gałęzi
        // `isActiveTab` - ta funkcja sama jej nie liczy, a otaczający kod (flush/classList/
        // `_resetPaintTargets` niżej) jest tu już bezwarunkowy z tego samego powodu.
        this._scheduleConnectorRedraw();
    }
    this._resetPaintTargets();
    this.hideTypingIndicator();

    if (preparing) syncTabGenerating(this, preparing.tab, targetKey, preparing.rollingWindow);
    if (!sCtx && !preparing) this.set_generating(false);
    if (!requested) {
        for (const [key, ctx] of [...this._streamCtxMap.entries(), ...this._preparingTurns.entries()]) {
            if (ctx.tab === activeTab) this.stop_generation(key, reason);
        }
    }
}

/**
 * Zatrzymaj WSZYSTKO, co ten widok trzyma w locie - tury na zakładkach w tle też, plus suby
 * zlecone z tych zakładek.
 *
 * Po co: warunkowanie zatrzymania generowania samym polem `is_generating` byłoby błędne, bo
 * przełączenie zakładki nadpisuje je stanem zakładki DOCELOWEJ. Tura agenta z zakładki w tle
 * przeżywałaby więc zamknięcie panelu - bez flagi przerwania, bez watchdoga - i leciałaby do
 * końca budżetu iteracji, wykonując narzędzia i dopisując odpowiedź do pliku sesji z
 * zamkniętego widoku.
 *
 * Zamykamy PO WŁAŚCICIELACH TUR: każdy wpis `_streamCtxMap` dostaje ten sam Stop co guzik.
 * Watchdogów NIE rozbrajamy wcześniej - robi to `stop_generation` dla tury, którą właśnie ubija.
 *
 * @param reason - powód zapisywany na uchwycie tury (`'close'` z `onClose`)
 * @returns nazwy agentów, których tury zatrzymano
 */
export function stop_all_turns(this: ChatViewLike, reason = 'close'): string[] {
    leaveEdit(this);
    const runOwners = [...this._streamCtxMap.values()].flatMap(ctx => ctx.origin ? [ctx.origin] : []);
    // Kopia nazw PRZED pętlą - `stop_generation` kasuje wpisy z mapy w trakcie. Bierzemy też
    // tury W PRZYGOTOWANIU (prompt się buduje, wpisu w mapie jeszcze nie ma).
    const names = [...new Set([...this._streamCtxMap.keys(), ...this._preparingTurns.keys()])];
    // Zbieramy tożsamości przed stop_generation i czyszczeniem stanów. Zakładka może mieć samą
    // kolejkę, bez aktywnej tury ani wpisu w _streamCtxMap.
    const tabs = this.chatTabs || [];
    const tabKeys = [...new Set([...names, ...tabs.map((tab: ChatTab) => _tabKey(tab))].filter(Boolean))];
    const agentNames = [...new Set(tabs.map((tab: ChatTab) => tab.agentName).filter(Boolean))];

    // Kolejka wraca do pól swoich rozmów, a stamtąd zapisze ją `rememberUnsent`. Oddajemy ją PRZED
    // zatrzymaniem tur, żeby `set_generating(false)` nie wystrzelił jej w zamykany widok.
    // Sama pusta kolejka nie wystarcza - timer mógłby być JUŻ uzbrojony (tura skończyła się do
    // 100 ms przed zamknięciem), a wtedy budziłby się w zamkniętym widoku i odpalał pełną
    // turę: model, narzędzia, zapis do pliku sesji. Rozbrajamy go jawnie.
    this._clearQueuedDrainTimer();
    this._drainSuppressed = true;
    for (const window of new Set([this.rollingWindow, ...[...(this._agentStates?.values() ?? []),
        ...this._streamCtxMap.values(), ...this._preparingTurns.values()].map(state => state.rollingWindow)])) {
        if (!window) continue;
        returnQueue(this, window);
        // Kompresja po zakończonej turze nie ma już wpisu tury, a też wysyła płatne zapytania.
        window.cancelCompression?.();
    }

    for (const name of names) {
        try {
            this.stop_generation(name, reason);
        } catch (e) {
            log.warn('Chat', `Zatrzymanie tury [${name}] padło (zamykamy dalej): ${(e as Error)?.message || String(e)}`);
        }
    }

    const stopSubTasks = () => stopSubTasksForOwners(this.plugin?.subTaskRegistry, {
        tabKeys, agentNames,
        owners: [...runOwners, ...tabs.map(tab => ({ agentName: tab.agentName, sessionPath: tab.sessionPath, sessionEpoch: tab.sessionEpoch ?? undefined }))],
    }, reason === 'stop' ? 'user' : 'system');
    const admission = _waitForSendAdmissions.call(this);
    if (admission) void admission.then(stopSubTasks);
    else stopSubTasks();

    return names;
}

/** Kolejka nie zdąży już do tej rozmowy (archiwizacja, nowy chat, zamknięcie): wraca do jej pola. */
export function _returnQueuedMessages(this: ChatViewLike, conversation: RollingWindow): void {
    returnQueue(this, conversation);
}

/** Zatrzymane suby tej rozmowy: każdy domyka się sam, chwilę po turze, a jego praca ma jeszcze trafić do archiwum. */
function stoppedRunsSettled(view: ChatViewLike, conversation: RollingWindow): Promise<void> {
    const registry = view.plugin?.subTaskRegistry;
    const closing = () => !!registry?.list?.().some(task => {
        if (!task.stopRequested || task.status !== 'running' && task.status !== 'waiting') return false;
        const tab = matchTabForOrigin(view.chatTabs, task.origin, _tabKey);
        return !!tab && (tab.isActive ? view.rollingWindow : view._agentStates?.get(_tabKey(tab))?.rollingWindow) === conversation;
    });
    if (!closing()) return Promise.resolve();
    return new Promise(resolve => {
        const off = registry!.events.on('task:finished', () => { if (!closing()) { off(); resolve(); } });
    });
}

/** Tyle czekamy na zatrzymaną turę i jej suby. Zawieszone narzędzie nie może zablokować archiwizacji. */
const TURN_SETTLE_LIMIT_MS = 3000;

/**
 * Zatrzymaj wszystko, co ta rozmowa ma w locie, także przygotowania i auto-turę z wynikiem suba, i poczekaj,
 * aż zatrzymane tury i suby dopiszą swój fragment. Wykonywana komenda `/` zostaje, bo to ona o to prosi.
 */
export async function _stopConversationWork(this: ChatViewLike, conversation: RollingWindow): Promise<void> {
    conversation.cancelCompression();
    this._returnQueuedMessages(conversation);
    const work = [...this._streamCtxMap.entries(), ...[...this._preparingTurns.entries()].filter(([, turn]) => !turn.command)]
        .filter(([, turn]) => turn.rollingWindow === conversation);
    for (const key of new Set(work.map(([key]) => key))) this.stop_generation(key);
    await this._waitForSendAdmissions(conversation);
    let timer = 0;
    const limit = new Promise<void>(resolve => { timer = window.setTimeout(resolve, TURN_SETTLE_LIMIT_MS); });
    await Promise.race([Promise.all([...work.map(([, turn]) => turn.settled ?? Promise.resolve()), stoppedRunsSettled(this, conversation)]), limit]);
    window.clearTimeout(timer);
}

/**
 * Podłącz czat jako DOSTAWCĘ wyników subów odpalonych w tle i odbierz to, co już czeka.
 * Wołane z `ChatView.onOpen` PO odtworzeniu sesji - wcześniej nie byłoby do czego dopasować
 * originu (zakładki jeszcze nie istnieją).
 *
 * ⚠️ Notifier trzyma JEDNEGO dostawcę. Przy dwóch otwartych widokach czatu wygrywa ten
 * otwarty jako ostatni, a jego zamknięcie odpina dostarczanie dla obu (`setDeliverer(null)`).
 * Wyniki nie giną - zostają w kolejce do następnego otwarcia czatu.
 */
export function _wireSubTaskDeliverer(this: ChatViewLike) {
    const notifier = this.plugin?.subTaskNotifier;
    if (!notifier?.setDeliverer) return;
    notifier.setDeliverer((task: SubTask) => this._deliverSubTaskResult(task));
    notifier.setNoticeDeliverer((notice) => notice.kind === 'result'
        ? this._deliverSubTaskResult(notice.task)
        : _deliverSubTaskQuestion.call(this, notice.question));
    // `setDeliverer` świadomie NIC nie dostarcza - moment wybiera wołacz. Teraz.
    this._drainSubTasks();
}

function isQuestionOwnerCurrent(view: ChatViewLike, question: Pick<ParentQuestion, 'owner'>): boolean {
    const owner = freezeTurnOwner(view);
    return owner.agentName === question.owner.agentName && owner.sessionPath === question.owner.sessionPath
        && owner.sessionEpoch === question.owner.sessionEpoch;
}

const consentNotices = new WeakMap<RollingWindow, Set<'result' | 'question'>>();

/**
 * Auto-tura wysłałaby lokalną rozmowę do chmury, a zgodę może dać tylko człowiek przy swojej wiadomości.
 * Dren ponawia dostawę wielokrotnie, więc mówimy o tym raz na rozmowę, aż zgoda zapadnie.
 */
function waitsForConsent(view: ChatViewLike, kind: 'result' | 'question', name: string): boolean {
    const window = view.rollingWindow;
    if (!pendingCloudConsent(view)) {
        consentNotices.delete(window);
        return false;
    }
    const told = consentNotices.get(window) ?? new Set();
    if (!told.has(kind)) {
        consentNotices.set(window, told.add(kind));
        new Notice(t(kind === 'result' ? 'chat.streaming.result_waits_consent' : 'chat.streaming.question_waits_consent', { name }), 10000);
    }
    return true;
}

export function _deliverSubTaskQuestion(this: ChatViewLike, question: ParentQuestion): boolean {
    const notifier = this.plugin?.subTaskNotifier;
    const registry = this.plugin?.subTaskRegistry;
    const task = registry?.getTask(question.taskId);
    const tab = matchTabForOrigin(this.chatTabs, question.owner, _tabKey);
    const limits = getLimits(this.env?.settings);
    const chain = evaluateAutoTurnChain(this._autoTurnChainCounts?.get(question.owner.agentName) || 0, limits.max_consecutive_auto_turns);
    if (!notifier || this._questionAutoTurn?.kind === 'reserved' || !task?.background || !registry?.isQuestionOpen(question.taskId, question.id)
        || !evaluateSubTaskDelivery({ tab, isGenerating: this.is_generating,
            subTaskTurnPending: this._subTaskTurnPending, drainSuppressed: this._drainSuppressed,
            userStopped: task.userStopSeq !== undefined, chainAllowed: chain.allowed }).allowed
        || !tab || isTabClosing(tab) || this._preparingTurns?.has(_tabKey(tab)) || !this.rollingWindow
        || goneAgentName(this) || isArchiving(this.rollingWindow) || refusedDeliveries.has(this.rollingWindow) || waitsForConsent(this, 'question', task.name)) return false;
    const token = {};
    const chainGeneration = this._autoTurnChainGenerations?.get(question.owner.agentName) ?? 0;
    const window = this.rollingWindow;
    const owner = freezeTurnOwner(this);
    if (owner.tab !== tab || owner.rollingWindow !== window || owner.agentName !== question.owner.agentName
        || owner.sessionPath !== question.owner.sessionPath || owner.sessionEpoch !== question.owner.sessionEpoch) return false;
    this._questionAutoTurn = { kind: 'reserved', token, owner: question.owner };
    this._subTaskTurnPending = true;
    const abort = createTurnAbort();
    const key = _tabKey(tab);
    this._preparingTurns?.set(key, { tab, rollingWindow: window, abort });
    void Promise.resolve().then(async () => {
        const [claim] = notifier.claimNotices(notice => notice.kind === 'question' && notice.question.id === question.id);
        if (!claim) return;
        try {
            const { text, meta } = buildSubTaskQuestionDelivery(question);
            if (!abort.isAborted()) await this.send_message({ injectedText: text, meta, deliveryMessageId: `sub-question:${question.id}`,
                questionDelivery: { question, token, claim, window, tab, owner, abort }, onAccepted: () => {
                    this._autoTurnChainCounts ??= new Map();
                    if ((this._autoTurnChainGenerations?.get(owner.agentName) ?? 0) === chainGeneration) {
                        this._autoTurnChainCounts.set(owner.agentName, (this._autoTurnChainCounts.get(owner.agentName) ?? 0) + 1);
                    }
                } });
        } finally {
            claim.release();
        }
    }).catch((e: unknown) => log.warn('Chat', `Dostarczenie pytania suba padło: ${(e as Error)?.message || String(e)}`))
        .finally(() => {
            if (this._preparingTurns?.get(key)?.abort === abort) this._preparingTurns.delete(key);
            if (this._questionAutoTurn?.kind === 'reserved' && this._questionAutoTurn.token === token) {
                this._questionAutoTurn = { kind: 'idle' };
                this._subTaskTurnPending = false;
            }
        });
    return false;
}

/** Ponów próbę dostarczenia zaległych wyników. Nigdy nie rzuca (powiadomienia nie wywracają czatu). */
export function _drainSubTasks(this: ChatViewLike) {
    try {
        this.plugin?.subTaskNotifier?.drain?.();
    } catch (e) {
        log.warn('Chat', `Drain wyników subów padł (nieszkodliwie): ${(e as Error)?.message || String(e)}`);
    }
}

/**
 * Dostawca wyniku suba z tła. Kontrakt notifiera: `true` = skonsumowane (wypada z kolejki),
 * `false` = zostaw na później (ponowi `drain`).
 *
 * Bramki liczy czysta `evaluateSubTaskDelivery` (`subTaskDelivery.ts` - ma testy obu stron
 * każdej gałęzi). Tu zostaje tylko wykonanie werdyktu. Kolejność:
 *   1. brak zakładki adresata → `false` (agent nieotwarty - wynik czeka);
 *   2. zakładka NIEAKTYWNA → `false` (auto-tura w tle byłaby robotą za plecami usera;
 *      dowiezie ją `drain` przy przełączeniu zakładki);
 *   3. trwa tura (własna albo już wstrzyknięta) → `false` (dowiezie `drain` po finalizacji);
 *   4. po Stopie / watchdogu (`_drainSuppressed`) → `false`;
 *   5. sufit łańcucha auto-tur po subach → `false` + `Notice`.
 * Dopiero zakładka aktywna i bezczynna dostaje AUTO-TURĘ z treścią powiadomienia.
 *
 * Poza bramką (i celowo PRZED nią) zostaje jedno pytanie: zadanie bez `id` odpada od razu,
 * bo to ono chroni wyliczenie adresu zwrotnego niżej przed wywrotką na pustym zadaniu.
 */
export function _deliverSubTaskResult(this: ChatViewLike, task: SubTask) {
    try {
        if (!task?.id) return false;

        const origin = {
            ...(task.origin || {}),
            // Bez adresu zwrotnego (zlecenie spoza czatu) zostaje właściciel biegu.
            agentName: task.origin?.agentName || task.agentName,
        };
        const tab = matchTabForOrigin(this.chatTabs, origin, _tabKey, (item) => item.sessionPath, (item) => item.sessionEpoch);
        if (isTabClosing(tab)) return false;

        // Sufit ŁAŃCUCHA auto-tur po subach z rzędu. Bez tego agent w auto-turze może zlecić
        // kolejnego suba, jego wynik znów odpala auto-turę - i tak w kółko (`max_delegation_depth`
        // NIE chroni: auto-tura to nowa tura agenta GŁÓWNEGO,
        // głębokość delegacji liczy się od zera). Licznik żyje per agent (ten sam klucz co
        // `_streamCtxMap`), zerowany w `send_message` prawdziwą wiadomością człowieka.
        // Jedno wywołanie `getLimits` na doręczenie - czytany niżej też dla `subagent_result_max_chars`.
        // Sam odczyt licznika NIE zakłada mapy (`?.get`) - mapa powstaje dopiero przy zapisie,
        // czyli tylko na ścieżce, która naprawdę startuje auto-turę.
        const limits = getLimits(this.env?.settings);
        const chain = evaluateAutoTurnChain(this._autoTurnChainCounts?.get(tab?.agentName as string) || 0, limits.max_consecutive_auto_turns);

        // KOMPLET bramek dostarczenia liczy czysta `evaluateSubTaskDelivery` (`subTaskDelivery.ts`)
        // - zakładka → aktywność → trwająca tura → Stop → sufit łańcucha. Tutaj zostaje wyłącznie
        // wykonanie werdyktu, bo `chat_streaming.ts` wisi na `obsidian` i w AVA nie wstaje: gdyby
        // decyzje siedziały w tym pliku, pilnowałby ich wyłącznie regex po tekście źródła, który
        // nie odróżnia `if (x) return false;` od `if (x) { }`.
        // Bramka „po Stopie nie startujemy tury sami" jest tam czwarta w kolejności i stoi TUTAJ,
        // a nie tylko w `set_generating`, bo to jedyne wspólne wąskie gardło dostarczania:
        // `SubTaskNotifier._onFinished` woła dostawcę WPROST na `task:finished`, a `_switchTab`
        // drenuje w kroku 11.
        // Fail-soft na całej linii: KAŻDA odmowa zwraca `false`, więc wynik nie ginie - zostaje
        // w kolejce notifiera do najbliższego `drain()` po następnej turze usera.
        const delivery = evaluateSubTaskDelivery({
            tab,
            isGenerating: this.is_generating,
            subTaskTurnPending: this._subTaskTurnPending,
            drainSuppressed: this._drainSuppressed,
            userStopped: task.userStopSeq !== undefined,
            chainAllowed: chain.allowed,
        });
        if (!delivery.allowed) {
            if (delivery.reason === 'chain_limit') {
                log.warn('Chat', `[${tab!.agentName}] limit łańcucha auto-tur po subach (${limits.max_consecutive_auto_turns}) osiągnięty - wynik ${task.id} zostaje w kolejce do tury usera`);
                // Cisza wobec usera byłaby myląca - z jego perspektywy rozmowa po prostu przestała
                // reagować. Zdarzenie z definicji rzadkie (trzeba max_consecutive_auto_turns auto-tur
                // z rzędu), więc jeden Notice na zaparkowanie nie spamuje (aktywność zakładki jest
                // wcześniejszą bramką - user naprawdę na to patrzy).
                new Notice(t('chat.streaming.auto_turn_chain_limit'), 8000);
            }
            return false;
        }
        if (goneAgentName(this) || isArchiving(this.rollingWindow) || refusedDeliveries.has(this.rollingWindow) || waitsForConsent(this, 'result', task.name)) return false;
        const owner = freezeTurnOwner(this);
        const window = this.rollingWindow;
        const chainGeneration = this._autoTurnChainGenerations?.get(owner.agentName) ?? 0;
        const { text, meta } = buildSubTaskResultDelivery(task, this.plugin?.subTaskRegistry, limits.subagent_result_max_chars);
        // Reserve synchronously, claim after notifier leaves its delivering stack. Scheduling
        // is not acceptance: only a durable write and adoption by the captured window acknowledge it.
        if (!tab || this._preparingTurns?.has(_tabKey(tab))) return false;
        const key = _tabKey(tab);
        const abort = createTurnAbort();
        const reservation: ResultReservation = { owner, abort, key, started: false };
        resultReservations.set(this, reservation);
        this._preparingTurns?.set(key, { tab, rollingWindow: window, abort });
        this._subTaskTurnPending = true;
        void Promise.resolve().then(async () => {
            const notifier = this.plugin?.subTaskNotifier;
            const [claim] = notifier?.claimPending(candidate => candidate.id === task.id) ?? [];
            if (notifier && !claim) return;
            let accepted = false;
            try {
                if (abort.isAborted() || isTabClosing(tab) || this.is_generating || this._drainSuppressed || !tab?.isActive
                    || this.rollingWindow !== window || !isFrozenTurnOwnerCurrent(this, owner)) return;
                await this.send_message({ injectedText: text, meta, deliveryMessageId: `sub-result:${task.id}`, resultDelivery: { taskId: task.id, owner, abort, key, reservation }, onAccepted: () => {
                    accepted = true;
                    claim?.ack();
                    this._renderSubTaskStrip?.();
                    countFinishedRun(owner.tokenTracker, task);
                    if (!this._autoTurnChainCounts) this._autoTurnChainCounts = new Map();
                    if ((this._autoTurnChainGenerations?.get(tab.agentName) ?? 0) === chainGeneration) {
                        this._autoTurnChainCounts.set(tab.agentName, (this._autoTurnChainCounts.get(tab.agentName) ?? 0) + 1);
                    }
                } });
            } finally {
                if (!accepted) claim?.release();
            }
        }).catch((e: unknown) => log.warn('Chat', `Auto-tura po subie padła: ${(e as Error)?.message || String(e)}`))
            .finally(() => {
                if (this._preparingTurns?.get(key)?.abort === abort) this._preparingTurns.delete(key);
                if (resultReservations.get(this) !== reservation) return;
                resultReservations.delete(this);
                if (this._questionAutoTurn?.kind !== 'reserved') this._subTaskTurnPending = false;
                if (!abort.isAborted() && ownerViewIsActive(this, owner) && !this.is_generating
                    && queuedMessages(window).length > 0 && !hasTabWork(this, tab)) this.set_generating(false);
            });
        return false;
    } catch (e) {
        log.warn('Chat', `Dostarczenie wyniku suba padło (zostaje w kolejce): ${(e as Error)?.message || String(e)}`);
        return false;
    }
}

export function set_generating(this: ChatViewLike, is_generating: boolean) {
    this.is_generating = is_generating;
    // Przełączenie zakładki też idzie tędy, więc pasek zawsze mówi o rozmowie, która jest na wierzchu.
    refreshQueueBar(this);

    if (is_generating) {
        // Nowa tura ruszyła - bezpiecznik „po Stopie nie drenujemy" wygasa. Nie może wygasać
        // przy okazji zerowania `_abortedStream` w `send_message` - to gasiłoby też przerwanie
        // wciąż biegnącej tury (patrz `turn.abort` wyżej).
        this._drainSuppressed = false;
        this.send_button.addClass('hidden');
        this.stop_button.removeClass('hidden');
        // Input stays ENABLED - user can queue a message while agent works
        this.input_area.placeholder = t('chat.streaming.write_while_generating');
    } else {
        this.send_button.removeClass('hidden');
        this.stop_button.addClass('hidden');
        this.input_area.placeholder = idlePlaceholder();
        // Koniec odpowiedzi nie zabiera fokusu komuś, kto właśnie wybiera coś w okienku. Na telefonie fokus to klawiatura,
        // a ta ma się otwierać tylko od stuknięcia w pole i od wstawienia czegoś do niego.
        if (!this._popover && !Platform.isPhone) this.input_area.focus();
        // Model zmieniony w trakcie odpowiedzi obowiązuje od teraz, więc kreska staje pod nią.
        this._refreshComposer?.();

        if (queuedMessages(this.rollingWindow).length) {
            scheduleQueueDrain(this);
        } else if (!this._drainSuppressed) {
            // Wiadomość USERA ma pierwszeństwo - po wyniki subów z tła sięgamy dopiero,
            // gdy nikt nie czeka w kolejce. `setTimeout` tym samym wzorem co wyżej: pozwala
            // rozwinąć się stosowi bieżącej tury (drain woła send_message re-entrantnie).
            //
            // ⚠️ NIE po przerwaniu (`_drainSuppressed`): ręczny Stop i watchdog też przechodzą
            // tędy, a „nacisnąłem Stop i po 100 ms samo zaczęło gadać" byłoby złamaniem
            // obietnicy tego guzika (przy watchdogu doszłaby jeszcze tura w martwy serwer).
            // Wynik NIE ginie - czeka w kolejce do końca następnej tury albo do przełączenia
            // zakładki; flagę czyści pierwsza wiadomość usera.
            window.setTimeout(() => this._drainSubTasks(), 100);
        }
    }
}

/** Po turze: następna paczka z kolejki rozmowy, która jest na wierzchu. Timer pozwala rozwinąć się stosowi tury. */
function scheduleQueueDrain(view: ChatViewLike): void {
    view._clearQueuedDrainTimer();
    view._queuedDrainTimer = window.setTimeout(() => {
        view._queuedDrainTimer = null;
        // Zakładka weszła na wierzch tylko po to, żeby się zamknąć (`_closeTab`).
        if (isTabClosing(view.chatTabs.find((tab: ChatTab) => tab.isActive))) return;
        // W ciągu 100 ms mogła ruszyć inna tura; jej koniec zaplanuje dren od nowa.
        if (view.is_generating || hasActiveResultReservation(view) || goneAgentName(view) || isArchiving(view.rollingWindow)) return;
        const queued = nextQueued(view, view.rollingWindow);
        if (!queued) return;
        log.info('Chat', `Wysyłam z kolejki (${queued.entries.length}, ${queued.meta.origin}): "${queued.text.slice(0, 60)}..."`);
        void view.send_message({ meta: queued.meta, queued });
    }, 100);
}

function refreshQueueBar(view: ChatViewLike): void {
    view._unsent?.note();
    if (queuedMessages(view.rollingWindow).length) view._showQueuedIndicator?.();
    else view._hideQueuedIndicator?.();
}

/** Pasek kolejki rozmowy, która jest na wierzchu: każda wiadomość osobno, z krzyżykiem. */
export function _showQueuedIndicator(this: ChatViewLike) {
    this._hideQueuedIndicator();
    const bar = createDiv();
    bar.className = 'cs-queue';
    for (const entry of queuedMessages(this.rollingWindow)) renderQueuedEntry(this, bar, entry);
    // Stałe miejsce, niezależne od trybu slotu paska dolnego (pole vs lista todo):
    // bezpośrednio NAD paskiem chipów (_chipBar), w panelu inputu. `_chipBar` (i jego rodzic,
    // `bottomPanel`) nigdy nie dostają `is-hidden` z `_applyBottomBarMode` - w przeciwieństwie
    // do `_inputRow`/`_todoPanelBar`, których jeden jest zawsze schowany
    // (gotcha: modules/chat/CLAUDE.md, "Pasek dolny: input vs todo").
    this._chipBar.parentElement?.insertBefore(bar, this._chipBar);
    this._queuedIndicatorEl = bar;
}

function renderQueuedEntry(view: ChatViewLike, bar: HTMLElement, entry: QueuedChatMessage): void {
    const row = bar.createDiv({ cls: 'cs-queued-indicator' });
    // The i18n value is plain text with a {{text}} placeholder - the user's message
    // must land in a text node, never in markup.
    const preview = entry.text.length > 50 ? entry.text.slice(0, 50) + '...' : entry.text;
    row.createSpan({ cls: 'cs-queued-indicator__icon', text: '⏳' });
    row.createSpan({ cls: 'cs-queued-indicator__text', text: t('chat.streaming.queued_indicator', { text: preview }) });
    if (entry.attachments.length) row.createSpan({ cls: 'cs-queued-indicator__files', text: `📎 ${entry.attachments.length}` });
    const label = t('chat.streaming.queued_remove', { text: preview });
    const remove = row.createEl('button', { cls: 'cs-queued-indicator__remove', text: '✕', attr: { type: 'button', 'aria-label': label, title: label } });
    const window = view.rollingWindow;
    remove.addEventListener('click', () => {
        dropQueuedMessages(window, [entry]);
        // Usunięte przez pomyłkę da się jeszcze oddać strzałką w górę. Tekst wtyczki nie: wróciłby jako tekst człowieka.
        if (entry.meta.origin === 'human') rememberInput(view, [entry.text]);
        refreshQueueBar(view);
        // Na telefonie fokus w polu otwiera klawiaturę.
        if (!Platform.isPhone) view.input_area?.focus();
    });
}

export function _hideQueuedIndicator(this: ChatViewLike) {
    if (this._queuedIndicatorEl) {
        this._queuedIndicatorEl.remove();
        this._queuedIndicatorEl = null;
    }
}

/** Wait only for admissions already in their durable section. */
export function _waitForSendAdmissions(this: ChatViewLike, window?: RollingWindow): Promise<void> | undefined {
    const windows = window ? [window] : [...(this._preparingTurns?.values() ?? []), ...(this._streamCtxMap?.values() ?? [])].map(ctx => ctx.rollingWindow);
    const pending = windows.flatMap(rw => { const admission = sendAdmission(rw); return admission ? [admission.done] : []; });
    return pending.length ? Promise.all(pending).then(() => {}) : undefined;
}
