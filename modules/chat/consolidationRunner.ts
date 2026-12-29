/**
 * @module consolidationRunner
 * KONTROLER PRZEBIEGU konsolidacji pamięci: klej między silnikiem
 * (`ConsolidationRun` + `ArchiveWorkflow`, modules/memory) a widokami (modal przebiegu
 * `ConsolidationProgressModal.js` — obok, w tym module — pasek statusu w `core/PKMEnv.js`,
 * kryształowe powiadomienia z `main.js`).
 *
 * Dlaczego klej mieszka w `modules/chat`, a nie w shell albo memory:
 *  - `modules/memory` jest bez UI z założenia (czysty node, testowalny) — nie może wołać modali
 *    ani notice'ów,
 *  - `modules/shell` to widoki; import chatu/pluginu stamtąd robi cykl,
 *  - `modules/chat` JUŻ jest właścicielem triggera (`slash-commands/save_session.js` — próg po
 *    zapisie sesji). Klej ląduje po stronie tego, kto konsolidację odpala — skoro jedyny wołacz
 *    siedzi tutaj, to i okno modalu przebiegu mieszka tutaj.
 *
 * Plik siedzi w KORZENIU modułu (nie w `chat/`, gdzie mieszkają mixiny ChatView) z dwóch powodów:
 * to nie jest mixin prototypu, a `slash-commands/save_session.js` musi go zaimportować — specyfikator
 * `../chat/...` wyglądałby dla ESLinta (`no-restricted-imports`) jak deep import w cudzy moduł.
 *
 * Modal jest ładowany LENIWIE (`await import('./ConsolidationProgressModal.js')`
 * w `openConsolidationModal`). Statyczny import ciągnąłby `obsidian` i przez to CAŁY kontroler —
 * najbardziej stanowy kawałek modułu — nie dawałby się zaimportować w AVA (zero testów). Tak się da:
 * `consolidationRunner.test.js` wstrzykuje atrapę modalu przez `_setModalClassForTests`.
 *
 * Co tu się dzieje:
 *  1. `startConsolidationRun()` — liczy plan z liczników, rejestruje przebieg w `MemoryOpsCenter`,
 *     otwiera modal, odpala generację propozycji W TLE (NIE blokuje powrotu do czatu) i pilnuje
 *     notice'ów: start / koniec / pad kroku / awaryjny fallback bez modelu.
 *  2. `RunController` — to, co modal wywołuje na guzikach: zapis decyzji, „Ponów", „Pomiń",
 *     a po każdej decyzji kaskada L2/L3 (`generateGatedSteps`, wołane 2× — patrz komentarz niżej).
 *  3. Subskrypcja `open_modal_requested` — klik w 🧠 na pasku statusu (i drugi trigger
 *     konsolidacji przy zajętym centrum) otwiera modal TEGO przebiegu, który już leci.
 */
import {
    ArchiveWorkflow,
    ConsolidationRun,
    buildConsolidationPlan,
    listUncoveredArchiveSessions,
    memoryOpsCenter,
    OPS_EVENT,
    CostLog,
    stepLabel,
    isFallbackStep,
    buildRunSummary,
    summaryToText,
    planToText,
    formatDuration,
    formatUsageLine,
    resolveConsolidationThresholds,
    planAutoConsolidation,
    STEP_KIND,
    STEP_STATUS,
} from '../memory/index.js';
import { getLimits } from '../../config/limits.js';
import { knownModelContextTokens } from './modelContextTokens.js';
import { t } from '../../core/i18n/index.js';
import { log } from '../../core/utils/Logger.js';
import { isLocalPlatform } from '../models/index.js';
import { isOnAccount } from './accountCost.js';
import type { App } from 'obsidian';
import type { CrystalNoticeOptions } from '../../core/index.js';
import type { ChatModel } from '../models/index.js';

import type {
    ArchiveSessionInfo,
    BuildPlanInclude,
    ConsolidationRunLike,
    ConsolidationStepLike,
    GenerateOptions,
    GenerationOutcome,
    GatedOutcome,
    OpsEvent,
    RunSummary,
    StepDecision,
    StreamChatModelLike,
} from '../memory/index.js';

/**
 * `App` Obsidiana PRZELOTEM: kontroler nic z niego nie czyta (jedynie porównuje tożsamość
 * i podaje modalowi), a musi zostać node-testowalny — stąd `unknown`, nie typ z `obsidian`.
 */
type RunnerApp = unknown;

/**
 * Model kompresji/dedupu. `ChatModel` (`modules/models`) i `StreamChatModelLike`
 * (`modules/memory`) opisują TEN SAM adapter dwoma kontraktami — kontroler tylko go przenosi
 * (nazwę czyta przez `ModelMetadata`, egzekucję robi `ArchiveWorkflow`).
 */
