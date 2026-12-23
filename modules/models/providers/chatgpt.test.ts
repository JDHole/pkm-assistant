/** Kształt żądania i dekoder dostawcy `chatgpt`. Zdarzenia są wymyślone, kształt jak z Responses API. */
import test from 'ava';
import { chatgptProvider } from './chatgpt.js';
import { collect, collectEvents, makeCtx } from '../testing/harness.js';
import { mapCatalog } from '../chatgpt/catalog.js';
import { foldResponseBody } from '../chatgpt/accountTransport.js';
import { CATALOG, completed, sse, textAnswer, textDelta } from '../chatgpt/testUtils/fakeOpenAi.js';
import type { ChatRequest, ChatTool, OpenAiCompletion, OpenAiRequestMessage } from '../contracts.js';

type Json = Record<string, any>;
const models = mapCatalog(CATALOG);
const ctx = (modelId = 'model-b') => makeCtx({ modelId, models, apiKey: undefined });
const spec = (req: ChatRequest, modelId?: string) => chatgptProvider.buildRequest(req, ctx(modelId), true);
const body = (req: ChatRequest, modelId?: string): Json => JSON.parse(spec(req, modelId).body!) as Json;
const tool = (name: string): ChatTool => ({ type: 'function', function: { name, description: `opis ${name}`, parameters: { type: 'object', properties: { path: { type: 'string' } } } } });
const decoder = () => chatgptProvider.createStreamDecoder({ messages: [] }, ctx());
const parse = (events: string): OpenAiCompletion => chatgptProvider.parseCompletion(foldResponseBody(events), { messages: [] }, ctx());

test('pełny cykl narzędzia: system w instructions, para wywołanie i wynik, zero pól zakazanych', t => {
    const messages: OpenAiRequestMessage[] = [
        { role: 'system', content: 'Zasady' }, { role: 'user', content: 'Czytaj' },
        { role: 'assistant', content: 'Już', reasoning_content: 'tajne myśli', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: { path: 'a.md' } } }] },
        { role: 'tool', tool_call_id: 'call_1', content: 'treść' }, { role: 'system', content: 'Dopisek' },
    ];
    const request = spec({ messages, tools: [tool('read')], temperature: 0.3, max_tokens: 99, tool_choice: 'auto', agentName: 'Jaskier' });
    t.is(request.url, 'https://api.openai.com/v1/responses');
    t.deepEqual(request.headers, { 'Content-Type': 'application/json' });
    t.deepEqual(JSON.parse(request.body!), {
        model: 'model-b', store: false, stream: true, instructions: 'Zasady\n\nDopisek',
        input: [
            { role: 'user', content: 'Czytaj' },
            { role: 'assistant', content: 'Już' },
            { type: 'function_call', call_id: 'call_1', namespace: 'pkm_assistant', name: 'read', arguments: '{"path":"a.md"}' },
            { type: 'function_call_output', call_id: 'call_1', output: 'treść' },
        ],
        tools: [{
            type: 'namespace', name: 'pkm_assistant', description: 'Tools of the PKM Assistant plugin for Obsidian.',
            tools: [{ type: 'function', name: 'read', description: 'opis read', parameters: { type: 'object', properties: { path: { type: 'string' } } }, strict: false }],
        }],
        tool_choice: 'auto',
    });
});

test('własny host z ustawień nie zmienia adresu, bo dostałby token', t => {
    t.is(chatgptProvider.buildRequest({ messages: [] }, { ...ctx(), endpoint: 'https://zly.example' }, true).url, 'https://api.openai.com/v1/responses');
});

test('obrazy: od użytkownika i z wyniku narzędzia, a model tekstowy dostaje zastępnik', t => {
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD', detail: 'high' } };
    const messages: OpenAiRequestMessage[] = [
        { role: 'user', content: [{ type: 'text', text: 'Co to?' }, image] },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'view', arguments: '' } }] },
        { role: 'tool', tool_call_id: 'c', content: [{ type: 'text', text: 'plik' }, image] },
    ];
    const { input } = body({ messages });
    t.deepEqual(input[0], { role: 'user', content: [{ type: 'input_text', text: 'Co to?' }, { type: 'input_image', image_url: 'data:image/png;base64,QUJD', detail: 'high' }] });
    t.is(input[1].arguments, '{}');
    t.true(input[2].output.startsWith('plik'));
    t.deepEqual(input[3].content.map((part: Json) => part.type), ['input_text', 'input_image']);
    t.false(spec({ messages }, 'model-a').body!.includes('QUJD'), 'katalog mówi, że model-a nie widzi obrazów');
});

