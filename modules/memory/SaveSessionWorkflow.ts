import { streamToComplete, STREAM_ERROR_CODES } from './streamHelper.js';
import { resolveWorkPrompt } from '../../core/index.js';
import { factoryWorkPrompt, fillBrainSectionPlaceholders } from './workPrompts.js';
import { planAutoConsolidation } from './consolidationStatus.js';
import { sectionHeading, resolveBrainLocale, uiBrainLocale } from './brainSections.js';
import { parseAroundBrokenHandoff, parseHandoffField } from './sessionHandoff.js';
import { log } from '../../core/utils/Logger.js';
import { t } from '../../core/i18n/index.js';

import type { AutoConsolidationInclude } from './consolidationStatus.js';
import type { BrainLocale, BrainSectionKey } from './brainSections.js';

import type { StreamChatModelLike, StreamMessage, StreamToCompleteOptions } from './streamHelper.js';

/** Błąd w catch — czytamy z niego tylko `message`. */
type ErrLike = { message?: string; code?: string };

// ═══════════════════════════════════════════════════════════════════════════════════════
//  Kontrakty otoczenia, typowane STRUKTURALNIE (`AgentMemory.js` jest jeszcze w `.js`).
// ═══════════════════════════════════════════════════════════════════════════════════════

/** Adapter FS vaulta w zakresie potrzebnym zapisowi notatek. */
export interface SaveVaultAdapterLike {
    exists(path: string): Promise<boolean>;
    write(path: string, data: string): Promise<void>;
}

/** `.state.json` w zakresie, który czyta próg konsolidacji. */
export interface SaveStateLike {
    archived_since_last_consolidation?: number;
    brain_notes_limit?: number;
    [key: string]: unknown;
}

/** Fragment `AgentMemory`, na którym stoi `/save session`. */
export interface SaveAgentMemoryLike {
    agentName?: string;
    activeSessionPath?: string | null;
    vault: { adapter: SaveVaultAdapterLike };
    paths: { brainNotes: string };
    stateManager: { read(): Promise<SaveStateLike> };
    ensureMemoryStructure(): Promise<unknown>;
    getBrain(): Promise<string>;
    listBrainNotes(): Promise<Array<{ filename: string }>>;
    archiveActiveSession(path?: string, handoff?: string | null, options?: { ledLocally?: boolean; subResults?: readonly { runId: string; text: string }[] }): Promise<string | null>;
    /**
     * KANONICZNA ścieżka składania + zapisu notatki `brain/*.md`
     * (create-with-suffix + kolejka zapisu + stopka Why/How z i18n + escapowanie frontmattera
     * przez `JSON.stringify`) — ta sama, której używają `memory_save` i accept z poczekalni
     * rescue. `_createBrainNote` (niżej) idzie przez nią zamiast utrzymywać drugą kopię
     * kontraktu notatki.
     */
    writeBrainNote(
        note: { name?: string; description?: string; type?: string; content?: string; why?: string; how_to_apply?: string },
        options?: { source?: string },
    ): Promise<CreatedBrainNote>;
    /** opcjonalne — atrapy w testach nie muszą ich mieć */
    loadActiveSession?(path: string): Promise<{ messages?: SessionMessageLike[] } | null>;
    rebuildBrainIndex?(): Promise<{ changed?: boolean } | undefined>;
    writeNaTeraz?(ops: NaTerazOpLike[]): Promise<unknown>;
    appendBrainLog?(op: string, target: string, detail?: string): Promise<unknown>;
    _enqueuePathWrite?<T>(path: string, fn: () => Promise<T>): Promise<T>;
    /**
     * Poczekalnia `brain/pending_rescue/` — opcjonalne, jak
     * reszta pola tego interfejsu, żeby stare atrapy testów (bez tej ścieżki) nie musiały się
     * zmieniać. Brak metody = `prepareProposals` po prostu nie dokłada kandydatów rescue.
     */
    listPendingRescue?(): Promise<PendingRescueNoteLike[]>;
    acceptPendingRescue?(
        filename: string,
        note?: { name?: string; description?: string; type?: string; content?: string; why?: string; how_to_apply?: string },
        options?: { source?: string },
    ): Promise<{ path: string; filename: string; name: string }>;
    rejectPendingRescue?(filename: string): Promise<{ removed: boolean }>;
}

/** Kandydat z poczekalni `brain/pending_rescue/` (kształt zwracany przez `AgentMemory.listPendingRescue`). */
export interface PendingRescueNoteLike {
    filename: string;
    name?: string;
    description?: string;
    type?: string;
    content?: string;
    why?: string;
    how_to_apply?: string;
    created?: string;
}

/** Jedna wiadomość transkryptu. Treść bywa multimodalna (tablica bloków). */
export interface SessionMessageLike {
    role?: string;
    content?: string | Array<{ text?: string; content?: string }> | null;
}

/** Artefakt z sesji — regexowa ścieżka robi z niego notatkę `reference`. */
export interface SessionArtifactLike {
    title?: string;
    content?: string;
}

/** Aktywna sesja podana z zewnątrz (slash handler / test). */
export interface ActiveSessionLike {
    path?: string | null;
    messages?: SessionMessageLike[];
    artifacts?: SessionArtifactLike[];
    /** Rozmowę prowadził model lokalny; archiwum ma to pamiętać (`archiveActiveSession`). */
    ledLocally?: boolean;
    /** Wyniki pomocników do dopisania w archiwum; te, które prowadzący już dostał, pomija `archiveActiveSession`. */
    subResults?: readonly { runId: string; text: string }[];
}

