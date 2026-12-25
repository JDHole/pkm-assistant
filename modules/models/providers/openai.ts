/**
 * `modules/models/providers/openai.ts` — dostawca `openai`.
 *
 * Kształt czatu OpenAI 1:1, klucz w nagłówku `Authorization: Bearer`, prośba o rozliczenie
 * tokenów w streamie (`stream_options`) i klucz cache promptu budowany z nazwy agenta.
 *
 * Filtra znaczników `<think>` tu NIE MA i mieć nie ma: modele hostowane przez OpenAI nie
 * wypuszczają rozumowania w treści, więc jedyne, co filtr mógłby tu zrobić, to zjeść
 * zdanie, w którym model pisze o takim znaczniku.
 */
import { DEFAULT_MODELS } from '../defaultModels.js';
import { OpenAiCompatibleProvider } from './OpenAiCompatibleProvider.js';
import { OPENAI_TOOL_IDS } from './toolCallIds.js';
import type { ToolIdRule } from './toolCallIds.js';
import type { ChatProviderInfo, ChatRequest, ProviderContext } from '../contracts.js';

/** Rodzaje modeli spoza czatu, które lista `/v1/models` zwraca razem z resztą. */
const NON_CHAT_MODEL_PREFIXES = [
    'whisper',
    'tts',
    'dall-e',
    'text-embedding',
    'omni-moderation',
    'text-moderation',
    'babbage',
    'davinci',
];

/** Metryczka platformy — fakty kontraktowe. */
const OPENAI_INFO: ChatProviderInfo = {
    id: 'openai',
    label: 'OpenAI',
    local: false,
    needsApiKey: true,
    defaultModel: DEFAULT_MODELS.openai,
    defaultEndpoint: 'https://api.openai.com/v1/chat/completions',
    modelsEndpoint: 'https://api.openai.com/v1/models',
    apiKeyHeader: 'Authorization',
    streaming: true,
    streamMode: 'sse',
    supportsTools: true,
    supportsVision: 'per-model',
    supportsReasoning: false,
    streamUsage: true,
    modelIdsContainSlash: false,
};

export class OpenAiProvider extends OpenAiCompatibleProvider {
    override get info(): ChatProviderInfo {
        return OPENAI_INFO;
    }

    /**
     * Klucz cache promptu. Nazwa agenta jest METADANĄ — dostawca ją tu zużywa i zamienia na pole
     * API, więc nigdy nie wychodzi w ciele pod własną nazwą. Pętla nie wkłada jej do żądania, więc
     * w rozmowie przychodzi z kontekstu modelu (`modelResolver`), tak samo jak w `xai.ts`.
     */
    protected override decorateBody(
        body: Record<string, unknown>,
        req: ChatRequest,
        ctx: ProviderContext,
        _stream: boolean,
    ): void {
        const cacheKey = promptCacheKey(req.agentName ?? ctx.agentName);
        if (cacheKey) body.prompt_cache_key = cacheKey;
    }

    protected override toolIdRule(): ToolIdRule {
        return OPENAI_TOOL_IDS;
    }

    protected override acceptsModel(entry: Record<string, unknown>): boolean {
        const id = _idToString(entry.id).toLowerCase();
        return !NON_CHAT_MODEL_PREFIXES.some(prefix => id.startsWith(prefix));
    }
}

/**
 * `entry.id` przychodzi z listy modeli zwróconej przez API dostawcy - `Record<string, unknown>`
 * bez walidacji schematem (baza, `OpenAiCompatibleProvider`, celowo nie zawęża kształtu wiersza).
 * Osobna funkcja graniczna: dopiero jej wywołanie resetuje zawężenie TS z powrotem do gołego
 * `unknown`, więc `String()` tutaj nie zgłasza no-base-to-string (ten sam wzorzec co
 * `_safeStringify` w `core/utils/errorUtils.ts`).
 */
function _idToString(id: unknown): string {
    return id === null || id === undefined ? '' : _rawToString(id);
}

/** Granica wywołania: dopiero tu TS widzi znów gołe `unknown`, więc `String()` nie jest flagowane. */
function _rawToString(value: unknown): string {
    return String(value);
}

/** Dłuższy klucz odrzuca całe żądanie, a nazwa agenta nie ma u nas limitu długości. */
const PROMPT_CACHE_KEY_MAX = 64;

/** `'Klara Test'` → `'pkm-agent-Klara-Test'`. Pusta nazwa = brak klucza cache. */
function promptCacheKey(agentName: string | undefined): string {
    const name = (agentName ?? '').trim();
    if (!name) return '';
    return `pkm-agent-${name.replace(/\s+/g, '-')}`.slice(0, PROMPT_CACHE_KEY_MAX);
}

/** Jedyna instancja — dostawcy są BEZSTANOWI (stan tury żyje w dekoderze i w `ChatModel`). */
export const openaiProvider = new OpenAiProvider();
