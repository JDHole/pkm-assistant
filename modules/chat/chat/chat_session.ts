import { captureSessionLifecycle, requestSessionLifecycle, serializeSessionLifecycle, selectSessionLifecycle } from './sessionLifecycle.js';
import type { SessionLifecycleOwner } from './sessionLifecycle.js';
import { sendAdmission } from './sendAdmission.js';
import { archiveSettled } from '../archiveLock.js';
import type { FrozenTurnOwner } from './turnOwner.js';
import { cancelMessageEdit } from './messageEdit.js';
import { hasUnsentText, moveDraft, restoreSendDraft, unparkAll, unparkDraft } from './sendDraft.js';
import { areTabsRestored, rememberedLayout, restoreTabLayout } from './openTabs.js';
/**
 * Session management — save, load, consolidate, rolling window creation.
 * Methods mixed into ChatView.prototype.
 */
import { Notice, Platform } from 'obsidian';
import { renderPhoneHistory } from './phoneHistoryScroll.js';
import { holdHistoryPlace } from './historyPlace.js';
import { RollingWindow } from './RollingWindow.js';
import { isOnAccount } from '../accountCost.js';
import { CostLog, IdleScheduler, conversationTurns, normalizeUsage, sessionMessageId, ForeignSessionError, sessionRemovalContext } from '../../memory/index.js';
import type { ConversationTurn, SessionContextSummary, SessionRemovalContext, StreamChatModelLike } from '../../memory/index.js';
import { defaultCompressionPrompt } from './compressionPrompt.js';
import { sessionSummaryParts, summarizeConversation } from './sessionSummary.js';
import { safeErrorText } from './safeErrorText.js';
import { conversationFile } from './conversationFile.js';
import { endSaveFailures, reportLostFile, reportSaveFailure } from './saveFailure.js';
import { knownModelContextTokens } from '../modelContextTokens.js';
import { forgetStoredChoice, loadStoredChoice } from '../modelChoiceStore.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';
import { forgetClosedTab, isClosedTab } from '../closedTabs.js';
import { takeUnreportedEmptySessions } from '../emptySessions.js';
import { runSaveSessionFlow } from '../slash-commands/save_session.js';
import { DiscardSessionPrompt, SessionCloseModal } from '../SessionCloseModal.js';
import { OpenSessionModal } from '../OpenSessionModal.js';
import { isSessionViewAlive, promptSessionDecision } from '../sessionViewLifecycle.js';
// Jedyny publiczny akt sprzątania pliku todo (`modules/tools`, publiczne drzwi) - patrz
// `handleNewSession`, gałąź `discard` (BUG C3).
import { retireTodoFile } from '../../tools/index.js';
import { log } from '../../../core/utils/Logger.js';
import { t, tm, getDateLocale } from '../../../core/i18n/index.js';
import { TokenTracker, probeFile, resolveWorkPrompt } from '../../../core/index.js';
import { getLimits } from '../../../config/limits.js';
import {
    buildOwnerWindowOptions,
    isFrozenTurnOwnerCurrent, publishTurnSessionIdentity, resolveOwnerAgentName,
    resolveOwnerMemory,
} from './turnOwner.js';
// `_agentStates` MUSI być kluczowana dokładnie tym, co liczy `_switchTab` - inaczej wynik
// suba / cleanup tury trafia do złej zakładki. `_tabKey` jest eksportowany DOKŁADNIE po to,
// żeby nie było czwartego miejsca przepisującego
// `sessionId || sessionPath || sessionName || agentName` ręcznie.
import { _freeTabId, _releaseTabKey, _tabKey } from './chat_tabs.js';
import { conversationName } from './tabTitle.js';
import { refuseWithoutAgent } from './agentChanges.js';
import { normalizeRestoredTranscript } from './restoredTranscript.js';
import { backgroundRunIds, requeueUndelivered } from '../undeliveredResults.js';
// Receiver mixina = ZŁOŻONY widok (`ChatViewLike`: klasa + osiem paczek mixinów).
import type { ChatViewLike } from './chatViewShape.js';
import type { AgentMemory } from '../../memory/index.js';
import type { ActiveSessionEventInput, ActiveSessionInfo } from '../../memory/index.js';

/**
 * Sesja odtworzona z dysku. Gałąź główna dostaje pełny wpis `ActiveSessionInfo`, gałąź
 * ratunkowa (`restoreActiveSession`) składa minimalny — stąd wszystko poza ścieżką opcjonalne.
 */
interface RestoredSession {
    agentName: string;
    session: { path: string; name?: string; label?: string; mtime?: number; epoch?: string | null };
    rollingWindow: RollingWindow;
    tokenTracker: TokenTracker;
    sessionEpoch: string | null;
}

/** Co ile pytamy, czy pliki agentów nadal są. */
const AGENT_CHECK_MS = 15_000;

const removalContexts = new WeakMap<RollingWindow, SessionRemovalContext>();
/**
 * Okno rozmowy odczytanej z pliku: ślad dla usunięć i brak przekazania, bo to nie jest nowa rozmowa.
 *
 * @param ownFile - okno dalej pisze do TEGO pliku; `false` = stara treść wczytana do rozmowy z innym plikiem
 */
function bindSavedConversation(window: RollingWindow, parsed: object, ownFile = true): void {
    window.previousHandoff = null;
    if (ownFile && 'messages' in parsed && Array.isArray(parsed.messages)) conversationFile(window).noteSaved((parsed.messages as object[]).map(sessionMessageId));
    const context = sessionRemovalContext(parsed);
    if (context) removalContexts.set(window, context);
    // Przed wczytaniem wiadomości: długa rozmowa streszcza się już w jego trakcie.
    for (const { writtenBy } of 'messages' in parsed && Array.isArray(parsed.messages) ? parsed.messages as RestoredMessage[] : []) {
        if (writtenBy) window.noteAuthor(writtenBy);
    }
    window.lastAuthor = undefined;
}

/** Wybór modelu tej rozmowy z pamięci urządzenia, zanim wiadomości odtworzą okno. */
function restoreModelChoice(view: ChatViewLike, window: RollingWindow, path: string, parsed: { metadata: { epoch?: unknown } }): void {
    const { epoch } = parsed.metadata;
    window.setModelChoice(loadStoredChoice(view.app, { path, epoch: typeof epoch === 'string' ? epoch : null }));
}

/**
 * Initialize session manager — auto-save timer + restore last active session.
 * Memory v3 drops the v2 draft recovery flow: sessions live in active/ and archive/ only.
 */
export async function initSessionManager(this: ChatViewLike) {
    // Jedyny zapis przy zamykaniu okna. Po nim Obsidian już na nic nie czeka, więc `beforeunload` nie pisze plików.
    this.registerEvent(this.app.workspace.on('quit', tasks => {
        this.stop_all_turns('close');
        this._unsent?.remember();
        tasks.addPromise((async () => {
            await this._waitForSendAdmissions?.();
            this._unsent?.remember();
            await this.handleSaveSession();
        })());
    }));
    // registerInterval ties the timer to the view lifecycle (Component clears it on unload),
    // same as the idle tick below — no manual field, no clearInterval in onClose.
    const autoSaveInterval = this.env?.settings?.pkmAssistant?.autoSaveInterval;
    if (autoSaveInterval && autoSaveInterval > 0) {
        this.registerInterval(window.setInterval(() => {
            if (this.rollingWindow?.messages?.length > 0 || this.rollingWindow?.removedMessageIds?.length > 0 || this.rollingWindow?.removedMessageRanges?.length > 0) {
                void this.handleSaveSession();
            }
        }, autoSaveInterval * 60 * 1000));
    }

    // Idle consolidation. Every 60s, if the session has been idle past the threshold AND has
    // new entries since the last idle save, run a lightweight handleSaveSession (mechanical
    // transcript save, no background LLM). registerInterval ties it to the view lifecycle so
    // it clears on unload.
    this._idleScheduler = new IdleScheduler({ minNewEntries: 2 });
    this._lastIdleSaveMsgCount = 0;
    this.registerInterval(window.setInterval(() => { void this._idleTick(); }, 60 * 1000));
    // Agent usunięty na innym urządzeniu: Obsidian nie zgłasza zmian w ukrytym folderze.
    this.registerInterval(window.setInterval(() => { void this.plugin?.agentManager?.checkAgentFiles?.(); }, AGENT_CHECK_MS));

    await this._restoreActiveSession();
    await unparkAll(this);
    await restoreTabLayout(this, tab => {
        const window = tab.isActive ? this.rollingWindow : this._agentStates.get(_tabKey(tab))?.rollingWindow;
        return !tab.sessionPath && !!window && !window.messages.length && !hasUnsentText(this, window);
    });
}

/** Zakładki sprzed zamknięcia już stoją. Do tej chwili na wierzchu jest zakładka startowa domyślnego agenta. */
export function _tabsRestored(this: ChatViewLike): boolean {
    return areTabsRestored(this);
}

/**
 * One idle check. Live-reads idleConsolidationMinutes (default 20, 0=off) so a Settings
 * change takes effect without reloading the view. Best-effort — never throws upward.
 */
export async function _idleTick(this: ChatViewLike) {
    try {
        if (!this._idleScheduler) return;
        const idleMinutes = this.env?.settings?.pkmAssistant?.idleConsolidationMinutes ?? 20;
        this._idleScheduler.idleMinutes = Number(idleMinutes) || 0;
        const msgCount = this.rollingWindow?.messages?.length || 0;
        const newEntries = msgCount - (this._lastIdleSaveMsgCount || 0);
        const fire = this._idleScheduler.shouldFire({
            nowMs: Date.now(),
            lastActivityMs: this.lastMessageTimestamp || null,
            newEntries
        });
        if (!fire) return;
        this._lastIdleSaveMsgCount = msgCount;
        await this.handleSaveSession();
        log.info('Chat', `Idle consolidation: saved session after ${this._idleScheduler.idleMinutes} min idle (${newEntries} new entries)`);
    } catch (e) {
        log.warn('Chat', `Idle tick failed (non-fatal): ${(e as Error)?.message || String(e)}`);
    }
}

