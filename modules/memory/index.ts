/**
 * modules/memory - publiczne API modułu pamięci agenta.
 *
 * To są JEDYNE drzwi na zewnątrz modułu. Reszta pluginu importuje stąd, nie z bebechów.
 * Szczegóły: CLAUDE.md w tym folderze.
 *
 * 24 symbole bez ANI JEDNEGO konsumenta spoza modułu
 * wypadły z barrela - helpery listujące (`listBrainNotes`/`listActiveSessions`/
 * `listArchiveSessions`), `getSafeAgentName`, `StateManager`, cały `BrainIndex`
 * poza `parseNaTerazSections`/`naTerazSectionKey`, `ConsolidationSnapshot`,
 * `normalizeUsage`/`MAX_STALL_RETRIES`, klasa `MemoryOpsCenter` (singleton `memoryOpsCenter`
 * ZOSTAJE), część etykiet przebiegu (`stepErrorText`/`runDurationMs`/`formatTokens`/
 * `formatCostUsd`), `estimateCostUsd`, `STREAM_ERROR_CODES`, `formatToMarkdown`/
 * `parseSessionFile`. Definicje ŻYJĄ w bebechach - moduł woła je u siebie (`AgentMemory`
 * listuje przez własne metody, `ArchiveWorkflow` czyta kody błędów streamu), a testy
 * deep-importują pliki wprost.
 *
 * Re-eksport `sanitizeToolTranscript` z `modules/agent-loop` też OUT - `chat/RollingWindow`
 * (jedyny wołacz) importuje go teraz wprost z barrela agent-loop, czyli z jego DOMU.
 */

// Helpery list* wyciete (konsumenci wolaja METODY agentMemory);
// parseBrainLog zostaje - importuje go karta „Log wpisow" (agents/profile/profile_memory.js).
export { AgentMemory, BatchSessionWriteError, SessionFileReplacedError, parseBrainLog } from './AgentMemory.js';
export { StateCorruptionError } from './StateCorruptionError.js';
export { scanMemoryConflicts } from './conflictScan.js';
export type { MemoryConflictCounts } from './conflictScan.js';
export { parseDeviceId, sessionOwnership, ForeignSessionError } from './sessionOwnership.js';
export type { DeviceId, SessionOwnership } from './sessionOwnership.js';
export { SessionEpochPersistenceError, parseSessionEpochFailure, sessionEpochFailureReason } from './sessionEpochFailure.js';
export type { SessionEpochFailure } from './sessionEpochFailure.js';
import type { ArchiveSessionInfo } from './AgentMemory.js';
/** Sesje z `sessions/archive` bez stempla `covered_by_l1` - materiał na nową paczkę L1. */
export async function listUncoveredArchiveSessions(
    agentMemory: { listUncoveredArchiveSessions?: () => Promise<ArchiveSessionInfo[]> } | null | undefined,
): Promise<ArchiveSessionInfo[]> {
    return agentMemory?.listUncoveredArchiveSessions?.() || [];
}
export {
    MemoryAccessGuard,
    MEMORY_V3_ERROR_CODES,
    isValidNoteType,
    makeMemoryNoteFilename
} from './MemoryAccessGuard.js';
// Pure idle-consolidation decision helper (wired in modules/chat).
export { IdleScheduler } from './IdleScheduler.js';
export { SaveSessionWorkflow } from './SaveSessionWorkflow.js';
// Przekazanie dla następnej rozmowy: limit znaków dla pola w oknie zapisu (chat) i kształt dla promptu.
export { HANDOFF_MAX_CHARS } from './sessionHandoff.js';
export type { SessionHandoff } from './sessionHandoff.js';
export { ArchiveWorkflow } from './ArchiveWorkflow.js';
// „Na teraz" short-term brain.md sections - pure helpery czytane przez UI/narzędzia.
export { parseNaTerazSections, naTerazSectionKey } from './BrainIndex.js';
// Nagłówki brain.md w OBU językach pliku (`modules/chat/saveSessionSectionLabel.ts` mapuje
// dokładny adres z KTÓREGOKOLWIEK zestawu na etykietę w bieżącym języku interfejsu).
export { sectionKeyOf } from './brainSections.js';
// Puls pamięci: stan przebiegu konsolidacji + rejestr jednego aktywnego przebiegu.
// Konsumenci: ArchiveWorkflow (silnik) oraz UI (modal przebiegu, pasek statusu, notice).
export {
    ConsolidationRun,
    buildPlan as buildConsolidationPlan,
    STEP_STATUS,
    STEP_KIND,
    // normalizeUsage jest w barrelu, bo konsumuje go
    // modules/chat/slash-commands/save_session.js (wpis kosztu).
    normalizeUsage,
} from './ConsolidationRun.js';
// Jedno liczydło progów konsolidacji (`consolidationStatus.ts`, sygnatury `resolveConsolidationThresholds`/
// `shouldTriggerConsolidation` zamrożone dla harnessu - patrz gotcha w CLAUDE.md tego modułu).
// `resolveConsolidationThresholds` ma konsumenta SPOZA modułu (`consolidationRunner.ts` w
// modules/chat - liczy próg dedupu jednym liczydłem zamiast własnej formuły).
// `planAutoConsolidation` też ma konsumenta w `modules/chat` od auto-konsolidacji opcjonalnej -
// `consolidationRunner.startConsolidationRun` liczy nim `include` obronnie w głąb, gdy
// `source:'auto'` przyjdzie bez jawnego `include` (ten sam wynik co `SaveSessionWorkflow`).
// `CONSOLIDATION_DEFAULTS`/`resolveAutoConsolidationPolicy` NIE mają czytelnika SPOZA modułu
// (sprawdzone grepem) - zostają wewnętrzne, deep-import w plikach memory, które ich potrzebują.
export { resolveConsolidationThresholds, planAutoConsolidation } from './consolidationStatus.js';
export { default as memoryOpsCenter, OPS_EVENT } from './MemoryOpsCenter.js';
// Warstwa OPISOWA przebiegu (etykiety/ikony/czas/koszt/podsumowanie). Czysta, bez DOM.
// Dzielona przez pasek statusu (core/PKMEnv.js) i modal przebiegu (modules/shell) - patrz nagłówek
// pliku: `core/` nie może importować z `modules/shell` (cykl przez barrel chatu), więc wspólnym
// domem jest memory. Silnik (ConsolidationRun/ArchiveWorkflow) pozostaje i18n-free.
export {
    stepLabel,
    stepDetail,
    dedupScopeText,
    stepStatusIcon,
    stepStatusLabel,
    stepDurationMs,
    isFallbackStep,
    formatDuration,
    formatUsageLine,
    statusBarLine,
    buildRunSummary,
    summaryToText,
    planToText,
} from './consolidationLabels.js';
export { MigrationV3 } from './MigrationV3.js';
// memory_list_summaries + memory_read_summary wchłonięte przez `list`/`read` (scope=memory).
// MemorySearchTools.js skasowany - logika przeniesiona do modules/tools/ListTool.js + ReadTool.js.
export { EmbeddingHelper } from './EmbeddingHelper.js';
// Cost log (koszt operacji memory / sub-agent).
export { CostLog } from './CostLog.js';
// ContextSessionGenerator (artefakt „Kontekst sesji") nie istnieje - ruch przejęły
// propozycje „Na teraz" w brain.md. Slot promptu brief_prompt (razem z DEFAULT_BRIEF_PROMPT)
// WYCIĘTY z Ustawień - nie miał ani jednego
// czytelnika (widmowy, obiecywał działanie w opisie i18n, którego nie było).
// 3-warstwowy retrieval (struktura → tekst → semantic).
export { RetrievalEngine } from './RetrievalEngine.js';

