import { Notice, type App } from 'obsidian';
import { SaveSessionWorkflow, CostLog, normalizeUsage } from '../../memory/index.js';
import type { SaveSessionOutcome, SaveSessionPrep, SessionMessageLike, StreamChatModelLike } from '../../memory/index.js';
import { SaveSessionModal } from '../SaveSessionModal.js';
import { isSessionViewAlive, promptSessionDecision } from '../sessionViewLifecycle.js';
import type { SessionViewLifetime } from '../sessionViewLifecycle.js';
import { createModelForRole, getAccountRefusal, resolveModelSelection } from '../../models/index.js';
import { startConsolidationRun } from '../consolidationRunner.js';
import { isOnAccount } from '../accountCost.js';
import { getLimits } from '../../../config/limits.js';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import type { Agent } from '../../agents/index.js';
import type { CrystalNoticeOptions } from '../../../core/index.js';
import type { ResolverAgentLike, ResolverPluginLike } from '../../models/index.js';
import { forgetStoredChoice } from '../modelChoiceStore.js';
import { forgetClosedTab } from '../closedTabs.js';
import { isLedLocally, mayUseConversationModel } from '../cloudConsent.js';
import { isArchiving, lockForArchive } from '../archiveLock.js';
import { conversationAgent, conversationMemory, goneAgentName } from '../conversationAgent.js';
import type { ArchiveLock } from '../archiveLock.js';
import { resultsForArchive } from '../undeliveredResults.js';
import type { SubResultRuntime } from '../undeliveredResults.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';
// Zgoda sesyjna (`sessionWriteConsent`, pole instancji `MCPClient`) - patrz
// `applyPostArchiveAction`, druga droga zakończenia sesji obok `handleNewSession` (chat_session.ts).
import type { MCPClient } from '../../tools/index.js';

type ErrLike = { message?: string };

export function describeAnalysisFailure(error: unknown): string {
    const fields = error && typeof error === 'object' ? error as { code?: unknown; name?: unknown; message?: unknown } : {};
    if (fields.code === 'stream_stalled') return t('modal.save_session.analysis_timeout');
    if (fields.code === 'aborted') return t('modal.save_session.analysis_aborted');
    const name = typeof fields.name === 'string' ? fields.name : '';
    const message = typeof fields.message === 'string' ? fields.message : String(error);
    const normalized = message.toLowerCase();
    if (name === 'AbortError' || normalized.includes('abort')) return t('modal.save_session.analysis_aborted');
    if (normalized.includes('timeout') || normalized.includes('timed out')) return t('modal.save_session.analysis_timeout');
    return t('modal.save_session.analysis_failed_generic');
}

type WorkflowAgentMemory = ConstructorParameters<typeof SaveSessionWorkflow>[0];
type SaveSessionDecision = Awaited<ReturnType<SaveSessionModal['prompt']>>;
type ConsolidationAgentMemory = NonNullable<Parameters<typeof startConsolidationRun>[0]['agentMemory']>;

type AgentMemoryLike = WorkflowAgentMemory & {
    agentName: string;
    activeSessionPath?: string | null;
    sessionEpoch?: string | null;
    setActiveSessionIdentity?(path: string | null, epoch: string | null): void;
    vault: WorkflowAgentMemory['vault'] & {
        adapter: WorkflowAgentMemory['vault']['adapter'] & {
            read(path: string): Promise<string>;
        };
    };
    _persistActiveSession?(): Promise<unknown>;
    startActiveSession(agentName: string): Promise<string>;
};

interface ChatTabLike {
    isActive?: boolean;
    sessionPath?: string | null;
    sessionId?: string;
    sessionName?: string;
    sessionLabel?: string;
    sessionEpoch?: string | null;
    agentName?: string;
    formerSessions?: { agentName: string; sessionPath: string }[];
}

interface RollingWindowLike {
    messages?: SessionMessageLike[];
    modelChoice?: ConversationModelChoice;
}

