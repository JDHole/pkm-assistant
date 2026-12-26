/**
 * turnOwner — kto jest WŁAŚCICIELEM tury/okna rozmowy.
 *
 * Zasada: wszystko, czego potrzebuje bieg, jest ZAMROŻONE w chwili zlecenia i odczytywane
 * STAMTĄD — nigdy z globalnych luster pluginu (`agentManager.activeAgent`, `getActiveMemory()`,
 * `plugin.currentAutonomy`). Okno rozmowy (`RollingWindow`) powstaje raz per zakładka, a jego
 * providery (indeks pamięci, model kompresji, ratunek pamięci) bywają wołane DŁUGO PO tym, jak
 * user przełączył zakładkę — bez zamrożenia rozstrzygałyby się wtedy po agencie, który akurat
 * jest na wierzchu, i transkrypt agenta X pojechałby modelem agenta Y, a jego trwałe notatki
 * `brain/` wylądowałyby w pamięci Y.
 *
 * Ten plik jest CELOWO wolny od `obsidian` i od DOM-u — dzięki temu ma testy jednostkowe
 * (`turnOwner.test.ts`), a `chat_session.ts` (który importuje `Notice`) tylko go wywołuje.
 */
import { sendAdmission } from './sendAdmission.js';
import { conversationAgent, goneAgentName } from '../conversationAgent.js';
import { resolveWorkPrompt } from '../../../core/index.js';
import { log } from '../../../core/utils/Logger.js';
import { defaultCompressionPrompt } from './compressionPrompt.js';
import { SessionEpochPersistenceError } from '../../memory/index.js';
import type { AgentMemory, SessionEpochFailure } from '../../memory/index.js';
import type { Agent } from '../../agents/index.js';
import type { ChatTab } from './chatViewShape.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';
import type { BrainNoteInput } from '../../memory/index.js';
import type { RollingWindow } from './RollingWindow.js';
import { t } from '../../../core/i18n/index.js';
import { planSummary } from './summaryModels.js';
import type { SummaryWindow } from './summaryModels.js';
import { getAccountRefusal, resolveModelSelection } from '../../models/index.js';
import type { ChatModel, ModelRef, ResolverAgentLike, ResolverPluginLike } from '../../models/index.js';
import type { ToolRegistry } from '../../tools/index.js';
import type { AutonomyMode, CrystalNoticeOptions, TokenTracker, WorkPromptSettings } from '../../../core/index.js';

/**
 * Profil agenta-właściciela. Właścicielem typu jest `modules/agents` — ten plik czyta z niego
 * DWA pola (`name`, `memory_rescue`), a resztę tylko przenosi do okna i do modelu.
 */
export type OwnerAgentLike = Agent | null;
export type OwnerMemoryLike = AgentMemory | null;

export type OwnerManagerLike = {
    getAgent?(name: string): OwnerAgentLike | undefined;
    getActiveAgent?(): OwnerAgentLike | undefined;
    getAgentMemory?(name: string): OwnerMemoryLike;
    getActiveMemory?(): OwnerMemoryLike;
    isAgentGone?(name: string): boolean;
} | null | undefined;

/** Zakładka w zakresie, jakiego dotyka pytanie „czy właściciel jest na wierzchu". */
type OwnerTabLike = ChatTab;

/**
 * Widok w zakresie, jaki czyta ten plik. Świadomie STRUKTURALNY, nie `ChatViewLike`:
 * moduł jest node-testowalny, a jego test podstawia własne atrapy widoku.
 *
 * Modele (`_getMinionModel`/`get_chat_model`) są tu `unknown` — plik ich nie interpretuje,
 * tylko przekazuje do okna; zawężenie stoi w JEDNYM miejscu, przy `modelProvider` niżej.
 */
/** Widok w zakresie, jaki czyta samo ZAMROŻENIE właściciela (bez providerów okna). */
export interface FreezeViewLike {
    plugin?: { agentManager?: OwnerManagerLike; toolRegistry?: Pick<ToolRegistry, 'filterByAgent'> } | null;
    chatTabs?: OwnerTabLike[];
    rollingWindow?: RollingWindow | null;
    tokenTracker?: TokenTracker | null;
    _agentStates?: Map<string, { rollingWindow: RollingWindow }>;
    currentAutonomy?: AutonomyMode;
    currentArtifactId?: string | null;
}

