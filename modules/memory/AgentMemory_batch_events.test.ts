import test from 'ava';
import { AgentMemory, BatchSessionWriteError } from './AgentMemory.js';
import type { ActiveSessionEventInput, MemoryVaultAdapterLike } from './AgentMemory.js';
import { ForeignSessionError, parseDeviceId } from './sessionOwnership.js';
import { SessionConflictError } from './sessionConflict.js';

function parentFoldersFor(path: string): string[] {
    const parts = path.split('/');
    const out: string[] = [];
    for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'));
    return out;
}

function makeBatchVault(initial: Record<string, string>, opts: { withAppend: boolean }) {
    const files = new Map<string, { content: string; mtime: number }>();
    const folders = new Set<string>();
    for (const [path, content] of Object.entries(initial)) {
        files.set(path, { content, mtime: 1_700_000_000_000 });
        for (const folder of parentFoldersFor(path)) folders.add(folder);
    }

    const reads: string[] = [];
    const writes: string[] = [];
    const appends: string[] = [];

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

    if (opts.withAppend) {
        adapter.append = async (path: string, data: string, writeOpts?: { mtime?: number }) => {
            appends.push(path);
            for (const folder of parentFoldersFor(path)) folders.add(folder);
            const prev = files.get(path);
            files.set(path, {
                content: (prev?.content ?? '') + data,
                mtime: writeOpts?.mtime ?? Date.now(),
            });
        };
    }

    return {
        vault: { adapter },
        files,
        reads,
        writes,
        appends,
        reset() {
            reads.length = 0;
            writes.length = 0;
            appends.length = 0;
        },
    };
}

const EPOCH_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const EPOCH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const DEVICE_A = parseDeviceId('1111111111111111')!;
const DEVICE_B = parseDeviceId('2222222222222222')!;

const INITIAL_SESSION = [
    '---',
    'type: active_session',
    'agent: Jaskier',
    'created: 2026-12-14T10:00:00.000Z',
    `epoch: ${EPOCH_A}`,
    `device: ${DEVICE_A}`,
    '---',
    '',
    '# Jaskier session 2026-12-14T10:00:00.000Z',
    '',
    '## 2026-12-14T10:00:01.000Z — user message',
    '',
    '**content:**',
    '',
    'Sprawdź pięć plików',
    '',
    '**seq:**',
    '',
    '1',
    '',
    '',
].join('\n');

const FIVE_TOOL_EVENTS: ActiveSessionEventInput[] = [
    { type: 'tool_result', message_id: 'msg-t1', agentName: 'Jaskier', tool_call_id: 'call_1', result: 'wynik 1', timestamp: '2026-12-14T10:00:10.000Z' },
    { type: 'tool_result', message_id: 'msg-t2', agentName: 'Jaskier', tool_call_id: 'call_2', result: 'wynik 2', timestamp: '2026-12-14T10:00:11.000Z' },
    { type: 'tool_result', message_id: 'msg-t3', agentName: 'Jaskier', tool_call_id: 'call_3', result: 'wynik 3', timestamp: '2026-12-14T10:00:12.000Z' },
    { type: 'tool_result', message_id: 'msg-t4', agentName: 'Jaskier', tool_call_id: 'call_4', result: 'wynik 4', timestamp: '2026-12-14T10:00:13.000Z' },
    { type: 'tool_result', message_id: 'msg-t5', agentName: 'Jaskier', tool_call_id: 'call_5', result: 'wynik 5', timestamp: '2026-12-14T10:00:14.000Z' },
];

const EXPECTED_AFTER_FIVE = INITIAL_SESSION
    + '## 2026-12-14T10:00:10.000Z — tool result\n\n**message_id:**\n\nmsg-t1\n\n**result:**\n\nwynik 1\n\n**tool_call_id:**\n\ncall_1\n\n**seq:**\n\n2\n\n'
    + '## 2026-12-14T10:00:11.000Z — tool result\n\n**message_id:**\n\nmsg-t2\n\n**result:**\n\nwynik 2\n\n**tool_call_id:**\n\ncall_2\n\n**seq:**\n\n3\n\n'
    + '## 2026-12-14T10:00:12.000Z — tool result\n\n**message_id:**\n\nmsg-t3\n\n**result:**\n\nwynik 3\n\n**tool_call_id:**\n\ncall_3\n\n**seq:**\n\n4\n\n'
    + '## 2026-12-14T10:00:13.000Z — tool result\n\n**message_id:**\n\nmsg-t4\n\n**result:**\n\nwynik 4\n\n**tool_call_id:**\n\ncall_4\n\n**seq:**\n\n5\n\n'
    + '## 2026-12-14T10:00:14.000Z — tool result\n\n**message_id:**\n\nmsg-t5\n\n**result:**\n\nwynik 5\n\n**tool_call_id:**\n\ncall_5\n\n**seq:**\n\n6\n\n';