/** Propozycja notatki `brain/*.md` — kształt wspólny dla ścieżki LLM i regexowej. */
export interface NoteProposal {
    name?: string;
    description?: string;
    type?: string;
    section?: string;
    content?: string;
    why?: string;
    how_to_apply?: string;
    accepted?: boolean;
    /**
     * Obecne WYŁĄCZNIE dla propozycji dołożonych z poczekalni rescue —
     * nazwa pliku w `brain/pending_rescue/`. `applyDecision` rozpoznaje po tym polu, czy
     * accept/reject ma iść przez `acceptPendingRescue`/`rejectPendingRescue`, czy zwykłą
     * ścieżkę tworzenia notatki. Zwykłe propozycje sesji tego pola NIE mają.
     */
    pendingFilename?: string;
    /** Opis BEZ prefiksu pochodzenia — do przywrócenia przy accept, jeśli user go nie tknął. */
    pendingOriginalDescription?: string;
    /** Dokładnie ten string wstawiony jako początkowa wartość pola opisu w modalu (por. wyżej). */
    pendingPrefixedDescription?: string;
}

/** Propozycja zmiany w sekcjach „Na teraz" — modal renderuje to jako diff. */
export interface NaTerazUpdate {
    action?: string;
    section?: string;
    content?: string;
    oldContent?: string;
    accepted?: boolean;
}

/** Operacja przekazywana do `AgentMemory.writeNaTeraz`. */
export interface NaTerazOpLike {
    section?: string;
    add?: string;
    remove?: string;
}

/** Opcje strzału propozycji — idą prosto do `streamToComplete`. */
export interface PrepareProposalsOptions extends StreamToCompleteOptions {
    /** `false` = zwis/abort ma cicho spaść na regexy (domyślnie leci w górę) */
    rethrowStreamErrors?: boolean;
    /** Bez pytania modelu: user poszedł dalej bez jego notatek. */
    skipModel?: boolean;
}

/** Wynik `prepareProposals` — kształt stabilny dla obu ścieżek (LLM i regex). */
export interface SaveSessionPrep {
    sessionPath: string | null | undefined;
    messages: SessionMessageLike[];
    notes: NoteProposal[];
    brainUpdates: NaTerazUpdate[];
    /** Co zostało otwarte, dla następnej rozmowy; '' = nic (`sessionHandoff.ts`). */
    handoff: string;
    llmDriven: boolean;
    /** Model był pytany i zawiódł (błąd, nieczytelna odpowiedź). Pusta lista notatek nie jest wtedy jego odpowiedzią. */
    modelError?: Error;
    messageCount: number;
    /** surowe `usage` strzału propozycji (null na ścieżce regexowej) */
    usage: unknown;
}

/** Decyzja usera z modalu review. */
export interface SaveSessionDecision {
    action?: string;
    notes?: NoteProposal[];
    brainUpdates?: NaTerazUpdate[];
    /** Przyjęte przekazanie. Brak = nie ma go albo user je odznaczył; poprzednie i tak znika. */
    handoff?: string | null;
}

/** Utworzona notatka `brain/*.md`. */
export interface CreatedBrainNote {
    path: string;
    filename: string;
    name: string;
}

/**
 * Notatka, której zapis w `applyDecision` się nie udał — pad JEDNEJ
 * pozycji (np. `write()` rzucający na dysku sieciowym) nie przerywa już pętli, więc reszta
 * przyjętych notatek, przebudowa indeksu i archiwizacja sesji dochodzą do skutku.
 */
export interface NoteFailure {
    name: string;
    error: string;
}

/** Wynik `applyDecision` (gałąź „anulowano" niesie tylko część pól). */
export interface SaveSessionOutcome {
    cancelled: boolean;
    action?: string;
    notesCreated: CreatedBrainNote[];
    brainChanged: boolean;
    archivedPath: string | null;
    shouldTriggerArchive?: boolean;
    /**
     * Które gałęzie planu konsolidacji wpuścić, gdy `shouldTriggerArchive` — polityka
     * wyłączników auto-konsolidacji (`planAutoConsolidation`, `consolidationStatus.ts`).
     * Obecne ZAWSZE (nie tylko przy `shouldTriggerArchive === true`) - `save_session.ts`
     * przekazuje je do `startConsolidationRun({include})` wewnątrz bramki `if (shouldTriggerArchive)`,
     * ale wołacz, który chce podejrzeć samą politykę bez odpalania przebiegu, ma je pod ręką.
     */
    consolidationInclude?: AutoConsolidationInclude;
    counters?: { archived_since_last_consolidation?: number; brain_notes: number };
    /** Pole POWSTAJE tylko przy niepustej liście —
     *  czysty przebieg zwrotki nie zasmieca się pustą tablicą. */
    noteFailures?: NoteFailure[];
    /** Spis `brain.md` albo „Na teraz" nie przyjęły zmian. Rozmowa jest mimo to w archiwum. */
    memoryIncomplete?: true;
}

/** Settings widziane przez workflow (progi konsolidacji + wyłączniki auto + resolver promptów). */
export interface SaveSettingsLike {
    memoryV3SessionThreshold?: number;
    archiveSessionThreshold?: number;
    memoryV3BrainNotesThreshold?: number;
    archiveBrainNotesThreshold?: number;
    /** Wyłącznik auto-konsolidacji gałęzi sesje/L1-L3 — domyślnie WYŁĄCZONY. */
    memoryV3AutoConsolidateSessions?: boolean;
    /** Wyłącznik auto-konsolidacji gałęzi notatek brain/ (dedup) — domyślnie WYŁĄCZONY. */
    memoryV3AutoConsolidateBrain?: boolean;
    promptDefaults?: Record<string, unknown>;
    pkmAssistant?: { promptDefaults?: Record<string, unknown> };
    [key: string]: unknown;
}

/** Agent (profil YAML) w zakresie, którego dotyka `/save session`. */
export interface SaveAgentLike {
    name?: string;
    [key: string]: unknown;
}

export interface SaveSessionWorkflowOptions {
    app?: unknown;
    settings?: SaveSettingsLike | null;
    modalFactory?: ((payload: SaveSessionModalPayload) => SaveSessionModalLike | null) | null;
    model?: StreamChatModelLike | null;
    agent?: SaveAgentLike | null;
}

