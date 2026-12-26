import type { ParentConversationContext } from '../sub-agents/index.js';
import type { ModelRef } from '../models/index.js';
import { disabledScreenshotResult } from './ObsidianAppTool.js';
import { log } from '../../core/utils/Logger.js';
// `toolResultStatus` = jedna reguła „co jest porażką narzędzia" (klient, czat, suby).
import { AccessGuard, maskSensitiveData, normalizeAutonomy, sanitizePath, toolResultStatus, getAgentSafeName, SessionWriteConsent, configuredChatSecrets } from '../../core/index.js';
import { t, tm } from '../../core/i18n/index.js';
// Kanoniczny parser tool_calls żyje w modules/agent-loop. MCPClient tylko deleguje.
import { parseToolCalls as parseToolCallsCanonical } from '../agent-loop/index.js';
// Wsteczna kompatybilność nazw narzędzi - stare nazwy retrieval → search,
// stare prymitywy plikowe (vault_read/write/list/delete/create_folder + memory_read/*) → read/list/write/...
import { resolveToolAlias } from './toolAliases.js';
import { isHiddenVaultPath } from './vault_adapter_io.js';
import { isAllowedWritePath, validateVaultPath } from './vault_path_validator.js';
// Nazwa pliku notatki w modalu zgody liczona TA SAMA funkcja,
// ktora liczy ja `MemorySaveTool` przy zapisie - zero drugiej, rozjezdzajacej sie kopii.
import { memorySaveTarget } from './memorySaveTarget.js';
// Jeden filtr znaczników `_invocation*` dla wysyłki i dla podglądu w approvalu.
import { ExternalMcpManager } from './ExternalMcpManager.js';
import { isRuntimeSequence } from '../sub-agents/index.js';
import type { RuntimeSequence, SubRunContext, SubTaskRegistry } from '../sub-agents/index.js';
import { isOwnChildQuestionReply } from './subAgentQuestionReply.js';
import type { PermissionDecision, PermissionedAgent, ScopeFolders } from '../../core/index.js';
import type { ToolDefinition, BuiltinToolExecutionContext } from './ToolRegistry.js';
import { prepareSubToolExecution, isVaultContentWriter } from './subToolExecution.js';
import type { VaultExecution, HostPlugin } from './subToolExecution.js';
import { DraftError } from '../vault-drafts/index.js';
import type { DraftPreview } from '../vault-drafts/index.js';
import { draftReviewContext } from './draftReviewApproval.js';
import { ReadBeforeWriteMemory, OwnWriteTrail, vaultContentVersion, normalizeWriteMode } from './readBeforeWrite.js';
import type { ReadSnapshot } from './readBeforeWrite.js';
import type { ModelResponse, ParsedToolCall } from '../agent-loop/index.js';
import type { App } from 'obsidian';

/** Złapany błąd - `catch` daje `unknown`, a kod czyta z niego tylko `.message`. */
type ErrLike = { message?: string };

/** Jawny błąd odmowy użytkownika (krok 6 / 6b) - nigdy nie połykany jako błąd odczytu diffa. */
class UserDeniedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UserDeniedError';
    }
}

/** Uchwyt pliku z Vault API - klient tylko przekazuje go dalej do `vault.read`. */
type VaultFileHandle = object;

/**
 * Argumenty wywołania narzędzia widziane PRZEZ KLIENTA. Wypisane są wyłącznie pola, które ten
 * plik faktycznie czyta (targetPath do approvalu, tryb zapisu do diffa); resztę niesie index
 * signature, bo worek pochodzi od modelu i każde narzędzie ma własny schemat.
 */
export interface ToolCallArgs {
    path?: string;
    folder?: string;
    file?: string;
    targetPath?: string;
    name?: string;
    fact?: string;
    filename?: string;
    content?: string;
    type?: string;
    section?: string;
    to?: string;
    to_agent?: string;
    subject?: string;
    query?: string;
    url?: string;
    prompt?: string;
    size?: string;
    task?: string;
    aspect?: string;
    mode?: string;
    action?: string;
    old_text?: string;
    new_text?: string;
    [extra: string]: unknown;
}

/** Obsidianowe API w zakresie, w jakim dotyka go klient (podgląd diffa przed zapisem). */
export interface MCPClientApp {
    vault: {
        getAbstractFileByPath(path: string): VaultFileHandle | null;
        read(file: VaultFileHandle): Promise<string>;
        adapter?: {
            exists?(path: string): Promise<boolean>;
            read(path: string): Promise<string>;
        };
    };
}

/** Rejestr narzędzi w zakresie, w jakim dotyka go klient. */
export interface MCPToolRegistryLike {
    getTool(name: string): ClientTool | null;
    getToolDefinitions(): unknown[];
    getAllToolNames?(): string[];
    getBuiltinServerForTool?(name: string): string | null;
    /**
     * Oś narzędziowa agenta (disabled_tools + opt-in `mcp_servers[]`). Ta sama metoda liczy
     * listę WIDOCZNYCH narzędzi (`ToolRegistry.filterByAgent`) i bramkuje WYKONANIE tutaj.
     * Opcjonalna, bo testy i harness podstawiają częściowe atrapy rejestru - prawdziwy
     * `ToolRegistry` zawsze ją ma.
     */
    checkToolAxis?(
        agent: unknown,
        toolName: string,
    ): { allowed: boolean; reason?: string; serverName?: string };
}

/**
 * Narzędzie widziane przez KLIENTA - minimum, którego dotyka ten plik. Świadomie NIE jest to
 * `ToolDefinition` z rejestru: `inputSchema` klienta nie interesuje, `execute` dostaje tu jeszcze
 * `app` i `plugin` (DI z runtime'u), a fabryki mogą dołożyć `contextExtractor`.
 * `ToolDefinition` pasuje do tego kształtu strukturalnie.
 */
export interface ClientTool {
    name: string;
    description: string;
    execute(args: Record<string, unknown>, app?: unknown, plugin?: unknown, context?: BuiltinToolExecutionContext): Promise<unknown>;
    serverName?: string;
    source?: string;
    executeProvider?: ToolDefinition['executeProvider'];
    contextExtractor?: (
        args: ToolCallArgs,
        ctx: { agentName: string | null; plugin: HostPlugin },
    ) => { targetPath?: string; approvalContext?: Record<string, unknown> } | null | undefined;
    [extra: string]: unknown;
}

/**
 * Kontekst wywołania wyciągnięty z argumentów: co realnie jest celem akcji + co pokazać
 * w oknie zgody. Dwa pola opisują KANONIZACJĘ ścieżki (patrz `_canonicalizeToolContext`).
 */
interface ToolContext {
    /** Cel akcji: ścieżka vaultowa (już kanoniczna) albo - dla akcji nie-vaultowych - zapytanie/adresat/prompt. */
    targetPath: string;
    approvalContext: Record<string, unknown>;
    /** Ścieżki nie da się sprowadzić do formy kanonicznej → odmowa fail-closed, bez pytania usera. */
    invalidPath?: boolean;
    /** Pole argumentów, z którego wzięto ścieżkę - wołacz podmienia w nim wartość na kanoniczną. */
    canonicalPathField?: 'path' | 'folder' | 'file' | 'targetPath' | 'output_path' | 'where.path' | 'where.folder';
}

/** Plugin widziany przez klienta - same bramki bezpieczeństwa i rejestry, nic więcej. */
export interface MCPClientPlugin {
    subTaskRegistry?: Pick<SubTaskRegistry, 'getDelegationAncestors' | 'getThread' | 'getTask' | 'getQuestionState'> | null;
    env?: { settings?: { pkmAssistant?: { chat?: { apiKeys?: Record<string, unknown> } } } };
    permissionSystem: {
        checkPermission(
            agent: PermissionedAgent,
            action: string,
            targetPath?: string | null,
            opts?: { autonomy?: string | null; scopeFolders?: ScopeFolders | null },
        ): PermissionDecision;
        requiresApproval(
            action: string,
            targetPath: string | null | undefined,
            toolName?: string | null,
            agent?: PermissionedAgent | null,
            autonomy?: string | null,
            riskContext?: { operationMode?: string | null; isExternalTool?: boolean },
        ): boolean;
    };
    approvalManager: {
        // `agentName` bywa `null` (wywołanie bez aktywnego agenta) - core deklaruje `string`,
        // ale to jest realny kształt tego, co ten klient wysyła. `result` jest tu `string`,
        // a nie unią `ApprovalOutcome` z core: klient tylko porównuje go z literałami, a luźniejszy
        // typ przyjmuje zarówno prawdziwego `ApprovalManagera`, jak i atrapy z testów.
        requestApproval(action: Record<string, unknown> & { type: string; agentName: string | null }): Promise<ApprovalResultLike>;
    };
    // Obie metody są WYMAGANE, bo kod woła je raz przez `?.()`, a raz wprost (`getActiveAgent()`),
    // więc opcjonalność samych metod nie odpowiadałaby temu, czego klient faktycznie oczekuje.
    agentManager?: {
        getAgent(name: string | null): PermissionedAgent | null | undefined;
        getActiveAgent(): PermissionedAgent | null | undefined;
        getAgentMemory?(name: string): { paths: { brain: string; brainNotes: string } } | null | undefined;
        getActiveMemory?(): { paths: { brain: string; brainNotes: string } } | null | undefined;
    } | null;
    externalMcpManager?: {
        isExternalTool?(name: string): boolean;
        getToolActionType?(name: string): string | null;
    } | null;
}

/** Wynik pytania o zgodę - luźniejszy odpowiednik `ApprovalResult` z core (patrz niżej). */
type ApprovalResultLike = { result: string; reason?: string; instruction?: string; rememberForSession?: boolean };

/** Wywołanie narzędzia tak, jak przychodzi od modelu (parser zwraca ten kształt). */
export interface ToolCall {
    /** Unique ID of the call. */
    id?: string;
    /** Name of the tool to execute. */
    name: string;
    /** Arguments for the tool (JSON string or object). */
    arguments?: unknown;
}

/** Dodatkowe opcje wykonania (autonomia czatu + kaganiec delegacji + adres zwrotny). */
export interface ExecuteToolCallOptions {
    /** Trusted runner context, never deserialized from tool arguments. */
    vaultExecution?: VaultExecution;
    parentConversation?: ParentConversationContext;
    /** Model wybrany dla rozmowy; sub klasy rodzica bez własnego modelu bierze właśnie ten. */
    conversationModel?: ModelRef;
    /** Token supplied by the runtime, never by the model. */
    askUserChannelId?: string;
    /** Called once immediately before the permitted tool execution begins. */
    onExecutionStart?: () => void;
    autonomy?: string | null;
    delegationDepth?: number;
    subRunContext?: SubRunContext;
    scopeFolders?: ScopeFolders | null;
    /**
     * Adres zwrotny wołającego (kto i z której rozmowy zleca). Klient go NIE BUDUJE -
     * podaje go wołacz (faza B: czat), a tu jest tylko wstrzykiwany do args jako
     * `_invocationOrigin`, tym samym wzorem co `_invocationAgentName`.
     */
    origin?: { agentName: string; sessionPath?: string; sessionEpoch?: string | null; tabKey?: string } | null;
    /** Zaufany rodzaj bieżącej tury. */
    turnKind?: 'user' | 'machine';
    turnStartedSeq?: RuntimeSequence;
    /**
     * Whitelista narzędzi WOŁAJĄCEGO (dla biegu suba - jego
     * przecięcie rodzic∩sub). Klient jej nie interpretuje: wstrzykuje ją do args jako
     * `_invocationToolNames`, żeby `delegate` policzył whitelistę wnuka względem suba,
     * który go zlecił, a nie względem agenta głównego. Brak = pole usuwane.
     */
    callerToolNames?: string[] | null;
    /** Trusted cap from AgentLoop, selected using the original model-visible tool name. */
    resultBudgetChars?: number;
    /** Abort predicate for the specific chat/sub-agent turn. Never read from model args. */
    shouldAbort?: () => boolean;
    /** Cooperative cancellation for tools that support an AbortSignal. */
    abortSignal?: AbortSignal;
}

/**
 * Wynik narzędzia w zakresie, w jakim dotyka go klient PO wykonaniu: post-filtr whitelisty
 * (krok 7) i doklejenie noty aliasu. Narzędzia zwracają własne kształty - te pola są opcjonalne.
 */
interface ToolExecutionResult {
    vault_effect?: { kind: 'draft'; draftId: import('../vault-drafts/index.js').DraftId | null };
    draft_note?: string;
    success?: boolean;
    /** Znacznik porażki dopisywany przez normalizację (krok 8b niżej). */
    isError?: boolean;
    error?: string;
    scope?: string;
    files?: unknown[];
    results?: unknown[];
    /** Spis `artifact_list` - przechodzi przez ten sam post-filtr whitelisty co `list`/`search`. */
    artifacts?: unknown[];
    count?: number;
    total?: number;
    totalCount?: number;
    alias_note?: string;
}

function _isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** U2/U3 marker: only source-page/text envelopes and their documented error codes are budgeted. */
function _isBudgetedReadTextResult(toolName: string, args: ToolCallArgs, result: unknown): boolean {
    const record = _isRecord(result) ? result : null;
    const isReadCall = toolName === 'read';
    const isTextSearchCall = toolName === 'search' && args.mode === 'text' && args.scope === 'vault';
    if (!isReadCall && !isTextSearchCall) return false;
    if (result === 'B') return true;
    if (record?.success === false && typeof record.code === 'string') {
        const readCodes = ['budget_too_small', 'file_changed', 'file_missing', 'access_denied', 'invalid_offset', 'invalid_version', 'invalid_args', 'read_error'];
        const textCodes = ['budget_too_small', 'file_missing', 'access_denied', 'read_error', 'unsupported_type', 'invalid_args'];
        return isReadCall ? readCodes.includes(record.code) : textCodes.includes(record.code);
    }
    if (record?.success !== true) return false;
    const isReadPage = isReadCall
        && (record.scope === 'vault' || record.scope === 'memory')
        && typeof record.path === 'string'
        && typeof record.source_version === 'string'
        && typeof record.source_length === 'number'
        && typeof record.offset === 'number'
        && typeof record.effective_limit === 'number'
        && (typeof record.next_offset === 'number' || record.next_offset === null)
        && typeof record.has_more === 'boolean'
        && typeof record.truncated === 'boolean'
        && typeof record.metadata_in_content === 'boolean'
        && typeof record.content === 'string';
    const isTextSearch = isTextSearchCall
        && record.scope === 'vault'
        && record.mode_used === 'text'
        && Array.isArray(record.results)
        && _isRecord(record.scan);
    return isReadPage || isTextSearch;
}