type RunnerModel = ChatModel | StreamChatModelLike | null;
type ErrLike = { message?: string };
type WorkflowAgentMemory = ConstructorParameters<typeof ArchiveWorkflow>[0];
type WorkflowOptions = NonNullable<ConstructorParameters<typeof ArchiveWorkflow>[1]>;
type RunnerSettings = NonNullable<WorkflowOptions['settings']> & {
    memoryV3BrainNotesThreshold?: number;
    model_context_limits?: Record<string, Record<string, number>>;
    pkmAssistant?: { model_context_limits?: Record<string, Record<string, number>> };
};
type RunnerAgent = NonNullable<WorkflowOptions['agent']>;
type StallInfo = Parameters<NonNullable<GenerateOptions['onStall']>>[0];

type RunnerAgentMemory = WorkflowAgentMemory & {
    listUncoveredArchiveSessions(): Promise<ArchiveSessionInfo[]>;
    stateManager: WorkflowAgentMemory['stateManager'] & {
        read(): Promise<{ brain_notes_limit?: number }>;
    };
};

/** Opcje powiadomienia — kanoniczny kształt należy do `core/runtime/contracts.ts`. */
type NoticeOptions = CrystalNoticeOptions;

interface PluginLike {
    showCrystalNotice?(message: string, options?: NoticeOptions): unknown;
}

interface ModelMetadata {
    modelKey?: string;
    modelId?: string;
    model_name?: string;
}

interface LoggedUsage {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
}

interface RunControllerOptions {
    plugin: PluginLike;
    app: RunnerApp;
    run: ConsolidationRun;
    workflow: ArchiveWorkflow;
    agentMemory: RunnerAgentMemory;
    agentName: string;
    model?: RunnerModel;
    settings: RunnerSettings;
}

interface ConsolidationModalOptions {
    run: ConsolidationRun;
    controller?: RunController;
    agentName: string;
    onClosed(): void;
}

interface ConsolidationModalLike {
    run: ConsolidationRun | null;
    open(): void;
    close(): void;
}

interface ConsolidationModalConstructor {
    new (app: RunnerApp, options: ConsolidationModalOptions): ConsolidationModalLike;
}

interface StartConsolidationOptions {
    plugin: PluginLike;
    app: RunnerApp;
    agentMemory?: RunnerAgentMemory | null;
    agent?: RunnerAgent | null;
    model?: RunnerModel;
    settings?: RunnerSettings;
    source?: 'auto' | 'manual';
    /**
     * Które gałęzie planu budować — polityka wyłączników auto-konsolidacji
     * (`resolveAutoConsolidationPolicy`/`planAutoConsolidation`, `modules/memory/consolidationStatus.ts`),
     * przekazana przez `SaveSessionWorkflow.applyDecision` → `save_session.ts` dla `source:'auto'`.
     * Brak (guzik ręczny w profilu agenta, `source:'manual'`) = pełny plan, zachowanie sprzed tej
     * opcji.
     */
    include?: BuildPlanInclude;
}

/** Kontrolery żyjące per przebieg — modal odnajduje swój przez aktywny run z centrum. */
const CONTROLLERS = new WeakMap<ConsolidationRun, RunController>();

/** Jedno okno na raz + jedna subskrypcja „otwórz modal" na cały plugin. */
let openModal: ConsolidationModalLike | null = null;
let openerUnsubscribe: (() => void) | null = null;
/** Obiekt `app`, z którym zasubskrybowano opener (dev-reload pluginu podstawia nowy). */
let openerApp: RunnerApp = null;
/** Atrapa klasy modalu dla testów — produkcja bierze klasę leniwym importem z shella. */
let modalClassOverride: ConsolidationModalConstructor | null = null;

/**
 * TYLKO DLA TESTÓW: podmienia klasę modalu przebiegu (`null` = powrót do leniwego importu).
 * Produkcyjne API (`startConsolidationRun`) nie zmienia przez to kształtu.
 */
export function _setModalClassForTests(cls: ConsolidationModalConstructor | null): void {
    modalClassOverride = cls || null;
}

/**
 * Pliki L1/L2, które NAPRAWDĘ nadają się na paczkę wyżej — czyli te, których nie wchłonęło
 * jeszcze żadne L2/L3 (backlink `l1_files:`/`l2_files:`, patrz gotcha 17 w `modules/memory`).
 *
 * Ten sam gest co `listUncoveredSessions` niżej i z tego samego powodu: generator
 * (`ArchiveWorkflow._listUncoveredL1/2`) bierze DOKŁADNIE ten materiał, więc plan liczony po
 * gołym listingu folderu obiecywałby kroki, które generator i tak odrzuca jako
 * `not_enough_l1`/`not_enough_l2`. Tu boli to bardziej niż na szczeblu sesji: **L1 nie ubywają
 * po wejściu do L2 (kasuje je dopiero kaskada L3), a L2 nie ubywają nigdy** — gołe liczniki
 * rosłyby w nieskończoność, więc pusty krok wisiałby w KAŻDYM przebiegu.
 *
 * Rzut listowania = pusta lista = 0 kroków. Lepiej nie zaplanować L2/L3 niż zaplanować w ciemno.
 */
