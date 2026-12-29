/**
 * Odmowa myślenia: całego trybu (Ollama) albo samego streszczenia (OpenAI).
 *
 * Demon Ollamy odpowiada na `think: true` błędem „does not support thinking". `ChatModel` ponawia
 * wtedy żądanie raz, bez `think`, i zapamiętuje model, żeby kolejne tury nie płaciły za odmowę.
 * OpenAI odmawia samego `reasoning.summary`; wybrana siła myślenia zostaje.
 */
import test from 'ava';
import { ChatModel } from './ChatModel.js';
import { ollamaProvider } from './providers/ollama.js';
import { openaiProvider } from './providers/openai.js';
import { textAnswer } from './chatgpt/testUtils/fakeOpenAi.js';
import { __test__ as gateTest, acquireSlot } from './requestGate.js';
import { __test__ as refusalTest } from './thinkingRefusals.js';
import { CapturingHttpClient, makeCtx, makeSettings } from './testing/harness.js';
import type { ChatRequest, HttpRequestSpec } from './contracts.js';

const REQ: ChatRequest = { messages: [{ role: 'user', content: 'czesc' }], thinking: true };
const OK_FRAME = '{"message":{"role":"assistant","content":"odpowiedz"},"done":true,"done_reason":"stop"}\n';
const REFUSAL = (model: string) => JSON.stringify({ error: `"${model}" does not support thinking` });

/** Transport, który odrzuca `think` dla modeli bez myślenia, a resztę przyjmuje. */
function makeModel(modelId: string, thinkingModels: string[], onRefusal?: () => void) {
    const bodies: Array<Record<string, unknown>> = [];
    const transport = {
        open: async (spec: HttpRequestSpec, sink: { onChunk(text: string): void }) => {
            const body = JSON.parse(String(spec.body)) as Record<string, unknown>;
            bodies.push(body);
            if (body.think !== undefined && !thinkingModels.includes(modelId)) {
                onRefusal?.();
                return { status: 400, headers: {}, body: REFUSAL(modelId) };
            }
            sink.onChunk(OK_FRAME);
            return { status: 200, headers: {}, body: '' };
        },
    };
    const model = new ChatModel({
        provider: ollamaProvider,
        ctx: makeCtx({ modelId, endpoint: 'http://localhost:11434' }),
        http: new CapturingHttpClient(),
        transport: transport as never,
        gate: { acquireSlot },
        settings: makeSettings({ chat: { platform: 'ollama' } }),
    });
    return { model, bodies };
}

test.beforeEach(() => { gateTest.reset(); refusalTest.reset(); });

test.serial('model bez myślenia: tura kończy się odpowiedzią po jednym ponowieniu bez think', async t => {
    const { model, bodies } = makeModel('qwen3-vl:4b-instruct', []);
    let errors = 0;
    const result = await model.stream(REQ, { error: () => { errors++; } });
    t.is(errors, 0, 'odmowa myślenia nie jest błędem widocznym dla konsumenta');
    t.is(result.choices[0].message.content, 'odpowiedz');
    t.is(bodies.length, 2);
    t.is(bodies[0].think, true);
    t.false('think' in bodies[1]);
});

test.serial('model z myśleniem: żądanie niesie think i nie jest ponawiane', async t => {
    const { model, bodies } = makeModel('qwen3:8b', ['qwen3:8b']);
    const result = await model.stream(REQ);
    t.is(result.choices[0].message.content, 'odpowiedz');
    t.is(bodies.length, 1);
    t.is(bodies[0].think, true);
});

test.serial('drugi raz ten sam model bez myślenia nie płaci za odmowę', async t => {
    const { model, bodies } = makeModel('qwen3-vl:4b-instruct', []);
    await model.stream(REQ);
    const second = await model.stream(REQ);
    t.is(second.choices[0].message.content, 'odpowiedz');
    t.is(bodies.length, 3, 'pierwsza tura: odmowa + ponowienie, druga tura: jedno żądanie');
    t.false('think' in bodies[2]);
});

test.serial('inny błąd 400 nie jest traktowany jak brak myślenia', async t => {
    const bodies: number[] = [];
    const model = new ChatModel({
        provider: ollamaProvider,
        ctx: makeCtx({ modelId: 'x:1b', endpoint: 'http://localhost:11434' }),
        http: new CapturingHttpClient(),
        transport: { open: async () => { bodies.push(1); return { status: 400, headers: {}, body: '{"error":"inny blad"}' }; } } as never,
        gate: { acquireSlot },
        settings: makeSettings({ chat: { platform: 'ollama' } }),
    });
    const error = await model.stream(REQ).then(() => null, (e: unknown) => e as { http_status?: number });
    t.is(error?.http_status, 400);
    t.is(bodies.length, 1);
});