/**
 * Werdykt uprawnień w `executeToolCall`: albo domyślny „wolno" (bez `reason`), albo pełny
 * `PermissionDecision` z PermissionSystem.
 */
type LocalPermissionResult = { allowed: boolean; requiresApproval: boolean; reason?: string };

/** Stan pliku w chwili pytania o zgodę albo bramki `replace`: nie ma / pusty / wersja treści. */
type VaultFileState =
    | { kind: 'absent' }
    | { kind: 'empty' }
    | { kind: 'version'; version: string };

/**
 * Ile żyje wpis w pamięci odmów (ms).
 *
 * Pamięć odmów ma jedno zadanie - nie pozwolić modelowi ponawiać w kółko akcji, której user
 * właśnie odmówił. Czat zdejmuje ją przez `clearDenials()`, gdy człowiek wyśle agentowi nową
 * wiadomość. TTL jest siatką dla reszty: bez niego przy turach bez człowieka (kontynuacje,
 * wyniki subów) wpis nie wygasałby NIGDY (`MCPClient` powstaje raz na cykl życia pluginu),
 * a klucz narzędzia bez ścieżki to `<narzędzie>::*`, czyli CAŁE narzędzie.
 */
const DENIAL_TTL_MS = 15 * 60 * 1000;

/** Opcje konstruktora (haki testowe / adaptery). */
export interface MCPClientOptions {
    diffModalFactory?: ((app: MCPClientApp, options: DiffApprovalOptions) => {
        waitForApproval(): Promise<unknown>;
        /** Patrz `DiffModal.rememberForSession` - klient czyta to pole z INSTANCJI po rozstrzygnięciu. */
        rememberForSession?: boolean;
    }) | null;
    /** Nadpisanie TTL pamięci odmów (ms). Domyślnie `DENIAL_TTL_MS`. */
    denialTtlMs?: number;
}

/** Wejście modala diffa (5b) - ten sam kształt dla haka testowego i dla `DiffModal`. */
export interface DiffApprovalOptions {
    /** Optional draft preview; legacy string-pair callers retain their exact contract. */
    preview?: DraftPreview;
    signal?: AbortSignal;
    path: string;
    oldContent: string;
    newContent: string;
    /**
     * Kontrakt `DiffModal` mówi `string`. Wołacz dociera tu WYŁĄCZNIE z realnym obiektem
     * agenta w ręku - `executeToolCall` odmawia fail-closed, zanim dojdzie do tego kroku,
     * gdy nie ma agenta - więc `agent.name ?? invocationAgentName ?? ''` jest bezpiecznym
     * odczytem, nie `as` na wiarę.
     */
    agentName: string;
    /** Czy sesja ma klucz (`origin.sessionPath`) - steruje widocznością checkboxa „nie pytaj więcej". */
    rememberAvailable?: boolean;
}

const ACTION_TYPE_MAP: Record<string, string> = {
    'obsidian_app': 'app.open',
    'ask_user': 'vault.read',
    // Prymitywy (scope vault|memory dla read/list). Ten sam actionType co legacy vault_*.
    'read': 'vault.read',
    'check_syntax': 'vault.read',
    'view_image': 'vault.read',
    'list': 'vault.read',
    'write': 'vault.write',
    'delete': 'vault.delete',
    'move': 'vault.write',
    'create_folder': 'vault.create_folder',
    // Legacy vault_* names (aliases → read/list/write/delete/create_folder). Zachowane w mapie
    // akcji na wypadek wywołania po starej nazwie (alias remapuje name zanim tu trafimy).
    'vault_read': 'vault.read',
    'vault_write': 'vault.write',
    'vault_list': 'vault.read',
    'vault_delete': 'vault.delete',
    'vault_create_folder': 'vault.create_folder',
    'search': 'vault.read', // unified search (scope vault/memory)
    // Legacy retrieval names (aliases → search). Zachowane w mapie akcji na wypadek
    // wywołania po starej nazwie (alias remapuje name→search zanim tu trafimy, ale mapa
    // pozostaje spójna i chroni przed 'unknown' gdyby alias nie zadziałał).
    'vault_search': 'vault.read',
    'vault_filter_yaml': 'vault.read',
    'vault_grep': 'vault.read',
    'vault_links': 'vault.read',
    'vault_semantic': 'vault.read',
    'vault_glob': 'vault.read',
    'memory_save': 'memory.write',
    'memory_read': 'vault.read',
    'memory_delete': 'memory.write',
    'memory_sessions': 'vault.read',
    'memory_summaries': 'vault.read',
    'memory_list_summaries': 'vault.read',
    'memory_read_summary': 'vault.read',
    'memory_filter_yaml': 'vault.read',
    'memory_grep': 'vault.read',
    'memory_links': 'vault.read',
    'memory_semantic': 'vault.read',
    'delegate': 'delegate',
    'sub_agent': 'delegate',
    // `agent_message` nie jest realnym prymitywem - wpis zostaje jako fail-safe dla starych historii
    // sesji / promptów, żeby wywołanie po nieistniejącej nazwie nie wpadło w 'unknown'.
    'agent_message': 'agent.message',
    // `agent_delegate` → `agent.message`, NIE `delegate`.
    // Akcja opisuje SKUTEK wywołania, a skutkiem delegacji jest list w cudzej skrzynce
    // (`sendAgentMail`, dokładnie ten sam kod co `kom_send`). Sama propozycja przekazania
    // rozmowy niczego w świecie nie zmienia - to guzik, który klika user. Mapowanie na
    // `delegate` chowałoby wysyłkę pod przełącznikiem delegacji (domyślnie CICHY) i modal
    // opisywałby ją jako delegację zamiast powiedzieć, że coś wychodzi do cudzej skrzynki.
    // `delegate` (bieg sub-agenta) zostaje nietknięty - to inna akcja i inny skutek.
    'agent_delegate': 'agent.message',
    // Gatunek 2 - todo (jednorazówka w .pkm-assistant/; read-side, poza approvalem).
    'todo': 'vault.read',
    // Artefakty żywe (gatunek 1). create/update = zapis do folderu artefaktów (approval OFF
    // domyślnie, patrz PermissionSystem); read/list = odczyt. Silnik buduje ścieżki (brak targetPath).
    'artifact_create': 'artifact.create',
    'artifact_update': 'artifact.update',
    'artifact_read': 'artifact.read',
    'artifact_list': 'artifact.read',
    'web_search': 'web.search',
    // `web_read` ma WLASNY typ akcji. Wspolny `web.search` znaczylby,
    // ze jeden przelacznik "Wyszukiwanie w internecie" zdejmowalby pytanie takze z pobierania
    // adresu wskazanego przez model, a modal oglaszalby wyjscie na sieciowy adres jako wyszukiwanie.
    'web_read': 'web.read',
    'add_text_to_image': 'image.generate',
    // Komunikator v3: trzy prymitywy poczty. `kom_send` = wysyłka (agent.message),
    // `kom_list` / `kom_read` = odczyt własnej skrzynki (read-only).
    'kom_send': 'agent.message',
    'kom_list': 'vault.read',
    'kom_read': 'vault.read',
    'generate_image': 'image.generate',
};

/**
 * Main client for handling MCP tool calls from AI agents.
 */
/**
 * Czy któryś wpis whitelisty/zakresu może pasować do czegokolwiek POD folderem. Segmenty z `*`
 * ocenia ta sama `_matchesEntry`, która potem wpuszcza pliki; `**` sięga wszędzie.
 */
function entriesReachBelow(folder: string, entries: ReadonlyArray<string | { path?: string }> | null | undefined): boolean {
    const segments = folder.split('/').filter(Boolean);
    return (entries ?? []).some(entry => {
        const pattern = (typeof entry === 'string' ? entry : entry?.path ?? '').trim()
            .replace(/\\/g, '/').split('/').filter(Boolean);
        if (!pattern.length) return false;
        const glob = pattern.some(part => part.includes('*'));
        for (const [index, segment] of segments.entries()) {
            const part = pattern[index];
            // Zwykły wpis-folder obejmuje całe poddrzewo; glob krótszy od ścieżki już nie sięga.
            if (part === undefined) return !glob;
            if (part.includes('**')) return true;
            if (part.includes('*') ? !AccessGuard._matchesEntry(segment, part) : part !== segment) return false;
        }
        return !glob || pattern.length > segments.length;
    });
}

export class MCPClient {
    readonly supportsVaultDrafts = true as const;
    declare app: MCPClientApp;
    declare plugin: MCPClientPlugin;
    declare toolRegistry: MCPToolRegistryLike;
    declare diffModalFactory: MCPClientOptions['diffModalFactory'];
    /**
     * agentName → ("toolName::targetPath" → moment wygaśnięcia wpisu, ms epoch).
     * Wpis WYGASA (patrz `DENIAL_TTL_MS`).
     */
    declare _deniedActions: Map<string, Map<string, number>>;
    /** TTL pojedynczego wpisu w pamięci odmów (ms). */
    declare _denialTtlMs: number;
    /**
     * Pamięć „co model przeczytał w całości" per sesja i właściciel (agent albo bieg
     * pomocnika) - wzór `SessionWriteConsent`, wyłącznie RAM. `sessionWriteConsent` wskazuje
     * na TEN sam obiekt, więc czat czyszcząc zgodę sesyjną czyści też tę pamięć.
     */
    readonly readBeforeWrite = new ReadBeforeWriteMemory();
    private readonly ownWrites = new OwnWriteTrail();
    /** Ostatni zapis w kolejce per ścieżka - patrz `_acquireWriteTurn`. */
    private readonly writeTurns = new Map<string, Promise<void>>();
    /**
     * Zgoda „Nie pytaj więcej w tej sesji o zapisy do tego pliku" - PER PLIK, PER SESJA CZATU,
     * wyłącznie RAM. Publiczne pole (czat mógłby kiedyś jawnie czyścić sesję), ale jedyny
     * dzisiejszy wołacz jest ten plik (kroki 6/6b w `executeToolCall`). Ginie z przeładowaniem
     * pluginu (nowa instancja `MCPClient`) - patrz `core/security/SessionWriteConsent.ts`.
     */
    readonly sessionWriteConsent: SessionWriteConsent;
    /**
     * Kolejka „jedna decyzja o zgodzie naraz" per `${sessionKey}::${targetPath}` - patrz
     * `_withConsentQueue`. Wewnętrzna (żaden wołacz spoza tego pliku), więc `declare` +
     * inicjalizacja w konstruktorze, jak reszta pól tej klasy.
     */
    declare _consentQueues: Map<string, Promise<void>>;

    /**
     * @param app - Obsidian App instance.
     * @param plugin - Plugin instance (access to permissionSystem, approvalManager).
     * @param toolRegistry - Instance of ToolRegistry.
     * @param options - Test hooks / optional adapters.
     */
    constructor(app: MCPClientApp, plugin: MCPClientPlugin, toolRegistry: MCPToolRegistryLike, options: MCPClientOptions = {}) {
        this.app = app;
        this.plugin = plugin;
        this.toolRegistry = toolRegistry;
        this.diffModalFactory = options.diffModalFactory || null;
        this._denialTtlMs = Number.isFinite(options.denialTtlMs) && (options.denialTtlMs as number) >= 0
            ? options.denialTtlMs as number
            : DENIAL_TTL_MS;

        this._deniedActions = new Map();
        this._consentQueues = new Map();
        this.sessionWriteConsent = this.readBeforeWrite;
    }

    /**
     * Treść istniejącego pliku widziana przez host TEGO wywołania (live albo kopia robocza).
     * `exists:false` = nowy plik albo folder; `content:null` przy `exists:true` = odczyt zawiódł.
     */
    async _readExistingVaultContent(host: { app?: unknown }, path: string): Promise<{ exists: boolean; content: string | null }> {
        type HostVault = {
            getAbstractFileByPath?: (p: string) => unknown;
            read?: (file: unknown) => Promise<string>;
            adapter?: { exists?: (p: string) => Promise<boolean>; read?: (p: string) => Promise<string> };
        };
        const app = host.app as { vault?: HostVault } | null | undefined;
        const vault = app?.vault;
        if (!vault) return { exists: false, content: null };
        let file: unknown = null;
        try { file = typeof vault.getAbstractFileByPath === 'function' ? vault.getAbstractFileByPath(path) : null; } catch { file = null; }
        if (file && typeof file === 'object' && 'children' in file) return { exists: false, content: null };
        if (file) {
            try {
                if (typeof vault.read !== 'function') return { exists: true, content: null };
                const content = await vault.read(file);
                return { exists: true, content: typeof content === 'string' ? content : null };
            } catch { return { exists: true, content: null }; }
        }
        const adapter = vault.adapter;
        if (isHiddenVaultPath(path) && adapter) {
            try {
                const exists = typeof adapter.exists === 'function' ? await adapter.exists(path) : false;
                if (!exists) return { exists: false, content: null };
                if (typeof adapter.read !== 'function') return { exists: true, content: null };
                const content = await adapter.read(path);
                return { exists: true, content: typeof content === 'string' ? content : null };
            } catch { return { exists: true, content: null }; }
        }
        return { exists: false, content: null };
    }

    /** Klucz pamięci odczytów: sesja, a bez niej stabilny zastępczy klucz rozmowy/agenta. */
    _readMemorySessionKey(
        sessionKey: string | null,
        origin: ExecuteToolCallOptions['origin'] | null,
        owner: string | null | undefined,
    ): string | null {
        if (sessionKey) return sessionKey;
        const agent = origin && typeof origin.agentName === 'string' && origin.agentName
            ? origin.agentName
            : (owner ?? '');
        if (origin && typeof origin.tabKey === 'string' && origin.tabKey) return `tab:${agent}#${origin.tabKey}`;
        return agent ? `agent:${agent}` : null;
    }

