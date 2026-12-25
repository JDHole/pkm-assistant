/**
 * `modules/models/providers/groq.ts` — dostawca `groq`.
 *
 * Kształt czatu OpenAI pod `https://api.groq.com/openai/v1`. Trzy różnice wobec OpenAI:
 *
 *  • prośba o rozliczenie tokenów w streamie jest WYŁĄCZONA — serwer waliduje nieznane
 *    pola żądania i odbija je błędem 400;
 *  • filtr znaczników `<think>` jest WPIĘTY, bo Groq hostuje modele rodziny rozumującej,
 *    które wypuszczają rozumowanie wprost w treści;
 *  • myślenie w historii jedzie jako `reasoning`: to jedyna nazwa, którą Groq zna w wiadomości
 *    asystenta, a `reasoning_content` odbija błędem 400
 *    (https://github.com/groq/groq-typescript, `ChatCompletionAssistantMessageParam`).
 */
import { DEFAULT_MODELS } from '../defaultModels.js';
import { OpenAiCompatibleProvider } from './OpenAiCompatibleProvider.js';
import type { ChatProviderInfo, OpenAiRequestMessage, ProviderContext } from '../contracts.js';

/** Metryczka platformy — fakty kontraktowe. */
const GROQ_INFO: ChatProviderInfo = {
    id: 'groq',
    label: 'Groq',
    local: false,
    needsApiKey: true,
    defaultModel: DEFAULT_MODELS.groq,
    defaultEndpoint: 'https://api.groq.com/openai/v1/chat/completions',
    modelsEndpoint: 'https://api.groq.com/openai/v1/models',
    apiKeyHeader: 'Authorization',
    streaming: true,
    streamMode: 'sse',
    supportsTools: true,
    supportsVision: 'per-model',
    supportsReasoning: true,
    streamUsage: false,
    modelIdsContainSlash: false,
};

export class GroqProvider extends OpenAiCompatibleProvider {
    override get info(): ChatProviderInfo {
        return GROQ_INFO;
    }

    protected override get parsesThinkTags(): boolean {
        return true;
    }

    protected override prepareMessages(messages: OpenAiRequestMessage[], modelId: string, ctx: ProviderContext): OpenAiRequestMessage[] {
        return super.prepareMessages(messages, modelId, ctx).map(({ reasoning_content, ...message }) =>
            (reasoning_content ? { ...message, reasoning: reasoning_content } : message));
    }
}

/** Jedyna instancja — dostawcy są BEZSTANOWI (stan tury żyje w dekoderze i w `ChatModel`). */
export const groqProvider = new GroqProvider();
