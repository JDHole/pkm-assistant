/**
 * `chatViewShape.ts` — KSZTAŁT widoku czatu, w całości type-only.
 *
 * `ChatView` jest składany w runtime: klasa (`chat_view.ts`) + osiem modułów mixinów wpiętych
 * na prototyp przez `Object.assign`. `ChatViewLike` niżej jest tym złożeniem po stronie typów —
 * TO ON jest `this` każdej funkcji mixina, nie sama klasa.
 *
 * DLACZEGO OSOBNY PLIK, a nie deklaracja scalona z klasą w `chat_view.ts`:
 *  • scalanie klasy z interfejsem tej samej nazwy jest BŁĘDEM lintera
 *    (`@typescript-eslint/no-unsafe-declaration-merging`), a reguł nie wyłączamy;
 *  • plik nie ma eksportów wartości i nikt nie importuje go inaczej niż `import type`, więc
 *    esbuild nigdy go nie parsuje — kształt nie dokłada ani bajta do bundla.
 *
 * Podział pól: to, co ustawia KONSTRUKTOR, deklaruje klasa (`declare x: T`, zero emitu);
 * to, co dokładają dopiero mixiny (DOM widoku, popovery, kolejka), stoi tutaj.
 */
import * as modelMethods from './chat_model.js';
import * as uiMethods from './chat_ui.js';
import * as tabMethods from './chat_tabs.js';
import * as messageMethods from './chat_messages.js';
import * as streamingMethods from './chat_streaming.js';
import * as artifactMethods from './chat_artifacts.js';
import * as popoverMethods from './chat_popovers.js';
import * as sessionMethods from './chat_session.js';
import type { ChatView } from '../chat_view.js';
import type { UnsentWatch } from './sendDraft.js';
import type { TokenTracker } from '../../../core/index.js';

import type { Agent, AgentManager } from '../../agents/index.js';
import type { SkillData } from '../../skills/index.js';
import type { AgentMemory } from '../../memory/index.js';
import type { AskUserChannels, MCPClient, OpenAiToolDefinition, ServerVisibilityAgent, ToolRegistry } from '../../tools/index.js';
import type { ChatModel, ChatRuntimeConfig, ModelLibraryEntry, PkmModelSettings } from '../../models/index.js';
import type { SubTaskNotifier, SubTaskRegistry, SubTaskOrigin } from '../../sub-agents/index.js';
import type { ArtifactStore } from '../../artifacts/index.js';
import type { AttachmentManager, MentionAutocomplete } from '../../ui-components/index.js';
import type { AudioRecorder } from '../../multimodal/index.js';
import type { IdleScheduler } from '../../memory/index.js';
import type {
    AutonomyMode,
    PkmAssistantSettings,
    PluginApi,
    PluginRuntime,
    RuntimeConfig,
    SettingsBag,
    StreamWatchdog,
    TraceLog,
} from '../../../core/index.js';
import type { RollingWindow } from './RollingWindow.js';
import type { TriggerPopup } from './TriggerPopup.js';
import type { ComposerRefs } from './composerBar.js';
import type { PhoneTokenRows } from './phoneTokens.js';
import type { OverlayWatch } from './overlayWatch.js';
import type { ChatPopover } from './popover.js';
import type { TokenViewerWidget } from './TokenViewerWidget.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';
import type { ChatTurnPartialState } from './turnPartial.js';
import type { TurnAbortHandle } from './turnAbort.js';
import type { PermissionSystemLike } from './vaultReadGate.js';
import type { DelegationProposal } from './chat_artifacts.js';

// ── Powierzchnia pluginu, z której korzysta czat ───────────────────────────────

/**
 * Pola dokładane do pluginu w inicjalizacji. W `PluginApi` są `unknown` z premedytacją —
 * ich kształt należy do modułów właścicieli, więc zawężamy je TUTAJ, typami z ich barreli.
 */
/**
 * Przepis skilla w zakresie, w jakim czyta go czat (lista pod plusem + mini-formularz
 * pre-questions + wstrzyknięcie przepisu do promptu tury).
 */
export interface ChatSkillConfig {
    name: string;
    slug?: string;
    description?: string;
    prompt?: string;
    icon_category?: string;
    userInvocable?: boolean;
    preQuestions?: ChatSkillPreQuestion[];
}