/**
 * Memory v3: if .state.json lists an active session that loadActiveSession could not parse into
 * messages (empty/corrupted/stale), drop the pointer from state so it stops surfacing in restore
 * and /save session. The session FILE is never deleted — user can recover it manually from
 * sessions/active/ if needed.
 *
 * Earlier implementation deleted the file too. That destroyed a real session in Smoke 01 retake
 * because the parser is one corner case away from returning 0 even on a populated file. Never
 * again. State-only pruning is the safe contract.
 * @private
 */
async function _pruneEmptyActiveSessionFromState(agentMemory: AgentMemory, session: ActiveSessionInfo) {
    try {
        if (session.conflict || session.ownership === 'foreign' || session.ownership === 'ambiguous') return;
        if (agentMemory.deviceId) {
            const fresh = await agentMemory.loadActiveSession(session.path);
            if (fresh.ownership !== 'mine' && fresh.ownership !== 'unowned') return;
            if (fresh.conflict || fresh.messages.length || fresh.subTaskHistory?.length) return;
        }
        const path = session?.path;
        const name = session?.name || (path ? path.split('/').pop() : null);
        if (!name) return;

        if (agentMemory.stateManager?.removeActiveSession) {
            try { await agentMemory.stateManager.removeActiveSession(name); } catch { /* best-effort */ }
        }
        if (agentMemory.activeSessionPath === path) {
            agentMemory.activeSessionPath = null;
            await agentMemory._persistActiveSession?.();
        }
    } catch (e) {
        log.warn('Chat', `Prune empty active session pointer failed (non-fatal): ${(e as Error).message}`);
    }
}

/**
 * Wyrzuć starą sesję przy starcie nowej rozmowy (gałąź „wyrzuć").
 *
 * Plik nie może zostać w `sessions/active/` z wpisem w `.state.json` - porzucona rozmowa
 * wracałaby przy restarcie jako żywa zakładka. `AgentMemory.discardActiveSession` przenosi
 * go do kosza i wypisuje z ewidencji.
 *
 * `false` = rozmowa NIE została wyrzucona (user już o tym wie z Notice), więc wołacz nie
 * ma prawa resetować rozmowy ani sprzątać jej danych. `ForeignSessionError` leci dalej.
 * @private
 */
async function _retireActiveSession(agentMemory: AgentMemory | null | undefined, path: string): Promise<boolean> {
    try {
        if (!agentMemory?.discardActiveSession) return true;
        const outcome = await agentMemory.discardActiveSession(path);
        if (outcome !== 'failed') {
            if (outcome !== 'nothing') log.info('Chat', `Old session discarded (${outcome}): ${path}`);
            return true;
        }
    } catch (e) {
        if (e instanceof ForeignSessionError) throw e;
        log.warn('Chat', `Discarding old session failed: ${(e as Error)?.message || String(e)}`);
    }
    new Notice(t('chat.session.discard_failed'), 6000);
    return false;
}

/**
 * Skasuj plik jednorazowego todo sesji, która właśnie poszła do kosza (BUG C3,
 * drugi ogon). Sam plik `sessions/active/*.md` idzie do kosza przez
 * `_retireActiveSession` - `.pkm-assistant/artifacts/todo/<agent>-<sessionId>.md` żyje w
 * OSOBNYM drzewie (adapter, nie Vault API) i tamten przenos go nie dotyka.
 *
 * `sessionId` jest liczony DOKŁADNIE tak, jak `TodoTool.resolveSessionId` liczy go dla
 * wywołań narzędzia w tej sesji (basename ścieżki bez `.md`) - inny wzór dawałby złą nazwę
 * pliku i sprzątanie trafiałoby w próżnię. Best-effort: brak agenta/ścieżki albo pad
 * kasowania nie mają prawa zablokować odrzucenia sesji - user już to potwierdził w modalu.
 */
async function _retireTodoFileFor(view: ChatViewLike, agentName: string | undefined, sessionPath: string): Promise<void> {
    try {
        const adapter = view.app?.vault?.adapter;
        const sessionId = sessionPath.split('/').pop()?.replace(/\.md$/i, '');
        if (!adapter || !agentName || !sessionId) return;
        await retireTodoFile(adapter, agentName, sessionId);
    } catch (e) {
        log.warn('Chat', `Retiring todo file failed (non-fatal): ${(e as Error)?.message || String(e)}`);
    }
}

/** Jedna wiadomość odzyskana z pliku sesji — kształt `AgentMemory.loadActiveSession()`. */
type RestoredMessage = Awaited<ReturnType<AgentMemory['loadActiveSession']>>['messages'][number];

/**
 * Metadata do przekazania `RollingWindow.addMessage` przy restore z dysku.
 *
 * Bez tego `_restoreActiveSession` wołał `addMessage(role, content)` BEZ trzeciego
 * argumentu — nawet gdy plik sesji (format v3, `activeSessionFormat.ts`) niósł
 * `tool_call_id`/`tool_calls`, restore je odrzucał. Kolejna tura widziała `tool`
 * bez `tool_call_id` i `sanitizeToolTranscript` (`modules/agent-loop`) kasował go jako
 * sierotę (log `drop orphan tool message (tool_call_id="undefined")`) — KAŻDY tool
 * result sprzed restartu Obsidiana znikał z okna. Klucze są dokładane TYLKO gdy obecne
 * (`ActiveSessionMessage.toolCallId`/`toolCalls` są opcjonalne — brak w pliku legacy/v1/v2).
 */
function _restoredMessageMeta(msg: Omit<RestoredMessage, 'seq'>) {
    const meta: { sessionMessageId?: string; parentConversationText?: string; contextBlock?: string; timezoneOffset?: number; origin?: 'machine'; tool_call_id?: string; tool_calls?: NonNullable<RestoredMessage['toolCalls']>; writtenBy?: NonNullable<RestoredMessage['writtenBy']>; _subTaskResult?: { question: NonNullable<RestoredMessage['question']> } } = {};
    meta.sessionMessageId = sessionMessageId(msg);
    if (msg.parentConversationText !== undefined) meta.parentConversationText = msg.parentConversationText;
    if (msg.contextBlock) meta.contextBlock = msg.contextBlock;
    if (msg.timezoneOffset !== undefined) meta.timezoneOffset = msg.timezoneOffset;
    if (msg.origin === 'machine') meta.origin = 'machine';
    if (msg.toolCallId) meta.tool_call_id = msg.toolCallId;
    if (msg.toolCalls) meta.tool_calls = msg.toolCalls;
    if (msg.writtenBy) meta.writtenBy = msg.writtenBy;
    if (msg.question) meta._subTaskResult = { question: msg.question };
    return meta;
}

function _normalizeRestored<T extends { role: string; content: string; toolCallId?: string; toolCalls?: { id: string }[] }>(messages: T[]): T[] {
    const result = normalizeRestoredTranscript(messages);
    if (result.omitted) log.info('Chat', `Restore omitted ${result.omitted} incomplete tool entries`);
    return result.messages;
}

/**
 * Wiadomości z pliku do okna. Rozmowa skrócona przed zamknięciem wraca skrócona, z tym samym streszczeniem:
 * bez niego model dostałby znowu całość, a user płaciłby za drugie skracanie.
 *
 * @returns `false` = rozmowa zmieniła właściciela w trakcie i okna nie wolno użyć
 */
async function fillRestoredWindow(window: RollingWindow, parsed: { messages: RestoredMessage[] | Omit<RestoredMessage, 'seq'>[]; contextSummary?: SessionContextSummary }, current: () => boolean): Promise<boolean> {
    const covered = parsed.contextSummary?.covered ?? 0;
    const restored = (messages: typeof parsed.messages) => _normalizeRestored(messages as Omit<RestoredMessage, 'seq'>[]);
    const rest = restored(parsed.messages.slice(covered));
    // Niepełna para narzędzi z pliku nie trafia do modelu nigdy, więc nie przerywa zakresu następnego streszczenia.
    const shown = new Set(rest.map(sessionMessageId));
    conversationFile(window).noteReplaced((parsed.messages as object[]).filter(message => !shown.has(sessionMessageId(message))));
    if (parsed.contextSummary) {
        window.restoreSummary(parsed.contextSummary, restored(parsed.messages.slice(0, covered))
            .map(msg => ({ role: msg.role, content: msg.content, ..._restoredMessageMeta(msg) })));
    }
    for (const msg of rest) {
        await window.addMessage(msg.role, msg.content, _restoredMessageMeta(msg));
        if (!current()) return false;
    }
    return true;
}

/** Restoring an existing history twice keeps a history-only tab without reviving work. Finished results the lead never got go back to the queue. */
function restoreSubTaskHistory(view: ChatViewLike, parsed: Awaited<ReturnType<AgentMemory['loadActiveSession']>>, agentName: string, sessionPath: string): boolean {
    const registry = view.plugin?.subTaskRegistry;
    if (!registry) return false;
    const owner = { agentName, sessionPath, sessionEpoch: String(parsed.metadata.epoch ?? '') };
    const started = backgroundRunIds(parsed.messages);
    registry.importHistory(parsed.subTaskHistory ?? [], owner, started);
    requeueUndelivered(view.plugin, parsed, started);
    return registry.listThreads(owner).length > 0;
}

