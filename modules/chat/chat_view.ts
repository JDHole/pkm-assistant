import { cancelMessageEdit } from './chat/messageEdit.js';
import { closeSessionDecisions } from './sessionViewLifecycle.js';
import type { Menu } from 'obsidian';
/**
 * ChatView — coordinator.
 * Imports method modules from chat/ and wires them onto the prototype.
 */
import { PluginItemView } from '../ui-components/index.js';
import { TokenTracker } from '../../core/index.js';
import { CHAT_VIEW_TYPE } from './chatViewType.js';
import { t } from '../../core/i18n/index.js';
import { SkinManager } from '../crystal-soul/index.js';
import { createDefaultSlashCommands } from './chat/SlashCommandsRegistry.js';
import { createDefaultToolReactorRegistry } from './chat/ToolReactorRegistry.js';
import { DEFAULT_BOTTOM_BAR_MODE } from './chat/todoPanel.js';

// Method modules
import * as modelMethods from './chat/chat_model.js';
import * as uiMethods from './chat/chat_ui.js';
import * as tabMethods from './chat/chat_tabs.js';
import * as messageMethods from './chat/chat_messages.js';
import * as streamingMethods from './chat/chat_streaming.js';
import * as artifactMethods from './chat/chat_artifacts.js';
import * as popoverMethods from './chat/chat_popovers.js';
import * as sessionMethods from './chat/chat_session.js';
import { followAgentList, followAgentRename } from './chat/agentChanges.js';
import { goneAgentName } from './conversationAgent.js';

import type { AutonomyMode } from '../../core/index.js';
import type { Agent } from '../agents/index.js';
import type { AskUserChannel } from '../tools/index.js';
import type {
    ChatPlugin,
    ChatStreamContext,
    ChatTab,
    ChatTabState,
    ChatViewLike,
    PreparingTurn,
} from './chat/chatViewShape.js';
import type { RollingWindow } from './chat/RollingWindow.js';
import type { RenderThrottle } from './chat/renderThrottle.js';
import type { SlashCommandsRegistry } from './chat/SlashCommandsRegistry.js';
import type { ToolReactorRegistry } from './chat/ToolReactorRegistry.js';
import type { BottomBarMode, TodoPanelModel, TodoState } from './chat/todoPanel.js';

/**
 * ChatView - Main chat interface for PKM Assistant
 * Provides a simple chat UI with streaming support
 */
export class ChatView extends PluginItemView {
    // Widok czatu sięga po pola pluginu dokładane w inicjalizacji (menedżer agentów, rejestr
    // subów, notifier) — w kontrakcie `PluginApi` są `unknown` z premedytacją, bo ich kształt
    // należy do modułów właścicieli. Tutaj zawężamy je do `ChatPlugin`.
    declare readonly plugin: ChatPlugin;

    // ── Stan ustawiany w KONSTRUKTORZE ──
    // Wyłącznie `declare` (zero emitu): przy `useDefineForClassFields: true` zwykłe `x: T;`
    // wyemitowałoby w ciele klasy puste pole, czyli realną zmianę runtime'u.
    // Pola dokładane dopiero przez mixiny stoją w `chat/chatViewShape.ts`.
    declare rollingWindow: RollingWindow;
    declare tokenTracker: TokenTracker;
    declare is_generating: boolean;
    declare lastMessageTimestamp: number | null;
    declare inputHistory: string[];
    declare historyIndex: number;
    declare chatTabs: ChatTab[];
    declare _agentStates: Map<string, ChatTabState>;
    declare _streamCtxMap: Map<string, ChatStreamContext>;
    declare _askUserTurnChannels: Map<number, Set<AskUserChannel>>;
    declare _preparingTurns: Map<string, PreparingTurn>;
    declare currentAutonomy: AutonomyMode;
    declare currentArtifactId: string | null;
    declare slashCommands: SlashCommandsRegistry;
    declare toolReactors: ToolReactorRegistry;
    declare _renderThrottle: RenderThrottle | null;
    declare _connectorRedrawCancel: (() => void) | null;
    declare current_message_container: HTMLElement | null;
    declare _subTaskTurnPending: boolean;
    declare _drainSuppressed: boolean;
    declare _subStripExpandedId: string | null;
    declare _subStripUnsubs: Array<() => void>;
    declare _subStripTimer: number | null;
    declare _activeTodoState: TodoState | null;
    declare _prevTodoModel: TodoPanelModel | null;
    declare _bottomBarMode: BottomBarMode;
    declare _settingsUnsub?: (() => void) | null;
    declare _phoneSessionMenu: Menu | null;
    declare _phoneSessionMenuGeneration: number;
    declare _phoneSessionMenuClosed: boolean;