for (const withAppend of [true, false]) {
    test(`WYD-CHAT-04: appendSessionEvents (5 zdarzeń, withAppend=${withAppend}) czyta plik raz i zapisuje literalnie te same bajty co pojedyncze dopiski`, async t => {
        const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/jaskier_2026-12-14_10-00.md';
        const batchEnv = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend });
        const batchMemory = new AgentMemory(batchEnv.vault, 'Jaskier', {}, DEVICE_A);

        const returned = await batchMemory.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A);

        t.is(returned, path);
        t.deepEqual(batchEnv.reads, [path]);
        t.is(batchEnv.appends.length, withAppend ? 1 : 0);
        t.is(batchEnv.writes.length, withAppend ? 0 : 1);
        t.is(batchEnv.files.get(path)?.content, EXPECTED_AFTER_FIVE);

        // Pojedyncze appendSessionEvent nadal działa jak dotąd i daje identyczne bajty
        const singleEnv = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend });
        const singleMemory = new AgentMemory(singleEnv.vault, 'Jaskier', {}, DEVICE_A);
        for (const ev of FIVE_TOOL_EVENTS) {
            await singleMemory.appendSessionEvent(path, ev, EPOCH_A);
        }
        t.is(singleEnv.files.get(path)?.content, EXPECTED_AFTER_FIVE);
        t.is(singleEnv.reads.filter(p => p === path).length, withAppend ? 5 : 10);
    });
}

test('WYD-CHAT-04: appendSessionEvents na pliku bez końcowego \\n dokłada dokładnie jeden \\n przed pierwszym zdarzeniem', async t => {
    const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/no_nl.md';
    const noNewline = INITIAL_SESSION.trimEnd();
    const env = makeBatchVault({ [path]: noNewline }, { withAppend: true });
    const memory = new AgentMemory(env.vault, 'Jaskier', {}, DEVICE_A);

    await memory.appendSessionEvents(path, FIVE_TOOL_EVENTS.slice(0, 2), EPOCH_A);

    const expected = noNewline + '\n'
        + '## 2026-12-14T10:00:10.000Z — tool result\n\n**message_id:**\n\nmsg-t1\n\n**result:**\n\nwynik 1\n\n**tool_call_id:**\n\ncall_1\n\n**seq:**\n\n2\n\n'
        + '## 2026-12-14T10:00:11.000Z — tool result\n\n**message_id:**\n\nmsg-t2\n\n**result:**\n\nwynik 2\n\n**tool_call_id:**\n\ncall_2\n\n**seq:**\n\n3\n\n';
    t.is(env.files.get(path)?.content, expected);
    t.deepEqual(env.reads, [path]);
    t.deepEqual(env.appends, [path]);
});

test('WYD-CHAT-04: odmowa w appendSessionEvents (inna epoka, obce urządzenie, nierozwiązywalny konflikt, brak pliku, obca ścieżka) nie dopisuje żadnego zdarzenia', async t => {
    const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/jaskier_2026-12-14_10-00.md';

    // 1. Inna epoka
    const epochEnv = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend: true });
    const epochMem = new AgentMemory(epochEnv.vault, 'Jaskier', {}, DEVICE_A);
    await t.throwsAsync(
        () => epochMem.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_B),
        { message: 'appendSessionEvent: frozen session epoch mismatch' },
    );
    t.is(epochEnv.files.get(path)?.content, INITIAL_SESSION);
    t.deepEqual(epochEnv.reads, [path]);
    t.deepEqual(epochEnv.appends, []);
    t.deepEqual(epochEnv.writes, []);

    // 2. Obce urządzenie (D2)
    const foreignEnv = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend: true });
    const foreignMem = new AgentMemory(foreignEnv.vault, 'Jaskier', {}, DEVICE_B);
    await t.throwsAsync(
        () => foreignMem.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A),
        { instanceOf: ForeignSessionError },
    );
    t.is(foreignEnv.files.get(path)?.content, INITIAL_SESSION);
    t.deepEqual(foreignEnv.reads, [path]);
    t.deepEqual(foreignEnv.appends, []);
    t.deepEqual(foreignEnv.writes, []);

    // 3. Nierozwiązywalny konflikt gita (D7)
    const brokenConflict = [
        '---',
        'type: active_session',
        'agent: Jaskier',
        'created: 2026-12-14T10:00:00.000Z',
        `epoch: ${EPOCH_A}`,
        `device: ${DEVICE_A}`,
        '---',
        '',
        '<<<<<<< HEAD',
        '## 2026-12-14T10:00:01.000Z — user message',
        '',
        '**content:**',
        '',
        'Bez seq po lewej',
        '=======',
        '## 2026-12-14T10:00:02.000Z — user message',
        '',
        '**content:**',
        '',
        'Bez seq po prawej',
        '>>>>>>> branch',
        '',
    ].join('\n');
    const conflictEnv = makeBatchVault({ [path]: brokenConflict }, { withAppend: true });
    const conflictMem = new AgentMemory(conflictEnv.vault, 'Jaskier', {}, DEVICE_A);
    await t.throwsAsync(
        () => conflictMem.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A),
        { instanceOf: SessionConflictError },
    );
    t.is(conflictEnv.files.get(path)?.content, brokenConflict);
    t.deepEqual(conflictEnv.reads, [path]);
    t.deepEqual(conflictEnv.appends, []);
    t.deepEqual(conflictEnv.writes, []);

    // 4. Brak pliku
    const missingEnv = makeBatchVault({}, { withAppend: true });
    const missingMem = new AgentMemory(missingEnv.vault, 'Jaskier', {}, DEVICE_A);
    await t.throwsAsync(
        () => missingMem.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A),
        { message: 'appendSessionEvent: frozen session missing or unreadable' },
    );
    t.false(missingEnv.files.has(path));

    // 5. Ścieżka poza sessions/active/
    await t.throwsAsync(
        () => missingMem.appendSessionEvents('.pkm-assistant/agents/jaskier/memory/brain.md', FIVE_TOOL_EVENTS, EPOCH_A),
        { message: 'appendSessionEvent: target is outside the owning active sessions' },
    );
});

