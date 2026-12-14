import test from 'ava';
import { _chatOnToolResults, _chatBeforeContinue } from './chat_streaming.js';
import { RollingWindow } from './RollingWindow.js';
import { AgentMemory, bindSessionMessageId, parseDeviceId } from '../../memory/index.js';
import type { MemoryVaultAdapterLike } from '../../memory/index.js';
import { TokenTracker } from '../../../core/index.js';
import type { ToolResultEntry } from '../../agent-loop/index.js';

function parentFoldersFor(path: string): string[] {
    const parts = path.split('/');
    const out: string[] = [];
    for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'));
    return out;
}

function makeCountingSessionVault(initial: Record<string, string>) {
    const files = new Map<string, { content: string; mtime: number }>();
    const folders = new Set<string>();
    for (const [path, content] of Object.entries(initial)) {
        files.set(path, { content, mtime: 1_700_000_000_000 });
        for (const folder of parentFoldersFor(path)) folders.add(folder);
    }

    const reads: string[] = [];
    const appends: string[] = [];
    const writes: string[] = [];

    const adapter: MemoryVaultAdapterLike = {
        async exists(path: string) {
            return files.has(path) || folders.has(path);
        },
        async mkdir(path: string) {
            folders.add(path);
        },
        async read(path: string) {
            reads.push(path);
            const entry = files.get(path);
            if (!entry) throw new Error(`missing: ${path}`);
            return entry.content;
        },
        async write(path: string, content: string) {
            writes.push(path);
            for (const folder of parentFoldersFor(path)) folders.add(folder);
            files.set(path, { content, mtime: Date.now() });
        },
        async append(path: string, data: string, opts?: { mtime?: number }) {
            appends.push(path);
            for (const folder of parentFoldersFor(path)) folders.add(folder);
            const prev = files.get(path);
            files.set(path, {
                content: (prev?.content ?? '') + data,
                mtime: opts?.mtime ?? Date.now(),
            });
        },
        async remove(path: string) {
            files.delete(path);
        },
        async list(folder: string) {
            const prefix = `${folder}/`;
            return {
                files: [...files.keys()].filter(p => p.startsWith(prefix)),
                folders: [...folders].filter(p => p.startsWith(prefix) && p !== folder),
            };
        },
        async stat(path: string) {
            const entry = files.get(path);
            if (!entry) return null;
            return { mtime: entry.mtime, size: Buffer.byteLength(entry.content, 'utf8') };
        },
    };

    return {
        vault: { adapter },
        files,
        reads,
        appends,
        writes,
        reset() {
            reads.length = 0;
            appends.length = 0;
            writes.length = 0;
        },
    };
}

const FIXED_ISO = '2026-12-14T12:00:00.000Z';
const EPOCH = 'abcdef0123456789abcdef0123456789';
const WRONG_EPOCH = '00000000000000000000000000000000';
const DEVICE = parseDeviceId('1234567890abcdef')!;
const SESSION_PATH = '.pkm-assistant/agents/jaskier/memory/sessions/active/jaskier_2026-12-14_12-00.md';

const SESSION_HEADER = [
    '---',
    'type: active_session',
    'agent: Jaskier',
    `created: ${FIXED_ISO}`,
    `epoch: ${EPOCH}`,
    `device: ${DEVICE}`,
    '---',
    '',
    `# Jaskier session ${FIXED_ISO}`,
    '',
    '',
].join('\n');