async function listUncoveredSummaries(
    agentMemory: RunnerAgentMemory,
    level: 'l1' | 'l2',
): Promise<Array<{ path: string; name: string; local_model?: boolean }>> {
    try {
        return level === 'l1'
            ? await agentMemory.listUncoveredL1s()
            : await agentMemory.listUncoveredL2s();
    } catch (e) {
        log.warn('ConsolidationRunner', `Listowanie niepokrytych ${level.toUpperCase()} padło: ${(e as ErrLike)?.message || String(e)} — plan bez tego szczebla`);
        return [];
    }
}

/**
 * Sesje archiwum, które NAPRAWDĘ nadają się na nową paczkę L1 — czyli te bez stempla
 * `covered_by_l1`. Generator paczek (`ArchiveWorkflow._listSessionsForL1`) bierze dokładnie ten
 * sam materiał; gdyby plan liczył WSZYSTKIE pliki archiwum, obiecywałby paczki, które generator
 * i tak odrzuca jako `not_enough_sessions` (modal z krokami, z których nic nie wynika).
 *
 * Zwracamy LISTĘ, nie licznik: ta sama lista jedzie potem do workflow (`archiveSessions`), żeby
 * stat() + read() frontmattera per plik archiwum nie leciały drugi raz na starcie generacji.
 *
 * Rzut listowania = pusta lista = 0 paczek. Lepiej nie zaplanować L1 niż zaplanować w ciemno —
 * reszta planu (dedup / L2 / L3) i tak powstaje z osobnych liczników.
 */
async function listUncoveredSessions(agentMemory: RunnerAgentMemory): Promise<ArchiveSessionInfo[]> {
    try {
        return await listUncoveredArchiveSessions(agentMemory);
    } catch (e) {
        log.warn('ConsolidationRunner', `Listowanie niepokrytych sesji padło: ${(e as ErrLike)?.message || String(e)} — plan bez paczek L1`);
        return [];
    }
}

/** Timeout zwisu wspólny z czatem - `chat_stream_stall_timeout_ms`. */
function stallTimeoutMs(settings: RunnerSettings): number {
    const full = settings?.pkmAssistant ? settings : { pkmAssistant: settings || {} };
    return getLimits(full).chat_stream_stall_timeout_ms;
}

function modelNameOf(model: RunnerModel | undefined): string | null {
    return (model as ModelMetadata)?.modelKey || (model as ModelMetadata)?.modelId || (model as ModelMetadata)?.model_name || null;
}

function notice(plugin: PluginLike | null | undefined, message: string, opts: NoticeOptions = {}): void {
    try {
        plugin?.showCrystalNotice?.(message, opts);
    } catch (e) {
        log.warn('ConsolidationRunner', `notice failed: ${(e as ErrLike)?.message || String(e)}`);
    }
}

/**
 * Kontroler jednego przebiegu. Modal jest głupi — cała robota (zapis, retry, bramka L2/L3,
 * notice, koszt) jest tutaj.
 */
class RunController {
    declare plugin: PluginLike;
    declare app: RunnerApp;
    declare run: ConsolidationRun;
    declare workflow: ArchiveWorkflow;
    declare agentMemory: RunnerAgentMemory;
    declare agentName: string;
    declare model: RunnerModel | undefined;
    declare settings: RunnerSettings;
    declare _finished: boolean;
    declare _fallbackNotified: Set<string>;
    declare _failNotified: Set<string>;
    declare _loggedUsage: LoggedUsage;
    declare _llmOptions: GenerateOptions;
    /**
     * Modal jest zamknięty W TEJ CHWILI (bug recenzji #7 „okno zamknięte podczas generowania").
     * `onModalClosed()` na razie próbuje wyciszyć od razu (krok L1 może już być
     * `awaiting_review`), ale gdy krok wciąż `running`/`pending`, flaga zostaje uzbrojona i
     * `advance()` (wołane na końcu KAŻDEJ mutacji — `generate`/`retry`/`applyDecision`/`skip`)
     * sprawdza ją znowu za każdym razem, aż L1 naprawdę dojdzie do `awaiting_review` - wtedy
     * wycisza RAZ i gasi flagę. Otwarcie okna (`onModalOpened`) rozbraja flagę - user, który
     * wrócił i PATRZY na modal, ma normalną szansę zdecydować.
     */
    declare _windowClosed: boolean;

    constructor({ plugin, app, run, workflow, agentMemory, agentName, model, settings }: RunControllerOptions) {
        this.plugin = plugin;
        this.app = app;
        this.run = run;
        this.workflow = workflow;
        this.agentMemory = agentMemory;
        this.agentName = agentName;
        this.model = model;
        this.settings = settings || {};
        this._finished = false;
        this._fallbackNotified = new Set();
        this._failNotified = new Set();
        this._windowClosed = false;
        /** Ile tokenów już poszło do CostLog — przebieg może się domknąć kilka razy (Ponów). */
        this._loggedUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
        this._llmOptions = {
            stallTimeoutMs: stallTimeoutMs(this.settings),
            onStall: (info: StallInfo) => this._onStall(info),
        };
    }

