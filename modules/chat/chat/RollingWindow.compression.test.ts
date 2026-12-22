/** Kompresja okna, gdy coś dzieje się w jej trakcie: dopisania, Stop, usunięcie, spóźniona odpowiedź. */
import test from 'ava';
import { RollingWindow } from './RollingWindow.js';

type Dynamic = any;
interface Call { model: string; prompt: string; reply(text: string): void; fail(error: unknown): void }

/** Modele, którym test sam odpowiada; `calls` = zapytania w kolejności wysłania. */
function setup(options: Dynamic = {}) {
    const calls: Call[] = [];
    let running = 0;
    let peak = 0;
    const model = (name: string) => ({
        stream({ messages }: Dynamic, handlers: Dynamic) {
            peak = Math.max(peak, ++running);
            let open = true;
            const close = () => { if (open) { open = false; running--; } };
            calls.push({ model: name, prompt: messages[0].content,
                reply: text => { close(); handlers.done({ choices: [{ message: { content: text } }] }); },
                fail: error => { close(); handlers.error(error); } });
            return undefined;
        },
        stopStream() { running--; },
    });
    const rw = new RollingWindow({ maxTokens: 150, modelProvider: () => model('streszczacz') as Dynamic,
        fallbackModelProvider: () => model('zapas') as Dynamic, ...options });
    return { rw, calls, peak: () => peak };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const long = (mark: string) => `${mark} ${'słowo '.repeat(80)}`;
const marks = (rw: RollingWindow) => rw.messages.map(message => String(message.content).split(' ')[0]);

async function overflow(rw: RollingWindow) {
    for (const mark of ['A', 'B', 'C', 'D', 'E']) await rw.addMessage('user', mark);
    return rw.addMessage('user', long('F'));
}

test('M-01: dopisania w trakcie kompresji czekają na nią, a druga obejmuje to, czego nie objęła pierwsza', async t => {
    const { rw, calls, peak } = setup();
    const first = overflow(rw);
    await tick();
    const later = ['G', 'H', 'I', 'J', 'K'].map(mark => rw.addMessage('user', long(mark)));
    await tick();
    t.is(calls.length, 1, 'w trakcie pierwszej nie rusza druga');
    calls[0].reply('S1');
    await tick(); await tick();
    t.deepEqual(marks(rw), ['C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'], 'nieobjęte streszczeniem zostają w oknie');
    t.is(calls.length, 2);
    for (const mark of ['G', 'H', 'I', 'J', 'K']) t.true(calls[1].prompt.includes(`${mark} słowo`), mark);
    t.true(calls[1].prompt.includes('S1'), 'druga buduje na pierwszej');
    calls[1].reply('S2');
    await Promise.all([first, ...later]);
    t.is(rw.conversationSummary, 'S2');
    t.is(calls.length, 2);
    t.is(peak(), 1);
    t.true(calls.every(call => call.model === 'streszczacz'));
});

test('M-01: kompresja ręczna dołącza do awaryjnej w toku zamiast ją przerywać', async t => {
    const { rw, calls } = setup();
    const emergency = overflow(rw);
    await tick();
    const manual = rw.performTwoPhaseCompression(false);
    await tick();
    t.is(calls.length, 1);
    calls[0].reply('S1');
    await emergency;
    t.like(await manual, { summarized: true, summaryFailed: false });
    t.is(rw.conversationSummary, 'S1');
    t.is(rw.summarizationCount, 1);
});

for (const [name, error] of [['zastąpienie', { _aborted: true, _superseded: true }], ['anulowanie w kolejce', { _queueCancelled: true }]] as const) {
    test(`M-01: ${name} nie uruchamia zapasu i niczego nie wycina`, async t => {
        const { rw, calls } = setup();
        const run = overflow(rw);
        await tick();
        calls[0].fail(Object.assign(new Error('przerwane'), error));
        await run;
        t.is(calls.length, 1);
        t.deepEqual(marks(rw), ['A', 'B', 'C', 'D', 'E', 'F']);
        t.is(rw.conversationSummary, '');
    });
}

test('M-01: Stop w trakcie kompresji kończy ją bez zapasu, a spóźniona odpowiedź przepada', async t => {
    const { rw, calls } = setup();
    const turn = new AbortController();
    const release = rw.beginTurn({ signal: turn.signal });
    const run = overflow(rw);
    await tick();
    turn.abort('stop');
    await run;
    calls[0].reply('za późno');
    await rw.addMessage('tool', long('G'), { tool_call_id: 'x' });
    t.is(calls.length, 1, 'zatrzymana tura nie zaczyna następnej kompresji');
    t.is(rw.conversationSummary, '');
    t.deepEqual(marks(rw), ['A', 'B', 'C', 'D', 'E', 'F', 'G']);

    release();
    const next = rw.performSummarization();
    await tick();
    calls[1].reply('S1');
    t.true(await next, 'po turze okno znów da się skompresować');
});

test('M-01: Stop podczas odpowiedzi zapasu też ją odrzuca', async t => {
    const { rw, calls } = setup();
    const turn = new AbortController();
    rw.beginTurn({ signal: turn.signal });
    const run = overflow(rw);
    await tick();
    calls[0].fail(new Error('offline'));
    await tick();
    t.deepEqual(calls.map(call => call.model), ['streszczacz', 'zapas'], 'prawdziwa awaria nadal uruchamia zapas');
    turn.abort('stop');
    calls[1].reply('za późno');
    await run;
    t.is(rw.conversationSummary, '');
    t.deepEqual(marks(rw), ['A', 'B', 'C', 'D', 'E', 'F']);
});

test('M-01: usunięcie wiadomości w trakcie odrzuca streszczenie, które je obejmowało', async t => {
    const { rw, calls } = setup();
    const run = overflow(rw);
    await tick();
    rw.removeMessages(4);
    await run;
    calls[0].reply('streszczenie z usuniętą treścią');
    await tick();
    t.is(rw.conversationSummary, '');
    t.deepEqual(marks(rw), ['A', 'B', 'C', 'D']);
    t.is(calls.length, 1);
});