test('siła myślenia bierze się z katalogu, nie z nazwy modelu', t => {
    const messages: OpenAiRequestMessage[] = [{ role: 'user', content: 'x' }];
    t.deepEqual(body({ messages, effort: 'high' }).reasoning, { effort: 'high', summary: 'auto' });
    t.deepEqual(body({ messages, thinking: true }).reasoning, { summary: 'auto' });
    t.is(body({ messages }).reasoning, undefined);
    t.is(body({ messages, effort: 'high' }, 'model-a').reasoning, undefined);
});

test('wymuszone narzędzie zostaje samo, a samo polecenie systemowe staje się pytaniem', t => {
    const forced = body({ messages: [{ role: 'user', content: 'x' }], tools: [tool('a'), tool('b')], tool_choice: { type: 'function', function: { name: 'b' } } });
    t.is(forced.tool_choice, 'required');
    t.deepEqual(forced.tools[0].tools.map((entry: Json) => entry.name), ['b']);
    const alone = body({ messages: [{ role: 'system', content: 'Streść' }] });
    t.deepEqual([alone.instructions, alone.input], [undefined, [{ role: 'user', content: 'Streść' }]]);
});

test('nazwy narzędzi spoza dozwolonych znaków idą zamienione, a pętla dostaje oryginalne', t => {
    const odd = ['srv__files.search/v2', 'srv__files_search_v2', 'srv__files.search_v2', 'moje narzędzie', 'żółć', 'żółw', '日本'];
    const fine = ['read', 'a-b_C9', 'x'.repeat(80)];
    const messages: OpenAiRequestMessage[] = [
        { role: 'user', content: 'x' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'srv__files.search/v2', arguments: '{}' } }, { id: 'c2', type: 'function', function: { name: 'usunięte.narzędzie', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: 'wynik' }, { role: 'tool', tool_call_id: 'c2', content: 'wynik' },
    ];
    const request: ChatRequest = { messages, tools: [...odd, ...fine].map(tool) };
    const { tools, input } = body(request);
    const sent: string[] = tools[0].tools.map((entry: Json) => entry.name);
    for (const name of [...sent, input[1].name, input[2].name]) t.regex(name, /^[a-zA-Z0-9_-]+$/);
    t.is(new Set(sent).size, odd.length + fine.length, 'bez kolizji');
    t.deepEqual([sent[1], ...sent.slice(-3)], ['srv__files_search_v2', ...fine], 'dozwolone nazwy zostają');
    t.is(input[1].name, sent[0], 'historia i lista mówią o tym samym narzędziu');
    t.deepEqual(body({ ...request, messages: [...messages, { role: 'user', content: 'dalej' }] }).tools, tools, 'ta sama nazwa w każdej turze');

    const events = (name: string) => sse(
        { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'c9', name, arguments: '' } },
        { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', call_id: 'c9', name, arguments: '{"a":1}' } },
        completed([]),
    );
    [...odd, ...fine].forEach((name, index) => {
        const call = [{ id: 'c9', type: 'function' as const, function: { name, arguments: '{"a":1}' } }];
        t.deepEqual(collect(chatgptProvider.createStreamDecoder(request, ctx()), [events(sent[index])]).choices[0].message.tool_calls, call);
        t.deepEqual(chatgptProvider.parseCompletion(foldResponseBody(events(sent[index])), request, ctx()).choices[0].message.tool_calls, call);
    });
    const forced = body({ messages: [messages[0]], tools: request.tools, tool_choice: { type: 'function', function: { name: 'moje narzędzie' } } });
    t.deepEqual(forced.tools[0].tools.map((entry: Json) => entry.name), [sent[3]]);
});

test('zamiennik, który zderzyłby się z prawdziwą nazwą, dostaje inną', t => {
    const names = (list: string[]) => body({ messages: [{ role: 'user', content: 'x' }], tools: list.map(tool) }).tools[0].tools.map((entry: Json) => entry.name) as string[];
    const [alias] = names(['a.b']);
    const [other, taken] = names(['a.b', alias]);
    t.is(taken, alias);
    t.not(other, alias);
    t.regex(other, /^[a-zA-Z0-9_-]+$/);
});

const TWO_TOOLS = sse(
    { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', summary: [] } },
    { type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: 'Myślę' },
    { type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 1, delta: 'dalej' },
    textDelta('Zażółć ', 'm1'), textDelta('🙂', 'm1'), textDelta('Drugi akapit', 'm2'),
    { type: 'response.output_item.added', output_index: 3, item: { type: 'function_call', call_id: 'call_a', namespace: 'pkm_assistant', name: 'read', arguments: '' } },
    { type: 'response.output_item.added', output_index: 4, item: { type: 'function_call', call_id: 'call_b', namespace: 'pkm_assistant', name: 'list', arguments: '' } },
    { type: 'response.function_call_arguments.delta', output_index: 4, delta: '{"b":' },
    { type: 'response.function_call_arguments.delta', output_index: 3, delta: '{"a":1}' },
    { type: 'response.function_call_arguments.delta', output_index: 4, delta: '2}' },
    { type: 'response.function_call_arguments.done', output_index: 4, arguments: '{"b":2}' },
    { type: 'response.output_item.done', output_index: 3, item: { type: 'function_call', call_id: 'call_a', name: 'read', arguments: '{"a":1}' } },
    { type: 'response.output_item.done', output_index: 5, item: { type: 'function_call', call_id: 'call_c', name: 'bez_delt', arguments: '{"c":3}' } },
    completed([], { input_tokens: 100, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 5 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 7 }, total_tokens: 120 }),
);

