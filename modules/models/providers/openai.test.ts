/** Dostawca `openai`: Responses API pod adresem OpenAI, a pod własnym adresem dawne `/chat/completions`. */
import test from 'ava';
import { openaiProvider } from './openai.js';
import { CHAT_PROVIDERS, PROVIDER_INFO } from '../registry.js';
import { completed, sse, textAnswer, textDelta } from '../chatgpt/testUtils/fakeOpenAi.js';
import { CapturingHttpClient, collect, collectEvents, makeCtx, makeModel } from '../testing/harness.js';
import type { ChatRequest, ChatTool, HttpRequestSpec, ModelInfo, NormalizedError, OpenAiCompletion, OpenAiRequestMessage, ProviderContext } from '../contracts.js';

type Json = Record<string, any>;
const KEY = 'klucz-bez-prefiksu-0123456789';
const MESSAGES: OpenAiRequestMessage[] = [{ role: 'user', content: 'cześć' }];
const ctx = (modelId = 'gpt-6.2-sol', extra: Partial<ProviderContext> = {}) => makeCtx({ modelId, apiKey: KEY, ...extra });
const body = (req: ChatRequest, modelId?: string, stream = true, extra: Partial<ProviderContext> = {}): Json =>
    JSON.parse(openaiProvider.buildRequest(req, ctx(modelId, extra), stream).body!) as Json;
const tool = (name: string): ChatTool => ({ type: 'function', function: { name, description: `opis ${name}`, parameters: { type: 'object', properties: { path: { type: 'string' } } } } });
const sentTool = (name: string) => ({ type: 'function', name, description: `opis ${name}`, parameters: { type: 'object', properties: { path: { type: 'string' } } }, strict: false });
const decoder = (req: ChatRequest = { messages: [] }) => openaiProvider.createStreamDecoder(req, ctx());

/** Tura przez `ChatModel`: opis żądania i to, co dostał konsument. */
async function streamed(reply: string, options: { ctx?: Partial<ProviderContext>; req?: Partial<ChatRequest> } = {}) {
    const sent: HttpRequestSpec[] = [];
    const model = makeModel(openaiProvider, {
        ctx: ctx('gpt-6.2-sol', options.ctx),
        transport: { open: async (spec, sink) => { sent.push(spec); sink.onChunk(reply); return { status: 200, headers: {}, body: '' }; } },
    });
    const outcome = await model.stream({ messages: MESSAGES, ...options.req }).then(answer => ({ answer, error: null }), (error: NormalizedError) => ({ answer: null, error }));
    return { spec: sent[0], ...outcome };
}
async function completeWith(reply: Json, req: Partial<ChatRequest> = {}): Promise<{ body: Json; answer: OpenAiCompletion | null; error: NormalizedError | null }> {
    const http = new CapturingHttpClient({ body: reply });
    const outcome = await makeModel(openaiProvider, { http, ctx: ctx() }).complete({ messages: MESSAGES, ...req })
        .then(answer => ({ answer, error: null }), (error: NormalizedError) => ({ answer: null, error }));
    return { body: JSON.parse(http.lastSpec!.body!) as Json, ...outcome };
}

