/**
 * `modules/models/providers/responses.ts` - Responses API OpenAI, część wspólna dostawców `chatgpt`
 * (abonament) i `openai` (klucz): rozmowa i narzędzia w żądaniu, dekoder strumienia, odczyt pełnego ciała.
 *
 * Adres, nagłówki i pozostałe pola żądania składa dostawca. Różnice w samym kształcie opisuje
 * {@link ResponsesDialect}; nowa różnica to nowe pole tam, nie warunek na nazwę dostawcy.
 */
import { SseFrames } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { asRecord, asText, parseJson } from '../chatgpt/protocol.js';
import { TOOL_CALL_MAX_INDEX } from '../contracts.js';
import { secureProviderError } from './OpenAiCompatibleProvider.js';
import { mapToAccepted, withAcceptedToolIds } from './toolCallIds.js';
import type { ToolIdRule } from './toolCallIds.js';
import { filterImageBlocks, moveToolImagesToUser } from './toolImages.js';
import type {
    ChatRequest, NormalizedError, OpenAiCompletion, OpenAiContent, OpenAiRequestMessage, OpenAiToolCall, ProviderContext,
    StreamDecoder, StreamEvent, UsageLike,
} from '../contracts.js';

export interface ResponsesDialect {
    /** Prompt systemowy: osobne pole `instructions` albo wiadomości `developer` na swoim miejscu w rozmowie. */
    system: 'instructions' | 'developer';
    /** Grupa, w której jadą narzędzia i wywołania z historii; `null` = płaska lista. */
    toolGroup: { name: string; description: string } | null;
    toolNames: ToolIdRule;
    /** Odpowiedź ucięta limitem długości: błąd albo zwykły koniec z powodem `length`. */
    lengthLimit: 'error' | 'finish';
}

/** Limit długości jak w `/chat/completions`, a znaki zawężone, bo ich kontrola nie jest opisana. */
const RESPONSES_TOOL_IDS: ToolIdRule = { accepts: /^[a-zA-Z0-9_-]{1,40}$/, readable: 25 };
const BLOCK_SEPARATOR = '\n\n';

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
function toolNames(req: ChatRequest, dialect: ResponsesDialect): ToolNames {
    const names = (req.tools ?? []).map(tool => tool.function.name);
    for (const message of req.messages ?? []) for (const call of message.tool_calls ?? []) names.push(call.function?.name ?? '');
    const sent = mapToAccepted(names, dialect.toolNames);
    const original = new Map([...sent].map(([name, alias]) => [alias, name]));
    return { sent: name => sent.get(name) ?? name, original: name => original.get(name) ?? name };
}

/** Historia kanoniczna w kształcie Responses. Myślenie, własne i cudze, zostaje u nas. */
function inputFields(messages: readonly OpenAiRequestMessage[], names: ToolNames, { system, toolGroup }: ResponsesDialect): Json {
    const instructions: string[] = [];
    const input: Json[] = [];
    for (const message of messages) {
        if (message.role === 'system' || message.role === 'developer') {
            const text = plainText(message.content);
            if (text && system === 'developer') input.push({ role: 'developer', content: text });
            else if (text) instructions.push(text);
        } else if (message.role === 'tool' || message.role === 'function') {
            input.push({ type: 'function_call_output', call_id: message.tool_call_id ?? '', output: plainText(message.content) });
        } else if (message.role === 'assistant') {
            const text = plainText(message.content);
            if (text) input.push({ role: 'assistant', content: text });
            // Bez `id` elementu: samo `id`, bez myślenia sprzed wywołania, serwer odrzuca błędem 400.
            for (const call of message.tool_calls ?? []) {
                input.push({
                    type: 'function_call', call_id: call.id ?? '', ...(toolGroup ? { namespace: toolGroup.name } : {}),
                    name: names.sent(call.function?.name ?? ''), arguments: argumentsText(call),
                });
            }
        } else {
            input.push({ role: 'user', content: userContent(message.content) });
        }
    }
    // Serwer wymaga choć jednej pozycji; samo polecenie systemowe staje się wtedy pytaniem.
    if (!input.length) return { input: [{ role: 'user', content: instructions.join(BLOCK_SEPARATOR) }] };
    return { ...(instructions.length ? { instructions: instructions.join(BLOCK_SEPARATOR) } : {}), input };
}

/** Wymuszone narzędzie z grupy zostaje samo na liście, bo kształt wyboru wewnątrz grupy nie jest opisany. */
function toolFields(req: ChatRequest, names: ToolNames, { toolGroup }: ResponsesDialect): Json {
    const forced = typeof req.tool_choice === 'object' ? req.tool_choice.function.name : null;
    const listed = (req.tools ?? []).filter(tool => !toolGroup || !forced || tool.function.name === forced);
    if (!listed.length) return {};
    const tools = listed.map(({ function: tool }) => ({
        type: 'function', name: names.sent(tool.name), description: tool.description ?? '',
        parameters: tool.parameters ?? { type: 'object', properties: {} },
        // Schematy wtyczki mają pola opcjonalne, a tryb ścisły ich nie dopuszcza.
        strict: false,
    }));
    const choice = typeof req.tool_choice === 'string' ? req.tool_choice
        : !forced ? undefined : toolGroup ? 'required' : { type: 'function', name: names.sent(forced) };
    return { tools: toolGroup ? [{ type: 'namespace', ...toolGroup, tools }] : tools, ...(choice === undefined ? {} : { tool_choice: choice }) };
}

