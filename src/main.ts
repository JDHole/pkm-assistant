import { ToolProviderRegistry } from '../modules/tools/index.js';
import type { PkmAssistantPublicApi, ExternalMcpServerConfig } from '../modules/tools/index.js';
import { parseDeviceId, scanMemoryConflicts } from '../modules/memory/index.js';
import type { DeviceId } from '../modules/memory/index.js';
import Obsidian from "obsidian";
import type { App, EventRef, PluginManifest, PluginSettingTab } from "obsidian";
// Silnik YAML wbudowany w Obsidiana, zamiast paczki `js-yaml` - katalog społeczności wytyka
// `js-yaml` (module-replacements) i tak czy inaczej dubluje bibliotekę, którą Obsidian już
// wozi. `core/utils/yamlParser.ts` musi zostać node-safe (barrel core/ wstaje bez `obsidian`),
// więc silnik jest WSTRZYKIWANY - composition root robi to tutaj, PRZED klasą pluginu, żeby
// żaden loader agentów/subów nie ruszył bez ustawionego silnika.
import { parseYaml, stringifyYaml } from "obsidian";
// Plugin nie ma ani jednego ruchu sieciowego, którego nie zaczął user. Klient HTTP runtime'u
// powstaje w `config/runtimeConfig.ts`, nie w composition roocie.
const {
  Notice,
  Platform,
  apiVersion,
} = Obsidian;

import { BUILD_MARKER, runDeviceDiagnostics, probeConnection, DiagnosticsConsentModal, showDiagnosticReport, StartupTimer, localErrorFields } from '../modules/diagnostics/index.js';
import { createModelForRole, getModelsForRole } from '../modules/models/index.js';
import type { ChatProvider, NodeServerModule, PkmModelSettings, ProviderAccount, ResolverPluginLike } from '../modules/models/index.js';
import { PluginRuntime } from '../core/runtime/PluginRuntime.js';
import { buildRuntimeConfig } from '../config/runtimeConfig.js';
import { readUiLanguage } from '../core/runtime/settingsArmor.js';
import { openNote } from "../core/utils/obsidianNav.js";

import {
  ReleaseNotesView,
  PkmSettingsTab,
  registerAgentSidebar,
  openAgentSidebar,
  openAgentProfile,
  openChatGptSignIn,
  watchChatGptFirstSignIn,
  SendToAgentModal,
  InlineCommentModal,
  refuseNoGoNote,
  requestApproval,
} from "../modules/shell/index.js";
import type { SelectionNote } from "../modules/shell/index.js";

import { registerPkmIcon } from "../modules/crystal-soul/icons.js";

import { PluginBase } from '../core/PluginBase.js';

// PKM Assistant custom components
import { ChatView, conversationAgent, renameUnsentAgent } from "../modules/chat/index.js";
import type { AgentsPlugin } from "../modules/agents/index.js";
import type { ChatViewLike } from "../modules/chat/index.js";
import { AgentManager } from "../modules/agents/index.js";
import { createCapturePort, createWorkspacePort, isObsidianAppEnabled } from "../modules/obsidian-app/index.js";
import { isKomunikatorEnabled, registerKomunikatorCleanup } from "../modules/komunikator/index.js";
// Obsidianowe bebechy core/ (PluginBase, runtime/PluginRuntime, utils/obsidianNav,
// security/MasterPasswordModal) deep-importuje TYLKO ten plik - jako composition root.
// Reszta core przychodzi barrelem (linia niżej), bo `core/index.js` musi zostać node-safe.
// Patrz nagłówek core/index.js.
import { MasterPasswordModal } from "../core/security/MasterPasswordModal.js";
import {
  // Runtime + registry
  ToolRegistry,
  DraftStartupTask,
  createSubagentChangesTool,
  MCPClient,
  ServerManager,
  // Prawdziwy klient MCP - zewnętrzne serwery stdio/HTTP przez oficjalny SDK
  ExternalMcpManager,
  // Vault prymitywy: read/list mają scope vault|memory; write/delete/create_folder vault-only
  createReadTool,
  registerCheckSyntaxTool,
  createListTool,
  createWriteTool,
  createDeleteTool,
  createMoveTool,
  createCreateFolderTool,
  // JEDNO narzędzie search (retrieval skonsolidowane)
  createSearchTool,
  // Memory tools (odczyt pamięci przez read/list scope=memory)
  createMemorySaveTool,
  createMemoryDeleteTool,
  // Skille bez narzędzi: odkrywalność = indeks w prompcie, przepis przez read()
  // Sub-agent + agent communication
  createDelegateTool,
  initializeVaultDrafts,
  desktopDraftPorts,
  mobileDraftPorts,
  createSubAgentTool,
  // Przerwanie biegów delegacji przy demontażu (patrz onunload)
  stopAllDelegations,
  createAgentDelegateTool,
  createKomunikatorTools,
  createObsidianAppTool,
  // Artefakty żywe (gatunek 1)
  createArtifactCreateTool,
  createArtifactReadTool,
  createArtifactUpdateTool,
  createArtifactListTool,
  // Todo agenta (gatunek 2)
  createTodoTool,
  // Web tools
  createWebSearchTool,
  createWebReadTool,
  // Communication
  createAskUserTool,
  createAskUserChannels,
  // Multimodal
  createGenerateImageTool,
  createViewImageTool,
  createAddTextToImageTool,
} from "../modules/tools/index.js";
import type { AskUserChannels, DraftStartupProgress } from "../modules/tools/index.js";
import { ArtifactStore, registerArtifactBlocks, migrateJsonArtifactsToNotes, DEFAULT_ARTIFACTS_FOLDER, buildArtifactsBaseContent, buildArtifactsBasePath } from "../modules/artifacts/index.js";
// Księga biegów sub-agentów. Stoi obok traceLog, bo trace.log jest jej pierwszym konsumentem
// (patrz modules/sub-agents/CLAUDE.md).
import { SubTaskRegistry, SubTaskNotifier, SubAgentRunner } from "../modules/sub-agents/index.js";
import { log } from "../core/utils/Logger.js";
import {
  TraceLog,
  LogFileSink,
  maskSensitiveData,
  PermissionSystem,
  AccessGuard,
  ApprovalManager,
  SecretsStorage,
  VAULT_GITIGNORE_ENTRIES,
  installFileReplacement,
  finishPendingWrites,
  // Proweniencja wiadomości czatu - wysyłka składana przez kod jest maszynowa.
  MACHINE_MESSAGE_META,
  // Przeprowadzka data.json ze starego folderu pluginu (.obsidian/plugins/obsek -> nowe id).
  migrateOldPluginFolder,
  // Kanoniczny typ widoku czatu (zamiast trzech kopii literału).
  CHAT_VIEW_TYPE,
  setYamlEngine,
  hostWindow,
  mainWindowDoc,
} from "../core/index.js";
import type {
  NodeRequestModule,
  AppLike,
  CrystalNoticeOptions,
  ItemViewMap,
  PluginApi,
  PluginHost,
  PluginItemViewClass,
  PluginSettingsTabClass,
  RibbonIconDef,
  VaultAdapterLike,
  VaultGroup,
} from "../core/index.js";
import type { SelfTestDeps } from "../core/selftest.js";

// Silnik YAML wstrzyknięty NATYCHMIAST po imporcie - zanim jakikolwiek loader (agentów,
// sub-agentów, skilli, artefaktów) zdąży wywołać `parseYaml`/`stringifyYaml` z barrela `core/`.
setYamlEngine({ parse: parseYaml, stringify: stringifyYaml });
import { setLocale, t } from "../core/i18n/index.js";
import { SkinManager, adoptSheet, removeAdoptedSheets, watchPopouts } from "../modules/crystal-soul/index.js";
// Embedding: indekser + providery. `src/embeddings/` wchłonięte do modułu, więc lokalne
// importy providerów wchodzą teraz przez te same drzwi co VaultIndexer.
import {
  VaultIndexer,
  EmbeddingRegistry,
  EMBEDDING_PROVIDERS,
  countDocs,
} from "../modules/embedding/index.js";
import type { EmbeddingProvider, EmbeddingProviderId, VaultLike, IndexerNotice } from "../modules/embedding/index.js";
import { EmbeddingHelper } from "../modules/memory/index.js";

// Desktopowy `require` Obsidiana, typowany jako `unknown` na granicy: walidator katalogu lintuje bez
// typów Node (globalny `require` byłby tam `any`). Deklaracja nic nie emituje, wywołanie zostaje
// gołym `require('electron')`, które esbuild zostawia jako `external` (build_kontrakt.test.ts).
declare const require: (id: string) => unknown;

const DRAFT_DIAGNOSTIC_WAIT_MS = 5000;

/** Tożsamość pojedynczego biegu startu pluginu (generacja ładowania + przypisany runtime). */
interface StartupRunToken {
  generation: number;
  env: PluginRuntime | null;
}

/** Kształt jednorazowej migracji `pkm.modelLibrary` (patrz `_migrateToModelLibrary`). */
interface ModelLibraryEntry {
  platform: string;
  model: string;
  isDefault: boolean;
}
interface ModelLibraryMigration {
  main: ModelLibraryEntry[];
  minion: ModelLibraryEntry[];
}

/**
 * Parametry interpolacji dla `embedding.notice.<kind>` (patrz `core/i18n/{pl,en}.ts`).
 * `migration_failed.reason` jest KODEM (`MigrationFailReason`), nie zdaniem po polsku - tłumaczy
 * go osobny klucz `embedding.notice.migration_reason.<kod>`, a `detail` (surowy komunikat błędu)
 * dokleja się po dwukropku, gdy jest.
 */
export function indexerNoticeKey(n: IndexerNotice): string {
  if (n.kind === 'config_error') {
    switch (n.reason) {
      case 'model_missing': return 'embedding.notice.config_error.model_missing';
      case 'endpoint_not_found': return 'embedding.notice.config_error.endpoint_not_found';
      case 'api_key_missing': return 'embedding.notice.config_error.api_key_missing';
      case 'api_key_rejected': return 'embedding.notice.config_error.api_key_rejected';
    }
  }
  return `embedding.notice.${n.kind}`;
}

export function indexerNoticeParams(n: IndexerNotice): Record<string, string> | undefined {
  switch (n.kind) {
    case 'migrated':
      return { from: (n.fromBytes / (1024 * 1024)).toFixed(1), to: (n.toBytes / (1024 * 1024)).toFixed(1) };
    case 'dims_changed':
      return { from: String(n.from), to: String(n.to) };
    case 'migration_failed': {
      const reason = t(`embedding.notice.migration_reason.${n.reason}`);
      return { reason: n.detail ? `${reason}: ${n.detail}` : reason };
    }
    case 'config_error': {
      const provider = Object.values(EMBEDDING_PROVIDERS).find(p => p.info.id === n.provider);
      return { provider: provider?.info.label ?? n.provider, model: n.model, count: String(n.deferredFiles) };
    }
    case 'model_changed':
    case 'index_corrupt':
      return undefined;
  }
}

export default class PkmAssistantPlugin extends PluginBase {
  private readonly mobileEnvironment = () => {
    if (!Platform.isMobile) return undefined;
    return {
      device: Platform.isPhone ? 'phone' as const : 'tablet' as const,
      semanticUnavailable: this.vaultIndexer?.getStatus().status === 'disabled_mobile',
      screenshotUnavailable: true,
    };
  };
  // Pola pluginu przypisywane w `onload()`/`initialize()`. `declare` (nie zwykłe pole klasy!) -
  // `useDefineForClassFields` wyemitowałby `pole;` w ciele klasy i nadpisał wartości z bazy PO
  // `super()`. Realne typy z barreli modułów-właścicieli (import type wyżej); żadna instancja
  // klasy pluginu nie żyje poza tym plikiem, więc to jedyne miejsce, które je zestawia.