function buildRoundFixture(sessionEpoch: string | null) {
    const env = makeCountingSessionVault({ [SESSION_PATH]: SESSION_HEADER });
    const memory = new AgentMemory(env.vault, 'Jaskier', {}, DEVICE);
    memory.setActiveSessionIdentity(SESSION_PATH, sessionEpoch);

    const rw = new RollingWindow({ maxTokens: 100_000 });
    const toolCalls = [1, 2, 3, 4, 5].map(n => ({
        id: `call_${n}`,
        type: 'function',
        function: { name: 'read', arguments: JSON.stringify({ path: `note_${n}.md` }) },
    }));
    const asstMsg = { role: 'assistant', content: 'Sprawdzam pięć notatek.', tool_calls: toolCalls };
    bindSessionMessageId(asstMsg, 'asst-round-1');
    rw.messages.push(asstMsg as never);

    const rawResults = new Map<string | undefined, { result: Record<string, unknown> | undefined; error: Error | null }>();
    const results: ToolResultEntry[] = [];
    const pendingEntries: Array<{ toolCall: ToolResultEntry['toolCall']; toolDisplay: null; args: Record<string, unknown> }> = [];
    for (const n of [1, 2, 3, 4, 5]) {
        const id = `call_${n}`;
        const args = { path: `note_${n}.md` };
        const argsStr = JSON.stringify(args);
        const raw = { success: true, content: `Treść ${n}` };
        const resultStr = JSON.stringify(raw);
        rawResults.set(id, { result: raw, error: null });
        const toolCall = { id, name: 'read', arguments: argsStr };
        results.push({
            toolCall,
            result: resultStr,
        });
        pendingEntries.push({ toolCall, toolDisplay: null, args });
        const toolMsg = { role: 'tool', tool_call_id: id, content: resultStr };
        bindSessionMessageId(toolMsg, `tool-msg-${n}`);
        rw.messages.push(toolMsg as never);
    }

    const turn = {
        agentName: 'Jaskier',
        agent: null,
        owner: { memory, tab: null },
        turnId: 1,
        origin: { tabKey: SESSION_PATH, agentName: 'Jaskier', sessionPath: SESSION_PATH, sessionEpoch },
        rw,
        tt: new TokenTracker(),
        model: 'test-model',
        rawResults,
        pendingEntries,
        toolCallsContainer: null,
        lastRoundToolResults: [] as Array<{ id: string | undefined; content: string | unknown[] }>,
        lastApiInput: 100,
        lastApiOutput: 50,
        lastCacheMeta: null,
        responseRecorded: true,
        lastInputTokens: 100,
        lastInputChars: 400,
        hasUsedDelegate: false,
        skillActiveAt: null,
        skillArtifactCreated: false,
    };

    const view = {
        _isTurnActiveTab: () => false,
        _scheduleConnectorRedraw: () => {},
        _updateTokenPanel: () => {},
        _queuedMessage: null,
        env: { settings: {} },
        plugin: {},
        toolReactors: null,
    };

    return { env, memory, turn, view, results };
}

const EXPECTED_FULL_ROUND_SESSION = SESSION_HEADER
    + [1, 2, 3, 4, 5].map(n =>
        `## ${FIXED_ISO} — mcp call\n\n`
        + `**tool:**\n\nread\n\n`
        + `**args:**\n\n{"path":"note_${n}.md"}\n\n`
        + `**result:**\n\n{\n  "success": true,\n  "content": "Treść ${n}"\n}\n\n`
        + `**seq:**\n\n${n}\n\n`
    ).join('')
    + `## ${FIXED_ISO} — agent message\n\n`
    + `**message_id:**\n\nasst-round-1\n\n`
    + `**content:**\n\nSprawdzam pięć notatek.\n\n`
    + `**model:**\n\ntest-model\n\n`
    + `**tokens:**\n\n{\n  "input": 100,\n  "output": 50\n}\n\n`
    + `**tool_calls:**\n\n${JSON.stringify([1, 2, 3, 4, 5].map(n => ({
        id: `call_${n}`,
        type: 'function',
        function: { name: 'read', arguments: JSON.stringify({ path: `note_${n}.md` }) },
    })), null, 2)}\n\n`
    + `**seq:**\n\n6\n\n`
    + [1, 2, 3, 4, 5].map(n =>
        `## ${FIXED_ISO} — tool result\n\n`
        + `**message_id:**\n\ntool-msg-${n}\n\n`
        + `**result:**\n\n{"success":true,"content":"Treść ${n}"}\n\n`
        + `**tool_call_id:**\n\ncall_${n}\n\n`
        + `**seq:**\n\n${6 + n}\n\n`
    ).join('');

test.serial('WYD-CHAT-04: runda z 5 wynikami narzędzi czyta plik sesji raz w _chatOnToolResults i raz w _chatBeforeContinue oraz zapisuje literalnie oczekiwaną treść', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    const { env, turn, view, results } = buildRoundFixture(EPOCH);

    await _chatOnToolResults.call(view as never, turn as never, results, 0);
    t.deepEqual(env.reads, [SESSION_PATH]);
    t.deepEqual(env.appends, [SESSION_PATH]);

    env.reset();
    await _chatBeforeContinue.call(view as never, turn as never, 0);
    t.deepEqual(env.reads, [SESSION_PATH]);
    t.deepEqual(env.appends, [SESSION_PATH]);

    t.is(env.files.get(SESSION_PATH)?.content, EXPECTED_FULL_ROUND_SESSION);
});

const EXPECTED_FIVE_MCP_CALLS = SESSION_HEADER
    + [1, 2, 3, 4, 5].map(n =>
        `## ${FIXED_ISO} — mcp call\n\n`
        + `**tool:**\n\nread\n\n`
        + `**args:**\n\n{"path":"note_${n}.md"}\n\n`
        + `**result:**\n\n{\n  "success": true,\n  "content": "Treść ${n}"\n}\n\n`
        + `**seq:**\n\n${n}\n\n`
    ).join('');