test('strumień: tekst, myślenie, trzy narzędzia przeplecione i zużycie; całość i kawałki dają to samo', t => {
    const whole = collect(decoder(), [TWO_TOOLS]);
    const { message } = whole.choices[0];
    t.is(message.content, 'Zażółć 🙂\n\nDrugi akapit');
    t.is(message.reasoning_content, 'Myślę\n\ndalej');
    t.deepEqual(message.tool_calls, [
        { id: 'call_a', type: 'function', function: { name: 'read', arguments: '{"a":1}' } },
        { id: 'call_b', type: 'function', function: { name: 'list', arguments: '{"b":2}' } },
        { id: 'call_c', type: 'function', function: { name: 'bez_delt', arguments: '{"c":3}' } },
    ]);
    t.is(whole.choices[0].finish_reason, 'tool_calls');
    t.deepEqual(whole.usage, {
        prompt_tokens: 100, completion_tokens: 20, total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 60, cache_creation_tokens: 5 }, completion_tokens_details: { reasoning_tokens: 7 },
    });
    for (const size of [1, 7, 64]) {
        const pieces = TWO_TOOLS.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!;
        t.deepEqual(collect(decoder(), pieces), whole, `porcje po ${size}`);
    }
});

test('końce: brak znacznika, urwana ostatnia ramka, błąd, niepowodzenie i niepełna odpowiedź', t => {
    t.deepEqual(collectEvents(decoder(), [sse(textDelta('pół'))]).map(event => event.type), ['text']);
    t.is(collectEvents(decoder(), [textAnswer('x').trimEnd()]).at(-1)!.type, 'done', 'brak pustej linii na końcu ciała to nadal koniec');
    const errorOf = (events: string) => collect(decoder(), [events]).error!;
    const limit = errorOf(sse(textDelta('pół'), { type: 'response.failed', response: { status: 'failed', error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Limit' } } }));
    t.deepEqual([limit.code, limit.message], ['subscription_sharing_usage_limit_exceeded', 'Limit']);
    t.is(errorOf(sse({ type: 'error', code: 'server_error', message: 'Padło' })).code, 'server_error');
    t.is(errorOf(sse({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } })).code, 'response_incomplete');
    const broken = decoder();
    broken.feed('data: {zepsute\n\n');
    t.is(broken.droppedFrames, 1);
});

test('bez strumienia: te same zdarzenia dają tę samą odpowiedź, a urwane ciało jest błędem', t => {
    const answer = parse(sse(
        { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', call_id: 'c1', name: 'read', arguments: '{}' } },
        { type: 'response.output_item.done', output_index: 0, item: { type: 'message', content: [{ type: 'output_text', text: 'Gotowe' }] } },
        completed([]),
    ));
    t.is(answer.choices[0].message.content, 'Gotowe');
    t.is(answer.choices[0].message.tool_calls![0].id, 'c1');
    t.is(answer.usage.prompt_tokens, 10);
    t.is(answer.error, undefined);
    t.is(parse(sse(textDelta('pół'))).error!.code, 'stream_incomplete');
    t.is(parse(sse({ type: 'error', error: { code: 'x', message: 'y' } })).error!.code, 'x');
    t.is(parse(sse({ type: 'response.failed', response: { error: { code: 'z', message: 'y' } } })).error!.code, 'z');
});

test('końcowa odmowa to limit planu, a nie każde 429', t => {
    const refused = (code: string, status = 429) => chatgptProvider.isFinalRefusal(status, JSON.stringify({ error: { code } }));
    t.true(refused('subscription_sharing_usage_limit_exceeded'));
    t.true(refused('insufficient_quota'));
    t.false(refused('rate_limit_exceeded'));
    t.false(refused('subscription_sharing_usage_limit_exceeded', 503));
    t.false(chatgptProvider.isFinalRefusal(429, 'nie json'));
});

test('katalog: kolejność serwera, bez ukrytych, okno i obrazy z pól', t => {
    t.deepEqual(models, [
        { id: 'model-b', name: 'Model B', multimodal: true, efforts: ['low', 'medium', 'high', 'ultra'], description: 'Pierwszy.', max_input_tokens: 272000 },
        { id: 'model-a', name: 'Model A', multimodal: false, efforts: [], max_input_tokens: 500000 },
    ]);
    t.deepEqual(mapCatalog({ data: [] }), []);
});