export interface SaveSessionModalPayload {
    agentName?: string;
    sessionPath: string | null | undefined;
    notes: NoteProposal[];
    brainUpdates: NaTerazUpdate[];
    handoff: string;
    messageCount: number;
    llmDriven: boolean;
}

export interface SaveSessionModalLike {
    prompt?: () => Promise<SaveSessionDecision | null | undefined>;
}

// Klucz sekcji indeksu dla KAŻDY typ notatki proponowanej w `/save session` - nagłówek
// dochodzi przez `sectionHeading(key, brainLocale)`, W JĘZYKU PLIKU brain.md TEGO agenta
// (`resolveBrainLocale`, obliczone raz w `prepareProposals`), nie w bieżącym języku UI.
// `project_context` → `'current'` jest WŁASNĄ semantyką tego workflow (podpowiedź „tu wyląduje
// nowy projekt"), różną od `NOTE_TYPE_TO_SECTION_KEY` w `BrainIndex.ts` (tam `project_context`
// bez rankingu recency trafia do `'projects'`) - `buildBrainIndex` i tak przelicza faktyczne
// miejsce z metadanych notatek przy rebuildzie; to pole jest tylko etykietą w oknie review.
const TYPE_TO_SECTION_KEY: Record<string, BrainSectionKey> = {
    user: 'user',
    agent_rule: 'preferences',
    skill_hint: 'workflow',
    project_context: 'current',
    reference: 'projects',
};

const VALID_NOTE_TYPES = new Set(['user', 'agent_rule', 'skill_hint', 'project_context', 'reference']);

/**
 * Konwersja `unknown` -> string dla pól odpowiedzi LLM (`_parseAgentJsonResponse` - JSON od
 * modelu, bez walidacji schematem) - jedna funkcja zamiast N kopii `String(x || '')`, każda
 * osobno zgłaszana przez eslint jako bazowa stringifikacja.
 */
function _toText(value: unknown): string {
    return value ? _rawToString(value) : '';
}

/**
 * Osobna funkcja graniczna: dopiero jej wywołanie resetuje zawężenie TS z powrotem do gołego
 * `unknown`, więc `String(value)` tutaj nie zgłasza no-base-to-string (ten sam wzorzec co
 * `_safeStringify` w `core/utils/errorUtils.ts`). Wołaj wyłącznie z `_toText`.
 */
function _rawToString(value: unknown): string {
    return String(value);
}

const AGENT_RULE_PATTERN = /\b(zawsze|nigdy|preferuj|preferenc|wol[eę] gdy|lubi[eę] gdy|nie u[zż]ywaj|m[oó]w po|pisz w |r[oó]b w |u[zż]ywaj)\b/i;
// `obsek` ZOSTAJE świadomie — to heurystyka nad TEKSTEM USERA (jego własne zdania
// z rozmowy), nie nad niczym, co generuje plugin. Stare rozmowy i notatki nadal mówią
// „obsek", więc wycięcie słowa pogorszyłoby klasyfikację. Nic tu nie wymaga migracji.
const PROJECT_CONTEXT_PATTERN = /\b(projekt|vault|robimy|pkm|obsek|plugin|ten plugin|tworzymy|budujemy|repo)\b/i;

function detectNoteType(content: string): string {
    if (AGENT_RULE_PATTERN.test(content)) return 'agent_rule';
    if (PROJECT_CONTEXT_PATTERN.test(content)) return 'project_context';
    return 'user';
}

export class SaveSessionWorkflow {
    // `declare` = sama deklaracja typu, zero emitu.
    declare agentMemory: SaveAgentMemoryLike;
    declare app: unknown;
    declare settings: SaveSettingsLike;
    declare modalFactory: SaveSessionWorkflowOptions['modalFactory'];
    declare model: StreamChatModelLike | null;
    declare agent: SaveAgentLike | null;

    constructor(agentMemory: SaveAgentMemoryLike, options: SaveSessionWorkflowOptions = {}) {
        this.agentMemory = agentMemory;
        this.app = options.app || null;
        this.settings = options.settings || {};
        this.modalFactory = options.modalFactory || null;
        // Memory v3 LLM-driven proposal — passing both unlocks proposeBrainUpdatesViaAgent.
        // If either is missing the workflow falls back to regex proposeNotes() (backwards-compat).
        this.model = options.model || null;
        this.agent = options.agent || null;
    }

    static async run(
        agentMemory: SaveAgentMemoryLike,
        activeSession: ActiveSessionLike = {},
        options: SaveSessionWorkflowOptions = {},
    ): Promise<SaveSessionOutcome> {
        const workflow = new SaveSessionWorkflow(agentMemory, options);
        return workflow.run(activeSession);
    }