export interface OwnerViewLike extends FreezeViewLike {
    env?: { settings?: WorkPromptSettings | null } | null;
    plugin?: FreezeViewLike['plugin'] & { showCrystalNotice?(message: string, options?: CrystalNoticeOptions): unknown };
    _getMinionModel(agent: OwnerAgentLike): unknown;
    get_chat_model?(opts: { agent?: OwnerAgentLike; choice?: ConversationModelChoice | null; skipCache?: boolean }): unknown;
    _buildEmergencyTaskContext(agentName: string | null): string;
    _renderMemorySavedNote(count: number): void;
    _updateTokenPanel?(): void;
}

/**
 * Nazwa agenta-właściciela. Jawna nazwa (z zakładki / ze zdarzenia) WYGRYWA; brak nazwy =
 * spadamy na aktywnego, ale tylko w chwili ZAKŁADANIA okna, nigdy w trakcie biegu.
 */
export function resolveOwnerAgentName(
    agentManager: OwnerManagerLike,
    explicitName?: string | null,
): string | null {
    const explicit = typeof explicitName === 'string' ? explicitName.trim() : '';
    if (explicit) return explicit;
    return agentManager?.getActiveAgent?.()?.name || null;
}

/**
 * Profil agenta-właściciela. Gdy nazwa jest znana, NIE ma zjazdu na aktywnego — inaczej model
 * i uprawnienia kompresji brałyby się od agenta, który akurat jest na wierzchu.
 */
export function resolveOwnerAgent(
    agentManager: OwnerManagerLike,
    ownerName: string | null | undefined,
): OwnerAgentLike {
    if (!ownerName) return agentManager?.getActiveAgent?.() || null;
    return agentManager?.getAgent?.(ownerName) || null;
}

/**
 * Pamięć agenta-właściciela. Fail-closed: znana nazwa bez wpisu w `agentMemories` = `null`
 * (odmowa), a nie cudzy katalog `brain/` — ten sam wzór stosują narzędzia pamięci.
 */
export function resolveOwnerMemory(
    agentManager: OwnerManagerLike,
    ownerName: string | null | undefined,
): OwnerMemoryLike {
    if (!ownerName) return agentManager?.getActiveMemory?.() || null;
    return agentManager?.getAgentMemory?.(ownerName) || null;
}

/**
 * Ratunek pamięci przed kompresją — zapis kandydatów jako notatek W POCZEKALNI
 * `brain/pending_rescue/`, NIE wprost do `brain/`. User zatwierdza je istniejącą drogą
 * `/save session` (`SaveSessionWorkflow`/`SaveSessionModal`) — patrz
 * `AgentMemory.acceptPendingRescue`/`rejectPendingRescue`. Wyłącznik `memory_rescue` i
 * katalog docelowy biorą się od WŁAŚCICIELA okna.
 *
 * Fail-soft: gdy `mem` nie ma jeszcze `writePendingRescue` (stara atrapa) albo
 * zapis do poczekalni PADNIE, wracamy do dawnej ścieżki — `writeBrainNote` wprost. Lepszy
 * niezreview'owany zapis niż utrata kandydata, którego okno kompresji zaraz odrzuci.
 *
 * @returns ile kandydatów realnie wylądowało na dysku (w poczekalni ALBO, na fail-soft, w brain/)
 */