test('pełny cykl narzędzia: system na swoim miejscu, para wywołanie i wynik, limit, siła i klucz cache', t => {
    const messages: OpenAiRequestMessage[] = [
        { role: 'system', content: 'Zasady' }, { role: 'user', content: 'Czytaj' },
        { role: 'assistant', content: 'Już', reasoning_content: 'tajne myśli', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: { path: 'a.md' } } }] },
        { role: 'tool', tool_call_id: 'call_1', content: 'treść' }, { role: 'system', content: 'Dopisek' },
    ];
    const request = openaiProvider.buildRequest({
        messages, tools: [tool('read')], tool_choice: 'auto', temperature: 0.3, max_tokens: 900, thinking: true, effort: 'high', agentName: 'Klara Test',
        stream_options: { include_usage: true }, nieznane: 1,
    }, makeCtx({ modelId: 'gpt-6.2-sol', apiKey: ` ${KEY}\n` }), true);
    t.is(request.url, 'https://api.openai.com/v1/responses');
    t.is(request.method, 'POST');
    t.deepEqual(request.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` });
    t.deepEqual(JSON.parse(request.body!), {
        model: 'gpt-6.2-sol', store: false, stream: true,
        input: [
            { role: 'developer', content: 'Zasady' },
            { role: 'user', content: 'Czytaj' },
            { role: 'assistant', content: 'Już' },
            { type: 'function_call', call_id: 'call_1', name: 'read', arguments: '{"path":"a.md"}' },
            { type: 'function_call_output', call_id: 'call_1', output: 'treść' },
            { role: 'developer', content: 'Dopisek' },
        ],
        tools: [sentTool('read')], tool_choice: 'auto',
        max_output_tokens: 900, reasoning: { effort: 'high', summary: 'auto' }, prompt_cache_key: 'pkm-agent-Klara-Test',
    });
});

test('sama rozmowa w strumieniu też prosi o streszczenie: to jedyny znak życia przez całe myślenie', t => {
    t.deepEqual(body({ messages: MESSAGES }), {
        model: 'gpt-6.2-sol', store: false, stream: true, input: [{ role: 'user', content: 'cześć' }], max_output_tokens: 16384, reasoning: { summary: 'auto' },
    });
});

test('model sprzed GPT-5 dostaje temperaturę, a siły i streszczenia myślenia nie', t => {
    t.deepEqual(body({ messages: MESSAGES, temperature: 0.3, effort: 'high', thinking: true }, 'gpt-4o'), {
        model: 'gpt-4o', store: false, stream: true, input: [{ role: 'user', content: 'cześć' }], max_output_tokens: 16384, temperature: 0.3,
    });
});

test('temperatura idzie tylko do rodzin gpt-3.5 i gpt-4, także strojonych', t => {
    const sent = (modelId: string) => body({ messages: MESSAGES }, modelId, true, { temperature: 0.7 }).temperature as number | undefined;
    for (const id of ['gpt-3.5-turbo', 'gpt-4', 'gpt-4-turbo', 'gpt-4o-mini', 'gpt-4.1', 'chatgpt-4o-latest', 'ft:gpt-4o-2024-08-06:firma::abc']) t.is(sent(id), 0.7, id);
    for (const id of ['gpt-5', 'gpt-6-luna', 'gpt-6.2-sol', 'o3', 'ft:o4-mini:firma::abc', 'chat-latest', 'gpt-40', 'zupełnie-nowy']) t.is(sent(id), undefined, id);
});

test('tor bez strumienia: jedna odpowiedź, wybrana siła zostaje, a streszczenia myślenia nie ma', t => {
    t.deepEqual(body({ messages: MESSAGES, thinking: true, effort: 'low' }, 'gpt-6.2-sol', false), {
        model: 'gpt-6.2-sol', store: false, stream: false, input: [{ role: 'user', content: 'cześć' }], max_output_tokens: 16384, reasoning: { effort: 'low' },
    });
    t.false('reasoning' in body({ messages: MESSAGES, thinking: true }, 'gpt-6.2-sol', false));
});

test('myślenie: streszczenie dla każdego modelu myślącego, chyba że serwer go odmówił, a pro nie dostaje siły', t => {
    const reasoning = (modelId: string, req: Partial<ChatRequest>) => body({ messages: MESSAGES, ...req }, modelId).reasoning as unknown;
    t.deepEqual(reasoning('gpt-6.2-sol', { thinking: true }), { summary: 'auto' });
    t.deepEqual(reasoning('gpt-6.2-sol', { effort: 'medium' }), { effort: 'medium', summary: 'auto' });
    t.deepEqual(reasoning('gpt-6.2-sol', { effort: 'medium', thinking: false }), { effort: 'medium', summary: 'auto' });
    t.deepEqual(reasoning('gpt-6.2-sol', { effort: 'medium', thinking: true, withoutThinkingSummary: true }), { effort: 'medium' });
    t.is(reasoning('gpt-6.2-sol', { thinking: true, withoutThinkingSummary: true }), undefined);
    t.deepEqual(reasoning('gpt-5.5-pro', { effort: 'low', thinking: true }), { summary: 'auto' });
    t.is(reasoning('chat-latest', { effort: 'low', thinking: true }), undefined);
});

test('rezygnacja ze streszczenia to znacznik dla dostawcy OpenAI, nie pole API: nie trafia do żadnego ciała', t => {
    const providers = [...Object.values(CHAT_PROVIDERS), openaiProvider.forContext(ctx('gpt-6.2-sol', { endpoint: 'https://most.example/v1/chat/completions' }))];
    t.is(providers.length, 11);
    for (const provider of providers) for (const stream of [true, false]) {
        const { body: sent } = provider.buildRequest({ messages: MESSAGES, withoutThinkingSummary: true }, ctx('text-only'), stream);
        t.false(sent!.includes('withoutThinkingSummary'), `${provider.info.id}, stream=${stream}`);
    }
});

test('limit odpowiedzi: żądanie, potem kontekst, potem tabela, a nigdy mniej niż 16', t => {
    const limit = (max_tokens?: number, maxOutputTokens?: number) => body({ messages: MESSAGES, max_tokens }, undefined, true, { maxOutputTokens }).max_output_tokens as number;
    t.deepEqual([limit(500, 900), limit(undefined, 900), limit(), limit(1), limit(undefined, 15), limit(17)], [500, 900, 16384, 16, 16, 17]);
});

test('wymuszone narzędzie wskazuje jedno, a lista zostaje cała', t => {
    const forced = body({ messages: MESSAGES, tools: [tool('a'), tool('b')], tool_choice: { type: 'function', function: { name: 'b' } } });
    t.deepEqual(forced.tools, [sentTool('a'), sentTool('b')]);
    t.deepEqual(forced.tool_choice, { type: 'function', name: 'b' });
});

test('nazwy spoza dozwolonych idą zamienione, a pętla dostaje oryginalne; identyfikatory wywołań też pasują', t => {
    const odd = ['srv__files.search/v2', 'moje narzędzie', 'x'.repeat(65)];
    const fine = ['read', 'a-b_C9', 'y'.repeat(64)];
    const request: ChatRequest = { tools: [...odd, ...fine].map(tool), tool_choice: { type: 'function', function: { name: 'moje narzędzie' } }, messages: [
        { role: 'user', content: 'x' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'functions.read:0', type: 'function', function: { name: odd[0], arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'functions.read:0', content: 'wynik' },
    ] };
    const { tools, input, tool_choice } = body(request);
    const sent = (tools as Json[]).map(entry => entry.name as string);
    for (const name of sent) t.regex(name, /^[a-zA-Z0-9_-]{1,64}$/);
    t.is(new Set(sent).size, 6);
    t.deepEqual(sent.slice(3), fine, 'dozwolone nazwy zostają');
    t.is(input[1].name, sent[0], 'historia i lista mówią o tym samym narzędziu');
    t.is(tool_choice.name, sent[1]);
    t.regex(input[1].call_id, /^[a-zA-Z0-9_-]{1,40}$/);
    t.is(input[2].call_id, input[1].call_id);

    [...odd, ...fine].forEach((name, index) => {
        const item = { type: 'function_call', call_id: 'c9', name: sent[index], arguments: '{"a":1}' };
        const calls = [{ id: 'c9', type: 'function' as const, function: { name, arguments: '{"a":1}' } }];
        t.deepEqual(collect(decoder(request), [sse({ type: 'response.output_item.done', output_index: 0, item }, completed([item]))]).choices[0].message.tool_calls, calls);
        t.deepEqual(openaiProvider.parseCompletion({ status: 'completed', output: [item] }, request, ctx()).choices[0].message.tool_calls, calls);
    });
});

test('obrazy: od użytkownika i z wyniku narzędzia, a model tekstowy dostaje zastępnik', t => {
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD', detail: 'high' } };
    const messages: OpenAiRequestMessage[] = [
        { role: 'user', content: [{ type: 'text', text: 'Co to?' }, image] },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'view', arguments: '' } }] },
        { role: 'tool', tool_call_id: 'c', content: [{ type: 'text', text: 'plik' }, image] },
    ];
    const picture = { type: 'input_image', image_url: 'data:image/png;base64,QUJD', detail: 'high' };
    t.deepEqual(body({ messages }).input, [
        { role: 'user', content: [{ type: 'input_text', text: 'Co to?' }, picture] },
        { type: 'function_call', call_id: 'c', name: 'view', arguments: '{}' },
        { type: 'function_call_output', call_id: 'c', output: 'plik\n[Image attached in the next message.]' },
        { role: 'user', content: [{ type: 'input_text', text: 'Image(s) returned by tool call(s): c' }, picture] },
    ]);
    const plain = JSON.stringify(body({ messages }, 'text-only').input);
    t.false(plain.includes('QUJD'));
    t.true(plain.includes('Image skipped - the model does not support vision.'));
});

const TWO_TOOLS = sse(
    { type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: 'Myślę' },
    textDelta('Zażółć ', 'm1'), textDelta('🙂', 'm1'),
    { type: 'response.output_item.added', output_index: 2, item: { type: 'function_call', status: 'in_progress', call_id: 'call_a', name: 'read', arguments: '' } },
    { type: 'response.output_item.added', output_index: 3, item: { type: 'function_call', status: 'in_progress', call_id: 'call_b', name: 'list', arguments: '' } },
    { type: 'response.function_call_arguments.delta', output_index: 3, delta: '{"b":' },
    { type: 'response.function_call_arguments.delta', output_index: 2, delta: '{"a":1}' },
    { type: 'response.function_call_arguments.delta', output_index: 3, delta: '2}' },
    { type: 'response.output_item.done', output_index: 2, item: { type: 'function_call', status: 'completed', call_id: 'call_a', name: 'read', arguments: '{"a":1}' } },
    { type: 'response.output_item.done', output_index: 3, item: { type: 'function_call', status: 'completed', call_id: 'call_b', name: 'list', arguments: '{"b":2}' } },
    completed([], { input_tokens: 100, input_tokens_details: { cached_tokens: 60 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 7 }, total_tokens: 120 }),
);

test('strumień: tekst, myślenie, dwa narzędzia naraz i zużycie; całość i kawałki dają to samo', t => {
    const whole = collect(decoder(), [TWO_TOOLS]);
    t.deepEqual(whole.choices, [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: 'Zażółć 🙂', reasoning_content: 'Myślę', tool_calls: [
        { id: 'call_a', type: 'function', function: { name: 'read', arguments: '{"a":1}' } },
        { id: 'call_b', type: 'function', function: { name: 'list', arguments: '{"b":2}' } },
    ] } }]);
    t.deepEqual(whole.usage, {
        prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 60, cache_creation_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 7 },
    });
    for (const size of [1, 7, 64]) t.deepEqual(collect(decoder(), TWO_TOOLS.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!), whole, `porcje po ${size}`);
});

test('klucz odbity w błędzie w paśmie, w response.failed i w odpowiedzi bez strumienia nie wychodzi', async t => {
    const bad = { code: 'invalid_api_key', message: `Zły klucz: ${KEY}` };
    const failed = { status: 'failed', error: bad };
    const errors = [
        (await streamed(sse({ type: 'error', ...bad }))).error, (await streamed(sse(textDelta('Pół'), { type: 'response.failed', response: failed }))).error,
        (await completeWith(failed)).error,
    ];
    for (const error of errors) {
        t.is(error!.message, 'Zły klucz: [REDACTED]');
        t.is(error!.code, 'invalid_api_key');
        t.false(JSON.stringify(error).includes(KEY));
    }
});

const incomplete = (output: Json[], reason = 'max_output_tokens') => ({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason }, output, usage: { input_tokens: 5, output_tokens: 16 } } });
const cutCall = (args: string) => ({ type: 'function_call', status: 'incomplete', call_id: 'c1', name: 'read', arguments: args });
const wholeCall = { type: 'function_call', status: 'completed', call_id: 'c1', name: 'read', arguments: '' };

test('limit długości: tekst zostaje z powodem length, a inny powód jest błędem', async t => {
    const cut = await streamed(sse(textDelta('Pół zda'), incomplete([])));
    t.deepEqual(cut.answer!.choices, [{ index: 0, message: { role: 'assistant', content: 'Pół zda' }, finish_reason: 'length' }]);
    t.is(cut.answer!.usage.completion_tokens, 16);
    const filtered = await streamed(sse(textDelta('Pół zda'), incomplete([], 'content_filter')));
    t.is(filtered.error!.code, 'response_incomplete');
    t.true(filtered.error!.message.includes('content_filter'));
});

test('wywołanie ucięte przed argumentami zostaje z pustymi, a kompletne bez argumentów dostaje {}', t => {
    const events = (item: Json, ...more: Json[]) => sse({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } }, ...more,
        { type: 'response.output_item.done', output_index: 0, item });
    const argumentsOf = (answer: OpenAiCompletion) => [answer.choices[0].finish_reason, answer.choices[0].message.tool_calls![0].function.arguments];
    t.deepEqual(argumentsOf(collect(decoder(), [events(cutCall('')) + sse(incomplete([cutCall('')]))])), ['length', '']);
    t.deepEqual(argumentsOf(collect(decoder(), [events(cutCall('{"pa'), { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"pa' }) + sse(incomplete([]))])), ['length', '{"pa']);
    t.deepEqual(argumentsOf(collect(decoder(), [events(wholeCall) + sse(completed([wholeCall]))])), ['tool_calls', '{}']);
    const parsed = (event: Json) => argumentsOf(openaiProvider.parseCompletion(event.response, { messages: [] }, ctx()));
    t.deepEqual(parsed(incomplete([cutCall('')])), ['length', '']);
    t.deepEqual(parsed(incomplete([cutCall('{"pa')])), ['length', '{"pa']);
    t.deepEqual(parsed(completed([wholeCall])), ['tool_calls', '{}']);
});

test('końcowa odmowa to rozliczenia, po typie albo po kodzie, a nie każde 429', t => {
    const refused = (error: unknown, status = 429) => openaiProvider.isFinalRefusal(status, JSON.stringify({ error }));
    t.true(refused({ type: 'insufficient_quota', code: null }));
    t.true(refused({ type: null, code: 'organization_usage_limit_exceeded' }));
    t.false(refused({ type: 'tokens', code: 'rate_limit_exceeded' }));
    t.false(refused({ type: 'rate_limit_error', code: 'slow_down' }));
    t.false(refused({ type: 'insufficient_quota', code: null }, 503));
    t.false(refused({ type: null, code: 429 }));
    t.false(refused('insufficient_quota'));
    for (const text of ['', 'nie json', '[]']) t.false(openaiProvider.isFinalRefusal(429, text));
});

test('brak znacznika końca to błąd, nawet gdy tekst już przyszedł', async t => {
    const cut = await streamed(sse(textDelta('Pół odpowiedzi')));
    t.is(cut.error!.code, 'stream_incomplete');
    const late = await streamed(textAnswer('Całość').trimEnd());
    t.is(late.answer!.choices[0].message.content, 'Całość', 'ostatnia ramka bez pustej linii to nadal koniec');
    const broken = decoder();
    broken.feed('data: {zepsute\n\n');
    t.is(broken.droppedFrames, 1);
    t.is(collectEvents(decoder(), [textAnswer('x')]).at(-1)!.type, 'done');
});

test('complete(): pełna odpowiedź, niepowodzenie, ucięcie limitem i ciało bez statusu', async t => {
    const text = (value: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: value }] });
    const full = await completeWith({ status: 'completed', model: 'gpt-6.2-sol-2026-11-01', output: [{ type: 'reasoning', summary: [] }, text('Gotowe')], usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } });
    t.is(full.body.stream, false);
    t.deepEqual(full.answer, {
        object: 'chat.completion', model: 'gpt-6.2-sol-2026-11-01',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Gotowe' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, prompt_tokens_details: { cached_tokens: 0, cache_creation_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } },
    });
    t.is((await completeWith({ status: 'failed', error: { code: 'server_error', message: 'Padło' } })).error!.code, 'server_error');
    const cut = await completeWith(incomplete([text('Pół zda')]).response);
    t.deepEqual(cut.answer!.choices, [{ index: 0, message: { role: 'assistant', content: 'Pół zda' }, finish_reason: 'length' }]);
    t.is((await completeWith(incomplete([text('Pół')], 'content_filter').response)).error!.code, 'response_incomplete');
    t.is((await completeWith({})).error!.code, 'stream_incomplete');
});

test('adres OpenAI: domyślny, wpisany ze starą ścieżką i regionalny idą przez Responses na tym samym hoście', async t => {
    for (const [endpoint, url] of [
        [undefined, 'https://api.openai.com/v1/responses'], ['', 'https://api.openai.com/v1/responses'], ['  https://api.openai.com ', 'https://api.openai.com/v1/responses'],
        ['https://api.openai.com/v1/chat/completions', 'https://api.openai.com/v1/responses'], ['https://API.openai.com:443/v1/', 'https://api.openai.com/v1/responses'],
        ['https://eu.api.openai.com/v1/chat/completions', 'https://eu.api.openai.com/v1/responses'],
    ] as const) {
        const { spec, answer } = await streamed(textAnswer('ok'), { ctx: { endpoint } });
        t.is(spec.url, url, String(endpoint));
        t.is(answer!.choices[0].message.content, 'ok');
        t.true(Array.isArray((JSON.parse(spec.body!) as Json).input));
    }
});

test('własny adres dostaje dawne żądanie czatu co do pola, a strumień może się skończyć bez [DONE]', async t => {
    const chat = 'data: {"choices":[{"delta":{"content":"Pół odpowiedzi"}}]}\n\n';
    const endpoint = 'https://most.example/v1/chat/completions';
    const { spec, answer } = await streamed(chat, {
        ctx: { endpoint, agentName: 'Klara Test', temperature: 0.7, maxOutputTokens: 900 },
        req: { messages: [{ role: 'system', content: 'Zasady' }, ...MESSAGES], tools: [tool('read')], tool_choice: 'auto', effort: 'high', thinking: true, nieznane: 1 },
    });
    t.is(spec.url, endpoint);
    t.deepEqual(spec.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` });
    t.deepEqual(JSON.parse(spec.body!), {
        nieznane: 1, model: 'gpt-6.2-sol', messages: [{ role: 'system', content: 'Zasady' }, { role: 'user', content: 'cześć' }], stream: true, max_tokens: 900,
        reasoning_effort: 'high', temperature: 0.7, tools: [tool('read')], tool_choice: 'auto', stream_options: { include_usage: true }, prompt_cache_key: 'pkm-agent-Klara-Test',
    });
    t.is(answer!.choices[0].message.content, 'Pół odpowiedzi');
    for (const lookalike of ['https://api.openai.com.zly.example', 'https://zlyapi.openai.com.pl/v1', 'http://api.openai.com/v1/chat/completions', 'https://zly.example/https://api.openai.com', 'https://api.openai.com@zly.example/v1']) {
        const { spec: foreign } = await streamed(chat, { ctx: { endpoint: lookalike } });
        t.is(foreign.url, lookalike, 'klucz idzie tylko tam, gdzie wpisał go użytkownik');
        t.true(Array.isArray((JSON.parse(foreign.body!) as Json).messages));
    }
});