    /**
     * Prepare proposals (LLM or regex) — does NOT prompt user, does NOT mutate disk.
     * Caller (slash handler) can display its own progress UI while this resolves, then hand the
     * result to `applyDecision` after the user reviews via SaveSessionModal.
     *
     * Returned shape stays stable for both LLM and regex paths so the modal renders uniformly.
     *
     * `options` (wszystkie pola opcjonalne) idą prosto do `streamToComplete` —
     * `onChunk` (znak życia dla licznika w modalu), `signal` (działający „Anuluj": AbortController
     * z `save_session.js`), `watchdog` (zwis streamu przestaje wisieć do twardego XHR 600 s).
     * Bez `options` zachowanie jest niezmienione.
     *
     */
    async prepareProposals(
        activeSession: ActiveSessionLike = {},
        options: PrepareProposalsOptions = {},
    ): Promise<SaveSessionPrep> {
        if (!this.agentMemory) {
            throw new Error('SaveSessionWorkflow requires AgentMemory');
        }

        const sessionPath = activeSession.path || this.agentMemory.activeSessionPath;
        const messages = await this._resolveMessages(activeSession, sessionPath);

        // Nagłówek KAŻDEJ propozycji tej rundy (regex, poczekalnia rescue) ma trafić w JĘZYK
        // PLIKU brain.md TEGO agenta, nie w bieżący język interfejsu — odczyt raz, na starcie
        // (brak pliku → `getBrain()` zakłada go w języku UI i `resolveBrainLocale` to wykryje
        // z powrotem, więc wynik jest identyczny). Ścieżka LLM liczy WŁASNE `brainLocale`
        // niezależnie w `proposeBrainUpdatesViaAgent` (potrzebuje go też do promptu).
        //
        // `getBrain()` jest CELOWO fail-closed (rzuca na odczycie niepewnym - kontrakt
        // AgentMemory, patrz jej CLAUDE.md) - poprawne dla operacji, które NADPISUJĄ plik, ale
        // to nowe wywołanie (dodane wyłącznie po detekcję języka) nie istniało przed tą funkcją
        // na ścieżce regexowej - bez try/catch pad odczytu (dysk sieciowy) przerywałby CAŁE
        // `/save session` PRZED oknem review, którego user wcześniej i tak by dostał. Degradacja
        // jest bezpieczna: to wybór JĘZYKA ETYKIETY nowych notatek, nie operacja na danych.
        let brainLocale = uiBrainLocale();
        try {
            const currentBrain = await this.agentMemory.getBrain();
            brainLocale = resolveBrainLocale(currentBrain, uiBrainLocale());
        } catch (e) {
            log.warn('SaveSessionWorkflow', `prepareProposals: nie mogę odczytać brain.md do detekcji języka, spadam na język interfejsu: ${(e as ErrLike)?.message ?? String(e)}`);
        }

        const attempt = options.skipModel ? null : await this._tryProposeViaAgent(messages, options);
        const modelError = attempt instanceof Error ? attempt : undefined;
        const llmProposal = attempt instanceof Error ? null : attempt;
        const notes = llmProposal
            ? llmProposal.new_notes
            : this.proposeNotes(messages, activeSession.artifacts || [], brainLocale);
        // Memory v3 index contract: durable facts go into brain/*.md. brain.md is regenerated from
        // the note catalogue after accepted notes are created. `brainUpdates` carries
        // proposed „Na teraz" short-term updates (add/remove) — the modal renders them as a diff.
        const brainUpdates = llmProposal ? (llmProposal.na_teraz_updates || []) : [];

        // Kandydaci memory_rescue czekający w poczekalni
        // dołączają do TEJ SAMEJ listy — user je widzi i decyduje w JEDNYM, już istniejącym
        // modalu, zamiast osobnego mechanizmu review.
        const pendingNotes = await this._proposePendingRescue(brainLocale);

        return {
            sessionPath,
            messages,
            notes: [...notes, ...pendingNotes],
            brainUpdates,
            handoff: llmProposal?.handoff || '',
            llmDriven: Boolean(llmProposal),
            ...(modelError ? { modelError } : {}),
            messageCount: messages.length,
            // `usage` strzału propozycji (null na ścieżce regexowej) — caller księguje koszt.
            usage: llmProposal?.usage || null
        };
    }