// streamToCompleteWithTools PRZENIESIONA do modules/agent-loop (runAgentLoop).
// `streamToComplete` przyjmuje opcjonalne `{onChunk, signal, watchdog}`; kody błędów
// (`stream_stalled`/`aborted`) są kontraktem dla retry-polityki kroku konsolidacji - stała
// `STREAM_ERROR_CODES` żyje w `streamHelper.js` i czyta ją `ArchiveWorkflow` wewnątrz modułu.
export { streamToComplete } from './streamHelper.js';
// Materiał rozmowy dla streszczeń (co idzie do modelu, budżet, podział). Konsument spoza modułu:
// `modules/chat/chat/sessionSummary.ts` - ta sama droga przygotowania tekstu co podsumowania L1.
export { conversationCharBudget, conversationTurns, splitConversation } from './conversationText.js';
export type { ConversationTurn } from './conversationText.js';
// Czat kopiuje z paragonu przerwanej odpowiedzi sam tekst agenta.
export { readPartialReceipt } from './partialReceipt.js';
export { registerSettings } from './SettingsSection.js';
// Factory work-prompts owned by memory (moved from modules/agents/archetypes/savePrompts.js).
// Consumed by the workflows + Settings→Prompt UI. DEFAULT_BRIEF_PROMPT re-export CUT -
// the slot had zero readers since ContextSessionGenerator was
// deleted; the constant itself was deleted from workPrompts.ts too.
//
// FUNKCJA, nie stałe (2.2.5): teksty mają wersję PL i EN, a `setLocale()` leci z `src/main.ts`
// PO załadowaniu modułów - stała wybrana przy imporcie zamroziłaby jeden język. Wołaj
// `factoryWorkPrompt(kind)` w momencie użycia.
export { factoryWorkPrompt, factoryWorkPromptRaw } from './workPrompts.js';
export type { WorkPromptKind } from './workPrompts.js';

// ── Typy publiczne ─────────────────────────────────────────────────────
//
// Wychodzą tymi samymi drzwiami co wartości, ale przez `export type`, które ZNIKA
// przy transpilacji - zero wpływu na bundle. Typy żyją przy kodzie-właścicielu;
// tu są tylko reeksportowane.
//
// ⚠️ Kontrakt pliku `sessions/active/*.md` (`activeSessionFormat.ts`: `SessionRole`,
// `ParsedActiveSession`, `SessionEvent`, …) świadomie NIE wychodzi - ten plik jest
// wewnętrzny (nie ma go nawet wśród eksportów wartości).