    getModelName(): string | null { return modelNameOf(this.model); }

    /** Nazwa do wyceny w linii kosztu. Na abonamencie brak, więc zostają same tokeny. */
    getPricedModelName(): string | null { return isOnAccount(this.model) ? null : this.getModelName(); }

    /** Generacja propozycji dla całego planu — odpalana raz, w tle, po starcie przebiegu. */
    async generate(): Promise<GenerationOutcome> {
        const outcome = await this.workflow.runWithRun(this.run, this._llmOptions);
        this._reportOutcome(outcome); // najpierw pady/fallbacki, dopiero potem ewentualny „gotowe"
        // Gdy WSZYSTKIE paczki L1 odpadły (za mało sesji), nikt nie kliknie decyzji — a bez
        // decyzji nikt nie zdejmie kłódki z L2/L3. Dlatego kaskadę ruszamy też tutaj.
        await this.advance();
        return outcome;
    }

    /**
     * Przebieg wraca do gry po tym, jak raz się już domknął (krok `failed` liczy się jako
     * rozstrzygnięty, więc „Ponów"/decyzja po podsumowaniu wskrzesza robotę). Bez tego wskaźnik
     * na pasku by nie wrócił, a drugie domknięcie nie dałoby ani notice'a, ani wpisu kosztu.
     */
    _resume(): void {
        this._finished = false;
        if (!memoryOpsCenter.getActiveRun()) memoryOpsCenter.startRun(this.run);
    }

    /** Zapis decyzji usera dla jednego kroku, a potem kaskada w górę. */
    async applyDecision(stepId: string, decision: StepDecision): Promise<void> {
        this._resume();
        try {
            await this.workflow.applyStepDecision(this.run, stepId, decision);
        } catch (e) {
            log.error('ConsolidationRunner', `applyStepDecision(${stepId}) padło: ${(e as ErrLike)?.message || String(e)}`);
        }
        await this.advance();
    }

    /**
     * „Ponów" dla kroku, który padł. Dwa różne pady, dwa różne lekarstwa:
     *  - pad przy ZAPISIE (krok ma już decyzję usera) → powtarzamy sam zapis. Inaczej ponowna
     *    generacja spaliłaby kolejny strzał LLM i wyrzuciła edycje usera do kosza.
     *  - pad przy GENEROWANIU propozycji (zwis 2×, błąd modelu) → `retryStep` odpala ten sam
     *    generator z tym samym oknem paczki (`startStep` w środku zeruje budżet auto-ponowień).
     */
    async retry(stepId: string): Promise<void> {
        this._resume();
        this._failNotified.delete(stepId); // pad po ponowieniu ma znowu krzyknąć
        const step = this.run.getStep(stepId);
        try {
            if (step?.decision) {
                await this.workflow.applyStepDecision(this.run, stepId, step.decision);
            } else {
                this._reportOutcome(await this.workflow.retryStep(this.run, stepId, this._llmOptions));
            }
        } catch (e) {
            log.error('ConsolidationRunner', `retry(${stepId}) padło: ${(e as ErrLike)?.message || String(e)}`);
        }
        await this.advance();
    }

    /** „Pomiń" — świadome odpuszczenie kroku (odblokowuje bramkę L2/L3). */
    async skip(stepId: string): Promise<void> {
        this._resume();
        const step = this.run.getStep(stepId);
        try {
            this.run.skipStep(stepId, 'rejected_by_user');
            // Wyciszenie — ten sam gest co odrzucenie w modalu review (`applyDecision` niżej ->
            // `ArchiveWorkflow.applyStepDecision`), tyle że guzik „Pomiń" NIE przechodzi przez
            // `applyStepDecision` (nie ma decyzji do zapisania, tylko świadome odpuszczenie).
            if (step) await this.workflow.onStepRejected(step.kind, this.run);
        } catch (e) {
            log.warn('ConsolidationRunner', `skip(${stepId}): ${(e as ErrLike)?.message || String(e)}`);
        }
        await this.advance();
    }

