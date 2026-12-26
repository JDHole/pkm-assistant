import type { ParentConversationContext } from '../sub-agents/index.js';
import type { ModelRef } from '../models/index.js';
import type { DraftReviewContext } from '../vault-drafts/index.js';
/**
 * Central registry for all available MCP tools.
 *
 * Tool visibility (JEDNA OŚ NARZĘDZIOWA):
 * - Built-in servers map (BUILTIN_TOOL_MAP) defines which tools belong to which "logical server"
 *   (grupy w UI Uprawnień). Źródło prawdy nazw = manifesty `built-in-servers/*.manifest.js`.
 * - `core` is always-available (ask_user). Agent cannot remove it.
 * - `filterByAgent(agent)` = all built-in − `agent.disabled_tools[]` (negatywna lista). User MCP
 *   server tools (`tool.serverName`) dodatkowo gated pozytywną listą `mcp_servers` (opt-in).
 * - Regułę liczy JEDNA metoda — `checkToolAxis(agent, toolName)`. `filterByAgent` to jej
 *   przelot po rejestrze, a `MCPClient.executeToolCall` woła ją jako BRAMKĘ przed wykonaniem.
 *   Widoczność i egzekucja nie mogą się rozjechać, bo liczy je ten sam kod.
 */
import { log } from '../../core/utils/Logger.js';

/** Shared definition/execution gate; an external entry cannot impersonate a built-in name. */
export function isDraftToolAllowed(tool: { source?: string }): boolean { return tool.source === 'built-in'; }

/**
 * Kanoniczny kształt narzędzia w rejestrze. Właścicielem typu jest ToolRegistry —
 * fabryki `create*Tool()` i wrappery external MCP rejestrują obiekty tego kształtu.
 *
 * `execute` celowo jako METODA (nie pole funkcyjne): parametry metod są biwariantne nawet pod
 * `strictFunctionTypes`, więc narzędzie z konkretnym typem argumentów przypisuje się do rejestru
 * bez rzutowań, a wołacze (MCPClient) mogą podać `Record<string, unknown>`.
 * Index signature: narzędzia niosą pola dodatkowe (np. `contextExtractor`).
 */
export interface ToolDefinition {
    /** Unique name of the tool. */
    name: string;
    /** Description of what the tool does. */
    description: string;
    /** JSON Schema for the tool's input. */
    inputSchema: Record<string, unknown>;
    /**
     * Async function to execute the tool. Narzędzia built-in mogą przyjąć czwarty,
     * zaufany `BuiltinToolExecutionContext`; wrappery external MCP biorą tylko `args`.
     * Parametry 2-4 są tu opcjonalne, żeby OBJĄĆ wszystkie arności — implementacja może
     * deklarować je jako wymagane i konkretne (biwariancja metod), wołacz 1-argumentowy przejdzie.
     */
    execute(args: Record<string, unknown>, app?: unknown, plugin?: unknown, context?: BuiltinToolExecutionContext): Promise<unknown>;
    /** Narrow invocation bridge for in-process providers; never receives host/built-in context. */
    executeProvider?: (args: Record<string, unknown>, agentName: string | null, signal?: AbortSignal) => Promise<unknown>;
    /** Logical server this tool belongs to (for filterByAgent). */
    serverName?: string;
    /** 'built-in' | 'user' — narzędzia external MCP dostają 'user' (→ RED w classifyToolRisk). */
    source?: string;
    [extra: string]: unknown;
}

/** Trusted runtime context supplied only to built-in tool implementations. */
export interface BuiltinToolExecutionContext {
    draftReview?: DraftReviewContext;
    /** Recheck before move creates a missing parent, including after approval awaits. */
    authorizeFolderCreate?: (path: string) => { allowed: boolean; reason?: string };
    parentConversation?: ParentConversationContext;
    /** Only for delegation: the model the user picked for the calling conversation. */
    conversationModel?: ModelRef;
    /** Cap chosen by AgentLoop for the original tool name; 0 means no loop cap. */
    resultBudgetChars: number;
    /** Effective read/text envelope cap after the fixed 12000-character ceiling. */
    effectiveResultBudgetChars: number;
    /** Predicate bound to the current chat/sub-agent turn. */
    shouldAbort: () => boolean;
    /** Cooperative cancellation of the owning run, supplied outside model arguments. */
    abortSignal?: AbortSignal;
    adminAccess?: boolean;
    agentKnown?: boolean;
    /** Checks whether the calling agent can use a built-in tool suggested in a result. */
    hasTool?: (name: string) => boolean;
    /**
     * Filtr dostępu wołającego (No-Go, whitelist, zakres suba) dla `list`/`search` po vaultcie.
     * Narzędzie nakłada go na PEŁNY zbiór przed liczeniem i cięciem; wywołanie filtra mówi
     * klientowi, że podana przez narzędzie łączna liczba nie obejmuje ukrytych plików.
     */
    filterByAccess?: <T>(items: T[]) => T[];
    /** Re-checks a canonical vault path with the current agent, autonomy, and scope. */
    authorizeFileRead: (canonicalPath: string) => { allowed: boolean; reason?: string };
    /**
     * Czy pod tym folderem MOŻE leżeć coś czytelnego dla wołającego. `false` = nie wchodzić
     * (No-Go albo żaden wpis whitelisty/zakresu tam nie sięga). Nie zastępuje `authorizeFileRead`.
     */
    mayContainReadable?: (folderPath: string) => boolean;
    /** Serializes with MCP alias/error decorations applied exactly as for the final result. */
    serializeFinalResult: (result: unknown) => string;
}