/** Restore the last active session from disk. */
export async function _restoreActiveSession(this: ChatViewLike, notify: (message: string) => void = message => { new Notice(message, 10000); }): Promise<void> {
    const notices: RestoreNotices = { paths: new Set(), empty: [], notify };
    if (!this.rollingWindow) return _restoreSessions.call(this, notices);
    const owner = captureSessionLifecycle(this);
    return requestSessionLifecycle(owner, 'restore', async () => {
        for (const key of new Set([...(this._preparingTurns?.keys() ?? []), ...(this._streamCtxMap?.keys() ?? [])])) this.stop_generation(key, 'restore');
        await serializeSessionLifecycle(owner, () => _restoreSessions.call(this, notices, owner));
    });
}

interface RestoreNotices {
    /** Konflikty, o których już powiedzieliśmy; odtwarzanie potrafi zacząć się od nowa. */
    paths: Set<string>;
    empty: { agentName: string; path: string }[];
    notify: (message: string) => void;
}

/** Jeden komunikat o wszystkich pustych plikach, o których user na tym urządzeniu jeszcze nie wie. */
function reportEmptySessions(view: ChatViewLike, { empty, notify }: Pick<RestoreNotices, 'empty' | 'notify'>): void {
    const fresh = takeUnreportedEmptySessions(view.app, empty.map(item => item.path));
    const names = empty.filter(item => fresh.includes(item.path)).map(item => conversationName(item.agentName, item.path));
    if (names.length) notify(t(names.length > 1 ? 'chat.session.empty_files' : 'chat.session.empty_file', { names: names.join('; ') }));
}

/** Pusty plik rozmowy: z kopii, jeśli jest. `null` = nie ma z czego; `elsewhere` = wróci sam, a user już wie skąd. */
async function recoverEmptySession(memory: AgentMemory, agentName: string, path: string, notify: RestoreNotices['notify']) {
    const madeAt = await memory.recoverEmptySession(path);
    if (madeAt === null) return null;
    if (madeAt === 'elsewhere') {
        notify(t('chat.session.empty_elsewhere', { name: conversationName(agentName, path) }));
        return madeAt;
    }
    notify(t('chat.session.empty_recovered', { name: conversationName(agentName, path), date: new Date(madeAt).toLocaleString(getDateLocale()) }));
    return memory.loadActiveSession(path);
}

async function _restoreSessions(this: ChatViewLike, notices: RestoreNotices, owner?: SessionLifecycleOwner): Promise<void> {
    const notifyConflict = (path: string, conflict?: 'unresolved') => {
        if (conflict && !notices.paths.has(path)) {
            notices.paths.add(path);
            notices.notify(t('chat.session.sync_conflict'));
        }
    };
    const current = () => !owner || owner.current();
    const pending = [...(this._preparingTurns?.values() ?? []), ...(this._streamCtxMap?.values() ?? [])];
    if (pending.length) {
        for (const key of new Set([...(this._preparingTurns?.keys() ?? []), ...(this._streamCtxMap?.keys() ?? [])])) this.stop_generation(key, 'restore');
        await this._waitForSendAdmissions?.();
        if (!current()) return;
    }
    try {
        const agentManager = this.plugin?.agentManager;
        if (!agentManager) return;

        const agents = agentManager.getAllAgents?.() || [];
        const activeAgentName = agentManager.getActiveAgent?.()?.name || 'Jaskier';
        const restored: RestoredSession[] = [];

        for (const agent of agents) {
            const agentName = agent?.name;
            if (!agentName) continue;
            const agentMemory = agentManager.getAgentMemory?.(agentName);
            if (!agentMemory?.listActiveSessions) continue;

            const sessions = await agentMemory.listActiveSessions();
            if (!current()) return;
            for (const session of sessions) {
                notifyConflict(session.path, session.conflict);
                if (session.ownership === 'foreign' || session.ownership === 'ambiguous') continue;
                let parsed = null;
                try {
                    parsed = await agentMemory.loadActiveSession(session);
                    if (!current()) return;
                } catch (e) {
                    log.warn('Chat', `Could not load active session ${session?.name}: ${(e as Error).message}`);
                }
                if (!current()) return;
                if (parsed?.empty) {
                    const recovered = await recoverEmptySession(agentMemory, agentName, session.path, notices.notify);
                    if (!current()) return;
                    if (recovered === 'elsewhere') continue;
                    parsed = recovered;
                    if (!parsed) notices.empty.push({ agentName, path: session.path });
                }
                if (parsed) notifyConflict(session.path, parsed.conflict);
                if (parsed && (parsed.ownership === 'foreign' || parsed.ownership === 'ambiguous')) continue;
                // Zakładka zamknięta na tym urządzeniu. Rozmowa zostaje aktywna i czeka w profilu agenta.
                if (parsed && isClosedTab(this.app, { path: session.path, epoch: epochOf(parsed) })) continue;
                const hasHistory = parsed && restoreSubTaskHistory(this, parsed, agentName, session.path);
                if (!parsed || (!parsed.messages.length && !hasHistory)) {
                    // Memory v3: do NOT delete the underlying file. We previously called
                    // _discardEmptyActiveSession here, which destroyed a real session for the user when
                    // the parser returned 0 messages. Only prune the .state.json pointer; the file
                    // stays on disk as a recovery anchor.
                    if (!parsed?.conflict) await _pruneEmptyActiveSessionFromState(agentMemory, session);
                    if (!current()) return;
                    continue;
                }

                const rollingWindow = this._createRollingWindow(agentName);
                bindSavedConversation(rollingWindow, parsed);
                restoreModelChoice(this, rollingWindow, session.path, parsed);
                if (!await fillRestoredWindow(rollingWindow, parsed, current)) return;

                restored.push({
                    agentName,
                    session: { ...session, epoch: typeof parsed.metadata.epoch === 'string' ? parsed.metadata.epoch : null },
                    rollingWindow,
                    tokenTracker: new TokenTracker(),
                    sessionEpoch: typeof parsed.metadata.epoch === 'string' ? parsed.metadata.epoch : null,
                });
            }
        }

        reportEmptySessions(this, notices);
        if (restored.length === 0) {
            const agentMemory = agentManager.getActiveMemory?.();
            const restoredPath = await agentMemory?.restoreActiveSession?.();
            if (!current()) return;
            if (!restoredPath) return;
            // `restoreActiveSession` zwraca ścieżkę pliku z `sessions/active/`, a ten jest
            // event-logiem. `loadSession` (parser transkryptu `## User`) wyciągnąłby z niego
            // ZERO wiadomości i restore po cichu by się nie odbył - dlatego czytamy tym samym
            // czytnikiem co gałąź główna wyżej (`loadActiveSession` → `parseActiveSession`,
            // rozumie format A, B i pliki MIESZANE).
            // `restoredPath` jest niepuste tylko wtedy, gdy `agentMemory` istnieje (linia wyżej).
            const parsed = await agentMemory!.loadActiveSession(restoredPath);
            if (!current()) return;
            notifyConflict(restoredPath, parsed.conflict);
            if (isClosedTab(this.app, { path: restoredPath, epoch: epochOf(parsed) })) {
                // Odczyt przestawił wskaźnik pamięci, a pusta zakładka pisałaby wtedy do zamkniętej rozmowy.
                agentMemory!.setActiveSessionIdentity?.(null, null);
                await agentMemory!._persistActiveSession?.();
                return;
            }
            if (parsed.ownership === 'foreign' || parsed.ownership === 'ambiguous') return;
            const hasHistory = restoreSubTaskHistory(this, parsed, activeAgentName, restoredPath);
            if (!parsed.messages.length && !hasHistory) return;

            const rollingWindow = this._createRollingWindow(activeAgentName);
            bindSavedConversation(rollingWindow, parsed);
            restoreModelChoice(this, rollingWindow, restoredPath, parsed);
            if (!await fillRestoredWindow(rollingWindow, parsed, current)) return;
            restored.push({
                agentName: activeAgentName,
                session: {
                    path: restoredPath,
                    name: restoredPath.split('/').pop(),
                    label: activeAgentName
                },
                rollingWindow,
                tokenTracker: new TokenTracker(),
                sessionEpoch: typeof parsed.metadata.epoch === 'string' ? parsed.metadata.epoch : null,
            });
        }

        restored.sort((a, b) => {
            const aActive = a.agentName === activeAgentName ? 1 : 0;
            const bActive = b.agentName === activeAgentName ? 1 : 0;
            if (aActive !== bActive) return bActive - aActive;
            return (b.session?.mtime || 0) - (a.session?.mtime || 0);
        });
        const layout = rememberedLayout(this);
        const tabOf = ({ agentName, session, sessionEpoch }: RestoredSession) => ({ agentName, sessionPath: session.path, sessionEpoch });
        const active = restored.find(item => layout.isTop(tabOf(item))) ?? restored[0];
        restored.splice(0, restored.length, ...layout.sort(restored, tabOf));

        // Restore zastępuje obiekty zakładek i okna. Najpierw przerwij tury, które
        // rozpoczęły się podczas odczytu, aby żadna nie straciła uchwytu Stopu.
        for (const key of new Set([...(this._streamCtxMap?.keys() || []), ...(this._preparingTurns?.keys() || [])])) {
            this.stop_generation(key, 'restore');
        }
        if ([...(this._preparingTurns?.values() ?? []), ...(this._streamCtxMap?.values() ?? [])]
            .some(ctx => sendAdmission(ctx.rollingWindow))) {
            await this._waitForSendAdmissions();
            if (!current()) return;
            return _restoreSessions.call(this, notices, owner);
        }
        if (!current()) return;
        this.chatTabs = restored.map(item => ({
            agentName: item.agentName,
            sessionId: item.session.path,
            sessionPath: item.session.path,
            sessionName: item.session.name,
            sessionLabel: item.session.label,
            sessionEpoch: item.sessionEpoch,
            isActive: item === active
        }));
        this._agentStates.clear();
        // Widok startuje z trybem domyślnego agenta, a każda rozmowa ma pytać tak, jak ustawiono jej agentowi.
        const autonomyOf = ({ agentName }: RestoredSession) => this._getDefaultAutonomy?.(agentManager.getAgent?.(agentName)) ?? this.currentAutonomy;
        restored.forEach((item, index) => {
            // `_tabKey(this.chatTabs[index])` - kanoniczny klucz, nie ręczna kopia
            // `item.session.path` (dziś równa się `sessionId`/`sessionPath` zbudowanym wyżej
            // TYLKO dlatego, że oba pola dostały tę samą wartość przy tworzeniu `chatTabs`;
            // jedna przyszła zmiana kształtu taba rozjeżdża klucz cicho, bez żadnego testu,
            // który by to złapał).
            this._agentStates.set(_tabKey(this.chatTabs[index]), {
                rollingWindow: item.rollingWindow,
                tokenTracker: item.tokenTracker,
                autonomy: autonomyOf(item),
                scrollTop: 0,
                isGenerating: false
            });
            const memory = agentManager.getAgentMemory?.(item.agentName);
            if (memory && item.session.path) {
                memory.setActiveSessionIdentity?.(item.session.path, item.sessionEpoch);
                if (!memory.setActiveSessionIdentity) memory.activeSessionPath = item.session.path;
            }
        });

        for (const { rollingWindow } of restored) void saveWaitingSummary(this, rollingWindow);

        agentManager.switchAgent?.(active.agentName);
        const activeMemory = agentManager.getAgentMemory?.(active.agentName);
        if (activeMemory && active.session.path) {
            activeMemory.setActiveSessionIdentity?.(active.session.path, active.sessionEpoch);
            if (!activeMemory.setActiveSessionIdentity) activeMemory.activeSessionPath = active.session.path;
        }
        this.rollingWindow = active.rollingWindow;
        this.tokenTracker = active.tokenTracker;
        this.currentAutonomy = autonomyOf(active);
        if (this.plugin) this.plugin.currentAutonomy = this.currentAutonomy;
        if (Platform.isPhone) void renderPhoneHistory(this);
        else holdHistoryPlace(this, this.render_messages());
        this.updateTokenCounter();
        this._updateTokenPanel();
        // Rząd pod polem powstał przed odtworzeniem i pokazywał agenta aktywnego w chwili startu.
        this._refreshComposer?.();
        if (this._tabBarContainer) this._renderTabBar(this._tabBarContainer);
        this._renderSubTaskStrip?.();
        log.info('Chat', `Restored ${restored.length} active session(s)`);
        await activeMemory?._persistActiveSession?.();
    } catch (e) {
        log.warn('Chat', `Session restore failed: ${(e as Error).message}`);
    }
}

