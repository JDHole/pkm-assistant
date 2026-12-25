/**
 * Odpowiedź ucięta przez limit długości (`finish_reason: 'length'`): tekst zostaje, wołacz dowiaduje
 * się o ucięciu, a wywołanie narzędzia urwane w połowie nie zostaje wykonane.
 */
import test from 'ava';
import { ArrayMessageStore, runAgentLoop } from './index.js';
import type { LoopMessage, ModelResponse, RunAgentLoopOptions, ToolResultEntry } from './index.js';

type Call = { id: string; name: string; args: string };

const TOOLS = [
    { function: { name: 'write', parameters: { type: 'object', properties: { path: {} }, required: ['path'] } } },
    { function: { name: 'read', parameters: { type: 'object', properties: { path: {} }, required: ['path'] } } },
    { function: { name: 'list', parameters: { type: 'object', properties: { folder: {} }, required: [] } } },
    { function: { name: 'ping' } },
];

function answer(content: string, finish_reason: string, calls: Call[] = []): ModelResponse {
    return { choices: [{ finish_reason, message: { role: 'assistant', content,
        ...(calls.length ? { tool_calls: calls.map(({ id, name, args }) => ({ id, type: 'function', function: { name, arguments: args } })) } : {}) } }] };
}

async function run(answers: ModelResponse[], options: Partial<RunAgentLoopOptions> = {}) {
    const requests: LoopMessage[][] = [];
    const executed: unknown[] = [];
    const reported: ToolResultEntry[] = [];
    const store = new ArrayMessageStore([{ role: 'user', content: 'zadanie' }]);
    const result = await runAgentLoop({
        model: { stream(payload, handlers) {
            requests.push(structuredClone(payload.messages) as LoopMessage[]);
            handlers.done(answers[requests.length - 1]);
        } },
        store, resolveTools: () => TOOLS,
        executeToolCall: call => { executed.push([call.name, call.arguments]); return 'zrobione'; },
        hooks: { onToolResults: results => { reported.push(...results); } },
        limits: { maxIterations: 3 }, ...options,
    });
    return { result, requests, executed, reported };
}

test('ucięty tekst zostaje w całości, a wynik mówi, że się urywa', async t => {
    const { result } = await run([answer('Początek odpowie', 'length')]);
    t.is(result.finalText, 'Początek odpowie');
    t.deepEqual(result.cutOff, { answer: 'partial', cause: 'length' });
    t.is(result.stoppedBy, 'natural');
});

test('limit zużyty bez ani jednego słowa odpowiedzi to osobny przypadek', async t => {
    t.deepEqual((await run([answer('\n', 'length')])).result.cutOff, { answer: 'empty', cause: 'length' });
});

test('pełne okno modelu ucina tak samo jak limit, ale wynik nazywa inną przyczynę', async t => {
    const { result } = await run([answer('Pół zda', 'context_full')]);
    t.deepEqual([result.finalText, result.cutOff], ['Pół zda', { answer: 'partial', cause: 'context' }]);
    const { executed } = await run([answer('', 'context_full', [{ id: '1', name: 'write', args: '{"path":"a.md","content":"Dłu' }]), answer('ok', 'stop')]);
    t.deepEqual(executed, []);
});

test('pełna odpowiedź nie niesie znaku ucięcia, także po wcześniejszej uciętej rundzie', async t => {
    t.false('cutOff' in (await run([answer('Cała', 'stop')])).result);
    const { result } = await run([answer('', 'length', [{ id: '1', name: 'read', args: '{"path":"a.md"}' }]), answer('Cała', 'stop')]);
    t.false('cutOff' in result);
});

test('podsumowanie po limicie rund też zgłasza ucięcie', async t => {
    const { result } = await run([answer('', 'tool_calls', [{ id: '1', name: 'read', args: '{"path":"a.md"}' }]), answer('Podsumow', 'length')],
        { limits: { maxIterations: 1 } });
    t.deepEqual([result.stoppedBy, result.finalText, result.cutOff], ['backstop', 'Podsumow', { answer: 'partial', cause: 'length' }]);
});