export async function saveMemoryCandidatesFor(
    agentManager: OwnerManagerLike,
    ownerName: string | null | undefined,
    candidates: BrainNoteInput[] = [],
): Promise<number> {
    const ownerAgent = resolveOwnerAgent(agentManager, ownerName);
    // Per-agent wyłącznik ratunku pamięci przed kompresją (default ON).
    if (ownerAgent && ownerAgent.memory_rescue === false) return 0;
    const mem = resolveOwnerMemory(agentManager, ownerName);
    if (!mem?.writeBrainNote || !Array.isArray(candidates) || candidates.length === 0) return 0;
    let saved = 0;
    // Poczekalnia nie należy do indeksu: przebudowa tylko po realnym zapisie do brain/.
    let wroteToBrain = false;
    for (const candidate of candidates) {
        if (mem.writePendingRescue) {
            // Ścieżka poczekalni: fallback do writeBrainNote odpala się TYLKO stąd — nigdy
            // z gałęzi „atrapa bez poczekalni" niżej, żeby padnięty writeBrainNote nie był
            // ponawiany drugi raz z tymi samymi argumentami.
            // AgentMemory.writePendingRescue sam już broni się przed torn-write
            // (probeFile po catchu), więc ten catch łapie WYŁĄCZNIE zapisy, które NA PEWNO
            // nie doszły.
            try {
                const result = await mem.writePendingRescue(candidate, { source: 'auto_compaction' });
                if (result?.path) saved++;
            } catch (e) {
                // Fail-soft: zapis DO POCZEKALNI padł. Lepszy niezreview'owany zapis wprost do
                // brain/ niż utrata kandydata — okno kompresji, z którego przyszedł, zaraz
                // odrzuci surową rozmowę, więc to jedyna kopia tego faktu.
                try {
                    const fallback = await mem.writeBrainNote(candidate, { source: 'auto_compaction' });
                    if (fallback?.path) { saved++; wroteToBrain = true; }
                    log.warn('Chat', `Memory candidate: poczekalnia padła, zapis wprost do brain/ (fail-soft): ${(e as Error)?.message || String(e)}`);
                } catch (e2) {
                    log.warn('Chat', `Memory candidate save failed (poczekalnia i fallback): ${(e2 as Error)?.message || String(e2)}`);
                }
            }
            continue;
        }
        // Atrapa bez poczekalni (testy / mem starego kształtu) — stare zachowanie wprost,
        // BEZ retry na pad: to już jest bezpośrednia droga, nie „fallback" po niczym.
        try {
            const result = await mem.writeBrainNote(candidate, { source: 'auto_compaction' });
            if (result?.path) { saved++; wroteToBrain = true; }
        } catch (e) {
            log.warn('Chat', `Memory candidate save failed: ${(e as Error)?.message || String(e)}`);
        }
    }
    if (wroteToBrain) {
        try { await mem.rebuildBrainIndex?.(); } catch { /* index refresh best-effort */ }
    }
    return saved;
}

/**
 * Czy zakładka WŁAŚCICIELA okna jest AKURAT na wierzchu.
 *
 * Callbacki okna (`onSummarized`/`onToolsTrimmed`/`onMemoryCandidates`) malują do JEDYNEGO
 * `messages_container` widoku (jeden kontener na cały `ChatView`, nie per zakładka). Kompresja
 * końca tury LECI bezwarunkowo także dla zakładki w tle — to jest zasada o DANYCH (transkrypt,
 * plik sesji), nie o DOM-ie. Bez tej bramki blok „skompresowano #N" agenta A malowałby się
 * fizycznie w rozmowie agenta B, którą user akurat czyta (z licznikami policzonymi z okna A),
 * i znikałby dopiero przy najbliższym `render_messages()` — czysty artefakt cudzej tury.
 */
export function isOwnerTabActive(view: { chatTabs?: OwnerTabLike[] } | null | undefined, ownerName: string | null): boolean {
    const tabs = view?.chatTabs;
    // Brak modelu zakładek (atrapy widoku bez `chatTabs`, kontekst bez multi-tab) = nie ma czego
    // gasić — stare zachowanie, maluj.
    if (!Array.isArray(tabs) || tabs.length === 0) return true;
    return (tabs.find((tab) => tab?.isActive)?.agentName ?? null) === ownerName;
}