function epochOf(parsed: { metadata: { epoch?: unknown } }): string | null {
    return typeof parsed.metadata.epoch === 'string' ? parsed.metadata.epoch : null;
}

/**
 * Otwórz aktywną rozmowę z profilu agenta w jej własnej zakładce, razem ze szkicem, z którym ją zamknięto.
 *
 * @returns `false` = rozmowa innego urządzenia albo uszkodzona; o niej rozstrzyga okno przejęcia (`handleLoadSession`)
 */
export async function openActiveSession(this: ChatViewLike, agentName: string, path: string): Promise<boolean> {
    const showOpen = async () => {
        const open = this.chatTabs.find(tab => tab.sessionPath === path);
        if (open) await this._switchTab(_tabKey(open));
        return !!open;
    };
    if (await showOpen()) return true;
    const memory = resolveOwnerMemory(this.plugin?.agentManager, agentName);
    if (!memory) throw new Error(`No memory for agent ${agentName}`);
    let parsed = await memory.loadActiveSession(path);
    if (parsed.empty) {
        const recovered = await recoverEmptySession(memory, agentName, path, message => { new Notice(message); });
        if (recovered === 'elsewhere') return true;
        if (!recovered) {
            new Notice(t('chat.session.empty_file', { names: conversationName(agentName, path) }), 10000);
            return true;
        }
        parsed = recovered;
    }
    if (parsed.ownership === 'foreign' || parsed.ownership === 'ambiguous') return false;
    if (parsed.conflict) new Notice(t('chat.session.sync_conflict'));
    const info = (await memory.listActiveSessions()).find(session => session.path === path);
    const window = this._createRollingWindow(agentName);
    bindSavedConversation(window, parsed);
    restoreModelChoice(this, window, path, parsed);
    if (!await fillRestoredWindow(window, parsed, () => isSessionViewAlive(this)) || !isSessionViewAlive(this)) return true;
    // Drugi klik w trakcie odczytu nie zakłada drugiej zakładki tej samej rozmowy.
    if (await showOpen()) return true;
    const epoch = epochOf(parsed);
    restoreSubTaskHistory(this, parsed, agentName, path);
    // Klucz ze ścieżki może trzymać zakładka, której rozmowa przeszła już do innego pliku.
    const sessionId = _freeTabId.call(this, path);
    this.chatTabs.push({ agentName, sessionId, sessionPath: path, sessionEpoch: epoch, sessionName: info?.name, sessionLabel: info?.label, isActive: false });
    this._agentStates.set(sessionId, {
        rollingWindow: window, tokenTracker: new TokenTracker(), scrollTop: 0, isGenerating: false,
        autonomy: this._getDefaultAutonomy(this.plugin?.agentManager?.getAgent?.(agentName)),
    });
    forgetClosedTab(this.app, { path, epoch });
    unparkDraft(this, { path, epoch }, window);
    void saveWaitingSummary(this, window);
    await this._switchTab(sessionId);
    this.scrollToBottom?.();
    return true;
}

export async function startActiveSession(this: ChatViewLike, agentName: string) {
    const agentManager = this.plugin?.agentManager;
    const owner = resolveOwnerAgentName(agentManager, agentName);
    const agentMemory = resolveOwnerMemory(agentManager, owner);
    if (!agentMemory?.startActiveSession) return null;
    // `resolveOwnerMemory` oddaje pamiec TYLKO dla znanej nazwy - w tej galezi `owner` jest stringiem.
    return agentMemory.startActiveSession(owner!);
}

/**
 * Dopisz zdarzenie tury do event-logu sesji.
 *
 * Destynacja bierze się z `event.agentName` - czyli z TURY, która to zdarzenie wyprodukowała
 * (`chat_streaming` podaje je przy każdym wywołaniu), a NIE z `getActiveMemory()`: czytanie
 * aktywnej pamięci wsypywałoby wiadomości, wywołania narzędzi i ich WYNIKI do
 * `sessions/active/` zupełnie innego agenta, gdyby user przełączył zakładkę w trakcie tury.
 */
export async function appendToActiveSession(this: ChatViewLike, event: ActiveSessionEventInput, owner?: FrozenTurnOwner) {
    return persistSendEvent.call(this, event, owner);
}

/** @param newFile - plik rozmowy zniknął, a okno nadal ją ma: cała idzie do nowego pliku */
export async function saveSendMessage(this: ChatViewLike, event: ActiveSessionEventInput, owner: FrozenTurnOwner,
    messages: Parameters<AgentMemory['saveSession']>[0], changes: Parameters<AgentMemory['saveSession']>[2], newFile = false) {
    return persistSendEvent.call(this, event, owner, { messages, newFile, changes: { ...changes,
        removalContext: owner.rollingWindow ? removalContexts.get(owner.rollingWindow) : undefined } });
}

async function persistSendEvent(this: ChatViewLike, event: ActiveSessionEventInput, owner?: FrozenTurnOwner,
    plan?: { messages: Parameters<AgentMemory['saveSession']>[0]; changes: Parameters<AgentMemory['saveSession']>[2]; newFile?: boolean }) {
    if (owner?.memory?.createSessionWriter) {
        const memory = owner.memory;
        const target = plan?.newFile ? '' : owner.sessionPath;
        const writer = memory.createSessionWriter(target || null, target ? owner.sessionEpoch : null);
        owner.sessionWriter = writer;
        const revision = memory.sessionIdentityRevision;
        const tab = owner.tab;
        const tabPath = owner.acceptedIdentity?.path ?? tab?.sessionPath;
        const tabKey = _tabKey(tab);
        if (!isFrozenTurnOwnerCurrent(this, owner)) return null;
        const path = plan
            ? await writer.saveSession(plan.messages, {}, { ...plan.changes,
                ...(target ? { expectedSession: { path: target, epoch: owner.sessionEpoch } } : {}) })
            : await writer.appendToActiveSession(event);
        owner.sessionPath = path;
        owner.sessionEpoch = writer.sessionEpoch;
        if (isFrozenTurnOwnerCurrent(this, owner)) {
            if (tab) {
                if (!tab.sessionId) tab.sessionId = tabKey;
                publishTurnSessionIdentity(owner);
            }
            if ((!tab || tab.isActive) && this.rollingWindow === owner.rollingWindow && memory.sessionIdentityRevision === revision) {
                memory.setActiveSessionIdentity(path, owner.sessionEpoch);
                if (path !== tabPath) await memory._persistActiveSession();
            }
            if (path !== tabPath) this._unsent?.note();
        }
        return path;
    }
    if (plan && owner?.memory?.saveSession) {
        return owner.memory.saveSession(plan.messages, {}, { ...plan.changes,
            ...(owner.sessionPath ? { expectedSession: { path: owner.sessionPath, epoch: owner.sessionEpoch } } : {}) });
    }
    if (owner?.sessionPath && owner.memory?.appendSessionEvent) {
        return owner.memory.appendSessionEvent(owner.sessionPath, event, owner.sessionEpoch);
    }
    const agentManager = this.plugin?.agentManager;
    const ownerName = resolveOwnerAgentName(agentManager, event?.agentName);
    const agentMemory = resolveOwnerMemory(agentManager, ownerName);
    if (!agentMemory?.appendToActiveSession) return null;
    return agentMemory.appendToActiveSession(event);
}

