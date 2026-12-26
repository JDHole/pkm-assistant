import test from 'ava';
import { ChatTurnPartialState } from './turnPartial.js';
import { RollingWindow } from './RollingWindow.js';
import { classifyMachineMessage, buildMachineView } from './machineMessage.js';
import { t as tr, setLocale } from '../../../core/i18n/index.js';
import { ArrayMessageStore, runAgentLoop } from '../../agent-loop/index.js';
import type { AgentLoopPartialSnapshot } from '../../agent-loop/index.js';
import type { ActiveSessionEventInput } from '../../memory/index.js';

function snapshot(revision = 1): AgentLoopPartialSnapshot {
    return { kind: 'agent-loop-partial', revision, stopReason: { kind: 'iteration-limit' }, synthesis: 'pending',
        toolsUsed: ['create_folder'], toolOutcomes: [{ invocation: 0, name: 'create_folder', outcome: 'returned', effect: 'unverified', resultPreview: 'created Notes/U3' }],
        toolCallDetails: [{ name: 'create_folder', resultPreview: 'created Notes/U3' }], usage: { prompt_tokens: 7, completion_tokens: 3 }, iterations: 1, lastText: '', text: 'created Notes/U3; effects unverified' };
}

test.serial('Stop podczas write pokazuje nowy tekst w świeżym i odtworzonym modelu kafelka', async t => {
    setLocale('pl');
    try {
        let entered!: () => void;
        const ready = new Promise<void>(resolve => { entered = resolve; });
        const controller = new AbortController();
        const running = runAgentLoop({
            model: { stream(_p, h) { h.done({ choices: [{ message: { content: '', tool_calls: [{ id: 'w', function: { name: 'write', arguments: '{}' } }] } }] }); } },
            store: new ArrayMessageStore([{ role: 'user', content: 'go' }]),
            executeToolCall: () => { entered(); return new Promise<string>(() => {}); }, abortSignal: controller.signal,
        });
        await ready; controller.abort();
        const result = await running;
        if (!result.partial) return t.fail('brak częściowego wyniku');
        const rw = new RollingWindow();
        const state = new ChatTurnPartialState({ agentName: 'Owner', ownerTabKey: 'tab', sessionPath: 'a', turnId: 1, rw, memory: { async appendSessionEvent() { return 'a'; } } });
        state.publish(result.partial);
        await state.persisted();
        const expected = '### write - interrupted while running, may or may not have completed';
        t.true(buildMachineView(rw.messages[0], { t: tr })?.details?.includes(expected) === true);
        t.true(buildMachineView({ role: 'system', content: rw.messages[0].content }, { t: tr })?.details?.includes(expected) === true);
    } finally { setLocale('en'); }
});

test.serial('history recognizes both new and old unknown tool statuses', t => {
    try {
        for (const [locale, heading, disclaimer] of [
            ['pl', 'Częściowy wynik tej tury', 'Poniżej zapisano odpowiedzi narzędzi. Ich skutki nie zostały zweryfikowane.'],
            ['en', 'Partial work from this turn', 'Tool responses are recorded below. Their effects have not been verified.'],
        ] as const) {
            setLocale(locale);
            const statuses = locale === 'pl' ? ['przerwane w trakcie, nie wiadomo, czy się wykonało', 'wynik nieznany'] : ['interrupted while running, may or may not have completed', 'outcome unknown'];
            for (const status of statuses) {
                const content = `${heading}\n${disclaimer}\n### write - ${status}\nczęściowa odpowiedź`;
                const view = buildMachineView({ role: 'system', content }, { t: tr });
                t.is(view?.summary, disclaimer);
                t.is(view?.details, content);
            }
        }
    } finally { setLocale('en'); }
});

