/**
 * `modules/models/providers/chatgpt.ts` - dostawca `chatgpt`: Responses API na abonamencie użytkownika.
 *
 * Różni się od `openai` nie tylko kształtem. Nie zna tokenu: dokłada go warstwa sieciowa konta
 * (`modules/models/chatgpt/accountTransport.ts`), więc żądanie powstaje synchronicznie, a token nie ma
 * jak trafić do kontekstu modelu. Serwer przyjmuje wyłącznie strumień; `complete()` dostaje ciało
 * złożone ze zdarzeń przez klienta HTTP konta.
 *
 * Czego nie wolno wysłać: https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
 */
import { DEFAULT_MODELS } from '../defaultModels.js';
import { SseFrames, maskSensitiveData, normalizeError } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { mapCatalog } from '../chatgpt/catalog.js';
import { MODELS_URL, RESPONSES_URL, asRecord, asText, parseJson } from '../chatgpt/protocol.js';
import { TOOL_CALL_MAX_INDEX } from '../contracts.js';
import { supportsEffort } from '../effort.js';
import { mapToAccepted, withAcceptedToolIds } from './toolCallIds.js';
import type { ToolIdRule } from './toolCallIds.js';
import { filterImageBlocks, moveToolImagesToUser } from './toolImages.js';
import type {
    ChatProvider, ChatProviderInfo, ChatRequest, HttpClient, HttpRequestSpec, ModelInfo, NormalizedError, OpenAiCompletion,
    OpenAiContent, OpenAiRequestMessage, OpenAiToolCall, ProviderContext, StreamDecoder, StreamEvent, UsageLike,
} from '../contracts.js';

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

/** Dokumentacja gwarantuje narzędzia tylko w grupie; nazwa grupy wraca przy każdym wywołaniu. */
const TOOL_GROUP = 'pkm_assistant';
/** Limit długości jak w `openai`, a znaki zawężone, bo serwer planu ma własną, nieopisaną kontrolę. */
const CHATGPT_TOOL_IDS: ToolIdRule = { accepts: /^[a-zA-Z0-9_-]{1,40}$/, readable: 25 };
/** Jedna nazwa z innym znakiem (kropka, ukośnik, spacja, polska litera) odrzuca całe żądanie kodem 400. Długość jest dowolna. */
const CHATGPT_TOOL_NAMES: ToolIdRule = { accepts: /^[a-zA-Z0-9_-]+$/, readable: 40 };
const BLOCK_SEPARATOR = '\n\n';

/** Odmowy 429, po których następna próba skończy się tak samo. Zwykłe 429 dalej ponawiamy. */
const FINAL_REFUSAL = /^(?:subscription_sharing_|chatpass_|usage_limit_|usage_not_included$|insufficient_quota$)/;

type Json = Record<string, unknown>;

function plainText(content: OpenAiContent | undefined): string {
    if (typeof content === 'string') return content;
    return Array.isArray(content) ? content.map(block => asText(block?.text)).filter(Boolean).join(BLOCK_SEPARATOR) : '';
}

function userContent(content: OpenAiContent | undefined): string | Json[] {
    if (!Array.isArray(content)) return content ?? '';
    const parts: Json[] = [];
    for (const block of content) {
        const url = block?.type === 'image_url' ? asText(block.image_url?.url).trim() : '';
        if (url) {
            const detail = asText(block.image_url?.detail);
            parts.push({ type: 'input_image', image_url: url, ...(['low', 'high', 'auto'].includes(detail) ? { detail } : {}) });
        } else if (asText(block?.text)) parts.push({ type: 'input_text', text: asText(block.text) });
    }
    return parts.length ? parts : '';
}

function argumentsText(call: OpenAiToolCall): string {
    const raw = call.function?.arguments;
    return typeof raw === 'string' ? raw || '{}' : JSON.stringify(raw ?? {});
}

interface ToolNames {
    /** Nazwa na drucie. */
    sent(name: string): string;
    /** Nazwa, pod którą narzędzie zna pętla. */
    original(name: string): string;
}