/** Pamięć agenta - kontrakty vaulta, ścieżek i kształtów, które oddają listy. */
export type {
    MemoryVaultLike,
    MemoryVaultAdapterLike,
    MemoryPaths,
    ArchiveSessionInfo,
    ActiveSessionInfo,
    BrainNoteInfo,
    BrainNoteInput,
    ActiveSessionEventInput,
    ChatMessageLike,
    LegacyMemoryUpdate,
    BrainSections,
    BrainLogEntry,
} from './AgentMemory.js';

/** Walidacja ścieżek Memory v3 + kanoniczne nazwy notatek. */
export type { MemoryV3ErrorCode, MemoryNoteType, NoteFilenameDecision } from './MemoryAccessGuard.js';

/** Sekcje „Na teraz" w brain.md. */
export type { NaTerazSections, NaTerazKey, NaTerazOp } from './BrainIndex.js';

/** Decyzja „czy zapisać po bezczynności". */
export type { IdleSchedulerOptions, IdleSnapshot } from './IdleScheduler.js';

/** Stream → complete: opcje, wynik, kontrakt modelu i kody błędów przerwania. */
export type {
    StreamToCompleteOptions,
    StreamToCompleteResult,
    StreamChatModelLike,
    StreamMessage,
    StreamError,
    StreamErrorCode,
} from './streamHelper.js';

/** Przebieg konsolidacji: plan, krok, statusy, koszt. */
export type {
    ConsolidationStep,
    ConsolidationStepSpec,
    ConsolidationStepResult,
    ConsolidationStepApplied,
    StepStatus,
    StepKind,
    StepUsage,
    BuildPlanCounts,
    BuildPlanInclude,
    BuildPlanOptions,
} from './ConsolidationRun.js';

/** Rejestr jednego aktywnego przebiegu (zdarzenia dla paska statusu i modalu). */
export type { OpsEvent, OpsEventType, OpsListener, OpsRunLike } from './MemoryOpsCenter.js';

/**
 * Warstwa OPISOWA przebiegu. `ConsolidationStepLike`/`ConsolidationRunLike` to widoki
 * strukturalne na te same obiekty co `ConsolidationStep`/`ConsolidationRun` - etykiety
 * czyta też UI trzymające własne, uboższe kopie.
 */
export type { ConsolidationStepLike, ConsolidationRunLike, RunSummary, ConsolidationUsage } from './consolidationLabels.js';

/** Konsolidacja: generacja propozycji, decyzje usera, dedup `brain/`. */
export type {
    GenerateOptions,
    GenerationOutcome,
    GatedOutcome,
    StepDecision,
    ApplyStepResult,
    DedupProposal,
    DedupMerge,
    DedupDeletion,
} from './ArchiveWorkflow.js';

/**
 * `/save session`: przygotowanie, decyzja usera, wynik.
 * `SessionMessageLike` to wiadomość WEJŚCIOWA workflow - osobna od `ChatMessageLike`
 * (ta druga opisuje okno czatu, które `AgentMemory.saveSession` dopisuje do pliku sesji).
 */
export type {
    SaveSessionPrep,
    SaveSessionDecision,
    SaveSessionOutcome,
    NoteProposal,
    NaTerazUpdate,
    SessionMessageLike,
} from './SaveSessionWorkflow.js';

/** Migracja v2 → v3. */
export type { MigrationPlan, MigrationResult } from './MigrationV3.js';

/** Koszt operacji pamięci / sub-agenta. */
export type { CostLogEntryInput, CostLogRecord, CostEstimateInput, CostLogVaultLike } from './CostLog.js';

/** Helper wektoryzacji. */
export type { EmbeddingRuntimeLike } from './EmbeddingHelper.js';

/** Silnik narzędzia `search` - wejście, wynik i wstrzykiwane zależności. */
export type {
    RunSearchParams,
    SearchWhere,
    SearchResult,
    SearchOutcome,
    RetrievalEngineDeps,
    RetrievalVaultLike,
    RetrievalVaultAdapterLike,
    RetrievalAppLike,
    RetrievalAgentMemoryLike,
    RetrievalEmbeddingHelperLike,
    VectorSearchFn,
    VectorHitLike,
    FrontmatterParser,
    VaultFileLike,
} from './RetrievalEngine.js';

/** Sekcja „Pamięć i kontekst" w Settings - worek DI, którego oczekuje renderer. */
export type { MemorySettingsCtx, MemoryPkmSlice } from './SettingsContent.js';

export { sessionMessageId, bindSessionMessageId } from './sessionMessageIdentity.js';
export type { SessionContextSummary } from './activeSessionFormat.js';

export { SessionConflictError } from './sessionConflict.js';
export { SessionRemovalConflictError, sessionRemovalContext } from './sessionRemovals.js';
export type { SessionRemovalContext } from './sessionRemovals.js';

export { readBrainContent } from './brainConflict.js';
export { sessionStartedAt } from './sessionStart.js';
