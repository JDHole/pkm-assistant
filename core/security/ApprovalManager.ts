/**
 * ApprovalManager
 * Manages action approvals and "always approve" rules
 */
import { log } from '../utils/Logger.js';
import { classifyToolRisk } from './autonomy.js';
import type { ToolRiskLevel } from './autonomy.js';
import { getActionPermissionType } from './PermissionSystem.js';

/**
 * Jawny token „to wywołanie nie miało celu". Nie jest wieloznacznikiem —
 * pasuje wyłącznie do innego wywołania bez celu tej samej akcji. Nawiasy trójkątne gwarantują,
 * że żadna prawdziwa ścieżka vaultowa go nie udaje (`sanitizePath` ich nie produkuje).
 */
const NO_TARGET_TOKEN = '<bez-celu>';

/**
 * Jawny token „cel był DOSŁOWNĄ gwiazdką". Też nie jest
 * wieloznacznikiem — pasuje wyłącznie do innego wywołania z tym samym dosłownym celem.
 */
const STAR_TOKEN = '<gwiazdka>';

/**
 * Jawny token „reguła bez aktywnego agenta" (klucz Mapy `null`) w
 * serializacji `alwaysApproved`. JS koerciuje klucz obiektu `null` do stringa `"null"` przy
 * indeksowaniu (`obj[null] === obj['null']`), a `Object.entries()` przy WCZYTYWANIU oddaje
 * klucz z definicji jako STRING — Map<string|null,...> dostawałaby więc po restarcie klucz
 * string `"null"`, a `isAlwaysApproved(null,...)` (wołane z prawdziwym `null`) robi
 * `Map.get(null)` i by nie trafiał: reguła zapisana bez aktywnego agenta znikałaby po
 * restarcie Obsidiana. Ten sam wzorzec co `NO_TARGET_TOKEN`/`STAR_TOKEN` wyżej — jawny token
 * zamiast polegania na koercji property-key.
 */
const NO_AGENT_TOKEN = '<brak-agenta>';

/** Scope restricting a persistent approval rule to one tool, action, and risk level. */
export interface ApprovalRuleScope {
    toolName?: string | null;
    operationMode?: string | null;
    riskLevel?: ToolRiskLevel | null;
    isExternalTool?: boolean;
}

const SCOPE_TOKEN_PREFIX = '<zakres:';

/**
 * Tools whose approval key must also carry the operation mode.
 *
 * `write`/`vault_write` share one action type (`vault.write`) and one target for `replace`,
 * `patch`, `append` and `prepend` (all RED), but they have visibly different effects: only
 * `create`/`replace`/`patch` get a diff preview, and approving `patch` must not silently also
 * approve `append`/`prepend`.
 *
 * `todo` shares `vault.read` and an empty target for every mutation (`create`, `add`, `check`,
 * `uncheck`, `finish`) - all YELLOW - and `finish` deletes the whole list, so a rule from
 * `create` must not approve it.
 */
const MODE_SCOPED_TOOLS: ReadonlySet<string> = new Set(['write', 'vault_write', 'todo']);

/**
 * Legacy `<action>::<target>` keys that unambiguously belong to a single tool and a single risk level.
 * Ambiguous legacy keys (`vault.write`, `memory.write`, `delegate`, `vault.read`, `agent.message`,
 * `image.generate`, `artifact.read`, `app.open`) are intentionally absent and treated as no consent.
 */
const UNAMBIGUOUS_LEGACY_RULES: Readonly<Record<string, { tools: ReadonlySet<string>; risk: ToolRiskLevel }>> = {
    'vault.delete': { tools: new Set(['delete', 'vault_delete']), risk: 'red' },
    'vault.create_folder': { tools: new Set(['create_folder', 'vault_create_folder']), risk: 'yellow' },
    'web.search': { tools: new Set(['web_search']), risk: 'yellow' },
    'web.read': { tools: new Set(['web_read']), risk: 'yellow' },
    'artifact.create': { tools: new Set(['artifact_create']), risk: 'yellow' },
    'artifact.update': { tools: new Set(['artifact_update']), risk: 'yellow' },
    'app.state': { tools: new Set(['obsidian_app']), risk: 'green' },
};

function isValidRiskLevel(value: unknown): value is ToolRiskLevel {
    return value === 'green' || value === 'yellow' || value === 'red';
}

function hasRuleScope(scope?: ApprovalRuleScope): boolean {
    if (!scope) return false;
    return (typeof scope.toolName === 'string' && scope.toolName.trim().length > 0)
        || isValidRiskLevel(scope.riskLevel)
        || (typeof scope.operationMode === 'string' && scope.operationMode.trim().length > 0)
        || scope.isExternalTool === true;
}