    async _recordReadResult(
        owner: string | null | undefined,
        runId: string | null | undefined,
        sessionKey: string | null,
        path: string,
        result: Record<string, unknown>,
        token: string | null = null,
    ): Promise<void> {
        if (!owner || !sessionKey || !path) return;
        if (result.scope === 'memory') return;
        if (typeof result.source_version === 'string' && typeof result.source_length === 'number'
            && typeof result.offset === 'number' && typeof result.content === 'string'
            && typeof result.has_more === 'boolean') {
            this.readBeforeWrite.recordPage(sessionKey, owner, path, {
                version: result.source_version,
                sourceLength: result.source_length,
                offset: result.offset,
                contentLength: result.content.length,
                hasMore: result.has_more,
            }, runId, token);
            return;
        }
        if (typeof result.content !== 'string') return;
        try {
            const version = await vaultContentVersion(path, result.content);
            this.readBeforeWrite.recordFull(sessionKey, owner, path, version, runId, token);
        } catch {
            log.debug('MCPClient', `Nie udało się policzyć wersji odczytu: ${path}`);
        }
    }

    async _recordWriteResult(
        host: { app?: unknown },
        owner: string | null | undefined,
        runId: string | null | undefined,
        sessionKey: string | null,
        path: string,
        args: ToolCallArgs,
        keepsFullKnowledge = false,
        token: string | null = null,
    ): Promise<void> {
        if (!owner || !sessionKey || !path) return;
        const mode = normalizeWriteMode(args.mode);
        if (mode === 'create' || mode === 'replace') {
            if (typeof args.content !== 'string') return;
            try {
                const version = await vaultContentVersion(path, args.content);
                this.readBeforeWrite.recordFull(sessionKey, owner, path, version, runId, token);
            } catch {
                log.debug('MCPClient', `Nie udało się policzyć wersji zapisu: ${path}`);
            }
            return;
        }
        if (mode === 'append' || mode === 'prepend' || mode === 'patch') {
            if (keepsFullKnowledge) {
                const current = await this._readExistingVaultContent(host, path);
                if (current.exists && current.content !== null) {
                    try {
                        const version = await vaultContentVersion(path, current.content);
                        this.readBeforeWrite.recordFull(sessionKey, owner, path, version, runId, token);
                        return;
                    } catch { /* poniżej zapomni, bezpieczny kierunek */ }
                }
            }
            this.readBeforeWrite.forget(sessionKey, owner, path, runId);
        }
    }

    async _recordMoveResult(
        host: { app?: unknown },
        owner: string | null | undefined,
        runId: string | null | undefined,
        sessionKey: string | null,
        fromPath: string | null,
        toPath: string | null,
        mode: string | null | undefined,
        preMoveSnapshot: ReadSnapshot | null,
        token: string | null = null,
    ): Promise<void> {
        if (!owner || !sessionKey) return;
        const isCopy = mode === 'copy';
        if (!isCopy && fromPath) {
            this.readBeforeWrite.forget(sessionKey, owner, fromPath, runId);
        }
        if (!preMoveSnapshot?.complete || !fromPath || !toPath) return;
        const moved = await this._readExistingVaultContent(host, toPath);
        if (!moved.exists || moved.content === null) return;
        try {
            const sourceVersion = await vaultContentVersion(fromPath, moved.content);
            if (sourceVersion !== preMoveSnapshot.version) return;
            const destinationVersion = await vaultContentVersion(toPath, moved.content);
            this.readBeforeWrite.recordFull(sessionKey, owner, toPath, destinationVersion, runId, token);
        } catch {
            log.debug('MCPClient', `Nie udało się przenieść wersji odczytu: ${fromPath} → ${toPath}`);
        }
    }

    async _readVaultFileState(host: { app?: unknown }, path: string): Promise<VaultFileState | null> {
        const existing = await this._readExistingVaultContent(host, path);
        if (!existing.exists) return { kind: 'absent' };
        if (existing.content === null) return null;
        if (existing.content.length === 0) return { kind: 'empty' };
        try {
            const version = await vaultContentVersion(path, existing.content);
            return { kind: 'version', version };
        } catch {
            return null;
        }
    }

    _vaultFileStatesEqual(a: VaultFileState, b: VaultFileState): boolean {
        if (a.kind !== b.kind) return false;
        if (a.kind === 'version' && b.kind === 'version') return a.version === b.version;
        return true;
    }

    _vaultFileStateId(state: VaultFileState): string {
        return state.kind === 'version' ? state.version : state.kind;
    }

    /**
     * Sprawdzenie stanu pliku i sam zapis idą po kolei per notatka: bez tego dwa zapisy z jednej
     * tury czytałyby ten sam stan „sprzed" i ślad własnych zapisów miałby luki. Zgody usera są
     * już wtedy rozstrzygnięte, więc nikt tu nie czeka na człowieka.
     * @returns funkcja oddająca kolejkę następnemu; wołający oddaje ją w `finally`.
     */
    async _acquireWriteTurn(path: string): Promise<() => void> {
        const previous = this.writeTurns.get(path) ?? Promise.resolve();
        let finish: () => void = () => {};
        const held = new Promise<void>(resolve => { finish = resolve; });
        const tail = previous.then(() => held);
        this.writeTurns.set(path, tail);
        await previous;
        return () => {
            finish();
            if (this.writeTurns.get(path) === tail) this.writeTurns.delete(path);
        };
    }

    async _requireReadBeforeReplace(
        host: { app?: unknown },
        path: string,
        owner: string | null | undefined,
        runId: string | null | undefined,
        sessionKey: string | null,
        snapshot?: ReadSnapshot | null,
    ): Promise<VaultFileState> {
        if (!path) return { kind: 'absent' };
        const existing = await this._readExistingVaultContent(host, path);
        if (!existing.exists) return { kind: 'absent' };
        if (existing.content === null) throw new Error(tm('mcp.write.read_before_replace'));
        if (existing.content.length === 0) return { kind: 'empty' };
        let version: string | null = null;
        try { version = await vaultContentVersion(path, existing.content); } catch { version = null; }
        const known = snapshot !== undefined
            ? (!!snapshot && snapshot.complete && version !== null && snapshot.version === version)
            : (version !== null && this.readBeforeWrite.isFullyRead(sessionKey, owner, path, version, runId));
        if (known && version !== null) return { kind: 'version', version };
        log.warn('MCPClient', `write replace bez wcześniejszego pełnego odczytu: ${path}`);
        throw new Error(tm('mcp.write.read_before_replace'));
    }

    /** Czy wołający ma dostępne narzędzie `read`; bez niego ochrona replace nie obowiązuje. */
    _callerHasReadTool(agent: PermissionedAgent, opts: ExecuteToolCallOptions): boolean {
        if (Array.isArray(opts.callerToolNames)) return opts.callerToolNames.includes('read');
        const tool = this.toolRegistry.getTool('read');
        if (!tool) return false;
        if (typeof this.toolRegistry.checkToolAxis === 'function') {
            try { return this.toolRegistry.checkToolAxis(agent, 'read').allowed === true; } catch { return false; }
        }
        return true;
    }

    // ─── Denial memory helpers ─────────────────────────────

    _getDenialKey(toolName: string, targetPath?: string | null): string {
        return `${toolName}::${targetPath || '*'}`;
    }

    /**
     * Czy ta akcja jest jeszcze objęta wcześniejszą odmową usera.
     *
     * Wpis ma TERMIN WAŻNOŚCI. Wygasły jest po drodze usuwany, żeby mapa nie
     * puchła przez cały cykl życia pluginu, a narzędzie wróciło do normalnej ścieżki pytania.
     */
    _isDenied(agentName: string, toolName: string, targetPath?: string | null): boolean {
        const denied = this._deniedActions.get(agentName);
        if (!denied) return false;
        const key = this._getDenialKey(toolName, targetPath);
        const expiresAt = denied.get(key);
        if (expiresAt === undefined) return false;
        if (Date.now() >= expiresAt) {
            denied.delete(key);
            if (denied.size === 0) this._deniedActions.delete(agentName);
            log.debug('MCPClient', `Odmowa wygasła — ${toolName} pyta ponownie`);
            return false;
        }
        return true;
    }

    _recordDenial(agentName: string, toolName: string, targetPath?: string | null): void {
        if (!this._deniedActions.has(agentName)) {
            this._deniedActions.set(agentName, new Map());
        }
        this._deniedActions.get(agentName)!.set(this._getDenialKey(toolName, targetPath), Date.now() + this._denialTtlMs);
    }

    /**
     * Czyści pamięć odmów (całą albo jednego agenta).
     *
     * Woła ją czat, gdy agent przyjmie nową wiadomość napisaną przez człowieka (wysyłka i
     * wiadomość z kolejki wpleciona w trwającą turę). Nic nie zatwierdza, tylko wraca do pytania.
     * Tury maszynowe jej nie wołają. Poza tym wpis gaśnie po TTL (`DENIAL_TTL_MS`).
     */
    clearDenials(agentName?: string | null): void {
        if (agentName) {
            this._deniedActions.delete(agentName);
        } else {
            this._deniedActions.clear();
        }
    }

    /**
     * Szereguje `fn` per `queueKey` - kolejne wywołanie z TYM SAMYM kluczem czeka, aż
     * poprzednie się ROZSTRZYGNIE (fulfil ALBO reject - kolejka porządkuje KOLEJNOŚĆ, nie
     * wynik), i dopiero wtedy samo rusza. `queueKey === null` = zero szeregowania, `fn()` leci
     * od razu (dziś: brak sesji albo narzędzie inne niż write/vault_write).
     *
     * PO CO: `Promise.all` w `modules/agent-loop/AgentLoop.ts` wykonuje tool-calle JEDNEJ
     * tury RÓWNOLEGLE. Bez tej kolejki N równoległych zapisów na TĘ SAMĄ ścieżkę w TEJ SAMEJ
     * sesji sprawdzałoby `sessionWriteConsent.has()` (rekontrola u wołacza, PRZED otwarciem
     * modala) zanim PIERWSZE wywołanie w ogóle zdążyło zapytać - `executeToolCall` nie ma ani
     * jednego `await` między start wywołania a tę bramkę, więc wszystkie N tool-calli dochodzi
     * tam w TYM SAMYM ticku. Efekt bez kolejki: user dostaje N modali o TĘ SAMĄ decyzję zamiast
     * jednego. Kolejka zamienia to w: pierwsze leci od razu i (być może) pyta, każde kolejne
     * CZEKA, a po obudzeniu ma sprawdzić `has()` PONOWNIE (robi to wołacz, nie ta metoda) -
     * jeśli poprzednie właśnie nadało zgodę, korzysta z niej zamiast pytać znowu.
     *
     * Odrzucenie `fn()` (deny, wyjątek narzędzia) NIE MA PRAWA zablokować następnego wołania w
     * tej samej kolejce (deadlock po pierwszej odmowie) - `settleMarker` niżej rozwiązuje się
     * ZAWSZE, niezależnie od wyniku `run`, więc kolejny `_withConsentQueue` na ten sam klucz
     * rusza, gdy tylko POPRZEDNIE się skończy, obojętnie jak.
     *
     * @returns wynik `fn()`, albo rzuca dokładnie to, co rzuciło `fn()` - kolejka porządkuje
     *   TYLKO kiedy `fn` rusza, nigdy co zwraca.
     */
    async _withConsentQueue<T>(queueKey: string | null, fn: () => Promise<T>): Promise<T> {
        if (!queueKey) return fn();
        const previous = this._consentQueues.get(queueKey) || Promise.resolve();
        const run = previous.then(fn, fn);
        const settleMarker: Promise<void> = run.then(() => undefined, () => undefined);
        this._consentQueues.set(queueKey, settleMarker);
        try {
            return await run;
        } finally {
            // Sprzątanie: zdejmij wpis TYLKO jeśli nikt nowszy się jeszcze nie doczepił
            // (porównanie po TOŻSAMOŚCI referencji) - mapa nie ma puchnąć przez cały cykl
            // życia pluginu.
            if (this._consentQueues.get(queueKey) === settleMarker) this._consentQueues.delete(queueKey);
        }
    }

    _getActionLabel(toolName: string): string {
        const key = `mcp.action_label.${toolName}`;
        const label = tm(key);
        return label !== key ? label : toolName;
    }

    _shouldRequestApproval({ actionType, targetPath, toolName, agent, permRequiresApproval, autonomy, args = {} }: {
        actionType: string;
        targetPath: string;
        toolName: string;
        agent: PermissionedAgent | null | undefined;
        permRequiresApproval: boolean;
        autonomy: string;
        args?: ToolCallArgs;
    }): boolean {
        if (!agent) return permRequiresApproval;

        const tool = this.toolRegistry?.getTool?.(toolName);
        const isExternalTool = !!(
            tool?.source === 'user'
            || (tool?.serverName && !this.toolRegistry.getBuiltinServerForTool?.(toolName))
        );

        // A3: jedna decyzja dla KAŻDEGO narzędzia. PermissionSystem klasyfikuje
        // konkretne wywołanie jako GREEN/YELLOW/RED; cudze serwery są zawsze RED.
        return this.plugin.permissionSystem.requiresApproval(
            actionType,
            targetPath,
            toolName,
            agent,
            autonomy,
            {
                // Dla `write` liczy się WYŁĄCZNIE `mode` - to z niego
                // narzędzie wyprowadza skutek (brak = `replace`, czyli nadpisanie = RED).
                // `action` jest tu już przeniesione na `mode` przez `normalizeArgsAliases`;
                // ten warunek to druga warstwa dla wołaczy, którzy normalizację ominęli.
                operationMode: toolName === 'sub_agent'
                    ? (args?.action || null)
                    : (toolName === 'write' || toolName === 'vault_write')
                    ? (args?.mode || null)
                    : (args?.mode || args?.action || null),
                isExternalTool,
            }
        );
    }

    /**
     * @returns `result` - kontrakt bez zmian (`'approve'|'deny'`, ewentualnie inny kształt haka
     *   testowego). `rememberForSession` - stan checkboxa z INSTANCJI modala/fabryki, czytany
     *   PO rozstrzygnięciu `waitForApproval()` (patrz `DiffModal.rememberForSession`).
     */
    async _requestDiffApproval(options: DiffApprovalOptions): Promise<{ result: unknown; rememberForSession: boolean }> {
        if (this.diffModalFactory) {
            const modal = this.diffModalFactory(this.app, options);
            const result = await modal.waitForApproval();
            return { result, rememberForSession: !!modal.rememberForSession };
        }
        const { DiffModal } = await import('../ui-components/index.js');
        // TS-boundary: DiffModal rozszerza Obsidian `Modal` i woła `super(app)` z prawdziwym
        // `App`; `MCPClientApp` to celowo zawężony widok TEGO SAMEGO runtime'owego obiektu
        // (tylko `vault`), zawężony na potrzeby tego klienta - stąd rzut na granicy zamiast
        // poszerzania kontraktu klienta o cały interfejs `App`.
        const modal = new DiffModal(this.app as App, options);
        const result = await modal.waitForApproval();
        return { result, rememberForSession: modal.rememberForSession };
    }

