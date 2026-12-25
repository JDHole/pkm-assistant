/**
 * Model Resolver — centralna fabryka modelu czatu dla wszystkich ról.
 *
 * Drabinka resolucji:
 * 1. `agent.models[role]` (nadpisanie per agent)
 * 2. default z biblioteki modeli dla roli
 * 3. legacy: `pkmAssistant.chat.platform` + `pkmAssistant.chat.models[platform]`
 * 4. `null` (nic nie skonfigurowano)
 *
 * Klucze API zawsze z jednej puli: `pkmAssistant.chat.apiKeys[platform]`; dostawca z kontem
 * (`needsAccount`) bierze zamiast klucza wpis z `env.config.chat.accounts`.
 *
 * Instancja powstaje przez `createChatModel(deps)` z `env.config.chat` (rejestr dostawców
 * + klient HTTP + transport strumienia). Typy — `contracts.ts`.
 */
import { log } from '../../core/utils/Logger.js';
import { t } from '../../core/i18n/index.js';
import { createChatModel } from './ChatModel.js';
import { acquireSlot } from './requestGate.js';
import { PROVIDER_INFO, resolveProvider } from './registry.js';
import { resolveOutputLimit } from './cache_utils.js';
import type {
    ChatModel,
    ChatModelDeps,
    ChatSettingsSlice,
    DelegateConfigLike,
    ModelLibraryEntry,
    ModelAvailability,
    ModelOverride,
    ModelRef,
    ModelRole,
    ModelInfo,
    ModelSelection,
    PkmModelSettings,
    ProviderAccount,
    ProviderId,
    ResolverAgentLike,
    ResolverPluginLike,
} from './contracts.js';

export type {
    ChatSettingsSlice,
    DelegateConfigLike,
    ModelLibraryEntry,
    ModelOverride,
    ModelRole,
    PkmModelSettings,
    ResolverAgentLike,
    ResolverPluginLike,
};

/**
 * Seam testowy: podmiana fabryki instancji modelu.
 *
 * Testy resolvera i `DelegateTool` badają DRABINKĘ (która platforma, który model, ile razy
 * powstała instancja), nie zachowanie modelu — dlatego wstrzykują tu własną atrapę zamiast
 * budować prawdziwy `ChatModel` z transportem. `reset()` przywraca produkcyjną fabrykę.
 */
type ChatModelFactory = (deps: ChatModelDeps) => ChatModel;
let _chatModelFactory: ChatModelFactory = createChatModel;

export const __test__ = {
    setChatModelFactory(fn: ChatModelFactory): void {
        _chatModelFactory = fn;
    },
    reset(): void {
        _chatModelFactory = createChatModel;
    },
    getCacheSize(): number {
        return _cache.size;
    },
    hasPlaintextKeyInVersions(secret: string): boolean {
        for (const entry of _keyVersions.values()) {
            if (entry.hash === secret) return true;
        }
        return false;
    },
};

/** Cache for model instances — jedna bieżąca konfiguracja per (agent, rola, platforma), twardy limit wpisów. */
const MAX_CACHE_ENTRIES = 16;
const _cache = new Map<string, { signature: string; model: ChatModel }>();
const _keyVersions = new Map<string, { hash: string; version: number }>();
let _cacheEpoch = 0;

/**
 * Synchroniczny skrót klucza API (dwa niezależne 32-bitowe FNV-1a + długość):
 * `createModelForRole` i `getModelConfigSignature` muszą być synchroniczne (bez `await` na WebCrypto)
 * i działać w przeglądarce bez `node:crypto`. Pozwala wykryć zmianę sekretu bez trzymania jawnego klucza w pamięci.
 */
function hashApiKey(key: string | undefined): string {
    if (key === undefined) return 'undef';
    if (key === '') return 'empty';
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < key.length; i++) {
        const c = key.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    }
    return `${key.length}:${h1.toString(36)}:${h2.toString(36)}`;
}

function keyVersion(platform: string, key: string | undefined): number {
    const hash = hashApiKey(key);
    const previous = _keyVersions.get(platform);
    if (previous && previous.hash === hash) return previous.version;
    const version = (previous?.version ?? 0) + 1;
    _keyVersions.set(platform, { hash, version });
    return version;
}

