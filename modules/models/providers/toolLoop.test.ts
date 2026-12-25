/**
 * Dwa kroki z narzędziami przez prawdziwą pętlę agenta, `ChatModel` i dostawcę: podstawiony jest
 * tylko serwer. Pilnuje tego, co widać dopiero w całości: ile narzędzi naprawdę się wykonało
 * i co jedzie do dostawcy w następnym żądaniu.
 */
import test from 'ava';
import { ArrayMessageStore, runAgentLoop } from '../../agent-loop/index.js';
import { ChatModel } from '../ChatModel.js';
import { acquireSlot } from '../requestGate.js';
import { CapturingHttpClient, makeCtx, makeSettings } from '../testing/harness.js';
import { geminiProvider } from './gemini.js';
import { groqProvider } from './groq.js';
import { ollamaProvider } from './ollama.js';
import type { ChatProvider, HttpRequestSpec, StreamSink } from '../contracts.js';

/** Odgrywa kolejne odpowiedzi serwera (każda to lista porcji) i oddaje wykonane narzędzia oraz ciała żądań. */
async function runToolLoop<Body>(provider: ChatProvider, modelId: string, replies: string[][]) {
    const bodies: Body[] = [];
    const executed: Array<{ name: string | undefined; arguments: unknown }> = [];
    const model = new ChatModel({
        provider,
        ctx: makeCtx({ modelId }),
        http: new CapturingHttpClient(),
        transport: {
            open: async (spec: HttpRequestSpec, sink: StreamSink) => {
                const chunks = replies[bodies.length] ?? [];
                bodies.push(JSON.parse(String(spec.body)) as Body);
                for (const chunk of chunks) sink.onChunk(chunk);
                return { status: 200, headers: {}, body: '' };
            },
        },
        gate: { acquireSlot },
        settings: makeSettings(),
    });
    const result = await runAgentLoop({
        store: new ArrayMessageStore([{ role: 'user', content: 'przeczytaj a.md i b.md' }]),
        model: model as never,
        resolveTools: () => [{ type: 'function', function: { name: 'read', description: '', parameters: { type: 'object' } } }],
        executeToolCall: async call => {
            executed.push({ name: call.name, arguments: JSON.parse(String(call.arguments)) });
            return `wynik ${executed.length}`;
        },
        limits: { maxIterations: 3 },
    });
    return { text: result.finalText, bodies, executed };
}

/** Porcja `streamGenerateContent?alt=sse` w kształcie z dokumentacji. */
const geminiChunk = (parts: unknown[], finishReason?: string): string =>
    `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, index: 0, ...(finishReason ? { finishReason } : {}) }] })}\r\n\r\n`;

for (const ids of [['fc-1', 'fc-2'], [undefined, undefined]]) test(`gemini: dwa odczyty z dwóch porcji to dwa narzędzia, a wyniki wracają z nazwą (id: ${ids[0] ?? 'brak'})`, async t => {
    type Body = { contents: Array<{ role: string; parts: unknown[] }> };
    const { text, bodies, executed } = await runToolLoop<Body>(geminiProvider, 'gemini-3-flash', [
        [
            geminiChunk([{ functionCall: { name: 'read', args: { path: 'a.md' }, id: ids[0] }, thoughtSignature: 'podpis-a' }]),
            geminiChunk([{ functionCall: { name: 'read', args: { path: 'b.md' }, id: ids[1] } }]),
            geminiChunk([{ text: '' }], 'STOP'),
        ],
        [geminiChunk([{ text: 'gotowe' }], 'STOP')],
    ]);

    t.deepEqual(executed, [
        { name: 'read', arguments: { path: 'a.md' } },
        { name: 'read', arguments: { path: 'b.md' } },
    ]);
    t.deepEqual(bodies[1].contents, [
        { role: 'user', parts: [{ text: 'przeczytaj a.md i b.md' }] },
        { role: 'model', parts: [
            { functionCall: { name: 'read', args: { path: 'a.md' } }, thoughtSignature: 'podpis-a' },
            { functionCall: { name: 'read', args: { path: 'b.md' } } },
        ] },
        { role: 'user', parts: [
            { functionResponse: { name: 'read', response: { result: 'wynik 1' } } },
            { functionResponse: { name: 'read', response: { result: 'wynik 2' } } },
        ] },
    ]);
    t.is(text, 'gotowe');
});