    // ── Metody mixinów wołane z KONSTRUKTORA (reszta jedzie przez `ChatViewLike`) ──
    declare _createRollingWindow: (agentName?: string | null) => RollingWindow;
    /** `renderView` jest w bazie OPCJONALNA (widok czatu dostaje ją miksinem) — tu obowiązkowa. */
    declare renderView: (container?: HTMLElement) => Promise<void>;
    declare _getDefaultAutonomy: (agent?: Agent | null) => AutonomyMode;

    static get viewType() { return CHAT_VIEW_TYPE; }
    /**
     * Tytuł zakładki czatu. Napis NIE może brzmieć „PKM Assistant": Obsidian dokleja nazwę
     * pluginu w palecie komend sam, a drugi widok pluginu (notatki wydania) miał ten sam tytuł -
     * paleta pokazywała dwa nieodróżnialne wpisy „PKM Assistant: PKM Assistant".
     * `t()` czytane leniwie, w getterze - pole policzyłoby je przed `setLocale()`.
     */
    static get displayText() { return t('chat.view_title'); }
    static get iconName() { return 'pkm-icon'; }

    constructor(leaf: unknown, plugin: ChatPlugin) {
        super(leaf, plugin);
        this._phoneSessionMenu = null;
        this._phoneSessionMenuGeneration = 0;
        this._phoneSessionMenuClosed = false;

        // Initialize RollingWindow (summarizer attached later when model available)
        this.rollingWindow = this._createRollingWindow();
        this.is_generating = false;
        this.current_message_container = null;

        // Koalescencja malowania strumienia (`chat/renderThrottle.ts`,
        // leniwie w `_streamRenderThrottle`) + uchwyt zaplanowanego przerysowania łączników.
        // Oba rozbrajane w `onClose` — timer w zamkniętym widoku malowałby w nicość.
        this._renderThrottle = null;
        this._connectorRedrawCancel = null;

        // Input history state
        this.inputHistory = [];
        this.historyIndex = -1;

        // Session timeout tracking (detect return after long inactivity)
        this.lastMessageTimestamp = null;

        // Autonomy — per-chat: whether the agent ASKS before acting.
        // Independent axis from permissions (what the agent MAY do). Mirrored on plugin
        // for sub-agent inheritance.
        // Wartość startowa może przyjść z agenta (agent.default_autonomy).
        this.currentAutonomy = this._getDefaultAutonomy(this.plugin?.agentManager?.getActiveAgent?.());
        if (this.plugin) this.plugin.currentAutonomy = this.currentAutonomy;

        // Aktywny artefakt tej rozmowy (per-tab, wzór currentAutonomy).
        // Ustawiany przez przywołanie albo wybór z listy artefaktów; null = brak aktywnego.
        this.currentArtifactId = null;

        // Ostatni stan listy `todo` (live-widok w slocie inputu). Aktualizowany przez
        // reactor po tool-callu `todo`; czyszczony przy przełączeniu agenta (unikamy stanu cross-agent).
        this._activeTodoState = null;

        // Który widok pokazuje slot paska dolnego ('input' = textarea, 'todo' = lista zadań)
        // + model z poprzedniego renderu, po którym resolver poznaje pojawienie się/zniknięcie listy.
        this._bottomBarMode = DEFAULT_BOTTOM_BAR_MODE;
        this._prevTodoModel = null;

        // Bezpiecznik serializacji auto-tur z wynikami subów z tła. Ustawiany przez
        // `_deliverSubTaskResult` synchronicznie (drain woła dostawcę w pętli), gaszony
        // w `send_message` na `set_generating(true)` — dalej pilnuje już `is_generating`.
        this._subTaskTurnPending = false;

        // „Po Stopie nie sięgamy sami po zaległe wyniki subów". Przerwanie żyje w turze
        // (`turnAbort.ts`, per-tura, nie per-widok) — jedna globalna flaga przerwania na cały
        // widok gasiłaby przy okazji przerwanie tury, która wciąż biegnie w innej zakładce.
        // Bezpiecznik drenu żyje tutaj: podnosi go Stop/watchdog, gasi start następnej tury.
        this._drainSuppressed = false;

        // Pasek biegów subów pod zakładkami: który bieg jest rozwinięty (jeden naraz) +
        // odpinacze subskrypcji rejestru i timer debounce'u. Stan MUSI żyć tutaj, a nie
        // w DOM — pasek przerysowuje się na każdym kroku suba.
        this._subStripExpandedId = null;
        this._subStripUnsubs = [];
        this._subStripTimer = null;

        // Token usage tracking (per-session, per-role)
        this.tokenTracker = new TokenTracker();

        // Multi-agent tabs — per-agent state storage
        this.chatTabs = []; // [{agentName, isActive}]
        this._agentStates = new Map(); // agentName -> {rollingWindow, tokenTracker, autonomy, scrollTop, isGenerating}
        this._streamCtxMap = new Map(); // agentName -> streaming context (active streams)
        this._askUserTurnChannels = new Map();
        // agentName -> uchwyt przerwania tury, która jest jeszcze W PRZYGOTOWANIU (guzik Stop
        // już się pali, ale prompt z pamięcią się buduje i wpisu w `_streamCtxMap` jeszcze nie ma).
        this._preparingTurns = new Map();
        this.slashCommands = createDefaultSlashCommands();
        this.toolReactors = createDefaultToolReactorRegistry();
    }

