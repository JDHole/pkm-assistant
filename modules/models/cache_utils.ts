import { DEFAULT_CHAT_MAX_TOKENS } from '../../config/defaultSettings.js';

/**
 * Slice ustawień, z którego czytamy limit odpowiedzi. Oba pola opcjonalne — user może nie mieć
 * ani nowego (`pkmAssistant.maxTokens`), ani globalnego (`pkmAssistant.chat.maxTokens`) wpisu.
 */
export type MaxTokensSettingsLike = {
    pkmAssistant?: {
        maxTokens?: Record<string, unknown>;
        chat?: { maxTokens?: unknown } | null;
    } | null;
} | null;

/** Argumenty `resolveOutputLimit` — wszystko opcjonalne, wołacze podają co mają. */
export type ResolveMaxOutputTokensArgs = {
    settings?: MaxTokensSettingsLike;
    platform?: string;
    modelId?: string;
    modelData?: { max_output_tokens?: unknown } | null;
};

/**
 * Kształt `usage` z odpowiedzi modelu. Każda platforma nazywa cache inaczej, stąd trzy warianty
 * tego samego pojęcia obok siebie.
 */
export type UsageLike = {
    prompt_tokens?: number | null;
    input_tokens?: number | null;
    output_tokens?: number | null;
    completion_tokens?: number | null;
    total_tokens?: number | null;
    prompt_tokens_details?: { cached_tokens?: number; cache_creation_tokens?: number } | null;
    cache_read_input_tokens?: number;
    cached_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_creation_tokens?: number;
} | null;

/** Metadane cache promptu — składane przez konsumentów promptu. */
export type CacheMetadata = {
    cached_tokens: number;
    cache_creation_tokens: number;
    total_input_tokens: number;
    savings_pct: number;
    savings_usd: number;
};

/** Limit, który wysyłamy dostawcy, gdy użytkownik nie wpisał własnego. */
export const MODEL_MAX_TOKENS_DEFAULTS = {
    anthropic: 16384,
    openai: 16384,
    xai: 8192,
    ollama: 4096,
    // Myślenie liczy się do tego limitu, a prosimy o budżet 8192 (`GEMINI_DEFAULT_THINKING_BUDGET`),
    // więc mniejszy limit potrafi nie zostawić nic na odpowiedź.
    gemini: 16384,
    // Groq liczy żądany limit do limitu tokenów na minutę, na zwykłym koncie 8 tys. na model.
    // Większa liczba odrzucałaby żądania, które dziś przechodzą.
    groq: 4096,
    // OpenRouter na czas żądania blokuje koszt całego limitu, a bez pola koszt własnego, nieznanego
    // nam pułapu. Mała jawna liczba nie odmawia kontom z niskim saldem.
    open_router: 4096,
};

/**
 * Dostawcy, którym limitu nie wysyłamy, dopóki użytkownik go nie wpisze: lepszy mają u siebie.
 * DeepSeek bez pola daje 8 tys. tokenów, a z myśleniem 64 tys. LM Studio bywa mostem do dużych
 * modeli i ma własne ustawienie długości odpowiedzi przy każdym modelu.
 */
const LIMIT_SET_BY_SERVER: ReadonlySet<string> = new Set(['deepseek', 'lm_studio']);

/** Nieznana platforma i nieznany model. */
const FALLBACK_MAX_TOKENS = 4096;

function positive(value: unknown): number | undefined {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : undefined;
}

/**
 * Limit wpisany w polu ogólnym; `undefined` = nie ustawiono.
 *
 * W pliku ustawień nie da się odróżnić fabrycznego 4096 od wpisanego ręcznie, więc ta liczba zawsze
 * znaczy „nie ustawiono". Rozstrzygamy to przy odczycie, bez migracji: drugie urządzenie ze starszą
 * wersją i tak zapisałoby 4096 z powrotem.
 */
export function readGlobalOutputLimit(settings: MaxTokensSettingsLike | undefined): number | undefined {
    const limit = positive(settings?.pkmAssistant?.chat?.maxTokens);
    return limit === DEFAULT_CHAT_MAX_TOKENS ? undefined : limit;
}

/**
 * Limit odpowiedzi dla pary platforma/model; `undefined` = nie wysyłamy go wcale.
 * Kolejność: pole dostawcy, pole ogólne, limit dostawcy z {@link MODEL_MAX_TOKENS_DEFAULTS}.
 */
export function resolveOutputLimit({ settings = {}, platform = '', modelId = '', modelData = {} }: ResolveMaxOutputTokensArgs = {}): number | undefined {
    const chosen = positive(settings?.pkmAssistant?.maxTokens?.[platform]) ?? readGlobalOutputLimit(settings);
    if (chosen !== undefined) return chosen;
    if (Object.hasOwn(MODEL_MAX_TOKENS_DEFAULTS, platform)) return MODEL_MAX_TOKENS_DEFAULTS[platform as keyof typeof MODEL_MAX_TOKENS_DEFAULTS];
    if (LIMIT_SET_BY_SERVER.has(platform)) return undefined;

    // Platformy nie znamy, więc zostaje nazwa modelu.
    const key = String(modelId || '').toLowerCase();
    if (key.includes('claude')) return MODEL_MAX_TOKENS_DEFAULTS.anthropic;
    if (key.includes('grok')) return MODEL_MAX_TOKENS_DEFAULTS.xai;
    if (key.includes('gemini')) return MODEL_MAX_TOKENS_DEFAULTS.gemini;
    if (key.includes('gpt-4o') || key.includes('gpt-5') || key.includes('gpt-6')) return MODEL_MAX_TOKENS_DEFAULTS.openai;

    return positive(modelData?.max_output_tokens) ?? FALLBACK_MAX_TOKENS;
}

/** To samo dla dostawcy, który limit wysyła zawsze. */
export function resolveMaxOutputTokens(args: ResolveMaxOutputTokensArgs = {}): number {
    return resolveOutputLimit(args) ?? FALLBACK_MAX_TOKENS;
}

// `export` zdjęty z obu — jedyny wołacz każdej jest w tym pliku (`buildCacheMetadata`
// niżej). Barrel `index.ts` ich nie eksportuje.
function getCachedTokensFromUsage(usage: UsageLike = {}): number {
    return Number(
        usage?.prompt_tokens_details?.cached_tokens
        || usage?.cache_read_input_tokens
        || usage?.cached_tokens
        || 0
    ) || 0;
}

function getCacheCreationTokensFromUsage(usage: UsageLike = {}): number {
    return Number(
        usage?.cache_creation_input_tokens
        || usage?.prompt_tokens_details?.cache_creation_tokens
        || usage?.cache_creation_tokens
        || 0
    ) || 0;
}

export function buildCacheMetadata(usage: UsageLike = {}): CacheMetadata {
    const cachedTokens = getCachedTokensFromUsage(usage);
    const totalInputTokens = Number(usage?.prompt_tokens || usage?.input_tokens || 0) || 0;
    const cacheCreationTokens = getCacheCreationTokensFromUsage(usage);
    const savingsPct = totalInputTokens > 0 ? Math.round((cachedTokens / totalInputTokens) * 100) : 0;
    return {
        cached_tokens: cachedTokens,
        cache_creation_tokens: cacheCreationTokens,
        total_input_tokens: totalInputTokens,
        savings_pct: savingsPct,
        savings_usd: 0,
    };
}