/** Rozmowa i narzędzia: pola `instructions`, `input`, `tools` i `tool_choice`. */
export function conversationFields(req: ChatRequest, ctx: ProviderContext, model: string, dialect: ResponsesDialect): Json {
    const visible = filterImageBlocks(withAcceptedToolIds(req.messages ?? [], RESPONSES_TOOL_IDS), { modelId: model, modelKey: model, models: ctx.models });
    const names = toolNames(req, dialect);
    return { ...inputFields(moveToolImagesToUser(visible), names, dialect), ...toolFields(req, names, dialect) };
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

function ownError(code: string, message: string): NormalizedError {
    return { code, message, http_status: null };
}

/** Odpowiedź urwana przed `response.completed`; także wtedy, gdy część tekstu już przyszła. */
function cutOffError(): NormalizedError {
    return ownError('stream_incomplete', t('model.answer_cut_off'));
}

/** Jak skończyła się odpowiedź: błąd, `length` = ucięta limitem, ale do pokazania, `null` = pełna. */
function endingOf(type: string, response: Json | null, dialect: ResponsesDialect, apiKey: string | undefined): NormalizedError | 'length' | null {
    if (type === 'response.failed' || response?.status === 'failed') return secureProviderError(response?.error ?? 'Response failed', apiKey);
    if (type !== 'response.incomplete' && response?.status !== 'incomplete') return null;
    const reason = asText(asRecord(response?.incomplete_details)?.reason).slice(0, 60) || 'unknown';
    if (reason === 'max_output_tokens' && dialect.lengthLimit === 'finish') return 'length';
    return ownError('response_incomplete', t('model.answer_incomplete', { reason }));
}

/** Argumenty zamkniętego wywołania. Uciętemu, które ich nie podało, `{}` pozwoliłoby się wykonać. */
function finalArguments(call: Json): string {
    return asText(call.arguments) || (call.status === 'incomplete' ? '' : '{}');
}

export class ResponsesDecoder implements StreamDecoder {
    private readonly frames = new SseFrames();
    private readonly names: ToolNames;
    private readonly dialect: ResponsesDialect;
    /** Klucz TEGO żądania: serwer potrafi odbić go w treści błędu. */
    private readonly apiKey: string | undefined;
    /** Pozycja w odpowiedzi serwera -> wywołanie narzędzia; `sent` = ile argumentów już poszło dalej. */
    private readonly calls = new Map<number, { slot: number; sent: string }>();
    private textItem: unknown = null;
    private reasoningPart: string | null = null;
    private ended = false;
    droppedFrames = 0;

    constructor(req: ChatRequest, dialect: ResponsesDialect, apiKey?: string) {
        this.names = toolNames(req, dialect);
        this.dialect = dialect;
        this.apiKey = apiKey;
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
                const ending = endingOf(type, response, this.dialect, this.apiKey);
                this.end(ending && ending !== 'length' ? { type: 'error', error: ending }
                    : { type: 'done', finishReason: ending ?? (this.calls.size ? 'tool_calls' : 'stop') }, out);
                return;
            }
            case 'error':
                this.end({ type: 'error', error: secureProviderError(event.error ?? { message: event.message, code: event.code, param: event.param }, this.apiKey) }, out);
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
        if (event.type === 'response.output_item.done') this.rest(index, finalArguments(item), out);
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

/** Odpowiedź bez strumienia, czyli końcowy obiekt `response`, w kształcie kanonicznym. */
export function parseResponse(body: unknown, req: ChatRequest, ctx: ProviderContext, dialect: ResponsesDialect, apiKey?: string): OpenAiCompletion {
    const response = asRecord(body);
    const completion: OpenAiCompletion = {
        object: 'chat.completion', model: asText(response?.model) || ctx.modelId,
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: null }], usage: {},
    };
    const ending = endingOf('', response, dialect, apiKey) ?? (response?.error ? secureProviderError(response.error, apiKey) : null)
        ?? (response?.status === 'completed' ? null : cutOffError());
    completion.usage = canonicalUsage(response?.usage) ?? {};
    if (ending && ending !== 'length') return { ...completion, error: ending };

    const texts: string[] = [];
    const thoughts: string[] = [];
    const calls: OpenAiToolCall[] = [];
    const names = toolNames(req, dialect);
    for (const raw of Array.isArray(response?.output) ? response.output : []) {
        const item = asRecord(raw);
        const parts = (list: unknown, field: string) => (Array.isArray(list) ? list : []).map(part => asText(asRecord(part)?.[field])).filter(Boolean);
        if (item?.type === 'message') texts.push([...parts(item.content, 'text'), ...parts(item.content, 'refusal')].join(''));
        else if (item?.type === 'reasoning') thoughts.push(...parts(item.summary, 'text'));
        else if (item?.type === 'function_call') {
            calls.push({ id: asText(item.call_id), type: 'function', function: { name: names.original(asText(item.name)), arguments: finalArguments(item) } });
        }
    }
    const { message } = completion.choices[0];
    message.content = texts.filter(Boolean).join(BLOCK_SEPARATOR);
    if (thoughts.length) message.reasoning_content = thoughts.join(BLOCK_SEPARATOR);
    if (calls.length) message.tool_calls = calls;
    completion.choices[0].finish_reason = ending ?? (calls.length ? 'tool_calls' : 'stop');
    return completion;
}