    async onOpen(this: ChatViewLike) {
        this._phoneSessionMenuClosed = false;
        if (!this.plugin._ready) {
            this.container.empty();
            this.container.addClass('pkm-chat-view');
            const loadingDiv = this.container.createDiv({ cls: 'pkm-chat-loading cs-root' });
            // Static layout in chat_view.css; only the skin accent colour stays inline (dynamic).
            loadingDiv.createDiv({ cls: 'cs-breathing pkm-chat-loading__diamond', text: '\u25C6' })
                .style.color = SkinManager.getColor('accent', 'var(--interactive-accent)');
            loadingDiv.createDiv({ cls: 'pkm-chat-loading__label', text: t('main.loading') });

            this.plugin.onReady(() => {
                void (async () => {
                    loadingDiv.remove();
                    await this.renderView();
                    await this.initSessionManager();
                    this._subscribeAgentManagerEvents();
                    this._subscribeSkinEvents();
                    this._subscribeSettingsEvents();
                    this._wireSubTaskDeliverer();
                    this._wireSubTaskStrip();
                })();
            });
            return;
        }

        await this.renderView();
        await this.initSessionManager();
        this._subscribeAgentManagerEvents();
        this._subscribeSkinEvents();
        this._subscribeSettingsEvents();
        // Dopiero TU, po `initSessionManager` (czyli po `_restoreActiveSession`) — dostawca
        // dopasowuje wynik do zakładki, więc zakładki muszą już stać. Wpięcie robi też pierwszy
        // `drain`: wyniki subów, które skończyły przy zamkniętym czacie, wjeżdżają od razu.
        this._wireSubTaskDeliverer();
        // Pasek biegów subów: subskrypcja rejestru na żywo (render stoi już z `renderView`).
        this._wireSubTaskStrip();
    }