/** Zależy tylko od żądania, więc budowa i odczyt odpowiedzi liczą to samo osobno. */
function toolNames(req: ChatRequest): ToolNames {
    const names = (req.tools ?? []).map(tool => tool.function.name);
    for (const message of req.messages ?? []) for (const call of message.tool_calls ?? []) names.push(call.function?.name ?? '');
    const sent = mapToAccepted(names, CHATGPT_TOOL_NAMES);
    const original = new Map([...sent].map(([name, alias]) => [alias, name]));
    return { sent: name => sent.get(name) ?? name, original: name => original.get(name) ?? name };
}

/** Historia kanoniczna w kształcie Responses. Myślenie, własne i cudze, zostaje u nas. */
function toInput(messages: readonly OpenAiRequestMessage[], names: ToolNames): { instructions: string; input: Json[] } {
    const instructions: string[] = [];
    const input: Json[] = [];
    for (const message of messages) {
        if (message.role === 'system' || message.role === 'developer') {
            const text = plainText(message.content);
            if (text) instructions.push(text);
        } else if (message.role === 'tool' || message.role === 'function') {
            input.push({ type: 'function_call_output', call_id: message.tool_call_id ?? '', output: plainText(message.content) });
        } else if (message.role === 'assistant') {
            const text = plainText(message.content);
            if (text) input.push({ role: 'assistant', content: text });
            for (const call of message.tool_calls ?? []) {
                input.push({ type: 'function_call', call_id: call.id ?? '', namespace: TOOL_GROUP, name: names.sent(call.function?.name ?? ''), arguments: argumentsText(call) });
            }
        } else {
            input.push({ role: 'user', content: userContent(message.content) });
        }
    }
    // Serwer wymaga choć jednej pozycji; samo polecenie systemowe staje się wtedy pytaniem.
    if (!input.length) return { instructions: '', input: [{ role: 'user', content: instructions.join(BLOCK_SEPARATOR) }] };
    return { instructions: instructions.join(BLOCK_SEPARATOR), input };
}

/** Wymuszenie konkretnego narzędzia: zostaje samo na liście, bo kształt wyboru wewnątrz grupy nie jest opisany. */
function toolFields(req: ChatRequest, names: ToolNames): Json {
    const forced = typeof req.tool_choice === 'object' ? req.tool_choice.function.name : null;
    const tools = (req.tools ?? []).filter(tool => !forced || tool.function.name === forced);
    if (!tools.length) return {};
    return {
        tools: [{
            type: 'namespace', name: TOOL_GROUP, description: 'Tools of the PKM Assistant plugin for Obsidian.',
            tools: tools.map(({ function: tool }) => ({
                type: 'function', name: names.sent(tool.name), description: tool.description ?? '',
                parameters: tool.parameters ?? { type: 'object', properties: {} },
                // Schematy wtyczki mają pola opcjonalne, a tryb ścisły ich nie dopuszcza.
                strict: false,
            })),
        }],
        ...(forced ? { tool_choice: 'required' } : typeof req.tool_choice === 'string' ? { tool_choice: req.tool_choice } : {}),
    };
}

function reasoningFields(req: ChatRequest, model: string, models: ModelInfo[] | undefined): Json {
    const effort = req.effort && supportsEffort('chatgpt', model, models) ? req.effort : undefined;
    const wanted = req.thinking !== undefined && req.thinking !== false;
    if (!effort && !wanted) return {};
    return { reasoning: { ...(effort ? { effort } : {}), summary: 'auto' } };
}