  readonly diagnosticBuildMarker = BUILD_MARKER;
  private diagnosticStartedAt = 0;
  private diagnosticStartupPhases: StartupTimer | null = null;
  private diagnosticStartupMs: number | null = null;
  private diagnosticController: { abort: () => void } | null = null;
  declare _readyCallbacks: Array<() => void>;
  declare _crystalSoulSheet: CSSStyleSheet | null;
  declare _komunikatorCleanupUnsub: (() => void) | null;
  // `| undefined` - przypisanie leży w `try` bloku `initialize()`, który wywrotkę loguje i leci
  // dalej (nie rethrow); pole może więc zostać nieprzypisane przez resztę życia pluginu.
  declare agentManager: AgentManager | undefined;
  declare toolRegistry: ToolRegistry | undefined;
  declare mcpClient: MCPClient | undefined;
  declare serverManager: ServerManager | undefined;
  declare api: PkmAssistantPublicApi | undefined;
  private providerApiUnloaded = false;
  private _loadGeneration = 0;
  declare toolProviders: ToolProviderRegistry | undefined;
  declare externalMcpManager: ExternalMcpManager | undefined;
  declare permissionSystem: PermissionSystem | undefined;
  declare approvalManager: ApprovalManager | undefined;
  declare secretsStorage: SecretsStorage;
  declare artifactStore: ArtifactStore | undefined;
  declare vaultIndexer: VaultIndexer | undefined;
  // Nullowane w `onunload()` - patrz tam.
  private vaultDraftRuntime?: Awaited<ReturnType<typeof initializeVaultDrafts>>;
  private draftStartup: DraftStartupProgress
    | { stage: 'not-started' | 'registry' | 'ports' | 'register' }
    | { stage: 'ready'; present: boolean | undefined; recoveryIssues: number } = { stage: 'not-started' };
  private draftStartupError: unknown;
  private draftStartupTask?: DraftStartupTask;
  declare subTaskRegistry: SubTaskRegistry | null;
  declare _askUserChannels: AskUserChannels | null;
  declare subTaskNotifier: SubTaskNotifier | null;
  declare traceLog: TraceLog | undefined;
  declare skinManager: typeof SkinManager | undefined;

  private _deviceId?: DeviceId | null;

  /** Public host storage is scoped to this vault and device, outside the synced vault. */
  _loadDeviceId(): DeviceId | null {
    try {
      if (typeof this.app.loadLocalStorage !== 'function' || typeof this.app.saveLocalStorage !== 'function') return null;
      const key = 'pkm-assistant.device-id';
      const existing = parseDeviceId(this.app.loadLocalStorage(key));
      if (existing) return existing;
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      const id = parseDeviceId([...bytes].map(byte => byte.toString(16).padStart(2, '0')).join(''));
      this.app.saveLocalStorage(key, id);
      return id;
    } catch {
      log.warn('Plugin', 'Device identity unavailable; using shared sessions');
      return null;
    }
  }

  /**
   * Konfiguracja runtime'u powstaje w KONSTRUKTORZE (tanio, bez I/O), a `onload()` podaje TĘ
   * SAMĄ referencję konstruktorowi runtime'u - dzięki temu harness podmienia dostawców RAZ,
   * przed `onload()`, i podmiana jest widoczna po boocie.
   *
   * Klient HTTP (razem z pomocnikiem żądań Obsidiana) powstaje w `config/runtimeConfig.ts`, NIE tutaj.
   */
  constructor(app: App, manifest: PluginManifest) {
    super(app, manifest);
    // TS-boundary: `App` (Obsidian) vs `AppLike` (core, node-safe) - patrz komentarz przy
    // `this.env = new PluginRuntime(...)` w `onload()`.
    this.runtimeConfig = buildRuntimeConfig({
      app: this.app as unknown as AppLike,
      // Logowanie kontem ChatGPT: strumień bez CORS i odbiór powrotu z przeglądarki, oba tylko na komputerze.
      // Dosłowne `Platform.isDesktop ? … : null`: skaner katalogu nie rozpoznaje odwróconego warunku.
      node: Platform.isDesktop ? () => ({
        https: require('https') as NodeRequestModule,
        http: require('http') as NodeServerModule,
      }) : null,
    });
  }

  // TS-boundary: `PkmSettingsTab` (modules/shell) bierze `App` prawdziwego Obsidiana w
  // konstruktorze; `PluginSettingsTabClass` (core, node-safe) obiecuje `AppLike` - ten sam
  // rozjazd App/AppLike co wyżej, tym razem na konstruktorze klasy zamiast na wartości.
  get settingsTabClass(): PluginSettingsTabClass { return PkmSettingsTab as unknown as PluginSettingsTabClass; }


  get itemViews(): ItemViewMap {
    return {
      // Widoki starego panelu podobieństw wycofane razem ze starym frameworkiem.
      ReleaseNotesView,
      // TS-boundary: `ChatView` (modules/chat) chce `agentManager: ChatAgentManager | undefined`
      // we własnym lokalnym kontrakcie pluginu; `PluginItemViewClass` (core) daje modułom tylko
      // `agentManager?: unknown` (patrz `PluginApi`) - rozjazd kontraktu chat vs core, nie coś,
      // co da się naprawić w composition roocie bez zmiany jednego z dwóch właścicieli.
      ChatView: ChatView as unknown as PluginItemViewClass,
    };
  }

  // GETTERS
  get obsidian() { return Obsidian; }
  async onload() {
    this.diagnosticStartedAt = performance.now();
    this.diagnosticStartupPhases = new StartupTimer(() => performance.now(), this.diagnosticStartedAt);
    log.info('Plugin', `=== PKM Assistant v${this.manifest.version} START ===`);
    log.debug('Plugin', 'onload() - rejestracja komponentów');
    const loadGeneration = ++this._loadGeneration;
    this._ready = false;
    this.providerApiUnloaded = false;
    this._readyCallbacks = [];
    // Runtime powstaje synchronicznie i tanio, PRZED pierwszym `await` - od tej linijki
    // `this.env` jest różne od `null` przez całe życie pluginu. `boot()` leci fire-and-forget.
    // TS-boundary: `App` (Obsidian) nie spełnia strukturalnie node-safe `AppLike` (`core/`) -
    // `DataAdapter` Obsidiana nie ma indeksu `[key: string]: unknown`, którego `VaultAdapterLike`
    // wymaga. Ten sam rozjazd (App vs AppLike) wraca w każdym miejscu niżej, gdzie `this`/`this.app`
    // trafia w kontrakt oparty o `AppLike`/`PluginApi`/`PluginHost` - asercja na nazwany typ
    // docelowy (nie `as never`: `never` przyjąłby WSZYSTKO, więc realna zmiana kontraktu modułu
    // przeszłaby cicho, bez błędu tsc przy następnym probie).
    this.secretsStorage = new SecretsStorage(this.app);
    const runEnv = new PluginRuntime(this as unknown as PluginHost, this.runtimeConfig);
    this.env = runEnv;
    // Rejestr embeddingu jest SLOTEM runtime'u, nie jego wytwórnią (`core/` nie importuje
    // z modułów) - wstawia go composition root, ZANIM `boot()` obudzi konsumentów
    // (`VaultIndexer`, `EmbeddingHelper`, sekcja „Modele" w Ustawieniach). Bez tej linijki
    // runtime zostaje z pustym rejestrem fail-closed i semantyka jest martwa mimo
    // skonfigurowanego dostawcy. Ustawienia czytane LENIWIE - zmiana dostawcy w Ustawieniach
    // działa bez restartu, a rejestr niczego nie dopisuje do worka (boot nie pisze).
    this.env.embeddings = new EmbeddingRegistry({
      // `core/` opisuje dostawców STRUKTURALNIE (`{ info: { id } }`), bo nie wolno mu importować
      // z modułów - zawężenie do konkretnego kontraktu należy do composition roota. Mapa jest
      // ta sama, którą zarejestrował `buildRuntimeConfig`, więc harness podmienia ją JEDNYM
      // podstawieniem w `plugin.runtimeConfig`, przed `onload()`.
      // TS-boundary: `RuntimeConfig` (core, node-safe) opisuje dostawców STRUKTURALNIE
      // (`Record<string, EmbeddingProviderLike>`); `EmbeddingRegistry` (modules/embedding) chce
      // swój własny, ostrzejszy kształt (`Record<EmbeddingProviderId, EmbeddingProvider>`) - ta
      // sama mapa, dwa kontrakty. `buildRuntimeConfig` wstawia tu naprawdę obiekty z
      // `EMBEDDING_PROVIDERS` (modules/embedding), więc zawężenie jest bezpieczne w produkcji.
      // Harness (testy) podmienia tę mapę w `plugin.runtimeConfig` PRZED `onload()` i może
      // podać CZĘŚCIOWĄ mapę (mniej niż 4 klucze `EmbeddingProviderId`) - `Record<Id, Provider>`
      // wtedy zawyża kompletność (obiecuje wszystkie klucze, choć część może brakować);
      // konsumenci (`EmbeddingRegistry`) i tak indeksują ostrożnie, więc runtime nie cierpi.
      providers: this.runtimeConfig.embedding.providers as unknown as Record<EmbeddingProviderId, EmbeddingProvider>,
      http: this.runtimeConfig.embedding.http,
      settings: () => this.env?.settings,
      log,
    });
    const run: StartupRunToken = { generation: loadGeneration, env: runEnv };
    this.app.workspace.onLayoutReady(() => this.initialize(run));
    // Zapis przerwany zamknięciem kończymy, zanim ktokolwiek przeczyta ustawienia i rozmowy.
    const adapter: unknown = this.app?.vault?.adapter;
    this._deviceId = this._loadDeviceId();
    const replacement = installFileReplacement(adapter, { mobile: Platform.isMobile, device: this._deviceId });
    const pendingWritesDone = finishPendingWrites(adapter);
    void pendingWritesDone.then(() => runEnv.boot());
    log.debug('Plugin', `PluginRuntime utworzony, boot() wystartował, podmiana plików: ${replacement}`);
    // TS-boundary: `PluginSettingsTabClass.new()` (core, generyczny kontrakt) zwraca `object` -
    // za luźno dla `addSettingTab()` Obsidiana, który chce prawdziwy `PluginSettingTab`. Realna
    // klasa (`PkmSettingsTab`) NIM jest (`extends PluginSettingsTab`) - asercja tylko wyrównuje
    // ogólny typ gettera do tego, co runtime naprawdę tworzy.
    this.addSettingTab(new this.settingsTabClass(this.app as unknown as AppLike, this as unknown as PluginApi) as PluginSettingTab);
    registerPkmIcon();
    // `registerItemViews()` ZOSTAJE tutaj: Obsidian odtwarza zapisane zakładki przy
    // layoutReady, więc typ widoku musi być znany zanim to nastąpi.
    this.registerItemViews();
    registerAgentSidebar(this as unknown as Parameters<typeof registerAgentSidebar>[0]);
    // Render bloku ```pkm-artefakt``` (guziki akceptacji/przywołania w notatce).
    registerArtifactBlocks(this);
    watchPopouts(this.app.workspace, ref => this.registerEvent(ref));

    // Komendy i wstążka MUSZĄ się rejestrować tutaj, w `onload()`, a nie w `initialize()` (za
    // `setLocale()`) - inaczej zależałyby od UDANEGO bootu środowiska: wywrotka
    // `PluginRuntime.boot()` = zero komend w palecie i zero ikon na wstążce, a ikony wędrowały
    // na koniec paska (Obsidian układa je w kolejności rejestracji).
    // Obsidian zapamiętuje nazwę w chwili `addCommand`/`addRibbonIcon`, więc język musi być
    // znany WCZEŚNIEJ - stąd samodzielny, tani odczyt `read_ui_language()` (jeden plik JSON),
    // niezależny od całego env. `initialize()` woła `setLocale()` jeszcze raz na w pełni
    // zmergowanych ustawieniach - to idempotentne i pilnuje przypadku, w którym tani odczyt
    // nic nie znalazł.
    await pendingWritesDone;
    setLocale(await readUiLanguage(this.app?.vault?.adapter as unknown as VaultAdapterLike));
    this.registerCommands();
    this.addCommand({ id: 'run-device-diagnostics', name: t('diagnostics.run'), callback: () => { void this.runDeviceDiagnostics(); } });
    this.registerRibbonIcons();
    log.debug('Plugin', 'onload() zakończone — czekam na layoutReady → initialize()');
  }

  /**
   * Register a callback to run when the plugin is fully initialized.
   * If already ready, the callback fires immediately.
   */
  onReady(callback: () => void) {
    if (this._ready) {
      callback();
    } else {
      this._readyCallbacks.push(callback);
    }
  }

  /**
   * Returns a Promise that resolves when the plugin is fully initialized.
   */
  waitForReady(): Promise<void> {
    if (this._ready) return Promise.resolve();
    return new Promise<void>(resolve => this._readyCallbacks.push(resolve));
  }

  /**
   * Show a Crystal Soul styled notification.
   * @param {string} message - notification text
   * @param {object} opts
   * @param {'info'|'success'|'warning'|'error'|'agent'} opts.type - color variant
   * @param {number} opts.timeout - auto-dismiss ms (default 4000, 0=persistent)
   * @param {string} opts.agentColor - hex color for type='agent'
   */
  /**
   * Apply user's personal color as a global CSS variable.
   * Called on init and from settings when user picks a new color.
   */
  applyUserColor(hex?: string) {
    const color = hex || this.env?.settings?.pkmAssistant?.userColor;
    if (color) {
      mainWindowDoc()?.body.style.setProperty('--cs-user-color', color);
    }
  }