    // Obsidian deklaruje `View.onClose(): Promise<void>`. Najpierw kończymy przyjęcia
    // wiadomości; dopiero potem niszczymy UI i zapisujemy wszystkie zakładki.
    onClose(this: ChatViewLike): Promise<void>;
    onClose(this: ChatViewLike): Promise<void> | void {
        // Invalidate synchronously, before waiting for send admissions or saving.
        this._phoneSessionMenuClosed = true;
        this._phoneKeyboardDetach?.();
        this._phoneKeyboardDetach = null;
        this._releaseHistoryPlace?.();
        closeSessionDecisions(this);
        this._popover?.close('done');
        this._dismissPhoneSessionMenu();
        // Zamknięty czat nie ma jak dostarczyć wyniku suba (ani gdzie odpalić auto-tury).
        // Odpinamy dostawcę — wyniki zostają w kolejce notifiera do następnego otwarcia.
        this.plugin?.subTaskNotifier?.setDeliverer?.(null);
        this.plugin?.subTaskNotifier?.setNoticeDeliverer?.(null);
        this.stop_all_turns('close');
        this._unsent?.remember();
        const finishClose = () => {
            this._questionAutoTurn = { kind: 'idle' };
            this._subTaskTurnPending = false;
            this._unwireSubTaskStrip?.();
            this._unsubscribeSkinEvents?.();
            this._unsubscribeSkinEvents = null;
            this._settingsUnsub?.();
            this._settingsUnsub = null;
            this._composer?.observer?.disconnect();
            this._tokenViewer?.closePopover();
            // Menu na zaznaczeniu (jednostka D) trzyma pare nasluchow na document - bez odpiecia
            // zamkniety widok zostawalby w pamieci.
            this._selectionMenuDetach?.();
            this._selectionMenuDetach = null;
            // Popup / i jego oczekujacy timer nie moga przezyc zamkniecia widoku.
            this._closeTriggerPopup?.();
            // Nasluch rozwiniecia/zwiniecia kafelka (przerysowanie lacznika) - ten sam powod co menu
            // na zaznaczeniu wyzej: bez odpiecia zamkniety widok trzymalby nasluch na starym
            // messages_container.
            this._connectorActivityDetach?.();
            this._connectorActivityDetach = null;
            if (this.handleGlobalKeydownBound) {
                this.handleGlobalKeydownDoc?.removeEventListener('keydown', this.handleGlobalKeydownBound);
                this.handleGlobalKeydownDoc = null;
            }
            this._overlays?.detach();
            this._overlays = null;
            // Nieudana wysyłka zdążyła już oddać tekst do pola; niżej znikają pliki i wzmianki.
            this._unsent?.release();
            this._unsent = null;

            if (this.mentionAutocomplete) {
                this.mentionAutocomplete.destroy();
                this.mentionAutocomplete = null;
            }

            if (this.attachmentManager) {
                this.attachmentManager.destroy();
                this.attachmentManager = null;
            }

            // Obserwator wysokości pływającego paska (rezerwuje miejsce pod nim w liście
            // wiadomości) — zamknięty widok nie ma czego mierzyć ani gdzie zapisywać paddingu.
            this._noticeRoomDetach?.();
            this._noticeRoomDetach = null;
            if (this._bottomPanelObserver) {
                this._bottomPanelObserver.disconnect();
                this._bottomPanelObserver = null;
            }

            // Closing mid-recording must release the microphone and the 1s tick timer.
            // cancel() (not stop()) — the take in progress is dropped, no transcription into a dead view.
            if (this._audioRecorder) {
                this._audioRecorder.cancel();
                this._audioRecorder = null;
            }
            if (this._agentManagerUnsub) {
                this._agentManagerUnsub();
                this._agentManagerUnsub = null;
            }

            this._cleanupAskUser();

            // Zamknięcie panelu zatrzymuje KAŻDĄ turę tego widoku — także te z zakładek w tle —
            // i suby z nich zlecone. Pytanie o jedno pole widoku
            // (`if (this.is_generating) this.stop_generation()`) nie wystarcza: przełączenie
            // zakładki nadpisuje je stanem zakładki DOCELOWEJ, więc tura z tła przeżyłaby zamknięcie,
            // a rozbrojenie watchdoga niżej trafiłoby w niewłaściwą turę. Kolejność jest istotna —
            // najpierw STOP (każdy `stop_generation` rozbraja watchdog SWOJEJ tury), dopiero potem
            // pas zapasowy na timery, które mogły zostać bez wpisu w mapie.
            this.stop_all_turns('close');
            for (const ctx of this._streamCtxMap.values()) ctx.watchdog?.disarm();
            // Pas zapasowy na timery malowania. `stop_all_turns` rozbraja je
            // przez `stop_generation` → `_resetPaintTargets`, ale tylko dla tur, które BYŁY w mapie.
            this._renderThrottle?.cancel();
            this._cancelConnectorRedraw?.();
            return this.handleSaveSession?.();
        };
        const admission = this._waitForSendAdmissions?.();
        return admission ? admission.then(finishClose) : finishClose();
    }