/**
 * Handle new session: save, ask, and only then stop the answer and archive or discard.
 * Anuluj niczego nie przerywa: trwająca odpowiedź, edycja wiadomości i szkic zostają.
 *
 * @param command - wołane z komendy `/`: jej własne wykonanie zapala `is_generating`, a zatrzymanie
 *   go oddawałoby wpisaną komendę z powrotem do pola
 * @param discard - akcja „Wyrzuć rozmowę": zamiast wyboru samo potwierdzenie wyrzucenia
 */
export async function handleNewSession(this: ChatViewLike, { command = false, discard = false }: { command?: boolean; discard?: boolean } = {}) {
    if (refuseWithoutAgent(this)) return;
    const owner = captureSessionLifecycle(this);
    /** `true` = trwała odpowiedź tej rozmowy i właśnie ją zatrzymano. */
    const stopAnswer = async () => {
        if (command ? !hasRunningTurn(this, owner.window) : !this.is_generating) return false;
        this._returnQueuedMessages?.(owner.window);
        this.stop_generation();
        await this._waitForSendAdmissions?.(owner.window);
        return true;
    };
    try {
        await requestSessionLifecycle(owner, 'new', async () => {
            // Pusta rozmowa nie ma o co pytać: wiadomość w przygotowaniu od razu wraca jako szkic do pola.
            if (!owner.window.messages.length && !sendAdmission(owner.window)) await stopAnswer();
            const prepared = await serializeSessionLifecycle(owner, async () => {
                if (!await selectSessionLifecycle(this, owner) || !owner.current() || this.rollingWindow !== owner.window) return;
                await assertCurrentSessionWritable(owner);
                if (!owner.current()) return;
                const msgCount = owner.window.messages.length;
                log.info('Chat', `handleNewSession: ${msgCount} wiadomości`);
                if (msgCount || owner.window.removedMessageIds?.length || owner.window.removedMessageRanges?.length) {
                    await this.handleSaveSession(owner.agentName, owner.window,
                        owner.path ? { path: owner.path, epoch: owner.epoch } : undefined, owner);
                    if (!owner.current()) return;
                }
                if (!msgCount) return { hasMessages: false, msgCount, decision: Promise.resolve({ choice: 'discard' as const }) };
                const agent = this.plugin?.agentManager?.getAgent?.(owner.agentName || '');
                // Zapis wstępny połyka błąd (pełny dysk), a plik mógł zniknąć z zewnątrz.
                const onDisk = !await isSessionFileMissing(owner);
                const modal = discard ? new DiscardSessionPrompt(this.app, { messageCount: msgCount, onDisk }) : new SessionCloseModal(this.app, {
                    agentName: owner.agentName || 'Agent', agentColor: agent?.color || '', messageCount: msgCount, onDisk,
                });
                if (!owner.current()) return;
                // Do not hold the queue while a dialog waits: Close can invalidate its owner.
                return { hasMessages: true, msgCount, decision: promptSessionDecision(this, modal, { choice: 'cancel' }) };
            });
            if (!prepared || !owner.current()) return;
            const { choice } = await prepared.decision || { choice: 'cancel' };
            if (!owner.current() || choice === 'cancel') return;
            await serializeSessionLifecycle(owner, async () => {
                if (!await selectSessionLifecycle(this, owner) || !owner.current() || this.rollingWindow !== owner.window) return;
                cancelMessageEdit(owner.window);
                const stopped = await stopAnswer();
                if (!owner.current()) return;
                await assertCurrentSessionWritable(owner);
                if (!owner.current()) return;
                // Podczas pytania rozmowa mogła urosnąć, a zatrzymana odpowiedź zostawia swój fragment.
                if (choice === 'archive' && (stopped || owner.window.messages.length !== prepared.msgCount)) {
                    await this.handleSaveSession(owner.agentName, owner.window,
                        owner.path ? { path: owner.path, epoch: owner.epoch } : undefined, owner);
                    if (!owner.current()) return;
                }
                if (choice === 'archive') {
                    new Notice(t('chat.session.compressing'));
                    // The existing review owns every outcome; never reset again here.
                    await this.consolidateSession();
                    return;
                }
                const path = owner.path || '';
                if (path && prepared.hasMessages) {
                    // Explicit path: selecting another tab during I/O must not retire its file.
                    // Nieudane wyrzucenie zostawia rozmowę w zakładce, do ponowienia.
                    if (!await _retireActiveSession(owner.memory, path)) return;
                    this.plugin?.subTaskRegistry?.pruneSession?.(path);
                    this._renderSubTaskStrip?.();
                    // Once discard is admitted, retire its data even if the view closes.
                    await _retireTodoFileFor(this, owner.agentName, path);
                }
                if (path) {
                    // Unlike closing a tab, ending a session frees its path for reuse.
                    // Consent and threads must be cleared for that captured path only.
                    this.plugin?.mcpClient?.sessionWriteConsent.clearSession(path);
                    forgetStoredChoice(this.app, path, owner.epoch);
                    forgetClosedTab(this.app, { path, epoch: owner.epoch });
                    this.plugin?.subTaskRegistry?.closeSessionThreads?.(owner.agentName || '', path);
                }
                await resetNewConversation(this, owner);
            });
        });
    } catch (error) {
        if (!(error instanceof ForeignSessionError)) throw error;
        await serializeSessionLifecycle(owner, async () => {
            if (!owner.current()) return;
            await stopAnswer();
            if (!owner.current()) return;
            cancelMessageEdit(owner.window);
            new Notice(t('chat.session.foreign_error'), 6000);
            // Detach only this tab. The remote file, shared state and its resources stay intact.
            await resetNewConversation(this, owner);
        });
        return;
    }
}

/** Tura modelu w tej rozmowie. Wykonywana komenda `/` też jest „w przygotowaniu", ale turą nie jest. */
function hasRunningTurn(view: ChatViewLike, window: RollingWindow): boolean {
    return [...(view._streamCtxMap?.values() ?? [])].some(ctx => ctx.rollingWindow === window);
}

/** Rozmowa bez pliku: nigdy niezapisana albo plik POTWIERDZENIE zniknął („nie wiem" = plik jest). */
async function isSessionFileMissing(owner: SessionLifecycleOwner): Promise<boolean> {
    return !owner.path || await probeFile(owner.memory?.vault?.adapter, owner.path) === 'missing';
}

async function assertCurrentSessionWritable(owner: SessionLifecycleOwner): Promise<void> {
    // Pliku nie ma, więc nie ma też cudzej własności do ochrony, a user musi móc zacząć od nowa.
    if (!owner.memory?.deviceId || !owner.path || await isSessionFileMissing(owner)) return;
    const fresh = await owner.memory.loadActiveSession(owner.path);
    if (fresh.ownership === 'foreign' || fresh.ownership === 'ambiguous') throw new ForeignSessionError();
}

export async function _startFreshSession(this: ChatViewLike, owner = captureSessionLifecycle(this)): Promise<void> {
    await resetNewConversation(this, owner);
}

async function resetNewConversation(view: ChatViewLike, owner: SessionLifecycleOwner): Promise<void> {
    const path = owner.path || '';
    // The remaining work belongs to the view, not the completed session.
    if (!owner.current()) return;
    // Only reset the shared memory cursor when it still points to this conversation.
    if (owner.memory && (!owner.memory.activeSessionPath || owner.memory.activeSessionPath === path)
        && (!owner.tab || owner.tab.isActive)) {
        await owner.memory.startNewSession?.();
        if (!owner.current()) return;
    }
    const tab = owner.tab;
    const previousKey = tab ? _tabKey(tab) : undefined;
    const state = previousKey ? view._agentStates?.get(previousKey) : undefined;
    // `/clear` z kolejki: to, co wysłano po nim, wraca do pola, zamiast zostać w skończonej rozmowie.
    view._returnQueuedMessages?.(owner.window);
    const fresh = view._createRollingWindow(owner.agentName);
    moveDraft(owner.window, fresh);
    if (tab) {
        const sessionId = _releaseTabKey.call(view, tab);
        tab.sessionPath = undefined;
        tab.sessionEpoch = null;
        tab.sessionId = sessionId;
        tab.sessionName = undefined;
        tab.sessionLabel = undefined;
        if (state) {
            state.rollingWindow = fresh;
            view._agentStates.set(_tabKey(tab), state);
        }
    }
    if (!tab || tab.isActive) {
        view.rollingWindow = fresh;
        view.tokenTracker?.clear?.();
        void view.render_messages();
        view.add_welcome_message();
        view.updateTokenCounter();
        view._updateTokenPanel();
        view._resetTodoPanelState?.();
    } else state?.tokenTracker.clear();
    view._unsent?.note();
}

/**
 * Save current session.
 *
 * Wołacz z TŁA (kompresja końca tury na zakładce, której user już nie ogląda) podaje agenta
 * i okno SWOJEJ tury. Bez argumentów zachowanie jest jak dotąd - bieżąca zakładka. Zapis
 * z tury w tle NIE MOŻE brać `getActiveMemory()` + `this.rollingWindow`: transkrypt agenta X
 * lądowałby w pliku sesji agenta Y.
 *
 * @param agentName - właściciel tury (opcjonalny)
 * @param rollingWindow - okno tury (opcjonalne; brak = okno bieżącej zakładki)
 * @param lifecycleOwner - internal pre-save owner; receives only its own writer's new identity
 */