    /**
     * Modal przebiegu się zamknął. Krok L1 wciąż `awaiting_review` (user nie zdążył albo nie
     * chciał zdecydować) liczy się jak odrzucenie — bez tego próg konsolidacji przebijałby się
     * przy KAŻDYM kolejnym zapisie sesji, dopóki user nie wróci klikiem w 🧠 (przebieg dalej żyje
     * w tle, patrz docstring `ConsolidationProgressModal`). Fire-and-forget: `onClose()` w modalu
     * jest synchroniczne, więc nie ma na co czekać tutaj.
     *
     * Krok w stanie `awaiting_review` NIE jest ani `isSettled()`, ani `isRunStuck()` (patrz
     * `consolidationRunState.ts`) — bez tego haka zamknięcie okna w tym stanie NIC by nie
     * wyciszyło, poprawnie zgodnie z "normalna przerwa, user może wrócić", ale user, który
     * WCALE nie wraca, dostawałby to samo pytanie o konsolidację przy każdym kolejnym zapisie.
     *
     * **Bug recenzji #7 „okno zamknięte podczas generowania".** Gdy user zamyka okno, zanim L1
     * w ogóle doszedł do `awaiting_review` (wciąż `running`/`pending`), sprawdzenie NIŻEJ jest
     * puste — ale flaga `_windowClosed` zostaje uzbrojona, a `advance()` (wołane na końcu
     * generacji w tle) sprawdzi ją ponownie, gdy krok naprawdę dojdzie do `awaiting_review`.
     */
    onModalClosed(): void {
        this._windowClosed = true;
        this._trySilenceClosedWindow();
    }

    /** Modal przebiegu się otworzył (klik w 🧠 albo świeży start) — user PATRZY, więc rozbrajamy
     *  flagę „okno zamknięte" (patrz `onModalClosed`) i dajemy mu normalną szansę zdecydować. */
    onModalOpened(): void {
        this._windowClosed = false;
    }

    /**
     * Wyciszenie odroczone do chwili, w której krok L1 NAPRAWDĘ dojdzie do `awaiting_review`,
     * podczas gdy okno jest (wciąż) zamknięte. Woła się z `onModalClosed()` (na wypadek, gdy L1
     * już czeka w tej chwili) i z końca `advance()` (na wypadek, gdy generacja dogoni PO
     * zamknięciu okna). Gasi flagę po pierwszym trafieniu — wyciszenie ma się zdarzyć RAZ na
     * zamknięcie, nie przy każdym kolejnym `advance()`.
     */
    private _trySilenceClosedWindow(): void {
        if (!this._windowClosed) return;
        const l1Pending = this.run.getStepsByKind(STEP_KIND.L1).some(s => s.status === STEP_STATUS.AWAITING_REVIEW);
        if (!l1Pending) return;
        this._windowClosed = false;
        this.workflow.onStepRejected(STEP_KIND.L1, this.run).catch((e: unknown) =>
            log.warn('ConsolidationRunner', `onModalClosed silence padło: ${(e as ErrLike)?.message || String(e)}`));
    }

    /**
     * Zdejmuje kłódkę z najbliższego poziomu, który już na to czeka, i sprawdza, czy przebieg
     * się domknął. **Kaskada L1→L2→L3 NIE dzieje się w jednej pętli** — świeżo odblokowany krok
     * ląduje w `awaiting_review`, a to nie jest „rozstrzygnięty", więc następny poziom wraca
     * z `waiting: true`. Prawdziwa kaskada rozkłada się na OSOBNE wywołania `advance()`, po
     * kolejnych decyzjach usera (`applyDecision` / `retry` / `skip`).
     *
     * Druga iteracja pętli jest więc zawsze pustym przebiegiem — zostaje jako bezpiecznik na
     * przypadek, w którym `generateGatedSteps` rozstrzygnie poziom bez pytania usera (np. skip
     * `not_enough_l1`) i kolejny poziom da się ruszyć od razu.
     */
    async advance(): Promise<void> {
        for (let pass = 0; pass < 2; pass++) {
            try {
                const out = await this.workflow.generateGatedSteps(this.run, this._llmOptions);
                this._reportOutcome(out);
                if (out?.waiting) break;
            } catch (e) {
                log.error('ConsolidationRunner', `generateGatedSteps padło: ${(e as ErrLike)?.message || String(e)}`);
                break;
            }
        }
        // Bug recenzji #7: `advance()` jest ogonem KAŻDEJ mutacji (`generate`/`retry`/
        // `applyDecision`/`skip`) — jedyne wspólne miejsce, gdzie L1 może właśnie dojść do
        // `awaiting_review` PO tym, jak okno zostało zamknięte wcześniej (podczas `running`).
        this._trySilenceClosedWindow();
        this.finishIfSettled();
    }

    /** Domknięcie przebiegu: notice podsumowania + wpis do CostLog + zwolnienie centrum. */
    finishIfSettled(): boolean {
        if (this._finished || !this.run.isSettled()) return false;
        this._finished = true;

        const summary = buildRunSummary(this.run as unknown as ConsolidationRunLike);
        notice(this.plugin, t('memory.consolidation.notice_done', {
            summary: summaryToText(summary),
            duration: formatDuration(summary.durationMs),
            usage: formatUsageLine(summary.usage, this.getPricedModelName()),
        }), { type: 'success', timeout: 9000 });

        this._writeCostLog(summary).catch((e: unknown) =>
            log.warn('ConsolidationRunner', `CostLog append padło: ${(e as ErrLike)?.message || String(e)}`));

        if (memoryOpsCenter.getActiveRun() === this.run) memoryOpsCenter.finishRun();
        return true;
    }

