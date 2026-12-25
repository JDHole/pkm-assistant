/**
 * `modules/models/providers/deepseek.ts` — dostawca `deepseek`.
 *
 * Kształt czatu OpenAI pod adresem `https://api.deepseek.com/chat/completions` (ścieżka BEZ
 * `/v1`). Rozumowanie przychodzi WŁASNYM polem (`reasoning_content`), więc filtra znaczników
 * `<think>` tu nie ma — obsługuje je baza, gdy dostawca przyśle pole natywne.
 *
 * Koniec strumienia rozpoznaje sentinel platformy dopasowywany DOKŁADNIE. Model, który
 * napisze „[DONE]" w zdaniu albo proxy, które domiesza pole `done` obok `choices`, NIE
 * kończą tury — reszta odpowiedzi ma dojść w całości.
 */
import { DEFAULT_MODELS } from '../defaultModels.js';
import { OpenAiCompatibleProvider } from './OpenAiCompatibleProvider.js';
import { hasReasoningGap, needsReasoningHistory } from '../reasoningHistory.js';
import type { ChatProviderInfo, ChatRequest } from '../contracts.js';

/** Metryczka platformy — fakty kontraktowe. */
const DEEPSEEK_INFO: ChatProviderInfo = {
    id: 'deepseek',
    label: 'DeepSeek',
    local: false,
    needsApiKey: true,
    defaultModel: DEFAULT_MODELS.deepseek,
    defaultEndpoint: 'https://api.deepseek.com/chat/completions',
    modelsEndpoint: 'https://api.deepseek.com/models',
    apiKeyHeader: 'Authorization',
    streaming: true,
    streamMode: 'sse',
    supportsTools: true,
    supportsVision: false,
    supportsReasoning: true,
    streamUsage: true,
    modelIdsContainSlash: false,
};

export class DeepseekProvider extends OpenAiCompatibleProvider {
    override get info(): ChatProviderInfo {
        return DEEPSEEK_INFO;
    }

    /**
     * Myślenie jest u DeepSeek domyślnie włączone, a z narzędziami wymaga `reasoning_content` każdej
     * wcześniejszej odpowiedzi. Historii od innego modelu (ani sprzed restartu) nie da się uzupełnić,
     * więc prosimy wtedy o odpowiedź bez myślenia: to jedyna udokumentowana droga bez błędu 400.
     */
    protected override decorateBody(body: Record<string, unknown>, req: ChatRequest): void {
        if (!body.tools || !needsReasoningHistory('deepseek', String(body.model)) || !hasReasoningGap(req.messages ?? [])) return;
        body.thinking = { type: 'disabled' };
        delete body.reasoning_effort;
    }
}

/** Jedyna instancja — dostawcy są BEZSTANOWI (stan tury żyje w dekoderze i w `ChatModel`). */
export const deepseekProvider = new DeepseekProvider();