/**
 * Default models per platform — legacy fallback (Step 4, pre-modelLibrary settings).
 *
 * Dla starego `data.json` albo ręcznie wpisanego klucza bez wybranego modelu, resolucja
 * platformy bez wpisu w tej mapie cicho wraca `null` (log.debug, nie error) — platformy z
 * wpisem dostają sensowny default. `xai` bierze DOKŁADNIE `default_model` z własnego adaptera
 * (`adapters/xai_chat_adapter.ts`) — to samo, co user zobaczy jako pierwszą pozycję dropdownu,
 * gdyby skonfigurował platformę od nowa. (`google`/`azure`/`custom` nie mają wpisu — martwe
 * adaptery skreślone razem z kluczem dispatchu; `gemini` ma wpis od zawsze, patrz gotcha 15
 * w CLAUDE.md.)
 */
export const DEFAULT_MODELS: Readonly<Record<string, string>> = {
    anthropic: 'claude-sonnet-5-5',
    openai: 'gpt-4o',
    gemini: 'gemini-1.5-pro',
    groq: 'llama-3.3-70b-versatile',
    deepseek: 'deepseek-chat',
    open_router: 'anthropic/claude-sonnet-4-20250514',
    ollama: 'llama3',
    lm_studio: 'default',
    xai: 'grok-3-mini-beta',
    chatgpt: 'gpt-6.2-sol',
};

/**
 * Get all models configured for a given role from the model library.
 * @param pkmSettings - obiekt settings.pkmAssistant
 * @param role - legacy names are accepted for one release
 */
export function getModelsForRole(pkmSettings: PkmModelSettings | null | undefined, role: ModelRole): ModelLibraryEntry[] {
    const libraryRole = role === 'researcher' ? 'minion' : role;
    return pkmSettings?.modelLibrary?.[libraryRole] || [];
}

/**
 * Get the default model for a given role from the model library.
 * Returns the entry marked isDefault, or the first entry, or null.
 * @param pkmSettings - obiekt settings.pkmAssistant
 */
// `export` zdjęty — jedyny wołacz jest w tym pliku (Krok 3 drabinki niżej). Barrel `index.ts`
// jej nie eksportuje.
function getDefaultModelForRole(pkmSettings: PkmModelSettings | null | undefined, role: ModelRole): ModelLibraryEntry | null {
    const models = getModelsForRole(pkmSettings, role);
    if (models.length === 0) return null;
    return models.find(m => m.isDefault) || models[0];
}

/**
 * Detect platform from API keys in the `pkmAssistant.chat` slice
 * @param chat - slice `pkmAssistant.chat`
 */
export const PLATFORM_DETECTION_ORDER: readonly string[] = [
    'anthropic', 'openai', 'deepseek', 'gemini', 'groq', 'xai', 'open_router', 'ollama', 'lm_studio',
];

function _detectPlatform(chat: ChatSettingsSlice): string | null {
    for (const p of PLATFORM_DETECTION_ORDER) {
        if (chat.apiKeys?.[p] || p === 'ollama' || p === 'lm_studio') return p;
    }
    return null;
}

/**
 * `ModelOverride` (string "platforma/model" or `{platform, model}`) → plain string, or ''.
 * Small LOCAL copy of the normalization `modules/agents/profile/modelFieldSync.ts` does for
 * the same shape — `models` cannot import from `agents` (agents already imports `models`;
 * the reverse would create a cycle), so this stays a standalone one-off instead of a shared
 * helper. Used only by Step 4b (last-resort sub-role fallback).
 */
function normalizeAgentModelOverride(value: ModelOverride | undefined | null): string {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (value.platform && value.model) return `${value.platform}/${value.model}`;
    return '';
}

type EffectiveRole = Exclude<ModelRole, 'researcher' | 'sub_worker'>;