/**
 * Minimalny widok agenta, jakiego potrzebuje filtr widoczności. Pola są `unknown`, bo pochodzą
 * z YAML-a usera — istniejące `Array.isArray` w kodzie zawężają je same.
 */
export interface ToolVisibilityAgent {
    disabled_tools?: unknown;
    mcp_servers?: unknown;
    effective_mcp_servers?: unknown;
}

/** Powód odmowy na osi narzędziowej agenta. */
export type ToolAxisDenialReason = 'disabled_tool' | 'server_not_opted_in';

/**
 * Werdykt osi narzędziowej agenta. Ten sam obiekt odpowiada na dwa pytania:
 * „czy pokazać narzędzie modelowi" (widoczność) i „czy wolno je wykonać" (egzekucja).
 */
interface ToolAxisDecision {
    allowed: boolean;
    /** Wypełniony tylko przy odmowie. */
    reason?: ToolAxisDenialReason;
    /** Serwer zewnętrzny, którego dotyczy odmowa `server_not_opted_in`. */
    serverName?: string;
}

const BUILTIN_TOOL_MAP: Record<string, string[]> = {
    app: ['obsidian_app'],
    core: ['ask_user'],
    // artifact_* (żywe artefakty, gatunek 1) + todo (gatunek 2). Stare chat_todo/idea_review/plan_review skasowane (aliasy w toolAliases.js).
    artifacts: ['artifact_create', 'artifact_read', 'artifact_update', 'artifact_list', 'todo'],
    // Narzędzia retrieval skonsolidowane w JEDNO `search` (scope vault/memory).
    // `search` żyje w serwerze `vault` — scope=memory bramkowane osobno uprawnieniem memory
    // (SearchTool), więc agent bez serwera `vault` nie dostaje dostępu do vaultu przez tylną furtkę.
    vault: [
        'read', 'view_image', 'check_syntax', 'write', 'list',
        'delete', 'move', 'create_folder', 'search'
    ],
    memory: [
        'memory_save', 'memory_delete'
    ],
    web: ['web_search', 'web_read'],
    multimodal: ['generate_image', 'add_text_to_image'],
    // `agent_message` OUT — poczta ma własny serwer `komunikator`.
    delegation: [
        'delegate', 'sub_agent', 'agent_delegate'
    ],
    // Serwer `skills` nie istnieje: skill_list/skill_execute skasowane.
    // Odkrywalność skilli = indeks w prompcie, przepis czytany przez `read`.
    // Komunikator v3 = trzy prymitywy poczty (Project Hub skasowany).
    komunikator: [
        'kom_send', 'kom_list', 'kom_read'
    ]
};

const ALWAYS_AVAILABLE_SERVER = 'core';

/**
 * Narzędzia UŚPIONE (2.3.0, "Czat bez ścian" jednostka E - werdykt właściciela: mechanizm
 * delegacji do innego agenta jako CAŁOŚĆ wraca dopiero jako inicjatywa 2.4+). Uśpienie, nie
 * wywalka: kod narzędzia, manifest `delegation.manifest.js` i klucze i18n ZOSTAJĄ nietknięte -
 * tylko WIDOCZNOŚĆ (`filterByAgent`, czyli to, co model dostaje w definicjach narzędzi) mówi
 * "nie". Sprawdzane PRZED `agent.disabled_tools[]`, więc żaden agent (nowy ani stary,
 * niezależnie od własnej listy wyłączonych narzędzi) nie dostaje `agent_delegate` w definicjach
 * narzędzi wysyłanych modelowi. `delegate` (sub-agenci) NIE jest tu - działa bez zmian.
 *
 * ⚠️ Świadomie NIE w `checkToolAxis` (bramka egzekucji `MCPClient.executeToolCall` woła).
 * Uśpienie tu jest decyzją PRODUKTOWĄ „nie oferujemy tego w menu", nie decyzją bezpieczeństwa
 * „agent nie ma prawa" - istniejące ścieżki, które i tak znają dokładną nazwę narzędzia i wołają
 * je przez `MCPClient.executeToolCall` (test integracyjny `AgentDelegateTool.test.ts`: zgoda
 * usera, maska sekretów, dzielony przełącznik z `kom_send`) mają dalej działać bez zmian -
 * dormant nie jest tu równoznaczne z "usunięte z egzekucji". Gdyby kiedyś trzeba było też
 * zablokować wywołanie po nazwie, ten sam Set wchodzi do `checkToolAxis` - patrz komentarz przy
 * `filterByAgent` niżej.
 */