// Kształt porcji zmierzony na Ollamie 0.40.25. Wersje 0.12-0.15 dają przy części modeli zero w obu porcjach.
for (const numbers of [[0, 1], [0, 0]]) test(`ollama: dwa odczyty z dwóch porcji to dwa narzędzia (function.index: ${numbers.join(', ')})`, async t => {
    type Body = { messages: Array<{ role: string; content: string; tool_calls?: unknown[] }> };
    const line = (message: Record<string, unknown>, end = {}): string =>
        `${JSON.stringify({ model: 'qwen3-vl', message: { role: 'assistant', content: '', ...message }, done: false, ...end })}\n`;
    const end = { done: true, done_reason: 'stop' };
    const read = (id: string, index: number, path: string) => ({ tool_calls: [{ id, function: { index, name: 'read', arguments: { path } } }] });
    const { text, bodies, executed } = await runToolLoop<Body>(ollamaProvider, 'qwen3-vl', [
        [line(read('call_a', numbers[0], 'a.md')), line(read('call_b', numbers[1], 'b.md')), line({}, end)],
        [line({ content: 'gotowe' }), line({}, end)],
    ]);

    t.deepEqual(executed, [
        { name: 'read', arguments: { path: 'a.md' } },
        { name: 'read', arguments: { path: 'b.md' } },
    ]);
    t.deepEqual(bodies[1].messages, [
        { role: 'user', content: 'przeczytaj a.md i b.md' },
        { role: 'assistant', content: '', tool_calls: [
            { id: 'call_a', function: { name: 'read', arguments: { path: 'a.md' } } },
            { id: 'call_b', function: { name: 'read', arguments: { path: 'b.md' } } },
        ] },
        { role: 'tool', content: 'wynik 1' },
        { role: 'tool', content: 'wynik 2' },
    ]);
    t.is(text, 'gotowe');
});

test('groq: myślenie wraca w drugim kroku jako reasoning, bo reasoning_content Groq odrzuca błędem 400', async t => {
    const frame = (delta: Record<string, unknown>, finish_reason: string | null = null): string =>
        `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    const { text, bodies, executed } = await runToolLoop<{ messages: unknown[] }>(groqProvider, 'openai/gpt-oss-120b', [
        [
            frame({ role: 'assistant', reasoning: 'Najpierw ' }),
            frame({ reasoning: 'przeczytam a.md.' }),
            frame({ tool_calls: [{ index: 0, id: 'fc_1', type: 'function', function: { name: 'read', arguments: '{"path":"a.md"}' } }] }),
            frame({}, 'tool_calls'),
            'data: [DONE]\n\n',
        ],
        [frame({ content: 'gotowe' }), frame({}, 'stop'), 'data: [DONE]\n\n'],
    ]);

    t.deepEqual(executed, [{ name: 'read', arguments: { path: 'a.md' } }]);
    t.deepEqual(bodies[1].messages, [
        { role: 'user', content: 'przeczytaj a.md i b.md' },
        {
            role: 'assistant',
            content: null,
            reasoning: 'Najpierw przeczytam a.md.',
            tool_calls: [{ id: 'fc_1', type: 'function', function: { name: 'read', arguments: '{"path":"a.md"}' } }],
        },
        { role: 'tool', tool_call_id: 'fc_1', content: 'wynik 1' },
    ]);
    t.false(JSON.stringify(bodies).includes('reasoning_content'));
    t.is(text, 'gotowe');
});