/**
 * Część opcji `RollingWindow`, która zależy od TOŻSAMOŚCI właściciela okna. Wszystkie providery
 * rozwiązują agenta/pamięć LENIWIE po `ownerName` (profil może zostać podmieniony przez reload),
 * ale NIGDY po globalnym lustrze.
 *
 * @param view - odbiorca mixinów ChatView (`_getMinionModel`, `_buildEmergencyTaskContext`, …)
 * @param owner - nazwa agenta zakładki, do której należy to okno; pytana przy każdym użyciu, bo agent może zmienić nazwę
 * @param isOwnerActive - bramka konkretnego okna dla callbacków malujących do widoku
 * @param modelChoice - wybór modelu obowiązujący kompresję TEGO okna (czytany przy każdym użyciu)
 * @param summaryWindow - okno, którego autorzy i zgody mówią, co wolno wysłać do chmury
 */
const SIGN_IN_NOTICE_GAP_MS = 60_000;

export function buildOwnerWindowOptions(
    view: OwnerViewLike,
    owner: string | null | (() => string | null),
    isOwnerActive: () => boolean = () => isOwnerTabActive(view, typeof owner === 'function' ? owner() : owner),
    modelChoice: () => ConversationModelChoice | undefined = () => undefined,
    summaryWindow: () => SummaryWindow | undefined = () => undefined,
) {
    const am = (): OwnerManagerLike => view?.plugin?.agentManager;
    const ownerName = () => typeof owner === 'function' ? owner() : owner;
    // Bez tego brak agenta oznaczałby niżej „weź aktywnego", czyli cudzy model.
    const isGone = () => { const name = ownerName(); return !!name && am()?.isAgentGone?.(name) === true; };
    // Szkielet kompresji rozstrzygany raz, przy zakładaniu okna (agent>global>factory).
    const compressionPrompt = resolveWorkPrompt(
        resolveOwnerAgent(am(), ownerName()),
        'compression_prompt',
        view?.env?.settings,
        defaultCompressionPrompt(),
    );
    const resolver = view?.plugin as unknown as ResolverPluginLike;
    const signedOut = (slot: 'summary' | 'main'): ModelRef | null => {
        const agent = resolveOwnerAgent(am(), ownerName());
        if (slot === 'summary' && agent?.minionEnabled === false) return null;
        const model = resolveModelSelection(resolver, slot === 'summary' ? 'researcher' : 'main', agent as ResolverAgentLike);
        return model && getAccountRefusal(resolver, model.platform) ? { platform: model.platform, model: model.model } : null;
    };
    let toldAt = -Infinity;
    /** Rozmowa rośnie bez streszczeń, więc użytkownik ma wiedzieć dlaczego; kompresja pyta o model wiele razy w turze. */
    const askToSignIn = (): null => {
        const platform = (signedOut('summary') ?? signedOut('main'))?.platform;
        const reason = platform && getAccountRefusal(resolver, platform);
        if (reason && Date.now() - toldAt > SIGN_IN_NOTICE_GAP_MS) {
            toldAt = Date.now();
            view.plugin?.showCrystalNotice?.(t('chat.compress.signed_out', { reason }), { type: 'warning', timeout: 10_000 });
        }
        return null;
    };
    const plan = () => {
        if (isGone()) return { models: [], needsConsent: null };
        const agent = resolveOwnerAgent(am(), ownerName());
        // TS-boundary: ten plik nie zna kontraktu modelu (celowo — ma być node-testowalny),
        // więc zawężenie do typu, jakiego wymaga okno, stoi TUTAJ, w jedynym przejściu.
        // Zawsze świeża instancja: na współdzielonej z turą jedno zapytanie ubijałoby drugie.
        const chat = (choice: ConversationModelChoice | null) => view.get_chat_model?.({ agent, choice, skipCache: true }) as ChatModel | null | undefined;
        return planSummary({
            summary: () => view._getMinionModel(agent) as ChatModel | null | undefined,
            main: () => chat(null),
            pinned: model => chat({ model }),
            signedOut,
        }, summaryWindow());
    };
    return {
        compressionPrompt,
        isReadOnly: isGone,
        // Model wybrany dla rozmowy streszcza ją sam. Niedostępny oddaje `null`: treść nie może
        // po cichu pojechać do innego dostawcy, niż wskazał użytkownik.
        modelProvider: () => {
            const choice = modelChoice();
            if (isGone()) return null;
            if (choice?.model) return view.get_chat_model?.({ agent: resolveOwnerAgent(am(), ownerName()), choice, skipCache: true }) as ChatModel | null | undefined;
            return plan().models[0] ?? askToSignIn();
        },
        // Model do streszczania istnieje, ale nie odpowiedział (np. zgaszona Ollama).
        fallbackModelProvider: () => modelChoice()?.model ? null : plan().models[1] ?? null,
        summaryConsent: () => modelChoice()?.model ? null : plan().needsConsent,
        compressionBlocked: () => {
            if (modelChoice()?.model) return false;
            const { models, needsConsent } = plan();
            return models.length === 0 && needsConsent !== null;
        },
        memoryIndexProvider: async () => {
            const mem = resolveOwnerMemory(am(), ownerName());
            try { return mem ? await mem.getBrain() : ''; } catch { return ''; }
        },
        emergencyContextProvider: () => view._buildEmergencyTaskContext(ownerName()),
        onMemoryCandidates: async (candidates: BrainNoteInput[]) => {
            const saved = await saveMemoryCandidatesFor(am(), ownerName(), candidates);
            // Produkcyjny caller wiąże bramkę z konkretnym RollingWindow: dwie zakładki
            // tego samego agenta dzielą pamięć, ale nie kontener rozmowy ani licznik tokenów.
            if (saved > 0 && isOwnerActive()) view._renderMemorySavedNote(saved);
            if (isOwnerActive()) view._updateTokenPanel?.();
        },
    };
}