const DORMANT_TOOLS = new Set<string>(['agent_delegate']);

export class ToolRegistry {
    declare tools: Map<string, ToolDefinition>;

    constructor() {
        this.tools = new Map();
    }

    /**
     * Registers a new tool.
     * @param tool - The tool definition ({name, description, inputSchema, execute, [serverName]}).
     */
    registerTool(tool: ToolDefinition) {
        if (!tool.name || !tool.description || !tool.inputSchema || !tool.execute) {
            log.error('ToolRegistry', 'Invalid tool definition:', tool);
            throw new Error(`Invalid tool definition for ${tool.name || 'unknown tool'}`);
        }

        // The composition root registers built-in factory results directly, without a source
        // field. Restore that trusted marker only for names in the built-in map. External MCP
        // always supplies source:'user', which must win even when a server spoofs a built-in name.
        if (tool.source === undefined && this.getBuiltinServerForTool(tool.name) !== null) {
            tool.source = 'built-in';
        }

        if (this.tools.has(tool.name)) {
            log.warn('ToolRegistry', `Tool ${tool.name} is already registered. Overwriting.`);
        }

        this.tools.set(tool.name, tool);
    }

    /**
     * Unregisters a tool by name — public API so external managers don't reach into
     * the private `this.tools` Map directly. Idempotent.
     * @returns true if a tool was present and removed, false otherwise.
     */
    unregisterTool(name: string): boolean {
        return this.tools.delete(name);
    }

    /**
     * Retrieves a tool by name.
     */
    getTool(name: string): ToolDefinition | null {
        return this.tools.get(name) || null;
    }

    /**
     * Returns all registered tools.
     */
    getAllTools(): ToolDefinition[] {
        return Array.from(this.tools.values());
    }

    /**
     * Returns all registered tool names.
     */
    getAllToolNames(): string[] {
        return Array.from(this.tools.keys());
    }