  /**
   * One-time migration: old model keys -> modelLibrary format.
   * Only runs if modelLibrary doesn't exist yet.
   *
   * Stary klucz `pkm.masterPlatform`/`masterModel` w settings.json usera jest ignorowany -
   * slot `modelLibrary.master` (rola stratega) był tylko do zapisu i żaden produkcyjny wołacz
   * (`createModelForRole`/`getModelsForRole`) nie pytał o rolę stratega, więc migracja tego
   * slotu nie ma sensu.
   */
  _migrateToModelLibrary() {
    const pkm = this.env?.settings?.pkmAssistant;
    if (!pkm || pkm.modelLibrary) return; // already migrated or no settings

    const sc = this.env?.settings?.pkmAssistant?.chat || {};
    const lib: ModelLibraryMigration = { main: [], minion: [] };

    // Main model
    const mainPlatform = sc.platform;
    const mainModel = mainPlatform ? sc[`${mainPlatform}_model`] : null;
    if (mainPlatform && mainModel) {
      // TS-boundary: klucz per-platforma (`<platform>_model`) w starych ustawieniach czatu
      // nie ma własnego typu (indeks `ChatSettingsSlice[key]: unknown`) - migracja jednorazowa
      // czyta go jak string, tak jak go zawsze zapisywał dropdown ustawień.
      lib.main.push({ platform: mainPlatform, model: mainModel as string, isDefault: true });
    }

    // Minion model
    if (pkm.minionPlatform && pkm.minionModel) {
      // TS-boundary: `minionPlatform`/`minionModel` żyją pod indeksem otwartym
      // `PkmAssistantSettings[key]: unknown` (pola nie mają własnej deklaracji w kontrakcie).
      lib.minion.push({ platform: pkm.minionPlatform as string, model: pkm.minionModel as string, isDefault: true });
    }

    const hasAnything = lib.main.length + lib.minion.length > 0;
    if (hasAnything) {
      // Realna migracja starych pól - zapis celowy i natychmiastowy.
      pkm.modelLibrary = lib;
      void this.env?.settingsStore?.save();
      log.info('Plugin', `Model Library: zmigrowano (main: ${lib.main.length}, minion: ${lib.minion.length})`);
    } else {
      // Nic do zmigrowania (świeży user albo load zdegradowany do defaultów po awarii
      // dysku) - pusta biblioteka żyje w RAM przez SUROWY worek, z pominięciem proxy:
      // mutacja przez proxy zaplanowałaby zapis ustawień, a boot nie może pisać na dysk
      // (nie wolno pisać podczas bootu - pancerz na utratę ustawień). Na dysk
      // trafi przy pierwszym realnym zapisie.
      const rawBag = this.env?.settingsStore.raw?.pkmAssistant;
      if (rawBag) rawBag.modelLibrary = lib;
    }
  }

  showCrystalNotice(message: string, opts: CrystalNoticeOptions = {}) {
    const { type = 'info', timeout = 4000, agentColor } = opts;
    // `createFragment()` - globalna pomocnicza Obsidiana (obsidianmd/prefer-create-el).
    // `test-support/dom-shim.ts` (repo harnessu) dokłada ją do `globalThis`, więc kod wstaje
    // identycznie i w Obsidianie, i w harnessie (goły Node).
    const frag = createFragment();

    const header = frag.createDiv({ cls: 'cs-notice__header' });
    header.createSpan({ cls: 'cs-notice__diamond', text: '\u25C6' });
    // sentence-case chce „Pkm assistant" — to nazwa własna pluginu, nie zdanie UI.
    header.createSpan({ cls: 'cs-notice__title', text: `PKM Assistant` });

    const bodyCls = type !== 'info' ? `cs-notice__body cs-notice__body--${type}` : 'cs-notice__body';
    frag.createDiv({ cls: bodyCls, text: message });

    const notice = new Notice(frag, timeout);
    // `noticeEl` jest deprecated (@typescript-eslint/no-deprecated). Prawdziwy układ DOM
    // powiadomienia (kod `Notice`): `containerEl` to element ZEWNĘTRZNY z klasą `notice`
    // (ten, w który celuje arkusz skina `.notice.cs-notice` i `borderLeftColor`), a
    // `messageEl`/`noticeEl` (deprecated) wskazują na TEN SAM element WEWNĘTRZNY
    // (`notice-message`) - dosłownie jeden i ten sam obiekt (`this.messageEl = this.noticeEl
    // = ...`), więc oba pola dają ten sam (wewnętrzny) węzeł. `containerEl` (bezpieczne przy
    // minAppVersion 1.11.0) jest więc JEDYNYM oficjalnym polem dającym element zewnętrzny -
    // ten, który potrzebny jest do stylowania ramy/tła/paska koloru.
    notice.containerEl.addClass('cs-notice');

    if (type === 'agent' && agentColor) {
      notice.containerEl.style.setProperty('--cs-notice-agent-color', agentColor);
      notice.containerEl.style.borderLeftColor = agentColor;
    }
    return notice;
  }

  private static _isStaleRun(plugin: PkmAssistantPlugin, run?: StartupRunToken): boolean {
    if (plugin.providerApiUnloaded || plugin.env?.state === 'disposed') return true;
    if (!run) return false;
    if (plugin._loadGeneration !== run.generation) return true;
    if (plugin.env !== run.env || run.env?.state === 'disposed') return true;
    return false;
  }