interface SaveSessionView extends SessionViewLifetime {
    app: App;
    chatTabs: ChatTabLike[];
    rollingWindow?: RollingWindowLike;
    tokenTracker?: { clear?(): void };
    resetInputArea?(): void;
    input_area?: HTMLTextAreaElement;
    _finishHiddenArchive?(tab: ChatTabLike, action: string): void;
    _closeArchivedTab?(): Promise<void>;
    _releaseTabKey?(tab: ChatTabLike): string | undefined;
    _stopConversationWork(window: RollingWindowLike): Promise<void>;
    _drainSubTasks?(): void;
    _cancelMessageEdit?(window: RollingWindowLike): void;
    _saveForArchive(window: RollingWindowLike): Promise<string | null>;
    _createRollingWindow(agentName?: string | null): RollingWindowLike;
    render_messages?(): void;
    add_welcome_message?(): void;
    updateTokenCounter?(): void;
    _updateTokenPanel?(): void;
    _tabBarContainer?: HTMLElement | null;
    _renderTabBar(container: HTMLElement): void;
    _resetTodoPanelState?(): void;
    _renderSubTaskStrip?(): void;
}

interface AgentManagerLike {
    getActiveMemory?(): AgentMemoryLike | null;
    /** Pełny profil agenta — `modules/agents` jest jego właścicielem. */
    getActiveAgent?(): Agent | null;
    getAgent?(name: string): Agent | undefined;
    getAgentMemory?(name: string): AgentMemoryLike | null;
    isAgentGone?(name: string): boolean;
    /** Czy agent dostanie przekazanie w następnej rozmowie (brak metody = tak). */
    receivesHandoff?(agent: Agent): boolean;
}

interface PkmAssistantSettings extends Record<string, unknown> {
    limits?: Record<string, unknown>;
}

interface SaveSessionPlugin {
    agentManager?: AgentManagerLike;
    settings?: { pkmAssistant?: PkmAssistantSettings };
    env?: NonNullable<ResolverPluginLike>['env'];
    showCrystalNotice?(message: string, options?: CrystalNoticeOptions): unknown;
    mcpClient?: MCPClient;
    subTaskRegistry?: { pruneSession?(sessionPath: string): unknown; closeSessionThreads?(agentName: string, sessionPath: string): unknown };
}

interface SaveSessionCommandContext {
    view: SaveSessionView;
    plugin: SaveSessionPlugin;
}

interface SaveSessionCommand {
    name: string;
    description: string;
    handler(context: SaveSessionCommandContext, raw?: string): Promise<void>;
}

interface ActiveSessionLike {
    path: string | null | undefined;
    messages: SessionMessageLike[];
    agentName: string;
    artifacts: SessionArtifactLike[];
}

interface SessionArtifactLike {
    title?: string;
    content?: string;
}

interface PrepareWithCancelOptions {
    workflow: SaveSessionWorkflow;
    activeSession: ActiveSessionLike;
    modal: SaveSessionModal;
    decisionPromise: Promise<SaveSessionDecision>;
    plugin: SaveSessionPlugin;
}

type PrepareWithCancelResult =
    | { cancelled: true }
    | { cancelled: false; prep: SaveSessionPrep };

interface ModelCostMetadata {
    modelKey?: string;
    modelId?: string;
    model_name?: string;
}

interface LogSaveSessionCostOptions {
    agentMemory: AgentMemoryLike;
    agentName: string;
    model: ModelCostMetadata | null;
    usage: unknown;
}

export function createSaveSessionCommand(): SaveSessionCommand {
    return {
        name: '/save session',
        get description() { return t('chat.command.save_session'); },
        handler: async (context, raw) => {
            // Tylko komenda schodzi z pola: guzik i anulowanie zostawiają szkic, bo nikt go nie wysłał.
            if (raw && context.view.input_area?.value.trim() === raw) context.view.resetInputArea?.();
            await runSaveSessionFlow(context);
        }
    };
}

/**
 * The canonical Memory v3 save/consolidation flow: LLM proposes brain notes → user reviews in
 * SaveSessionModal → archive the active session → maybe trigger ArchiveWorkflow at threshold.
 *
 * This is the SINGLE consolidation path. It is the `/save session` slash handler AND the
 * target that chat_session.consolidateSession() (🧠 button, /memory, SessionCloseModal "archive")
 * reroutes to. It also owns the result message (saved, cancelled, failed notes); callers only
 * report a thrown error.
 * @param {{view: Object, plugin: Object}} ctx
 */