function resolveScopeRisk(actionType: string, scope?: ApprovalRuleScope): ToolRiskLevel {
    if (isValidRiskLevel(scope?.riskLevel)) return scope.riskLevel;
    return classifyToolRisk({
        action: actionType,
        permissionType: getActionPermissionType(actionType),
        toolName: scope?.toolName ?? null,
        operationMode: scope?.operationMode ?? null,
        isExternalTool: scope?.isExternalTool === true || actionType === 'external.call',
    });
}

function externalTargetMatchesTool(target: string, toolName: string | null | undefined): boolean {
    if (!target) return false;
    if (!toolName) return true;
    if (target === toolName) return true;
    if (target.startsWith('provider:')) {
        try {
            const parsed: unknown = JSON.parse(target.slice('provider:'.length));
            return Array.isArray(parsed) && parsed.length === 2 && parsed[1] === toolName;
        } catch {
            return false;
        }
    }
    return false;
}

/**
 * Operation mode that belongs in the approval key for this tool, if any.
 *
 * A missing `write` mode means `replace` (the tool's own default), so a rule stored for a
 * `write` call without `mode` still covers the actual `replace` operation and nothing else.
 */
function scopeMode(tool: string, scope?: ApprovalRuleScope): string | null {
    if (!MODE_SCOPED_TOOLS.has(tool)) return null;
    const mode = typeof scope?.operationMode === 'string' ? scope.operationMode.trim() : '';
    if (!mode && (tool === 'write' || tool === 'vault_write')) return 'replace';
    return mode || null;
}

/** Jedna reguła ze starszej wersji ma postać `akcja::cel` (bez segmentu `<zakres:…>`). */
export interface ParsedApprovalRule {
    actionType: string;
    toolName: string | null;
    risk: ToolRiskLevel | null;
    mode: string | null;
    /** Czytelny cel: tokeny odwrócone, tablica JSON złożona separatorem ` → `. */
    target: string;
    legacy: boolean;
}

interface ApprovalRuleParts extends ParsedApprovalRule {
    /** Cel dokładnie tak, jak leży w zapisanym kluczu (przed odwróceniem tokenów). */
    rawTarget: string;
}

function unliteralTarget(raw: string): string {
    return raw.split(STAR_TOKEN).join('*').split('<<').join('<');
}

function readableTarget(raw: string): string {
    const text = unliteralTarget(raw.trim());
    if (!text || text === NO_TARGET_TOKEN) return '';
    if (text.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(text);
            if (Array.isArray(parsed)) {
                return parsed
                    .map(part => typeof part === 'string' ? part : JSON.stringify(part))
                    .join(' → ');
            }
        } catch {
            // Zwykła ścieżka zaczynająca się od `[` - zostaje tekstem.
        }
    }
    return text;
}

function parseApprovalRuleParts(rule: string): ApprovalRuleParts | null {
    const text = String(rule ?? '').trim();
    const separator = text.indexOf('::');
    if (separator <= 0) return null;

    const actionType = text.slice(0, separator);
    const rest = text.slice(separator + 2);

    if (!rest.startsWith(SCOPE_TOKEN_PREFIX)) {
        // Stara reguła nie ma zakresu, ale dla typów, które nadal mogą dopasować, ryzyko
        // jest jednoznaczne - pokazujemy je słowem także na liście.
        const risk = UNAMBIGUOUS_LEGACY_RULES[actionType]?.risk
            ?? (actionType === 'external.call' || actionType === 'vault.move' ? 'red' : null);
        return {
            actionType,
            toolName: null,
            risk,
            mode: null,
            target: readableTarget(rest),
            rawTarget: rest,
            legacy: true,
        };
    }

    const scopeEnd = rest.indexOf('>::');
    if (scopeEnd < 0) return null;
    let parsedScope: unknown;
    try {
        parsedScope = JSON.parse(rest.slice(SCOPE_TOKEN_PREFIX.length, scopeEnd));
    } catch {
        return null;
    }
    if (!Array.isArray(parsedScope) || (parsedScope.length !== 2 && parsedScope.length !== 3)) return null;

    // `Array.isArray` zawęża `unknown` do `any[]`; przepisujemy do `unknown[]`, żeby
    // odczyty elementów były `unknown`, a nie `any` (wymóg lintu i zasada repo).
    const scopeParts: unknown[] = parsedScope;
    const toolRaw = scopeParts[0];
    const riskRaw = scopeParts[1];
    const modeRaw = scopeParts[2];
    const toolName = typeof toolRaw === 'string' && toolRaw.trim() ? toolRaw.trim() : null;
    const risk = isValidRiskLevel(riskRaw) ? riskRaw : null;
    const mode = typeof modeRaw === 'string' && modeRaw.trim() ? modeRaw.trim() : null;
    // `risk` jest obowiązkowy; pusty `toolName` dopuszczamy, bo zakres może nieść sam poziom
    // ryzyka (`hasRuleScope`). Wtedy klucz nadal dopasowuje dokładnie takie samo wywołanie.
    if (!risk) return null;

    const rawTarget = rest.slice(scopeEnd + 3);
    return {
        actionType,
        toolName,
        risk,
        mode,
        target: readableTarget(rawTarget),
        rawTarget,
        legacy: false,
    };
}