test.serial('samo effort: ponowione żądanie nie niesie ani effort, ani thinking', async t => {
    const { model, bodies } = makeModel('qwen3:8b', []);
    const result = await model.stream({ messages: REQ.messages, effort: 'high' });
    t.is(result.choices[0].message.content, 'odpowiedz');
    t.is(bodies.length, 2);
    t.is(bodies[0].think, true);
    t.false('think' in bodies[1]);
    t.false('effort' in bodies[1]);
});

test.serial('Stop po odmowie nie wysyła ponowienia', async t => {
    let stop = (): void => undefined;
    const { model, bodies } = makeModel('qwen3-vl:4b-instruct', [], () => stop());
    stop = () => model.stopStream();
    const error = await model.stream(REQ).then(() => null, (e: unknown) => e as { _aborted?: true });
    t.is(error?._aborted, true);
    t.is(bodies.length, 1, 'po Stopie nie leci drugie żądanie');
});

/** Odmowa organizacji bez weryfikacji: https://github.com/BerriAI/litellm/issues/16032. */
const SUMMARY_REFUSAL = { message: 'Your organization must be verified to generate reasoning summaries.', type: 'invalid_request_error', param: 'reasoning.summary', code: 'unsupported_value' };

/** Serwer OpenAI, który na każde żądanie z `summary` odpowiada podanym błędem 400, a resztę przyjmuje. */
function makeOpenAi(refusal: Record<string, unknown> = SUMMARY_REFUSAL, modelId = 'gpt-6.2-sol', always = false) {
    const reasoning: unknown[] = [];
    const transport = {
        open: async (spec: HttpRequestSpec, sink: { onChunk(text: string): void }) => {
            const body = JSON.parse(String(spec.body)) as { reasoning?: { summary?: string } };
            reasoning.push(body.reasoning);
            if (always || body.reasoning?.summary) return { status: 400, headers: {}, body: JSON.stringify({ error: refusal }) };
            sink.onChunk(textAnswer('odpowiedz'));
            return { status: 200, headers: {}, body: '' };
        },
    };
    const model = new ChatModel({ provider: openaiProvider, ctx: makeCtx({ modelId }), http: new CapturingHttpClient(), transport: transport as never, gate: { acquireSlot }, settings: makeSettings() });
    return { model, reasoning };
}

test.serial('OpenAI bez weryfikacji organizacji: jedno ponowienie bez streszczenia, siła zostaje, następna tura od razu bez niego', async t => {
    const { model, reasoning } = makeOpenAi();
    let errors = 0;
    const first = await model.stream({ ...REQ, effort: 'high' }, { error: () => { errors++; } });
    t.is(first.choices[0].message.content, 'odpowiedz');
    t.is(errors, 0);
    t.deepEqual(reasoning, [{ effort: 'high', summary: 'auto' }, { effort: 'high' }]);
    await model.stream({ ...REQ, effort: 'low' });
    t.deepEqual(reasoning.slice(2), [{ effort: 'low' }]);
    await model.stream(REQ);
    t.deepEqual(reasoning.slice(3), [undefined], 'bez wybranej siły pole znika');
    const other = makeOpenAi(SUMMARY_REFUSAL, 'gpt-6-luna');
    await other.model.stream(REQ);
    t.is(other.reasoning.length, 2, 'pamięć dotyczy jednego modelu');
});

test.serial('OpenAI bez weryfikacji: żądanie, które nie prosi o myślenie, też dostaje jedno ponowienie', async t => {
    const { model, reasoning } = makeOpenAi();
    const first = await model.stream({ messages: REQ.messages });
    t.is(first.choices[0].message.content, 'odpowiedz');
    t.deepEqual(reasoning, [{ summary: 'auto' }, undefined]);
    await model.stream({ messages: REQ.messages, effort: 'low' });
    t.deepEqual(reasoning.slice(2), [{ effort: 'low' }], 'następna tura od razu bez streszczenia');
});

test.serial('OpenAI: serwer, który odmawia w kółko, dostaje najwyżej dwa żądania', async t => {
    const { model, reasoning } = makeOpenAi(SUMMARY_REFUSAL, 'gpt-6.2-sol', true);
    const error = await model.stream({ ...REQ, effort: 'high' }).then(() => null, (e: unknown) => e as { http_status?: number });
    t.is(error?.http_status, 400);
    t.deepEqual(reasoning, [{ effort: 'high', summary: 'auto' }, { effort: 'high' }]);
});

test.serial('OpenAI: inny błąd 400 nie jest ponawiany i niczego nie zapamiętuje', async t => {
    const { model, reasoning } = makeOpenAi({ message: 'Unsupported value', type: 'invalid_request_error', param: 'reasoning.effort', code: 'unsupported_value' });
    const error = await model.stream({ ...REQ, effort: 'high' }).then(() => null, (e: unknown) => e as { code?: string });
    t.is(error?.code, 'unsupported_value');
    t.is(reasoning.length, 1);
    await model.stream(REQ).catch(() => undefined);
    t.deepEqual(reasoning[1], { summary: 'auto' });
});