export async function runSaveSessionFlow({ view, plugin }: SaveSessionCommandContext): Promise<void> {
    if (!isSessionViewAlive(view)) return;
    const agentManager = plugin?.agentManager;
    const conversationView = { chatTabs: view.chatTabs, plugin };
    const gone = goneAgentName(conversationView);
    if (gone) {
        new Notice(t('chat.agent_gone.refused', { agent: gone }), 8000);
        return;
    }
    const agentMemory = conversationMemory<AgentMemoryLike>(conversationView);
    if (!agentMemory) {
        new Notice(t('chat.session.no_active_agent'), 3000);
        return;
    }

    if (isArchiving(view.rollingWindow)) {
        new Notice(t('chat.session.archiving_wait'), 6000);
        return;
    }

    const activeTab = view.chatTabs?.find((tab: ChatTabLike) => tab.isActive);
    let lock: ArchiveLock | null = null;
    try {
        let path = activeTab?.sessionPath || agentMemory.activeSessionPath;
        const conversation = view.rollingWindow;
        const messages = conversation?.messages || [];
        if (!conversation || messages.length === 0) {
            new Notice(t('modal.save_session.empty'), 3000);
            return;
        }

        // TS-boundary: `modules/models` czyta agenta własnym, węższym kontraktem
        // (`ResolverAgentLike`) — to samo zawężenie co w `chat/chat_model.ts`.
        const agentProfile = conversationAgent<Agent>(conversationView);
        const activeAgent = agentProfile as ResolverAgentLike;
        // Memory v3 LLM proposal: hand the workflow the agent + main-role model so it can run
        // save_session_prompt against transcript+brain.md. Both may be null on cold startup —
        // workflow falls back to regex proposeNotes() in that case (graceful degradation).
        let mainModel = null;
        // /save session (i jego dwaj wolacze - guzik konsolidacji 🧠 oraz SessionCloseModal
        // "archive") to operacja W TLE wzgledem aktywnej tury czatu tego samego agenta - nie jest
        // zarejestrowana w StreamingManager jako stream, wiec shouldUseFreshModel(localTurns, globalActiveStreams)
        // nie ma tu czego policzyc bez dorabiania nowego licznika. Ta sama semantyka co
        // profile_memory._runArchiveWorkflow: zawsze callerSkipCache=true. Koszt to jedna
        // konstrukcja adaptera na wywolanie flow (nie per request do API), za to zero ryzyka
        // dzielenia instancji z aktywna tura czatu w trakcie jej stream().
        // Propozycje czytają tę rozmowę, więc idą jej modelem. Niedostępny = droga bez modelu
        // (regex), a nie cichy wybór innego dostawcy.
        // Odmowa wysłania lokalnej rozmowy do chmury też prowadzi drogą bez modelu.
        const chosenModel = view.rollingWindow?.modelChoice?.model;
        const consent = mayUseConversationModel(view);
        const maySend = consent === true || await consent;
        if (!isSessionViewAlive(view)) return;
        try {
            mainModel = !maySend ? null : createModelForRole(plugin, 'main', activeAgent, null, true, chosenModel);
        } catch {
            // Model factory may throw when no API key is configured — fall back to regex.
            mainModel = null;
        }

        const refusal = maySend && !mainModel
            ? getAccountRefusal(plugin, (chosenModel ?? resolveModelSelection(plugin, 'main', activeAgent))?.platform) : null;
        if (refusal) new Notice(refusal, 8000);

        // BEZ `archiveWorkflow` — `applyDecision` zwraca `shouldTriggerArchive`, a przebieg
        // odpalamy przez `startConsolidationRun`: nieblokujący, z modalem przebiegu i paskiem statusu.
        // Istnieje jedna droga konsolidacji.
        const workflow = new SaveSessionWorkflow(agentMemory, {
            app: view.app,
            settings: plugin?.settings?.pkmAssistant || {},
            agent: activeAgent,
            model: mainModel as unknown as StreamChatModelLike | null,
        });

        const activeSession = {
            path,
            messages,
            agentName: activeAgent?.name || agentMemory.agentName,
            artifacts: collectSessionArtifacts(plugin, messages)
        };

        // UX: modal otwiera się NATYCHMIAST w stanie loading, propozycje dolatują potem.
        const modal = new SaveSessionModal(view.app, {
            state: 'loading',
            agentName: activeSession.agentName,
            messageCount: messages.length
        });
        const decisionPromise = promptSessionDecision(view, modal, { action: 'cancel', notes: [], brainUpdates: [] });

        // „Anuluj" anuluje — wyścig decyzji usera ze strzałem do modelu + AbortSignal.
        const prepared = await prepareWithCancel({ workflow, activeSession, modal, decisionPromise, plugin });
        if (!isSessionViewAlive(view)) return;
        if (prepared.cancelled) {
            new Notice(t('modal.save_session.cancelled'), 4000);
            return;
        }

        const prep = prepared.prep;
        // Koszt strzału propozycji księgujemy TU, zaraz po udanej analizie — tokeny spaliły się
        // niezależnie od tego, czy user zatwierdzi notatki, czy kliknie „Anuluj" w oknie przeglądu.
        // Jedno wywołanie LLM = jeden wpis, więc (inaczej niż w konsolidacji) nie ma delty do liczenia.
        logSaveSessionCost({ agentMemory, agentName: activeSession.agentName, model: mainModel, usage: prep.usage });
        modal.setProposals({
            agentName: activeSession.agentName,
            messageCount: messages.length,
            notes: prep.notes,
            brainUpdates: prep.brainUpdates,
            // Agent bez pamięci w prompcie przekazania nie przeczyta: okno go nie obiecuje, a bez
            // tekstu w decyzji nic się nie zapisze.
            handoff: agentProfile && agentManager!.receivesHandoff?.(agentProfile) === false ? '' : prep.handoff,
            llmDriven: prep.llmDriven,
            modelSilent: !prep.llmDriven
        });

        const decision = await decisionPromise;
        if (!isSessionViewAlive(view)) return;
        if (decision.action === 'cancel') {
            new Notice(t('modal.save_session.cancelled'), 4000);
            return;
        }
        // Od teraz ta rozmowa nie przyjmuje zmian, a to, co ma w locie, staje i dopisuje swój fragment.
        lock = lockForArchive(conversation);
        if (!lock) return;
        await view._stopConversationWork(conversation);
        // Archiwum powstaje z pliku, a okno zaraz zniknie: bez pełnego zapisu nie ma archiwizacji.
        path = await view._saveForArchive(conversation);
        if (!isSessionViewAlive(view)) return;
        // Once admitted, the memory transaction finishes its file/state bookkeeping.
        // A closing view must never apply its subsequent UI action.
        const result = path ? await workflow.applyDecision({ ...activeSession, ledLocally: isLedLocally(view, conversation, activeAgent),
            subResults: resultsForArchive(plugin as SubResultRuntime, { agentName: agentMemory.agentName, sessionPath: path, sessionEpoch: activeTab?.sessionEpoch, former: activeTab?.formerSessions }) }, { ...prep, sessionPath: path }, decision) : null;
        if (!result?.archivedPath) {
            if (isSessionViewAlive(view)) new Notice(t('modal.save_session.not_archived'), 8000);
            return;
        }
        lock.archived();
        view._cancelMessageEdit?.(conversation);

        plugin.subTaskRegistry?.pruneSession?.(path!);
        if (isSessionViewAlive(view)) view._renderSubTaskStrip?.();
        await applyPostArchiveAction(view, plugin, agentMemory, result, path, activeTab);
        if (!isSessionViewAlive(view)) return;
        // `applyDecision` (modules/memory) nie przerywa się na padzie
        // jednej notatki — reszta pętli (rebuildBrainIndex, archiveActiveSession) dochodzi do końca,
        // a padnięte pozycje wracają w `result.noteFailures`. Bezwarunkowy Notice „gotowe" zamieniałby
        // tę widoczną awarię w CICHĄ utratę notatki, którą user właśnie zatwierdził w modalu — więc
        // niepusta lista dostaje WŁASNY, dłuższy Notice zamiast wspólnego „done".
        if (result.noteFailures && result.noteFailures.length > 0) {
            const names = result.noteFailures.map(f => f.name || '(bez nazwy)').join(', ');
            new Notice(t('modal.save_session.notes_failed', { count: result.noteFailures.length, names }), 8000);
        } else if (result.memoryIncomplete) {
            new Notice(t('modal.save_session.memory_incomplete'), 8000);
        } else {
            new Notice(t('modal.save_session.done'), 4000);
        }
        if (result.shouldTriggerArchive) {
            // Zamiast notice'a „Czas na konsolidację pamięci" PO cichej kaskadzie — realny
            // przebieg z modalem, paskiem statusu i notice'em startowym PRZED pierwszym strzałem.
            // Konsolidacja obejmuje wiele rozmów, więc zostaje przy modelu domyślnym. Tej ani innych
            // prowadzonych lokalnie do chmury nie wyśle: mają znak w archiwum (`consolidationRunner`).
            let consolidationModel = mainModel;
            if (chosenModel || !maySend) {
                try { consolidationModel = createModelForRole(plugin, 'main', activeAgent, null, true); }
                catch { consolidationModel = null; }
            }
            // Podsumowania sklejone bez modelu zostałyby na stałe. Materiał poczeka na następny zapis po zalogowaniu.
            const signIn = consolidationModel ? null : getAccountRefusal(plugin, resolveModelSelection(plugin, 'main', activeAgent)?.platform);
            if (signIn) {
                if (!refusal) new Notice(signIn, 8000);
                return;
            }
            startConsolidationRun({
                plugin,
                app: view.app,
                agentMemory: agentMemory as unknown as ConsolidationAgentMemory,
                agent: activeAgent,
                model: consolidationModel,
                settings: plugin?.settings?.pkmAssistant || {},
                // Trigger automatyczny (próg / idle-scheduler). Pusty plan = cisza, nie notice
                // po każdym zapisie sesji.
                source: 'auto',
                // Konsolidacja opcjonalna: które gałęzie planu wpuścić — polityka DWÓCH wyłączników
                // usera (`resolveAutoConsolidationPolicy`), policzona razem z `shouldTriggerArchive`
                // w `SaveSessionWorkflow.applyDecision`. Ręczny guzik w profilu agenta NIE przechodzi
                // przez to wywołanie — zostaje bez `include`, czyli pełny plan.
                include: result.consolidationInclude,
            }).catch((e: unknown) => {
                log.error('SaveSession', `Start konsolidacji padł: ${(e as ErrLike)?.message || String(e)}`);
                new Notice(t('memory.consolidation.notice_error', { reason: (e as ErrLike)?.message || String(e) }), 6000);
            });
        }
    } finally {
        lock?.release();
        // Wynik suba odmówiony w czasie archiwizacji wraca, gdy rozmowa jednak została.
        if (lock && !isArchiving(view.rollingWindow) && isSessionViewAlive(view)) view._drainSubTasks?.();
    }
}

