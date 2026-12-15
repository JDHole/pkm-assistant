import test from 'ava';
import { maskSensitiveData } from '../../core/index.js';
import { SubAgentRunner } from './SubAgentRunner.js';
import { maskPartialSnapshot } from './maskPartialSnapshot.js';
import { SubTaskRegistry } from './SubTaskRegistry.js';
import { SubTaskNotifier } from './SubTaskNotifier.js';
import { buildStripModel } from './subTaskPanelModel.js';
import { t as tr } from '../../core/i18n/index.js';
import type { ActiveSessionEventInput } from '../memory/index.js';
import type { AgentLoopPartialSnapshot } from '../agent-loop/index.js';

function setup() {
    const registry = new SubTaskRegistry();
    const notifier = new SubTaskNotifier({ registry });
    const delivered: string[] = [];
    notifier.setDeliverer(task => { delivered.push(task.status); return true; });
    const tool = { name: 'create_folder', description: 'create', inputSchema: {}, execute: async () => 'created Notes/U3; effects unverified' };
    const runner = new SubAgentRunner({ app: {}, plugin: { subTaskRegistry: registry }, toolRegistry: {
        filterByAgent: () => [tool], getTool: () => tool,
    } });
    return { runner, registry, notifier, delivered };
}

test('partial stays visible while synthesis is held and failure retains real work', async t => {
    const { runner, registry, notifier, delivered } = setup();
    let synthesis!: { done: (response: unknown) => void; error: (error: Error) => void };
    let ready!: () => void;
    const held = new Promise<void>(resolve => { ready = resolve; });
    let calls = 0;
    const cause = new Error('synthesis disconnected');
    const model = { stream(_payload: unknown, handlers: typeof synthesis) {
        calls++;
        if (calls === 1) handlers.done({ choices: [{ message: { content: '', tool_calls: [{ id: 'folder-1', type: 'function', function: { name: 'create_folder', arguments: '{}' } }] } }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
        else { synthesis = handlers; ready(); }
    } };
    const run = runner.runTask('create folder', { name: 'Owner A' }, { name: 'worker', tools: ['create_folder'], max_iterations: 1 } as never, model as never, { background: true, origin: { agentName: 'Owner A', tabKey: 'tab-a' } });
    await held;
    t.teardown(() => { synthesis.error(cause); notifier.dispose(); registry.dispose(); });
    const task = registry.list()[0];
    const partial = (task as typeof task & { partial?: { text: string; toolsUsed: readonly string[] } }).partial;
    t.deepEqual(partial?.toolsUsed, ['create_folder']);
    t.true(partial?.text.includes('created Notes/U3; effects unverified'));
    t.is(task.status, 'running');
    t.is(task.endedAt, undefined);
    t.deepEqual(delivered, []);
    const row = buildStripModel({ tasks: [task], threads: registry.listThreads({ agentName: 'Owner A' }), tabKey: 'tab-a', agentName: 'Owner A' })[0];
    t.true(row.outcome.includes('created Notes/U3; effects unverified'));
    synthesis.error(cause);
    const result = await run;
    t.is(result.failed, true);
    t.is(result.stoppedBy, 'error');
    t.deepEqual(result.toolsUsed, ['create_folder']);
    t.deepEqual(result.toolCallDetails, [{ name: 'create_folder', resultPreview: 'created Notes/U3; effects unverified' }]);
    t.deepEqual(result.usage, { prompt_tokens: 7, completion_tokens: 3 });
    t.true(result.result.includes('synthesis disconnected'));
    t.is(task.status, 'error');
    t.true(typeof result.handoff === 'string' && result.handoff.includes(tr('subagent.handoff.effects')));
    t.is(task.result?.handoff, result.handoff);
    t.deepEqual(delivered, ['error']);
    t.is(calls, 2);
    notifier.dispose(); registry.dispose();
});

test('natural unconfirmed result has no handoff', async t => {
    const registry = new SubTaskRegistry();
    const runner = new SubAgentRunner({ app: {}, plugin: { subTaskRegistry: registry }, toolRegistry: { filterByAgent: () => [], getTool: () => null } });
    const model = { stream(_payload: unknown, cb: { done(value: unknown): void }) { cb.done({ choices: [{ message: { role: 'assistant', content: 'done' } }] }); } };
    const result = await runner.runTask('task', { name: 'Owner' }, { name: 'worker', tools: [] } as never, model as never, { modelTimeout: 10000 });
    t.is(result.outcome.completeness, 'unconfirmed');
    t.is(result.handoff, undefined);
    registry.dispose();
});

test('iteration limit hands off effect, last speech, and newest tool result first', async t => {
    const registry = new SubTaskRegistry();
    const folder = { name: 'create_folder', description: 'create', inputSchema: {}, execute: async () => 'folder created' };
    const read = { name: 'read', description: 'read', inputSchema: {}, execute: async () => 'read preview' };
    const tools = [folder, read];
    const runner = new SubAgentRunner({ app: {}, plugin: { subTaskRegistry: registry },
        toolRegistry: { filterByAgent: () => tools, getTool: (name: string) => tools.find(tool => tool.name === name) ?? null },
        effectTargetIo: { exists: async (path: string) => path === 'Notes/new' },
    });
    let calls = 0;
    const model = { stream(_payload: unknown, handlers: { done(value: unknown): void }) {
        calls++;
        handlers.done({ choices: [{ message: calls === 1
            ? { role: 'assistant', content: 'LAST SPEECH', tool_calls: [
                { id: 'folder', type: 'function', function: { name: 'create_folder', arguments: '{"path":"Notes/new"}' } },
                { id: 'read', type: 'function', function: { name: 'read', arguments: '{"path":"Notes/important.md"}' } },
            ] }
            : { role: 'assistant', content: '' } }] });
    } };
    const result = await runner.runTask('work', { name: 'Owner' },
        { name: 'worker', tools: ['create_folder', 'read'], max_iterations: 1 } as never,
        model as never, { modelTimeout: 10000 });
    const handoff = result.handoff ?? '';
    const effectsAt = handoff.indexOf(tr('subagent.handoff.effects'));
    const speechAt = handoff.indexOf(tr('subagent.handoff.last_text'));
    const resultsAt = handoff.indexOf(tr('subagent.handoff.results'));
    t.is(result.stoppedBy, 'backstop');
    t.is(result.outcome.completeness, 'partial');
    t.deepEqual(result.outcome.effects, [{ tool: 'create_folder', action: 'create_folder',
        targets: [{ kind: 'vault-folder', path: 'Notes/new' }], outcome: 'returned', check: 'matches' }]);
    t.true(effectsAt >= 0 && effectsAt < speechAt && speechAt < resultsAt);
    t.true(handoff.includes('create_folder | vault-folder: Notes/new | returned | matches'));
    t.true(handoff.includes('LAST SPEECH'));
    t.true(handoff.indexOf('read | Notes/important.md | read preview') > resultsAt);
    t.true(handoff.indexOf('read | Notes/important.md | read preview') < handoff.indexOf('create_folder | Notes/new | folder created'));
    t.true(handoff.length <= 12000);
    t.is(registry.list()[0].result?.handoff, handoff);
    registry.dispose();
});

test('handoff shortens long search arguments and retains the result preview', async t => {
    const registry = new SubTaskRegistry();
    const read = { name: 'read', description: 'read', inputSchema: {}, execute: async () => 'OLDER READ PREVIEW' };
    const search = { name: 'search', description: 'search', inputSchema: {}, execute: async () => 'LATEST SEARCH PREVIEW' };
    const tools = [read, search];
    const runner = new SubAgentRunner({ app: {}, plugin: { subTaskRegistry: registry },
        toolRegistry: { filterByAgent: () => tools, getTool: (name: string) => tools.find(tool => tool.name === name) ?? null },
    });
    let calls = 0;
    const model = { stream(_payload: unknown, handlers: { done(value: unknown): void }) {
        calls++;
        handlers.done({ choices: [{ message: calls === 1
            ? { role: 'assistant', content: '', tool_calls: [
                { id: 'read-1', type: 'function', function: { name: 'read', arguments: '{"path":"Notes/old.md"}' } },
                { id: 'search-1', type: 'function', function: { name: 'search', arguments: JSON.stringify({ query: 'q'.repeat(13000) }) } },
            ] }
            : { role: 'assistant', content: '' } }] });
    } };
    const result = await runner.runTask('search', { name: 'Owner' },
        { name: 'worker', tools: ['read', 'search'], max_iterations: 1 } as never,
        model as never, { modelTimeout: 10000 });
    const handoff = result.handoff ?? '';
    const results = handoff.split(`${tr('subagent.handoff.results')}\n`)[1] ?? '';
    const searchRow = results.split('\n').find(row => row.startsWith('search | ')) ?? '';
    const args = searchRow.split(' | ')[1] ?? '';
    t.is(result.stoppedBy, 'backstop');
    t.true(results.includes('LATEST SEARCH PREVIEW'));
    t.true(results.indexOf('LATEST SEARCH PREVIEW') < results.indexOf('OLDER READ PREVIEW'));
    t.is(args.length, 200);
    t.true(args.endsWith('...'));
    t.true(handoff.length <= 12000);
    registry.dispose();
});

test('synthesis error retains read path in handoff and registry result', async t => {
    const registry = new SubTaskRegistry();
    const read = { name: 'read', description: 'read', inputSchema: {},
        execute: async () => 'preview without file name; Authorization: Bearer sk-Tq1234567890abcdef' };
    const runner = new SubAgentRunner({ app: {}, plugin: { subTaskRegistry: registry },
        toolRegistry: { filterByAgent: () => [read], getTool: () => read },
    });
    let calls = 0;
    const model = { stream(_payload: unknown, handlers: { done(value: unknown): void; error(error: Error): void }) {
        calls++;
        if (calls === 1) handlers.done({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [
            { id: 'read-1', type: 'function', function: { name: 'read', arguments: '{"path":"Notes/important.md"}' } },
        ] } }] });
        else handlers.error(new Error('synthesis disconnected'));
    } };
    const result = await runner.runTask('read note', { name: 'Owner' },
        { name: 'worker', tools: ['read'], max_iterations: 1 } as never,
        model as never, { modelTimeout: 10000 });
    t.is(result.failed, true);
    t.true(result.handoff?.includes('read | Notes/important.md | preview without file name') ?? false);
    t.false(result.handoff?.includes('sk-Tq1234567890abcdef') ?? true);
    t.is(registry.list()[0].result?.handoff, result.handoff);
    registry.dispose();
});