    /**
     * Jeden wpis kosztu na domknięcie przebiegu — ale liczony jako PRZYROST względem tego, co już
     * zaksięgowane. `run.totalUsage()` jest skumulowane, a przebieg potrafi domknąć się drugi raz
     * (po „Ponów"); bez delty ten sam koszt trafiłby do dziennika dwa razy.
     */
    async _writeCostLog(summary: RunSummary): Promise<void> {
        const usage = summary.usage || {};
        const delta = {
            input_tokens: Math.max(0, (usage.inputTokens || 0) - this._loggedUsage.inputTokens),
            output_tokens: Math.max(0, (usage.outputTokens || 0) - this._loggedUsage.outputTokens),
            cached_tokens: Math.max(0, (usage.cachedTokens || 0) - this._loggedUsage.cachedTokens),
        };
        if (delta.input_tokens === 0 && delta.output_tokens === 0) return; // zero strzałów = nie ma czego księgować
        this._loggedUsage = {
            inputTokens: usage.inputTokens || 0,
            outputTokens: usage.outputTokens || 0,
            cachedTokens: usage.cachedTokens || 0,
        };
        const costLog = new CostLog(this.agentMemory.vault);
        await costLog.append({
            agent: this.agentName,
            role: 'memory-consolidation',
            model: this.getModelName() || 'unknown',
            ...delta,
            ...(isOnAccount(this.model) ? { cost_usd: 0 } : {}),
            status: summary.failed > 0 ? 'error' : 'ok',
        });
    }

    _onStall({ stepId, willRetry }: StallInfo): void {
        if (willRetry) return; // pierwsze zwisnięcie ponawiamy po cichu (polityka J ze specu)
        this._notifyFailed([stepId]);
    }

    /** Notice'y wynikające z jednej rundy generacji: pady kroków + awaryjny fallback bez modelu. */
    _reportOutcome(outcome: GenerationOutcome | GatedOutcome | null | undefined): void {
        if (!outcome) return;
        this._notifyFailed(outcome.failed || []);

        const fresh = (outcome.generated || []).filter((stepId: string) => {
            if (this._fallbackNotified.has(stepId)) return false;
            return isFallbackStep(this.run.getStep(stepId) as unknown as ConsolidationStepLike);
        });
        if (fresh.length > 0) {
            for (const stepId of fresh) this._fallbackNotified.add(stepId);
            // Spec H: awaryjne sklejenie treści (bez LLM) przestaje być ciche.
            notice(this.plugin, t('memory.consolidation.notice_fallback', { count: fresh.length }), {
                type: 'warning',
                timeout: 10000,
            });
        }
    }

    _notifyFailed(stepIds: string[] = []): void {
        const fresh = stepIds.filter((id: string) => !this._failNotified.has(id));
        if (fresh.length === 0) return;
        for (const id of fresh) this._failNotified.add(id);
        log.warn('ConsolidationRunner', `Kroki padły: ${fresh.map(id => stepLabel(this.run.getStep(id) as unknown as ConsolidationStepLike)).join(', ')}`);
        notice(this.plugin, t('memory.consolidation.notice_failed', { count: fresh.length }), {
            type: 'error',
            timeout: 12000,
        });
    }
}

/**
 * Otwiera (albo przywraca) modal przebiegu. Jedno okno na raz.
 *
 * Klasa modalu jest ładowana LENIWIE — modal mieszka tuż obok, w tym samym module, ale statycznie
 * importuje `obsidian`, a statyczny import stąd zaciągnąłby go do całego tego pliku — najbardziej
 * stanowego kawałka kontrolera — i wywalił jego testowalność w AVA (node nie rozwiąże `obsidian`).
 * Dynamiczny import siedzi w jedynym miejscu, które
 * modalu naprawdę potrzebuje.
 */
export async function openConsolidationModal(app: RunnerApp, run: ConsolidationRun | null): Promise<ConsolidationModalLike | null> {
    if (!run) return null;
    if (openModal && openModal.run === run) return openModal; // szybka ścieżka: bez importu

    const ModalClass: ConsolidationModalConstructor = modalClassOverride
        || (await import('./ConsolidationProgressModal.js')).ConsolidationProgressModal as unknown as ConsolidationModalConstructor;

    // Po awaicie stan modułu mógł się zmienić (drugi klik w 🧠) — sprawdzamy jeszcze raz.
    if (openModal) {
        if (openModal.run === run) return openModal;
        openModal.close();
        openModal = null;
    }
    const controller = CONTROLLERS.get(run);
    const modal = new ModalClass(app, {
        run,
        controller,
        agentName: controller?.agentName || run.agentName || '',
        onClosed: () => { if (openModal === modal) openModal = null; },
    });
    openModal = modal;
    modal.open();
    return modal;
}