/** Jedno pytanie mini-formularza skilla (`_showSkillPreQuestions`). */
export interface ChatSkillPreQuestion {
    key: string;
    question: string;
    type?: 'text' | 'textarea' | 'select';
    default?: string;
    placeholder?: string;
    rows?: number;
    depends_on?: string;
    options?: Array<string | { value: string; label?: string; group?: string }>;
}

/**
 * `AgentManager` w zakresie, jaki czyta czat.
 *
 * Menedżer jest już otypowany u właściciela (`modules/agents`), więc redeklaracje MUSZĄ być
 * PODTYPAMI jego kontraktu (inaczej `extends` nie przechodzi):
 *  • pamięć — zwrotki modułu `memory`, czytane wprost;
 *  • skille — zwrotka właściciela (`SkillData` z `modules/skills`) PRZECIĘTA z widokiem czatu.
 *    Ten sam obiekt niesie `icon_category` (pole z YAML-a usera, którego `SkillData` nie
 *    deklaruje) i wąskie pre-pytania, które maluje pasek skilli; przecięcie zamiast podmiany
 *    trzyma deklarację zgodną z właścicielem i oszczędza asercje w miejscach użycia.
 * `subAgentLoader` nie jest redeklarowany w ogóle — kształt należy do `modules/sub-agents`
 * (`AgentManager.subAgentLoader: SubAgentLoader`, nigdy null).
 */
export interface ChatAgentManager extends AgentManager {
    getAgentMemory(agentName: string): AgentMemory | null;
    getActiveMemory(): AgentMemory | null;
    getMemoryForAgent(agent: Agent | string | null | undefined): AgentMemory | null;
    getActiveAgentSkills(): Array<SkillData & ChatSkillConfig>;
    resolveSkillConfig(skillName: string, agent: Agent): (SkillData & ChatSkillConfig) | null;
}

/**
 * `ServerManager` w zakresie, jaki czyta czat.
 *
 * NIE `extends ServerManager`: czat woła tylko `getActiveToolDefinitions(serwery)`.
 */
export interface ChatServerManager {
    getAllowedServerNamesForAgent?(agent: ServerVisibilityAgent | null): string[];
    getActiveToolDefinitions(filterServers?: string[]): OpenAiToolDefinition[];
    syncBuiltInServersForAgent?(agent: ServerVisibilityAgent | null): void;
}

export interface ChatPlugin extends PluginApi {
    agentManager?: ChatAgentManager;
    toolRegistry?: ToolRegistry;
    mcpClient?: MCPClient;
    serverManager?: ChatServerManager;
    subTaskRegistry?: SubTaskRegistry;
    subTaskNotifier?: SubTaskNotifier;
    artifactStore?: ArtifactStore;
    permissionSystem?: PermissionSystemLike;
    traceLog?: TraceLog;
    /** Profil agenta w panelu agentów (composition root; czat nie importuje `modules/shell`). */
    openAgentProfile?(name: string): Promise<void>;
    /** Lustro autonomii aktywnej zakładki — dziedziczą je suby. */
    currentAutonomy?: AutonomyMode;
    /** Podgląd „Pokaż prompt" w Ustawieniach. */
    _lastSentSnapshot?: LastSentSnapshot;
    /** Runtime z zawężonym workiem ustawień — ten sam obiekt, który oddaje `ChatView.env`. */
    readonly env: ChatRuntime | null;
    /** Uchwyty oczekującego `ask_user` (odpowiedź usera wraca do `AskUserTool.execute`). */
    _askUserPromise?: Promise<string | null> | null;
    _askUserResolve?: ((answer: string | null) => void) | null;
    _askUserPending?: unknown;
    _askUserChannels?: AskUserChannels | null;
}

/** Migawka ostatnio wysłanego promptu (Ustawienia → „Pokaż prompt"). */
export interface LastSentSnapshot {
    systemPrompt: string;
    conversationSummary: string;
    lastUserMessage: string;
    timestamp: number;
    agentName: string;
    agentEmoji: string;
}

/**
 * Ustawienia czatu żyjące pod `pkmAssistant`. Kontrakt `PkmAssistantSettings` trzyma indeks
 * otwarty (`[key: string]: unknown`), więc klucze czytane WYŁĄCZNIE przez czat deklarujemy tu —
 * inaczej każdy odczyt wracałby jako `unknown`.
 */
