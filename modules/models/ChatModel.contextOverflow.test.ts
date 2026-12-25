/**
 * Rozmowa, która nie mieści się w oknie modelu Ollamy.
 *
 * Bez `truncate: false` demon po cichu wycina początek promptu. Z tym polem odmawia błędem 400,
 * więc `ChatModel` mówi o tym użytkownikowi i zadaje to samo pytanie tak jak dawniej.
 * Treści odmów: Ollama 0.40.25 (zmierzone) i 0.12.6-0.20 (`runner/ollamarunner/runner.go`).
 */
import test from 'ava';
import { Notice } from 'obsidian';
import { setLocale } from '../../core/i18n/index.js';
import { PluginRuntime } from '../../core/runtime/PluginRuntime.js';
import { ChatModel } from './ChatModel.js';
import { clearModelCache, createModelForRole } from './modelResolver.js';
import { CHAT_PROVIDERS } from './registry.js';
import { ollamaProvider } from './providers/ollama.js';
import { __test__ as gateTest, acquireSlot } from './requestGate.js';
import { __test__ as refusalTest } from './thinkingRefusals.js';
import { CapturingHttpClient, makeCtx, makeSettings } from './testing/harness.js';
import type { ChatRequest, HttpRequestSpec, OpenAiCompletion, StreamSink } from './contracts.js';

const REQ: ChatRequest = { messages: [{ role: 'system', content: 'Jesteś Ada.' }, { role: 'user', content: 'czesc' }] };
const READ = { id: 'call_1', function: { index: 0, name: 'read', arguments: { path: 'a.md' } } };
const FRAMES = [
    `${JSON.stringify({ message: { role: 'assistant', content: 'odpowiedz', tool_calls: [READ] }, done: false })}\n`,
    '{"message":{"role":"assistant","content":""},"done":true,"done_reason":"stop"}\n',
];
const tooLong = (needed: number, window: number): string =>
    JSON.stringify({ error: `request (${needed} tokens) exceeds the available context size (${window} tokens), try increasing it` });

/** Demon, który odmawia wedle `refuse`, a resztę żądań przyjmuje. */
function makeModel(refuse: (body: Record<string, unknown>) => string | null, modelId = 'qwen3:8b') {
    const bodies: Array<Record<string, unknown>> = [];
    const shown: string[] = [];
    const http = new CapturingHttpClient({ body: { message: { role: 'assistant', content: 'streszczenie' }, done: true } });
    const model = new ChatModel({
        provider: ollamaProvider,
        ctx: makeCtx({ modelId, endpoint: 'http://localhost:11434' }),
        http,
        transport: {
            open: async (spec: HttpRequestSpec, sink: StreamSink) => {
                const body = JSON.parse(String(spec.body)) as Record<string, unknown>;
                bodies.push(body);
                const refusal = refuse(body);
                if (refusal) return { status: 400, headers: {}, body: refusal };
                for (const frame of FRAMES) sink.onChunk(frame);
                return { status: 200, headers: {}, body: '' };
            },
        },
        gate: { acquireSlot },
        notices: { show: message => { shown.push(message); return null; } },
        settings: makeSettings({ chat: { platform: 'ollama' } }),
    });
    return { model, bodies, shown, http };
}

const overflow = (needed: number, window: number) => (body: Record<string, unknown>) => (body.truncate === false ? tooLong(needed, window) : null);

test.beforeEach(() => { gateTest.reset(); refusalTest.reset(); setLocale('pl'); });
test.after.always(() => { setLocale('pl'); });

test.serial('za małe okno: użytkownik dostaje jeden komunikat i jedną odpowiedź', async t => {
    const { model, bodies, shown } = makeModel(overflow(9023, 4096));
    const done: OpenAiCompletion[] = [];
    let errors = 0;
    const result = await model.stream(REQ, { done: response => { done.push(response); }, error: () => { errors++; } });

    t.deepEqual(shown, ['Ta rozmowa potrzebuje 9023 tokenów, a okno modelu qwen3:8b w Ollamie ma 4096. Początek się nie mieści, więc agent może nie znać swoich zasad, części narzędzi i wcześniejszych wiadomości. Zwiększ Context length w ustawieniach Ollamy.']);
    t.is(errors, 0);
    t.is(done.length, 1);
    t.is(result.choices[0].message.content, 'odpowiedz');
    t.deepEqual(result.choices[0].message.tool_calls?.map(call => call.function.arguments), ['{"path":"a.md"}']);
    t.is(bodies.length, 2);
    const { truncate, ...first } = bodies[0];
    t.is(truncate, false);
    t.deepEqual(bodies[1], first, 'drugie żądanie to to samo pytanie bez truncate');
});