test('klucz cache: nazwa agenta z żądania albo z kontekstu, najwyżej 64 znaki, bez nazwy nie ma pola', t => {
    const keyFor = (agentName?: string, fromContext?: string) => body({ messages: MESSAGES, agentName }, undefined, true, { agentName: fromContext }).prompt_cache_key as string | undefined;
    t.is(keyFor('Klara Test', 'Inna'), 'pkm-agent-Klara-Test');
    t.is(keyFor(undefined, 'Klara Test'), 'pkm-agent-Klara-Test');
    t.is(keyFor(undefined, 'A'.repeat(80)), `pkm-agent-${'A'.repeat(54)}`);
    t.false('prompt_cache_key' in body({ messages: MESSAGES }));
});

test('metryczka: ten sam opis w rejestrze i u dostawcy, koniec tylko ze znacznikiem', t => {
    t.deepEqual(openaiProvider.info, PROVIDER_INFO.openai);
    t.is(PROVIDER_INFO.openai.defaultEndpoint, 'https://api.openai.com/v1/responses');
    t.true(PROVIDER_INFO.openai.endsOnlyWithSentinel);
});

const LISTED = [
    'gpt-4o', 'whisper-1', 'DALL-E-3', 'text-embedding-3-small', 'gpt-4o-mini', 'omni-moderation-latest', 'gpt-6.2-sol', 'gpt-image-2.6-flare', 'chatgpt-image-latest', 'sora-2',
    'gpt-realtime-2.1', 'gpt-live-1.2', 'gpt-audio-1.5', 'gpt-transcribe', 'gpt-4o-mini-transcribe-2025-12-15', 'gpt-4o-mini-tts', 'gpt-4o-realtime-preview', 'GPT-4o-audio-preview', 'chat-latest',
];

test('lista modeli zostawia modele rozmowy, a pobiera się z hosta, do którego należy klucz', async t => {
    const listed = async (endpoint?: string): Promise<{ urls: string[]; models: ModelInfo[] }> => {
        const http = new CapturingHttpClient({ body: { data: LISTED.map(id => ({ id })) } });
        const models = await makeModel(openaiProvider, { http, ctx: ctx('gpt-6.2-sol', { endpoint }) }).listModels();
        return { urls: http.specs.map(spec => spec.url), models };
    };
    const { urls, models } = await listed();
    t.deepEqual(models.map(entry => entry.id), ['gpt-4o', 'gpt-4o-mini', 'gpt-6.2-sol', 'chat-latest']);
    t.deepEqual(urls, ['https://api.openai.com/v1/models']);
    t.deepEqual((await listed('https://eu.api.openai.com/v1/chat/completions')).urls, ['https://eu.api.openai.com/v1/models']);
    t.deepEqual((await listed('https://most.example/v1/chat/completions')).urls, ['https://most.example/v1/models']);
    t.deepEqual((await listed('https://most.example/czat')).urls, [], 'nieznany adres listy: bez żądania, nie pod adres OpenAI');
});
