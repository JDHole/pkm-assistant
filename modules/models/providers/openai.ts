/**
 * `modules/models/providers/openai.ts` - dostawca `openai`: Responses API na kluczu użytkownika.
 *
 * GPT-5 i nowsze odrzucają żądanie `/chat/completions` w kształcie wspólnej bazy, a GPT-6 z narzędziami
 * w większości działa tylko przez Responses. Kształt rozmowy dzieli z `chatgpt` (`responses.ts`).
 *
 * Wyjątek: adres spoza OpenAI wpisany w ustawieniach (most, proxy, Azure). Taki serwer zna
 * `/chat/completions`, więc dostaje dotychczasowe żądanie i dekoder; wybiera to {@link OpenAiProvider.forContext}.
 */
import { API_ORIGIN, asRecord, asText, parseJson } from '../chatgpt/protocol.js';
import { DEFAULT_MODELS } from '../defaultModels.js';
import { isOpenAiReasoningModel, supportsEffort } from '../effort.js';
import { OpenAiCompatibleProvider } from './OpenAiCompatibleProvider.js';
import { ResponsesDecoder, conversationFields, parseResponse } from './responses.js';
import type { ResponsesDialect } from './responses.js';
import { OPENAI_TOOL_IDS } from './toolCallIds.js';
import type { ToolIdRule } from './toolCallIds.js';
import type {
    ChatProvider,
    ChatProviderInfo,
    ChatRequest,
    HttpRequestSpec,
    OpenAiCompletion,
    ProviderContext,
    StreamDecoder,
} from '../contracts.js';

/** Rodzaje modeli spoza czatu, które lista `/v1/models` zwraca razem z resztą i bez opisu możliwości. */
const NON_CHAT_MODEL_PREFIXES = [
    'whisper',
    'tts',
    'dall-e',
    'text-embedding',
    'omni-moderation',
    'text-moderation',
    'babbage',
    'davinci',
    'gpt-image',
    'chatgpt-image',
    'sora',
    'gpt-realtime',
    'gpt-live',
    'gpt-audio',
];
/** To samo w środku nazwy: `gpt-4o-mini-tts`, `gpt-4o-transcribe-diarize`. */
const NON_CHAT_MODEL_PART = /-(?:transcribe|tts|realtime|audio)(?:-|$)/;

export const OPENAI_INFO: ChatProviderInfo = {
    id: 'openai',
    label: 'OpenAI',
    local: false,
    needsApiKey: true,
    defaultModel: DEFAULT_MODELS.openai,
    defaultEndpoint: `${API_ORIGIN}/v1/responses`,
    modelsEndpoint: `${API_ORIGIN}/v1/models`,
    apiKeyHeader: 'Authorization',
    streaming: true,
    streamMode: 'sse',
    endsOnlyWithSentinel: true,
    supportsTools: true,
    supportsVision: 'per-model',
    supportsReasoning: true,
    // Responses podaje zużycie samo, w ostatnim zdarzeniu.
    streamUsage: false,
    modelIdsContainSlash: false,
};

/** Pod własnym adresem użytkownika: koniec bez znacznika jest dozwolony, a o zużycie trzeba poprosić. */
const CHAT_COMPLETIONS_INFO: ChatProviderInfo = {
    ...OPENAI_INFO,
    defaultEndpoint: `${API_ORIGIN}/v1/chat/completions`,
    endsOnlyWithSentinel: false,
    streamUsage: true,
};

const OPENAI_DIALECT: ResponsesDialect = {
    // Od GPT-6.2 pole `instructions` jest doklejane za `input`, więc prompt systemowy szedłby bez pamięci podręcznej
    // w każdym żądaniu (https://developers.openai.com/api/docs/guides/prompt-caching.md).
    system: 'developer',
    toolGroup: null,
    toolNames: { accepts: /^[a-zA-Z0-9_-]{1,64}$/, readable: 40 },
    lengthLimit: 'finish',
};

/** Mniejszy limit API odrzuca. */
const MIN_OUTPUT_TOKENS = 16;

/** Tylko te rodziny przyjmują temperaturę. Nieznana nazwa jej nie dostaje: brak pola nigdy nie jest błędem, a obecność bywa. */
const TAKES_TEMPERATURE = /^(?:ft:)?(?:gpt-3\.5|gpt-4(?!\d)|chatgpt-4o)/i;

/** `api.openai.com` i hosty regionalne (`eu.api.openai.com`). */
const OPENAI_HOST = /^(?:[a-z0-9-]+\.)?api\.openai\.com$/;

/**
 * Odmowy 429 z rozliczeń i limitów wydatków: ponowienie skończy się tak samo
 * (https://developers.openai.com/api/docs/guides/error-codes.md). Typ błędu bywa przy nich ogólny: `insufficient_quota`.
 */
const FINAL_REFUSAL_CODES: ReadonlySet<string> = new Set([
    'credit_balance_exhausted',
    'billing_not_active',
    'api_key_spend_limit_exceeded',
    'project_spend_limit_exceeded',
    'organization_spend_limit_exceeded',
    'organization_usage_limit_exceeded',
    'insufficient_quota',
]);

/**
 * Początek adresu OpenAI z ustawień; `null` = cudzy serwer. Liczy się sam host, bo stare ustawienie bywa pełnym
 * adresem `/v1/chat/completions`.
 */