export async function handleSaveSession(this: ChatViewLike, agentName?: string | null, rollingWindow?: RollingWindow | null,
    expectedSession?: { path: string; epoch: string | null }, lifecycleOwner?: SessionLifecycleOwner) {
    log.debug('Chat', 'handleSaveSession');
    if (!rollingWindow && !this.rollingWindow) return;
    // The default save also flushes hidden tabs, using their captured path/epoch.
    // Quit and view close call this same entrypoint.
    if (!rollingWindow && !agentName) {
        const active = this.chatTabs?.find(tab => tab.isActive);
        const saves = [handleSaveSession.call(this, active?.agentName, this.rollingWindow)];
        const seen = new Set([this.rollingWindow]);
        for (const tab of this.chatTabs ?? []) {
            if (tab.isActive) continue;
            const window = this._agentStates?.get(_tabKey(tab))?.rollingWindow;
            if (!window || seen.has(window) || !tab.sessionPath) continue;
            seen.add(window);
            saves.push(handleSaveSession.call(this, tab.agentName, window, { path: tab.sessionPath, epoch: tab.sessionEpoch ?? null }));
        }
        await Promise.all(saves);
        return;
    }
    const rw = rollingWindow || this.rollingWindow;
    // Archiwizacja zapisała już całe okno. Autozapis poczeka i odezwie się tylko, gdy rozmowa została.
    const archiving = archiveSettled(rw);
    if (archiving && await archiving) return;
    const ownerTab = conversationTab(this, rw);
    const capturedMemory = resolveOwnerMemory(this.plugin?.agentManager, agentName);
    const target = expectedSession ?? (ownerTab?.sessionPath ? { path: ownerTab.sessionPath, epoch: ownerTab.sessionEpoch ?? null }
        : capturedMemory?.activeSessionPath ? { path: capturedMemory.activeSessionPath, epoch: capturedMemory.sessionEpoch } : undefined);
    const committing = sendAdmission(rw);
    if (committing) await committing.done;
    expectedSession = ownerTab?.sessionPath && committing
        ? { path: ownerTab.sessionPath, epoch: ownerTab.sessionEpoch ?? null } : target;
    await saveWindow(this, agentName, rw, expectedSession, lifecycleOwner);
}

/** Dopisz okno do pliku razem z usunięciami. `null` = plik nie ma całego okna; o błędzie user już wie. */
async function saveWindow(view: ChatViewLike, agentName: string | null | undefined, rw: RollingWindow,
    expectedSession?: { path: string; epoch: string | null }, lifecycleOwner?: SessionLifecycleOwner): Promise<string | null> {
    if (!rw?.messages?.length && !rw?.removedMessageIds?.length && !rw?.removedMessageRanges?.length) return null;
    const agentManager = view.plugin?.agentManager;
    try {
        return await writeWindow(view, agentName, rw, expectedSession, lifecycleOwner);
    } catch (e) {
        log.error('Chat', 'Error saving session:', e);
        const capturedMemory = resolveOwnerMemory(agentManager, agentName);
        // Zamykany widok zapisuje też rozmowę, której plik przyjęta właśnie decyzja przeniosła do
        // archiwum albo kosza. Odmowa zapisu jest wtedy poprawna i nie jest błędem dla usera.
        const moved = !isSessionViewAlive(view) && expectedSession
            && await probeFile(capturedMemory?.vault?.adapter, expectedSession.path) === 'missing';
        if (!moved) reportSaveFailure(rw, agentName || conversationTab(view, rw)?.agentName || capturedMemory?.agentName || '', e);
        return null;
    }
}

/**
 * Dysk wrócił: przed następnym dopiskiem plik dostaje to, czego mu brakuje, więc kolejność zostaje taka jak w rozmowie.
 *
 * @returns `false` = pliku nie ma, więc nie ma czego uzupełniać; rozmowę trzeba zapisać do nowego
 * @throws gdy plik nadal nie przyjmuje zapisu. Nowszy wpis nie może wtedy wejść przed brakujące.
 */
export async function completeSessionFile(this: ChatViewLike, agentName: string, rw: RollingWindow,
    session: { path: string; epoch: string | null }): Promise<boolean> {
    if (conversationFile(rw).incomplete) {
        const adapter = resolveOwnerMemory(this.plugin?.agentManager, agentName)?.vault?.adapter;
        try {
            await writeWindow(this, agentName, rw, session);
        } catch (error) {
            const gone = await probeFile(adapter, session.path) === 'missing';
            reportLostFile(rw, agentName, error, gone);
            if (gone) return false;
            throw error;
        }
    }
    await writeSummary(this, rw);
    return true;
}

/** Jedyny pełny zapis okna: dopisuje do pliku brakujące wiadomości i usunięcia. Rzuca, gdy plik go nie przyjął. */
async function writeWindow(view: ChatViewLike, agentName: string | null | undefined, rw: RollingWindow,
    expectedSession?: { path: string; epoch: string | null }, lifecycleOwner?: SessionLifecycleOwner): Promise<string | null> {
    const agentManager = view.plugin?.agentManager;
    const ownerName = resolveOwnerAgentName(agentManager, agentName) || 'default';
    const memory = resolveOwnerMemory(agentManager, ownerName);

    const metadata = {
        created: new Date().toISOString(),
        agent: ownerName,
        tokens_used: rw.getCurrentTokenCount()
    };

    if (!memory?.saveSession) return null;
    if (lifecycleOwner && (!lifecycleOwner.current() || lifecycleOwner.memory !== memory)) return null;
    // A pathless lifecycle pre-save owns its new file, even if selection
    // changes during I/O. Its receipt must not come from shared memory.
    const writer = lifecycleOwner && !lifecycleOwner.path ? memory.createSessionWriter(null, null) : undefined;
    const revision = memory.sessionIdentityRevision;
    const destination = writer ? undefined : expectedSession ?? (memory.activeSessionPath
        ? { path: memory.activeSessionPath, epoch: memory.sessionEpoch } : undefined);
    const removed = [...(rw.removedMessageIds ?? [])];
    const ranges = [...(rw.removedMessageRanges ?? [])];
    const write = conversationFile(rw).begin(rw.messages);
    const savedPath = await (writer ?? memory).saveSession(write.messages, metadata, { removedMessageIds: removed, removedRanges: ranges,
        removalContext: removalContexts.get(rw),
        ...(destination ? { expectedSession: destination } : {}),
    });
    if (writer && lifecycleOwner?.adoptSavedIdentity(savedPath, writer.sessionEpoch)
        && (!lifecycleOwner.tab || lifecycleOwner.tab.isActive) && view.rollingWindow === rw
        && memory.sessionIdentityRevision === revision) {
        memory.setActiveSessionIdentity(savedPath, writer.sessionEpoch);
        await memory._persistActiveSession();
    }
    const acknowledged = new Set(removed);
    rw.removedMessageRanges = (rw.removedMessageRanges ?? []).filter(range => !ranges.includes(range));
    rw.removedMessageIds = (rw.removedMessageIds ?? []).filter(id => !acknowledged.has(id));
    endSaveFailures(rw);
    write.done();
    return savedPath;
}

function conversationTab(view: ChatViewLike, rw: RollingWindow) {
    return view.chatTabs?.find(tab => tab.isActive && view.rollingWindow === rw
        || view._agentStates?.get(_tabKey(tab))?.rollingWindow === rw);
}

/** Edycja kończy się razem ze swoją rozmową. Tekst zostaje w polu jako zwykły szkic. */
export function _cancelMessageEdit(this: ChatViewLike, window: RollingWindow): void {
    cancelMessageEdit(window);
}

/**
 * Obowiązkowy zapis przed archiwizacją: archiwum powstaje z pliku, a okno zaraz zniknie.
 *
 * @returns plik, który ma całe okno razem z usunięciami; `null` = archiwizować nie wolno, a powód
 *   user już dostał, także w trwającej serii błędów
 */
export async function _saveForArchive(this: ChatViewLike, window: RollingWindow): Promise<string | null> {
    const tab = conversationTab(this, window);
    const agentName = tab?.agentName;
    const memory = resolveOwnerMemory(this.plugin?.agentManager, agentName);
    await sendAdmission(window)?.done;
    endSaveFailures(window);
    const identity = tab?.sessionPath ? { path: tab.sessionPath, epoch: tab.sessionEpoch ?? null }
        : this.rollingWindow === window && memory?.activeSessionPath ? { path: memory.activeSessionPath, epoch: memory.sessionEpoch } : undefined;
    if (identity) return saveWindow(this, agentName, window, identity);
    // Rozmowa bez pliku dostaje własny. Z zakładki w tle nie zgadujemy: wskaźnik pamięci należy do innej.
    if (this.rollingWindow === window) return saveWindow(this, agentName, window, undefined, captureSessionLifecycle(this));
    reportSaveFailure(window, agentName || '');
    return null;
}

/**
 * Load a session from disk. Modal z 3 opcjami przed loadem.
 */