test('synthesis error masks configured key in handoff before preview is shortened', async t => {
    const secret = 'TESTKEY_DO_NOT_USE_1234567890';
    const registry = new SubTaskRegistry();
    const read = { name: 'read', description: 'read', inputSchema: {},
        execute: async () => `read preview: ${secret} ${'x'.repeat(440)}${secret}` };
    const runner = new SubAgentRunner({ app: {}, plugin: {
        subTaskRegistry: registry,
        env: { settings: { pkmAssistant: { chat: { apiKeys: { test: secret } } } } },
    }, toolRegistry: { filterByAgent: () => [read], getTool: () => read } });
    let calls = 0;
    const model = { stream(_payload: unknown, handlers: { done(value: unknown): void; error(error: Error): void }) {
        calls++;
        if (calls === 1) handlers.done({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [
            { id: 'read-1', type: 'function', function: { name: 'read', arguments: '{"path":"Notes/important.md"}' } },
        ] } }] });
        else handlers.error(new Error('synthesis disconnected'));
    } };
    const result = await runner.runTask('read note', { name: 'Owner' },
        { name: 'worker', tools: ['read'], max_iterations: 1 } as never,
        model as never, { modelTimeout: 10000 });
    t.is(result.failed, true);
    t.true(JSON.stringify(result.partial?.toolCallDetails).includes('[REDACTED]'));
    t.true(result.handoff?.includes('read | Notes/important.md | read preview: [REDACTED]') ?? false);
    t.true(result.handoff?.includes(`${'x'.repeat(20)}[REDACTED]`) ?? false);
    t.false(result.handoff?.includes(secret) ?? true);
    t.false(result.handoff?.includes('TESTKEY_DO') ?? true);
    t.is(registry.list()[0].result?.handoff, result.handoff);
    registry.dispose();
});