interface ResolvedModelConfig {
    agentName: string;
    effectiveRole: EffectiveRole;
    isSubWorker: boolean;
    platform: string;
    modelId: string;
    apiKey: string | undefined;
    account: ProviderAccount | undefined;
    endpoint: string | undefined;
    agent: ResolverAgentLike;
    maxOutputTokens: number | undefined;
    temperature: number | undefined;
    keepAlive: string | undefined;
    signature: string;
}

/**
 * Sama drabinka: który model wychodzi i z którego stopnia. Nie pyta o klucz ani o dostawcę,
 * dzięki czemu interfejs może nazwać także model, którego teraz nie da się użyć.
 */
function resolveLadder(
    plugin: ResolverPluginLike,
    role: ModelRole,
    agent: ResolverAgentLike,
    delegateConfig: DelegateConfigLike,
    pinnedModel: ModelRef | undefined,
    logDeprecation: boolean,
): (ModelSelection & { effectiveRole: EffectiveRole; isSubWorker: boolean }) | null {
    const env = plugin?.env;
    if (!env) return null;

    if (logDeprecation && role === 'minion') {
        log.debug('ModelResolver', '[deprecated v2.1] modelRole "minion" -> "researcher"');
    }

    // Normalize legacy alias: 'researcher' → 'minion' (nazwa slotu w bibliotece modeli).
    const normalizedRole = role === 'researcher' ? 'minion' : role;
    // `sub_worker` = sub klasy rodzica. Do RESOLUCJI udaje `main` (ta sama drabinka, ten sam
    // model co czat), ale nadal jest subem — dlatego pamiętamy o tym osobną flagą i niżej
    // wymuszamy świeżą instancję (współdzielenie instancji z czatem = wyścig na `stream()`).
    const isSubWorker = normalizedRole === 'sub_worker';
    const effectiveRole = isSubWorker ? 'main' : normalizedRole;

    const chat: ChatSettingsSlice = env.settings?.pkmAssistant?.chat || {};
    const pkm: PkmModelSettings = env.settings?.pkmAssistant || {};

    const allowAgentOverrides = pkm.useDeviceModels !== true;

    // --- Resolution chain ---
    let platform: string | null = null;
    let modelId: string | null = null;
    let source: ModelSelection['source'] = 'settings';

    const isRegisteredPlatform = (candidate: string): boolean =>
        Object.prototype.hasOwnProperty.call(PROVIDER_INFO, candidate)
        || (!!env.config?.chat?.providers && Object.prototype.hasOwnProperty.call(env.config.chat.providers, candidate));

    const supportsSlashModelIds = (candidate: string | null): boolean => {
        if (!candidate) return false;
        const providerInfo = env.config?.chat?.providers?.[candidate as ProviderId]?.info;
        if (typeof providerInfo?.modelIdsContainSlash === 'boolean') {
            return providerInfo.modelIdsContainSlash;
        }
        return Object.prototype.hasOwnProperty.call(PROVIDER_INFO, candidate)
            && PROVIDER_INFO[candidate as ProviderId].modelIdsContainSlash === true;
    };

    const applyOverride = (override: ModelOverride): void => {
        if (typeof override === 'string') {
            const slashIdx = override.indexOf('/');
            if (slashIdx > 0) {
                const prefix = override.slice(0, slashIdx);
                if (isRegisteredPlatform(prefix)) {
                    platform = prefix;
                    modelId = override.slice(slashIdx + 1);
                    return;
                }
                const targetPlatform = platform || chat.platform || _detectPlatform(chat);
                if (supportsSlashModelIds(targetPlatform)) {
                    modelId = override;
                    return;
                }
                platform = prefix;
                modelId = override.slice(slashIdx + 1);
                return;
            }
            modelId = override;
        } else {
            platform = override.platform || null;
            modelId = override.model || null;
        }
    };

    // A running sub-thread retains its already selected model, even after settings change;
    // a conversation keeps the model its user picked.
    // This trusted runtime argument is never read from YAML or tool arguments.
    if (pinnedModel) { applyOverride(pinnedModel); source = 'pinned'; }

    // Step 0 (tylko `sub_worker`): model z configu suba (YAML `model:`) wygrywa nad CAŁĄ
    // drabinką rodzica. Dla `sub_worker` „model rodzica" jest domyślnym wyborem, nie przymusem —
    // user, który jawnie wpisał model w SUB_AGENT.yaml, ma dostać dokładnie ten model.
    if (!modelId && allowAgentOverrides && isSubWorker && delegateConfig?.model) { applyOverride(delegateConfig.model); source = 'sub'; }

    // Step 1: Per-agent override. Top-level `agent.model` counts ONLY for the main role —
    // for sub roles it is the last resort (Step 4b), AFTER the model library. Otherwise any
    // agent with its own main model silently hijacks every sub role and the library's
    // sub-agent slot is dead configuration.
    const agentOverride = agent?.models?.[role]
        || agent?.models?.[effectiveRole]
        || (effectiveRole === 'main' ? agent?.model : null)
        || null;
    if (!modelId && allowAgentOverrides && agentOverride) { applyOverride(agentOverride); source = 'agent'; }

    // Step 2: Delegate config override (SUB_AGENT.yaml .model field)
    if (!modelId && allowAgentOverrides && delegateConfig?.model) {
        applyOverride(delegateConfig.model);
        source = 'sub';
    }

    // Step 3: Model Library default
    if (!modelId) {
        const libDefault = getDefaultModelForRole(pkm, effectiveRole);
        if (libDefault) {
            platform = platform || libDefault.platform;
            modelId = libDefault.model;
            source = allowAgentOverrides ? 'library' : 'device';
        }
    }

    // Step 4: Legacy fallback (pre-modelLibrary settings)
    if (!modelId) {
        if (effectiveRole === 'main') {
            platform = platform || chat.platform || _detectPlatform(chat);
            modelId = chat.models?.[platform as string] || DEFAULT_MODELS[platform as string] || null;
        } else if (effectiveRole === 'minion') {
            modelId = pkm.minionModel || null;
            platform = platform || pkm.minionPlatform || null;
        }
        // Slot 'master' (rola stratega) skasowany — żaden produkcyjny wołacz nie pytał o tę rolę.
    }

    // Step 4b: sub roles — top-level agent.model (legacy) OR normalized agent.models.main
    // (canon after the modelFieldSync migration, see modules/agents/profile/modelFieldSync.ts) as LAST
    // resort, so delegation still works when the user configured nothing sub-specific (no
    // library entry, no legacy slot). Both are normalized to the same "platform/model" string
    // shape before falling through to `applyOverride` — models CANNOT import from agents
    // (agents imports models; the reverse would cycle), so this is a small local copy of the
    // same normalization `modelFieldSync.ts` does, not a shared import.
    if (!modelId && allowAgentOverrides && effectiveRole !== 'main') {
        const lastResort = normalizeAgentModelOverride(agent?.model) || normalizeAgentModelOverride(agent?.models?.main);
        if (lastResort) { applyOverride(lastResort); source = 'agent_main'; }
    }

    // Step 5: If no platform yet, detect from keys
    if (!platform) {
        platform = chat.platform || _detectPlatform(chat);
    }

    if (!platform || !modelId || !modelId.trim()) {
        if (logDeprecation) log.debug('ModelResolver', `${role}: brak platformy lub modelu (platform=${platform}, model=${modelId})`);
        return null;
    }
    return { platform, model: modelId.trim(), source, effectiveRole, isSubWorker };
}