/**
 * Rozkłada zapisany klucz reguły na części czytelne dla UI.
 * Zwraca `null` dla klucza, którego nie da się rozpoznać.
 */
export function parseApprovalRule(rule: string): ParsedApprovalRule | null {
    const parts = parseApprovalRuleParts(rule);
    if (!parts) return null;
    return {
        actionType: parts.actionType,
        toolName: parts.toolName,
        risk: parts.risk,
        mode: parts.mode,
        target: parts.target,
        legacy: parts.legacy,
    };
}

/**
 * Jedna odpowiedź na pytanie „czy ta zapisana reguła może jeszcze cokolwiek dopasować”.
 *
 * - reguła z zakresem (`<zakres:…>`) jest aktywna;
 * - stara reguła `akcja::cel` jest aktywna wyłącznie dla typów, które jednoznacznie wskazują
 *   narzędzie i ryzyko (`UNAMBIGUOUS_LEGACY_RULES`);
 * - `external.call::<narzędzie>` i `vault.move::<JSON>` zapisują się w starej formie także po
 *   zmianie formatu (ich cel już niesie dokładne narzędzie i tryb), więc zostają aktywne;
 *   ich warianty `::*` i `::<bez-celu>` nie dopasują już niczego.
 */
export function canApprovalRuleMatch(rule: string): boolean {
    const parts = parseApprovalRuleParts(rule);
    if (!parts) return false;
    if (!parts.legacy) return true;

    const rawTarget = parts.rawTarget.trim();
    if (parts.actionType === 'external.call' || parts.actionType === 'vault.move') {
        return rawTarget.length > 0 && rawTarget !== '*' && rawTarget !== NO_TARGET_TOKEN;
    }
    return Object.hasOwn(UNAMBIGUOUS_LEGACY_RULES, parts.actionType);
}

/**
 * Cel od wołacza to DOSŁOWNY TEKST — nigdy sterowanie.
 *
 * Dwa ciągi mają w kluczu reguły znaczenie sterujące: `*` (czyta go `isAlwaysApproved` jako
 * „dowolny cel") i `<bez-celu>`. Argumenty narzędzi pisze MODEL, więc oba dałoby się
 * podstawić z zewnątrz — `delete {path:"*"}` produkowało klucz `vault.delete::*`, czyli trwałą
 * zgodę na każde przyszłe kasowanie. Dlatego zanim cel wejdzie do klucza:
 *
 * 1. podwajamy `<` — nasze tokeny mają dokładnie jeden `<` na początku, więc cel od wołacza
 *    nie ma jak ich udawać (`'<bez-celu>'` → `'<<bez-celu>'`),
 * 2. każdą gwiazdkę zamieniamy na token — `akcja::*` nie powstaje z argumentu.
 *
 * Kolejność jest istotna: gdyby najpierw szła gwiazdka, krok 1 rozbiłby świeżo wstawiony token.
 * Przelicznik jest ten sam przy zapisie, sprawdzeniu i kasowaniu reguły, więc cel `*` dalej
 * pasuje sam do siebie — po prostu do NICZEGO poza sobą.
 */
function literalTarget(raw: string): string {
    return raw.split('<').join('<<').split('*').join(STAR_TOKEN);
}

/** Trzy wyjścia z pytania o zgodę. */
export type ApprovalOutcome = 'approve' | 'deny' | 'redirect';

/** Opis akcji, o którą pytamy usera (buduje go wołacz — dziś `MCPClient`). */
export interface ApprovalAction {
    /** Typ akcji, np. `vault.write` / `external.call`. */
    type: string;
    description?: string;
    targetPath?: string;
    /**
     * Wołacze (`MCPClient.invocationAgentName`, DiffModal) legalnie
     * podają `null` przy braku aktywnego agenta — runtime to toleruje (Map.get(null) = brak
     * reguł, fail-closed), więc typ przestaje kłamać, że agent zawsze jest.
     */
    agentName: string | null;
    preview?: string;
    /** Osobny cel reguły „zawsze" — dla narzędzi external prefiksowana nazwa narzędzia. */
    approvalTarget?: string;
    /**
     * Wołacz (dziś wyłącznie `MCPClient`, akcje `vault.write`) mówi modalowi „ta sesja MA
     * klucz (`origin.sessionPath`), pokaż checkbox «Nie pytaj więcej w tej sesji»". Brak pola
     * (albo `false`) = checkbox się nie pokazuje — bez klucza sesji nie ma czego pamiętać.
     */
    rememberAvailable?: boolean;
    /** Runtime cancellation, never persisted. */
    signal?: AbortSignal;
    /** Wołacze dokładają własne pola informacyjne dla modala (np. `toolName`, `args`). */
    [key: string]: unknown;
}