/**
 * WŁAŚCICIEL TURY — wszystko, co tura czatu bierze z widoku, ZAMROŻONE w jednej chwili.
 *
 * `send_message` zapala Stop, wchodzi w `getActiveSystemPromptWithMemory` (brain.md,
 * sesja, mapa vaulta, ping skrzynki — okno „potrafi trwać sekundy") i DOPIERO POTEM czyta
 * `getActiveAgent()`, `view.rollingWindow`, `getActiveMemory().activeSessionPath`. Bez zamrożenia
 * przełączenie zakładki w tym oknie (`_switchTab` nie jest blokowane w trakcie generowania i
 * przestawia `agentManager.activeAgent`, `view.rollingWindow`, `view.tokenTracker`) sprawiałoby,
 * że tura zaczęta u agenta A — z promptem złożonym z JEGO pamięci — kończyłaby jako tura
 * agenta B: modelem B, z uprawnieniami narzędzi B i zapisami do sesji B.
 */
export interface FrozenTurnOwner {
    /** Nazwa agenta, do którego należy tura (pusta = brak agenta). */
    agentName: string;
    /** Profil agenta z chwili zamrożenia. */
    agent: OwnerAgentLike;
    /** Okno rozmowy zakładki-właściciela (`RollingWindow`). */
    rollingWindow: RollingWindow | null;
    /** Licznik tokenów zakładki-właściciela. */
    tokenTracker: TokenTracker | null;
    /** Pamięć właściciela — rozstrzygnięta po nazwie, fail-closed (patrz `resolveOwnerMemory`). */
    memory: OwnerMemoryLike;
    /** Ścieżka aktywnej sesji właściciela w chwili startu tury (adres zwrotny + label trace). */
    sessionPath: string;
    /** Epoka potwierdzona synchronicznie dla tej ścieżki. */
    sessionEpoch: string | null;
    sessionEpochFailure?: Readonly<SessionEpochFailure>;
    /** Private cursor used by send preparation; never changed by tab selection. */
    sessionWriter?: AgentMemory;
    signal?: AbortSignal;
    /** Expected tab identity captured at acceptance, advanced only by this owner's publication. */
    acceptedIdentity?: { id: string | undefined; path: string | undefined; epoch: string | null | undefined };
    /** Zakładka, z której wyszła tura (adres zwrotny delegacji w tle). */
    tab: OwnerTabLike | null;
    /** Autonomia tej zakładki — polityka „czy pytać" dla egzekutora narzędzi. */
    autonomy: AutonomyMode | undefined;
    /** Aktywny artefakt tej zakładki do bloku kontekstu wiadomości. */
    artifactId: string | null;
    /** Model i siła wybrane dla tej rozmowy w chwili wysłania; późniejsza zmiana dotyczy następnej tury. */
    modelChoice?: ConversationModelChoice;
}