function resolveModelConfig(
    plugin: ResolverPluginLike,
    role: ModelRole,
    agent: ResolverAgentLike = null,
    delegateConfig: DelegateConfigLike = null,
    pinnedModel?: ModelRef,
    logDeprecation = false,
): ResolvedModelConfig | null {
    const selection = resolveLadder(plugin, role, agent, delegateConfig, pinnedModel, logDeprecation);
    const env = plugin?.env;
    if (!selection || !env) return null;
    const { platform, model: trimmedModelId, effectiveRole, isSubWorker } = selection;
    const chat: ChatSettingsSlice = env.settings?.pkmAssistant?.chat || {};
    const pkm: PkmModelSettings = env.settings?.pkmAssistant || {};

    // Bez tego `resolveProvider` niżej po cichu podstawiłby pierwszego dostawcę z rejestru.
    if ((pinnedModel || usesAccount(platform)) && !isProviderAvailable(plugin, platform)) return null;

    // Konto albo klucz z jednej globalnej puli. Klucza wpisanego pod nazwą dostawcy z kontem nie czytamy.
    const account = accountFor(plugin, platform);
    const apiKey = usesAccount(platform) ? undefined : chat.apiKeys?.[platform];
    if (getCredentialState(plugin, platform) !== 'available') {
        if (logDeprecation) log.debug('ModelResolver', `${role}: brak API key albo logowania dla ${platform}`);
        return null;
    }

    const agentName = agent?.name || '_global';
    const maxOutputTokens = resolveOutputLimit({ settings: env.settings, platform, modelId: trimmedModelId });
    const endpoint = chat.hosts?.[platform];
    const temperature = chat.temperature;
    const keepAlive = typeof pkm?.ollama_keep_alive === 'string' ? pkm.ollama_keep_alive : undefined;
    const signature = JSON.stringify([
        _cacheEpoch,
        agentName,
        effectiveRole,
        platform,
        trimmedModelId,
        keyVersion(platform, account ? account.signature() : apiKey),
        endpoint ?? null,
        maxOutputTokens ?? null,
        temperature ?? null,
        keepAlive ?? null,
    ]);

    return {
        agentName,
        effectiveRole,
        isSubWorker,
        platform,
        modelId: trimmedModelId,
        apiKey,
        account,
        endpoint,
        agent,
        maxOutputTokens,
        temperature,
        keepAlive,
        signature,
    };
}