test('maskSensitiveData breaks JSON escapes when applied to JSON.stringify output', t => {
    const newlineCase = { text: 'token: abc\ndefgh' };
    const newlineMasked = maskSensitiveData(JSON.stringify(newlineCase));
    t.is(newlineMasked, '{"text":"token: abc\\***efgh"}');
    const newlineError = t.throws(() => JSON.parse(newlineMasked), { instanceOf: SyntaxError });
    t.true(newlineError.message.includes('Bad escaped character'));

    const quoteCase = { text: 'token: abcdefg"x' };
    const quoteMasked = maskSensitiveData(JSON.stringify(quoteCase));
    t.is(quoteMasked, '{"text":"token: ****"x"}');
    const quoteError = t.throws(() => JSON.parse(quoteMasked), { instanceOf: SyntaxError });
    t.true(quoteError.message.includes("Expected ',' or '}'"));
});

test('Stop preserves partial and agent_loop_partial when tool result contains newline-split token and URL credentials', async t => {
    const registry = new SubTaskRegistry();
    const savedEvents: Array<{ path: string; event: ActiveSessionEventInput; epoch: string | null | undefined }> = [];
    const read = {
        name: 'read',
        description: 'read',
        inputSchema: {},
        execute: async () => 'visible note text; token: abc\ndefgh; https://alice:topsecret@example.com/path; sk-Tq1234567890abcdefghij',
    };
    const runner = new SubAgentRunner({
        app: {},
        plugin: {
            subTaskRegistry: registry,
            agentManager: {
                getAgentMemory: (agentName: string) => agentName === 'Owner A'
                    ? {
                        appendSessionEvent: async (path: string, event: ActiveSessionEventInput, epoch?: string | null) => {
                            savedEvents.push({ path, event, epoch });
                            return 'ev-1';
                        },
                    }
                    : null,
            },
        },
        toolRegistry: { filterByAgent: () => [read], getTool: () => read },
    });
    let calls = 0;
    let secondCallStarted!: () => void;
    const held = new Promise<void>(resolve => { secondCallStarted = resolve; });
    const controller = new AbortController();
    const model = {
        stream(_payload: unknown, handlers: { done(value: unknown): void }) {
            calls++;
            if (calls === 1) {
                handlers.done({
                    choices: [{
                        message: {
                            role: 'assistant',
                            content: '',
                            tool_calls: [{ id: 'read-1', type: 'function', function: { name: 'read', arguments: '{"path":"Notes/secret.md"}' } }],
                        },
                    }],
                });
            } else {
                secondCallStarted();
            }
        },
    };
    const run = runner.runTask(
        'read note',
        { name: 'Owner A' },
        { name: 'worker', tools: ['read'], max_iterations: 3 } as never,
        model as never,
        {
            abortSignal: controller.signal,
            abortReason: () => 'manual-stop',
            origin: { agentName: 'Owner A', tabKey: 'tab-a', sessionPath: 'sessions/s1.md', sessionEpoch: 'ep-1' },
        },
    );
    await held;
    controller.abort();
    const result = await run;

    t.is(result.stoppedBy, 'abort');
    t.is(result.partial?.kind, 'agent-loop-partial');
    t.true(result.partial?.text.includes('visible note text') ?? false);
    t.true(result.partial?.text.includes('token: abc\ndefgh') ?? false);
    t.true(result.partial?.text.includes('https://[REDACTED]@example.com/path') ?? false);
    t.true(result.partial?.text.includes('sk-T***ghij') ?? false);
    t.false(result.partial?.text.includes('topsecret') ?? true);
    t.false(result.partial?.text.includes('sk-Tq1234567890abcdefghij') ?? true);

    const partialEvents = savedEvents.filter(item => item.event.type === 'agent_loop_partial');
    t.true(partialEvents.length >= 1);
    const lastPartialEvent = partialEvents[partialEvents.length - 1];
    t.is(lastPartialEvent.path, 'sessions/s1.md');
    t.is(lastPartialEvent.epoch, 'ep-1');
    t.is(lastPartialEvent.event.type, 'agent_loop_partial');
    t.true(String(lastPartialEvent.event.content).includes('visible note text'));
    for (const saved of partialEvents) {
        t.false(String(saved.event.content).includes('topsecret'));
        t.false(String(saved.event.content).includes('sk-Tq1234567890abcdefghij'));
        const savedSnapshot = (saved.event.result as { snapshot: AgentLoopPartialSnapshot }).snapshot;
        t.false(JSON.stringify(savedSnapshot).includes('topsecret'));
        t.false(JSON.stringify(savedSnapshot).includes('sk-Tq1234567890abcdefghij'));
    }
    const savedSnapshot = (lastPartialEvent.event.result as { snapshot: AgentLoopPartialSnapshot }).snapshot;
    t.true(savedSnapshot.text.includes('https://[REDACTED]@example.com/path'));
    t.true(savedSnapshot.text.includes('sk-T***ghij'));
    registry.dispose();
});