    /**
     * Sprowadza ścieżkę vaultową do FORMY KANONICZNEJ, tak żeby
     * bramka uprawnień i samo narzędzie oglądały DOKŁADNIE ten sam ciąg.
     *
     * Rozpoznanie „to jest ścieżka" jest celowo zachowawcze: kanonizujemy tylko wtedy, gdy
     * wyciągnięty `targetPath` jest DOSŁOWNIE wartością jednego z pól-ścieżek w argumentach
     * (`path` / `folder` / `file` / `targetPath`). Dzięki temu gałęzie nie-ścieżkowe zostają
     * nietknięte same z siebie: `web_search` niesie tam `args.query`, `web_read` - `args.url`,
     * `kom_send` - adresata, `generate_image` - prompt, a narzędzia pamięci budują ścieżkę same.
     *
     * @returns `invalidPath` = ścieżki nie da się uratować (traversal, absolutna, null byte) →
     *   wołacz ma odmówić fail-closed. `canonicalPathField` = pole argumentów do podmiany,
     *   żeby `execute` dostał ten sam ciąg, który przeszedł przez bramkę.
     * @private
     */
    _canonicalizeToolContext(args: ToolCallArgs, ctx: ToolContext): ToolContext {
        const raw = ctx.targetPath;
        // Brak celu albo umowny root listingu (`/`) - zachowanie bez zmian.
        if (!raw || raw === '/') return ctx;

        // `output_path` dołącza do pól-ścieżek - `add_text_to_image` oddaje bramce CEL ZAPISU,
        // więc kanonizacja musi objąć też jego (i podmienić wartość w argumentach, żeby narzędzie
        // zapisało dokładnie tam, gdzie pozwoliła bramka).
        const field = (['path', 'folder', 'file', 'targetPath', 'output_path'] as const)
            .find(key => typeof args?.[key] === 'string' && args[key] === raw);
        const nestedWhere = args.mode === 'text' && _isRecord(args.where) ? args.where : null;
        const nestedField = (['path', 'folder'] as const).find(key => typeof nestedWhere?.[key] === 'string' && nestedWhere[key] === raw);
        if (!field && !nestedField) return ctx;

        if (nestedField) {
            const rawValue = nestedWhere?.[nestedField] as string;
            if (/^[\\/]/.test(rawValue) || /^[A-Za-z]:/.test(rawValue) || /[\0]/.test(rawValue)
                || rawValue.split(/[\\/]/).some(segment => segment === '..' || segment.startsWith('.'))) {
                return { ...ctx, invalidPath: true };
            }
        }

        const canonical = sanitizePath(raw);
        if (!canonical) {
            log.warn('MCPClient', `Ścieżka nie do uratowania (odmowa fail-closed): ${raw}`);
            return { ...ctx, invalidPath: true };
        }
        return { ...ctx, targetPath: canonical, canonicalPathField: field || (nestedField ? `where.${nestedField}` as const : undefined) };
    }

    /**
     * Extract targetPath and approval context per tool type.
     * Returns meaningful display info for each tool.
     */
    _extractToolContext(toolName: string, args: ToolCallArgs, agentName: string | null, hostPlugin: HostPlugin = this.plugin): ToolContext {
        let targetPath = '';
        let approvalContext: Record<string, unknown> = {};

        // Prefer tool-defined contextExtractor (moves switch logic into each tool factory).
        // Backward compat: switch below is fallback for tools that haven't migrated yet.
        const tool = this.toolRegistry?.getTool?.(toolName);
        if (tool?.source !== 'user' && tool && typeof tool.contextExtractor === 'function') {
            try {
                const extracted = tool.contextExtractor(args, { agentName, plugin: hostPlugin }) || {};
                // Kanonizacja obejmuje TAKŻE tę ścieżkę - to nią chodzą dzisiejsze prymitywy
                // (`read`/`write`/`delete`/`list`/`create_folder`), switch niżej jest już tylko zapasem.
                return this._canonicalizeToolContext(args, {
                    targetPath: extracted.targetPath ?? '',
                    approvalContext: extracted.approvalContext ?? {},
                });
            } catch (e) {
                log.warn('MCPClient', `contextExtractor for ${toolName} failed:`, (e as ErrLike).message);
                if (hostPlugin !== this.plugin) throw e;
                // fall through to switch fallback
            }
        }

        // Narzędzia zewnętrznych serwerów MCP (ExternalMcpManager) NIE są operacjami
        // vaultowymi → pusty targetPath = brak path-checków AccessGuard (wzór web/delegate).
        // The registry source is authoritative for both MCP and in-process providers.
        if (tool?.source === 'user' || this.plugin?.externalMcpManager?.isExternalTool?.(toolName)) {
            // Szew: targetPath EMPTY -> checkPermission/AccessGuard bez pseudo-sciezki (agent z
            // focusFolders nie dostaje falszywego deny). approvalTarget = prefiksowana nazwa idzie
            // WYLACZNIE do approvala -> regula "zawsze zezwalaj" per KONKRETNE narzedzie
            // (external.call::<serverId>__<tool>), a nie hurtem po external.call::*.
            // Do approvalu idą też PEŁNE argumenty wywołania - user ma zobaczyć, CO
            // dokładnie leci do cudzego serwera, a nie tylko nazwę narzędzia. Znaczniki
            // wewnętrzne (`_invocation*`) tniemy tym samym filtrem co przy wysyłce, żeby modal
            // nie pokazywał bytów, których serwer i tak nigdy nie zobaczy.
            return {
                targetPath: '',
                approvalContext: {
                    externalServer: tool?.serverName || '',
                    approvalTarget: tool?.executeProvider ? `provider:${JSON.stringify([tool.serverName, toolName])}` : toolName,
                    externalArgs: ExternalMcpManager.stripInternalArgs(args),
                },
            };
        }

        switch (toolName) {
            // Vault tools - use args.path
            case 'vault_write':
            case 'vault_delete':
            case 'vault_read':
            case 'vault_create_folder':
                targetPath = args.path || '';
                break;

            // Vault tools - use args.folder
            case 'vault_list':
            case 'vault_search':
                targetPath = args.folder || '/';
                break;

            // Memory save/delete - show brain.md path
            case 'memory_save': {
                const manager = this.plugin?.agentManager;
                const memory = agentName ? manager?.getAgentMemory?.(agentName) : manager?.getActiveMemory?.();
                targetPath = memory ? memorySaveTarget(args, memory).path : '';
                approvalContext.memoryContent = args.content || args.fact || '';
                approvalContext.memorySection = args.type || '';
                break;
            }
            case 'memory_read': {
                const safeName = getAgentSafeName(agentName) || 'unknown';
                targetPath = `.pkm-assistant/agents/${safeName}/memory/brain/${args.filename || ''}`;
                break;
            }
            case 'memory_delete': {
                const safeName = getAgentSafeName(agentName) || 'unknown';
                targetPath = `.pkm-assistant/agents/${safeName}/memory/brain.md`;
                const fact = typeof args.fact === 'string'
                    ? args.fact.trim()
                    : (typeof args.fact === 'number' || typeof args.fact === 'boolean' ? String(args.fact).trim() : '');
                approvalContext.approvalTarget = JSON.stringify([targetPath, fact]);
                approvalContext.memoryContent = args.fact || '';
                approvalContext.memorySection = args.section || '';
                break;
            }

            // Poczta - pokaż adresata + temat/treść w approvalu.
            case 'kom_send':
                targetPath = args.to || args.to_agent || 'agent';
                approvalContext.messageSubject = args.subject || '';
                approvalContext.messageContent = args.content || '';
                break;

            // Delegacja wysyła list, więc modal ma pokazać to, co
            // pokazuje przy poczcie - DO KOGO i CO wychodzi. Tematu tu nie składamy: buduje
            // go narzędzie z klucza i18n, a druga kopia tej samej reguły rozjechałaby się
            // przy pierwszej zmianie. Bez tematu modal mówi po prostu
            // „chce wysłać wiadomość do agenta X" i pokazuje podgląd treści.
            case 'agent_delegate':
                targetPath = args.to_agent || 'agent';
                approvalContext.messageContent = typeof args.context_summary === 'string' ? args.context_summary : '';
                break;

            // Web search - show query
            case 'web_search':
                targetPath = args.query || '';
                break;

            // Web read - show URL
            case 'web_read':
                targetPath = args.url || '';
                break;

            // Brak case'a dla `generate_image` jest celowy: `args.prompt` NIE jest celem akcji.
            // Gdyby cel liczył się z promptu, AccessGuard i bariera `scope.folders` suba oceniałyby
            // tekst pisany przez model (wystarczyłoby zacząć prompt od nazwy własnego folderu, żeby
            // strażnik powiedział „whitelist"), podczas gdy realny zapis idzie gdzie indziej. Cel
            // liczy `contextExtractor` narzędzia (folder zapisu z ustawień); prompt jedzie osobnym
            // polem do okna zgody. Brak case'a = fallback `default` → pusty cel → odmowa
            // fail-closed w `PermissionSystem` (image.generate jest w TARGET_REQUIRED_ACTIONS).

            // Delegate - sub-agent task is NOT a vault path, skip AccessGuard
            case 'delegate':
                targetPath = '';
                approvalContext.delegateTask = args.task || '';
                approvalContext.delegateAspect = args.aspect || '';
                break;

            // idea_review/plan_review/chat_todo skasowane (aliasy remapują name PRZED tym miejscem).

            default:
                targetPath = args.path || args.targetPath || args.file || args.folder || '';
        }

        return this._canonicalizeToolContext(args, { targetPath, approvalContext });
    }