    /**
     * Returns tool definitions formatted for OpenAI function calling / AI consumption.
     */
    getToolDefinitions() {
        return this.getAllTools().map(tool => ({
            type: "function",
            function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema
            }
        }));
    }

    /**
     * Filters tools to those visible for the given agent (JEDNA OŚ NARZĘDZIOWA).
     *
     * Model:
     * - Narzędzia BUILT-IN: włączone, chyba że nazwa w `agent.disabled_tools[]` (negatywna lista;
     *   nowe narzędzie po update pluginu = domyślnie ON). `core` (ask_user) ZAWSZE ON, nieusuwalny.
     * - Narzędzia USEROWYCH serwerów MCP (tool.serverName spoza built-in): gated `disabled_tools`
     *   ORAZ pozytywną listą `mcp_servers` (opt-in per agent — connector przypięty do agenta).
     *   To oś TRANSITIONAL do prawdziwego klienta MCP; built-in jej NIE używa.
     * - Brak agenta / brak `disabled_tools` → nic nie wyłączone (semantyka negatywnej listy).
     *
     * To filtr WIDOCZNOŚCI (co model dostaje w definicjach narzędzi), a liczy go ta sama
     * metoda `checkToolAxis`, którą `MCPClient.executeToolCall` woła jako BRAMKĘ przed wykonaniem —
     * widoczność i egzekucja nie mogą się rozjechać, bo liczy je ten sam kod.
     *
     * Wyjątek: `DORMANT_TOOLS` (2.3.0, dziś `agent_delegate`) jest odcinane TU, PRZED
     * `checkToolAxis` - to jedyna świadoma różnica między widocznością a egzekucją w całym
     * module, bo dormant jest decyzją "nie oferujemy w menu", nie decyzją bezpieczeństwa (patrz
     * komentarz przy `DORMANT_TOOLS` wyżej).
     *
     * @param agent - Agent profile (`disabled_tools[]`, `mcp_servers[]`).
     */
    filterByAgent(agent: ToolVisibilityAgent | null | undefined): ToolDefinition[] {
        return this.getAllTools().filter(tool =>
            !DORMANT_TOOLS.has(tool.name) && this.checkToolAxis(agent, tool.name, tool).allowed);
    }

    /**
     * JEDNA REGUŁA OSI NARZĘDZIOWEJ.
     *
     * Ta metoda jest jedynym miejscem, w którym zapada decyzja „to narzędzie należy do agenta".
     * Woła ją `filterByAgent` (co model WIDZI w definicjach narzędzi) i woła ją
     * `MCPClient.executeToolCall` (co agentowi wolno WYKONAĆ) — gdyby reguła liczyła się tylko
     * w `filterByAgent`, model, który zna nazwę wyłączonego narzędzia (ze starej sesji,
     * z notatki, z transkryptu innego agenta), mógłby wołać je po nazwie bez żadnej bramki.
     *
     * Reguła:
     * - `core` (ask_user) — zawsze wolno, nieusuwalny;
     * - built-in — wolno, dopóki nazwy nie ma w `agent.disabled_tools[]` (negatywna lista);
     * - narzędzie serwera USEROWEGO / zewnętrznego (`tool.serverName`) — dodatkowo musi mieć
     *   opt-in: serwer w `agent.mcp_servers[]` (albo `effective_mcp_servers[]`, albo `*`).
     *
     * @param toolName - nazwa KANONICZNA (po rozwiązaniu aliasów) — inaczej alias byłby obejściem.
     * @param tool - narzędzie z rejestru, jeśli wołacz już je ma (oszczędza `getTool`); `undefined`
     *   = dociągnij z rejestru. Narzędzie nieznane rejestrowi nie jest tu odrzucane — o tym mówi
     *   osobny błąd „Tool not found" u wołacza.
     */
    checkToolAxis(
        agent: ToolVisibilityAgent | null | undefined,
        toolName: string,
        tool?: ToolDefinition | null,
    ): ToolAxisDecision {
        const disabled = new Set(Array.isArray(agent?.disabled_tools) ? agent.disabled_tools : []);
        const builtinServer = this.getBuiltinServerForTool(toolName);

        if (builtinServer === ALWAYS_AVAILABLE_SERVER) return { allowed: true }; // ask_user always on
        if (builtinServer) {
            return disabled.has(toolName)
                ? { allowed: false, reason: 'disabled_tool' }
                : { allowed: true };
        }

        // User MCP server tool (or orphan registered tool).
        if (disabled.has(toolName)) return { allowed: false, reason: 'disabled_tool' };
        const resolved = tool === undefined ? this.getTool(toolName) : tool;
        const serverName = resolved?.serverName;
        if (!serverName) return { allowed: true };

        const userServers = this._userConnectorWhitelist(agent);
        if (userServers === '*' || userServers.has(serverName)) return { allowed: true };
        return { allowed: false, reason: 'server_not_opted_in', serverName };
    }

    /** Skrót do `checkToolAxis(...).allowed` — dla wołaczy, których nie interesuje powód. */
    isToolAllowedForAgent(
        agent: ToolVisibilityAgent | null | undefined,
        toolName: string,
        tool?: ToolDefinition | null,
    ): boolean {
        return this.checkToolAxis(agent, toolName, tool).allowed;
    }

    /**
     * User-connector positive whitelist (transitional). Built-in servers ignored here.
     * @private
     * @returns '*' = all user servers visible (no whitelist / wildcard).
     */
    _userConnectorWhitelist(agent: ToolVisibilityAgent | null | undefined): Set<unknown> | '*' {
        if (!agent) return '*';
        const servers = Array.isArray(agent.effective_mcp_servers)
            ? agent.effective_mcp_servers
            : (Array.isArray(agent.mcp_servers) ? agent.mcp_servers : null);
        // Opt-in znaczy opt-in: agent BEZ listy serwerów nie przypiął żadnego konektora, więc
        // nie dostaje żadnego — traktowanie braku listy jako `'*'` dawałoby przepustkę na
        // wszystkie serwery zewnętrzne.
        if (!Array.isArray(servers)) return new Set();
        if (servers.includes('*')) return '*';
        return new Set(servers);
    }

    /**
     * Returns the built-in server name for a built-in tool, or null if not built-in.
     * Used for UI badges + manifest validation.
     */
    getBuiltinServerForTool(toolName: string): string | null {
        for (const [server, tools] of Object.entries(BUILTIN_TOOL_MAP)) {
            if (tools.includes(toolName)) return server;
        }
        return null;
    }

    /**
     * Returns the BUILTIN_TOOL_MAP (read-only). Useful for manifest generation + UI.
     */
    getBuiltinServerMap(): Record<string, string[]> {
        return BUILTIN_TOOL_MAP;
    }
}