export interface ChatPkmSettings extends PkmAssistantSettings, PkmModelSettings {
    // Trzy pola deklarują OBA kontrakty bazowe, każdy własnym kształtem — redeklaracja musi być
    // przypisywalna do obu naraz (inaczej TS2320 na `extends`).
    modelLibrary?: Record<string, ModelLibraryEntry[] | undefined>;
    limits?: Record<string, number>;
    maxTokens?: Record<string, number>;
    autoSaveInterval?: number;
    idleConsolidationMinutes?: number;
    maxContextTokens?: number;
    summarizationThreshold?: number;
    toolTrimThreshold?: number;
    sessionTimeoutMinutes?: number;
    enableOczko?: boolean;
    enableAutoSummarization?: boolean;
    compactToolChips?: boolean;
    showThinking?: boolean;
    cacheTelemetryEnabled?: boolean;
    /** Domyslne prompty robocze (`resolveWorkPrompt` w core). */
    promptDefaults?: Record<string, unknown>;
    stt?: SttSettings;
}

/** Ustawienia rozpoznawania mowy (mikrofon w pasku inputu). */
export interface SttSettings {
    platform?: string;
    language?: string;
    deepgram_api_key?: string;
    assemblyai_api_key?: string;
}

export interface ChatSettingsBag extends SettingsBag {
    pkmAssistant?: ChatPkmSettings;
}

/**
 * Runtime widziany przez czat — TEN SAM obiekt, z zawężonymi trzema polami.
 *
 * Zawężenie jest po to, żeby `plugin` przechodził bez asercji do `createModelForRole`
 * (`modules/models` opisuje runtime własnym, węższym kontraktem `ResolverRuntimeLike`:
 * rejestr dostawców z konkretnymi kluczami, worek ustawień modeli, slot `ChatModel`).
 * Każda redeklaracja jest przypisywalna do swojego odpowiednika w `PluginRuntime`.
 */
export interface ChatRuntime extends PluginRuntime {
    readonly settings: ChatSettingsBag;
    readonly config: RuntimeConfig & { chat: ChatRuntimeConfig };
    chatModel: ChatModel | null;
}

// ── Stan zakładek ─────────────────────────────────────────────────────────────

/** Jedna zakładka czatu. Tożsamość liczy `_tabKey` (`chat_tabs.ts`). */
export interface ChatTab {
    agentName: string;
    isActive: boolean;
    sessionId?: string;
    sessionPath?: string;
    sessionEpoch?: string | null;
    sessionName?: string;
    sessionLabel?: string;
    /** Dawne adresy tej rozmowy sprzed zmiany nazwy agenta. Tam wracają wyniki subów zleconych wcześniej. */
    formerSessions?: { agentName: string; sessionPath: string }[];
    /** Tura skończyła się, gdy zakładka była w tle — przerysuj po powrocie. */
    _needsRefresh?: boolean;
}

/** Stan odkładany per zakładka (klucz mapy = `_tabKey(tab)`). */
export interface ChatTabState {
    rollingWindow: RollingWindow;
    tokenTracker: TokenTracker;
    autonomy: AutonomyMode;
    scrollTop: number;
    /** Phone: zero is a saved reading position only after leaving a rendered tab. */
    hasScrollPosition?: boolean;
    currentArtifactId?: string | null;
    isGenerating?: boolean;
}

/**
 * Minimalny wpis mapy tur (`_streamCtxMap`). Mechanika tury żyje w zamknięciu `turn`
 * w `send_message`; tutaj leży tylko to, co czytają INNE metody widoku.
 */
/** Wysyłka, która jeszcze nie ruszyła do modelu. */
export interface PreparingTurn {
    tab: ChatTab | null;
    rollingWindow: RollingWindow;
    abort: TurnAbortHandle;
    /** Agent zmienił nazwę w trakcie: dalsze zapisy tej tury idą pod nowy adres. */
    followAgent?: (agentName: string, memory: AgentMemory | null, sessionPath: string) => void;
    /** Koniec całej wysyłki, razem z jej ostatnimi dopiskami do pliku. */
    settled?: Promise<void>;
    /** To nie tura, tylko wykonywana komenda `/`. */
    command?: boolean;
}