/** Kształt „nowy" wyniku modala. */
export interface ApprovalModalResult {
    result?: string;
    reason?: string;
    instruction?: string;
    /**
     * User zaznaczył „Nie pytaj więcej w tej sesji o zapisy do tego pliku" I kliknął Zatwierdź.
     * `true` TYLKO przy `result === 'approve'` z zaznaczonym checkboxem — nigdy przy `deny`,
     * `always` (ma już WŁASNĄ, trwałą pamięć) ani przy cichej ścieżce `isAlwaysApproved`
     * (ta w ogóle nie woła modala, więc pole zostaje `undefined`).
     */
    rememberForSession?: boolean;
}

/**
 * Handler zwraca obiekt (kształt nowy) ALBO goły string (kształt stary) — kod obsługuje oba
 * (`modalResult?.result || modalResult`), dlatego typ jest unią, a odczyty pól idą przez asercję.
 */
export type ApprovalHandlerResult = ApprovalModalResult | string | null | undefined;

/**
 * Zawężenie `unknown` PRZED odczytem pola (reguła repo: `as` dopiero PO walidacji, nigdy na
 * wiarę). `modalResult` bywa gołym stringiem (stary kształt handlera modala) - `typeof
 * modalResult === 'object'` samo z siebie przepuszcza też `null` (kwirk JS), więc drugi warunek
 * jest konieczny. Po obu warunkach TS zawęża `ApprovalHandlerResult` do `ApprovalModalResult`,
 * więc `.rememberForSession` czyta się bez castu.
 */
function readRememberForSession(modalResult: ApprovalHandlerResult): boolean {
    return typeof modalResult === 'object' && modalResult !== null && modalResult.rememberForSession === true;
}

/** Funkcja pokazująca modal zgody (wstrzykiwana z warstwy UI — core nie zna modala). */
export type ApprovalHandler = (
    app: unknown,
    action: ApprovalAction,
) => Promise<ApprovalHandlerResult> | ApprovalHandlerResult;

/** Wynik `requestApproval`. */
export interface ApprovalResult {
    result: ApprovalOutcome;
    reason?: string;
    instruction?: string;
    /** Patrz `ApprovalModalResult.rememberForSession` — przelot bez zmiany znaczenia. */
    rememberForSession?: boolean;
}

/** Slice ustawień, w którym mieszkają trwałe reguły „zawsze zezwalaj". */
export interface ApprovalStorage {
    alwaysApprovedRules?: Record<string, string[]>;
    /** Starsza nazwa klucza — czytana przy wczytywaniu dla kompatybilności. */
    alwaysApproved?: Record<string, string[]>;
}

/** Callback zapisu ustawień (może być async — wynik jest tylko obserwowany przez `.catch`). */
export type ApprovalStorageChangeHandler = (storage: ApprovalStorage) => unknown;

/** Wpis historii pytań o zgodę (bufor w pamięci, przycinany do `maxHistorySize`). */
export interface ApprovalHistoryEntry {
    timestamp: number;
    agentName: string | null;
    actionType: string;
    targetPath: string | undefined;
    description: string | undefined;
    result: string;
}

/** Opcje konstruktora. */
export interface ApprovalManagerOptions {
    storage?: ApprovalStorage;
    onChange?: ApprovalStorageChangeHandler;
}

export class ApprovalManager {
    private pendingOneTime = new Set<AbortController>();
    private disposed = false;
    // `declare` = sama deklaracja typu, zero emitu. Bez `private`,
    // bo to zwykłe pola instancji, po których chodzą wołacze w .js.
    declare app: unknown;
    declare storage: ApprovalStorage;
    declare onChange: ApprovalStorageChangeHandler | null;
    /** Agent -> Set of always-approved action patterns (klucz `null` = akcje bez agenta). */
    declare alwaysApproved: Map<string | null, Set<string>>;
    /** Approval history */
    declare history: ApprovalHistoryEntry[];
    declare maxHistorySize: number;
    declare approvalHandler: ApprovalHandler | null;

    /**
     * @param app - Obsidian App
     * @param options
     */
    constructor(app: unknown, options: ApprovalManagerOptions = {}) {
        this.app = app;
        this.storage = options.storage || {};
        this.onChange = typeof options.onChange === 'function' ? options.onChange : null;

        this.alwaysApproved = new Map();

        this.history = [];
        this.maxHistorySize = 500;
        this.approvalHandler = null;
        this.loadApprovals(this.storage);
    }

    setApprovalHandler(handler: ApprovalHandler | null): void {
        this.approvalHandler = typeof handler === 'function' ? handler : null;
    }