/**
 * Klik w 🧠 na pasku statusu → `MemoryOpsCenter.requestOpenModal()` → to tutaj.
 * Idempotentne dla TEGO SAMEGO `app`: subskrypcja zakładana raz, przy pierwszym przebiegu.
 *
 * ⚠️ Dev-reload pluginu buduje NOWY obiekt `app`, a stara subskrypcja trzyma poprzedni w domknięciu
 * — modal otwierałby się w martwym workspace (albo wcale). Dlatego zmiana `app` odpina starą
 * subskrypcję i zakłada świeżą, zamiast po cichu zwrócić zombie.
 *
 * Funkcja nie jest eksportowana — jedyny wołacz jest w tym pliku
 * (`startConsolidationRun`); poza modułem nikt tej funkcji nie importuje.
 */
function registerConsolidationModalOpener(app: RunnerApp): (() => void) | null {
    if (openerUnsubscribe && openerApp === app) return openerUnsubscribe;
    if (openerUnsubscribe) {
        try { openerUnsubscribe(); } catch { /* best-effort */ }
        openerUnsubscribe = null;
    }
    openerApp = app;
    openerUnsubscribe = memoryOpsCenter.subscribe(({ type, run }: OpsEvent) => {
        if (type !== OPS_EVENT.OPEN_MODAL_REQUESTED) return;
        const target = run || memoryOpsCenter.getActiveRun();
        if (!target) return;
        openConsolidationModal(app, target as ConsolidationRun).catch((e: unknown) =>
            log.error('ConsolidationRunner', `Otwarcie modalu przebiegu padło: ${(e as ErrLike)?.message || String(e)}`));
    });
    return openerUnsubscribe;
}

/** Bez dowodu, że model działa na urządzeniu, traktujemy go jak chmurę. Brak modelu = nic nie wychodzi. */
function isCloudModel(model: RunnerModel | undefined): boolean {
    const providerId = (model as { providerId?: unknown } | null | undefined)?.providerId;
    return !!model && !(typeof providerId === 'string' && isLocalPlatform(providerId));
}

/** Jedno pytanie na przebieg. Odmowa pomija te rozmowy, a reszta idzie do konsolidacji. */
async function askAboutLocal(app: RunnerApp, model: RunnerModel | undefined, sessions: number, summaries: number): Promise<boolean> {
    // Leniwie, z tego samego powodu co modal przebiegu: `ui-components` importuje `obsidian`.
    const { confirmModal } = await import('../ui-components/index.js');
    const parts = [
        ...(sessions ? [t('memory.consolidation.local_sessions', { count: sessions })] : []),
        ...(summaries ? [t('memory.consolidation.local_summaries', { count: summaries })] : []),
    ];
    return confirmModal(app as App, {
        title: t('memory.consolidation.local_title'),
        message: t('memory.consolidation.local_message', { what: parts.join(', '), model: modelNameOf(model) || '?' }),
        confirmText: t('chat.model_choice.cloud_send'), cancelText: t('memory.consolidation.local_skip'),
    });
}

/**
 * Startuje przebieg konsolidacji NOWYM torem (generacja ≠ aplikacja, wszystkie paczki L1
 * w jednym przebiegu). Nie blokuje wołającego — generacja leci w tle.
 *
 * @param {'auto'|'manual'} [params.source='manual'] - kto odpalił. `manual` (guzik w profilu,
 *   `/memory`) przy pustym planie mówi „nie ma czego konsolidować"; `auto` (próg po zapisie sesji,
 *   idle-scheduler) MILCZY — patrz komentarz przy pustym planie niżej.
 * @returns {Promise<Object|null>} przebieg (własny albo ten, który już leciał) lub null,
 *   gdy nie ma czego konsolidować.
 */