    /**
     * Executes a tool call requested by an AI agent.
     * @param toolCall - The tool call object (`id`, `name`, `arguments` - JSON string albo obiekt).
     * @param agentName - The name of the agent requesting the execution.
     * @param opts.autonomy - Autonomy mode ('yolo'|'edge'|'all') from the chat/turn.
     *   Missing → normalized to 'edge' (≈ dzisiejsze defaulty). Patrz autonomy.js.
     * @param opts.delegationDepth - Piętro delegacji wołającego (0/brak = główny
     *   czat). Wstrzykiwane do args jako `_invocationDelegationDepth`, tak jak `_invocationAgentName` -
     *   model nie poda go sam, bo i tak jest nadpisywane.
     * @param opts.scopeFolders - Foldery `scope.folders` sub-agenta. Dodatkowe,
     *   koniunkcyjne zawężenie ścieżek vaultowych (przecięcie rodzic∩sub) - patrz AccessGuard.
     * @param opts.origin - Adres zwrotny wołającego (`{agentName, sessionPath?, tabKey?}`).
     *   Wstrzykiwany do args jako `_invocationOrigin`; brak = pole usuwane. Klient go NIE buduje -
     *   składa go wołacz (faza B: czat), a `delegate` przenosi do rejestru biegów subów.
     *
     * Znormalizowana autonomia jedzie też do args jako `_invocationAutonomy`
     * (zawsze nadpisywane). Czyta ją `delegate` i zamraża w biegu suba - patrz `SubAgentRunner`.
     * @returns The result of the tool execution or an error object.
     */
    async executeToolCall(
        toolCall: ToolCall,
        agentName: string | null | undefined,
        opts: ExecuteToolCallOptions = {},
    ): Promise<unknown> {
        const toolStart = Date.now();
        const autonomy = normalizeAutonomy(opts.autonomy);
        // Kaganiec delegacji. Głębokość > 0 znaczy „wołane z wnętrza sub-agenta".
        const delegationDepth = Number(opts.delegationDepth) || 0;
        const scopeFolders = Array.isArray(opts.scopeFolders) && opts.scopeFolders.length > 0
            ? opts.scopeFolders
            : null;
        // Klient origin'u NIE buduje - bierze go od wołacza i wstrzykuje do args.
        const origin = opts.subRunContext?.origin ?? opts.origin ?? null;
        const sessionKey = (origin && typeof origin.sessionPath === 'string' && origin.sessionPath)
            ? origin.sessionPath
            : null;
        // Whitelista wołającego - przelot do args, bez interpretacji.
        const callerToolNames = Array.isArray(opts.callerToolNames) && opts.callerToolNames.length > 0
            ? opts.callerToolNames.filter((n): n is string => typeof n === 'string' && n.length > 0)
            : null;
        log.debug('MCPClient', `executeToolCall: ${toolCall.name} (agent: ${agentName}, autonomy: ${autonomy})`);
        let releaseWriteTurn: (() => void) | null = null;

        try {
            // 1. Parse arguments
            // Asercja od razu na worek argumentów: gałąź stringowa poniżej i tak go parsuje.
            let args = toolCall.arguments as ToolCallArgs;
            if (typeof args === 'string') {
                try {
                    args = JSON.parse(args) as ToolCallArgs;
                } catch (e) {
                    throw new Error(tm('mcp.invalid_call_arguments', { tool: toolCall.name, error: (e as ErrLike).message }));
                }
            }
            // Args alias resolver (backward compat dla user MCP servers + deprecated tool inputSchemas).
            // image_path/file/filepath → path (canonical naming standard).
            // Breaking compat planowane na v3.0 - do tego czasu emit deprecation warning + accept obu form.
            args = MCPClient.normalizeArgsAliases(args, toolCall.name);
            if (args && ['_draft_id', 'vaultExecution', '_invocationVaultExecution', '_invocationDraftId'].some(key => Object.hasOwn(args, key)))
                throw new DraftError('mutation-denied', tm('mcp.draft_context_forbidden'));
            // Gdy model/YAML woła starą nazwę (nieznaną w registry) → przemapuj na
            // kanoniczne narzędzie (search / read / list / write / delete / create_folder) z
            // przekształceniem argumentów. Nota o zastąpieniu/przemianowaniu dołączana do wyniku.
            let aliasNote: string | null = null;
            if (!this.toolRegistry.getTool(toolCall.name)) {
                const originalName = toolCall.name;
                const mapped = resolveToolAlias(originalName, args);
                if (mapped) {
                    aliasNote = mapped.name === 'search'
                        ? tm('mcp.alias.replaced', { old: originalName })
                        : tm('mcp.alias.renamed', { old: originalName, new: mapped.name });
                    log.info('MCPClient', `[alias] ${originalName} → ${mapped.name}`);
                    toolCall = { ...toolCall, name: mapped.name, arguments: mapped.arguments };
                    args = mapped.arguments;
                }
            }
            // Brak nazwy = brak zadeklarowanego właściciela tury - jedyny przypadek, w którym
            // wolno sięgnąć po aktywnego agenta zamiast odmówić. To NIE jest podmiana cudzej
            // tożsamości (nikt jej nie podał, więc nie ma czego podmieniać) - w odróżnieniu od
            // gałęzi niżej (`agent`), gdzie nazwa PODANA explicité, a nietrafiona, ma dostać
            // odmowę fail-closed, nie fallback. Ścieżka jest DEFENSYWNA: produkcyjni wołacze
            // deklarują właściciela tury (`chat_streaming.ts` podaje `turn.agentName`,
            // `SubAgentRunner.ts` strażuje `agentName` przed samym wywołaniem), ale gałąź musi
            // istnieć dla każdego wywołania, które tego nie robi.
            if (toolCall.name === 'obsidian_app' && args?.action === 'render_check' && this.toolRegistry.getTool(toolCall.name)?.renderCheckEnabled === false)
                return { ok: false, success: false, error: { code: 'render_check_disabled', message: 'render_check_disabled' } };
            if (toolCall.name === 'obsidian_app' && args?.action === 'render_check' && !agentName)
                return { ok: false, success: false, error: { code: 'access_denied', message: 'access_denied' }, isError: true };
            const invocationAgentName = agentName || (toolCall.name === 'obsidian_app' && args?.action === 'render_check' ? null : this.plugin.agentManager?.getActiveAgent?.()?.name) || null;
            const argsWithContext: ToolCallArgs = (args && typeof args === 'object' && !Array.isArray(args))
                ? { ...args, _invocationAgentName: invocationAgentName }
                : { _invocationAgentName: invocationAgentName };
            if (opts.subRunContext) argsWithContext._invocationSubRunContext = opts.subRunContext;
            else delete argsWithContext._invocationSubRunContext;
            delete argsWithContext._approvedMemoryTarget;
            delete argsWithContext._invocationThreadId;
            delete argsWithContext._invocationThreadAccepted;
            delete argsWithContext._invocationBackground;
            if (opts.askUserChannelId) argsWithContext._invocationAskUserChannelId = opts.askUserChannelId;
            else delete argsWithContext._invocationAskUserChannelId;
            // Ten sam wzorzec co `_invocationAgentName` - zaufany znacznik od runtime'u,
            // nie od modelu. Poza delegacją pole jest USUWANE (model mógłby podać ujemną
            // wartość i wyzerować licznik głębi u dziecka), w delegacji zawsze nadpisywane.
            if (opts.subRunContext || delegationDepth > 0) {
                argsWithContext._invocationDelegationDepth = toolCall.name === 'obsidian_app'
                    ? Math.max(delegationDepth, opts.subRunContext?.level ?? 0)
                    : opts.subRunContext?.level ?? delegationDepth;
            } else {
                delete argsWithContext._invocationDelegationDepth;
            }
            // Adres zwrotny zlecenia - ten sam wzorzec zaufanego znacznika. Brak opcji =
            // pole USUWANE (model mógłby podać cudzą sesję i tam wysłać powiadomienie).
            if (origin && typeof origin === 'object' && typeof origin.agentName === 'string') {
                argsWithContext._invocationOrigin = origin;
            } else {
                delete argsWithContext._invocationOrigin;
            }
            // Tryb autonomii TURY jako zaufany znacznik (ten sam wzorzec).
            // Czyta go `delegate`, żeby zamrozić tryb pytań w biegu suba - bieg z czatu leci
            // zawsze w tle, więc `plugin.currentAutonomy` zmienia się pod nim przy każdym
            // przełączeniu zakładki. Zawsze NADPISYWANE (model nie podniesie sobie uprawnień).
            argsWithContext._invocationAutonomy = autonomy;
            if (opts.turnKind === 'user' || opts.turnKind === 'machine') {
                argsWithContext._invocationTurnKind = opts.turnKind;
            } else {
                delete argsWithContext._invocationTurnKind;
            }
            if (isRuntimeSequence(opts.turnStartedSeq)) argsWithContext._invocationTurnStartedSeq = opts.turnStartedSeq;
            else delete argsWithContext._invocationTurnStartedSeq;
            // Zakres folderów i whitelista narzędzi WOŁAJĄCEGO -
            // ten sam wzorzec zaufanego znacznika. Czyta je `delegate`, żeby dziecko dostało
            // PRZECIĘCIE (nigdy szerzej niż ma sub zlecający). Brak = pole USUWANE, bo model
            // podstawiłby sobie własną, szerszą listę.
            if (scopeFolders) {
                argsWithContext._invocationScopeFolders = scopeFolders;
            } else {
                delete argsWithContext._invocationScopeFolders;
            }
            if (callerToolNames) {
                argsWithContext._invocationToolNames = callerToolNames;
            } else {
                delete argsWithContext._invocationToolNames;
            }
            log.debug('MCPClient', `${toolCall.name} args:`, args);

            // 2. Get Agent object from AgentManager (not just the name!)
            //    Agent jest potrzebny PRZED rejestrem - oś narzędziowa to bramka wykonania,
            //    a nie filtr UI, więc musi zapaść zanim cokolwiek pobierzemy i wykonamy.
            //
            //    FAIL-CLOSED, bez podmiany tożsamości: nazwa PODANA (`invocationAgentName`
            //    niepusty), której `getAgent` nie rozwiąże - agent usunięty w trakcie tury, stara
            //    sesja po zmianie nazwy, literówka w wywołaniu spoza czatu - kończy się odmową,
            //    NIGDY cichym przejściem na aktywnego agenta. Podmiana na aktywnego byłaby
            //    wykonaniem akcji pod tożsamością, której wywołanie nie podało - dokładnie to,
            //    czego bramki uprawnień niżej mają pilnować. Jedyna droga do `getActiveAgent()`
            //    jest w gałęzi „brak nazwy" (patrz komentarz przy `invocationAgentName` wyżej).
            let agent: PermissionedAgent | null | undefined;
            if (invocationAgentName) {
                agent = this.plugin.agentManager?.getAgent(invocationAgentName);
                if (!agent) {
                    log.warn('MCPClient', `Agent nie znaleziony: ${invocationAgentName} - odmowa fail-closed, bez podmiany na aktywnego`);
                    throw new Error(tm('perm.denied', { reason: tm('perm.agent_missing', { agent: invocationAgentName }) }));
                }
            } else {
                agent = this.plugin.agentManager?.getActiveAgent();
            }
            if (!agent) {
                log.warn('MCPClient', 'Brak jakiegokolwiek agenta (ani wskazanego, ani aktywnego) - odmowa fail-closed');
                throw new Error(tm('perm.denied', { reason: tm('perm.no_agent') }));
            }
            // Okna zgody (approval + diff) mają być podpisane na OBIEKCIE agenta, na którym
            // policzono bramki wyżej - nigdy na surowej `invocationAgentName` (mogła w ogóle nie
            // istnieć i zostać odrzucona wyżej, albo być inna niż ta, na której faktycznie
            // rozstrzygnęła się gałąź "brak nazwy → aktywny agent"). `agent.name` jest w typie
            // opcjonalny (`GuardedAgent.name?`), stąd fallback zamiast `as string` na wiarę -
            // w praktyce agent zarejestrowany w `agentManager` ma zawsze nazwę.
            const approvalAgentName = agent.name ?? invocationAgentName;

            // 3. OŚ NARZĘDZIOWA AGENTA JAKO BRAMKA.
            //    Ta sama reguła, którą `ToolRegistry.filterByAgent` liczy przy budowie listy
            //    widocznych narzędzi (`checkToolAxis`), decyduje tu o WYKONANIU. Sam filtr
            //    widoczności nie wystarczy: model, który zna nazwę wyłączonego narzędzia
            //    (stara sesja, notatka, transkrypt innego agenta), mógłby je zawołać i przejść.
            //    Nazwa jest już KANONICZNA (aliasy rozwiązane wyżej) - inaczej stara nazwa
            //    (`vault_write` → `write`) byłaby obejściem wyłączenia.
            //    Odmowa jest fail-closed i NIE pyta usera: to nie jest ryzyko do zaakceptowania,
            //    tylko narzędzie, którego user agentowi nie dał.
            if (typeof this.toolRegistry.checkToolAxis === 'function') {
                const axis = this.toolRegistry.checkToolAxis(agent, toolCall.name);
                // A parent may resolve its child's pending question even with sub_agent disabled.
                // The tool rechecks the recipient/deadline when delivering; task/control never qualify.
                const childReply = !axis.allowed && axis.reason === 'disabled_tool'
                    && this.toolRegistry.getTool(toolCall.name)?.source !== 'user'
                    && (opts.subRunContext || this.toolRegistry.checkToolAxis(agent, 'delegate').allowed)
                    && isOwnChildQuestionReply({ name: toolCall.name, arguments: argsWithContext },
                        opts.subRunContext, agent.name ?? invocationAgentName ?? '', this.plugin.subTaskRegistry, origin ?? undefined);
                if (!axis.allowed && !childReply) {
                    const reason = axis.reason === 'server_not_opted_in'
                        ? tm('perm.server_not_opted_in', { server: String(axis.serverName || '?') })
                        : tm('perm.tool_disabled', { tool: toolCall.name });
                    log.warn('MCPClient', `Oś narzędziowa ODMOWA (${axis.reason}): ${toolCall.name}`);
                    throw new Error(tm('perm.denied', { reason }));
                }
            }

            // 4. Get tool from registry
            const tool = this.toolRegistry.getTool(toolCall.name);
            if (!tool) {
                throw new Error(tm('mcp.tool_not_found', { tool: toolCall.name }));
            }
            // Migawka stanu odczytów brana SYNCHRONICZNIE, przed pierwszym `await` w tym
            // wywołaniu: decyzja `replace` opiera się tylko na tym, co model wiedział przed
            // wydaniem polecenia zapisu (równoległy `read` z tej samej tury nie zdąży).
            const writeToolCall = toolCall.name === 'write' || toolCall.name === 'vault_write';
            const isDeleteTool = toolCall.name === 'delete' || toolCall.name === 'vault_delete';
            const isMoveTool = toolCall.name === 'move' && tool.source === 'built-in';
            const normalizedWriteMode = writeToolCall ? normalizeWriteMode(args.mode) : null;
            const readSessionKey = this._readMemorySessionKey(sessionKey, origin, approvalAgentName);
            const snapshotPath = writeToolCall && typeof args.path === 'string' ? sanitizePath(args.path) : null;
            const preWriteSnapshot: ReadSnapshot | null = writeToolCall && snapshotPath
                ? this.readBeforeWrite.snapshot(readSessionKey, approvalAgentName, snapshotPath, opts.subRunContext?.runId ?? null)
                : null;
            const moveFromSnapshotPath = isMoveTool && typeof args.from === 'string' ? sanitizePath(args.from) : null;
            const preMoveSnapshot: ReadSnapshot | null = isMoveTool && moveFromSnapshotPath
                ? this.readBeforeWrite.snapshot(readSessionKey, approvalAgentName, moveFromSnapshotPath, opts.subRunContext?.runId ?? null)
                : null;
            const callerHasRead = writeToolCall ? this._callerHasReadTool(agent, opts) : false;
            const readToken = this.readBeforeWrite.token(readSessionKey, approvalAgentName, opts.subRunContext?.runId ?? null);
            if (toolCall.name === 'obsidian_app' && tool.source === 'built-in' && tool.screenshotEnabled === false && argsWithContext.action === 'screenshot') {
                return disabledScreenshotResult(tool.isMobile === true);
            }
            if (toolCall.name === 'subagent_changes' && tool.source === 'built-in') {
                const reviewContext = draftReviewContext({ plugin: this.plugin, registry: this.toolRegistry,
                    agentName: invocationAgentName ?? '', autonomy, opts, consent: this.sessionWriteConsent,
                    requestDiff: options => this._requestDiffApproval(options),
                    isDenied: (name, path) => this._isDenied(invocationAgentName ?? '', name, path),
                    recordDenial: (name, path) => this._recordDenial(invocationAgentName ?? '', name, path) });
                const shouldAbort = () => !!opts.shouldAbort?.() || !!opts.abortSignal?.aborted;
                const actionMode = args.action === 'list' || args.action === 'reject' ? args.action : null;
                if (reviewContext && actionMode && autonomy === 'all' && !shouldAbort()
                    && this.plugin.permissionSystem.requiresApproval(
                        actionMode === 'reject' ? 'vault.delete' : 'vault.read',
                        '',
                        'subagent_changes',
                        agent,
                        autonomy,
                        { operationMode: actionMode, isExternalTool: false },
                    )) {
                    const targetPath = typeof args.draft_id === 'string' ? args.draft_id : '';
                    const approvalTarget = actionMode === 'reject'
                        ? JSON.stringify(['reject', targetPath, typeof args.change_id === 'string' ? args.change_id : ''])
                        : JSON.stringify(['list', typeof args.scope === 'string' ? args.scope : '', targetPath, typeof args.change_id === 'string' ? args.change_id : '']);
                    const approved = await this.plugin.approvalManager.requestApproval({
                        type: `subagent_changes.${actionMode}`,
                        approvalTarget,
                        toolName: 'subagent_changes',
                        description: tool.description,
                        targetPath,
                        agentName: approvalAgentName,
                        operationMode: actionMode,
                        signal: opts.abortSignal,
                    });
                    if (shouldAbort()) return { success: false, error: tm('chat.substrip.status_aborted') };
                    if (approved.result === 'redirect') {
                        return tm('mcp.redirect_result', { instruction: approved.instruction || '' });
                    }
                    if (!['approve', 'always'].includes(approved.result)) {
                        return { kind: 'denied', isError: true, message: tm('mcp.subagent_changes.denied') };
                    }
                }
                // Only this new tool uses the review protocol. Existing approval/DOM paths are untouched.
                return await tool.execute(args, this.app, this.plugin, {
                    draftReview: reviewContext, resultBudgetChars: 0, effectiveResultBudgetChars: 12000,
                    shouldAbort,
                    abortSignal: opts.abortSignal, authorizeFileRead: () => ({ allowed: false }),
                    serializeFinalResult: result => JSON.stringify(result),
                });
            }
            const execution = opts.vaultExecution ?? { kind: 'live' as const };
            if (toolCall.name === 'move' && tool.source === 'built-in' && execution.kind !== 'live')
                throw new Error(tm('mcp.move.draft_denied'));
            const host = execution.kind === 'live' ? { kind: 'live' as const, app: this.app, plugin: this.plugin }
                : await prepareSubToolExecution({ execution, tool: { name: tool.name, source: tool.source === 'built-in' ? 'built-in' : 'user' },
                    args: argsWithContext, callId: toolCall.id ?? toolCall.name, app: this.app, plugin: this.plugin });
            const draftWrite = host.kind === 'overlay' && isVaultContentWriter(tool.name);

            // 5. Check permissions (agent jest już zagwarantowany krokiem 2 - jedyny wyjątek to
            //    narzędzia pamięci, które mają WŁASNĄ bramkę, patrz `isMemoryTool` niżej).
            let actionType = tool.source === 'user' ? 'external.call' : ACTION_TYPE_MAP[toolCall.name] || 'unknown';
            if (toolCall.name === 'obsidian_app' && argsWithContext.action === 'state') actionType = 'app.state';
            if (toolCall.name === 'obsidian_app' && argsWithContext.action === 'screenshot') actionType = 'app.screenshot';
            // Narzędzia zewnętrznych serwerów MCP (ExternalMcpManager) → akcja `external.call`.
            // Bez tego actionType zostałby 'unknown' → checkPermission zrobiłby fail-closed deny.
            if (actionType === 'unknown' && this.plugin.externalMcpManager) {
                const externalActionType = this.plugin.externalMcpManager.getToolActionType?.(toolCall.name);
                if (externalActionType) actionType = externalActionType;
            }
            // Extract targetPath + build approval context per tool type.
            // Worek idzie tu PO nadpisaniu zaufanych znaczników
            // (`argsWithContext`), a nie surowy `args`. Gdyby `contextExtractor` widział
            // `_invocation*` w kształcie, w jakim podał je MODEL - a rodzina `artifact_*`
            // wyprowadza z tożsamości CAŁY cel akcji - bramka oceniałaby inną ścieżkę niż
            // ta, do której pisze `execute` (ono zawsze dostaje worek zaufany).
            let { targetPath, approvalContext, invalidPath, canonicalPathField } =
                this._extractToolContext(toolCall.name, argsWithContext, invocationAgentName,
                    host.plugin);

            if (toolCall.name === 'move' && tool.source === 'built-in') {
                if (typeof this.toolRegistry.checkToolAxis === 'function') {
                    for (const required of ['write', args.mode === 'copy' ? 'read' : 'delete']) {
                        const axis = this.toolRegistry.checkToolAxis(agent, required);
                        if (!axis.allowed) throw new Error(tm('perm.denied', { reason: tm('perm.tool_disabled', { tool: required }) }));
                    }
                }
                const from = typeof args.from === 'string' ? sanitizePath(args.from) : null;
                const to = typeof args.to === 'string' ? sanitizePath(args.to) : null;
                if (!from || !to || (args.mode != null && args.mode !== 'move' && args.mode !== 'copy')
                    || from.toLowerCase() === '.pkm-assistant' || from.toLowerCase().startsWith('.pkm-assistant/')
                    || to.toLowerCase() === '.pkm-assistant' || to.toLowerCase().startsWith('.pkm-assistant/'))
                    throw new Error(tm('perm.denied', { reason: tm('mcp.move.invalid_path') }));
                args.from = argsWithContext.from = from;
                args.to = argsWithContext.to = to;
                targetPath = to;
                canonicalPathField = undefined;
                const sourcePermission = this.plugin.permissionSystem.checkPermission(agent,
                    args.mode === 'copy' ? 'vault.read' : 'vault.delete', from, { autonomy, scopeFolders });
                if (!sourcePermission.allowed) throw new Error(tm('perm.denied', { reason: sourcePermission.reason }));
                // write(create) uses the write axis and vault.write path check (not create_files).
                const destinationPermission = this.plugin.permissionSystem.checkPermission(agent,
                    'vault.write', to, { autonomy, scopeFolders });
                if (!destinationPermission.allowed) throw new Error(tm('perm.denied', { reason: destinationPermission.reason }));
                const parent = to.substring(0, to.lastIndexOf('/'));
                if (parent && !this.app.vault.getAbstractFileByPath(parent)) {
                    const axis = this.toolRegistry.checkToolAxis?.(agent, 'create_folder');
                    if (axis && !axis.allowed) throw new Error(tm('perm.denied', { reason: tm('perm.tool_disabled', { tool: 'create_folder' }) }));
                    const permission = this.plugin.permissionSystem.checkPermission(agent,
                        'vault.create_folder', parent, { autonomy, scopeFolders });
                    if (!permission.allowed) throw new Error(tm('perm.denied', { reason: permission.reason }));
                }

            }

            if (toolCall.name === 'memory_save') argsWithContext._approvedMemoryTarget = targetPath;

            // Ścieżki nie do uratowania (traversal, absolutna, null byte,
            // zero-width unicode) odbijają się TUTAJ - bez pytania usera i bez wołania narzędzia.
            if (invalidPath) {
                if (toolCall.name === 'search' && args.mode === 'text' && args.scope === 'vault') {
                    const invalid = { success: false, code: 'invalid_args', isError: true };
                    const invalidBudget = typeof opts.resultBudgetChars === 'number' && opts.resultBudgetChars > 0
                        ? Math.min(opts.resultBudgetChars, 12000) : 12000;
                    return JSON.stringify(invalid).length <= invalidBudget ? invalid : 'B';
                }
                throw new Error(tm('perm.denied', { reason: tm('security.invalid_path') }));
            }
            // Narzędzie ma dostać DOKŁADNIE ten ciąg, który oceniła bramka.
            // Podmiana idzie do OBU worków, bo `argsWithContext` (to on trafia do `execute`)
            // powstał wyżej jako kopia `args`.
            if (canonicalPathField) {
                if (canonicalPathField.startsWith('where.')) {
                    const key = canonicalPathField.slice(6);
                    const where = _isRecord(args.where) ? { ...args.where, [key]: targetPath } : { [key]: targetPath };
                    args.where = where;
                    argsWithContext.where = where;
                } else {
                    args[canonicalPathField] = targetPath;
                    argsWithContext[canonicalPathField] = targetPath;
                }
            }

            // memory write tools operate on agent's own .pkm-assistant/ files - bypass AccessGuard
            // (they use adapter/AgentMemory directly, not vault paths). Odczyt pamięci przez
            // read/list scope=memory NIE jest tu - jest bramkowany uprawnieniem memory wewnątrz tooli
            // (wzór SearchTool), żeby agent bez serwera vault nie dostał vaultu tylną furtką.
            const MEMORY_TOOLS = ['memory_save', 'memory_delete'];
            const isMemoryTool = MEMORY_TOOLS.includes(toolCall.name);

            log.debug('MCPClient', `${toolCall.name} permission check: ${actionType} → ${targetPath || '(brak ścieżki)'}`);

            // `permResult` zostaje na domyślnym `{allowed:true, requiresApproval:false}` WYŁĄCZNIE
            // dla narzędzi pamięci (własna bramka wewnątrz narzędzia, patrz komentarz wyżej).
            // Istnienie agenta samo w sobie nie trzeba tu sprawdzać jeszcze raz: krok 2 wyżej
            // rzuca fail-closed, zanim kod w ogóle dotrze do tej linii, gdyby agenta zabrakło.
            let permResult: LocalPermissionResult = { allowed: true, requiresApproval: false };
            if (!isMemoryTool) {
                // `scopeFolders` to DODATKOWY warunek (koniunkcja) - wszystkie reguły
                // rodzica (No-Go, protected, focusFolders, admin, .pkm-assistant) działają bez zmian.
                permResult = this.plugin.permissionSystem.checkPermission(agent, actionType, targetPath, { autonomy, scopeFolders });

                if (!permResult.allowed) {
                    log.warn('MCPClient', `Permission DENIED: ${permResult.reason}`);
                    const boundedDenied = (toolCall.name === 'search' && args.mode === 'text' && args.scope === 'vault')
                        || (toolCall.name === 'read' && (typeof args.offset === 'number' || typeof args.source_version === 'string'));
                    if (boundedDenied) {
                        const denied = { success: false, code: 'access_denied', isError: true };
                        const denialBudget = typeof opts.resultBudgetChars === 'number' && opts.resultBudgetChars > 0
                            ? Math.min(opts.resultBudgetChars, 12000) : 12000;
                        return JSON.stringify(denied).length <= denialBudget ? denied : 'B';
                    }
                    throw new Error(tm('perm.denied', { reason: permResult.reason }));
                }
            }

            if (host.kind === 'overlay' && execution.kind !== 'live' && targetPath && targetPath !== '/'
                && !(tool.name === 'search' && args.mode === 'semantic')) {
                const view = execution.kind === 'overlay-write' ? execution.workspace : execution.view;
                const resolved = view.resolve(targetPath);
                if (resolved.kind === 'ambiguous-input') return { isError: true, code: 'ambiguous-input', path: targetPath,
                    sources: resolved.sources.map(source => source.ref),
                    error: `Ambiguous input ${targetPath}: ${resolved.sources.map(source => source.ref.draftId).join(', ')}` };
            }
            permResult.requiresApproval = (!draftWrite || toolCall.name === 'generate_image') && this._shouldRequestApproval({
                actionType,
                targetPath,
                toolName: toolCall.name,
                agent,
                permRequiresApproval: permResult.requiresApproval,
                autonomy,
                args,
            });

            // Zgoda sesyjna „Nie pytaj więcej w tej sesji o zapisy do tego pliku" - PER PLIK,
            // PER SESJA CZATU, wyłącznie RAM (`core/security/SessionWriteConsent.ts`). Dotyczy
            // WYŁĄCZNIE write/vault_write (nie delete, nie żadnego innego narzędzia). Klucz
            // sesji jest `origin.sessionPath` - NIGDY `agentName`/`tabKey` (żaden z nich nie
            // identyfikuje jednoznacznie rozmowy, patrz `ExecuteToolCallOptions.origin` wyżej i
            // `modules/tools/CLAUDE.md`). Brak `origin.sessionPath` = zgoda sesyjna niedostępna:
            // checkbox się nie pokazuje w modalach, nic nie jest pamiętane, zachowanie identyczne
            // jak dziś.
            const isWriteTool = toolCall.name === 'write' || toolCall.name === 'vault_write';
            const invocationAdmin = agent.admin_access === true && !scopeFolders;
            if (isWriteTool && args.path
                && (!validateVaultPath(args.path, { adminAccess: invocationAdmin }).ok
                    || !isAllowedWritePath(args.path, invocationAdmin, agent))) {
                throw new Error(tm('mcp.write.protected_path'));
            }
            // Klucz kolejki (`_withConsentQueue`) - TYLKO write z sesją znaną i celem. `null` =
            // zero szeregowania (zachowanie identyczne jak dotąd dla delete/innych narzędzi i dla
            // wywołań bez `origin.sessionPath`).
            const consentQueueKey = (isWriteTool && !!args.path && sessionKey)
                ? `${sessionKey}::${targetPath}`
                : null;
            const expectedWriteStates: VaultFileState[] = [];
            const checksWriteState = isWriteTool && !!targetPath
                && (normalizedWriteMode === 'replace' || normalizedWriteMode === 'create' || normalizedWriteMode === 'patch');

            // Nadpisanie całej treści istniejącej, niepustej notatki wymaga wcześniejszego
            // pełnego odczytu (albo zapisu całej treści) przez TEGO agenta w TEJ rozmowie.
            // Odmowa PRZED jakimkolwiek pytaniem usera; tryby create/append/prepend/patch,
            // nowe i puste pliki zostają bez zmian.
            if (isWriteTool && normalizedWriteMode === 'replace' && targetPath && callerHasRead) {
                const initialState = await this._requireReadBeforeReplace(
                    host,
                    targetPath,
                    approvalAgentName,
                    opts.subRunContext?.runId ?? null,
                    readSessionKey,
                    preWriteSnapshot,
                );
                expectedWriteStates.push(initialState);
            }

            // Pamięć ODMÓW - DWA odczyty, symetrycznie do rekontroli `has()` niżej. DECYZJA
            // BEZPIECZEŃSTWA (fail-closed), świadomie ODMIENNA od pierwszej wersji tej kolejki:
            // odmowa jednego z równoległych zapisów na tę samą ścieżkę w tej samej sesji MA
            // blokować pozostałe w kolejce, bez ponownego pytania handlera. Tak jak nadana ZGODA
            // (`has()`) obejmuje kolejne wywołania czekające za nią, tak samo ma działać ODMOWA -
            // asymetria (zgoda "zaraża" kolejkę, odmowa nie) byłaby niespójna z resztą modelu i
            // otwierałaby drogę do zbicia jednej decyzji usera na serię modali dla tego samego
            // pliku, tylko przez rozbicie zapisu na N równoległych tool-calli w jednej turze.
            //   1) Szybki odczyt TERAZ, PRZED kolejką - łapie odmowę zapisaną PRZED tym
            //      wywołaniem (poprzednia tura, wcześniejszy sekwencyjny zapis) bez kosztu
            //      wejścia do kolejki, gdy wynik i tak jest już przesądzony.
            //   2) Świeży odczyt WEWNĄTRZ zamknięcia, tuż przed otwarciem modala (patrz niżej) -
            //      łapie odmowę zapisaną przez POPRZEDNIE wywołanie w TEJ SAMEJ kolejce, podczas
            //      gdy TO czekało - stąd nie może polegać na tej samej, raz przeczytanej wartości.
            const alreadyDenied = !!invocationAgentName && this._isDenied(invocationAgentName, toolCall.name, targetPath);

            // Cała decyzja o zgodzie (rekontrola + krok 6 + krok 6b) idzie przez kolejkę per
            // `${sessionKey}::${targetPath}` (`_withConsentQueue`) - bez niej `Promise.all` w
            // `agent-loop/AgentLoop.ts` (tool-calle JEDNEJ tury lecą RÓWNOLEGLE) pokazywałby N
            // modali o TĘ SAMĄ decyzję zamiast jednego, bo `executeToolCall` nie ma ani jednego
            // `await` między startem a tą bramką - wszystkie równoległe wywołania dochodzą tu w
            // TYM SAMYM ticku i zobaczyłyby `has()` PRZED rozstrzygnięciem pierwszego modala.
            const redirectResult = await this._withConsentQueue(consentQueueKey, async (): Promise<string | null> => {
                // Rekontrola TUŻ PRZED otwarciem modala - poprzednie wywołanie w tej samej
                // kolejce (ten sam plik + ta sama sesja) mogło właśnie nadać zgodę, kiedy TO
                // wywołanie czekało w kolejce.
                let sessionConsentGranted = isWriteTool && !!args.path && !!sessionKey
                    && this.sessionWriteConsent.has(sessionKey, targetPath);
                if (sessionConsentGranted) {
                    log.info('MCPClient', `Zgoda sesyjna: pomijam pytanie o zapis do "${targetPath}"`);
                }

                // 6. Handle approval if required
                if (permResult.requiresApproval && !sessionConsentGranted) {
                    // Rekontrola TUŻ PRZED otwarciem modala (patrz komentarz przy `alreadyDenied`
                    // wyżej) - `alreadyDenied` sam nie wystarcza, bo mierzy stan SPRZED wejścia do
                    // kolejki; poprzednie wywołanie W TEJ SAMEJ kolejce mogło właśnie zapisać
                    // odmowę, podczas gdy TO czekało.
                    if (alreadyDenied || (invocationAgentName && this._isDenied(invocationAgentName, toolCall.name, targetPath))) {
                        log.info('MCPClient', `Automatyczny blok (wcześniej odmówione): ${toolCall.name} → ${targetPath}`);
                        throw new UserDeniedError(
                            tm('mcp.approval.previously_denied', {
                                action: this._getActionLabel(toolCall.name),
                                target: targetPath,
                            }),
                        );
                    }

                    log.info('MCPClient', `${toolCall.name} wymaga zatwierdzenia usera...`);
                    if (checksWriteState) {
                        const stateAtApproval = await this._readVaultFileState(host, targetPath);
                        if (stateAtApproval) expectedWriteStates.push(stateAtApproval);
                    }
                    const isPatchWrite = isWriteTool && normalizeWriteMode(args.mode) === 'patch';
                    const patchPreview = isPatchWrite && typeof args.old_text === 'string' && typeof args.new_text === 'string'
                        ? `- ${args.old_text}\n+ ${args.new_text}`
                        : null;
                    const approved = await this.plugin.approvalManager.requestApproval({
                        type: toolCall.name === 'move' && tool.source === 'built-in' ? 'vault.move' : actionType,
                        ...(toolCall.name === 'move' && tool.source === 'built-in' ? {
                            approvalTarget: JSON.stringify([args.mode ?? 'move', args.from, args.to]),
                            sourcePath: args.from,
                        } : {}),
                        ...(toolCall.name === 'sub_agent' ? {
                            approvalTarget: JSON.stringify([args?.action || '', args?.sub_id || '']),
                        } : {}),
                        toolName: toolCall.name,
                        description: tool.description,
                        targetPath: targetPath,
                        agentName: approvalAgentName,
                        operationMode: toolCall.name === 'sub_agent'
                            ? (args?.action || null)
                            : (toolCall.name === 'write' || toolCall.name === 'vault_write')
                            ? (args?.mode || null)
                            : (args?.mode || args?.action || null),
                        preview: toolCall.name === 'move' && tool.source === 'built-in'
                            ? t('mcp.move.approval', { mode: String(args.mode ?? 'move'), from: String(args.from), to: String(args.to) })
                            : isPatchWrite
                            ? patchPreview
                            : args.content ? `Długość treści: ${args.content.length} znaków` : null,
                        contentPreview: isPatchWrite ? patchPreview : (args.content || null),
                        // Checkbox „nie pytaj więcej w tej sesji" w ApprovalModal - TYLKO gdy sesja
                        // ma klucz (bez niego SessionWriteConsent nie ma czego zapamiętać) i nie
                        // dla trybu patch (pełny diff dopiero w kroku 6b).
                        rememberAvailable: isWriteTool && !isPatchWrite && !!sessionKey,
                        ...((toolCall.name === 'delegate' || toolCall.name === 'sub_agent') ? (() => {
                            const secrets = configuredChatSecrets(this.plugin.env?.settings?.pkmAssistant?.chat);
                            const display = { ...approvalContext };
                            for (const key of ['delegateTask', 'subAgentText']) {
                                const value = display[key];
                                if (typeof value === 'string') display[key] = secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), value);
                            }
                            return display;
                        })() : approvalContext)
                    });

                    // Trzecia ścieżka - przekieruj + kontekst. User zatrzymuje
                    // tę akcję i mówi, co zrobić zamiast niej. NIE wykonujemy narzędzia, NIE
                    // zapisujemy denial memory i NIE rzucamy - zwracamy NORMALNY wynik
                    // tool-calla (string) z instrukcją. Model dostaje go jako wynik i pętla
                    // agenta leci dalej.
                    if (approved.result === 'redirect') {
                        log.info('MCPClient', `User PRZEKIEROWAŁ: ${toolCall.name} → ${approved.instruction}`);
                        return tm('mcp.redirect_result', { instruction: approved.instruction || '' });
                    }

                    if (approved.result === 'deny') {
                        log.warn('MCPClient', `User ODMÓWIŁ zatwierdzenia: ${toolCall.name}`);
                        if (invocationAgentName) this._recordDenial(invocationAgentName, toolCall.name, targetPath);
                        const action = this._getActionLabel(toolCall.name);
                        const msg = approved.reason
                            ? tm('mcp.approval.denied_with_reason', { action, target: targetPath, reason: approved.reason })
                            : tm('mcp.approval.denied', { action, target: targetPath });
                        throw new UserDeniedError(msg);
                    }
                    log.debug('MCPClient', `User ZATWIERDZIŁ: ${toolCall.name}`);

                    // User zaznaczył checkbox „nie pytaj więcej w tej sesji" i zatwierdził -
                    // zapamiętaj TERAZ, żeby krok 6b (zaraz niżej, W TYM SAMYM wywołaniu) i każdy
                    // następny zapis do tego pliku w tej sesji nie pytały ponownie.
                    if (isWriteTool && !isPatchWrite && sessionKey && approved.rememberForSession) {
                        this.sessionWriteConsent.grant(sessionKey, targetPath);
                        sessionConsentGranted = true;
                    }
                }

                // 6b. Show diff for write create/replace/patch before touching the vault.
                // Nazwa narzędzia to `write` (alias remapuje vault_write → write wcześniej;
                // sprawdzamy obie na wypadek bezpośredniego wywołania po starej nazwie).
                // W trybie `yolo` POMIJAMY diff modal - yolo = zero pytań. No-Go /
                // pliki chronione / whitelista dalej blokują (są w checkPermission, nie tutaj).
                // Zgoda sesyjna (świeżo nadana w kroku 6 powyżej, ALBO zastana z wcześniejszego
                // wywołania) pomija też TEN krok - inaczej ta sama tura pytałaby drugi raz o dokładnie
                // ten zapis, na który user właśnie powiedział „nie pytaj więcej".
                const writeMode = normalizeWriteMode(args.mode);
                if (permResult.requiresApproval && !sessionConsentGranted && autonomy !== 'yolo'
                    && (toolCall.name === 'write' || toolCall.name === 'vault_write')
                    && writeMode !== null && ['create', 'replace', 'patch'].includes(writeMode) && args.path) {
                    const existingFile = this.app.vault.getAbstractFileByPath(args.path);
                    try {
                        let oldContent = '';
                        let oldExisted = false;
                        if (existingFile) {
                            oldExisted = true;
                            oldContent = await this.app.vault.read(existingFile);
                        } else if (isHiddenVaultPath(args.path) && await this.app.vault.adapter?.exists?.(args.path)) {
                            oldExisted = true;
                            oldContent = await this.app.vault.adapter!.read(args.path);
                        }
                        let stateAtDiff: VaultFileState | null = null;
                        if (checksWriteState) {
                            if (!oldExisted) stateAtDiff = { kind: 'absent' };
                            else if (oldContent.length === 0) stateAtDiff = { kind: 'empty' };
                            else {
                                try { stateAtDiff = { kind: 'version', version: await vaultContentVersion(targetPath, oldContent) }; }
                                catch { stateAtDiff = null; }
                            }
                        }
                        // For patch: compute newContent from old_text/new_text.
                        // Sprawdź unikalność old_text TAK SAMO jak WriteTool.execute
                        // (firstIndex/secondIndex → old_text_multiple) - inaczej podgląd diffa pokazuje
                        // userowi zmianę na PIERWSZYM dopasowaniu, user zatwierdza, a realny zapis w
                        // kroku 7 odmawia jako niejednoznaczny (WriteTool.ts). Wieloznaczne dopasowanie
                        // NIE dostaje tu diffa - ta sama sytuacja co „old_text nie znaleziony" (idx===-1):
                        // newContent zostaje `undefined`, więc krok 6b nic nie pokazuje, a krok 7
                        // (`tool.execute`) zwróci userowi prawdziwy, jednoznaczny błąd.
                        let newContent: string | undefined;
                        if (writeMode === 'patch' && args.old_text && typeof args.new_text === 'string') {
                            const firstIndex = oldContent.indexOf(args.old_text);
                            if (firstIndex !== -1) {
                                const secondIndex = oldContent.indexOf(args.old_text, firstIndex + 1);
                                if (secondIndex === -1) {
                                    newContent = oldContent.substring(0, firstIndex) + args.new_text + oldContent.substring(firstIndex + args.old_text.length);
                                }
                            }
                        } else {
                            newContent = args.content;
                        }

                        if (typeof newContent === 'string' && oldContent !== newContent) {
                            if (stateAtDiff) expectedWriteStates.push(stateAtDiff);
                            const diffOutcome = await this._requestDiffApproval({
                                path: args.path,
                                oldContent,
                                newContent,
                                agentName: approvalAgentName ?? '',
                                // Checkbox „nie pytaj więcej w tej sesji" w DiffModal - sam warunek co wyżej.
                                rememberAvailable: isWriteTool && !!sessionKey,
                            });
                            if (diffOutcome.result === 'deny') {
                                log.info('MCPClient', `User ODRZUCIŁ diff: ${args.path}`);
                                if (invocationAgentName) this._recordDenial(invocationAgentName, toolCall.name, targetPath);
                                throw new UserDeniedError(tm('mcp.diff.denied', { path: args.path }));
                            }
                            if (sessionKey && diffOutcome.rememberForSession) {
                                this.sessionWriteConsent.grant(sessionKey, targetPath);
                            }
                        }
                    } catch (e) {
                        // Re-throw denial errors, ignore read errors (proceed with write)
                        if (e instanceof UserDeniedError) throw e;
                        log.debug('MCPClient', `Diff read error (ignored): ${(e as ErrLike).message}`);
                    }
                }

                return null;
            });
            if (redirectResult !== null) return redirectResult;