    /**
     * Request approval for an action
     * @param action - Action details
     */
    async requestApproval(action: ApprovalAction): Promise<ApprovalResult> {
        if (action.type === 'delegate.share_conversation' || action.type === 'app.screenshot') return this.requestOneTimeApproval(action);
        // Narzędzia zewnętrznych serwerów MCP niosą osobne `approvalTarget` (prefiksowana
        // nazwa narzędzia), żeby trwała reguła „zawsze" była per KONKRETNE narzędzie
        // (external.call::srv__tool), a nie za szeroka external.call::*. Dla pozostałych akcji
        // approvalTarget nie istnieje → fallback na targetPath (bez zmiany zachowania).
        const approvalTarget = action.approvalTarget ?? action.targetPath;
        const scope = this._extractScope(action);

        // Check if action is always approved for this agent
        if (this.isAlwaysApproved(action.agentName, action.type, approvalTarget, scope)) {
            this.logApproval(action, 'auto-approved');
            log.debug('ApprovalManager', 'Auto-approved:', action.type, approvalTarget);
            return { result: 'approve', reason: '' };
        }

        // Show approval modal — returns {result, reason?, instruction?}
        if (!this.approvalHandler) {
            throw new Error('ApprovalManager approval handler is not configured');
        }
        const modalResult = await this.approvalHandler(this.app, action);

        // Handle result (supports both old string and new object format)
        // Asercje, bo `modalResult` jest UNIĄ obiekt|string — wyrażenia zostają bez zmian.
        const resultKey = (modalResult as ApprovalModalResult | undefined)?.result || modalResult;
        const denyReason = (modalResult as ApprovalModalResult | undefined)?.reason || '';

        switch (resultKey) {
            case 'approve':
                this.logApproval(action, 'approved');
                return {
                    result: 'approve',
                    reason: '',
                    rememberForSession: readRememberForSession(modalResult),
                };

            case 'always':
                // Zapisujemy regułę per approvalTarget (external = prefiksowana nazwa narzędzia).
                this.addToAlwaysApproved(action.agentName, action.type, approvalTarget, scope);
                this.logApproval(action, 'always-approved');
                // Checkbox zaznaczony + „Zawsze zezwalaj" niesie TĘ SAMĄ intencję co checkbox +
                // Zatwierdź - user właśnie powiedział „nie pytaj więcej o TEN plik w tej sesji",
                // niezależnie od tego, który guzik zamknął modal. Bez tego druga bramka (krok 6b,
                // podgląd diffa) i tak pytałaby zaraz potem o TEN SAM zapis. Reguła „Zawsze
                // zezwalaj" (trwała, `alwaysApproved` wyżej) i zgoda sesyjna (efemeryczna,
                // `SessionWriteConsent` w `MCPClient`) to DWIE NIEZALEŻNE pamięci - ta druga
                // wygasa z sesją, więc nadanie jej tutaj nie jest zbędnym duplikatem.
                return {
                    result: 'approve',
                    reason: '',
                    rememberForSession: readRememberForSession(modalResult),
                };

            // Trzecia ścieżka — użytkownik zatrzymuje akcję i przekierowuje
            // agenta instrukcją. Przepuszczamy kształt {result:'redirect', instruction}.
            case 'redirect':
                this.logApproval(action, 'redirect');
                return { result: 'redirect', instruction: (modalResult as ApprovalModalResult | undefined)?.instruction || '' };

            case 'deny':
            default:
                this.logApproval(action, 'denied');
                return { result: 'deny', reason: denyReason };
        }
    }

    /** Sharing a conversation can never consume or create a persistent approval. */
    private requestOneTimeApproval(action: ApprovalAction): Promise<ApprovalResult> {
        if (this.disposed || action.signal?.aborted) return Promise.resolve({ result: 'deny', reason: 'cancelled' });
        if (!this.approvalHandler) return Promise.resolve({ result: 'deny', reason: 'handler_unavailable' });
        const handler = this.approvalHandler;
        const controller = new AbortController();
        this.pendingOneTime.add(controller);
        return new Promise(resolve => {
            let settled = false;
            const finish = (result: ApprovalResult) => {
                if (settled) return;
                settled = true;
                action.signal?.removeEventListener('abort', cancel);
                controller.signal.removeEventListener('abort', cancelled);
                this.pendingOneTime.delete(controller);
                // The history contains no preview, snapshot or consent capability.
                this.logApproval(action, result.result);
                resolve(result);
            };
            const cancel = () => controller.abort();
            const cancelled = () => finish({ result: 'deny', reason: 'cancelled' });
            action.signal?.addEventListener('abort', cancel, { once: true });
            controller.signal.addEventListener('abort', cancelled, { once: true });
            try {
                const response = handler(this.app, { ...action, signal: controller.signal, rememberAvailable: false });
                void Promise.resolve(response).then(value => {
                    const result = typeof value === 'string' ? value : value?.result;
                    if (result === 'approve' || (action.type === 'app.screenshot' && result === 'always')) finish({ result: 'approve', reason: '' });
                    else if (result === 'redirect') finish({ result: 'redirect', instruction: typeof value === 'object' ? value?.instruction || '' : '' });
                    else finish({ result: 'deny', reason: typeof value === 'object' ? value?.reason || '' : '' });
                }, () => finish({ result: 'deny', reason: 'handler_unavailable' }));
            } catch {
                finish({ result: 'deny', reason: 'handler_unavailable' });
            }
        });
    }