test('owner receipt is synchronous, revisions update one system message and queue exactly once', async t => {
    const rw = new RollingWindow();
    const events: Array<{ path: string; event: ActiveSessionEventInput }> = [];
    const owner = { agentName: 'Owner A', ownerTabKey: 'tab-a', sessionPath: 'a.md', turnId: 7, rw,
        memory: { async appendSessionEvent(path: string, event: ActiveSessionEventInput) { events.push({ path, event }); return path; } } };
    const state = new ChatTurnPartialState(owner);
    owner.sessionPath = 'b.md'; owner.agentName = 'Owner B';
    state.publish(snapshot());
    t.is(rw.messages.length, 1);
    t.is(rw.messages[0].role, 'system');
    t.is(events.length, 0);
    state.publish(snapshot());
    state.publish({ ...snapshot(2), synthesis: 'budget-expired' });
    await state.persisted();
    t.is(rw.messages.length, 1);
    t.deepEqual(events.map(e => e.path), ['a.md', 'a.md']);
    t.deepEqual(events.map(e => (e.event.result as { revision: number }).revision), [1, 2]);
    t.true(events.every(e => e.event.agentName === 'Owner A' && e.event.role === 'system'));
    t.is(classifyMachineMessage(rw.messages[0]), 'loop_partial');
    t.is(classifyMachineMessage({ role: 'user', origin: 'human', content: rw.messages[0].content }), null);
    t.is(classifyMachineMessage({ role: 'system', content: rw.messages[0].content }), 'loop_partial');
});

test('storage rejection is observed and retains a visible owner receipt', async t => {
    const rw = new RollingWindow(); let changed = 0;
    const state = new ChatTurnPartialState({ agentName: 'Owner A', ownerTabKey: 'tab-a', sessionPath: 'a.md', turnId: 1, rw,
        memory: { async appendSessionEvent() { throw new Error('test storage denied'); } }, onChange: () => { changed++; } });
    state.publish(snapshot()); await state.persisted();
    t.true(state.storageError);
    t.true(String(rw.messages[0].content).includes('created Notes/U3'));
    t.true(String(rw.messages[0].content).includes(tr('chat.streaming.partial_storage_error')));
    t.is(buildMachineView(rw.messages[0], { t: tr })?.status, 'error');
    t.is(changed, 2);
});

test('Stop without tools leaves the live and restored partial tile without a tool summary', async t => {
    const controller = new AbortController();
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const running = runAgentLoop({
        model: { stream() { started(); } },
        store: new ArrayMessageStore([{ role: 'user', content: 'go' }]),
        executeToolCall: () => 'unused', abortSignal: controller.signal,
    });
    await entered;
    controller.abort();
    const result = await running;
    if (!result.partial) return t.fail('missing partial receipt');
    const rw = new RollingWindow();
    const state = new ChatTurnPartialState({ agentName: 'Owner', ownerTabKey: 'tab-a', sessionPath: 'a.md', turnId: 1, rw,
        memory: { async appendSessionEvent() { return 'a.md'; } } });
    state.publish(result.partial);
    await state.persisted();
    t.is(buildMachineView(rw.messages[0], { t: tr })?.summary, '');
    t.is(buildMachineView({ role: 'system', content: rw.messages[0].content }, { t: tr })?.summary, '');
    t.is(buildMachineView({ role: 'system', content: String(rw.messages[0].content)
        + '\nPoniżej zapisano odpowiedzi narzędzi. Ich skutki nie zostały zweryfikowane.\n### Notes\ntext' }, { t: tr })?.summary, '');
});