for (const [opis, args] of [['urwane w połowie', '{"path":"a.md","content":"Długa notat'], ['puste', '{}'], ['bez argumentów', '']]) {
    test(`wywołanie ucięte przez limit nie zostaje wykonane: argumenty ${opis}`, async t => {
        const { result, requests, executed, reported } = await run([
            answer('Zapisuję.', 'length', [{ id: 'ok', name: 'read', args: '{"path":"b.md"}' }, { id: 'cut', name: 'write', args }]),
            answer('Zapisałem krócej', 'stop'),
        ]);
        t.deepEqual(executed, [['read', '{"path":"b.md"}']], 'kompletne wywołanie z tej samej odpowiedzi wykonuje się normalnie');
        t.is(result.finalText, 'Zapisałem krócej');

        const [question, assistant, readResult, writeResult] = requests[1];
        t.is(question.content, 'zadanie');
        t.deepEqual((assistant.tool_calls as Array<{ id: string; function: { arguments: string } }>).map(call => [call.id, call.function.arguments]),
            [['ok', '{"path":"b.md"}'], ['cut', '{}']], 'niepełny JSON nie wraca do dostawcy');
        t.is(readResult.content, 'zrobione');
        t.is(writeResult.tool_call_id, 'cut');
        t.regex(String(writeResult.content), /^Error: .*(limit)/);
        t.is(typeof reported[1].error, 'string', 'wołacz dostaje powód do pokazania');
    });
}

for (const name of ['list', 'ping']) {
    test(`narzędzie bez wymaganych pól wykonuje się z pustym obiektem, choć odpowiedź doszła do limitu: ${name}`, async t => {
        const { executed, requests } = await run([answer('Dalszy ciąg do limi', 'length', [{ id: '1', name, args: '{}' }]), answer('ok', 'stop')]);
        t.deepEqual(executed, [[name, '{}']]);
        t.is(requests[1].at(-1)!.content, 'zrobione');
    });
}

// DeepSeek skleja dwa wywołania na jednym numerze: nazwa `readlist`, argumenty jeden obiekt za drugim.
for (const [opis, args, wykonane] of [
    ['w drugich argumentach', '{"path":"a.md"}{"folder":"tylko sta', [['read', '{"path":"a.md"}']]],
    ['przed drugimi argumentami', '{"path":"a.md"}', [['read', '{"path":"a.md"}']]],
    ['w pierwszych argumentach', '{"path":"a', []],
    ['przed wszystkimi argumentami', '', []],
] as const) {
    test(`sklejone wywołania urwane ${opis}: narzędzie bez wymaganych pól nie dostaje pustego obiektu`, async t => {
        const { executed, requests } = await run([answer('', 'length', [{ id: '1', name: 'readlist', args }]), answer('ok', 'stop')]);
        t.deepEqual(executed, wykonane);
        t.regex(String(requests[1].at(-1)!.content), /^Error: /);
    });
}

test('sklejone wywołania bez argumentów wykonują się, gdy odpowiedź jest pełna', async t => {
    const { executed } = await run([answer('', 'tool_calls', [{ id: '1', name: 'pinglist', args: '' }]), answer('ok', 'stop')]);
    t.deepEqual(executed, [['ping', '{}'], ['list', '{}']]);
});

test('hook dostaje wywołania, których pętla nie wykona', async t => {
    const seen: string[][] = [];
    await run([
        answer('', 'length', [{ id: 'ok', name: 'read', args: '{"path":"b.md"}' }, { id: 'cut', name: 'write', args: '{"pa' }]), answer('ok', 'stop'),
    ], { hooks: { onToolCallsParsed: (calls, _i, skipped) => { seen.push(calls.map(call => call.id!), [...skipped].map(call => call.id!)); } } });
    t.deepEqual(seen, [['ok', 'cut'], ['cut']]);
});

test('bez ucięcia puste argumenty są zwykłym wywołaniem bez parametrów', async t => {
    const { executed } = await run([answer('', 'tool_calls', [{ id: '1', name: 'read', args: '{}' }]), answer('ok', 'stop')]);
    t.deepEqual(executed, [['read', '{}']]);
});