test.serial('odmowa zaraz po starcie wtyczki: pierwszy komunikat runtime jest prawdziwym oknem Obsidiana', async t => {
    const closed: unknown[] = [];
    const hide = Notice.prototype.hide;
    Notice.prototype.hide = function (this: Notice & { message?: unknown }) { closed.push(this.message); };
    t.teardown(() => { Notice.prototype.hide = hide; clearModelCache(); });
    const transport = {
        open: async (spec: HttpRequestSpec, sink: StreamSink) => {
            if (String(spec.body).includes('"truncate":false')) return { status: 400, headers: {}, body: tooLong(9023, 4096) };
            for (const frame of FRAMES) sink.onChunk(frame);
            return { status: 200, headers: {}, body: '' };
        },
    };
    const runtime = new PluginRuntime({ app: {}, manifest: { id: 'pkm-assistant', version: '2.7.1' }, loadData: async () => null } as never, {
        chat: { providers: CHAT_PROVIDERS, http: new CapturingHttpClient(), transport },
        defaults: makeSettings({ modelLibrary: { main: [{ platform: 'ollama', model: 'qwen3:8b', isDefault: true }] } }),
    } as never);
    await runtime.boot();

    const model = createModelForRole({ env: runtime } as never, 'main');
    const result = await model?.stream(REQ);
    // Zamknięcie przy demontażu dowodzi, że komunikat był na ekranie, a nie tylko w uchwycie.
    await runtime.dispose();

    t.is(result?.choices[0].message.content, 'odpowiedz');
    t.is(closed.length, 1);
    t.regex(String(closed[0]), /^Ta rozmowa potrzebuje 9023 tokenów, a okno modelu qwen3:8b w Ollamie ma 4096\./);
});

test.serial('następna wiadomość nie powtarza komunikatu, większe, ale wciąż za małe okno już tak', async t => {
    let window = 4096;
    const { model, shown } = makeModel(body => overflow(9023, window)(body));
    await model.stream(REQ);
    const second = await model.stream(REQ);
    t.is(second.choices[0].message.content, 'odpowiedz');
    t.is(shown.length, 1);
    window = 8192;
    await model.stream(REQ);
    t.is(shown.length, 2);
    t.regex(shown[1], /ma 8192\./);
});

test.serial('starsza Ollama odmawia bez liczb', async t => {
    setLocale('en');
    const { model, bodies, shown } = makeModel(body => (body.truncate === false ? '{"error":"the input length exceeds the context length"}' : null));
    const result = await model.stream(REQ);
    t.is(result.choices[0].message.content, 'odpowiedz');
    t.is(bodies.length, 2);
    t.deepEqual(shown, ['This conversation does not fit in the context window of qwen3:8b in Ollama. The beginning is left out, so the agent may not know its rules, some of its tools and earlier messages. Increase Context length in the Ollama settings.']);
});

test.serial('rozmowa mieści się w oknie: jedno żądanie i cisza', async t => {
    const { model, bodies, shown } = makeModel(() => null);
    await model.stream(REQ);
    t.is(bodies.length, 1);
    t.deepEqual(shown, []);
});

test.serial('model bez myślenia i z za małym oknem: obie odmowy po kolei, odpowiedź jedna', async t => {
    const { model, bodies, shown } = makeModel(body => (body.think ? '{"error":"\\"qwen3:8b\\" does not support thinking"}' : overflow(9023, 4096)(body)));
    const result = await model.stream({ ...REQ, thinking: true });
    t.is(result.choices[0].message.content, 'odpowiedz');
    t.deepEqual(bodies.map(body => [body.think, body.truncate]), [[true, false], [undefined, false], [undefined, undefined]]);
    t.is(shown.length, 1);
});

test.serial('odmowa także bez truncate kończy się błędem, bez trzeciej próby', async t => {
    const { model, bodies } = makeModel(() => tooLong(9023, 4096));
    const error = await model.stream(REQ).then(() => null, (e: unknown) => e as { http_status?: number });
    t.is(error?.http_status, 400);
    t.is(bodies.length, 2);
});

test.serial('żądanie bez strumienia nie umie ponowić, więc nie niesie truncate', async t => {
    const { model, http } = makeModel(() => null);
    const result = await model.complete(REQ);
    t.is(result.choices[0].message.content, 'streszczenie');
    t.false('truncate' in (JSON.parse(String(http.lastSpec?.body)) as object));
});