/** Dostawca na logowaniu zamiast klucza (`needsAccount`). */
export function usesAccount(platform: string): boolean {
    return Object.prototype.hasOwnProperty.call(PROVIDER_INFO, platform) && PROVIDER_INFO[platform as ProviderId].needsAccount === true;
}

function accountFor(plugin: ResolverPluginLike, platform: string): ProviderAccount | undefined {
    return usesAccount(platform) ? plugin?.env?.config?.chat?.accounts?.[platform as ProviderId] : undefined;
}

function getCredentialState(plugin: ResolverPluginLike, platform: string): Exclude<ModelAvailability, 'no_provider'> {
    if (usesAccount(platform)) return accountFor(plugin, platform)?.state() ?? 'signed_out';
    return isLocalPlatform(platform) || plugin?.env?.settings?.pkmAssistant?.chat?.apiKeys?.[platform] ? 'available' : 'no_key';
}

/**
 * Zdanie dla człowieka, gdy ten dostawca działa na koncie, z którego nie da się teraz skorzystać; inaczej `null`.
 *
 * Sesja konta kończy się sama w trakcie pracy, więc sięgnięcie wtedy po inny model byłoby niezauważonym
 * wydatkiem. Kto przy braku modelu ma drugi wybór, pyta najpierw tutaj i przy zdaniu przestaje szukać.
 */
export function getAccountRefusal(plugin: ResolverPluginLike, platform: string | null | undefined): string | null {
    if (!platform || !usesAccount(platform)) return null;
    const state = getModelAvailability(plugin, platform);
    if (state === 'available') return null;
    return t(state === 'plan_off' ? 'model.chatgpt.plan_off' : 'model.chatgpt.signed_out');
}

/** Katalog modeli konta zalogowanego u tego dostawcy, z pamięci urządzenia; inni dostawcy go nie mają. */
export function getAccountModels(plugin: ResolverPluginLike, platform: string): ModelInfo[] | undefined {
    return accountFor(plugin, platform)?.models();
}

/** Nazwa modelu do pokazania użytkownikowi; bez katalogu konta zostaje identyfikator. */
export function getModelDisplayName(plugin: ResolverPluginLike, { platform, model }: ModelRef): string {
    return accountFor(plugin, platform)?.modelName?.(model) || model;
}

/** Czy `signed_out` znaczy, że logowanie wygasło, a nie że go na tym urządzeniu nie było. */
export function hasAccountSessionEnded(plugin: ResolverPluginLike, platform: string): boolean {
    return accountFor(plugin, platform)?.sessionEnded === true;
}

