/**
 * Model Ollamy bez trybu myślenia przy włączonej fladze myślenia.
 *
 * Demon odpowiada na `think: true` błędem „does not support thinking". `ChatModel` ponawia
 * wtedy żądanie raz, bez `think`, i zapamiętuje model, żeby kolejne tury nie płaciły za odmowę.
 */
import test from 'ava';
import { ChatModel } from './ChatModel.js';
import { ollamaProvider } from './providers/ollama.js';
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