    /** Plugin unload closes pending one-time modals and rejects late approvals. */
    dispose(): void {
        this.disposed = true;
        for (const controller of this.pendingOneTime) controller.abort();
    }

    private _extractScope(action: ApprovalAction): ApprovalRuleScope | undefined {
        const scope: ApprovalRuleScope = {
            ...(typeof action.toolName === 'string' && action.toolName ? { toolName: action.toolName } : {}),
            ...(typeof action.operationMode === 'string' && action.operationMode ? { operationMode: action.operationMode } : {}),
            ...(isValidRiskLevel(action.riskLevel) ? { riskLevel: action.riskLevel } : {}),
            ...(action.isExternalTool === true ? { isExternalTool: true } : {}),
        };
        return hasRuleScope(scope) ? scope : undefined;
    }

    /**
     * Check if action is always approved
     * @param agentName
     * @param actionType
     * @param targetPath
     * @param scope
     */
    isAlwaysApproved(
        agentName: string | null,
        actionType: string,
        targetPath: string | undefined,
        scope?: ApprovalRuleScope,
    ): boolean {
        const agentRules = this.alwaysApproved.get(agentName);
        if (!agentRules) return false;

        // Create pattern key
        const patternKey = this.createPatternKey(actionType, targetPath, scope);

        // Check exact match. `canApprovalRuleMatch` jest tą samą regułą, której używa lista
        // reguł i ostrzeżenie - martwa zaszłość nie może zatwierdzić wywołania tylko dlatego,
        // że ktoś trzyma ją w ustawieniach.
        if (agentRules.has(patternKey) && canApprovalRuleMatch(patternKey)) return true;

        // When scope is provided, legacy `<action>::<target>` / `<action>::*` rules only apply
        // to unambiguous single-tool, single-risk actions; ambiguous legacy keys mean no consent.
        if (hasRuleScope(scope)) {
            const legacy = UNAMBIGUOUS_LEGACY_RULES[actionType];
            const tool = typeof scope?.toolName === 'string' ? scope.toolName.trim() : '';
            const risk = resolveScopeRisk(actionType, scope);
            if (!legacy || !legacy.tools.has(tool) || legacy.risk !== risk) {
                return false;
            }
            const legacyKey = this.createPatternKey(actionType, targetPath);
            if (agentRules.has(legacyKey) && canApprovalRuleMatch(legacyKey)) return true;
            if (!String(targetPath ?? '').trim()) return false;
            const wildcardKey = `${actionType}::*`;
            return agentRules.has(wildcardKey) && canApprovalRuleMatch(wildcardKey);
        }

        // Wieloznacznik `akcja::*` znaczy „dowolny CEL", więc wolno mu
        // pokryć wyłącznie wywołanie, które cel ma. Wywołanie BEZ celu ma własny, jawny klucz
        // (`akcja::<bez-celu>`) i musi trafić dokładnie w niego. Skutek uboczny: stara reguła
        // `akcja::*` zapisana jeszcze z pustego celu (np. `delegate`) przestaje pasować — user
        // klika „zawsze" raz jeszcze i dostaje regułę o właściwym znaczeniu.
        if (!String(targetPath ?? '').trim()) return false;

        // Check wildcard pattern (action type only)
        //
        // Ta gałąź obsługuje już WYŁĄCZNIE reguły zastane w ustawieniach
        // — `createPatternKey` nie potrafi wyprodukować `akcja::*` z celu podanego przez wołacza,
        // a innej drogi zapisu reguły nie ma (ekran reguł tylko listuje i kasuje). Zostaje, żeby
        // nie zmienić po cichu znaczenia tego, co user ma już na dysku; `loadApprovals` o takich
        // regułach ostrzega. Dokładasz kiedyś JAWNĄ drogę „zezwalaj na wszystko"? Ma prowadzić
        // stąd — z ekranu reguł, nie z modala, który opisuje jedno konkretne wywołanie.
        const wildcardKey = `${actionType}::*`;
        if (agentRules.has(wildcardKey) && canApprovalRuleMatch(wildcardKey)) return true;

        return false;
    }