/** Znak bieżącego logowania u tego dostawcy, do porównania w {@link hasSignedInSince}. */
export function getAccountSignIn(plugin: ResolverPluginLike, platform: string): string | null {
    return accountFor(plugin, platform)?.signInId?.() ?? null;
}

/**
 * Czy od chwili `before` ktoś się zalogował i konto działa. Sam stan `available` tego nie dowodzi: serwer potrafi
 * odrzucić konto, które na tym urządzeniu nadal wygląda na zalogowane.
 */
export function hasSignedInSince(plugin: ResolverPluginLike, platform: string, before: string | null): boolean {
    return getModelAvailability(plugin, platform) === 'available' && getAccountSignIn(plugin, platform) !== before;
}

/** Stan albo katalog któregoś konta się zmienił. Zwraca odpięcie. */
export function onAccountChange(plugin: ResolverPluginLike, listener: () => void): () => void {
    const stops = Object.values(plugin?.env?.config?.chat?.accounts ?? {}).map(account => account?.onChange?.(listener));
    return () => { for (const stop of stops) stop?.(); };
}

function isProviderAvailable(plugin: ResolverPluginLike, platform: string): boolean {
    const providers = plugin?.env?.config?.chat?.providers;
    return !!providers && Object.prototype.hasOwnProperty.call(providers, platform);
}

/** Który model wyjdzie z drabinki dla tej roli i skąd się wziął; `null` = nic nie skonfigurowano. */
export function resolveModelSelection(
    plugin: ResolverPluginLike,
    role: ModelRole,
    agent: ResolverAgentLike = null,
    delegateConfig: DelegateConfigLike = null,
): ModelSelection | null {
    const found = resolveLadder(plugin, role, agent, delegateConfig, undefined, false);
    return found && { platform: found.platform, model: found.model, source: found.source };
}

/** Czy z tym dostawcą da się teraz rozmawiać, bez pytania sieci. */
export function getModelAvailability(plugin: ResolverPluginLike, platform: string): ModelAvailability {
    return isProviderAvailable(plugin, platform) ? getCredentialState(plugin, platform) : 'no_provider';
}

/**
 * Sygnatura bieżącej konfiguracji modelu dla danej roli (platforma, model, host, parametry,
 * wersja klucza, bez jawnego klucza) — spójna z kluczem pamięci resolvera.
 */
export function getModelConfigSignature(
    plugin: ResolverPluginLike,
    role: ModelRole,
    agent: ResolverAgentLike = null,
    delegateConfig: DelegateConfigLike = null,
    pinnedModel?: ModelRef,
): string | null {
    return resolveModelConfig(plugin, role, agent, delegateConfig, pinnedModel, false)?.signature ?? null;
}

/**
 * Create a ChatModel instance for a given role.
 *
 * @param plugin - PKM Assistant plugin instance
 * @param role - Model role
 * @param [agent] - Agent instance (for per-agent overrides)
 * @param [delegateConfig] - Sub-agent/delegate config — checks .model field for override
 * @param [callerSkipCache] - wołacz WYMUSZA świeżą instancję dla roli `main` (np. `chat_model.ts`
 *   gdy `skipCache` z `get_chat_model` trafia w gałąź agenta z WŁASNYM modelem — bez tej flagi
 *   dwa taby czatu tego samego agenta dzieliłyby jedną instancję adaptera w trakcie `stream()`,
 *   patrz gotcha 2 w CLAUDE.md). Rolom sub i tak zawsze skipuje (linia niżej) — ten parametr
 *   dokłada wymuszenie TEŻ dla `main`.
 * @param pinnedModel - trusted runtime selection: a frozen sub-thread, or the model the user chose
 *   for this conversation. Takes precedence over agent and device policy, and an unavailable one
 *   returns null instead of another model. Never supplied from YAML or LLM tool arguments.
 * @returns ChatModel instance or null
 */