export interface ChatStreamContext {
    followAgent?: PreparingTurn['followAgent'];
    settled?: Promise<void>;
    origin?: Readonly<SubTaskOrigin>;
    tab: ChatTab | null;
    agentName: string;
    agent: Agent | null;
    rollingWindow: RollingWindow;
    tokenTracker: TokenTracker;
    turnId: number;
    abort: TurnAbortHandle;
    partial?: ChatTurnPartialState;
    chatModel?: ChatModel | null;
    /** Wybór modelu, z którym ruszyła ta tura. */
    modelChoice?: ConversationModelChoice;
    watchdog?: StreamWatchdog;
}

// ── Typ instancji: klasa + osiem mixinów ──────────────────────────────────────

type ModelMethods = typeof modelMethods;
// `renderView` wypada z paczki mixina: baza `PluginItemView` deklaruje ją jako OPCJONALNĄ, a
// `extends` wymaga członków IDENTYCZNYCH. Zawężamy ją z powrotem do obowiązkowej deklaracją
// `declare` w ciele klasy niżej (`Object.assign` z `uiMethods` wstrzykuje implementację).
type UiMethods = Omit<typeof uiMethods, 'renderView'>;
type TabMethods = typeof tabMethods;
type MessageMethods = typeof messageMethods;
type StreamingMethods = typeof streamingMethods;
type ArtifactMethods = typeof artifactMethods;
type PopoverMethods = typeof popoverMethods;
type SessionMethods = typeof sessionMethods;

/**
 * Metody z ośmiu modułów mixinów + pola widoku, które dokładają DOPIERO one (DOM zbudowany
 * w `renderView`, popovery, kolejka wiadomości, wskaźniki malowania strumienia).
 * Pola ustawiane w konstruktorze deklaruje klasa — patrz nagłówek pliku.
 */