/**
 * Zamroź właściciela tury. Czyta widok RAZ i SYNCHRONICZNIE — bez `await` w środku, żeby między
 * odczytami nie dało się wcisnąć przełączenia zakładki.
 *
 * Wołane w `send_message` PRZED pierwszym awaitem wysyłki, także zapisem usunięć; od tego miejsca tura nie ma prawa pytać widoku „kto jest teraz aktywny".
 *
 * @param view - odbiorca mixinów ChatView (`rollingWindow`, `tokenTracker`, `chatTabs`, …)
 */
export function freezeTurnOwner(view: FreezeViewLike): FrozenTurnOwner {
    const agentManager: OwnerManagerLike = view?.plugin?.agentManager;
    const agent = conversationAgent<Agent>(view);
    const agentName = agent?.name || goneAgentName(view) || '';
    // Pamięć bierzemy PO NAZWIE (fail-closed), nie przez `getActiveMemory()` — tamta
    // rozstrzygałaby się przy każdym odczycie na nowo i po przełączeniu wskazywałaby na B.
    const memory = agentName
        ? resolveOwnerMemory(agentManager, agentName)
        : (agentManager?.getActiveMemory?.() || null);
    const tabs = Array.isArray(view?.chatTabs) ? view.chatTabs : [];
    const tab = tabs.find((tab) => tab?.isActive) || null;
    return {
        agentName,
        agent,
        rollingWindow: view?.rollingWindow ?? null,
        tokenTracker: view?.tokenTracker ?? null,
        memory,
        sessionPath: memory?.activeSessionPath || '',
        sessionEpoch: memory?.sessionEpoch ?? null,
        ...(!memory?.sessionEpoch && memory?.getSessionEpochFailure?.(memory.activeSessionPath || '')
            ? { sessionEpochFailure: Object.freeze({ ...memory.getSessionEpochFailure(memory.activeSessionPath || '')! }) } : {}),
        tab,
        acceptedIdentity: { id: tab?.sessionId, path: tab?.sessionPath, epoch: tab?.sessionEpoch },
        autonomy: view?.currentAutonomy,
        artifactId: view?.currentArtifactId ?? null,
        ...(view?.rollingWindow?.modelChoice ? { modelChoice: view.rollingWindow.modelChoice } : {}),
    };
}

/** Tab selection is allowed; replacing its window or session is not. */
export function isFrozenTurnOwnerCurrent(view: FreezeViewLike, owner: FrozenTurnOwner): boolean {
    if (owner.signal?.aborted || resolveOwnerMemory(view.plugin?.agentManager, owner.agentName) !== owner.memory) return false;
    const tab = owner.tab;
    if (!tab) return view.rollingWindow === owner.rollingWindow;
    const identity = owner.acceptedIdentity;
    if (!view.chatTabs?.includes(tab) || identity && (tab.sessionId !== identity.id
        || tab.sessionPath !== identity.path || tab.sessionEpoch !== identity.epoch)) return false;
    if (tab.isActive) return view.rollingWindow === owner.rollingWindow;
    return !view._agentStates || [...view._agentStates.values()].some(state => state.rollingWindow === owner.rollingWindow);
}

/** Call only after validating the acceptance snapshot, never take a fresh snapshot after I/O. */
export function publishTurnSessionIdentity(owner: FrozenTurnOwner): void {
    const tab = owner.tab;
    if (!tab) return;
    const before = owner.acceptedIdentity ?? { id: tab.sessionId, path: tab.sessionPath, epoch: tab.sessionEpoch };
    tab.sessionPath = owner.sessionPath;
    tab.sessionEpoch = owner.sessionEpoch;
    owner.acceptedIdentity = { id: tab.sessionId, path: tab.sessionPath, epoch: tab.sessionEpoch };
    sendAdmission(owner.rollingWindow)?.recordIdentity(tab, before, owner.acceptedIdentity);
}