export async function handleLoadSession(this: ChatViewLike, path: string) {
    log.info('Chat', `handleLoadSession: ${path}`);
    const owner = captureSessionLifecycle(this);
    return requestSessionLifecycle(owner, `load:${path}`, async () => {
        if (this.is_generating) this.stop_generation();
        try {
            const prepared = await serializeSessionLifecycle(owner, async () => {
                if (!await selectSessionLifecycle(this, owner) || !owner.current() || this.rollingWindow !== owner.window) return;
                const agentMemory = owner.memory;
                if (!agentMemory) return;
                const filename = path.split('/').pop() || path;
                const active = path.startsWith(`${agentMemory.paths?.sessionsActive}/`);
                const parsed = active ? await agentMemory.loadActiveSession(path) : await agentMemory.loadSession(path);
                const ownership = 'ownership' in parsed ? parsed.ownership : undefined;
                if (ownership === 'ambiguous') {
                    new Notice(t('session.needs_repair'));
                    return;
                }
                if ('conflict' in parsed && parsed.conflict === 'unresolved') new Notice(t('chat.session.sync_conflict'));
                const foreign = ownership === 'foreign';
                if (!owner.current() || !parsed?.messages) return;
                const agent = this.plugin?.agentManager?.getAgent?.(owner.agentName || '');
                // Okno musi wiedzieć z góry, czy streszczenie już jest, a jeśli nie - ile kosztuje.
                const readySummary = foreign ? null : await _findCoveringL1Summary.call(this, agentMemory, filename);
                // `loadActiveSession` czyta wszystkie formaty pliku, także transkrypt z archiwum.
                const turns = foreign || readySummary ? []
                    : conversationTurns((active ? parsed : await agentMemory.loadActiveSession(path)).messages);
                if (!owner.current()) return;
                // Podział zależy od okna modelu, więc model powstaje już tu, nie po kliknięciu:
                // liczba zapytań w oknie ma być tą, którą naprawdę wyślemy.
                const model = turns.length ? _summaryModel(this, agent ?? null, owner.window.modelChoice) : null;
                const pkm = this.env?.settings?.pkmAssistant;
                const parts = sessionSummaryParts(turns, pkm?.maxContextTokens,
                    await knownModelContextTokens(model, pkm?.model_context_limits));
                if (!owner.current()) return;
                const modal = new OpenSessionModal(this.app, {
                    summaryRequests: foreign || readySummary ? 0 : Math.max(1, parts.length),
                    agentName: owner.agentName || 'Agent', agentColor: agent?.color || '',
                    sessionTitle: filename.replace(/\.md$/, ''),
                    foreign,
                    sessionDate: typeof parsed.metadata?.created === 'string' ? parsed.metadata.created : filename,
                });
                return { agentMemory, filename, parsed, readySummary, model, parts, decision: promptSessionDecision(this, modal, 'cancel') };
            });
            if (!prepared || !owner.current()) return;
            const choice = await prepared.decision;
            if (!owner.current() || choice === 'cancel') return;
            const { agentMemory, filename } = prepared;
            let parsed: typeof prepared.parsed | Awaited<ReturnType<AgentMemory['loadActiveSession']>> = prepared.parsed;
            let takenOver: Awaited<ReturnType<AgentMemory['loadActiveSession']>> | undefined;
            let summary = prepared.readySummary;
            let interrupted = () => false;
            let started = false;
            if (choice === 'compress' && !summary) {
                // Zapytanie leci POZA kolejką lifecycle: czat i zakładki działają dalej, a każda
                // zmiana tej rozmowy (inna zakładka, nowa sesja, wysłana wiadomość) je przerywa.
                const messageCount = owner.window.messages.length;
                interrupted = () => !owner.current() || this.rollingWindow !== owner.window
                    || this.is_generating || owner.window.messages.length !== messageCount;
                summary = await _summarizeNow(this, prepared.model, prepared.parts, path, owner, interrupted);
            }
            await serializeSessionLifecycle(owner, async () => {
                if (interrupted()) return;
                started = true;
                if (!await selectSessionLifecycle(this, owner) || !owner.current() || this.rollingWindow !== owner.window) return;
                if (choice === 'takeover') {
                    await agentMemory.takeOverActiveSession(path);
                    if (!owner.current()) return;
                    takenOver = await agentMemory.loadActiveSession(path);
                    parsed = takenOver;
                    if (!owner.current()) return;
                    if (takenOver.ownership === 'foreign' || takenOver.ownership === 'ambiguous') throw new ForeignSessionError();
                }
                cancelMessageEdit(owner.window);
                // A tab left open before a remote takeover contains a stale snapshot of
                // this very file. Do not append that snapshot into the newly acquired log.
                if (choice !== 'takeover' || owner.path !== path) {
                    await this.handleSaveSession(owner.agentName, owner.window,
                        owner.path ? { path: owner.path, epoch: owner.epoch } : undefined);
                }
                if (!owner.current()) return;
                const loadedWindow = this._createRollingWindow(owner.agentName);
                bindSavedConversation(loadedWindow, parsed, choice === 'takeover');
                // Przejęcie zmienia plik zakładki, więc bierze wybór tamtej rozmowy. Pozostałe
                // drogi wczytują treść do rozmowy, która już trwa, razem z jej modelem.
                if (choice === 'takeover' && owner.path !== path) restoreModelChoice(this, loadedWindow, path, parsed);
                else {
                    loadedWindow.setModelChoice(owner.window.modelChoice);
                    loadedWindow.modelChoiceUnsaved = owner.window.modelChoiceUnsaved;
                }
                if (choice === 'continue' || choice === 'takeover' || (choice === 'compress' && !summary)) {
                    // Pełen load
                    if (!await fillRestoredWindow(loadedWindow, parsed, () => owner.current())) return;
                    const count = parsed.messages.length;
                    if (choice === 'compress') new Notice(t('chat.session.summary_failed', { count }), 8000);
                    else new Notice(t('chat.session.loaded_full', { count }), 4000);
                } else if (choice === 'compress') {
                    // Gotowe L1 obejmujące tę sesję albo streszczenie zrobione przed chwilą.
                    const ready = Boolean(prepared.readySummary);
                    const header = tm(ready ? 'chat.session.l1_context' : 'chat.session.summary_context');
                    await loadedWindow.addMessage('system', `${header}\n\n${summary}`);
                    if (!owner.current()) return;
                    new Notice(ready ? t('chat.session.loaded_compressed') : t('chat.session.summary_loaded'), 4000);
                } else if (choice === 'fresh') {
                    // Brain + ostatnie 3 L1 jako kontekst, fresh start
                    const fresh = await _buildFreshAgentContext.call(this, agentMemory);
                    if (!owner.current()) return;
                    if (fresh) {
                        await loadedWindow.addMessage('system', fresh);
                        if (!owner.current()) return;
                    }
                    new Notice(t('chat.session.loaded_fresh'), 4000);
                }

                if (!owner.current()) return;
                if (choice === 'takeover') {
                    const epoch = typeof parsed.metadata.epoch === 'string' ? parsed.metadata.epoch : null;
                    if (!owner.adoptSavedIdentity(path, epoch)) return;
                    // Zamknięta tutaj, potem przejęta przez drugie urządzenie: od teraz znowu ma zakładkę.
                    forgetClosedTab(this.app, { path, epoch });
                    unparkDraft(this, { path, epoch }, loadedWindow);
                    if (owner.tab) Object.assign(owner.tab, {
                        sessionName: filename, sessionLabel: filename.replace(/\.md$/, ''),
                    });
                    if (takenOver) restoreSubTaskHistory(this, takenOver, owner.agentName || agentMemory.agentName, path);
                }
                if (owner.tab && !owner.tab.isActive) {
                    const state = this._agentStates.get(_tabKey(owner.tab));
                    if (state) state.rollingWindow = loadedWindow;
                    moveDraft(owner.window, loadedWindow);
                    void saveWaitingSummary(this, loadedWindow);
                    return;
                }
                if (choice === 'takeover') agentMemory.setActiveSessionIdentity(path, owner.epoch);
                this.rollingWindow = loadedWindow;
                void saveWaitingSummary(this, loadedWindow);
                holdHistoryPlace(this, this.render_messages());
                restoreSendDraft(this);
                this.updateTokenCounter();
                this._updateTokenPanel?.();
                if (choice === 'takeover') await agentMemory._persistActiveSession();
            });
            if (!started && interrupted() && isSessionViewAlive(this)) new Notice(t('chat.session.summary_interrupted'), 6000);
        } catch (e) {
            log.error('Chat', 'Error loading session:', e);
        }
    });
}

/** Co ile sprawdzamy, czy rozmowa czekająca na streszczenie jest jeszcze tą samą rozmową. */
const SUMMARY_OWNER_CHECK_MS = 250;

/**
 * Model do streszczenia na miejscu; `null` = brak albo błąd konfiguracji (otwarcie rozmowy ma
 * działać i bez modelu).
 *
 * Świeża instancja jest konieczna: przerwanie woła `stopStream()`, a na współdzielonej ubiłoby
 * turę, którą user właśnie prowadzi w innej zakładce.
 */
function _summaryModel(view: ChatViewLike, agent: NonNullable<Parameters<ChatViewLike['get_chat_model']>[0]>['agent'], choice: ConversationModelChoice | undefined) {
    try {
        return view.get_chat_model({ agent, skipCache: true, choice: choice ?? null });
    } catch (e) {
        log.warn('Chat', `No model for the session summary: ${safeErrorText(e)}`);
        return null;
    }
}

/**
 * Streszczenie starej rozmowy na miejscu. `null` = nie udało się (brak modelu, błąd, zwis, pusta
 * odpowiedź) albo przerwane; wołacz wczytuje wtedy całość lub, po przerwaniu, nic.
 */
async function _summarizeNow(view: ChatViewLike, model: ReturnType<typeof _summaryModel>, parts: ConversationTurn[][], sessionPath: string,
    owner: SessionLifecycleOwner, interrupted: () => boolean): Promise<string | null> {
    const settings = view.env?.settings;
    const agent = view.plugin?.agentManager?.getAgent?.(owner.agentName || '') ?? null;
    const controller = new AbortController();
    const waiting = new Notice(t('chat.session.summary_waiting'), 0);
    const check = window.setInterval(() => { if (interrupted()) controller.abort(); }, SUMMARY_OWNER_CHECK_MS);
    try {
        if (!model) throw new Error('no model');
        return await summarizeConversation(parts, {
            model: model as unknown as StreamChatModelLike,
            compressionPrompt: resolveWorkPrompt(agent, 'compression_prompt', settings, defaultCompressionPrompt()),
            sessionPath,
            stream: { signal: controller.signal, watchdog: { timeoutMs: getLimits(settings).chat_stream_stall_timeout_ms } },
            onUsage: usage => {
                const totals = normalizeUsage(usage);
                if (!totals || !owner.memory) return;
                void new CostLog(owner.memory.vault).append({
                    agent: owner.agentName || owner.memory.agentName, role: 'session-summary',
                    model: model.modelKey || model.modelId || 'unknown',
                    input_tokens: totals.inputTokens, output_tokens: totals.outputTokens, cached_tokens: totals.cachedTokens,
                    ...(isOnAccount(model) ? { cost_usd: 0 } : {}),
                });
            },
        });
    } catch (e) {
        if (!controller.signal.aborted) log.warn('Chat', `Session summary failed, loading full conversation: ${safeErrorText(e)}`);
        return null;
    } finally {
        window.clearInterval(check);
        waiting.hide();
    }
}