/**
 * Faza propozycji z DZIAŁAJĄCYM anulowaniem.
 *
 * Bez tego klik „Anuluj" zamykałby tylko okno, a strzał do modelu leciałby dalej w tle i po
 * minucie kończyłby się w próżni. Decyzja usera ściga się ze strzałem, a przegrany strzał
 * dostaje `abort()` tą samą drogą, co Stop w czacie. Pad, zwis ani błąd modelu nie spada po cichu na
 * regexy: modal pokazuje kategorię błędu (przerwanie, timeout albo inny błąd), bez surowej przyczyny
 * (szczegóły są w logu), a user wybiera ponowienie, przejście dalej bez notatek modelu albo anulowanie.
 *
 * @returns {Promise<{cancelled: boolean, prep?: Object}>}
 */
async function prepareWithCancel({ workflow, activeSession, modal, decisionPromise, plugin }: PrepareWithCancelOptions): Promise<PrepareWithCancelResult> {
    const stallTimeoutMs = getLimits(plugin?.settings || {}).chat_stream_stall_timeout_ms;
    const cancelled = decisionPromise.then(() => ({ type: 'cancelled' as const }));

    for (;;) {
        const controller = new AbortController();
        const attempt = workflow.prepareProposals(activeSession, {
            onChunk: () => modal.noteChunk(),
            onWaiting: waiting => modal.noteWaiting(waiting),
            signal: controller.signal,
            watchdog: stallTimeoutMs > 0 ? { timeoutMs: stallTimeoutMs } : undefined,
        });

        const outcome = await Promise.race([
            cancelled,
            attempt.then((prep: SaveSessionPrep) => ({ type: 'prep' as const, prep }), (error: unknown) => ({ type: 'error' as const, error })),
        ]);

        if (outcome.type === 'prep' && !outcome.prep.modelError) return { cancelled: false, prep: outcome.prep };
        if (outcome.type === 'cancelled') {
            controller.abort(); // strzał w locie kończy się natychmiast, nie mieli w tle
            return { cancelled: true };
        }

        // Pad, zwis albo błąd: zostajemy w oknie, zanim user zarchiwizuje rozmowę bez notatek i przekazania.
        const error = outcome.type === 'prep' ? outcome.prep.modelError : outcome.error;
        log.warn('SaveSession', `Analiza sesji padła: ${(error as ErrLike)?.message || String(error)}`);
        const choice = modal.awaitRetry(describeAnalysisFailure(error));
        const next = await Promise.race([cancelled, choice.then(type => ({ type }))]);
        if (next.type === 'cancelled') return { cancelled: true };
        if (next.type === 'skip') return { cancelled: false, prep: await workflow.prepareProposals(activeSession, { skipModel: true }) };
    }
}