test('retained tool result keeps the live and restored partial tile summary', async t => {
    const result = await runAgentLoop({
        model: { stream(_payload, handlers) { handlers.done({ choices: [{ message: { content: '', tool_calls: [{
            id: 'call_1', function: { name: 'read', arguments: '{}' },
        }] } }] }); } },
        store: new ArrayMessageStore([{ role: 'user', content: 'go' }]),
        executeToolCall: () => 'found Notes/one.md', limits: { maxIterations: 1, synthesisTimeoutMs: 0 },
    });
    if (!result.partial) return t.fail('missing partial receipt');
    const rw = new RollingWindow();
    const state = new ChatTurnPartialState({ agentName: 'Owner', ownerTabKey: 'tab-a', sessionPath: 'a.md', turnId: 2, rw,
        memory: { async appendSessionEvent() { return 'a.md'; } } });
    state.publish(result.partial);
    await state.persisted();
    t.is(buildMachineView(rw.messages[0], { t: tr })?.summary, tr('agentLoop.partial_unverified'));
    t.is(buildMachineView({ role: 'system', content: rw.messages[0].content }, { t: tr })?.summary,
        tr('agentLoop.partial_unverified'));
});

test('publish preserves and masks partial snapshot when values contain JSON-breaking tokens and secrets', async t => {
    const rw = new RollingWindow();
    const events: Array<{ path: string; event: ActiveSessionEventInput }> = [];
    const state = new ChatTurnPartialState({
        agentName: 'Owner A',
        ownerTabKey: 'tab-a',
        sessionPath: 'sessions/chat.md',
        turnId: 9,
        rw,
        memory: { async appendSessionEvent(path: string, event: ActiveSessionEventInput) { events.push({ path, event }); return 'ev-chat-1'; } },
    });
    const input: AgentLoopPartialSnapshot = {
        kind: 'agent-loop-partial',
        revision: 1,
        stopReason: { kind: 'manual-stop' },
        synthesis: 'skipped',
        toolsUsed: ['read'],
        toolOutcomes: [{
            invocation: 1,
            name: 'read',
            outcome: 'returned',
            effect: 'unverified',
            resultPreview: 'token: abc\ndefgh; https://alice:topsecret@example.org/p; {"api_key":"abcdefgh12345678"}',
        }],
        toolCallDetails: [{
            name: 'read',
            resultPreview: 'token: abcdefg"x; Authorization: Bearer secretvalue1234',
        }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
        iterations: 1,
        lastText: 'token: abcdefg"🔥ąęć; sk-Tq1234567890abcdefghij',
        text: 'draft partial; token: abc\ndefgh; token: abcdefg"x; https://bob:hunter2@example.com/x; sk-Tq1234567890abcdefghij',
    };

    state.publish(input);
    await state.persisted();

    t.is(rw.messages.length, 1);
    t.is(state.storageError, false);
    t.is(state.latest?.toolOutcomes[0].resultPreview, 'token: abc\ndefgh; https://[REDACTED]@example.org/p; {"api_key":"abcd***5678"}');
    t.is(state.latest?.toolCallDetails[0].resultPreview, 'token: abcdefg"x; Authorization: Bearer secr***1234');
    t.is(state.latest?.lastText, 'token: abcdefg"🔥ąęć; sk-T***ghij');
    t.is(state.latest?.text, 'draft partial; token: abc\ndefgh; token: abcdefg"x; https://[REDACTED]@example.com/x; sk-T***ghij');

    const receiptText = String(rw.messages[0].content);
    t.true(receiptText.includes('draft partial; token: abc\ndefgh; token: abcdefg"x'));
    t.true(receiptText.includes('https://[REDACTED]@example.com/x'));
    t.true(receiptText.includes('sk-T***ghij'));
    t.false(receiptText.includes('hunter2'));
    t.false(receiptText.includes('sk-Tq1234567890abcdefghij'));

    t.is(events.length, 1);
    const savedSnapshot = (events[0].event.result as { snapshot: AgentLoopPartialSnapshot }).snapshot;
    t.is(savedSnapshot.toolOutcomes[0].resultPreview, 'token: abc\ndefgh; https://[REDACTED]@example.org/p; {"api_key":"abcd***5678"}');
    t.is(savedSnapshot.toolCallDetails[0].resultPreview, 'token: abcdefg"x; Authorization: Bearer secr***1234');
    t.notThrows(() => JSON.stringify(events[0].event));
});