const EXPECTED_FOUR_MCP_CALLS_SKIPPING_FIRST = SESSION_HEADER
    + [2, 3, 4, 5].map((n, idx) =>
        `## ${FIXED_ISO} — mcp call\n\n`
        + `**tool:**\n\nread\n\n`
        + `**args:**\n\n{"path":"note_${n}.md"}\n\n`
        + `**result:**\n\n{\n  "success": true,\n  "content": "Treść ${n}"\n}\n\n`
        + `**seq:**\n\n${idx + 1}\n\n`
    ).join('');

test.serial('WYD-CHAT-04: odmowa epoki w rundzie z 5 narzędziami nie dopisuje żadnego zdarzenia i nie ponawia (0 append)', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    const { env, turn, view, results } = buildRoundFixture(WRONG_EPOCH);

    await _chatOnToolResults.call(view as never, turn as never, results, 0);
    t.deepEqual(env.reads, [SESSION_PATH]);
    t.is(env.appends.length, 0);
    t.is(env.writes.length, 0);

    env.reset();
    await _chatBeforeContinue.call(view as never, turn as never, 0);
    t.deepEqual(env.reads, [SESSION_PATH]);
    t.is(env.appends.length, 0);
    t.is(env.writes.length, 0);

    t.is(env.files.get(SESSION_PATH)?.content, SESSION_HEADER);
});

test.serial('WYD-CHAT-04: jednorazowy EBUSY w adapter.append przy partii 5 zdarzeń ponawia pojedynczo bez duplikatów i w kolejności', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    // Przypadek A: jednorazowy EBUSY na dopisku partii (0 zapisanych bajtów) -> ponowienie zapisuje 5/5
    const a = buildRoundFixture(EPOCH);
    const origAppendA = a.env.vault.adapter.append!;
    let failCountA = 1;
    a.env.vault.adapter.append = async (path, data, opts) => {
        if (failCountA > 0) {
            failCountA--;
            a.env.appends.push(path);
            throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return origAppendA(path, data, opts);
    };

    await _chatOnToolResults.call(a.view as never, a.turn as never, a.results, 0);
    t.is(a.env.appends.length, 6);
    t.is(a.env.files.get(SESSION_PATH)?.content, EXPECTED_FIVE_MCP_CALLS);

    // Przypadek B: EBUSY na partii oraz na pierwszej pojedynczej próbie -> 4/5 zdarzeń w kolejności, bez duplikatów
    const b = buildRoundFixture(EPOCH);
    const origAppendB = b.env.vault.adapter.append!;
    let failCountB = 2;
    b.env.vault.adapter.append = async (path, data, opts) => {
        if (failCountB > 0) {
            failCountB--;
            b.env.appends.push(path);
            throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return origAppendB(path, data, opts);
    };

    await _chatOnToolResults.call(b.view as never, b.turn as never, b.results, 0);
    t.is(b.env.appends.length, 6);
    t.is(b.env.files.get(SESSION_PATH)?.content, EXPECTED_FOUR_MCP_CALLS_SKIPPING_FIRST);
});

test.serial('WYD-CHAT-04: EBUSY w _chatBeforeContinue zachowuje wszystkie 5 tool_result w kolejności', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    const { env, turn, view, results } = buildRoundFixture(EPOCH);
    await _chatOnToolResults.call(view as never, turn as never, results, 0);
    env.reset();
    const append = env.vault.adapter.append!;
    env.vault.adapter.append = async path => {
        env.vault.adapter.append = append;
        env.appends.push(path);
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    };

    await _chatBeforeContinue.call(view as never, turn as never, 0);

    t.is(env.files.get(SESSION_PATH)?.content, EXPECTED_FULL_ROUND_SESSION);
    t.is(env.appends.length, 7);
});

test.serial('WYD-CHAT-04: błąd w środku zdarzenia nie zostawia urwanego bloku ani duplikatu', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    const { env, turn, view, results } = buildRoundFixture(EPOCH);
    const append = env.vault.adapter.append!;
    env.vault.adapter.append = async (path, data, opts) => {
        env.vault.adapter.append = append;
        const cut = data.indexOf('note_3.md') + 'note_3'.length;
        await append(path, data.slice(0, cut), opts);
        throw Object.assign(new Error('EIO: partial write error'), { code: 'EIO' });
    };

    await _chatOnToolResults.call(view as never, turn as never, results, 0);

    t.is(env.files.get(SESSION_PATH)?.content, EXPECTED_FIVE_MCP_CALLS);
    t.is(env.appends.length, 4);
    t.deepEqual(env.writes, []);
});

