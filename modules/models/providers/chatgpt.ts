/**
 * `modules/models/providers/chatgpt.ts` - dostawca `chatgpt`: Responses API na abonamencie użytkownika.
 *
 * Kształt rozmowy dzieli z `openai` (`responses.ts`), ale nie zna tokenu: dokłada go warstwa sieciowa
 * konta (`modules/models/chatgpt/accountTransport.ts`), więc żądanie powstaje synchronicznie, a token nie
 * ma jak trafić do kontekstu modelu. Serwer przyjmuje wyłącznie strumień; `complete()` dostaje ciało
 * złożone ze zdarzeń przez klienta HTTP konta.
 *
 * Czego nie wolno wysłać: https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
 */
import { DEFAULT_MODELS } from '../defaultModels.js';
import { maskSensitiveData, normalizeError } from '../../../core/index.js';
import { mapCatalog } from '../chatgpt/catalog.js';
import { MODELS_URL, RESPONSES_URL, asRecord, asText, parseJson } from '../chatgpt/protocol.js';
import { supportsEffort } from '../effort.js';
import { ResponsesDecoder, conversationFields, parseResponse } from './responses.js';
import type { ResponsesDialect } from './responses.js';
import type { ChatProvider, ChatProviderInfo, ChatRequest, HttpClient, HttpRequestSpec, ModelInfo, OpenAiCompletion, ProviderContext, StreamDecoder } from '../contracts.js';

export const CHATGPT_INFO: ChatProviderInfo = {
    id: 'chatgpt',
    label: 'ChatGPT',
    local: false,
    needsApiKey: false,
    needsAccount: true,
    defaultModel: DEFAULT_MODELS.chatgpt,
    defaultEndpoint: RESPONSES_URL,
    modelsEndpoint: MODELS_URL,
    streaming: true,
    streamMode: 'sse',
    endsOnlyWithSentinel: true,
    supportsTools: true,
    supportsVision: 'per-model',
    supportsReasoning: true,
    streamUsage: false,
    modelIdsContainSlash: false,
};

const CHATGPT_DIALECT: ResponsesDialect = {
    system: 'instructions',
    /** Dokumentacja gwarantuje narzędzia tylko w grupie; nazwa grupy wraca przy każdym wywołaniu. */
    toolGroup: { name: 'pkm_assistant', description: 'Tools of the PKM Assistant plugin for Obsidian.' },
    /** Jedna nazwa z innym znakiem (kropka, ukośnik, spacja, polska litera) odrzuca całe żądanie kodem 400. Długość jest dowolna. */
    toolNames: { accepts: /^[a-zA-Z0-9_-]+$/, readable: 40 },
    lengthLimit: 'error',
};

/** Odmowy 429, po których następna próba skończy się tak samo. Zwykłe 429 dalej ponawiamy. */
const FINAL_REFUSAL = /^(?:subscription_sharing_|chatpass_|usage_limit_|usage_not_included$|insufficient_quota$)/;

function reasoningFields(req: ChatRequest, model: string, models: ModelInfo[] | undefined): Record<string, unknown> {
    const effort = req.effort && supportsEffort('chatgpt', model, models) ? req.effort : undefined;
    const wanted = req.thinking !== undefined && req.thinking !== false;
    if (!effort && !wanted) return {};
    return { reasoning: { ...(effort ? { effort } : {}), summary: 'auto' } };
}

export class ChatGptProvider implements ChatProvider {
    get info(): ChatProviderInfo {
        return CHATGPT_INFO;
    }

    /** Katalog konta trzyma `ChatGptAccount` i podaje go w kontekście; sieć tylko wtedy, gdy go tam nie ma. */
    async listModels(ctx: ProviderContext, http: HttpClient): Promise<ModelInfo[]> {
        if (ctx.models?.length) return ctx.models;
        try {
            const response = await http.send({ url: MODELS_URL, method: 'GET', headers: { Accept: 'application/json' }, timeoutMs: 60_000 });
            if (response.status === 200) return mapCatalog(response.json());
            ctx.log.debug('models.list_rejected', 'Model catalog request rejected', { provider: 'chatgpt', status: response.status });
        } catch (error) {
            ctx.log.debug('models.list_failed', 'Model catalog request failed', { provider: 'chatgpt', message: maskSensitiveData(normalizeError(error).message) });
        }
        return [];
    }

    buildRequest(req: ChatRequest, ctx: ProviderContext, _stream: boolean): HttpRequestSpec {
        const model = req.model ?? ctx.modelId;
        return {
            // Adres jest stały: własny host dostałby token abonamentu.
            url: RESPONSES_URL,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model, store: false, stream: true,
                ...conversationFields(req, ctx, model, CHATGPT_DIALECT),
                ...reasoningFields(req, model, ctx.models),
            }),
        };
    }

    /** Ciało to końcowy obiekt odpowiedzi złożony przez klienta HTTP konta (`foldResponseBody`). */
    parseCompletion(body: unknown, req: ChatRequest, ctx: ProviderContext): OpenAiCompletion {
        return parseResponse(body, req, ctx, CHATGPT_DIALECT);
    }

    createStreamDecoder(req: ChatRequest, _ctx: ProviderContext): StreamDecoder {
        return new ResponsesDecoder(req, CHATGPT_DIALECT);
    }

    isFinalRefusal(status: number, body: string): boolean {
        const code = asText(asRecord(asRecord(parseJson(body))?.error)?.code);
        return status === 429 && FINAL_REFUSAL.test(code);
    }
}

export const chatgptProvider = new ChatGptProvider();