test('task-timeout preserves partial and agent_loop_partial when model speech contains quote-breaking token and secret', async t => {
    const registry = new SubTaskRegistry();
    const savedEvents: Array<{ path: string; event: ActiveSessionEventInput; epoch: string | null | undefined }> = [];
    const read = {
        name: 'read',
        description: 'read',
        inputSchema: {},
        execute: async () => 'safe tool output',
    };
    const runner = new SubAgentRunner({
        app: {},
        plugin: {
            subTaskRegistry: registry,
            agentManager: {
                getAgentMemory: (agentName: string) => agentName === 'Owner B'
                    ? {
                        appendSessionEvent: async (path: string, event: ActiveSessionEventInput, epoch?: string | null) => {
                            savedEvents.push({ path, event, epoch });
                            return 'ev-2';
                        },
                    }
                    : null,
            },
        },
        toolRegistry: { filterByAgent: () => [read], getTool: () => read },
    });
    let calls = 0;
    let secondCallStarted!: () => void;
    const held = new Promise<void>(resolve => { secondCallStarted = resolve; });
    const controller = new AbortController();
    const model = {
        stream(_payload: unknown, handlers: { done(value: unknown): void }) {
            calls++;
            if (calls === 1) {
                handlers.done({
                    choices: [{
                        message: {
                            role: 'assistant',
                            content: 'draft summary; token: abcdefg"x; https://bob:hunter2pass@example.org/v1; password: supersecretvalue',
                            tool_calls: [{ id: 'read-1', type: 'function', function: { name: 'read', arguments: '{"path":"Notes/a.md"}' } }],
                        },
                    }],
                });
            } else {
                secondCallStarted();
            }
        },
    };
    const run = runner.runTask(
        'summarize',
        { name: 'Owner B' },
        { name: 'worker', tools: ['read'], max_iterations: 3 } as never,
        model as never,
        {
            abortSignal: controller.signal,
            abortReason: () => 'task-timeout',
            origin: { agentName: 'Owner B', tabKey: 'tab-b', sessionPath: 'sessions/s2.md', sessionEpoch: 'ep-2' },
        },
    );
    await held;
    controller.abort();
    const result = await run;

    t.is(result.stoppedBy, 'abort');
    t.deepEqual(result.stopReason, { kind: 'task-timeout' });
    t.is(result.partial?.kind, 'agent-loop-partial');
    t.true(result.partial?.lastText.includes('draft summary') ?? false);
    t.true(result.partial?.lastText.includes('token: abcdefg"x') ?? false);
    t.true(result.partial?.text.includes('draft summary') ?? false);
    t.true(result.partial?.text.includes('https://[REDACTED]@example.org/v1') ?? false);
    t.true(result.partial?.text.includes('supe***alue') ?? false);
    t.false(result.partial?.text.includes('hunter2pass') ?? true);
    t.false(result.partial?.text.includes('supersecretvalue') ?? true);

    const partialEvents = savedEvents.filter(item => item.event.type === 'agent_loop_partial');
    t.true(partialEvents.length >= 1);
    const lastPartialEvent = partialEvents[partialEvents.length - 1];
    t.is(lastPartialEvent.path, 'sessions/s2.md');
    t.is(lastPartialEvent.epoch, 'ep-2');
    t.is(lastPartialEvent.event.type, 'agent_loop_partial');
    t.true(String(lastPartialEvent.event.content).includes('draft summary'));
    for (const saved of partialEvents) {
        t.false(String(saved.event.content).includes('hunter2pass'));
        t.false(String(saved.event.content).includes('supersecretvalue'));
        const savedSnapshot = (saved.event.result as { snapshot: AgentLoopPartialSnapshot }).snapshot;
        t.false(JSON.stringify(savedSnapshot).includes('hunter2pass'));
        t.false(JSON.stringify(savedSnapshot).includes('supersecretvalue'));
    }
    const savedSnapshot = (lastPartialEvent.event.result as { snapshot: AgentLoopPartialSnapshot }).snapshot;
    t.true(savedSnapshot.text.includes('https://[REDACTED]@example.org/v1'));
    t.true(savedSnapshot.text.includes('supe***alue'));
    registry.dispose();
});