/** Complete the captured session identity without following the selected tab's memory cursor.
 * The no-writer path retains the legacy host contract and its active-owner guards. */
export async function ensureTurnSessionEpoch(view: FreezeViewLike, owner?: FrozenTurnOwner): Promise<boolean> {
    if (owner?.sessionWriter) {
        const writer = owner.sessionWriter;
        const path = owner.sessionPath;
        const tab = owner.tab;
        const current = () => isFrozenTurnOwnerCurrent(view, owner);
        if (!current()) return false;
        const tools = view.plugin?.toolRegistry?.filterByAgent(owner.agent);
        if (path && !owner.sessionEpoch && (!tools || tools.some(tool => tool.name === 'delegate' || tool.name === 'sub_agent'))) {
            try { owner.sessionEpoch = await writer.ensureActiveSessionEpoch(path, current); }
            catch (error: unknown) {
                if (!(error instanceof SessionEpochPersistenceError) || !current()) throw error;
                owner.sessionEpochFailure = error.failure;
            }
        }
        if (!current()) return false;
        publishTurnSessionIdentity(owner);
        if ((!tab || tab.isActive) && view.rollingWindow === owner.rollingWindow
            && owner.memory?.activeSessionPath === path) {
            owner.memory.sessionEpoch = owner.sessionEpoch;
        }
        return true;
    }
    const manager = view.plugin?.agentManager;
    const agent = conversationAgent<Agent>(view);
    const memory = agent?.name ? resolveOwnerMemory(manager, agent.name) : null;
    const path = memory?.activeSessionPath;
    if (owner && memory === owner.memory && view.rollingWindow === owner.rollingWindow) {
        owner.sessionPath = path || '';
        owner.sessionEpoch = memory?.sessionEpoch ?? null;
    }
    if (!memory || !path || /^[0-9a-f]{32}$/.test(memory.sessionEpoch ?? '')) return true;
    // Only turns capable of delegation need a durable draft owner. Do not rewrite
    // legacy sessions for text/read-only chats with delegation disabled. Unknown
    // older hosts retain the conservative migration path.
    const tools = view.plugin?.toolRegistry?.filterByAgent(agent);
    if (tools && !tools.some(tool => tool.name === 'delegate' || tool.name === 'sub_agent')) return true;
    const tab = view.chatTabs?.find(tab => tab.isActive);
    const window = view.rollingWindow;
    const tabPath = tab?.sessionPath, tabEpoch = tab?.sessionEpoch, tabId = tab?.sessionId;
    const revision = memory.sessionIdentityRevision;
    const current = () => conversationAgent<Agent>(view) === agent && view.rollingWindow === window
        && resolveOwnerMemory(manager, agent?.name) === memory
        && memory.activeSessionPath === path && memory.sessionIdentityRevision === revision
        && (!tab || view.chatTabs?.find(candidate => candidate.isActive) === tab
            && tab.sessionId === tabId && tab.sessionPath === tabPath && tab.sessionEpoch === tabEpoch);
    if (tabPath && tabPath !== path) return false;
    // Old read-only hosts can lack the migration API; writers still fail closed on missing origin.
    if (typeof memory.ensureActiveSessionEpoch !== 'function') return true;
    let epoch: string;
    try { epoch = await memory.ensureActiveSessionEpoch(path, current); }
    catch (error: unknown) {
        if (!(error instanceof SessionEpochPersistenceError)) throw error;
        if (owner) owner.sessionEpochFailure = memory.getSessionEpochFailure(path) ?? undefined;
        return current();
    }
    if (!current()) return false;
    if (tab) { tab.sessionPath = path; tab.sessionEpoch = epoch; }
    if (owner) { owner.sessionPath = path; owner.sessionEpoch = epoch; }
    return true;
}
