/** L1 widzi całe rozmowy, L2/L3 zostają przy 5000 znaków z pliku. */
import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import { ArchiveWorkflow } from './ArchiveWorkflow.js';
import { ConsolidationRun, STEP_STATUS } from './ConsolidationRun.js';
import { formatSessionEvent } from './activeSessionFormat.js';
import type { StreamChatModelLike } from './streamHelper.js';

type Payload = { level?: string; count?: number; documents?: { filename: string; content: string }[]; filename?: string; part?: number; parts?: number; content?: string };
type Call = { system: string; payload: Payload };
const AT = '2026-12-01T10:00:00.000Z';

function fixture(files: Record<string, string>, settings: Record<string, unknown> = {}) {
    const memory = new AgentMemory({ adapter: {
        exists: async path => path in files, mkdir: async () => {}, remove: async path => { delete files[path]; },
        read: async path => { if (!(path in files)) throw new Error('missing ' + path); return files[path]; },
        write: async (path, text) => { files[path] = text; },
        list: async folder => ({ files: Object.keys(files).filter(path => path.startsWith(folder + '/')), folders: [] }),
        stat: async path => path in files ? { mtime: 1 } : null,
    } }, 'Mira');
    const calls: Call[] = [];
    /** `null` = cisza (zwis). */
    const answers: (string | null | Error)[] = [];
    const model: StreamChatModelLike = {
        stopStream() {},
        stream({ messages }, handlers) {
            calls.push({ system: messages[0].content as string, payload: JSON.parse(messages[1].content as string) as Payload });
            const answer = answers.length ? answers.shift()! : `Odpowiedź ${calls.length}`;
            if (answer === null) return;
            if (answer instanceof Error) { handlers.error(answer); return; }
            handlers.done({ choices: [{ message: { content: answer } }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
        },
    };
    const workflow = new ArchiveWorkflow(memory, { model, settings, batchSize: 1, agent: { name: 'Mira', summary_prompt: 'MÓJ PROMPT {{LEVEL}}' } });
    return { memory, workflow, calls, answers, files };
}

test('zarchiwizowana rozmowa dociera do modelu w całości, wyniki narzędzi nie', async t => {
    const f = fixture({});
    const active = f.memory.paths.sessionsActive + '/mira.md';
    f.files[active] = '---\nagent: Mira\n---\n'
        + formatSessionEvent('user_message', { content: 'Pierwsze pytanie' }, AT)
        + formatSessionEvent('agent_message', { content: 'Sprawdzam' }, AT)
        + formatSessionEvent('tool_result', { result: 'WYNIK ' + 'd'.repeat(20000), tool_call_id: 'c1' }, AT)
        + formatSessionEvent('agent_message', { content: `${'Długa odpowiedź. '.repeat(1000)}\n## Wniosek\nODPOWIEDŹ-Z-KOŃCA` }, AT);
    const archived = await f.memory.archiveActiveSession(active);
    t.is(await f.workflow._summaryFromFiles([archived!], 'L1'), 'Odpowiedź 1');
    t.is(f.calls.length, 1);
    t.is(f.calls[0].system, 'MÓJ PROMPT L1');
    t.deepEqual(f.calls[0].payload, { level: 'L1', count: 1, documents: [{ filename: 'mira.md',
        content: `User:\nPierwsze pytanie\n\nAgent:\nSprawdzam\n\nAgent:\n${'Długa odpowiedź. '.repeat(1000)}\n## Wniosek\nODPOWIEDŹ-Z-KOŃCA` }] });
});

/** Rozmowa ok. 60 tys. znaków; okno 10 tys. tokenów daje budżet 25 tys. znaków. */
function longSession(): string {
    return '---\nagent: Mira\n---\n' + Array.from({ length: 60 }, (_, i) =>
        `## ${i % 2 ? 'Assistant' : 'User'}\nWYPOWIEDŹ-${i}- ${'x'.repeat(1000)}\n`).join('');
}
const markers = (text: string) => [...text.matchAll(/WYPOWIEDŹ-(\d+)-/g)].map(match => Number(match[1]));

for (const shape of ['płaskie', 'pełne'] as const)
test(`rozmowa ponad budżet idzie w częściach, żadna wypowiedź nie ginie, zużycie się sumuje (ustawienia ${shape})`, async t => {
    const pkm = { maxContextTokens: 10000 };
    const f = fixture({}, shape === 'płaskie' ? pkm : { pkmAssistant: pkm });
    f.files[f.memory.paths.sessionsArchive + '/a.md'] = longSession();
    const run = new ConsolidationRun({ counts: { archiveCount: 1, batchSize: 1 } });
    await f.workflow.runWithRun(run);

    const parts = f.calls.slice(0, -1), final = f.calls[f.calls.length - 1];
    t.is(parts.length, 3);
    t.deepEqual(parts.map(call => [call.payload.filename, call.payload.part, call.payload.parts]), [['a.md', 1, 3], ['a.md', 2, 3], ['a.md', 3, 3]]);
    t.deepEqual(parts.flatMap(call => markers(call.payload.content!)), Array.from({ length: 60 }, (_, i) => i));
    for (const call of parts) {
        t.true(JSON.stringify(call.payload.content).length <= 25000);
        t.true(call.system.endsWith('MÓJ PROMPT L1'), 'notatki wiedzą, do czego posłużą');
    }
    t.is(final.system, 'MÓJ PROMPT L1');
    t.deepEqual(final.payload.documents, [{ filename: 'a.md',
        content: '[Notes from part 1/3]\nOdpowiedź 1\n\n[Notes from part 2/3]\nOdpowiedź 2\n\n[Notes from part 3/3]\nOdpowiedź 3' }]);
    const step = run.getStep('l1_batch_1')!;
    t.is(step.result!.body, 'Odpowiedź 4');
    t.is(step.result!.llmDriven, true);
    t.like(step.usage, { calls: 4, inputTokens: 400, outputTokens: 40 });
});

test('zwis w środku części: jedno ponowienie, gotowe notatki nie idą do modelu drugi raz', async t => {
    const f = fixture({}, { maxContextTokens: 10000 });
    f.files[f.memory.paths.sessionsArchive + '/a.md'] = longSession();
    f.answers.push('Notatki 1', null);
    const stalls: boolean[] = [];
    const run = new ConsolidationRun({ counts: { archiveCount: 1, batchSize: 1 } });
    await f.workflow.runWithRun(run, { stallTimeoutMs: 30, onStall: info => { stalls.push(info.willRetry); } });
    t.deepEqual(stalls, [true]);
    t.deepEqual(f.calls.map(call => call.payload.part ?? 'final'), [1, 2, 2, 3, 'final']);
    t.true(f.calls[4].payload.documents![0].content.includes('Notatki 1'));
    t.is(run.getStep('l1_batch_1')!.status, STEP_STATUS.AWAITING_REVIEW);
});

test('drugi zwis kończy krok jako failed, bez cichego fallbacku', async t => {
    const f = fixture({}, { maxContextTokens: 10000 });
    f.files[f.memory.paths.sessionsArchive + '/a.md'] = longSession();
    f.answers.push('Notatki 1', null, null);
    const run = new ConsolidationRun({ counts: { archiveCount: 1, batchSize: 1 } });
    await f.workflow.runWithRun(run, { stallTimeoutMs: 30 });
    t.is(run.getStep('l1_batch_1')!.status, STEP_STATUS.FAILED);
    t.is(run.getStep('l1_batch_1')!.error!.code, 'stream_stalled');
});

test('przerwanie między częściami zatrzymuje dalsze zapytania', async t => {
    const f = fixture({}, { maxContextTokens: 10000 });
    f.files[f.memory.paths.sessionsArchive + '/a.md'] = longSession();
    const controller = new AbortController();
    const add = f.answers.shift.bind(f.answers);
    f.answers.push('Notatki 1');
    f.answers.shift = () => { controller.abort(); return add(); };
    const run = new ConsolidationRun({ counts: { archiveCount: 1, batchSize: 1 } });
    await f.workflow.runWithRun(run, { signal: controller.signal });
    t.is(f.calls.length, 1);
    t.is(run.getStep('l1_batch_1')!.error!.code, 'aborted');
});

test('zwykły błąd modelu w części zgłasza fallback i oddaje surowy materiał', async t => {
    const f = fixture({}, { maxContextTokens: 10000 });
    f.files[f.memory.paths.sessionsArchive + '/a.md'] = longSession();
    f.answers.push('Notatki 1', new Error('model padł'));
    const run = new ConsolidationRun({ counts: { archiveCount: 1, batchSize: 1 } });
    await f.workflow.runWithRun(run);
    const result = run.getStep('l1_batch_1')!.result!;
    t.is(result.llmDriven, false);
    t.deepEqual(markers(result.body!), Array.from({ length: 60 }, (_, i) => i));
});

for (const level of ['L2', 'L3'] as const) test(`${level} bez zmian: treść pliku bez frontmattera, 5000 znaków`, async t => {
    const f = fixture({ 'x/a.md': '---\nlevel: L1\n---\n\n## User\n' + 'z'.repeat(9000), 'x/b.md': 'Krótkie' }, { maxContextTokens: 10000 });
    await f.workflow._summaryFromFiles(['x/a.md', 'x/b.md'], level);
    t.is(f.calls.length, 1);
    t.deepEqual(f.calls[0], { system: `MÓJ PROMPT ${level}`, payload: { level, count: 2, documents: [
        { filename: 'a.md', content: '## User\n' + 'z'.repeat(4992) }, { filename: 'b.md', content: 'Krótkie' },
    ] } });
});