test('maskPartialSnapshot masks nested strings and URL credentials while preserving keys, primitives, cycles, and shape', t => {
    const shared = { note: 'https://user:pass123@example.com/a', count: 42, ok: false, empty: null };
    const cyclicObj: Record<string, unknown> = { secret: 'sk-Tq1234567890abcdefghij' };
    cyclicObj.self = cyclicObj;
    const cyclicArr: unknown[] = ['token: abc\ndefgh'];
    cyclicArr.push(cyclicArr);

    const baseSnapshot: AgentLoopPartialSnapshot & {
        question: { text: string; resolution: { kind: 'cancelled' } };
        extra: {
            token: string;
            apiKey: number;
            first: typeof shared;
            second: typeof shared;
            cyclicObj: { secret: string; self?: unknown };
            cyclicArr: unknown[];
        };
    } = {
        kind: 'agent-loop-partial',
        revision: 3,
        stopReason: { kind: 'manual-stop' },
        synthesis: 'skipped',
        toolsUsed: ['read'],
        toolOutcomes: [{
            invocation: 1,
            id: 'call-1',
            name: 'read',
            outcome: 'returned',
            effect: 'unverified',
            resultPreview: 'token: abc\ndefgh; https://alice:topsecret@example.org/p',
        }],
        toolCallDetails: [{
            name: 'read',
            resultPreview: 'token: abcdefg"x; Authorization: Bearer secretvalue1234',
            error: false,
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, _estimated: true },
        iterations: 2,
        lastText: 'api_key=my_long_secret_key_999',
        text: 'summary https://bob:pw@example.net/x',
        question: {
            text: 'Need https://q:secret@host/q and sk-Tq1234567890abcdefghij',
            resolution: { kind: 'cancelled' },
        },
        extra: {
            token: 'sk-Tq1234567890abcdefghij',
            apiKey: 12345,
            first: shared,
            second: shared,
            cyclicObj: cyclicObj as { secret: string; self?: unknown },
            cyclicArr,
        },
    };
    const snapshot = Object.freeze(baseSnapshot);

    const masked = maskPartialSnapshot(snapshot);

    t.is(masked.kind, 'agent-loop-partial');
    t.is(masked.revision, 3);
    t.deepEqual(masked.stopReason, { kind: 'manual-stop' });
    t.is(masked.synthesis, 'skipped');
    t.deepEqual(masked.toolsUsed, ['read']);
    t.is(masked.iterations, 2);
    t.deepEqual(masked.usage, { prompt_tokens: 10, completion_tokens: 5, _estimated: true });

    t.is(masked.toolOutcomes[0].invocation, 1);
    t.is(masked.toolOutcomes[0].resultPreview, 'token: abc\ndefgh; https://[REDACTED]@example.org/p');
    t.is(masked.toolCallDetails[0].error, false);
    t.is(masked.toolCallDetails[0].resultPreview, 'token: abcdefg"x; Authorization: Bearer secr***1234');
    t.is(masked.lastText, 'api_key=my_l***_999');
    t.is(masked.text, 'summary https://[REDACTED]@example.net/x');
    t.is(masked.question.text, 'Need https://[REDACTED]@host/q and sk-T***ghij');

    t.deepEqual(Object.keys(masked.extra), ['token', 'apiKey', 'first', 'second', 'cyclicObj', 'cyclicArr']);
    t.is(masked.extra.token, 'sk-T***ghij');
    t.is(masked.extra.apiKey, 12345);
    t.deepEqual(masked.extra.first, { note: 'https://[REDACTED]@example.com/a', count: 42, ok: false, empty: null });
    t.deepEqual(masked.extra.second, { note: 'https://[REDACTED]@example.com/a', count: 42, ok: false, empty: null });
    t.is(masked.extra.cyclicObj.secret, 'sk-T***ghij');
    t.is(masked.extra.cyclicObj.self, '[cycle]');
    t.deepEqual(masked.extra.cyclicArr, ['token: abc\ndefgh', '[cycle]']);
});

test('maskPartialSnapshot masks sensitive object keys without known prefixes, JSON strings, escapes, and special types', t => {
    const protoPayload = JSON.parse('{"__proto__":{"admin":true,"apiKey":"hunter2hunter2xyz"},"ok":"yes"}') as Record<string, unknown>;
    const input = {
        kind: 'agent-loop-partial' as const,
        revision: 1,
        stopReason: { kind: 'manual-stop' as const },
        synthesis: 'skipped' as const,
        toolsUsed: ['read'],
        toolOutcomes: [],
        toolCallDetails: [],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
        iterations: 1,
        lastText: '',
        text: 'ok',
        args: { apiKey: 'hunter2hunter2xyz' },
        headers: {
            Authorization: 'Bearer abcdefgh12345678',
            'Set-Cookie': 'sid=SUPERSECRETSESSIONVAL1234',
        },
        token: 'plainvalue12345',
        password: '[REDACTED] hunter2hunter2',
        jsonInString: '{"api_key":"abcdefgh12345678"}',
        escapes: {
            backslash: 'abc\\defgh',
            tab: 'abc\tdefgh',
            cr: 'abc\rdefgh',
            unicodeQuote: 'abcdefg"🔥ąęć',
        },
        control: { monkey: 'bananabanana', cookiePolicy: 'strict', max_tokens: '1234567890' },
        when: new Date('2026-12-14T12:00:00.000Z'),
        arrWithUndefined: [1, undefined, 'ok'],
        omitted: undefined,
        big: 123n,
        protoPayload,
    } as AgentLoopPartialSnapshot & Record<string, unknown>;

    const masked = maskPartialSnapshot(input) as AgentLoopPartialSnapshot & Record<string, unknown>;
    t.deepEqual(masked.args, { apiKey: 'hunt***2xyz' });
    t.deepEqual(masked.headers, {
        Authorization: 'Bearer abcd***5678',
        'Set-Cookie': 'sid=***1234',
    });
    t.is(masked.token, 'plai***2345');
    t.is(masked.password, '[RED***ter2');
    t.is(masked.jsonInString, '{"api_key":"abcd***5678"}');
    t.deepEqual(masked.escapes, {
        backslash: 'abc\\defgh',
        tab: 'abc\tdefgh',
        cr: 'abc\rdefgh',
        unicodeQuote: 'abcdefg"🔥ąęć',
    });
    t.deepEqual(masked.control, { monkey: 'bananabanana', cookiePolicy: 'strict', max_tokens: '1234567890' });
    t.is(masked.when, '2026-12-14T12:00:00.000Z');
    t.deepEqual(masked.arrWithUndefined, [1, null, 'ok']);
    t.false('omitted' in masked);
    t.is(masked.big, '123');
    t.is(Object.getPrototypeOf(masked.protoPayload), Object.prototype);
    t.deepEqual(Object.getOwnPropertyDescriptor(masked.protoPayload, '__proto__')?.value, {
        admin: true,
        apiKey: 'hunt***2xyz',
    });
});

test('Stop masks non-prefixed secret under apiKey key in tool result inside partial and saved snapshot', async t => {
    const registry = new SubTaskRegistry();
    const savedEvents: Array<{ path: string; event: ActiveSessionEventInput; epoch: string | null | undefined }> = [];
    const read = {
        name: 'read',
        description: 'read',
        inputSchema: {},
        execute: async () => JSON.stringify({ config: { apiKey: 'hunter2hunter2xyz' }, note: 'plain text' }),
    };
    const runner = new SubAgentRunner({
        app: {},
        plugin: {
            subTaskRegistry: registry,
            agentManager: {
                getAgentMemory: (agentName: string) => agentName === 'Owner C'
                    ? {
                        appendSessionEvent: async (path: string, event: ActiveSessionEventInput, epoch?: string | null) => {
                            savedEvents.push({ path, event, epoch });
                            return 'ev-3';
                        },
                    }
                    : null,
            },
        },
        toolRegistry: { filterByAgent: () => [read], getTool: () => read },
    });
    let calls = 0;
    let secondCallStarted!: () => void;
    const held = new Promise<void>(resolve => { secondCallStarted = resolve; });
    const controller = new AbortController();
    const model = {
        stream(_payload: unknown, handlers: { done(value: unknown): void }) {
            calls++;
            if (calls === 1) {
                handlers.done({
                    choices: [{
                        message: {
                            role: 'assistant',
                            content: '',
                            tool_calls: [{ id: 'read-1', type: 'function', function: { name: 'read', arguments: '{}' } }],
                        },
                    }],
                });
            } else {
                secondCallStarted();
            }
        },
    };
    const run = runner.runTask(
        'read secret object',
        { name: 'Owner C' },
        { name: 'worker', tools: ['read'], max_iterations: 3 } as never,
        model as never,
        {
            abortSignal: controller.signal,
            abortReason: () => 'manual-stop',
            origin: { agentName: 'Owner C', tabKey: 'tab-c', sessionPath: 'sessions/s3.md', sessionEpoch: 'ep-3' },
        },
    );
    await held;
    controller.abort();
    const result = await run;

    t.is(result.stoppedBy, 'abort');
    t.false(result.partial?.text.includes('hunter2hunter2xyz') ?? true);
    t.true(result.partial?.text.includes('hunt***2xyz') ?? false);
    const saved = savedEvents.find(item => item.event.type === 'agent_loop_partial');
    if (!saved) return t.fail('missing agent_loop_partial event');
    const savedSnapshot = (saved.event.result as { snapshot: AgentLoopPartialSnapshot }).snapshot;
    t.false(String(saved.event.content).includes('hunter2hunter2xyz'));
    t.false(JSON.stringify(savedSnapshot).includes('hunter2hunter2xyz'));
    t.true(JSON.stringify(savedSnapshot).includes('hunt***2xyz'));
    registry.dispose();
});