export async function startConsolidationRun({ plugin, app, agentMemory, agent, model, settings = {}, source = 'manual', include }: StartConsolidationOptions): Promise<ConsolidationRun | null> {
    if (!agentMemory) return null;
    const agentName = agent?.name || agentMemory.agentName || '';

    // Jedno liczydło progów (`consolidationStatus.ts`) zamiast dwóch osobnych formuł ad hoc —
    // `.state.json` uszkodzony/brakujący nie rzuca (`StateManager.read()` degraduje się sam do
    // defaultów w pamięci), więc żaden try/catch tu nie jest potrzebny.
    const state = await agentMemory.stateManager.read();
    const { batchSize, brainNotesLimit: dedupThreshold } = resolveConsolidationThresholds(state, settings);

    const [allSessions, brainNotes, allL1s, allL2s] = await Promise.all([
        listUncoveredSessions(agentMemory),
        agentMemory.listBrainNotes ? agentMemory.listBrainNotes() : [],
        listUncoveredSummaries(agentMemory, 'l1'),
        listUncoveredSummaries(agentMemory, 'l2'),
    ]);

    // Obrona w głąb (recenzja #5): `source:'auto'` bez jawnego `include` (wołacz zapomniał go
    // przekazać, albo to bezpośrednie wywołanie z testu/skryptu) liczy politykę SAM zamiast
    // cicho spaść na pełny plan — `planAutoConsolidation` to JEDNO liczydło z
    // `SaveSessionWorkflow.applyDecision` (te same wyłączniki × te same progi, w tym AND
    // z „due" po DECYZJI recenzji #2 — patrz `consolidationStatus.ts`), więc obie ścieżki dają
    // identyczny wynik. `source:'manual'` bez `include` zostaje pełnym planem — guzik ręczny w
    // profilu agenta NIE czyta wyłączników auto-konsolidacji.
    const effectiveInclude = include ?? (source === 'auto'
        ? planAutoConsolidation(state, brainNotes.length, settings).include
        : undefined);

    let uncoveredSessions = allSessions, l1s = allL1s, l2s = allL2s;
    const plan = () => buildConsolidationPlan({
        archiveCount: uncoveredSessions.length,
        batchSize,
        brainNotesCount: brainNotes.length,
        dedupThreshold,
        l1Count: l1s.length,
        l2Count: l2s.length,
    }, { include: effectiveInclude });
    let steps = plan();

    // Rozmowy prowadzone lokalnie i ich podsumowania: automat omija je po cichu, człowieka pytamy raz.
    const isLocal = (item: { local_model?: boolean }) => item.local_model === true;
    let skipLocal = isCloudModel(model);
    if (skipLocal && source === 'manual' && !memoryOpsCenter.getActiveRun()) {
        // Liczymy tylko to, co ten przebieg naprawdę by wysłał.
        const has = (kind: string) => steps.some(step => step.kind === kind);
        const sessions = uncoveredSessions.slice(0, steps.filter(step => step.kind === STEP_KIND.L1).length * batchSize).filter(isLocal).length;
        const summaries = [...(has(STEP_KIND.L2) ? l1s.slice(0, batchSize) : []), ...(has(STEP_KIND.L3) ? l2s.slice(0, batchSize) : [])].filter(isLocal).length;
        if (sessions + summaries > 0) skipLocal = !await askAboutLocal(app, model, sessions, summaries);
    }
    if (skipLocal) {
        uncoveredSessions = uncoveredSessions.filter(item => !isLocal(item));
        l1s = l1s.filter(item => !isLocal(item));
        l2s = l2s.filter(item => !isLocal(item));
        steps = plan();
    }

    if (steps.length === 0) {
        // Automat MILCZY na pusty plan. Licznik
        // `archived_since_last_consolidation` zeruje się dopiero przy realnym zapisie paczki L1,
        // więc gdy niepokrytych sesji jest MNIEJ niż `batchSize`, a licznik już przebił próg,
        // KAŻDY kolejny zapis sesji trafiałby tutaj — i user dostawałby „nie ma czego konsolidować"
        // po każdym `/save session`, w nieskończoność. Licznika świadomie NIE zerujemy: materiał
        // wciąż rośnie do pełnej paczki, próg ma zostać przebity.
        if (source === 'auto') {
            log.debug('ConsolidationRunner', 'Auto-trigger: pusty plan (za mało materiału) — bez notice');
        } else {
            notice(plugin, t('memory.consolidation.notice_nothing'), { timeout: 4000 });
        }
        return null;
    }

    const run = new ConsolidationRun({ steps, agentName });
    registerConsolidationModalOpener(app);

    const active = memoryOpsCenter.startRun(run) as ConsolidationRun;
    if (active !== run) {
        // Centrum było zajęte — `startRun` samo poprosiło o modal bieżącego przebiegu.
        notice(plugin, t('memory.consolidation.notice_busy'), { timeout: 4000 });
        return active;
    }

    const workflow = new ArchiveWorkflow(agentMemory, {
        settings, agent, model: model as StreamChatModelLike | null, batchSize,
        skipLocal,
        archiveSessions: uncoveredSessions, // ta sama lista, którą policzył plan — bez drugiego czytania
        modelContextTokens: () => knownModelContextTokens(model, (settings.pkmAssistant || settings).model_context_limits),
    });
    const controller = new RunController({ plugin, app, run, workflow, agentMemory, agentName, model, settings });
    CONTROLLERS.set(run, controller);

    notice(plugin, t('memory.consolidation.notice_start', { plan: planToText(run as unknown as ConsolidationRunLike) }), { timeout: 8000 });
    await openConsolidationModal(app, run);

    // Fire-and-forget: user wraca do czatu, przebieg mieli w tle.
    controller.generate().catch((e: unknown) => {
        log.error('ConsolidationRunner', `Przebieg konsolidacji padł: ${(e as ErrLike)?.message || String(e)}`);
        notice(plugin, t('memory.consolidation.notice_error', { reason: (e as ErrLike)?.message || String(e) }), {
            type: 'error',
            timeout: 10000,
        });
        if (memoryOpsCenter.getActiveRun() === run) memoryOpsCenter.finishRun();
    });

    return run;
}