  onunload() {
    this._loadGeneration = (this._loadGeneration ?? 0) + 1;
    this.providerApiUnloaded = true;
    this.api = undefined;
    this.toolProviders?.dispose();
    this.draftStartupTask?.dispose();
    this.diagnosticController?.abort();
    for (const account of Object.values(this.runtimeConfig?.chat?.accounts ?? {})) account.dispose();
    log.debug('Main', "Unloading PKM Assistant plugin");
    // Obsidian does not await onunload. Start every tab's pending writes while
    // agent memories still exist; quit and view close use the same save.
    for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
      const view = leaf.view as ChatViewLike;
      void view.handleSaveSession?.();
    }
    // NAJPIERW ZATRZYMAJ BIEGI, POTEM ODEPNIJ KANAŁY. Demontaż w złej kolejności zrywa szynę
    // zdarzeń i czyści mapę uchwytów abortu BEZ ich wywołania, a `mcpClient`/`toolRegistry`
    // żyją do końca procesu - sub odpalony w tle mieliłby po wyładowaniu dalej (realne
    // narzędzia na vaultcie, do 900 s), i to bez śladu w trace.log, bo konsumenci byliby już
    // odpięci. `stopAll` tylko WOŁA uchwyty (abort streamu + flaga pętli) - nie czekamy na
    // zejście biegów, bo Obsidian nie czeka na obietnice z `onunload`.
    this.subTaskRegistry?.stopAll?.('unload');
    try { this.subTaskRegistry?.closeAll?.(); } catch (e) { log.warn('Main', 'subTaskRegistry.closeAll padł (demontaż leci dalej):', e); }
    // Druga siatka: bieg, który nie zdążył założyć bytu w rejestrze (config/model/prompt
    // budują się przed `onTaskCreated`), nie ma w nim uchwytu - jego kontrolka abortu żyje
    // po stronie narzędzia delegacji. Tam też trzeba sięgnąć, zanim znikną kanały.
    try { stopAllDelegations('unload'); } catch (e) { log.warn('Main', 'stopAllDelegations padł (demontaż leci dalej):', e); }
    // Zamknij zewnętrzne serwery MCP (SIGTERM procesów stdio) - nie zostawiać zombie.
    // Fire-and-forget: onunload jest synchroniczne, Obsidian nie czeka na obietnicę.
    void this.externalMcpManager?.closeAll?.();
    // Odepnij nasłuch sprzątania skrzynki (i porzuć kolejkę czekających modali).
    this._komunikatorCleanupUnsub?.();
    this._komunikatorCleanupUnsub = null;
    // Rejestr zamyka oczekiwania użytkownika i pytania przed odpięciem odbiorców.
    this.approvalManager?.dispose();
    this.vaultDraftRuntime?.dispose();
    this.subTaskRegistry?.dispose?.();
    this.subTaskRegistry = null;
    this._askUserChannels = null;
    this.subTaskNotifier?.dispose?.();
    this.subTaskNotifier = null;
    // Watcher plików agentów wiesza trzy nasłuchy na vaulcie POZA `registerEvent` - bez tego
    // wyłączony plugin dalej przeładowywałby agentów (i dopisywał pliki do vaulta) przy
    // każdym zapisie yamla.
    try { this.agentManager?.dispose?.(); } catch (e) { log.warn('Main', 'AgentManager.dispose padł:', e); }
    // Zdejmij WŁASNE arkusze (motyw usera, skin, CSS modułów) i znaczniki z `document.body` -
    // wyłączony plugin nie ma prawa dalej stylizować Obsidiana, a każdy cykl wyłącz/włącz
    // dokładałby kolejne arkusze do `document.adoptedStyleSheets`.
    try {
      SkinManager.dispose?.();
      this.skinManager = undefined;
      this._crystalSoulSheet = null;
      removeAdoptedSheets();
      mainWindowDoc()?.body?.style?.removeProperty('--cs-user-color');
    } catch (e) {
      log.warn('Main', 'Zdejmowanie arkuszy CSS padło:', e);
    }
    void this.traceLog?.dispose();   // flush + dispose trace sink (fail-soft, fire-and-forget)
    this.notices?.unload();
    void this.env?.dispose();
    // Sink `pkm-assistant.log` zamykamy NA KOŃCU - kroki wyżej jeszcze logują, a bufor czeka
    // na debounce (1000 ms), więc przy zamknięciu Obsidiana tuż po wyłączeniu pluginu ogon
    // logu z demontażu ginąłby bez śladu. Fire-and-forget, bo `onunload` jest synchroniczne
    // i Obsidian nie czeka na obietnicę.
    void log.disposeFileSink();
  }

  async initialize(expectedRun?: StartupRunToken) {
    const run: StartupRunToken = expectedRun ?? {
      generation: this._loadGeneration,
      env: this.env,
    };
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;
    this.diagnosticStartupPhases?.mark('layoutWaitMs');
    const initStart = Date.now();
    log.info('Plugin', 'initialize() START — czekam na runtime...');

    // MUSI pójść przed pierwszym loadData() (isNewUser() niżej) - inaczej po zmianie id
    // pluginu user dostaje powitanie „nowy użytkownik" i modal Release Notes.
    await migrateOldPluginFolder({
      adapter: this.app?.vault?.adapter,
      // Nazwę folderu konfiguracji ustala user, więc pytamy Obsidiana — nazwy zapasowej nie
      // ma już nigdzie w kodzie. Pusta wartość = `migrateOldPluginFolder` nic nie robi
      // (`reason: 'no-config-dir'`) zamiast czytać i pisać po omacku.
      configDir: this.app?.vault?.configDir,
      manifestId: this.manifest?.id,
      log,
    });
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;

    // Restore debug mode from settings as early as possible
    const earlyPkm = this.env?.settings?.pkmAssistant;
    if (earlyPkm?.debugMode) {
      log.setDebug(true);
    }

    // New-user onboarding: wizard wyłączony w v2.0 (planowany powrót w v3.0 z gruntownym
    // rewrite). OnboardingModal kod zostaje w modules/onboarding/ jako szkielet do reactivation.
    void this.isNewUser().then(async (is_new: boolean) => {
      if (!is_new || PkmAssistantPlugin._isStaleRun(this, run)) return;
      log.info('Plugin', 'Nowy użytkownik - wizard wyłączony w v2.0, pokazuję notice');
      await run.env?.whenLoaded();
      if (PkmAssistantPlugin._isStaleRun(this, run)) return;
      new Notice(t('settings.new_user_notice'), 10000);
    });

    await run.env?.whenLoaded();
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;

    // Klucze API żyją w .pkm-assistant/settings.json - te wpisy NIGDY nie mogą trafić
    // do repo vaulta usera (idempotentne; ensureGitignoreEntries dopisuje wpisy sekwencyjnie,
    // jeden po drugim z await, porównując całe linie pliku i logując błąd per wpis - patrz
    // PluginBase.ensureGitignoreEntries).
    // Lista wpisów żyje w core/security/keySanitizer.ts, żeby dało się ją objąć testem bez
    // Obsidiana. Obejmuje ustawienia, ich kopię zapasową, folder backupów i logi pluginu -
    // pliki sesji pamięci agentów są od tego świadomym wyjątkiem (SECURITY.md).
    await this.ensureGitignoreEntries(VAULT_GITIGNORE_ENTRIES);
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;
    this.diagnosticStartupPhases?.mark('runtimeMs');
    log.timing('Plugin', 'runtime loaded', initStart);

    // Re-check debug mode after env is loaded (settings now available)
    const pkmSettings = this.env?.settings?.pkmAssistant;
    if (pkmSettings?.debugMode) {
      log.setDebug(true);
    }

    // Set UI language from settings (default: 'en')
    // Drugie (i ostatnie) `setLocale` w bootcie: `onload()` ustawił język z taniego odczytu
    // `.pkm-assistant/settings.json`, tutaj mamy go już z w pełni zmergowanych ustawień.
    // Wywołanie jest idempotentne - przy zgodnych wartościach nie zmienia nic, a ratuje
    // przypadek, w którym tani odczyt trafił na nieczytelny plik.
    setLocale(pkmSettings?.language || 'en');

    // Optional file-log sink - mirror logs to .pkm-assistant/logs/pkm-assistant.log so an
    // agent can smoke-test by reading files. No-op-safe; default on (settings flag).
    try {
      log.initFileSink({
        adapter: this.app.vault.adapter,
        enabled: pkmSettings?.fileLogEnabled !== false,
        level: pkmSettings?.debugMode ? 'debug' : 'info',
      });
      log.info('Plugin', `File-log sink: ${log.fileSinkActive ? 'ON (.pkm-assistant/logs/pkm-assistant.log)' : 'off'}`);
    } catch (e) {
      log.warn('Plugin', 'File-log sink init failed:', e);
    }

    // Cienki trace przebiegu pętli agenta -> .pkm-assistant/logs/trace.log.
    // Osobny sink od pkm-assistant.log (obserwowalność pętli, nie ogólny log). Fail-soft.
    try {
      const traceSink = new LogFileSink({
        adapter: this.app.vault.adapter,
        path: '.pkm-assistant/logs/trace.log',
      });
      void traceSink.init(); // async dir + rotacja; buforowane write'y czekają wewnętrznie
      this.traceLog = new TraceLog({
        sink: traceSink,
        enabled: pkmSettings?.traceEnabled !== false,
        mask: maskSensitiveData,
      });
      log.info('Plugin', `Trace pętli agenta: ${this.traceLog.active ? 'ON (.pkm-assistant/logs/trace.log)' : 'off'}`);
    } catch (e) {
      log.warn('Plugin', 'Trace log init failed:', e);
    }

    // Rejestr biegów sub-agentów. Musi wstać PO traceLogu, bo dostaje go w konstruktorze jako
    // pierwszego konsumenta zdarzeń (`task:step` -> linia w trace.log, format bez zmian).
    // Fail-soft: brak rejestru = SubAgentRunner wraca na ścieżkę bez rejestru (trace wprost).
    try {
      this.subTaskRegistry = new SubTaskRegistry({
        traceLog: this.traceLog,
        mask: maskSensitiveData,
        appendHistory: async record => {
          const memory = this.agentManager?.getAgentMemory(record.owner.agentName);
          if (!memory) throw new Error('Sub-task history owner memory unavailable');
          await memory.appendSessionEvent(record.owner.sessionPath,
            { type: 'sub_task_history', sub_task_history: record }, record.owner.sessionEpoch);
        },
      });
      this._askUserChannels = createAskUserChannels(this.subTaskRegistry);
      // Delegacja w tle: skrzynka wyników subów odpalonych w tle. Bez rejestru nie ma czego
      // słuchać, więc wstaje tylko razem z nim. Dostawcę (czat) podłącza inny moduł przez
      // `subTaskNotifier.setDeliverer(...)`; do tego czasu wyniki po prostu czekają w kolejce.
      if (this.subTaskRegistry) {
        this.subTaskNotifier = new SubTaskNotifier({ registry: this.subTaskRegistry });
      }
    } catch (e) {
      log.warn('Plugin', 'SubTaskRegistry init failed:', e);
    }

    await this._unlockSecureStorageAtStartup(run);
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;
    this.diagnosticStartupPhases?.mark('secretsMs');

    // Apply user color globally
    this.applyUserColor();

    // SkinManager: active visual skin (Crystal Soul by default, Default/Custom optional)
    try {
      // TS-boundary: `SkinPluginLike.env` (modules/crystal-soul) nie dopuszcza `null`, a
      // `this.env` (core, `PluginBase`) jest `PluginRuntime | null` do pierwszej linijki
      // `onload()` - rozjazd kontraktu, nie realna możliwość `null` w tym miejscu wywołania.
      await SkinManager.initialize(
        this as Parameters<typeof SkinManager.initialize>[0],
        () => !PkmAssistantPlugin._isStaleRun(this, run),
      );
      if (PkmAssistantPlugin._isStaleRun(this, run)) return;
      this.skinManager = SkinManager;
      log.info('Plugin', `SkinManager OK: aktywny skin ${SkinManager.getActiveSkinId()}`);
    } catch (e) {
      log.warn('Plugin', 'SkinManager init failed:', e);
    }
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;
    this.diagnosticStartupPhases?.mark('skinMs');

    // Migrate old model settings to modelLibrary (one-time)
    this._migrateToModelLibrary();

    // Force pick embedding provider - bez defaultu. Notice jeśli pusty.
    this._checkEmbeddingProviderConfigured();

    // AgentManager
    let localAgentManager: AgentManager | undefined;
    try {
      log.debug('Plugin', 'Inicjalizacja AgentManager...');
      // TS-boundary: `AgentsPlugin` (modules/agents) rozszerza `PluginApi`, więc żąda
      // node-safe `AppLike` z core - a `this.app` to prawdziwy `App` Obsidiana, którego
      // `vault.adapter` (`DataAdapter`) nie ma otwartego indeksu `VaultAdapterLike`.
      // Ta sama luka core co przy `PluginRuntime`/`PkmSettingsTab` wyżej.
      localAgentManager = new AgentManager(this.app.vault, this.env?.settings || {}, this as unknown as AgentsPlugin, this._deviceId === undefined ? this._loadDeviceId() : this._deviceId, undefined, this.mobileEnvironment);
      this.agentManager = localAgentManager;
      await localAgentManager.initialize();
      if (!PkmAssistantPlugin._isStaleRun(this, run)) {
        const agentCount = localAgentManager.agents?.size || 0;
        const activeAgent = localAgentManager.activeAgent?.name || 'brak';
        log.info('Plugin', `AgentManager OK: ${agentCount} agentów, aktywny: ${activeAgent}`);
      }
    } catch (e) {
      log.error('Plugin', 'AgentManager FAIL:', e);
    }
    if (PkmAssistantPlugin._isStaleRun(this, run)) {
      try { localAgentManager?.dispose?.(); } catch (e) { log.warn('Main', 'AgentManager.dispose padł:', e); }
      if (localAgentManager && this.agentManager === localAgentManager) {
        this.agentManager = undefined;
      }
      return;
    }
    this.diagnosticStartupPhases?.mark('agentsMs');

    // Stary ArtifactManager (JSON w .pkm-assistant/artifacts/*.json) + towarzyszące store'y RAM
    // są skasowane. Migrator przenosi stare JSONy na notatki; artefakty żywe żyją jako notatki
    // w vaulcie (ArtifactStore).

    // Silnik artefaktów żywych. Typy z AgentManager (owner ArtifactTypeLoader). Folder
    // z ustawień lub domyślny w store.
    try {
      const localArtifactStore = new ArtifactStore({
        app: this.app,
        // TS-boundary: `AgentManager.artifactTypeLoader` (modules/agents) jest wciąż
        // `RuntimeDependency` (= `any` - modul nie przeszedł jeszcze tej fali typowania).
        // Kształt bierzemy STRUKTURALNIE z konstruktora `ArtifactStore` (właściciel typu), nie
        // z nazwy jego prywatnego interfejsu (`ArtifactStoreType`/`ArtifactStoreDependencies`
        // nie są eksportowane) - zero zmian w modules/artifacts.
        typeLoader: this.agentManager?.artifactTypeLoader as NonNullable<ConstructorParameters<typeof ArtifactStore>[0]>['typeLoader'],
        getArtifactsFolder: () => this.env?.settings?.pkmAssistant?.artifactsFolder as string,
        // Rejestr artefaktów utrzymuje się zdarzeniami vaulta/metadataCache (patrz
        // modules/artifacts/CLAUDE.md) - sprzątanie nasłuchów przy onunload/reload pluginu,
        // wzór `plugin` w `new VaultIndexer({...})` wyżej.
        registerEvent: (ref) => this.registerEvent(ref as EventRef),
      });
      this.artifactStore = localArtifactStore;
      // Jednorazowy migrator starych JSONów (ArtifactManager) -> notatki (fire-and-forget,
      // idempotentny przez marker). Musi biec PO seedowaniu typów (AgentManager.ensureBuiltinTypes) -
      // AgentManager jest już zainicjalizowany wyżej. Sprzątanie po migratorze.
      // TS-boundary: `migrateJsonArtifactsToNotes` (modules/artifacts) deklaruje `store` lokalnie
      // jako `importInstance(typ, opts: Record<string, unknown>)`, luźniej niż prawdziwa
      // `ArtifactStore.importInstance` (drugi argument to opcjonalny `ArtifactImportOptions` z
      // wymaganym `tytul`) - rozjazd kontraktu WEWNĄTRZ modules/artifacts (migrator vs store),
      // nie coś do naprawy w composition roocie. Typ docelowy bierzemy z sygnatury migratora
      // (właściciel), nie przepisujemy jego prywatnego kształtu ręcznie.
      migrateJsonArtifactsToNotes({ adapter: this.app.vault.adapter, store: localArtifactStore as unknown as NonNullable<Parameters<typeof migrateJsonArtifactsToNotes>[0]>['store'] })
        .then((res) => {
          if (PkmAssistantPlugin._isStaleRun(this, run)) return;
          if (res && !res.skipped) log.info('Plugin', `Migrator artefaktów: ${res.migrated} zmigrowanych, ${res.backedUp} do backupu`);
          return localArtifactStore.archive();
        })
        .catch(() => {});
    } catch (e) {
      log.error('Plugin', 'ArtifactStore FAIL:', e);
    }

    // No-Go folders (from settings -> AccessGuard + embedding exclusions)
    AccessGuard.setConfigDir(this.app?.vault?.configDir);
    AccessGuard.setNoGoFolders(this.env?.settings?.pkmAssistant?.no_go_folders);
    // Vault folder groups (Settings->Vault) -> AccessGuard for `{group}` focus resolution.
    // TS-boundary: `vaultGroups` w `PkmAssistantSettings` (core) jest `unknown` (dane usera z
    // dysku, core nie zna kształtu `VaultGroup`) - `AccessGuard` (właściciel typu) go zna.
    AccessGuard.setVaultGroups(this.env?.settings?.pkmAssistant?.vaultGroups as VaultGroup[] | undefined);

    // Żywy indeks semantyczny (Orama) -> publikuje plugin.oramaDb.
    // Fire-and-forget - start pluginu NIE czeka na skan vaulta (własny catch w initialize()).
    try {
      const embeddingHelper = new EmbeddingHelper(this.env);
      const embedder = {
        isReady: () => { try { return embeddingHelper.isReady(); } catch { return false; } },
        embed: (text: string) => embeddingHelper.embed(text),
        embedBatch: (texts: string[]) => embeddingHelper.embedBatch(texts),
        // model_key = "provider:model" — zmiana któregokolwiek unieważnia indeks (rebuild).
        getModelKey: () => this.env?.embeddings?.default?.modelKey || '',
        // Wymiar wektora zadeklarowany przez adapter (jeśli zna); inaczej VaultIndexer
        // weźmie długość pierwszego zembedowanego wektora.
        getDims: () => {
          try {
            const d = this.env?.embeddings?.default?.dims;
            return (typeof d === 'number' && d > 0) ? d : null;
          } catch { return null; }
        },
      };
      this.vaultIndexer = new VaultIndexer({
        plugin: this,
        // TS-boundary: `VaultLike.on()` (modules/embedding, node-safe) opisuje callback
        // generycznie (`(...args: never[]) => void`); prawdziwy `Vault.on()` Obsidiana ma
        // przeciążenia z konkretnymi sygnaturami per nazwa zdarzenia - kontrawariancja
        // callbacków ich nie godzi bez asercji.
        vault: this.app.vault as unknown as VaultLike,
        embedder,
        isMobile: !!Platform?.isMobile,
        logger: log,
        noGoFolders: () => this.env?.settings?.pkmAssistant?.no_go_folders || [],
        // Wyklucz folder artefaktów z indeksu, dopóki user nie włączy indexArtifacts.
        artifactsExclude: () => (this.env?.settings?.pkmAssistant?.indexArtifacts
          ? null
          : (this.env?.settings?.pkmAssistant?.artifactsFolder || 'PKM Assistant/Artefakty')),
        // Wykryty rebuild/migracja indeksu (D6/D5) - jedno powiadomienie usera na zdarzenie.
        notify: (n: IndexerNotice) => new Notice(t(indexerNoticeKey(n), indexerNoticeParams(n)), 8000),
      });
      void this.vaultIndexer.initialize(); // no await
    } catch (e) {
      log.error('Plugin', 'VaultIndexer init FAIL:', e);
    }

    // MCP system
    let localApprovalManager: ApprovalManager | undefined;
    let localToolProviders: ToolProviderRegistry | undefined;
    let localDraftTask: DraftStartupTask | undefined;
    let localKomunikatorCleanupUnsub: (() => void) | null = null;
    const disposeLocalMcpStartup = () => {
      if (localToolProviders) {
        localToolProviders.dispose();
        if (this.toolProviders === localToolProviders) this.toolProviders = undefined;
      }
      if (localDraftTask) {
        localDraftTask.dispose();
        if (this.draftStartupTask === localDraftTask) this.draftStartupTask = undefined;
      }
      if (localKomunikatorCleanupUnsub) {
        localKomunikatorCleanupUnsub();
        if (this._komunikatorCleanupUnsub === localKomunikatorCleanupUnsub) {
          this._komunikatorCleanupUnsub = null;
        }
        localKomunikatorCleanupUnsub = null;
      }
      if (localApprovalManager) {
        localApprovalManager.dispose();
        if (this.approvalManager === localApprovalManager) this.approvalManager = undefined;
      }
    };
    try {
      log.debug('Plugin', 'Inicjalizacja MCP system...');
      this.permissionSystem = new PermissionSystem(this.app.vault, this.env?.settings || {});

      // SUROWY worek (bez proxy): dosztukowanie pustego kontenera `pkmAssistant.security`
      // to provisioning bootowy, nie zmiana usera. Przez obserwowane proxy każdy start
      // pluginu planowałby zapis CAŁYCH ustawień - a boot nie może pisać (ten sam wzór co
      // `PluginRuntime.boot()`). Zapamiętane decyzje approvalu trafiają na dysk przy
      // pierwszym realnym zapisie, przez jawny `onChange` niżej.
      const pluginSettings = this.env?.settingsStore.raw || this.env?.settings || {};
      if (!pluginSettings.pkmAssistant) pluginSettings.pkmAssistant = {};
      if (!pluginSettings.pkmAssistant.security) pluginSettings.pkmAssistant.security = {};
      localApprovalManager = new ApprovalManager(this.app, {
        storage: pluginSettings.pkmAssistant.security,
        onChange: () => this.env?.settingsStore?.save?.(),
      });
      this.approvalManager = localApprovalManager;
      localApprovalManager.setApprovalHandler(requestApproval);
      // Kill-switch komunikatora: gate rejestracji narzędzi `kom_*` i katalogu serwerów
      // built-in. OFF = agent w ogóle ich nie widzi.
      const komunikatorEnabled = isKomunikatorEnabled(this.settings);

      this.api = undefined;
      this.toolProviders?.dispose();
      this.toolProviders = undefined;
      const localToolRegistry = new ToolRegistry();
      this.toolRegistry = localToolRegistry;
      // TS-boundary: `MCPClientPlugin.agentManager.getAgent()` (modules/tools) zwraca
      // `PermissionedAgent` (core/security/PermissionSystem.ts:21, `approvalToggles?:
      // Record<string, boolean>`) - core obiecuje za dużo dla surowego `approval_toggles`
      // z YAML-a usera: prawdziwy `Agent.approvalToggles` (modules/agents/Agent.ts:179) jest
      // `Record<string, unknown>`, bo nikt tych wartości nie waliduje przy wczytaniu.
      this.mcpClient = new MCPClient(this.app, this as ConstructorParameters<typeof MCPClient>[1], localToolRegistry);

      // read/list = prymitywy ze scope (vault|memory). memory_read/read_summary/
      // list_summaries wchłonięte przez read/list (scope=memory bramkowane uprawnieniem).
      // Fabryki niżej nie czytają `app` (realny `app` dociera do narzędzia dopiero jako
      // 2. argument `execute(args, app, plugin)`).
      localToolRegistry.registerTool(createReadTool());
      registerCheckSyntaxTool(localToolRegistry);
      localToolRegistry.registerTool(createListTool());
      localToolRegistry.registerTool(createWriteTool());
      localToolRegistry.registerTool(createDeleteTool());
      localToolRegistry.registerTool(createMoveTool());
      localToolRegistry.registerTool(createCreateFolderTool(this.app));
      // JEDNO narzędzie `search` (scope vault/memory) zastępuje osobne narzędzia retrieval.
      localToolRegistry.registerTool(createSearchTool());
      localToolRegistry.registerTool(createMemorySaveTool());
      localToolRegistry.registerTool(createMemoryDeleteTool());
      // brain_update: direct brain.md writes wyłączone; runtime pisze przez memory_save / /save session.
      // skill_list/skill_execute: skille odkrywane indeksem w prompcie, przepis przez read().
      localDraftTask = await this.initializeVaultDraftRuntime(localToolRegistry, run);
      if (PkmAssistantPlugin._isStaleRun(this, run)) {
        disposeLocalMcpStartup();
        return;
      }
      // agent_delegate stays: it works without the communicator (context ping is optional/null-safe).
      localToolRegistry.registerTool(createAgentDelegateTool());
      // Poczta (kom_send/kom_list/kom_read) zależy od KomunikatorManagera - tylko przy fladze ON.
      if (komunikatorEnabled) {
        for (const tool of createKomunikatorTools()) {
          localToolRegistry.registerTool(tool);
        }
        // Modal sprzątania po drugim ptaszku (kolejka - jeden modal na raz).
        localKomunikatorCleanupUnsub = registerKomunikatorCleanup(this);
        this._komunikatorCleanupUnsub = localKomunikatorCleanupUnsub;
      }
      const obsidianAppEnabled = this.registerObsidianAppTool(localToolRegistry);
      // Artefakty żywe (gatunek 1). Stare chat_todo/idea_review/plan_review skasowane (aliasy).
      localToolRegistry.registerTool(createArtifactCreateTool());
      localToolRegistry.registerTool(createArtifactReadTool());
      localToolRegistry.registerTool(createArtifactUpdateTool());
      localToolRegistry.registerTool(createArtifactListTool());
      // Prymitywne todo agenta (gatunek 2, default ON).
      localToolRegistry.registerTool(createTodoTool());
      localToolRegistry.registerTool(createWebSearchTool());
      localToolRegistry.registerTool(createWebReadTool());
      localToolRegistry.registerTool(createAskUserTool());
      localToolRegistry.registerTool(createViewImageTool());
      localToolRegistry.registerTool(createGenerateImageTool());
      localToolRegistry.registerTool(createAddTextToImageTool());

      // ToolLoader (definicje z `.pkm-assistant/tools/*.json`) SKASOWANY - rejestrował
      // narzędzia-wabiki, których execute ZAWSZE zwracał błąd „requires external MCP server".
      // Zewnętrzne narzędzia = ExternalMcpManager.
      const toolCount = localToolRegistry.tools?.size || 0;
      log.info('Plugin', `MCP system OK: ${toolCount} narzędzi zarejestrowanych`);

      // ServerManager - dynamic MCP server packages
      const localServerManager = new ServerManager(this.app, this, { komunikatorEnabled, obsidianAppEnabled });
      this.serverManager = localServerManager;
      await localServerManager.initialize();
      if (PkmAssistantPlugin._isStaleRun(this, run)) {
        disposeLocalMcpStartup();
        return;
      }
      localServerManager.syncBuiltInServersForAgent(this.agentManager?.getActiveAgent?.());

      // Built-in MCP servers follow the active agent's mcp_servers whitelist.
      if (this.agentManager) {
        this.agentManager.on((event: string, data: unknown) => {
          const renamed = data as { from?: string; to?: string } | null;
          if (event === 'agent:renamed' && renamed?.from && renamed.to) renameUnsentAgent(this.app, renamed.from, renamed.to);
          const lifecycleEvents = ['agent:switched', 'agents:loaded', 'agents:reloaded', 'agent:updated'];
          if (!lifecycleEvents.includes(event)) return;
          const activeAgent = this.agentManager?.getActiveAgent?.();
          // TS-boundary: payload zdarzenia AgentManagera jest `RuntimeDependency` (= `any`) u
          // źródła (modules/agents nie jest jeszcze w tej fali typowania) - duck-type do `.agent`.
          if (event === 'agent:updated' && (data as { agent?: string } | null)?.agent !== activeAgent?.name) return;
          this.serverManager?.syncBuiltInServersForAgent(activeAgent);
        });
      }

      // Prawdziwy klient MCP — zewnętrzne serwery (stdio/HTTP przez SDK).
      // Autostart serwerów z enabled+autostart; cichy fail (D-D) — błąd zewnętrznego serwera
      // nie może wywalić wbudowanego systemu MCP. closeAll() woła onunload (patrz niżej).
      //
      // Autostart NIE bramkuje `_ready` (wzór `vaultIndexer.initialize()` wyżej): sekwencyjne
      // czekanie tu na każdy serwer sprawia, że jeden, który przyjmuje transport i milczy,
      // trzyma czat i sidebar na spinnerze przez cały swój budżet.
      // Serwery dołączają, kiedy wstaną — do tego czasu ich narzędzi po prostu nie ma.
      try {
        // TS-boundary: `ExternalMcpPluginLike.env.settings.pkmAssistant` (modules/tools) nazywa
        // lokalnie pole `externalMcpServers`, którego `PkmAssistantSettings` (core) nie deklaruje
        // wprost (żyje pod jej otwartym indeksem `[key: string]: unknown`) - TS traktuje oba
        // kształty jako rozłączne, nie jako podtyp przez indeks.
        this.externalMcpManager = new ExternalMcpManager(this as ConstructorParameters<typeof ExternalMcpManager>[0], { isMobile: !!Platform?.isMobile });
        void this.externalMcpManager.autostart();
      } catch (e: unknown) {
        // TS-boundary: catch łapie cokolwiek zostało rzucone (nie zawsze `Error`) - duck-type
        // do `.message`, bez zmiany runtime (asercja, nie guard; `?.` zostaje jak było).
        log.warn('Plugin', 'External MCP autostart problem (ignorowane):', (e as { message?: string } | null)?.message);
      }
      if (!PkmAssistantPlugin._isStaleRun(this, run)) {
        localToolProviders = new ToolProviderRegistry(localToolRegistry, () => {
          const pkm = this.env?.settings?.pkmAssistant as { externalMcpServers?: ExternalMcpServerConfig[] } | undefined;
          return Array.isArray(pkm?.externalMcpServers) ? pkm.externalMcpServers.map(server => server.id) : [];
        }, Platform.isMobile);
        this.toolProviders = localToolProviders;
      }
    } catch (e: unknown) {
      log.error('Plugin', 'MCP system FAIL:', e);
    }
    if (PkmAssistantPlugin._isStaleRun(this, run)) {
      disposeLocalMcpStartup();
      return;
    }
    this.diagnosticStartupPhases?.mark('toolsMs');

    // Context menu: "Send to assistant" + "Inline comment"
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor, view) => {
        const selection = editor.getSelection();
        // Karta kanwy nie ma własnego pliku: o strefie No-Go decyduje wtedy otwarta kanwa.
        const note = view?.file ?? this.app.workspace.getActiveFile();
        if (selection && selection.trim().length > 0) {
          menu.addItem((item) => {
            item.setTitle(t('main.send_to_assistant'))
              .setIcon('message-square')
              .onClick(() => {
                const filePath = view?.file?.path || '';
                // TS-boundary: `SendToAgentPluginLike.agentManager._emit` (modules/shell,
                // lokalny kontrakt 1-argumentowy) jest węższy niż prawdziwy
                // `AgentManager._emit(event, data)` (modules/agents) - rozjazd kontraktu.
                new SendToAgentModal(this.app, this as unknown as ConstructorParameters<typeof SendToAgentModal>[1], selection, filePath, note).open();
              });
          });
          menu.addItem((item) => {
            item.setTitle(t('main.comment_to_assistant'))
              .setIcon('edit')
              .onClick(() => {
                const filePath = view?.file?.path || '';
                new InlineCommentModal(this.app, this, selection, filePath, note).open();
              });
          });
        }
      })
    );

    await this.show_release_notes_if_new_version(run);
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;

    // Crystal Soul: load custom theme overrides
    await this._loadCrystalSoulTheme(run);
    if (PkmAssistantPlugin._isStaleRun(this, run)) return;

    // Signal that plugin is fully initialized
    const diagnosticFinishedAt = performance.now();
    this.diagnosticStartupMs = Math.round(diagnosticFinishedAt - this.diagnosticStartedAt);
    this.diagnosticStartupPhases?.mark('finishMs', diagnosticFinishedAt);
    this._ready = true;
    if (this.toolProviders && !PkmAssistantPlugin._isStaleRun(this, run)) {
      const providers = this.toolProviders;
      // Expose only the stable contract, not registry internals or disposal methods.
      this.api = Object.freeze({ apiVersion: 1 as const,
        registerToolProvider: (provider: Parameters<PkmAssistantPublicApi['registerToolProvider']>[0]) =>
          providers.registerToolProvider(provider),
      });
      try { this.app.workspace.trigger('pkm-assistant:api-ready', this.api); }
      catch (error) { log.error('Plugin', 'api-ready listener error:', error); }
    }
    watchChatGptFirstSignIn(this.app, this as unknown as PluginApi);
    this.draftStartupTask?.start();
    for (const cb of this._readyCallbacks) {
      try { cb(); } catch (e) { log.error('Plugin', 'onReady callback error:', e); }
    }
    this._readyCallbacks = [];

    log.timing('Plugin', 'PEŁNA INICJALIZACJA', initStart);
    log.info('Plugin', `=== PKM Assistant v${this.manifest.version} GOTOWY ===`);

    // Show "ready" notification
    const agentCount = this.agentManager?.agents?.size || 0;
    const activeAgent = this.agentManager?.activeAgent;
    const elapsed = ((Date.now() - initStart) / 1000).toFixed(1);
    this.showCrystalNotice(
      t('main.ready', { time: elapsed, count: agentCount, plural: agentCount === 1 ? '' : 's', active: activeAgent?.name || '—' }),
      { type: 'success', timeout: 3000 }
    );
  }

  async runDeviceDiagnostics(): Promise<void> {
    if (this.diagnosticController) { new Notice(t('diagnostics.running')); return; }
    const controller = typeof AbortController === 'undefined' ? undefined : new AbortController();
    let consentModal: DiagnosticsConsentModal | undefined;
    let cancelWait: (() => void) | undefined;
    const run = { cancelled: false, abort: () => { run.cancelled = true; cancelWait?.(); controller?.abort(); consentModal?.close(); } };
    this.diagnosticController = run;
    try {
      const task = this.draftStartupTask;
      if (task?.hasStarted) {
        let timer: ReturnType<Window['setTimeout']> | undefined;
        try {
          await Promise.race([task.ready, new Promise<void>(resolve => {
            cancelWait = resolve;
            timer = hostWindow.setTimeout(resolve, DRAFT_DIAGNOSTIC_WAIT_MS);
          })]);
        } finally {
          if (timer !== undefined) hostWindow.clearTimeout(timer);
          cancelWait = undefined;
        }
      }
      if (run.cancelled) return;
      const settings = this.env?.settings ?? {};
      const pkm = settings.pkmAssistant;
      const chat = pkm?.chat;
      // Composition boundary: core's runtime registry deliberately knows only provider IDs.
      // buildRuntimeConfig installs ChatProviders; the model resolver uses the same boundary.
      const model = createModelForRole(this as unknown as ResolverPluginLike, 'main', null, null, true);
      const library = getModelsForRole(pkm as PkmModelSettings | undefined, 'main');
      const configured = library.find(entry => entry.isDefault) ?? library[0];
      const providerId = model?.providerId ?? configured?.platform ?? chat?.platform;
      const modelId = model?.modelId ?? configured?.model ?? (providerId ? chat?.models?.[providerId] : undefined);
      const providers = this.runtimeConfig.chat.providers as Record<string, ChatProvider>;
      const accounts = this.runtimeConfig.chat.accounts as Record<string, ProviderAccount> | undefined;
      const servers = this.externalMcpManager?.listServersForUi();
      const flags = {
        isMobile: Platform.isMobile, isPhone: Platform.isPhone, isTablet: Platform.isTablet,
        isAndroidApp: Platform.isAndroidApp, isIosApp: Platform.isIosApp, isDesktopApp: Platform.isDesktopApp,
      };
      // Raw engine identification only; all platform decisions use Platform above.
      const { userAgent } = navigator;
      const startup = this.diagnosticStartupPhases?.snapshot();
      const agentStartup = this.agentManager?.startupTimings;
      const drafts = this.draftStartup ?? { stage: 'not-started' };
      const draftError = localErrorFields(this.draftStartupError);
      const report = await runDeviceDiagnostics({
        adapter: this.app.vault.adapter, settings,
        platform: flags.isAndroidApp ? 'android' : flags.isIosApp ? 'ios' : flags.isMobile ? 'mobile' : 'desktop',
        facts: {
          'plugin.version': this.manifest.version, 'plugin.build': BUILD_MARKER, 'obsidian.apiVersion': apiVersion ?? null,
          ...flags, 'navigator.userAgent': userAgent, 'window.size': `${window.innerWidth}x${window.innerHeight}`,
          'vault.configDir': this.app.vault.configDir,
          'plugin.ready': this._ready, 'plugin.startupMs': this.diagnosticStartupMs,
          'startup.layoutWaitMs': startup?.layoutWaitMs, 'startup.runtimeMs': startup?.runtimeMs,
          'startup.secretsMs': startup?.secretsMs, 'startup.skinMs': startup?.skinMs,
          'startup.agentsMs': startup?.agentsMs,
          'startup.agents.loadMs': agentStartup?.loadMs,
          'startup.agents.memoryMs': agentStartup?.memoryMs,
          'startup.agents.memoryMaxMs': agentStartup?.memoryMaxMs,
          'startup.agents.memoryCount': agentStartup?.memoryCount,
          'startup.agents.memoryFailed': agentStartup?.memoryFailed,
          'startup.agents.resourcesMs': agentStartup?.resourcesMs,
          'startup.agents.skillsMs': agentStartup?.skillsMs,
          'startup.agents.subAgentsMs': agentStartup?.subAgentsMs,
          'startup.agents.templatesMs': agentStartup?.templatesMs,
          'startup.agents.artifactTypesMs': agentStartup?.artifactTypesMs,
          'startup.agents.komunikatorMs': agentStartup?.komunikatorMs,
          'startup.agents.vaultMapMs': agentStartup?.vaultMapMs,
          'startup.agents.playbooksMs': agentStartup?.playbooksMs,
          'startup.toolsMs': startup?.toolsMs,
          'startup.finishMs': startup?.finishMs,
          'agents.count': this.agentManager?.agents.size ?? null, 'tools.count': this.toolRegistry?.getAllTools().length ?? null,
          'mcp.providers.count': this.toolProviders?.list().length ?? 0,
          'mcp.providers.ids': this.toolProviders?.list().map(provider => provider.id) ?? [],
          'mcp.total': servers?.length ?? null, 'mcp.stdio': servers?.filter(server => server.transport === 'stdio').length ?? null,
          'mcp.http': servers?.filter(server => server.transport === 'http').length ?? null,
          'embedding.status': this.vaultIndexer?.getStatus().status ?? null,
          'drafts.available': !!this.vaultDraftRuntime,
          'drafts.stage': drafts.stage,
          'drafts.error.name': draftError.name,
          'drafts.error.code': draftError.code,
          'drafts.present': 'present' in drafts ? drafts.present : undefined,
          'drafts.recoveryIssues': 'recoveryIssues' in drafts ? drafts.recoveryIssues : undefined,
          'vault.markdownCount': this.app.vault.getMarkdownFiles().length,
          'model.default': providerId && modelId ? `${providerId}/${modelId}` : null,
          'model.useDeviceModels': pkm?.useDeviceModels === true,
          ...Object.fromEntries(Object.keys(providers).map(id => [
            `provider.${id}`, providers[id].info.needsAccount ? accounts?.[id]?.state() === 'available' : !!(chat?.apiKeys?.[id] || pkm?.secureStorage?.refs?.[`pkmAssistant.chat.apiKeys.${id}`]),
          ])),
        },
        capabilities: {
          structuredClone: typeof structuredClone === 'function', 'Array.prototype.at': typeof Array.prototype.at === 'function',
          'crypto.subtle': typeof crypto !== 'undefined' && !!crypto.subtle,
          ReadableStream: typeof ReadableStream !== 'undefined', TextDecoder: typeof TextDecoder !== 'undefined',
          AbortController: typeof AbortController !== 'undefined', visualViewport: !!window.visualViewport,
          MediaRecorder: typeof MediaRecorder !== 'undefined', 'navigator.mediaDevices': !!navigator.mediaDevices,
          'navigator.clipboard': !!navigator.clipboard, 'window.require': 'require' in window,
        },
        consent: async () => {
          if (run.cancelled) throw new Error('Diagnostics cancelled');
          consentModal = new DiagnosticsConsentModal(this.app, controller?.signal);
          consentModal.open();
          const decision = await consentModal.decision;
          if (decision === null || run.cancelled) {
            run.cancelled = true;
            throw new Error('Diagnostics cancelled');
          }
          return decision;
        },
        memoryFacts: async () => {
          if (run.cancelled) return {};
          const counts = await scanMemoryConflicts(this.app.vault.adapter);
          return {
            'memory.conflict.state': counts.state, 'memory.conflict.brain': counts.brain,
            'memory.conflict.sessions': counts.sessions, 'memory.conflict.costLog': counts.costLog,
            'memory.conflict.unreadable': counts.unreadable, 'memory.conflict.skipped': counts.skipped,
          };
        },
        connection: async () => {
          if (!controller || run.cancelled) return { status: 'skipped', reason: 'no_abort_controller' };
          const provider = providerId ? providers[providerId] : undefined;
          if (!provider || !modelId) return { status: 'skipped', reason: 'no_model' };
          if (provider.info.needsApiKey && !chat?.apiKeys?.[provider.info.id]) return { status: 'skipped', reason: 'no_key' };
          const account = provider.info.needsAccount ? accounts?.[provider.info.id] : undefined;
          if (provider.info.needsAccount && account?.state() !== 'available') return { status: 'skipped', reason: 'signed_out' };
          return probeConnection(provider, {
            modelId, apiKey: chat?.apiKeys?.[provider.info.id], endpoint: chat?.hosts?.[provider.info.id], log,
          }, account?.connect().transport ?? this.runtimeConfig.chat.transport, controller.signal);
        },
      });
      if (!run.cancelled) showDiagnosticReport(this.app, report);
    } catch {
      if (run.cancelled) return;
      // Adapter errors can contain full system paths; keep notices/logs fixed and local.
      log.error('Diagnostics', 'Could not save device diagnostics');
      if (!run.cancelled) new Notice(t('diagnostics.failed'));
    } finally { this.diagnosticController = null; }
  }

  registerObsidianAppTool(toolRegistry: ToolRegistry): boolean {
    const obsidianAppEnabled = isObsidianAppEnabled(this.settings);
    if (obsidianAppEnabled) {
      const renderCheck = this.settings.pkmAssistant?.obsidianAppRenderCheck === true ? 'enabled' : 'disabled';
      const workspacePort = createWorkspacePort(
        this.app, (value): value is Obsidian.TFile => value instanceof Obsidian.TFile,
        renderCheck === 'enabled' ? { renderCheck } : {},
      );
      this.register(() => workspacePort.dispose?.());
      // desktop-only capture port: `electron` zostaje w `external` buildu (build_kontrakt.test.ts), wynik walidowany jako unknown w modules/obsidian-app
      toolRegistry.registerTool(createObsidianAppTool(workspacePort, Platform.isMobile ? null : createCapturePort(() => {
        return require('electron');
      }), { isMobile: Platform.isMobile, renderCheck }));
    }
    return obsidianAppEnabled;
  }

  /** Probe only on the blocking path. The scan starts at _ready, before admission. */
  async initializeVaultDraftRuntime(toolRegistry: ToolRegistry, run?: StartupRunToken): Promise<DraftStartupTask> {
    this.draftStartup = { stage: 'registry' };
    this.draftStartupError = undefined;
    const mobile = Platform.isMobile;
    let scan: (() => Promise<void>) | undefined;
    const previous = this.draftStartupTask;
    const task = new DraftStartupTask(async () => { await scan?.(); }, previous);
    const failed = (error: unknown) => {
      if (task.closed) return;
      this.draftStartupError = error;
      log.error('VaultDrafts', 'Draft runtime unavailable:', error);
      if (!mobile) new Notice(t('subagent.draft.unavailable'), 10000);
    };
    let prepared = false;
    let registrationFailed = false;
    try {
      if (!this.subTaskRegistry) throw new Error('Draft runtime requires the sub-task registry');
      const registry = this.subTaskRegistry;
      this.draftStartup = { stage: 'ports' };
      const ports: ReturnType<typeof mobileDraftPorts> = mobile ? mobileDraftPorts(this.app, task) : desktopDraftPorts(this.app);
      // Commit ownership only after capability validation. A failed preparation
      // keeps the working runtime (F2f); a replacement closes every old writer.
      previous?.dispose();
      this.vaultDraftRuntime?.dispose();
      this.vaultDraftRuntime = undefined;
      this.draftStartupTask = task;
      this.draftStartup = { stage: 'presence' };
      // On replacement even the probe waits for the previous namespace owner.
      const present = !previous && ports.storagePresent ? await task.io(ports.storagePresent) : undefined;
      if (PkmAssistantPlugin._isStaleRun(this, run)) {
        task.dispose();
        if (this.draftStartupTask === task) this.draftStartupTask = undefined;
        return task;
      }
      task.check();
      prepared = true;
      scan = async () => {
        try {
          const runtime = await initializeVaultDrafts({ ...ports, registry, lifetime: task,
            ...(present !== undefined ? { storagePresent: async () => present } : {}),
            onProgress: progress => { if (!task.closed && !registrationFailed) this.draftStartup = progress; },
          });
          if (task.closed || PkmAssistantPlugin._isStaleRun(this, run)) { runtime.dispose(); return; }
          this.vaultDraftRuntime = runtime;
          if (runtime.issues.length) {
            log.warn('VaultDrafts', 'Recovery issues:', runtime.issues);
            new Notice(t('chat.subdraft.recovery_error', { count: runtime.issues.length }), 10000);
          }
          if (!registrationFailed) this.draftStartup = { stage: 'ready', present: runtime.present, recoveryIssues: runtime.issues.length };
        } catch (error) {
          if (!registrationFailed) failed(error);
          if (!task.closed && !this.vaultDraftRuntime) toolRegistry.unregisterTool('subagent_changes');
        }
      };
    } catch (error) { failed(error); }
    if (task.closed || PkmAssistantPlugin._isStaleRun(this, run)) {
      task.dispose();
      if (this.draftStartupTask === task) this.draftStartupTask = undefined;
      return task;
    }
    // A capability failure did not acquire ownership. Keep the old runtime/gate.
    if (this.draftStartupTask !== task) {
      if (previous) task.dispose();
      else this.draftStartupTask = task;
    }
    const gate = this.draftStartupTask!;
    // Definitions are available at boot; their executors share the same admission gate.
    const review = () => {
      if (!this.vaultDraftRuntime) throw new Error('Draft runtime unavailable');
      return this.vaultDraftRuntime.review;
    };
    const currentDrafts = () => this.vaultDraftRuntime?.drafts ?? { kind: 'unavailable' as const };
    const delegationDeps: NonNullable<Parameters<typeof createDelegateTool>[1]> = {
      makeRunner: plugin => new SubAgentRunner({ toolRegistry: plugin.toolRegistry, app: this.app, plugin, drafts: currentDrafts(), isMobile: mobile, mobileEnvironment: this.mobileEnvironment }) as unknown as ReturnType<NonNullable<NonNullable<Parameters<typeof createDelegateTool>[1]>['makeRunner']>>,
      get drafts() { return currentDrafts(); },
      isMobile: mobile,
    };
    try {
      if (prepared || this.vaultDraftRuntime) toolRegistry.registerTool(createSubagentChangesTool({
        list: async (...args) => {
          await gate.ready;
          return gate.closed ? { kind: 'denied' } : review().list(...args);
        },
        decide: async (...args) => {
          await gate.ready;
          return gate.closed ? { kind: 'denied' } : review().decide(...args);
        },
      }));
      for (const tool of [createDelegateTool(this.app, delegationDeps), createSubAgentTool(this.app, delegationDeps)]) {
        const execute: import('../modules/tools/index.js').ToolDefinition['execute'] = tool.execute.bind(tool);
        toolRegistry.registerTool({ ...tool, execute: async (...args: Parameters<typeof execute>) => {
          await gate.ready;
          if (gate.closed) return { success: false, error: t('mcp.delegate.share.cancelled') };
          return execute(...args);
        } });
      }
    } catch (error) {
      registrationFailed = true;
      this.draftStartup = { stage: 'register' };
      this.draftStartupError = error;
      throw error;
    } finally {
      // No scan for failed capability/probe. A ready instance also starts replacements.
      if (!prepared || this._ready) task.start();
    }
    return task;
  }

  requestMasterPassword(): Promise<string | null> {
    return MasterPasswordModal.request(this.app, { title: 'Unlock API keys', description: 'Enter your master password to unlock encrypted API keys.', confirm: false, submitLabel: 'Unlock' });
  }

  async _unlockSecureStorageAtStartup(run?: StartupRunToken) {
    const settings = this.env?.settings;
    const secureStorage = settings?.pkmAssistant?.secureStorage;
    if (!settings || !secureStorage?.enabled) return null;

    if (this.secretsStorage.backend === 'unavailable') {
      log.warn('Plugin', 'Secure storage unavailable: Web Crypto API missing.');
      new Notice('Secure storage unavailable. API keys stay locked.', 10000);
      return null;
    }

    // TS-boundary: `SecureStorageSlice` żyje dwa razy z tą samą nazwą - `core/runtime/
    // contracts.ts` (`encrypted: Record<string, unknown>`) i `core/security/SecretsStorage.ts`
    // (`encrypted: Record<string, EncryptedSecret>`) - dwa lokalne kontrakty tego samego worka.
    const targetSettings = (this.env?.settingsStore?.raw ?? settings) as Parameters<SecretsStorage['hydrateSettings']>[0];
    const refs = secureStorage.refs || {};
    if (Object.keys(refs).length === 0) {
      return this.secretsStorage.hydrateSettings(targetSettings);
    }

    const password = await MasterPasswordModal.request(this.app, {
      title: 'Unlock API keys',
      description: 'Enter your master password to unlock encrypted API keys for this session. Esc keeps the plugin running without API keys.',
      confirm: false,
      submitLabel: 'Unlock',
    });
    if (PkmAssistantPlugin._isStaleRun(this, run)) return null;

    if (!password) {
      log.warn('Plugin', 'Secure storage not unlocked on startup. API keys stay unavailable until manual unlock.');
      // „API keys" to skrótowiec, „Settings" to nazwa zakładki Obsidiana — sentence-case
      // zrobiłby z nich „api keys"/„settings", co czyta się jak literówka.
      new Notice('Secure storage locked. API keys unavailable until unlock in Settings.', 10000);
      const status = await this.secretsStorage.hydrateSettings(targetSettings);
      if (PkmAssistantPlugin._isStaleRun(this, run)) return null;
      if (status?.missing?.length) {
        log.warn('Plugin', `Secure storage hydrate incomplete: ${status.missing.length} key(s) unavailable.`);
      }
      return status;
    }

    const unlocked = await this.secretsStorage.unlockForSettings(password, targetSettings);
    if (PkmAssistantPlugin._isStaleRun(this, run)) return null;
    if (!unlocked.ok) {
      if (unlocked.reason === 'error') {
        // TS-boundary: patrz komentarz katalogowy przy catch-blokach wyżej (duck-type `.message`).
        log.warn('Plugin', 'Secure storage unlock failed:', (unlocked.error as { message?: string } | null)?.message || unlocked.error);
        new Notice('Secure storage unlock failed. API keys stay locked.', 10000);
      } else {
        if (unlocked.status.missing.length) {
          log.warn('Plugin', `Secure storage hydrate incomplete: ${unlocked.status.missing.length} key(s) unavailable.`);
        }
        new Notice(t('settings.secure_storage_decrypt_failed'), 10000);
      }
      return unlocked.status;
    }

    if (unlocked.status.missing.length) {
      log.warn('Plugin', `Secure storage hydrate incomplete: ${unlocked.status.missing.length} key(s) unavailable.`);
    }
    if (unlocked.verifierCreated && typeof this.env?.settingsStore?.save === 'function') {
      try {
        await this.env.settingsStore.save();
      } catch (error: unknown) {
        log.warn('Plugin', 'Failed to persist secure storage verifier:', (error as { message?: string } | null)?.message || error);
      }
    }
    return unlocked.status;
  }

  /**
   * Crystal Soul: Load custom theme CSS from .pkm-assistant/theme.css
   * This file can be edited by user or written by agents via vault_write.
   * It overrides Crystal Soul --cs-* variables.
   */
  async _loadCrystalSoulTheme(run?: StartupRunToken) {
    const THEME_PATH = '.pkm-assistant/theme.css';
    try {
      const exists = await this.app.vault.adapter.exists(THEME_PATH);
      if (!exists || PkmAssistantPlugin._isStaleRun(this, run)) return;

      const css = await this.app.vault.adapter.read(THEME_PATH);
      if (!css.trim() || PkmAssistantPlugin._isStaleRun(this, run)) return;

      if (this._crystalSoulSheet) {
        if (PkmAssistantPlugin._isStaleRun(this, run)) return;
        this._crystalSoulSheet.replaceSync(css);
      } else {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        if (PkmAssistantPlugin._isStaleRun(this, run)) return;
        this._crystalSoulSheet = sheet;
        // Przez `adoptSheet` — `onunload` zdejmuje arkusz zamiast zostawiać
        // motyw usera nad wyłączonym pluginem aż do restartu Obsidiana.
        adoptSheet(sheet);
      }
      log.info('Plugin', 'Crystal Soul custom theme loaded');
    } catch (e: unknown) {
      log.warn('Plugin', 'Crystal Soul theme load failed:', e);
    }
  }

  /**
   * Crystal Soul: Generate default theme.css template
   */
  async generateCrystalSoulTemplate() {
    const THEME_PATH = '.pkm-assistant/theme.css';
    const template = `/* Crystal Soul — Theme Customization
 * ${t('theme.comment')}
 */

.theme-dark, .theme-light {
  /* ${t('theme.accent')} */
  /* --cs-shard-color: var(--interactive-accent); */

  /* ${t('theme.diamond')} */
  /* --cs-diamond-size: 5px; */

  /* ${t('theme.border')} */
  /* --cs-border-accent-width: 3px; */

  /* ${t('theme.animation')} */
  /* --cs-breathing-duration: 3s; */

  /* ${t('theme.agent_colors')} */
  /* --cs-agent-amber-h: 37; --cs-agent-amber-s: 77%; --cs-agent-amber-l: 49%; */
  /* --cs-agent-aqua-h: 131; --cs-agent-aqua-s: 21%; --cs-agent-aqua-l: 51%; */
  /* --cs-agent-purple-h: 330; --cs-agent-purple-s: 29%; --cs-agent-purple-l: 46%; */
  /* --cs-agent-blue-h: 182; --cs-agent-blue-s: 33%; --cs-agent-blue-l: 40%; */
}
`;
    await this.app.vault.adapter.write(THEME_PATH, template);
    log.info('Plugin', 'Crystal Soul template wygenerowany');
    return THEME_PATH;
  }

  /**
   * Initialize ribbon icons with default visibility.
   */

  get ribbonIcons(): Record<string, RibbonIconDef> {
    return {
      chat: {
        iconName: "pkm-icon",
        // Przez i18n, jak bliźniacze `agents` niżej — nie twardy angielski napis.
        description: t('main.ribbon_chat'),
        callback: () => { void this.openChatView(); }
      },
      agents: {
        iconName: "users",
        description: t('main.agent_sidebar'),
        callback: () => { void openAgentSidebar(this as unknown as Parameters<typeof openAgentSidebar>[0]); }
      }
    }
  }

  async openChatView() {
    try {
      const workspace = this.app.workspace;
      const existing = workspace.getLeavesOfType(CHAT_VIEW_TYPE)[0];
      const leaf = existing ?? workspace.getRightLeaf(false) ?? workspace.getLeaf('tab');
      if (workspace.rightSplit.collapsed) workspace.rightSplit.toggle();
      if (!existing) await leaf.setViewState({ type: CHAT_VIEW_TYPE, active: true });
      if (this.env?.state === 'disposed') return;
      await workspace.revealLeaf(leaf);
    } catch (error) {
      log.error('Chat', 'Could not open chat:', error);
      new Notice(t('chat.open_failed'));
    }
  }

  /**
   * Czat, który dostanie komentarz z notatki; `null` = nie ma go albo dopiero się wczytuje. Do odtworzenia zakładek na
   * wierzchu stoi domyślny agent, a nie ten, do którego komentarz pójdzie.
   */
  commentChat(): ChatViewLike | null {
    const view = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)[0]?.view as ChatViewLike | undefined;
    return view?.input_area && typeof view.sendPluginMessage === 'function' && view._tabsRestored?.() !== false ? view : null;
  }

  /** Agent tej rozmowy; `undefined` = czat jeszcze nie stoi, więc nie wiadomo. */
  commentRecipient() {
    const chat = this.commentChat();
    return chat ? conversationAgent(chat) : undefined;
  }

  /**
   * Send inline comment to active chat view.
   * Opens chat if not open, then sends a formatted message for the agent to edit the file.
   * The input draft, attachments and mentions stay where they are.
   *
   * @returns `true` = rozmowa wzięła komentarz; `false` = nie poszedł i użytkownik wie dlaczego
   */
  async sendInlineComment(filePath: string, selectedText: string, comment: string, note: SelectionNote | null = { path: filePath }): Promise<boolean> {
    await this.openChatView();
    if (this.env?.state === 'disposed') return false;
    // Ten jednorazowy budzik nie może być GOŁYM setTimeout — wyłączenie pluginu w oknie 300 ms
    // strzelałoby na zdemontowanym egzemplarzu. registerInterval przyjmuje uchwyt obu rodzajów
    // (clearInterval kasuje w JS też uchwyty setTimeout). `commentChat` chroni drugą krawędź tego
    // samego wyścigu: widok czatu jeszcze się buduje (plugin nie jest `_ready`) albo odtwarza zakładki.
    return new Promise(resolve => { this.registerInterval(window.setTimeout(() => {
      const chatView = this.commentChat();
      if (!chatView) {
        log.warn('Main', 'sendInlineComment: widok czatu jeszcze nie gotowy, komentarz zostaje w oknie');
        new Notice(t('chat.comment_not_ready'), 8000);
        return resolve(false);
      }
      // Ostatnia chwila przed wysłaniem i już wiadomo, czyja rozmowa to dostanie.
      if (refuseNoGoNote(note, [conversationAgent(chatView)])) return resolve(false);
      const msg = [
        t('main.inline_comment'),
        t('main.file', { file: filePath }),
        t('main.fragment'),
        '```',
        selectedText,
        '```',
        t('main.what_to_change', { comment })
      ].join('\n');
      // Wiadomość składa KOD z fragmentu notatki — user dopisał tylko komentarz, więc
      // przywileje człowieka (rejestr adresów, markery `@@skill:`, komendy `/`) nie należą się
      // treści zaznaczenia. Patrz core/security/messageOrigin.ts.
      // Odmowę (usunięty agent, trwająca archiwizacja) ogłasza sam czat, a obietnica wysyłki trwa do końca odpowiedzi.
      const accepted = chatView.acceptsPluginMessage?.() !== false;
      void chatView.sendPluginMessage(msg, MACHINE_MESSAGE_META);
      resolve(accepted);
    }, 300)); });
  }

  /**
   * Pokaż „co nowego" po podbiciu wersji pluginu — czysto lokalne, bez sieci.
   *
   * Plugin nie ma mechanizmu aktualizującego: katalog społeczności takich mechanizmów zabrania,
   * a sprawdzanie wersji przez `api.github.com` i tak byłoby zbędne — katalog i BRAT aktualizują
   * same. Ta metoda tylko czyta lokalnie zapisaną wersję i pokazuje notatki wydania, bez żadnego
   * ruchu sieciowego.
   */
  async show_release_notes_if_new_version(run?: StartupRunToken) {
    if (await this.isNewPluginVersion(this.manifest.version)) {
      if (PkmAssistantPlugin._isStaleRun(this, run)) return;
      log.debug('Main', "opening release notes modal");
      try {
        void ReleaseNotesView.openForVersion(this.app.workspace, this.manifest.version);
      } catch (e) {
        log.error('Main', 'Failed to open ReleaseNotesView', e);
      }
      await this.setLastKnownVersion(this.manifest.version);
    }
  }

  /**
   * Bridge: sync user's embed model preference to new embeddings collection.
   * The settings tab saves to env.settings.pkmAssistant.embedding[adapter].model_key
   * but the embedding registry keeps EmbeddingModel items instead.
   * If provider changed (e.g. transformers → ollama), creates a new model item.
   */
  /**
   * Wymuszony wybór dostawcy embeddingu: brak default providera, user musi wybrać explicit.
   * Plugin start: jeśli `embed_model.adapter` pusty → notice "Embedding niedostępny →
   * Settings → Embedding". NIE auto-detect z env vars (eksplicytna decyzja userowska).
   */
  _checkEmbeddingProviderConfigured() {
    // VaultIndexer.initialize disables the semantic index on every mobile device.
    if (Platform.isMobile) return;
    try {
      const provider = this.env?.settings?.pkmAssistant?.embedding?.provider;
      if (!provider) {
        log.info('Plugin', 'Embedding provider niewybrany — pokazuję notice.');
        new Notice(t('settings.embedding_unavailable_notice'), 12000);
      }
    } catch (e: unknown) {
      // TS-boundary: patrz komentarz katalogowy przy catch-blokach wyżej (duck-type `.message`).
      log.debug('Plugin', 'embedding provider check error (env not ready):', (e as { message?: string } | null)?.message || e);
    }
  }

  get commands() {
    return {
      ...super.commands,
      // Nazwy komend NIE zawierają nazwy pluginu — Obsidian dokleja "PKM Assistant: "
      // sam w palecie komend (https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines).
      random_connection: {
        id: "pkm-random-connection",
        name: t('command.random_note'),
        callback: async () => {
          await this.open_random_connection();
        }
      },
      open_chat: {
        id: "pkm-open-chat",
        name: t('command.open_chat'),
        callback: () => {
          void this.openChatView();
        }
      },
      open_agents: {
        id: "pkm-open-agents",
        name: t('command.open_agents'),
        callback: () => {
          void openAgentSidebar(this as unknown as Parameters<typeof openAgentSidebar>[0]);
        }
      },
      pkm_selftest: {
        id: "pkm-selftest",
        name: t('command.selftest'),
        callback: async () => { await this.run_self_test(); }
      },
      generate_artifacts_base: {
        id: "generate-artifacts-base",
        name: t('command.artifacts_base'),
        callback: async () => { await this.generate_artifacts_base(); }
      },
    };
  }

  /**
   * Wygeneruj plik `.base` (Obsidian Bases) z dwoma widokami artefaktów
   * („Wszystkie" + „Otwarte") w folderze artefaktów. NIE nadpisuje istniejącego pliku —
   * user mógł go sobie dostosować w GUI Bases.
   *
   * Sesje są poza zasięgiem: ich archiwum żyje w ukrytym `.pkm-assistant/`, którego
   * Obsidian nie indeksuje, więc Bases go nie widzi.
   */
  async generate_artifacts_base() {
    const folder = this.env?.settings?.pkmAssistant?.artifactsFolder || DEFAULT_ARTIFACTS_FOLDER;
    const path = buildArtifactsBasePath(folder);
    try {
      if (this.app.vault.getAbstractFileByPath?.(path)) {
        new Notice(t('artifact.base.exists', { path }), 8000);
        return;
      }
      const dir = path.slice(0, path.lastIndexOf('/'));
      let acc = '';
      for (const part of dir.split('/')) {
        acc = acc ? `${acc}/${part}` : part;
        if (this.app.vault.getAbstractFileByPath?.(acc)) continue;
        try { await this.app.vault.createFolder(acc); } catch { /* wyścig / już istnieje */ }
      }
      // Typy załadowane w bibliotece zasilają dodatkowe literały „domknięty" widoku „Otwarte"
      // (typ własny usera może nazwać swój ostatni status inaczej niż `zamkniety`/`closed`).
      const loadedTypes = this.agentManager?.artifactTypeLoader?.getAllTypes?.() || [];
      await this.app.vault.create(path, buildArtifactsBaseContent(folder, loadedTypes));
      log.info('Plugin', `Widok Bases artefaktów wygenerowany: ${path}`);
      new Notice(t('artifact.base.created', { path }), 8000);
    } catch (e: unknown) {
      log.error('Plugin', 'Generowanie widoku Bases nie powiodło się:', e);
      // TS-boundary: patrz komentarz katalogowy przy catch-blokach wyżej (duck-type `.message`).
      new Notice(t('artifact.base.failed', { error: (e as { message?: string } | null)?.message || String(e) }), 8000);
    }
  }

  /**
   * Run the "PKM Assistant: Self-test" diagnostic — READ-ONLY snapshot of plugin
   * health written to .pkm-assistant/logs/selftest-<stamp>.md (+ Notice summary).
   */
  async run_self_test() {
    try {
      const { buildSelfTestReport, formatSelfTestReport } = await import('../core/selftest.js');
      // TS-boundary: `SelfTestPlugin` (core/selftest) ma DWIE rozbieżności z prawdziwym pluginem:
      // (1) `settings.pkmAssistant.modelLibrary: { main?: ModelEntry[] }` (lokalny) węższy niż
      // prawdziwy `PkmAssistantSettings.modelLibrary: unknown` (core/runtime/contracts);
      // (2) `agentManager.getMemoryForAgent?: (agent: AgentLike) => ...` (param `{name?: string}`)
      // węższy niż prawdziwy `AgentManager.getMemoryForAgent(agent: Agent | string | null | undefined)`.
      const report = await buildSelfTestReport(this as unknown as Parameters<typeof buildSelfTestReport>[0], {
        // TS-boundary: `countDocs` (modules/embedding) bierze `AnyOrama | null | undefined`;
        // `SelfTestDeps.countDocs` (core, node-safe - nie zna `AnyOrama`) chce `(db: unknown)`.
        countDocs: countDocs as unknown as SelfTestDeps['countDocs'],
        isMobile: !!Platform?.isMobile,
        fileLogActive: log.fileSinkActive,
      });
      const md = formatSelfTestReport(report);

      const now = new Date();
      const p2 = (n: number) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}_${p2(now.getHours())}-${p2(now.getMinutes())}`;
      const dir = '.pkm-assistant/logs';
      const path = `${dir}/selftest-${stamp}.md`;
      try { if (!(await this.app.vault.adapter.exists(dir))) await this.app.vault.adapter.mkdir(dir); } catch { /* wyścig / już istnieje — jak w generate_artifacts_base wyżej */ }
      await this.app.vault.adapter.write(path, md);

      const { ok, warn, error } = report.summary;
      log.info('Plugin', `Self-test: ${ok} OK, ${warn} warn, ${error} error → ${path}`);
      new Notice(t('selftest.notice_done', { ok, warn, errors: error, path }), 8000);
    } catch (e: unknown) {
      log.error('Plugin', 'Self-test failed:', e);
      // TS-boundary: patrz komentarz katalogowy przy catch-blokach wyżej (duck-type `.message`).
      new Notice(t('selftest.notice_fail', { error: (e as { message?: string } | null)?.message || String(e) }), 8000);
    }
  }

  show_release_notes() {
    return void ReleaseNotesView.openForVersion(this.app.workspace, this.manifest.version);
  }

  async open_random_connection() {
    // Panel podobieństw wycofany razem ze starym frameworkiem bazowym.
    // Restore w v3.0 z Orama scoring jeśli wymagane.
    new Notice(t('settings.connections_retired_notice'));
  }

  // TS-boundary: ZASTANE - podajemy PLUGIN tam, gdzie sygnatura chce AppLike; runtime ratuje
  // `resolveApp` (core/utils/obsidianNav.ts:34-39), który przyjmuje też `{ app: AppLike }`.
  // Naprawa = sygnatura `openNote` w core (poza zakresem tej fali - composition root jej nie zmienia).
  async openNote(target_path: string, event: unknown = null) { await openNote(this as unknown as AppLike, target_path, event); }

  /** Profil agenta w panelu agentów; woła go menu rozmowy, bo czat nie importuje `modules/shell`. */
  async openAgentProfile(agentName: string) { await openAgentProfile(this as unknown as Parameters<typeof openAgentProfile>[0], agentName); }

  /** Okno logowania; woła je kafelek w rozmowie, z tego samego powodu co wyżej. */
  openChatGptSignIn() { openChatGptSignIn(this.app, this as unknown as PluginApi); }

}