function openAiOrigin(endpoint: string | undefined): string | null {
    const address = (endpoint ?? '').trim();
    if (!address) return API_ORIGIN;
    try {
        const { protocol, host, origin } = new URL(address);
        return protocol === 'https:' && OPENAI_HOST.test(host) ? origin : null;
    } catch {
        return null;
    }
}

/** `/chat/completions`: żądanie i dekoder wspólnej bazy, dla serwera spod adresu wpisanego przez użytkownika. */
class OpenAiChatCompletionsProvider extends OpenAiCompatibleProvider {
    override get info(): ChatProviderInfo {
        return CHAT_COMPLETIONS_INFO;
    }

    /**
     * Klucz cache promptu. Nazwa agenta jest METADANĄ - dostawca ją tu zużywa i zamienia na pole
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
        return !NON_CHAT_MODEL_PREFIXES.some(prefix => id.startsWith(prefix)) && !NON_CHAT_MODEL_PART.test(id);
    }

    /** Lista z tego samego serwera co rozmowa: klucz nie jedzie na host, którego użytkownik nie wpisał. */
    protected override modelsUrl(ctx: ProviderContext): string {
        const chat = this.chatUrl(ctx).replace(/\/+$/, '');
        return chat.endsWith('/chat/completions') ? chat.replace(/\/chat\/completions$/, '/models') : '';
    }
}

const chatCompletionsProvider = new OpenAiChatCompletionsProvider();

export class OpenAiProvider extends OpenAiChatCompletionsProvider {
    override get info(): ChatProviderInfo {
        return OPENAI_INFO;
    }

    forContext(ctx: ProviderContext): ChatProvider {
        return openAiOrigin(ctx.endpoint) ? this : chatCompletionsProvider;
    }

    override buildRequest(req: ChatRequest, ctx: ProviderContext, stream: boolean): HttpRequestSpec {
        const origin = openAiOrigin(ctx.endpoint);
        if (!origin) throw new Error('OpenAI: a custom address needs the provider chosen by forContext()');
        const model = (req.model ?? ctx.modelId ?? '').trim() || this.info.defaultModel;
        const maxTokens = this.resolveMaxTokens(req, ctx, model);
        const temperature = req.temperature ?? ctx.temperature;
        const cacheKey = promptCacheKey(req.agentName ?? ctx.agentName);
        return {
            url: `${origin}/v1/responses`,
            method: 'POST',
            headers: this.buildHeaders(req, ctx),
            body: JSON.stringify({
                model,
                // Bez tego OpenAI trzyma rozmowę 30 dni.
                store: false,
                stream,
                ...conversationFields(req, ctx, model, OPENAI_DIALECT),
                ...(maxTokens === undefined ? {} : { max_output_tokens: Math.max(maxTokens, MIN_OUTPUT_TOKENS) }),
                ...(typeof temperature === 'number' && Number.isFinite(temperature) && TAKES_TEMPERATURE.test(model) ? { temperature } : {}),
                ...reasoningFields(req, model, stream),
                ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
            }),
        };
    }

    override parseCompletion(body: unknown, req: ChatRequest, ctx: ProviderContext): OpenAiCompletion {
        return parseResponse(body, req, ctx, OPENAI_DIALECT, ctx.apiKey);
    }

    override createStreamDecoder(req: ChatRequest, ctx: ProviderContext): StreamDecoder {
        return new ResponsesDecoder(req, OPENAI_DIALECT, ctx.apiKey);
    }

    /**
     * Streszczenie myślenia bywa dostępne dopiero po weryfikacji organizacji
     * (https://github.com/BerriAI/litellm/issues/16032). Kodu nie sprawdzamy: skoro serwer wskazał to pole,
     * żądanie bez niego jest właściwą odpowiedzią na każdy powód.
     */
    refusesThinkingSummary(status: number, body: string): boolean {
        return status === 400 && asRecord(asRecord(parseJson(body))?.error)?.param === 'reasoning.summary';
    }

    isFinalRefusal(status: number, body: string): boolean {
        const error = asRecord(asRecord(parseJson(body))?.error);
        return status === 429 && (error?.type === 'insufficient_quota' || FINAL_REFUSAL_CODES.has(asText(error?.code)));
    }

    protected override modelsUrl(ctx: ProviderContext): string {
        const origin = openAiOrigin(ctx.endpoint);
        return origin ? `${origin}/v1/models` : '';
    }
}

/**
 * Streszczenie w każdym strumieniu, także gdy nikt nie chce oglądać myślenia: bez niego model milczy przez cały
 * ten czas, a strażnik ciszy (czat, subagent, zapis pamięci) ubija zdrowe, płatne żądanie. W odpowiedzi bez
 * strumienia nie ma na co czekać.
 */
function reasoningFields(req: ChatRequest, model: string, stream: boolean): Record<string, unknown> {
    const effort = req.effort && supportsEffort('openai', model) ? req.effort : undefined;
    const summary = stream && !req.withoutThinkingSummary && isOpenAiReasoningModel(model);
    if (!effort && !summary) return {};
    return { reasoning: { ...(effort ? { effort } : {}), ...(summary ? { summary: 'auto' } : {}) } };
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

/** Jedyna instancja - dostawcy są BEZSTANOWI (stan tury żyje w dekoderze i w `ChatModel`). */
export const openaiProvider = new OpenAiProvider();