    /**
     * Kandydaci memory_rescue czekający w `brain/pending_rescue/` → propozycje
     * kształtu `NoteProposal`, gotowe do dorzucenia do listy `notes`. Pochodzenie jest widoczne
     * jako prefiks opisu „[z kompresji okna, DATA]" (bez przebudowy renderu modalu — kolumna
     * notatek już renderuje `description` jako edytowalne pole). Prefiks jest doklejany TYLKO
     * do wyświetlenia: `brain.md` ma twardy budżet tokenów wstrzykiwany do KAŻDEGO promptu, więc
     * finalna notatka nie ma go dźwigać na zawsze — `applyDecision`/`_acceptPendingRescue`
     * zdejmuje go, jeśli user nie tknął pola opisu (patrz `pendingPrefixedDescription`).
     *
     * Padnięte listowanie ANI padnięte mapowanie NIE wywala `/save session` w całości —
     * kandydaci po prostu nie pojawią się w TEJ rundzie (zostają bezpiecznie na dysku,
     * `listPendingRescue` woła się ponownie przy następnej okazji). `.map()` musi siedzieć
     * w TYM SAMYM try co `listPendingRescue` — kandydat bez
     * `name`/`filename` z obcej implementacji `AgentMemory`-podobnej (typ deklaruje te pola,
     * ale runtime niczego nie egzekwuje) rzucałby przy `p.filename.replace(...)` i ubijał cały
     * zapis sesji dla WSZYSTKICH notatek, nie tylko dla kandydatów z poczekalni.
     */
    private async _proposePendingRescue(brainLocale: BrainLocale): Promise<NoteProposal[]> {
        if (!this.agentMemory.listPendingRescue) return [];
        try {
            const pending = await this.agentMemory.listPendingRescue();
            return pending.map((p): NoteProposal => {
                const type = VALID_NOTE_TYPES.has(p.type as string) ? (p.type as string) : 'reference';
                const date = (p.created || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
                const label = t('modal.save_session.pending_rescue_label', { date });
                const original = p.description || '';
                const prefixed = original ? `[${label}] ${original}` : `[${label}]`;
                return {
                    name: p.name || p.filename.replace(/\.md$/, ''),
                    description: prefixed,
                    type,
                    section: sectionHeading(TYPE_TO_SECTION_KEY[type] || 'current', brainLocale),
                    content: p.content || '',
                    why: p.why || '',
                    how_to_apply: p.how_to_apply || '',
                    accepted: true,
                    pendingFilename: p.filename,
                    pendingOriginalDescription: original,
                    pendingPrefixedDescription: prefixed,
                };
            });
        } catch (e) {
            log.warn('SaveSessionWorkflow', `listPendingRescue (albo mapowanie kandydatów) padło, pomijam tę rundę: ${(e as ErrLike).message as string}`);
            return [];
        }
    }

    /**
     * Accept jednej propozycji-z-poczekalni: `AgentMemory.acceptPendingRescue` tworzy prawdziwą
     * notatkę w `brain/` (reużywa `writeBrainNote` — kolizje nazw i `brain.log` załatwione tam)
     * i kasuje plik z poczekalni. Brak metody na `agentMemory` (stara atrapa) → traktujemy jak
     * zwykłą propozycję, żeby kandydat nie przepadł w ciszy zamiast wylądować w brain/.
     */
    private async _acceptPendingRescue(note: NoteProposal): Promise<CreatedBrainNote> {
        if (!this.agentMemory.acceptPendingRescue || !note.pendingFilename) {
            return this._createBrainNote(note);
        }
        // Prefiks pochodzenia był doklejony TYLKO na potrzeby modalu (token economy — patrz
        // docstring `_proposePendingRescue`). User, który NIE tknął pola opisu, dostaje czysty
        // oryginał; kto go edytował — dostaje dokładnie to, co napisał.
        const description = note.description === note.pendingPrefixedDescription
            ? (note.pendingOriginalDescription || '')
            : (note.description || '');
        const result = await this.agentMemory.acceptPendingRescue(note.pendingFilename, {
            name: note.name,
            description,
            type: note.type,
            content: note.content,
            why: note.why,
            how_to_apply: note.how_to_apply,
        });
        return { path: result.path, filename: result.filename, name: result.name };
    }

    /** Reject jednej propozycji-z-poczekalni: kasuje plik, nic nie trafia do `brain/`. */
    private async _rejectPendingRescue(filename: string): Promise<void> {
        if (!this.agentMemory.rejectPendingRescue) return;
        try {
            await this.agentMemory.rejectPendingRescue(filename);
        } catch (e) {
            log.warn('SaveSessionWorkflow', `rejectPendingRescue padło dla ${filename}: ${(e as ErrLike).message as string}`);
        }
    }

    /**
     * Apply a user-approved decision: archive the session, create accepted brain notes, rebuild
     * brain.md as an index, maybe trigger ArchiveWorkflow.
     *
     * Archiwum idzie PIERWSZE (N-08) i tylko ono może przerwać całość: jego błąd zostawia rozmowę i pamięć
     * bez zmian, więc ponowienie nie dubluje notatek. Po przeniesieniu pliku nic już nie rzuca, bo rozmowa
     * wróciłaby do okna bez pliku: nieudana notatka wraca w `noteFailures`, a nieudany spis w `memoryIncomplete`.
     */
    async applyDecision(
        activeSession: ActiveSessionLike | null | undefined,
        prep: Pick<SaveSessionPrep, 'sessionPath'> | null | undefined,
        decision: SaveSessionDecision | null | undefined,
    ): Promise<SaveSessionOutcome> {
        if (!decision || decision.action === 'cancel') {
            return { cancelled: true, notesCreated: [], brainChanged: false, archivedPath: null };
        }

        const sessionPath = prep?.sessionPath || activeSession?.path || this.agentMemory.activeSessionPath;
        // `sessionPath` zostaje `string | null | undefined` — bramka niżej jest jedyną walidacją.
        const archivedPath = sessionPath ? await this.agentMemory.archiveActiveSession(sessionPath, decision.handoff,
            ...(activeSession?.ledLocally || activeSession?.subResults?.length ? [{
                ...(activeSession.ledLocally ? { ledLocally: true } : {}),
                ...(activeSession.subResults?.length ? { subResults: activeSession.subResults } : {}),
            }] : [])) : null;

        const notesCreated: CreatedBrainNote[] = [];
        // Każda notatka ma WŁASNY try/catch — pad jednej pozycji (np.
        // write() rzucający na dysku sieciowym) nie ma prawa zablokować rebuildBrainIndex /
        // writeNaTeraz niżej dla tego, co się udało: utworzone notatki zostawałyby na dysku, ale
        // POZA indeksem. Sąsiedni `_rejectPendingRescue` już ma
        // ten wzorzec (własny try/catch + log.warn) — reszta pętli dostaje go teraz też.
        const noteFailures: NoteFailure[] = [];
        for (const note of decision.notes || []) {
            try {
                // Propozycje z poczekalni `brain/pending_rescue/` mają zawsze
                // rozstrzygnięcie — accept TWORZY notatkę, reject KASUJE kandydata. Zwykła
                // propozycja sesji, gdy odznaczona, po prostu nigdy nie powstaje (bez zmian).
                if (note?.pendingFilename) {
                    if (note.accepted === false) {
                        await this._rejectPendingRescue(note.pendingFilename);
                        continue;
                    }
                    notesCreated.push(await this._acceptPendingRescue(note));
                    continue;
                }
                if (note?.accepted === false) continue;
                notesCreated.push(await this._createBrainNote(note));
            } catch (e) {
                const message = (e as ErrLike)?.message || String(e);
                log.warn('SaveSessionWorkflow', `applyDecision: notatka "${note?.name || '(bez nazwy)'}" nie zapisała się, pomijam i idę dalej: ${message}`);
                noteFailures.push({ name: note?.name || '', error: message });
            }
        }

        let brainChanged = false;
        let memoryIncomplete = false as boolean;
        try {
            brainChanged = Boolean((await this.agentMemory.rebuildBrainIndex?.())?.changed);
        } catch (e) {
            memoryIncomplete = true;
            log.warn('SaveSessionWorkflow', `applyDecision: spis brain.md nie odświeżył się: ${(e as ErrLike)?.message || String(e)}`);
        }

        // Apply accepted „Na teraz" short-term updates (add/remove) through the writer.
        // These mutate brain.md's ephemeral sections in place (the sole create-only exception).
        const naTerazOps = (decision.brainUpdates || [])
            .filter(u => u && u.accepted !== false)
            .map(u => this._toNaTerazOp(u))
            .filter(Boolean) as NaTerazOpLike[];
        if (naTerazOps.length > 0 && this.agentMemory.writeNaTeraz) {
            try {
                await this.agentMemory.writeNaTeraz(naTerazOps);
            } catch (e) {
                memoryIncomplete = true;
                log.warn('SaveSessionWorkflow', `„Na teraz" update failed: ${(e as ErrLike).message as string}`);
            }
        }

        // Licznik do progu konsolidacji. Bez niego nie ruszy automat, a następny zapis policzy od nowa.
        let state: SaveStateLike = {};
        let brainNoteCount = 0;
        try {
            state = await this.agentMemory.stateManager.read();
            brainNoteCount = (await this.agentMemory.listBrainNotes()).length;
        } catch (e) {
            log.warn('SaveSessionWorkflow', `applyDecision: nie policzyłem progu konsolidacji: ${(e as ErrLike)?.message || String(e)}`);
        }
        // Progi (sesje `>=`, notatki `>`) razem z wyłącznikami usera liczy jedno miejsce, `consolidationStatus.ts`.
        const autoPlan = planAutoConsolidation(state, brainNoteCount, this.settings);

        // Archiwizacja nie jest wołana bezpośrednio stąd — próg konsolidacji (i wyłączniki auto-
        // konsolidacji opcjonalnej) odpala wołacz przez `consolidationRunner` na podstawie
        // zwracanych `shouldTriggerArchive`/`consolidationInclude`.

        return {
            cancelled: false,
            action: decision.action || 'archive',
            notesCreated,
            brainChanged,
            archivedPath,
            shouldTriggerArchive: autoPlan.trigger,
            consolidationInclude: autoPlan.include,
            ...(noteFailures.length > 0 ? { noteFailures } : {}),
            ...(memoryIncomplete ? { memoryIncomplete: true as const } : {}),
            counters: {
                archived_since_last_consolidation: state.archived_since_last_consolidation,
                brain_notes: brainNoteCount
            }
        };
    }

    /**
     * Convenience wrapper: prepare → modal → apply. Kept so unit tests and any non-UI caller can
     * still drive the full flow in one call. The slash handler bypasses this and uses
     * prepareProposals/applyDecision directly so it can show a loading modal first.
     */
    async run(activeSession: ActiveSessionLike = {}): Promise<SaveSessionOutcome> {
        const prep = await this.prepareProposals(activeSession);
        const decision = await this._prompt({
            agentName: this.agentMemory.agentName,
            sessionPath: prep.sessionPath,
            notes: prep.notes,
            brainUpdates: prep.brainUpdates,
            handoff: prep.handoff,
            messageCount: prep.messageCount,
            llmDriven: prep.llmDriven
        });
        return this.applyDecision(activeSession, prep, decision);
    }

    /**
     * `brainLocale` jest WYMAGANE (świadomie bez domyślnej wartości - patrz `BuildBrainIndexInput.locale`
     * w `BrainIndex.ts`, ten sam powód): wołacz produkcyjny (`prepareProposals`) zawsze zna
     * język pliku brain.md agenta z wcześniejszego `getBrain()`, więc podanie go jest tanie, a
     * cichy default ukryłby pomyłkę wołacza, który zapomniał go policzyć.
     */
    proposeNotes(messages: SessionMessageLike[] = [], artifacts: SessionArtifactLike[] = [], brainLocale: BrainLocale): NoteProposal[] {
        const text = this._messagesToText(messages);
        const proposals: NoteProposal[] = [];
        const rememberRegex = /pami[eę]taj(?:\s+prosz[eę])?(?:,)?\s+(?:że|ze)\s+([^\n.!?]+[.!?]?)/gi;
        let match: RegExpExecArray | null;
        while ((match = rememberRegex.exec(text)) !== null) {
            const content = match[1].trim();
            if (!content) continue;
            const name = this._titleFromContent(content);
            const type = detectNoteType(content);
            proposals.push({
                name,
                description: `Zapamietane z sesji: ${content.slice(0, 120)}`,
                type,
                section: sectionHeading(TYPE_TO_SECTION_KEY[type] || 'current', brainLocale),
                content,
                accepted: true
            });
        }

        for (const artifact of artifacts || []) {
            if (!artifact?.title && !artifact?.content) continue;
            proposals.push({
                name: artifact.title || 'Artefakt z sesji',
                description: 'Kontekst z artefaktu utworzonego w sesji',
                type: 'reference',
                section: sectionHeading('projects', brainLocale),
                content: artifact.content || artifact.title,
                accepted: true
            });
        }

        return this._dedupeNotes(proposals);
    }

    /**
     * Memory v3 LLM proposal path. Returns null when the workflow lacks a model/agent, and the error
     * itself when the LLM call/parse fails, so the review window can say so instead of claiming that
     * there is nothing to remember. Either way the caller falls back to regex `proposeNotes` (the "Na teraz" side
     * of the fallback has no regex counterpart: `brainUpdates` just becomes `[]`, see
     * `prepareProposals`).
     */
    private async _tryProposeViaAgent(
        messages: SessionMessageLike[],
        options: PrepareProposalsOptions = {},
    ): Promise<AgentProposal | Error | null> {
        // Agent no longer carries the factory prompt — resolver provides it, so a fresh
        // agent still gets the LLM path. Only "no model / no active agent" falls back to regex.
        if (!this.model || !this.agent) return null;
        if (!Array.isArray(messages) || messages.length === 0) return null;
        try {
            return await this.proposeBrainUpdatesViaAgent(messages, options);
        } catch (e) {
            // Zwis / anulowanie przez usera NIE MOŻE po cichu spaść na regexy — user ma
            // zobaczyć „padło, ponów?" zamiast wyników udających propozycje modelu.
            if (options.rethrowStreamErrors !== false && this._isStreamControlError(e)) throw e;
            log.warn('SaveSessionWorkflow', `LLM proposal failed, falling back to regex: ${(e as ErrLike).message as string}`);
            return e instanceof Error ? e : new Error(String((e as ErrLike)?.message ?? e));
        }
    }

    /** Czy to nasze przerwanie streamu (zwis / abort), a nie zwykła awaria modelu. */
    private _isStreamControlError(error: unknown): boolean {
        return (error as ErrLike)?.code === STREAM_ERROR_CODES.STALLED || (error as ErrLike)?.code === STREAM_ERROR_CODES.ABORTED;
    }

    /**
     * Call the active agent's model with its `save_session_prompt`, feed the transcript + current
     * brain/*.md notes, parse a structured JSON proposal. Caller is `_tryProposeViaAgent`.
     */
    async proposeBrainUpdatesViaAgent(
        messages: SessionMessageLike[],
        options: PrepareProposalsOptions = {},
    ): Promise<AgentProposal> {
        const currentBrain = await this.agentMemory.getBrain();
        // Nagłówek promptu ma mówić modelowi o nagłówkach, które NAPRAWDĘ są w pliku tego
        // agenta - patrz gotcha „język pliku ≠ język prozy" w `workPrompts.ts`.
        const brainLocale = resolveBrainLocale(currentBrain, uiBrainLocale());
        const userPayload = {
            agent: this.agent?.name || this.agentMemory.agentName,
            message_count: messages.length,
            current_brain: currentBrain,
            transcript: messages.map(m => ({
                role: m.role,
                content: Array.isArray(m.content)
                    ? m.content.map(part => part?.text || part?.content || '').join('\n')
                    : (m.content || '')
            }))
        };
        const resolvedSavePrompt = resolveWorkPrompt(
            this.agent,
            'save_session_prompt',
            this.settings,
            factoryWorkPrompt('save_session', undefined, brainLocale),
        );
        // Nadpisanie usera (agent/global) może NIEŚĆ te same placeholdery - podstawiamy je tu,
        // OSOBNO od `factoryWorkPrompt` (który już podstawił je dla ŚCIEŻKI fabrycznej), żeby
        // nadpisanie dostało tę samą podmianę. Idempotentne na tekście fabrycznym (no-op).
        const savePrompt = fillBrainSectionPlaceholders(resolvedSavePrompt, brainLocale);
        const llmMessages: StreamMessage[] = [
            { role: 'system', content: savePrompt },
            { role: 'user', content: JSON.stringify(userPayload) }
        ];
        // onChunk/signal/watchdog przekazywane 1:1 (bez nich zachowanie jak dotąd).
        const { text, usage } = await streamToComplete(this.model!, llmMessages, {
            onChunk: options.onChunk,
            onWaiting: options.onWaiting,
            signal: options.signal,
            watchdog: options.watchdog,
        });
        // Surowe `usage` z tego strzału jedzie dalej (kontrakt propozycji bez zmian, doszło
        // jedno pole). Bez niego jedyne wywołanie LLM w `/save session` było niewidzialne w koszcie
        // — `CostLog` znał tylko konsolidację.
        return { ...this._parseAgentJsonResponse(text, brainLocale), usage: usage || null };
    }

    /**
     * Strip optional ```json fences, parse, validate against the Memory v3 note contract.
     * Throws when the structure is malformed — caller catches and falls back to regex.
     *
     * `brainLocale` domyślnie `uiBrainLocale()` - realny wołacz produkcyjny
     * (`proposeBrainUpdatesViaAgent`) zawsze podaje wykryte z `getBrain()`; default zostaje
     * wyłącznie dla bezpośrednich wywołań (testy), które nie sprawdzają `section`.
     */
    _parseAgentJsonResponse(text: unknown, brainLocale: BrainLocale = uiBrainLocale()): AgentProposal {
        const raw = _toText(text).trim();
        if (!raw) throw new Error('Empty LLM response');
        const stripped = raw
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
        let parsed: { new_notes?: unknown; na_teraz?: unknown; handoff?: unknown };
        try {
            parsed = JSON.parse(stripped) as typeof parsed;
        } catch {
            // Last-resort: extract the first {...} block — handles models that wrap with prose.
            const match = stripped.match(/\{[\s\S]*\}/);
            try {
                if (!match) throw new Error('No JSON object in LLM response');
                parsed = JSON.parse(match[0]) as typeof parsed;
            } catch (e) {
                // Zepsute albo ucięte `handoff` nie może zabrać notatek ani „Na teraz".
                const rescued = parseAroundBrokenHandoff(stripped);
                if (!rescued) throw e;
                log.warn('SaveSessionWorkflow', `LLM reply is not clean JSON, kept the readable fields: ${Object.keys(rescued).join(', ')}`);
                parsed = rescued;
            }
        }

        const newNotes = Array.isArray(parsed?.new_notes) ? parsed.new_notes : [];

        const cleanNotes: NoteProposal[] = newNotes
            .map((n: Record<string, unknown>): NoteProposal | null => {
                const type = VALID_NOTE_TYPES.has(n?.type as string) ? (n.type as string) : 'reference';
                const name = _toText(n?.name).trim();
                const content = _toText(n?.content).trim();
                if (!name || !content) return null;
                return {
                    name,
                    description: _toText(n?.description).trim(),
                    type,
                    content,
                    why: _toText(n?.why).trim(),
                    how_to_apply: _toText(n?.how_to_apply).trim(),
                    section: sectionHeading(TYPE_TO_SECTION_KEY[type] || 'current', brainLocale),
                    accepted: true
                };
            })
            .filter(Boolean) as NoteProposal[];

        // Legacy brain_updates are parsed for backwards compatibility, but the workflow no longer
        // applies them. Facts belong in brain/*.md; brain.md is a categorized index.
        // na_teraz → short-term „Na teraz" updates (add/remove), reviewed in the modal.
        // handoff → opcjonalne; nadpisany prompt bez tego pola daje po prostu ''.
        return {
            brain_updates: [],
            new_notes: cleanNotes,
            na_teraz_updates: this._parseNaTerazUpdates(parsed?.na_teraz),
            handoff: parseHandoffField(parsed?.handoff),
        };
    }

    /**
     * Turn the LLM's `na_teraz: { user: {add,remove}, environment: {add,remove} }` block into flat
     * review items `{action:'ADD'|'DELETE', section, content, oldContent, accepted}` for the modal.
     */
    private _parseNaTerazUpdates(naTeraz: unknown): NaTerazUpdate[] {
        if (!naTeraz || typeof naTeraz !== 'object') return [];
        const updates: NaTerazUpdate[] = [];
        for (const section of ['user', 'environment']) {
            const bucket = (naTeraz as Record<string, { add?: unknown; remove?: unknown } | undefined>)[section];
            if (!bucket || typeof bucket !== 'object') continue;
            for (const raw of Array.isArray(bucket.add) ? bucket.add : []) {
                const content = String(raw || '').replace(/\s+/g, ' ').trim();
                if (content) updates.push({ action: 'ADD', section, content, oldContent: '', accepted: true });
            }
            for (const raw of Array.isArray(bucket.remove) ? bucket.remove : []) {
                const oldContent = String(raw || '').replace(/\s+/g, ' ').trim();
                if (oldContent) updates.push({ action: 'DELETE', section, content: '', oldContent, accepted: true });
            }
        }
        return updates;
    }

    /** Map a modal review item to a writeNaTeraz op ({section, add?, remove?}), or null when unusable. */
    private _toNaTerazOp(update: NaTerazUpdate | null | undefined): NaTerazOpLike | null {
        const action = String(update?.action || 'ADD').toUpperCase();
        const section = update?.section;
        if (!section) return null;
        if (action === 'DELETE') {
            const remove = update.oldContent || update.content || '';
            return remove ? { section, remove } : null;
        }
        if (action === 'UPDATE') return { section, add: update.content || '', remove: update.oldContent || '' };
        return update.content ? { section, add: update.content } : null; // ADD
    }

    private async _resolveMessages(
        activeSession: ActiveSessionLike,
        sessionPath: string | null | undefined,
    ): Promise<SessionMessageLike[]> {
        if (Array.isArray(activeSession.messages)) return activeSession.messages;
        if (sessionPath && this.agentMemory.loadActiveSession) {
            const parsed = await this.agentMemory.loadActiveSession(sessionPath);
            return parsed?.messages || [];
        }
        return [];
    }

    private async _prompt(payload: SaveSessionModalPayload): Promise<SaveSessionDecision | null | undefined> {
        const modal = this.modalFactory
            ? this.modalFactory(payload)
            : null;
        if (modal?.prompt) return modal.prompt();
        return {
            action: 'archive',
            notes: payload.notes,
            brainUpdates: payload.brainUpdates,
            handoff: payload.handoff
        };
    }

    /**
     * Zapisz notatkę zaakceptowaną w modalu `/save session` przez KANONICZNĄ ścieżkę
     * `AgentMemory.writeBrainNote` — create-with-suffix + kolejka zapisu + stopka Why/How z i18n
     * + escapowanie frontmattera przez `JSON.stringify`, ta sama, której używają `memory_save`
     * i accept z poczekalni rescue (`writeBrainNote` sam woła `ensureMemoryStructure` i
     * `appendBrainLog('create', ..., 'save_session')` — wołacz nie dubluje żadnego z nich).
     *
     * Escapowanie frontmattera musi iść przez `JSON.stringify`, nie przez prostą podmianę
     * dwukropka — dwukropek w treści usera (np. „spotkanie 14:30") inaczej wraca trwale
     * okaleczony (np. „spotkanie 14 -30").
     */
    async _createBrainNote(note: NoteProposal): Promise<CreatedBrainNote> {
        return this.agentMemory.writeBrainNote(
            {
                name: note.name,
                description: note.description,
                type: note.type,
                content: note.content,
                why: note.why,
                how_to_apply: note.how_to_apply,
            },
            { source: 'save_session' },
        );
    }

    // Martwy parametr `updates` usunięty - ciało go nie czytało
    // (metoda tylko przebudowuje indeks i raportuje, czy plik się zmienił).
    async _applyBrainUpdates(): Promise<boolean> {
        const before = await this.agentMemory.getBrain();
        await this.agentMemory.rebuildBrainIndex?.();
        const after = await this.agentMemory.getBrain();
        return after !== before;
    }

    private _messagesToText(messages: SessionMessageLike[] | null | undefined): string {
        return (messages || [])
            .map(message => Array.isArray(message?.content)
                ? message.content.map(part => part.text || part.content || '').join('\n')
                : (message?.content || ''))
            .join('\n');
    }

    private _titleFromContent(content: string): string {
        return content
            .replace(/^[-*\s]+/, '')
            .split(/\s+/)
            .slice(0, 6)
            .join(' ')
            .replace(/[.:;!?]+$/, '')
            || 'Notatka z sesji';
    }

    private _dedupeNotes(notes: NoteProposal[]): NoteProposal[] {
        const seen = new Set<string>();
        return notes.filter(note => {
            const key = `${note.type}:${note.content}`.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }
}

/** Propozycja z modelu po sparsowaniu (`brain_updates` zostaje pusty — legacy). */
export interface AgentProposal {
    brain_updates: unknown[];
    new_notes: NoteProposal[];
    na_teraz_updates: NaTerazUpdate[];
    handoff: string;
    /** surowe `usage` strzału — dokładane w `proposeBrainUpdatesViaAgent` */
    usage?: unknown;
}