export function createModelForRole(plugin: ResolverPluginLike, role: ModelRole, agent: ResolverAgentLike = null, delegateConfig: DelegateConfigLike = null, callerSkipCache = false, pinnedModel?: ModelRef): ChatModel | null {
    const resolved = resolveModelConfig(plugin, role, agent, delegateConfig, pinnedModel, true);
    if (!resolved) return null;
    const env = plugin?.env;
    if (!env) return null;

    const { agentName, effectiveRole, isSubWorker, platform, modelId, apiKey, account, endpoint, maxOutputTokens, temperature, keepAlive, signature } = resolved;

    // Cache check — skip for non-main roles: they may run in parallel,
    // and ChatModel.stream() is NOT safe for concurrent calls on same instance.
    // `sub_worker` rozwiązuje się JAK main (effectiveRole==='main'), ale biegnie równolegle
    // z czatem — musi dostać własną instancję, inaczej sub i czat dzielą jeden `stream()`.
    // `callerSkipCache` dokłada wymuszenie TEŻ dla `main` — bez tego dwie tury na roli main
    // (dwa taby, albo tura + konsolidacja pamięci w tle) zawsze dostawały TĘ SAMĄ instancję
    // z `_cache`, niezależnie od tego, co wołacz jawnie zażądał.
    const skipCache = (effectiveRole !== 'main') || isSubWorker || callerSkipCache;
    const slotKey = `${agentName}:${effectiveRole}:${platform}`;
    if (!skipCache) {
        const cached = _cache.get(slotKey);
        if (cached && cached.signature === signature && typeof cached.model?.stream === 'function') {
            log.debug('ModelResolver', `${role}: z CACHE → ${platform}/${modelId}`);
            return cached.model;
        }
    }

    // Create model
    const chatConfig = env.config?.chat;
    if (!chatConfig?.providers || !chatConfig.http || !chatConfig.transport) return null;

    try {
        // Znana platforma = wpis wprost z rejestru; NIEZNANA nazwa (`azure`/`custom`/
        // `google` ze starego `settings.json`) idzie przez fail-safe, który spada na PIERWSZY wpis.
        const provider = chatConfig.providers[platform as ProviderId]
            ?? resolveProvider(chatConfig.providers, platform);
        const network = account?.connect() ?? chatConfig;
        const model = _chatModelFactory({
            provider,
            ctx: {
                modelId,
                apiKey,
                endpoint,
                agentName: agent?.name,
                maxOutputTokens,
                temperature,
                keepAlive,
                ...(account ? { models: account.models() } : {}),
                log,
            },
            // Konto ma własną parę sieciową, bo to ona zna token; pozostali dostawcy dostają wspólną.
            http: network.http,
            transport: network.transport,
            gate: { acquireSlot },
            notices: env.notices,
            settings: env.settings ?? {},
        });
        if (!skipCache) {
            _cache.delete(slotKey);
            if (_cache.size >= MAX_CACHE_ENTRIES) {
                for (const oldest of _cache.keys()) {
                    _cache.delete(oldest);
                    break;
                }
            }
            _cache.set(slotKey, { signature, model });
        }
        // Log pokazuje rolę WOŁANĄ (sub_worker), nie tę, którą udaje przy resolucji (main) —
        // inaczej w logu nie da się odróżnić modelu czatu od modelu suba klasy rodzica.
        log.model(isSubWorker ? 'sub_worker' : effectiveRole, platform, modelId);
        return model;
    } catch (e) {
        log.warn('ModelResolver', `Nie udało się stworzyć modelu ${role}:`, e);
        return null;
    }
}

/**
 * Clear the model cache (call when settings change, agent switches, etc.)
 */
export function clearModelCache(): void {
    _cache.clear();
    _keyVersions.clear();
    _cacheEpoch += 1;
}

/** LOCAL platforms — data stays on user's machine */
export const LOCAL_PLATFORMS: readonly ProviderId[] = ['ollama', 'lm_studio'];

/**
 * Check if a platform runs locally (no data leaves user's machine).
 */
export function isLocalPlatform(platform: string): boolean {
    return (LOCAL_PLATFORMS as readonly string[]).includes(platform);
}