test('WYD-CHAT-04: appendSessionEvents naprawia rozwiązywalny konflikt D7 i dopisuje całą partię za jednym razem', async t => {
    const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/conflict.md';
    const mergeableConflict = [
        '---',
        'type: active_session',
        'agent: Jaskier',
        'created: 2026-12-14T10:00:00.000Z',
        `epoch: ${EPOCH_A}`,
        `device: ${DEVICE_A}`,
        '---',
        '',
        '# Jaskier session 2026-12-14T10:00:00.000Z',
        '',
        '## 2026-12-14T10:00:01.000Z — user message',
        '',
        '**content:**',
        '',
        'Wspólny początek',
        '',
        '**seq:**',
        '',
        '1',
        '',
        '<<<<<<< HEAD',
        '## 2026-12-14T10:00:02.000Z — agent message',
        '',
        '**content:**',
        '',
        'Strona A',
        '',
        '**seq:**',
        '',
        '2',
        '',
        '=======',
        '## 2026-12-14T10:00:03.000Z — agent message',
        '',
        '**content:**',
        '',
        'Strona B',
        '',
        '**seq:**',
        '',
        '2',
        '',
        '>>>>>>> branch',
        '',
    ].join('\n');

    const env = makeBatchVault({ [path]: mergeableConflict }, { withAppend: true });
    const memory = new AgentMemory(env.vault, 'Jaskier', {}, DEVICE_A);

    await memory.appendSessionEvents(path, FIVE_TOOL_EVENTS.slice(0, 2), EPOCH_A);

    const finalContent = env.files.get(path)?.content ?? '';
    t.false(finalContent.includes('<<<<<<<'));
    t.true(finalContent.includes('Strona A'));
    t.true(finalContent.includes('Strona B'));
    t.true(finalContent.includes('**tool_call_id:**\n\ncall_1\n\n**seq:**\n\n3\n\n'));
    t.true(finalContent.includes('**tool_call_id:**\n\ncall_2\n\n**seq:**\n\n4\n\n'));
    t.is(env.appends.length, 1);
    const backups = [...env.files.keys()].filter(p => p.startsWith('.pkm-assistant/backups/session-jaskier-conflict-'));
    t.is(backups.length, 1);
    t.is(env.files.get(backups[0])?.content, mergeableConflict);
});

test('WYD-CHAT-04: po appendSessionEvents cache pisarza (size/mtime/seq) zostaje ciepły dla kolejnego appendToActiveSession', async t => {
    const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/jaskier_2026-12-14_10-00.md';
    const env = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend: true });
    const memory = new AgentMemory(env.vault, 'Jaskier', {}, DEVICE_A);
    memory.setActiveSessionIdentity(path, EPOCH_A);

    await memory.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A);
    env.reset();

    await memory.appendToActiveSession({
        type: 'agent_message',
        content: 'Podsumowanie po 5 narzędziach',
        timestamp: '2026-12-14T10:00:20.000Z',
    });

    // Ciepły cache po partii: zero dodatkowego read, 1 append z seq=7
    t.deepEqual(env.reads, []);
    t.deepEqual(env.appends, [path]);
    t.is(
        env.files.get(path)?.content,
        EXPECTED_AFTER_FIVE
            + '## 2026-12-14T10:00:20.000Z — agent message\n\n**content:**\n\nPodsumowanie po 5 narzędziach\n\n**seq:**\n\n7\n\n',
    );
});