/**
 * Znajdź L1 summary który includes sesję.
 * Wykorzystuje frontmatter `sessions:` w L1 (cascade contract).
 */
async function _findCoveringL1Summary(agentMemory: AgentMemory, sessionFilename: string) {
    try {
        const listed = await agentMemory.vault.adapter.list(agentMemory.paths.l1);
        for (const filePath of listed?.files || []) {
            if (!filePath.endsWith('.md')) continue;
            try {
                const content = await agentMemory.vault.adapter.read(filePath);
                const fm = agentMemory._parseFrontmatter(content);
                const sessions = Array.isArray(fm.sessions) ? fm.sessions : [];
                if (sessions.includes(sessionFilename)) {
                    // Strip frontmatter, return body
                    return content.replace(/^---[\s\S]*?---\n*/, '').trim();
                }
            } catch { /* skip */ }
        }
    } catch { /* L1 folder doesn't exist yet */ }
    return null;
}

/**
 * Zbuduj fresh agent context — brain + ostatnie 3 L1 summaries.
 */
async function _buildFreshAgentContext(agentMemory: AgentMemory) {
    const parts = [];
    try {
        const brain = await agentMemory.getBrain();
        if (brain && brain.trim()) {
            parts.push(`${tm('chat.session.fresh_memory')}\n${brain.trim()}`);
        }
    } catch { /* no brain */ }
    try {
        const l1s = await agentMemory.vault.adapter.list(agentMemory.paths.l1);
        const l1Files = (l1s?.files || []).filter((f: string) => f.endsWith('.md')).sort().reverse().slice(0, 3);
        if (l1Files.length > 0) {
            const summaries = [];
            for (const path of l1Files) {
                try {
                    const content = await agentMemory.vault.adapter.read(path);
                    const body = content.replace(/^---[\s\S]*?---\n*/, '').trim();
                    summaries.push(`### ${path.split('/').pop()}\n${body}`);
                } catch { /* skip */ }
            }
            if (summaries.length > 0) {
                parts.push(`${tm('chat.session.fresh_summaries')}\n${summaries.join('\n\n---\n\n')}`);
            }
        }
    } catch { /* no L1 yet */ }
    return parts.length > 0 ? parts.join('\n\n=====\n\n') : null;
}

/**
 * Consolidate session: reroute to the SINGLE canonical /save session flow.
 *
 * The 🧠 button, /memory command and the SessionCloseModal "archive" choice all land here →
 * SaveSessionWorkflow proposes durable brain notes → user reviews in SaveSessionModal → the
 * active session is archived → ArchiveWorkflow fires at the threshold. Kept as a ChatView
 * method so the three callers stay unchanged.
 *
 * These entry points open the save-session review modal - they do not silently consolidate.
 * See modules/memory/CLAUDE.md.
 */
export async function consolidateSession(this: ChatViewLike) {
    await runSaveSessionFlow({ view: this, plugin: this.plugin });
}

/**
 * Creates a RollingWindow with optional Summarizer.
 */
export function _createRollingWindow(this: ChatViewLike, agentName?: string | null) {
    const maxTokens = this.env?.settings?.pkmAssistant?.maxContextTokens || 100000;
    const threshold = this.env?.settings?.pkmAssistant?.summarizationThreshold || 0.9;
    const toolTrimThreshold = this.env?.settings?.pkmAssistant?.toolTrimThreshold || 0.7;
    log.debug('RollingWindow', `Init: maxTokens=${maxTokens}, threshold=${threshold}, toolTrim=${toolTrimThreshold}, trigger=${Math.round(maxTokens * threshold)}`);
    // Okno należy do KONKRETNEJ zakładki i jej agenta. Nazwę bierzemy z jego zakładki,
    // a providery (prompt kompresji, model, indeks pamięci, ratunek pamięci) rozwiązują
    // się po niej - nie po globalnym `activeAgent` w chwili kompresji. Kompresja końca tury
    // leci także dla zakładek W TLE (chat_streaming: „Background tab finished").
    const startingAgent = resolveOwnerAgentName(this.plugin?.agentManager, agentName);
    // Po zmianie nazwy agenta aktualną zna zakładka tego okna.
    let created: RollingWindow | undefined;
    const ownerAgentName = () => (created && conversationTab(this, created)?.agentName) ?? startingAgent;
    // Tożsamość okna przetrwa zmianę sessionPath/sessionId w tej samej zakładce i odróżnia
    // dwie rozmowy tego samego agenta. Callbacki są wywoływane dopiero po konstrukcji okna.
    const isOwnerActive = () => this.rollingWindow === rollingWindow;
    const rollingWindow: RollingWindow = new RollingWindow({
        maxTokens,
        triggerThreshold: threshold,
        toolTrimThreshold,
        // Kompresja LECI bezwarunkowo także dla zakładki w tle - ale to zasada o DANYCH
        // (transkrypt, sesja), nie o DOM-ie. `messages_container` jest JEDEN na cały widok,
        // więc bez tej bramki blok „skompresowano" agenta A malowałby się fizycznie w
        // rozmowie agenta B, którą user akurat czyta (z licznikami z okna A).
        onSummarized: (summary, count, messagesKept, isEmergency) => {
            void saveContextSummary(this, rollingWindow);
            if (!isOwnerActive()) return;
            this._renderCompressionBlock(summary, count, messagesKept, isEmergency);
            this._updateTokenPanel();
        },
        onToolsTrimmed: (info) => {
            log.info('Chat', `Faza 1: skrócono ${info.trimmed} wyników narzędzi (łącznie: ${info.totalTrimmed})`);
            if (!isOwnerActive()) return;
            this._renderTrimBlock(info);
            this._updateTokenPanel();
        },
        // Dedup context + durable-memory rescue. chat_session owns AgentMemory access;
        // RollingWindow only calls these providers (kierunek zależności jak dziś).
        // Szkielet kompresji (agent>global>factory) też jest w tej paczce.
        ...buildOwnerWindowOptions(this, ownerAgentName, isOwnerActive, () => rollingWindow.compressionChoice,
            () => rollingWindow),
    });
    created = rollingWindow;
    return rollingWindow;
}

/**
 * Dopisz streszczenie do pliku rozmowy, żeby przeżyło restart. Wiadomości zostają w pliku wszystkie, także te, które
 * ono zastąpiło w czasie awarii dysku. Błąd zapisu nie jest komunikatem: streszczenie czeka na następny udany zapis.
 */
async function saveContextSummary(view: ChatViewLike, window: RollingWindow): Promise<void> {
    conversationFile(window).summaryWaits = true;
    const tab = conversationTab(view, window);
    if (!tab?.sessionPath) return;
    try {
        await completeSessionFile.call(view, tab.agentName, window, { path: tab.sessionPath, epoch: tab.sessionEpoch ?? null });
    } catch (e) {
        log.warn('Chat', `Conversation summary waits for the session file: ${(e as Error)?.message || String(e)}`);
    }
}

/** Rozmowa większa niż okno streszcza się już przy wczytywaniu, zanim ma zakładkę. Wołać, gdy ją dostanie. */
async function saveWaitingSummary(view: ChatViewLike, window: RollingWindow): Promise<void> {
    if (conversationFile(window).summaryWaits) await saveContextSummary(view, window);
}

async function writeSummary(view: ChatViewLike, window: RollingWindow): Promise<void> {
    const file = conversationFile(window), tab = conversationTab(view, window);
    if (!file.summaryWaits || !tab?.sessionPath || !window.conversationSummary) return;
    // Następne streszczenie, które powstanie w trakcie tego zapisu, zgłosi się samo.
    file.summaryWaits = false;
    try {
        await resolveOwnerMemory(view.plugin?.agentManager, tab.agentName)?.appendContextSummary?.(tab.sessionPath, {
            text: window.conversationSummary, count: window.summarizationCount, emergency: window._lastSummarizationWasEmergency,
            kept: window.messages.length, replaced: file.replaced,
        }, tab.sessionEpoch ?? null, removalContexts.get(window));
    } catch (e) {
        file.summaryWaits = true;
        log.warn('Chat', `Conversation summary not saved to the session file: ${(e as Error)?.message || String(e)}`);
    }
}

/**
 * Build emergency task context for summarization.
 */
export function _buildEmergencyTaskContext(this: ChatViewLike, agentName?: string | null) {
    const parts = [];

    // Ścieżka sesji do promptu awaryjnego = sesja WŁAŚCICIELA okna (inaczej kompresja
    // agenta X obiecywałaby modelowi plik sesji agenta Y).
    const sessionPath = resolveOwnerMemory(this.plugin?.agentManager, agentName ?? null)?.activeSessionPath;
    if (sessionPath) {
        parts.push(tm('chat.session.full_saved', { path: sessionPath }));
    }

    // Emergency-kontekst listuje AKTYWNĄ listę `todo` (live-widok). Plany są artefaktami
    // w vaulcie (aktywny idzie do promptu osobno przez activeArtifactId).
    const todo = this._activeTodoState;
    if (todo?.items?.length) {
        const done = todo.items.filter((i) => i.checked || i.done).length;
        const total = todo.items.length;
        const lines = [`📋 TODO "${todo.title || tm('chat.todo.panel_title')}" (${done}/${total} ${tm('prompt.dt.done')}):`];
        for (const item of todo.items) {
            lines.push(`  ${(item.checked || item.done) ? '✅' : '⬜'} ${String(item.text)}`);
        }
        parts.push(lines.join('\n'));
    }

    return parts.join('\n\n');
}