/**
 * Wpis kosztu za JEDEN strzał propozycji `/save session`.
 *
 * `CostLog` obejmuje też ten strzał (nie tylko konsolidację pamięci, `memory-consolidation`) —
 * bez tego modal kosztów milczałby o wywołaniu LLM, które leci przy KAŻDYM zapisie sesji. Ścieżka
 * regexowa (brak modelu / awaria) nie ma `usage` → nie ma czego księgować, wychodzimy cicho.
 * Zapis jest best-effort: `CostLog.append` sam nie rzuca, a my dodatkowo nie czekamy na dysk
 * (dziennik kosztów nie może opóźniać okna).
 */
function logSaveSessionCost({ agentMemory, agentName, model, usage }: LogSaveSessionCostOptions): void {
    const totals = normalizeUsage(usage);
    if (!totals || (totals.inputTokens === 0 && totals.outputTokens === 0)) return;
    new CostLog(agentMemory.vault).append({
        agent: agentName || agentMemory.agentName,
        role: 'save-session',
        model: model?.modelKey || model?.modelId || model?.model_name || 'unknown',
        input_tokens: totals.inputTokens,
        output_tokens: totals.outputTokens,
        cached_tokens: totals.cachedTokens,
        ...(isOnAccount(model) ? { cost_usd: 0 } : {}),
    }).catch((e: unknown) => log.warn('SaveSession', `CostLog append padło: ${(e as ErrLike)?.message || String(e)}`));
}