function count(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function canonicalUsage(raw: unknown): UsageLike | null {
    const usage = asRecord(raw);
    if (!usage || typeof usage.input_tokens !== 'number') return null;
    const cache = asRecord(usage.input_tokens_details);
    const input = count(usage.input_tokens);
    const output = count(usage.output_tokens);
    return {
        prompt_tokens: input,
        completion_tokens: output,
        total_tokens: count(usage.total_tokens) || input + output,
        prompt_tokens_details: { cached_tokens: count(cache?.cached_tokens), cache_creation_tokens: count(cache?.cache_write_tokens) },
        completion_tokens_details: { reasoning_tokens: count(asRecord(usage.output_tokens_details)?.reasoning_tokens) },
    };
}

function providerError(raw: unknown): NormalizedError {
    const error = normalizeError(raw);
    return { ...error, message: maskSensitiveData(error.message) };
}

function ownError(code: string, message: string): NormalizedError {
    return { code, message, http_status: null };
}

/** Odpowiedź urwana przed `response.completed`; także wtedy, gdy część tekstu już przyszła. */
export function cutOffError(): NormalizedError {
    return ownError('stream_incomplete', t('model.answer_cut_off'));
}

/** Powód niepowodzenia z końcowego obiektu odpowiedzi; `null` = odpowiedź pełna. */
function responseError(type: string, response: Json | null): NormalizedError | null {
    if (type === 'response.failed' || response?.status === 'failed') return providerError(response?.error ?? 'Response failed');
    if (type === 'response.incomplete' || response?.status === 'incomplete') {
        const reason = asText(asRecord(response?.incomplete_details)?.reason).slice(0, 60) || 'unknown';
        return ownError('response_incomplete', t('model.answer_incomplete', { reason }));
    }
    return null;
}

class ChatGptStreamDecoder implements StreamDecoder {
    private readonly frames = new SseFrames();
    private readonly names: ToolNames;
    /** Pozycja w odpowiedzi serwera -> wywołanie narzędzia; `sent` = ile argumentów już poszło dalej. */
    private readonly calls = new Map<number, { slot: number; sent: string }>();
    private textItem: unknown = null;
    private reasoningPart: string | null = null;
    private ended = false;
    droppedFrames = 0;

    constructor(names: ToolNames) {
        this.names = names;
    }

    feed(chunk: string): StreamEvent[] {
        const events: StreamEvent[] = [];
        for (const frame of this.frames.feed(chunk)) {
            if (this.ended) break;
            if (frame.data === '[DONE]') continue;
            const event = asRecord(parseJson(frame.data));
            if (event) this.handle(event, events);
            else this.droppedFrames++;
        }
        return events;
    }

    /** Ostatnia ramka bywa bez pustej linii na końcu ciała, a niesie właśnie `response.completed`. */
    finish(): StreamEvent[] {
        return this.feed('\n\n');
    }

    private handle(event: Json, out: StreamEvent[]): void {
        const type = asText(event.type);
        switch (type) {
            case 'response.output_text.delta':
            case 'response.refusal.delta':
                this.text(event.item_id, asText(event.delta), out);
                return;
            case 'response.reasoning_summary_text.delta':
            case 'response.reasoning_text.delta':
                this.thought(event, asText(event.delta), out);
                return;
            case 'response.output_item.added':
            case 'response.output_item.done':
                this.item(event, out);
                return;
            case 'response.function_call_arguments.delta':
                this.args(event.output_index, asText(event.delta), out);
                return;
            case 'response.function_call_arguments.done':
                this.rest(event.output_index, asText(event.arguments), out);
                return;
            case 'response.completed':
            case 'response.failed':
            case 'response.incomplete': {
                const response = asRecord(event.response);
                const usage = canonicalUsage(response?.usage);
                if (usage) out.push({ type: 'usage', usage });
                const error = responseError(type, response);
                this.end(error ? { type: 'error', error } : { type: 'done', finishReason: this.calls.size ? 'tool_calls' : 'stop' }, out);
                return;
            }
            case 'error':
                this.end({ type: 'error', error: providerError(event.error ?? { message: event.message, code: event.code, param: event.param }) }, out);
                return;
            default:
                return;
        }
    }

    private end(event: StreamEvent, out: StreamEvent[]): void {
        this.ended = true;
        out.push(event);
    }

    private text(item: unknown, delta: string, out: StreamEvent[]): void {
        if (!delta) return;
        if (this.textItem !== null && this.textItem !== item) out.push({ type: 'text', delta: BLOCK_SEPARATOR });
        this.textItem = item;
        out.push({ type: 'text', delta });
    }

    private thought(event: Json, delta: string, out: StreamEvent[]): void {
        if (!delta) return;
        const part = `${count(event.output_index)}:${count(event.summary_index ?? event.content_index)}`;
        if (this.reasoningPart !== null && this.reasoningPart !== part) out.push({ type: 'reasoning', delta: BLOCK_SEPARATOR });
        this.reasoningPart = part;
        out.push({ type: 'reasoning', delta });
    }

    private item(event: Json, out: StreamEvent[]): void {
        const item = asRecord(event.item);
        if (item?.type !== 'function_call') return;
        const index = count(event.output_index);
        if (!this.calls.has(index)) {
            const slot = Math.min(this.calls.size, TOOL_CALL_MAX_INDEX - 1);
            this.calls.set(index, { slot, sent: '' });
            out.push({ type: 'tool_call', index: slot, id: asText(item.call_id), name: this.names.original(asText(item.name)) });
        }
        if (event.type === 'response.output_item.done') this.rest(index, asText(item.arguments) || '{}', out);
    }

    private args(position: unknown, delta: string, out: StreamEvent[]): void {
        const call = this.calls.get(count(position));
        if (!call || !delta) return;
        call.sent += delta;
        out.push({ type: 'tool_call', index: call.slot, argumentsDelta: delta });
    }

    /** Komplet argumentów bywa podany dopiero na końcu; dosyłamy tylko to, czego jeszcze nie było. */
    private rest(position: unknown, full: string, out: StreamEvent[]): void {
        const call = this.calls.get(count(position));
        if (call && full.startsWith(call.sent)) this.args(position, full.slice(call.sent.length), out);
    }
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
            ctx.log.debug('models.list_failed', 'Model catalog request failed', { provider: 'chatgpt', message: providerError(error).message });
        }
        return [];
    }

    buildRequest(req: ChatRequest, ctx: ProviderContext, _stream: boolean): HttpRequestSpec {
        const model = req.model ?? ctx.modelId;
        const visible = filterImageBlocks(withAcceptedToolIds(req.messages ?? [], CHATGPT_TOOL_IDS), { modelId: model, modelKey: model, models: ctx.models });
        const names = toolNames(req);
        const { instructions, input } = toInput(moveToolImagesToUser(visible), names);
        return {
            // Adres jest stały: własny host dostałby token abonamentu.
            url: RESPONSES_URL,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model, store: false, stream: true,
                ...(instructions ? { instructions } : {}),
                input,
                ...toolFields(req, names),
                ...reasoningFields(req, model, ctx.models),
            }),
        };
    }

    /** Ciało to końcowy obiekt odpowiedzi złożony przez klienta HTTP konta (`foldResponseBody`). */
    parseCompletion(body: unknown, req: ChatRequest, ctx: ProviderContext): OpenAiCompletion {
        const response = asRecord(body);
        const completion: OpenAiCompletion = {
            object: 'chat.completion', model: asText(response?.model) || ctx.modelId,
            choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: null }], usage: {},
        };
        const error = responseError('', response) ?? (response?.error ? providerError(response.error) : null)
            ?? (response?.status === 'completed' ? null : cutOffError());
        completion.usage = canonicalUsage(response?.usage) ?? {};
        if (error) return { ...completion, error };

        const texts: string[] = [];
        const thoughts: string[] = [];
        const calls: OpenAiToolCall[] = [];
        const names = toolNames(req);
        for (const raw of Array.isArray(response?.output) ? response.output : []) {
            const item = asRecord(raw);
            const parts = (list: unknown, field: string) => (Array.isArray(list) ? list : []).map(part => asText(asRecord(part)?.[field])).filter(Boolean);
            if (item?.type === 'message') texts.push([...parts(item.content, 'text'), ...parts(item.content, 'refusal')].join(''));
            else if (item?.type === 'reasoning') thoughts.push(...parts(item.summary, 'text'));
            else if (item?.type === 'function_call') {
                calls.push({ id: asText(item.call_id), type: 'function', function: { name: names.original(asText(item.name)), arguments: asText(item.arguments) || '{}' } });
            }
        }
        const { message } = completion.choices[0];
        message.content = texts.filter(Boolean).join(BLOCK_SEPARATOR);
        if (thoughts.length) message.reasoning_content = thoughts.join(BLOCK_SEPARATOR);
        if (calls.length) message.tool_calls = calls;
        completion.choices[0].finish_reason = calls.length ? 'tool_calls' : 'stop';
        return completion;
    }

    createStreamDecoder(req: ChatRequest, _ctx: ProviderContext): StreamDecoder {
        return new ChatGptStreamDecoder(toolNames(req));
    }

    isFinalRefusal(status: number, body: string): boolean {
        const code = asText(asRecord(asRecord(parseJson(body))?.error)?.code);
        return status === 429 && FINAL_REFUSAL.test(code);
    }
}

export const chatgptProvider = new ChatGptProvider();