    _dismissPhoneSessionMenu() {
        this._phoneSessionMenuGeneration++;
        const menu = this._phoneSessionMenu;
        this._phoneSessionMenu = null;
        menu?.hide();
    }

    _subscribeAgentManagerEvents(this: ChatViewLike) {
        if (this._agentManagerUnsub || !this.plugin?.agentManager?.on) return;
        this._agentManagerUnsub = this.plugin.agentManager.on((event: string, data?: { from?: unknown; to?: unknown }) => {
            // Usunięty agent: menedżer przełącza się sam, a poprawka zostaje w polu (kończy ją `followAgentList`).
            if (event === 'agent:switched' && !goneAgentName(this)) cancelMessageEdit(this.rollingWindow);
            if (event === 'agent:renamed' && typeof data?.from === 'string' && typeof data.to === 'string') followAgentRename(this, data.from, data.to);
            if (['agents:reloaded', 'agent:created', 'agent:deleted'].includes(event)) followAgentList(this);
            if (!['agents:loaded', 'agents:reloaded', 'agent:created', 'agent:deleted', 'agent:updated', 'communicator:project_updated'].includes(event)) {
                return;
            }
            if (this._tabBarContainer) {
                this._renderTabBar(this._tabBarContainer);
            }
            this._refreshComposer?.();
        });
    }

    /** Model, Oczko i mikrofon zmienia się też w Ustawieniach, bez udziału czatu. */
    _subscribeSettingsEvents(this: ChatViewLike) {
        this._settingsUnsub ??= this.env?.settingsStore?.onChange?.(() => this._refreshComposer?.()) ?? null;
    }

    _subscribeSkinEvents(this: ChatViewLike) {
        if (this._unsubscribeSkinEvents) return;
        this._unsubscribeSkinEvents = SkinManager.on('skin_changed', () => {
            void (async () => {
                await this.renderView();
                this.updateTokenCounter?.();
            })();
        });
    }
}

// Mix in all method modules
Object.assign(ChatView.prototype, modelMethods);
Object.assign(ChatView.prototype, uiMethods);
Object.assign(ChatView.prototype, tabMethods);
Object.assign(ChatView.prototype, messageMethods);
Object.assign(ChatView.prototype, streamingMethods);
Object.assign(ChatView.prototype, artifactMethods);
Object.assign(ChatView.prototype, popoverMethods);
Object.assign(ChatView.prototype, sessionMethods);