export interface ChatViewMixins extends
    ModelMethods,
    UiMethods,
    TabMethods,
    MessageMethods,
    StreamingMethods,
    ArtifactMethods,
    PopoverMethods,
    SessionMethods {

    /**
     * Ten sam runtime co w bazie, z zawężonym workiem ustawień (`ChatPkmSettings`) i BEZ `null`.
     *
     * Zawężenie stoi tu, bo baza (`PluginItemView`) wystawia `env` AKCESOREM — deklaracja pola
     * w ciele klasy dałaby TS2610. Brak `null` opisuje stan faktyczny tej powierzchni: mixiny
     * biegają dopiero po `onReady`, a widok i tak czyta `this.env.settings` bez guardu
     * (dokładanie guardów byłoby zmianą runtime'u, nie typowania).
     */
    readonly env: ChatRuntime;


    // ── Zakładki ──

    // ── Rejestry ──

    // ── Malowanie strumienia ──
    current_message_bubble: HTMLElement | null;
    current_message_text: HTMLElement | null;
    _currentThinkingBlock: HTMLElement | null;
    _lastPaintedContent: string | null;
    _lastCompressionBlockEl: HTMLElement | null;

    // ── Kolejka wiadomości i tury w tle ──
    _queuedDrainTimer: number | null;
    _queuedIndicatorEl: HTMLElement | null;
    _autoTurnChainCounts?: Map<string, number>;
    _autoTurnChainGenerations?: Map<string, number>;
    _questionAutoTurn?: import('./subTaskQuestionDelivery.js').AutoTurnReservation;
    _pendingDelegation: DelegationProposal | null;

    // ── Pasek biegów subów ──
    _subStripContainer: HTMLElement | null;

    // ── Lista `todo` w slocie inputu ──

    // ── DOM widoku (budowany w `renderView`) ──
    _tabBarContainer: HTMLElement | null;
    _chatBody: HTMLElement | null;
    messages_container: HTMLElement;
    _artifactChipBar: HTMLElement | null;
    /** Zdanie, że agenta tej rozmowy usunięto (`agentChanges.ts`). */
    _agentGoneBar: HTMLElement | null;
    _inputRow: HTMLElement | null;
    _todoPanelBar: HTMLElement | null;
    _chipBar: HTMLElement;
    input_area: HTMLTextAreaElement;
    send_button: HTMLElement;
    stop_button: HTMLElement;
    toolbar: HTMLElement;
    _todoToggleBtn: HTMLElement | null;
    _autonomyBtn: HTMLElement;
    _permBtn: HTMLElement;
    _micBtn: HTMLElement;
    _tokenDisplay: HTMLElement | null;
    typingIndicator: HTMLElement | null;
    typingStatusEl: HTMLElement | null;
    /** Komputer i tablet: guziki rzędu pod polem (`composerBar.ts`); telefon nie ma tego pola. */
    _composer?: ComposerRefs | null;
    /** Otwarte okienko czatu, najwyżej jedno naraz (`popover.ts`). */
    _popover?: ChatPopover | null;
    /** Okna, menu i podpowiedzi Obsidiana nad czatem: ich Esc nie jest naszym Esc. */
    _overlays?: OverlayWatch | null;
    _phoneTokenRows?: PhoneTokenRows | null;
    _tokenViewer: TokenViewerWidget | null;
    _bottomPanelObserver: ResizeObserver | null;
    /** Zdejmuje odsunięcie dymków Obsidiana spod paska zakładek (`noticeRoom.ts`). */
    _noticeRoomDetach: (() => void) | null;
    _phoneKeyboardDetach: (() => void) | null;

    // ── Okienka telefonu ──
    _autonomyPopover: HTMLElement | null;
    _toolsPopover: HTMLElement | null;
    _permPopover: HTMLElement | null;
    _triggerPopup: TriggerPopup | null;
    _triggerOpenTimer: number | null;
    _triggerPos: number;

    // ── Współpracownicy UI ──
    mentionAutocomplete: MentionAutocomplete | null;
    attachmentManager: AttachmentManager | null;
    _audioRecorder: AudioRecorder | null;

    // ── Token Viewer (stan widgetu, trwały między otwarciami popovera) ──
    _tokenViewerRole?: string;
    _tokenViewerAutoUpdate?: boolean;
    _tokenViewerCompactView?: boolean;

    // ── Sesja ──
    _idleScheduler: IdleScheduler | null;
    _lastIdleSaveMsgCount: number;

    // ── Subskrypcje i uchwyty zdarzeń ──
    /** Niewysłane teksty tego widoku zapisywane na urządzeniu; `null` przed otwarciem i po zamknięciu. */
    _unsent: UnsentWatch | null;
    _agentManagerUnsub: (() => void) | null;
    _unsubscribeSkinEvents: (() => void) | null;
    handleGlobalKeydownBound: ((e: KeyboardEvent) => void) | null;
    /** Dokument, na którym wisi `handleGlobalKeydownBound` (okno widoku; popout ma własny). */
    handleGlobalKeydownDoc: Document | null;
    /** Odpięcie menu na zaznaczeniu (`chat/selectionMenu.ts`) - `installSelectionMenu` zwraca
     *  funkcję odpinającą, `renderView` ją tu chowa i woła PRZED każdym kolejnym montażem. */
    _selectionMenuDetach: (() => void) | null;
    /** Odpięcie delegowanego nasłuchu rozwinięcia/zwinięcia kafelka, animacji wejścia i klawiszy
     *  aktywujących (`connectorActivity.ts`'s `installMessagesContainerActivity`, wołane przez
     *  `chat_ui.ts`'s `renderView` przez ZWYKŁY import - `installMessagesContainerActivity`/
     *  `onMessagesContainerActivity` NIE są re-eksportowane z `chat_ui.ts` na `ChatView.prototype`,
     *  bo nie używają `this`; re-eksportowane stąd są wyłącznie `_scheduleConnectorRedraw`/
     *  `_cancelConnectorRedraw`) - ten sam wzorzec co `_selectionMenuDetach` wyżej:
     *  `renderView` odpina POPRZEDNI egzemplarz przed zamontowaniem nowego (`messages_container`
     *  powstaje na nowo za każdym renderem), `onClose` sprząta ostatni. */
    _connectorActivityDetach: (() => void) | null;
}

/**
 * `this` każdej funkcji mixina: klasa + wszystko, co mixiny dokładają na prototyp.
 * Mixiny NIE mogą deklarować `this: ChatView` — sama klasa nie zna metod sąsiadów.
 */
export type ChatViewLike = ChatView & ChatViewMixins;

/** Kontekst komendy `/`: widok, w którym ją wpisano, i plugin. */
export interface SlashCommandContext {
    view: ChatViewLike;
    plugin: ChatPlugin;
}