            // Plik zmieniony w trakcie okna zgody albo podglądu różnic: nic nie zapisujemy.
            // Wymagamy zgodności ze stanem z chwili pytania (nie ma / pusty / wersja) dla każdego
            // agenta oraz ze stanem przeczytanym przez agenta z narzędziem `read`. `patch` liczy się
            // na świeżej treści, więc przepuszcza też własne zapisy tego agenta sprzed chwili (kilka
            // poprawek jednej notatki w turze); cudza zmiana odmawia, bo fragment mógł zmienić sens.
            const ownWriteKey = [readSessionKey ?? '', approvalAgentName ?? '', opts.subRunContext?.runId ?? '', targetPath].join('\0');
            let stateBeforeWrite: VaultFileState | null = null;
            if (isWriteTool && targetPath) {
                releaseWriteTurn = await this._acquireWriteTurn(targetPath);
                const currentState = await this._readVaultFileState(host, targetPath);
                stateBeforeWrite = currentState;
                const unchanged = (expected: VaultFileState): boolean => currentState !== null
                    && (this._vaultFileStatesEqual(expected, currentState)
                        || (normalizedWriteMode === 'patch' && this.ownWrites.leads(
                            ownWriteKey, this._vaultFileStateId(expected), this._vaultFileStateId(currentState))));
                if (checksWriteState && !expectedWriteStates.every(unchanged)) {
                    throw new Error(tm('mcp.write.changed_before_write', { path: targetPath }));
                }
            }