    /**
     * Add rule to always approved
     * @param agentName
     * @param actionType
     * @param targetPath
     * @param scope
     */
    addToAlwaysApproved(
        agentName: string | null,
        actionType: string,
        targetPath: string | undefined,
        scope?: ApprovalRuleScope,
    ): void {
        if (!this.alwaysApproved.has(agentName)) {
            this.alwaysApproved.set(agentName, new Set());
        }

        const patternKey = this.createPatternKey(actionType, targetPath, scope);
        // Asercja, nie `?.`: linijkę wyżej wpis jest gwarantowany przez `has`/`set`.
        (this.alwaysApproved.get(agentName) as Set<string>).add(patternKey);

        log.debug('ApprovalManager', 'Added to always-approved:', agentName, patternKey);
        this.saveApprovals();
    }

    /**
     * Remove rule from always approved
     * @param agentName
     * @param actionType
     * @param targetPath
     */
    removeFromAlwaysApproved(agentName: string, actionType: string, targetPath: string | undefined): void {
        const agentRules = this.alwaysApproved.get(agentName);
        if (agentRules) {
            agentRules.delete(this.createPatternKey(actionType, targetPath));
            // Kasowanie musi sięgnąć też do reguł ZASTANYCH, zapisanych w formie dosłownej
            // (`akcja::*`). Ekran reguł rozbija wiersz po `::` i oddaje tu
            // surowy cel, więc bez tej linii user nie mógłby usunąć dokładnie tych reguł, które
            // ostrzeżenie każe mu przejrzeć. Kasowanie tylko zabiera uprawnienia — jest bezpieczne.
            agentRules.delete(`${actionType}::${String(targetPath ?? '').trim()}`);
            this.saveApprovals();
        }
    }

    /**
     * Usuwa dokładnie jeden zapisany klucz (pełny string), bez odtwarzania go z części.
     * Ekran reguł dostaje zapisany klucz z `getAllAlwaysApprovedRules` i musi umieć usunąć
     * zarówno nowe reguły z zakresem, jak i stare wpisy.
     */
    removeAlwaysApprovedRule(agentName: string | null, rule: string): void {
        const agentRules = this.alwaysApproved.get(agentName);
        if (agentRules?.delete(rule)) this.saveApprovals();
    }

    /** Usuwa wskazane reguły i zapisuje raz, zamiast raz na każdy wiersz. */
    removeAlwaysApprovedRules(rows: Array<{ agentName: string | null; rule: string }>): void {
        let changed = false;
        for (const row of rows) {
            const agentRules = this.alwaysApproved.get(row.agentName);
            if (agentRules?.delete(row.rule)) changed = true;
        }
        if (changed) this.saveApprovals();
    }

    /**
     * Load persistent rules from plugin settings.
     * Shape: { [agentName]: ["action::target"] }
     * @param storage
     */
    loadApprovals(storage: ApprovalStorage = {}): void {
        this.alwaysApproved.clear();
        const rulesByAgent = storage.alwaysApprovedRules || storage.alwaysApproved || {};
        /** Reguły wieloznaczne zastane w ustawieniach — do JEDNEGO ostrzeżenia niżej. */
        const legacyWildcards: string[] = [];
        for (const [agentName, rules] of Object.entries(rulesByAgent)) {
            if (!Array.isArray(rules)) continue;
            const clean = rules.filter(r => typeof r === 'string');
            for (const rule of clean) {
                // Ostrzeżenie dotyczy wyłącznie wieloznacznika, który NAPRAWDĘ może coś
                // dopasować - `vault.write::*` po tej zmianie nic już nie zatwierdzi.
                if (rule.endsWith('::*') && canApprovalRuleMatch(rule)) legacyWildcards.push(`${agentName}: ${rule}`);
            }
            // Odkręcamy sentinel z saveApprovals — inaczej reguła bez
            // agenta wraca pod kluczem Mapy STRING `NO_AGENT_TOKEN`, a `isAlwaysApproved(null,…)`
            // pyta o prawdziwy `null` i nigdy jej nie znajdzie.
            const key = agentName === NO_AGENT_TOKEN ? null : agentName;
            this.alwaysApproved.set(key, new Set(clean));
        }

        // `akcja::*` nie powstaje z celu podanego przez wołacza — więc każda taka reguła
        // W USTAWIENIACH jest zaszłością. Część mogła powstać z jednego kliknięcia
        // „Zawsze zezwalaj" na bezsensownym celu `*` albo na wywołaniu bez celu, a odróżnić
        // ich od świadomych nie da się. NIE kasujemy ich po cichu
        // — semantyka zastanych reguł zostaje bez zmian — ale user ma się o nich dowiedzieć
        // i przejrzeć je w Ustawienia → Bezpieczeństwo → „Approved actions".
        if (legacyWildcards.length) {
            log.warn(
                'ApprovalManager',
                `Zastane reguły „zawsze zezwalaj" obejmujące DOWOLNY cel (${legacyWildcards.length}) — przejrzyj je w Ustawieniach → Bezpieczeństwo: ${legacyWildcards.join(', ')}`,
            );
        }
    }