test.serial('WYD-CHAT-04: częściowy zapis partii przed błędem I/O w adapter.append pomija już zapisane zdarzenia i nie dubluje', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    const { env, turn, view, results } = buildRoundFixture(EPOCH);
    const origAppend = env.vault.adapter.append!;
    let failedOnce = false;
    env.vault.adapter.append = async (path, data, opts) => {
        if (!failedOnce) {
            failedOnce = true;
            // Symulacja częściowego dopisku: pierwsze 2 zdarzenia trafiły na dysk, potem błąd I/O
            const thirdIdx = data.indexOf('note_3.md');
            const boundaryIdx = data.lastIndexOf(`## ${FIXED_ISO} — mcp call`, thirdIdx);
            const partial = data.slice(0, boundaryIdx);
            await origAppend(path, partial, opts);
            throw Object.assign(new Error('EIO: partial write error'), { code: 'EIO' });
        }
        return origAppend(path, data, opts);
    };

    await _chatOnToolResults.call(view as never, turn as never, results, 0);
    // 1 częściowy dopisek partii + 3 pojedyncze ponowienia (zdarzenia 3, 4, 5)
    t.is(env.appends.length, 4);
    t.is(env.files.get(SESSION_PATH)?.content, EXPECTED_FIVE_MCP_CALLS);
});

test.serial('WYD-CHAT-04: fallback bez appendSessionEvents ma osobny catch na każde zdarzenie (błąd 1. nie gubi pozostałych 4)', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    const { env, memory, turn, view, results } = buildRoundFixture(EPOCH);
    const fallbackMemory = {
        appendSessionEvent: memory.appendSessionEvent.bind(memory),
    };
    (turn.owner as { memory: unknown }).memory = fallbackMemory;

    const origAppend = env.vault.adapter.append!;
    let failedOnce = false;
    env.vault.adapter.append = async (path, data, opts) => {
        if (!failedOnce) {
            failedOnce = true;
            env.appends.push(path);
            throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return origAppend(path, data, opts);
    };

    await _chatOnToolResults.call(view as never, turn as never, results, 0);
    t.is(env.appends.length, 5);
    t.is(env.files.get(SESSION_PATH)?.content, EXPECTED_FOUR_MCP_CALLS_SKIPPING_FIRST);
});

test.serial('WYD-CHAT-04: odmowa obcego urządzenia (D2) i nierozwiązywalnego konfliktu (D7) w czacie nie ponawia zapisu (0 append)', async t => {
    const origToISOString = Date.prototype.toISOString;
    Date.prototype.toISOString = () => FIXED_ISO;
    t.teardown(() => { Date.prototype.toISOString = origToISOString; });

    // Obce urządzenie
    const foreign = buildRoundFixture(EPOCH);
    const otherDevice = parseDeviceId('fedcba0987654321')!;
    const foreignMem = new AgentMemory(foreign.env.vault, 'Jaskier', {}, otherDevice);
    foreignMem.setActiveSessionIdentity(SESSION_PATH, EPOCH);
    (foreign.turn.owner as { memory: AgentMemory }).memory = foreignMem;

    await _chatOnToolResults.call(foreign.view as never, foreign.turn as never, foreign.results, 0);
    t.deepEqual(foreign.env.reads, [SESSION_PATH]);
    t.is(foreign.env.appends.length, 0);
    t.is(foreign.env.writes.length, 0);
    t.is(foreign.env.files.get(SESSION_PATH)?.content, SESSION_HEADER);

    // Nierozwiązywalny konflikt D7
    const conflict = buildRoundFixture(EPOCH);
    const broken = [
        SESSION_HEADER,
        '<<<<<<< HEAD',
        `## ${FIXED_ISO} — user message`,
        '',
        '**content:**',
        '',
        'Lewa bez seq',
        '=======',
        `## ${FIXED_ISO} — user message`,
        '',
        '**content:**',
        '',
        'Prawa bez seq',
        '>>>>>>> branch',
        '',
    ].join('\n');
    conflict.env.files.set(SESSION_PATH, { content: broken, mtime: 1_700_000_000_000 });

    await _chatOnToolResults.call(conflict.view as never, conflict.turn as never, conflict.results, 0);
    t.deepEqual(conflict.env.reads, [SESSION_PATH]);
    t.is(conflict.env.appends.length, 0);
    t.is(conflict.env.writes.length, 0);
    t.is(conflict.env.files.get(SESSION_PATH)?.content, broken);
});