            // Własne append/prepend/patch po pełnym odczycie zachowują wiedzę agenta
            // (zna treść i swoją zmianę) - o ile odczyt wciąż pasuje do treści na dysku.
            let writeKeepsFullKnowledge = false;
            if (isWriteTool && targetPath && preWriteSnapshot?.complete
                && (normalizedWriteMode === 'append' || normalizedWriteMode === 'prepend' || normalizedWriteMode === 'patch')) {
                const existing = await this._readExistingVaultContent(host, targetPath);
                if (existing.exists && existing.content !== null) {
                    try {
                        const version = await vaultContentVersion(targetPath, existing.content);
                        writeKeepsFullKnowledge = version === preWriteSnapshot.version;
                    } catch { writeKeepsFullKnowledge = false; }
                }
            }

            // 7. Execute tool; only built-ins receive the trusted 4th runtime context argument.
            const requestedResultBudgetChars = typeof opts.resultBudgetChars === 'number'
                && Number.isFinite(opts.resultBudgetChars) && opts.resultBudgetChars > 0
                ? opts.resultBudgetChars
                : 0;
            const effectiveResultBudgetChars = requestedResultBudgetChars > 0
                ? Math.min(requestedResultBudgetChars, 12000)
                : 12000;
            const shouldAbort = typeof opts.shouldAbort === 'function' ? opts.shouldAbort : () => false;
            let accessFiltered = false;
            const visibleOnly = <T>(items: T[]): T[] =>
                AccessGuard.filterResults(agent, items, undefined, { scopeFolders });
            // Łączna liczba ma powstać PO filtrze dostępu. Gdy narzędzie przefiltrowało pełny zbiór
            // przed cięciem (albo wołający i tak widzi wszystko), jego liczba zostaje; inaczej mogłaby
            // zdradzać ukryte pliki, więc jedyna bezpieczna to długość tego, co przeszło filtr.
            const filterListing = (listing: Record<string, unknown>): void => {
                if (!listing.success) return;
                const trustTotal = accessFiltered || invocationAdmin;
                for (const [itemsKey, totalKey] of [['files', 'totalCount'], ['results', 'total']] as const) {
                    const items: unknown = listing[itemsKey];
                    if (!Array.isArray(items)) continue;
                    const kept = visibleOnly<unknown>(items);
                    const total = listing[totalKey];
                    listing[itemsKey] = kept;
                    listing.count = kept.length;
                    listing[totalKey] = trustTotal && typeof total === 'number'
                        ? total - (items.length - kept.length)
                        : kept.length;
                }
            };
            const serializeFinalResult = (candidate: unknown): string => {
                let finalCandidate = candidate;
                if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
                    const decorated = { ...(candidate as Record<string, unknown>) };
                    const isListVault = toolCall.name === 'list' && decorated.scope !== 'memory';
                    const isSearchVault = toolCall.name === 'search' && decorated.scope !== 'memory';
                    if (agent && (isListVault || isSearchVault)) filterListing(decorated);
                    if (aliasNote) decorated.alias_note = aliasNote;
                    if (decorated.isError !== true && toolResultStatus(decorated) === 'error') decorated.isError = true;
                    finalCandidate = decorated;
                }
                if (finalCandidate === 'B' && _isBudgetedReadTextResult(toolCall.name, args, finalCandidate)) return 'B';
                return JSON.stringify(finalCandidate) ?? '';
            };
            const builtInContext: BuiltinToolExecutionContext & { canDiscloseDetails?: () => boolean } = {
                ...(tool.source === 'built-in' && toolCall.name === 'delegate' && opts.parentConversation
                    ? { parentConversation: opts.parentConversation } : {}),
                ...(tool.source === 'built-in' && (toolCall.name === 'delegate' || toolCall.name === 'sub_agent') && opts.conversationModel
                    ? { conversationModel: opts.conversationModel } : {}),
                resultBudgetChars: requestedResultBudgetChars,
                effectiveResultBudgetChars,
                shouldAbort,
                abortSignal: opts.abortSignal,
                canDiscloseDetails: () => {
                    const current = invocationAgentName ? this.plugin.agentManager?.getAgent(invocationAgentName) : null;
                    return !scopeFolders && !!current && current.name === agent.name && current.admin_access === true;
                },
                authorizeFolderCreate: (path) => {
                    const axis = this.toolRegistry.checkToolAxis?.(agent, 'create_folder');
                    if (axis && !axis.allowed) return { allowed: false, reason: tm('perm.tool_disabled', { tool: 'create_folder' }) };
                    return this.plugin.permissionSystem.checkPermission(agent, 'vault.create_folder', path, { autonomy, scopeFolders });
                },
                agentKnown: toolCall.name !== 'obsidian_app' || args.action !== 'render_check' || !!agentName,
                hasTool: name => this.toolRegistry.getTool(name)?.source === 'built-in'
                    && this.toolRegistry.checkToolAxis?.(agent, name).allowed === true
                    && (opts.callerToolNames?.includes(name) ?? (!opts.subRunContext && (opts.delegationDepth ?? 0) === 0)),
                authorizeFileRead: (canonicalPath) => {
                    if (typeof canonicalPath !== 'string' || canonicalPath.length === 0) {
                        return { allowed: false, reason: tm('security.invalid_path') };
                    }
                    const current = toolCall.name === 'obsidian_app'
                        ? (invocationAgentName ? this.plugin.agentManager?.getAgent(invocationAgentName) : null) : agent;
                    if (!current || current.name !== agent.name) return { allowed: false, reason: tm('perm.no_agent') };
                    return this.plugin.permissionSystem.checkPermission(
                        current,
                        'vault.read',
                        canonicalPath,
                        { autonomy, scopeFolders },
                    );
                },
                serializeFinalResult,
                mayContainReadable: (folder) => {
                    const hasScope = !!scopeFolders;
                    if (AccessGuard.isNoGoFor(agent, folder, hasScope)) return false;
                    if (hasScope && !entriesReachBelow(folder, scopeFolders)) return false;
                    const seesAll = hasScope ? agent.admin_access === true || agent.permissions?.guidance_mode === true
                        : AccessGuard.seesWholeVault(agent);
                    return seesAll || entriesReachBelow(folder, AccessGuard._normalizeEntries(agent.focusFolders));
                },
                filterByAccess: <T>(items: T[]): T[] => {
                    accessFiltered = true;
                    return visibleOnly(items);
                },
            };
            if (shouldAbort()) return { success: false, error: tm('chat.substrip.status_aborted') };
            if (opts.onExecutionStart) {
                try {
                    opts.onExecutionStart();
                } catch (error) {
                    log.error('MCPClient', `onExecutionStart callback failed for ${toolCall.name}:`, error);
                }
            }
            if (shouldAbort()) return { success: false, error: tm('chat.substrip.status_aborted') };
            let result = await (tool.source === 'user' && tool.executeProvider
                ? tool.executeProvider(argsWithContext, invocationAgentName, opts.abortSignal)
                : tool.execute(
                argsWithContext,
                host.app,
                host.plugin,
                tool.source === 'built-in' ? builtInContext : undefined,
            )) as ToolExecutionResult;

            if (opts.abortSignal?.aborted) return { success: false, error: tm('chat.substrip.status_aborted') };
            if (isWriteTool && result && typeof result === 'object' && !Array.isArray(result)
                && toolResultStatus(result) !== 'error') {
                await this._recordWriteResult(
                    host,
                    approvalAgentName,
                    opts.subRunContext?.runId ?? null,
                    readSessionKey,
                    targetPath,
                    args,
                    writeKeepsFullKnowledge,
                    readToken,
                );
                const stateAfterWrite = targetPath ? await this._readVaultFileState(host, targetPath) : null;
                if (stateBeforeWrite && stateAfterWrite) {
                    this.ownWrites.record(ownWriteKey, this._vaultFileStateId(stateBeforeWrite), this._vaultFileStateId(stateAfterWrite));
                }
            }
            if (isDeleteTool && result && typeof result === 'object' && !Array.isArray(result)
                && toolResultStatus(result) !== 'error') {
                this.readBeforeWrite.forget(readSessionKey, approvalAgentName, targetPath, opts.subRunContext?.runId ?? null);
            }
            if (isMoveTool && result && typeof result === 'object' && !Array.isArray(result)
                && toolResultStatus(result) !== 'error') {
                await this._recordMoveResult(
                    host,
                    approvalAgentName,
                    opts.subRunContext?.runId ?? null,
                    readSessionKey,
                    typeof args.from === 'string' ? args.from : moveFromSnapshotPath,
                    typeof args.to === 'string' ? args.to : targetPath,
                    typeof args.mode === 'string' ? args.mode : null,
                    preMoveSnapshot,
                    readToken,
                );
            }
            if (draftWrite && result && typeof result === 'object' && toolResultStatus(result) !== 'error'
                && execution.kind === 'overlay-write') {
                result = { ...result, vault_effect: { kind: 'draft', draftId: execution.workspace.draftId },
                    draft_note: tm('subagent.draft.proposal_note') };
            }

            // 7b/7c. Modale review (IdeaReviewModal → _planStore) i ArtifactProgressModal
            // (polling chat_todo) SKASOWANE. Artefakty żywe mają approval w notatce (guziki B1) i live-widok
            // `todo` w czacie. Aliasy remapują stare wywołania na artifact_create / todo.

            // 7e. Przechwytywanie wyniku generowania obrazu do modala
            // podglądu SKASOWANE - generate_image zapisuje wynik prosto do vaulta.

            // 8. Whitelist post-filtering for list/search results.
            // `search` i `list` scope=vault filtrują wyniki whitelistą agenta (jak dawny
            // vault_list/vault_search). scope=memory NIE filtrujemy vault-whitelistą - to własna pamięć
            // agenta (bramkowana osobno uprawnieniem memory), inaczej wyniki znikałyby fałszywie.
            // `scopeFolders` tnie wyniki tak samo jak whitelista rodzica (koniunkcja) -
            // bez tego sub ze zwężonym `scope.folders` nie otworzyłby pliku spoza swojego kąta,
            // ale `search`/`list` i tak podałyby mu jego tytuł i fragment treści.
            const isListVault = toolCall.name === 'list' && result?.scope !== 'memory';
            const isSearchVault = toolCall.name === 'search' && result?.scope !== 'memory';
            if (agent && (isListVault || isSearchVault) && result && typeof result === 'object') {
                filterListing(result as Record<string, unknown>);
            }

            // Spis artefaktów jedzie tym samym filtrem co `list`/`search`.
            // `artifact_list` zwraca gotowe ścieżki notatek, więc agent ze zwężoną whitelistą (albo
            // sub ze `scope.folders`) nie może dostać nazw i ścieżek artefaktów spoza swojego kąta.
            if (agent && toolCall.name === 'artifact_list' && Array.isArray(result?.artifacts)) {
                result.artifacts = AccessGuard.filterResults(agent, result.artifacts, undefined, { scopeFolders });
                result.count = result.artifacts.length;
            }

            // Dołącz notę o przekierowaniu ze starej nazwy na `search`.
            if (aliasNote && result && typeof result === 'object' && !Array.isArray(result)) {
                result.alias_note = aliasNote;
            }

            // 8b. JEDEN punkt normalizacji porażki. Narzędzia wbudowane
            // mówią `{success:false, error}`, a catch niżej / artefakty / external MCP mówią
            // `{isError:true}`. Czat, historia i telemetria czytają jedną flagę, więc dopisujemy
            // ją tutaj - dla KAŻDEGO narzędzia, raz. Oryginalne pola zostają nietknięte
            // (`success`, `error`, `code`, `matches`, …): to nie jest podmiana kształtu, tylko
            // dołożenie znacznika. Reguła „co jest porażką" ma dokładnie jedną kopię -
            // `core/utils/toolResultStatus.ts` (czytają ją też czat i runner subów).
            if (result && typeof result === 'object' && !Array.isArray(result)
                && result.isError !== true && toolResultStatus(result) === 'error') {
                result.isError = true;
            }

            // Guard only future structurally marked full-read pages/text-search results.
            // Legacy read/search results and every unrelated tool retain their current behavior.
            if (tool.source === 'built-in'
                && _isBudgetedReadTextResult(toolCall.name, args, result)
                && ((result as unknown) === 'B' ? 1 : serializeFinalResult(result).length) > effectiveResultBudgetChars) {
                const budgetError = { success: false, code: 'budget_too_small', isError: true };
                const serializedError = JSON.stringify(budgetError);
                if (serializedError.length <= effectiveResultBudgetChars) return budgetError;
                return 'B';
            }

            if (toolCall.name === 'read' && args.scope !== 'memory' && _isRecord(result)
                && toolResultStatus(result) !== 'error' && result.success === true) {
                const readPath = targetPath || (typeof result.path === 'string' ? result.path : '');
                await this._recordReadResult(
                    approvalAgentName,
                    opts.subRunContext?.runId ?? null,
                    readSessionKey,
                    readPath,
                    result,
                    readToken,
                );
            }

            log.tool(toolCall.name, args, result);
            log.timing('MCPClient', `${toolCall.name} wykonanie`, toolStart);
            return result;

        } catch (error) {
            if (opts.abortSignal?.aborted) return { success: false, error: tm('chat.substrip.status_aborted') };
            if (error instanceof DraftError) return { isError: true, code: error.code, error: error.message };
            log.error('MCPClient', `${toolCall.name} BŁĄD:`, error);
            // Ten komunikat idzie MODELOWI i do transkryptu
            // tury, a komunikat wyjątku bywa całym zrzutem zdarzenia strumienia razem
            // z nagłówkiem `Authorization`. Ta sama maska, co w `SubAgentRunner` i w
            // `ExternalMcpManager` - jedna granica dla wszystkich odbiorców błędu.
            return {
                isError: true,
                error: maskSensitiveData(String((error as ErrLike).message ?? error))
            };
        } finally {
            releaseWriteTurn?.();
        }
    }

    /**
     * Helper to return tool definitions for AI.
     */
    formatToolsForAI(): unknown[] {
        return this.toolRegistry.getToolDefinitions();
    }

    /**
     * Parsuje tool_calls z odpowiedzi modelu. Deleguje do kanonicznego parsera
     * w modules/agent-loop (obsługuje 3 kształty: Anthropic content-blocks, root
     * tool_calls, choices[0].message.tool_calls + odsklejanie DeepSeek). Publiczne API
     * BEZ ZMIAN - wołacze zostają na `mcpClient.parseToolCalls(response)`.
     * @param response - odpowiedź modelu.
     * @returns płaskie tool calls `{id, name, arguments}`.
     */
    parseToolCalls(response: ModelResponse | null | undefined): ParsedToolCall[] {
        const knownToolNames = typeof this.toolRegistry?.getAllToolNames === 'function'
            ? this.toolRegistry.getAllToolNames()
            : [];
        return parseToolCallsCanonical(response, {
            knownToolNames,
            // Zachowaj dotychczasowe zachowanie: „znane" = registry.getTool(name) istnieje.
            isToolKnown: (name: string) => !!this.toolRegistry?.getTool?.(name)
        });
    }

    /**
     * Args alias resolver.
     *
     * Standardizes inputSchema property names per MCP_PORZADEK_v1:
     *   - `path`   = single file path (canonical)
     *   - `folder` = directory path (canonical)
     *   - `glob`   = glob pattern (canonical)
     *   - `query`  = search string (canonical)
     *
     * Legacy aliases accepted (add_text_to_image accepts image_path silently):
     *   - `image_path`, `file`, `filepath` → `path`
     *   - `dir`, `directory` → `folder`
     *   - `pattern` → `glob`
     *
     * @param args - tool call arguments
     * @param toolName - for logging context
     * @returns args with canonical names (legacy fields preserved for backward compat)
     */
    static normalizeArgsAliases(args: ToolCallArgs, toolName: string): ToolCallArgs {
        if (!args || typeof args !== 'object' || Array.isArray(args)) return args;

        const aliasMap = {
            image_path: 'path',
            file: 'path',
            filepath: 'path',
            dir: 'folder',
            directory: 'folder',
            pattern: 'glob',
        };

        const normalized = { ...args };
        for (const [legacy, canonical] of Object.entries(aliasMap)) {
            if (legacy in args && !(canonical in args)) {
                normalized[canonical] = args[legacy];
                if (!(toolName === 'add_text_to_image' && legacy === 'image_path')) {
                    log.warn('MCPClient', `[deprecated v3.0] ${toolName}: arg "${legacy}" → "${canonical}". Update tool inputSchema albo przekaz "${canonical}" bezposrednio.`);
                }
            }
        }

        return normalized;
    }
}