    /**
     * Persist rules back into settings and call the injected save callback.
     */
    saveApprovals(): void {
        const serialized: Record<string, string[]> = {};
        for (const [agentName, rules] of this.alwaysApproved.entries()) {
            // Klucz null idzie pod jawnym sentinelem (NO_AGENT_TOKEN),
            // nie pod koercją property-key `"null"` — inaczej loadApprovals nie ma jak go
            // odróżnić od agenta, który miałby taką samą literalną nazwę.
            const key = agentName === null ? NO_AGENT_TOKEN : agentName;
            serialized[key] = Array.from(rules);
        }
        this.storage.alwaysApprovedRules = serialized;
        if (this.onChange) {
            try {
                // Asercja + typ w callbacku: `onChange` bywa async, a kod tylko podgląda `.catch`.
                const result = this.onChange(this.storage) as Promise<unknown> | undefined;
                if (result?.catch) result.catch((e: unknown) => log.warn('ApprovalManager', 'Save failed:', e));
            } catch (e) {
                log.warn('ApprovalManager', 'Save failed:', e);
            }
        }
    }

    /**
     * Create pattern key for storage
     *
     * „Brak celu" i „dowolny cel" to DWIE różne rzeczy. Gdyby pusty `targetPath` zapadał
     * w `akcja::*` (wieloznacznik), jedno kliknięcie „Zawsze zezwalaj" na wywołaniu bez ścieżki
     * (a takie wywołanie i tak odbija się o walidację w narzędziu, więc user klika je spokojnie)
     * zapisywałoby regułę auto-zatwierdzającą KAŻDY przyszły zapis tego agenta. Brak celu ma
     * więc własny, jawny token, który nie pasuje do niczego innego.
     *
     * Druga połowa tej samej reguły: DOSŁOWNA gwiazdka z argumentu narzędzia
     * (`delete {path:"*"}`) mogłaby produkować klucz `akcja::*` — modal pokazywałby bezsensowny
     * cel, wywołanie i tak padałoby w walidacji narzędzia, więc user klikałby spokojnie
     * „Zawsze zezwalaj" i zapisywał trwałą zgodę na KAŻDY przyszły cel tej akcji. Cel przechodzi
     * przez `literalTarget`, więc **żaden wieloznacznik nie powstaje z celu podanego przez
     * wołacza** — `akcja::*` może przyjechać wyłącznie z reguł ZASTANYCH w ustawieniach (patrz
     * `loadApprovals`).
     * @private
     */
    createPatternKey(actionType: string, targetPath: string | undefined, scope?: ApprovalRuleScope): string {
        const target = String(targetPath ?? '').trim();
        const targetSegment = target ? literalTarget(target) : NO_TARGET_TOKEN;
        if (!hasRuleScope(scope)) {
            return `${actionType}::${targetSegment}`;
        }
        const risk = resolveScopeRisk(actionType, scope);
        const tool = typeof scope?.toolName === 'string' ? scope.toolName.trim() : '';
        // `external.call` with matching approvalTarget and `vault.move` already encode exact tool + RED risk.
        if (actionType === 'external.call' && risk === 'red' && externalTargetMatchesTool(target, tool)) {
            return `${actionType}::${targetSegment}`;
        }
        if (actionType === 'vault.move' && risk === 'red' && tool === 'move' && target.length > 0) {
            return `${actionType}::${targetSegment}`;
        }
        const mode = scopeMode(tool, scope);
        const scopeParts: Array<string> = mode ? [tool, risk, mode] : [tool, risk];
        return `${actionType}::${SCOPE_TOKEN_PREFIX}${JSON.stringify(scopeParts)}>::${targetSegment}`;
    }

    /**
     * Log approval to history
     * @private
     */
    logApproval(action: ApprovalAction, result: string): void {
        const entry: ApprovalHistoryEntry = {
            timestamp: Date.now(),
            agentName: action.agentName,
            actionType: action.type,
            targetPath: action.targetPath,
            description: action.description,
            result
        };

        this.history.push(entry);

        // Trim if needed
        if (this.history.length > this.maxHistorySize) {
            this.history = this.history.slice(-this.maxHistorySize / 2);
        }
    }

    /**
     * Get approval history
     * @param limit
     */
    getHistory(limit = 100): ApprovalHistoryEntry[] {
        return this.history.slice(-limit);
    }

    /**
     * Get always-approved rules for agent
     * @param agentName
     */
    getAlwaysApprovedRules(agentName: string): string[] {
        const rules = this.alwaysApproved.get(agentName);
        return rules ? Array.from(rules) : [];
    }

    /**
     * Get all persistent rules for Settings -> Security management UI.
     */
    getAllAlwaysApprovedRules(): Array<{ agentName: string | null; rule: string }> {
        const rows: Array<{ agentName: string | null; rule: string }> = [];
        for (const [agentName, rules] of this.alwaysApproved.entries()) {
            for (const rule of rules) rows.push({ agentName, rule });
        }
        return rows;
    }
}