test('WYD-CHAT-04: błąd I/O w adapter.append rzuca BatchSessionWriteError z dokładnym writtenCount (0, 2, 5)', async t => {
    const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/jaskier_2026-12-14_10-00.md';

    // 1. Czysty EBUSY (0 zapisanych bajtów) -> writtenCount = 0
    const env0 = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend: true });
    env0.vault.adapter.append = async () => {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    };
    const mem0 = new AgentMemory(env0.vault, 'Jaskier', {}, DEVICE_A);
    const err0 = await t.throwsAsync(
        () => mem0.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A),
        { instanceOf: BatchSessionWriteError },
    );
    t.is((err0 as BatchSessionWriteError).writtenCount, 0);
    t.is(env0.reads.filter(p => p === path).length, 2);

    // 2. Częściowy dopisek (pierwsze 2 zdarzenia zapisane, potem EIO) -> writtenCount = 2
    const env2 = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend: true });
    const origAppend2 = env2.vault.adapter.append!;
    env2.vault.adapter.append = async (p, data, opts) => {
        const thirdStart = data.indexOf('## 2026-12-14T10:00:12.000Z — tool result');
        await origAppend2(p, data.slice(0, thirdStart), opts);
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
    };
    const mem2 = new AgentMemory(env2.vault, 'Jaskier', {}, DEVICE_A);
    const err2 = await t.throwsAsync(
        () => mem2.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A),
        { instanceOf: BatchSessionWriteError },
    );
    t.is((err2 as BatchSessionWriteError).writtenCount, 2);

    // 3. Torn write (wszystkie 5 zapisane, potem EIO) -> writtenCount = 5
    const env5 = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend: true });
    const origAppend5 = env5.vault.adapter.append!;
    env5.vault.adapter.append = async (p, data, opts) => {
        await origAppend5(p, data, opts);
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
    };
    const mem5 = new AgentMemory(env5.vault, 'Jaskier', {}, DEVICE_A);
    const err5 = await t.throwsAsync(
        () => mem5.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A),
        { instanceOf: BatchSessionWriteError },
    );
    t.is((err5 as BatchSessionWriteError).writtenCount, 5);
    t.is(env5.files.get(path)?.content, EXPECTED_AFTER_FIVE);
});

for (const withAppend of [true, false]) test(`K-04: zdarzenie, którego message_id jest już w pliku, nie wchodzi drugi raz (withAppend=${withAppend})`, async t => {
    const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/jaskier_2026-12-14_10-00.md';
    const env = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend });
    const memory = new AgentMemory(env.vault, 'Jaskier', {}, DEVICE_A);
    await memory.appendSessionEvents(path, FIVE_TOOL_EVENTS.slice(1, 3), EPOCH_A);
    await memory.appendSessionEvents(path, FIVE_TOOL_EVENTS.slice(0, 4), EPOCH_A);
    await memory.appendSessionEvent(path, FIVE_TOOL_EVENTS[2], EPOCH_A);
    // Samo wspomnienie identyfikatora w treści nie jest wpisem.
    await memory.appendSessionEvent(path, { type: 'user_message', message_id: 'u2', content: 'Co z msg-t5?' }, EPOCH_A);
    await memory.appendSessionEvent(path, FIVE_TOOL_EVENTS[4], EPOCH_A);
    t.deepEqual((await memory.loadActiveSession(path)).messages.map(message => message.content),
        ['Sprawdź pięć plików', 'wynik 2', 'wynik 3', 'wynik 1', 'wynik 4', 'Co z msg-t5?', 'wynik 5']);
});

test('K-04: przerwana partia z powtórzonym początkiem liczy zapisane zdarzenia od początku partii', async t => {
    const path = '.pkm-assistant/agents/jaskier/memory/sessions/active/jaskier_2026-12-14_10-00.md';
    const env = makeBatchVault({ [path]: INITIAL_SESSION }, { withAppend: true });
    const memory = new AgentMemory(env.vault, 'Jaskier', {}, DEVICE_A);
    await memory.appendSessionEvents(path, FIVE_TOOL_EVENTS.slice(0, 2), EPOCH_A);
    const append = env.vault.adapter.append!;
    env.vault.adapter.append = async (target, data, options) => {
        await append(target, data.slice(0, data.indexOf('## 2026-12-14T10:00:13.000Z')), options);
        throw new Error('EIO');
    };
    const error = await t.throwsAsync(() => memory.appendSessionEvents(path, FIVE_TOOL_EVENTS, EPOCH_A), { instanceOf: BatchSessionWriteError });
    t.is(error?.writtenCount, 3, 'dwa były wcześniej, trzeci zdążył wejść');
});