function collectSessionArtifacts(_plugin: SaveSessionPlugin, _messages: SessionMessageLike[]): SessionArtifactLike[] {
    // Nie ma czego zbierać. Artefakty żywe są własnymi notatkami w vaulcie (nie „kontekstem sesji"), a
    // todo to jednorazówka. Propozycje pamięci z transkryptu ("pamiętaj że X") idą przez
    // SaveSessionWorkflow.proposeNotes — to jedyne źródło, któremu ufamy.
    return [];
}

// `export` WYŁĄCZNIE dla testu w tym samym katalogu (`save_session.archiveNewConsent.test.ts`,
// import względny - nie przez barrel modułu) - reszta pliku importuje ją bez `export`owania,
// bo AVA teraz umie zaimportować cały ten plik (atrapa `obsidian` z harnessu, 2026-09-11).
export async function applyPostArchiveAction(
    view: SaveSessionView,
    plugin: SaveSessionPlugin,
    agentMemory: AgentMemoryLike,
    result: SaveSessionOutcome,
    closingSessionPath: string | null | undefined,
    archivedTab: ChatTabLike | undefined = view.chatTabs?.find((tab: ChatTabLike) => tab.isActive),
): Promise<void> {
    // Zgoda sesyjna „Nie pytaj więcej w tej sesji o zapisy do tego pliku"
    // (`core/security/SessionWriteConsent.ts`) jest kluczowana `origin.sessionPath` - WSZYSTKIE
    // TRZY warianty tej funkcji (`archive`/`archive_new`/`archive_close`) kończą TĘ sesję, więc
    // gasimy jej zgodę TERAZ, PRZED jakąkolwiek zmianą tożsamości niżej. `closingSessionPath` jest
    // złapany przez wołacza PRZED `workflow.applyDecision` (a więc przed `archiveActiveSession`,
    // które dla akcji plain `archive` samo zeruje `agentMemory.activeSessionPath`) - odczyt TUTAJ,
    // z `agentMemory.activeSessionPath`, byłby już czasem `null`. Druga droga zakończenia sesji
    // obok `handleNewSession` (`modules/chat/chat/chat_session.ts`) - ten sam powód (rozdzielczość
    // MINUTOWA nazwy pliku sesji, patrz `modules/tools/CLAUDE.md`, gotcha „Zgoda na zapis").
    if (closingSessionPath) {
        plugin.mcpClient?.sessionWriteConsent.clearSession(closingSessionPath);
        const closing = view.chatTabs?.find((tab: ChatTabLike) => tab.isActive && tab.sessionPath === closingSessionPath);
        forgetStoredChoice(view.app, closingSessionPath, closing?.sessionEpoch);
        forgetClosedTab(view.app, { path: closingSessionPath, epoch: closing?.sessionEpoch });
        plugin.subTaskRegistry?.closeSessionThreads?.(agentMemory.agentName, closingSessionPath);
    }
    // Session permissions outlive the view; only the UI continuation can be cancelled.
    if (!isSessionViewAlive(view)) return;

    const action = result.action || 'archive';
    const activeTab = view.chatTabs?.find((tab: ChatTabLike) => tab.isActive);
    if (archivedTab && archivedTab !== activeTab) {
        // User przełączył zakładkę w trakcie archiwizacji: rozmowę na wierzchu zostawiamy w spokoju.
        view._finishHiddenArchive?.(archivedTab, action);
        return;
    }

    if (action === 'archive_new') {
        agentMemory.setActiveSessionIdentity?.(null, null);
        if (!agentMemory.setActiveSessionIdentity) agentMemory.activeSessionPath = null;
        await agentMemory._persistActiveSession?.();
        if (!isSessionViewAlive(view)) return;
        const newPath = await agentMemory.startActiveSession(agentMemory.agentName);
        if (!isSessionViewAlive(view)) return;
        if (activeTab) {
            activeTab.sessionPath = newPath;
            activeTab.sessionId = newPath;
            activeTab.sessionName = newPath.split('/').pop();
            activeTab.sessionLabel = undefined;
            activeTab.sessionEpoch = agentMemory.sessionEpoch ?? null;
        }
        resetVisibleChat(view);
        return;
    }

    if (action === 'archive_close') {
        await view._closeArchivedTab?.();
        return;
    }

    // Akcja plain `archive` (bez `_new`/`_close`, czyli TAKŻE `result.action` domyślny).
    // `SaveSessionWorkflow.applyDecision` woła
    // `agentMemory.archiveActiveSession(sessionPath)` bezwarunkowo, DLA KAŻDEJ akcji — a
    // `AgentMemory.archiveActiveSession` zeruje `agentMemory.activeSessionPath` sam, gdy
    // archiwizowana ścieżka zgadza się z aktywną (AgentMemory.ts, `archiveActiveSession`).
    // Bez czyszczenia `activeTab.sessionPath` na zakładce, `_switchTab` (chat_tabs.ts), który
    // czyta `targetTab.sessionPath`, przy KAŻDYM powrocie na tę zakładkę WPISYWAŁBY tę wiszącą
    // ścieżkę z powrotem do `memory.activeSessionPath` — sesja "zmartwychwstawałaby" jako
    // wskaźnik na plik, którego już nie ma (przenosiny do sessions/archive/, przy odczycie
    // 'missing'). Czyścimy te same cztery pola co
    // `archive_new` wyżej, ale BEZ wpisywania nowej wartości — nowa sesja ma powstać
    // leniwie, przy pierwszym kolejnym zdarzeniu (dokładnie jak dla świeżej zakładki
    // w `chat_tabs._initTabs`, która też startuje bez `sessionPath`). Tożsamość zakładki
    // (`chat_tabs._tabKey`) spada z powrotem na `agentName`, a gdy ten klucz ma już inna zakładka tego
    // agenta, `_releaseTabKey` daje własny. Stan zostawiony pod starym kluczem trzymałby okno z archiwum.
    const sessionId = activeTab ? view._releaseTabKey?.(activeTab) : undefined;
    if (activeTab) {
        activeTab.sessionPath = null;
        activeTab.sessionEpoch = null;
        activeTab.sessionId = sessionId;
        activeTab.sessionName = undefined;
        activeTab.sessionLabel = undefined;
    }
    // Zarchiwizowana rozmowa nie może zostać w oknie: następny zapis założyłby jej drugi plik, a
    // ponowna archiwizacja drugą taką samą notatkę. Zakładka zaczyna czystą rozmowę, dla każdego wejścia.
    resetVisibleChat(view);
}

function resetVisibleChat(view: SaveSessionView): void {
    view.rollingWindow = view._createRollingWindow();
    view.tokenTracker?.clear?.();
    view._resetTodoPanelState?.();
    view.render_messages?.();
    view.add_welcome_message?.();
    view.updateTokenCounter?.();
    view._updateTokenPanel?.();
    if (view._tabBarContainer) view._renderTabBar(view._tabBarContainer);
}
