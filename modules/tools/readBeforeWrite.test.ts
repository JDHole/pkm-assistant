import test from 'ava';
import { MCPClient } from './MCPClient.js';
import type { MCPClientApp, MCPClientPlugin, MCPToolRegistryLike, ExecuteToolCallOptions, ClientTool } from './MCPClient.js';
import { createReadTool } from './ReadTool.js';
import { createWriteTool } from './WriteTool.js';
import { getInstructionLocale, setInstructionLanguage, getLocale, setLocale } from '../../core/i18n/index.js';

type FileLike = { path: string; name: string };

function makeApp(initial: Record<string, string> = {}) {
    const files = new Map(Object.entries(initial));
    const folders = new Set<string>();
    const file = (path: string): FileLike | undefined => files.has(path)
        ? { path, name: path.split('/').pop() ?? path } : undefined;
    const parentFolders = (path: string) => {
        const parts = path.split('/');
        for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    };
    const vault = {
        getAbstractFileByPath: (path: string) => file(path) ?? (folders.has(path) ? { path, name: path.split('/').pop(), children: [] } : null),
        read: async (entry: { path: string }) => {
            if (!files.has(entry.path)) throw new Error(`ENOENT ${entry.path}`);
            return files.get(entry.path)!;
        },
        cachedRead: async (entry: { path: string }) => files.get(entry.path)!,
        process: async (entry: { path: string }, fn: (data: string) => string) => {
            const next = fn(files.get(entry.path) ?? '');
            files.set(entry.path, next);
            return next;
        },
        modify: async (entry: { path: string }, content: string) => { files.set(entry.path, content); },
        create: async (path: string, content: string) => { parentFolders(path); files.set(path, content); return { path, name: path.split('/').pop() ?? path }; },
        createFolder: async (path: string) => { folders.add(path); },
        adapter: {
            exists: async (path: string) => files.has(path) || folders.has(path),
            read: async (path: string) => {
                if (!files.has(path)) throw new Error(`ENOENT ${path}`);
                return files.get(path)!;
            },
            write: async (path: string, content: string) => { files.set(path, content); },
        },
    };
    return { app: { vault } as unknown as MCPClientApp, files, folders };
}

function makeClient(app: MCPClientApp) {
    const agent = { name: 'Tester', permissions: { guidance_mode: true } };
    const approvals: Array<Record<string, unknown>> = [];
    const registry: MCPToolRegistryLike = {
        getTool: (name: string) => {
            const tool = name === 'read' ? createReadTool() : name === 'write' ? createWriteTool() : null;
            if (!tool) return null;
            return { name: tool.name, description: tool.description, execute: tool.execute, source: 'built-in' } as unknown as ClientTool;
        },
        getToolDefinitions: () => [],
        checkToolAxis: () => ({ allowed: true }),
    };
    const plugin = {
        agentManager: { getAgent: () => agent, getActiveAgent: () => agent },
        permissionSystem: {
            checkPermission: () => ({ allowed: true, requiresApproval: true }),
            requiresApproval: () => true,
        },
        approvalManager: {
            requestApproval: async (request: Record<string, unknown>) => {
                approvals.push(request);
                return { result: 'approve' };
            },
        },
    } as unknown as MCPClientPlugin;
    const client = new MCPClient(app, plugin, registry, {
        diffModalFactory: () => ({ waitForApproval: async () => 'approve' }),
    });
    return { client, approvals, agent };
}

const origin = { agentName: 'Tester', sessionPath: 'sessions/active/s1.md' };
const subRun = { runId: 'sub-1', level: 1, origin };

async function call(
    client: MCPClient,
    name: string,
    args: Record<string, unknown>,
    opts: ExecuteToolCallOptions = { autonomy: 'edge', origin },
) {
    return client.executeToolCall({ name, arguments: args }, 'Tester', opts) as Promise<Record<string, unknown>>;
}

function snapshot(files: Map<string, string>): Record<string, string> {
    return Object.fromEntries([...files.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

test.serial('replace on an existing non-empty note refuses before approval until the full read', async t => {
    const { app, files } = makeApp({ 'Notes/a.md': 'stare\nlinie' });
    const { client, approvals } = makeClient(app);

    const refused = await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' });
    t.is(refused.success, undefined);
    t.true(refused.isError);
    t.is(refused.error, 'Mode "replace" overwrites the whole note, and you have not read all of it. Read it first, or change only a part with mode "patch" (old_text and new_text).');
    t.is(approvals.length, 0, 'odmowa przed pytaniem usera o zgodę');
    t.deepEqual(snapshot(files), { 'Notes/a.md': 'stare\nlinie' });

    const read = await call(client, 'read', { path: 'Notes/a.md' });
    t.like(read, { success: true, path: 'Notes/a.md', content: 'stare\nlinie' });
    const saved = await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' });
    t.like(saved, { success: true, path: 'Notes/a.md' });
    t.is(files.get('Notes/a.md'), 'nowe');
    t.true(approvals.length >= 1);
});

test.serial('replace refusal uses the Polish message when the instruction language follows the interface', async t => {
    const previous = getInstructionLocale();
    const previousLocale = getLocale();
    setLocale('pl');
    setInstructionLanguage('interface');
    t.teardown(() => {
        setInstructionLanguage(previous);
        setLocale(previousLocale);
    });
    const { app } = makeApp({ 'Notes/a.md': 'treść' });
    const { client } = makeClient(app);
    const refused = await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' });
    t.is(refused.error, 'Tryb "replace" nadpisuje całą notatkę, a nie przeczytałeś jej w całości. Najpierw ją przeczytaj, albo zmień tylko fragment trybem "patch" (old_text i new_text).');
});

test.serial('replace after a full paged read counts only at the last page; a changed file needs a new read', async t => {
    const text = '0123456789abcdefghij';
    const { app } = makeApp({ 'Long.md': text });
    const { client } = makeClient(app);

    const first = await call(client, 'read', { path: 'Long.md', offset: 0, limit: 8 });
    t.like(first, { success: true, has_more: true, offset: 0 });
    const denied = await call(client, 'write', { path: 'Long.md', mode: 'replace', content: 'X' });
    t.is(denied.error, 'Mode "replace" overwrites the whole note, and you have not read all of it. Read it first, or change only a part with mode "patch" (old_text and new_text).');

    const second = await call(client, 'read', {
        path: 'Long.md', offset: first.next_offset, source_version: first.source_version,
    });
    t.like(second, { success: true, has_more: false });
    t.like(await call(client, 'write', { path: 'Long.md', mode: 'replace', content: 'X' }), { success: true });

    const fresh = makeApp({ 'Changed.md': 'przed' });
    const freshClient = makeClient(fresh.app).client;

    await call(freshClient, 'read', { path: 'Changed.md' });
    fresh.files.set('Changed.md', 'po zmianie');
    const changed = await call(freshClient, 'write', { path: 'Changed.md', mode: 'replace', content: 'dalej' });
    t.true(changed.isError);
    t.is(fresh.files.get('Changed.md'), 'po zmianie');
});

test.serial('create, append, prepend, patch, new and empty files keep their old behaviour', async t => {
    const { app, files } = makeApp({ 'Existing.md': 'stare', 'Empty.md': '' });
    const { client, approvals } = makeClient(app);

    t.like(await call(client, 'write', { path: 'Empty.md', mode: 'replace', content: 'teraz' }), { success: true });
    t.like(await call(client, 'write', { path: 'New.md', mode: 'replace', content: 'nowy' }), { success: true });
    t.like(await call(client, 'write', { path: 'New.md', mode: 'create', content: 'ignored' }), { success: false });
    t.like(await call(client, 'write', { path: 'Existing.md', mode: 'append', content: '+koniec' }), { success: true });
    t.like(await call(client, 'write', { path: 'Existing.md', mode: 'prepend', content: 'start+' }), { success: true });
    t.like(await call(client, 'write', { path: 'Existing.md', mode: 'patch', old_text: 'start+stare+koniec', new_text: 'nowe' }), { success: true });
    t.is(files.get('Existing.md'), 'nowe');
    t.true(approvals.length > 0);
});

test.serial('a write made by the agent in the same conversation counts as knowing the note', async t => {
    const { app, files } = makeApp({});
    const { client } = makeClient(app);
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'create', content: 'pierwsza wersja' }), { success: true });
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'replace', content: 'druga wersja' }), { success: true });
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'replace', content: 'trzecia wersja' }), { success: true });
    t.is(files.get('Fresh.md'), 'trzecia wersja');

    // Zmiana fragmentu przez agenta unieważnia zapisaną wcześniej pełną znajomość treści.
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'patch', old_text: 'trzecia', new_text: 'czwarta' }), { success: true });
    const refused = await call(client, 'write', { path: 'Fresh.md', mode: 'replace', content: 'piąta' });
    t.true(refused.isError);
});

test.serial('a parallel read and replace in one turn refuses in both orders and with different delays; the next turn succeeds', async t => {
    const refusal = 'Mode "replace" overwrites the whole note, and you have not read all of it. Read it first, or change only a part with mode "patch" (old_text and new_text).';
    const cases = [
        { order: 'read-first', readDelay: 0, writeDelay: 30 },
        { order: 'write-first', readDelay: 0, writeDelay: 30 },
        { order: 'read-first', readDelay: 20, writeDelay: 0 },
        { order: 'write-first', readDelay: 20, writeDelay: 0 },
    ] as const;
    for (const { order, readDelay, writeDelay } of cases) {
        const { app, files } = makeApp({ 'Notes/a.md': 'stare linie' });
        const vault = (app as unknown as { vault: { read: (entry: { path: string }) => Promise<string>; cachedRead: (entry: { path: string }) => Promise<string> } }).vault;
        const originalRead = vault.read.bind(vault);
        const originalCached = vault.cachedRead.bind(vault);
        const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
        vault.read = async entry => { if (writeDelay) await wait(writeDelay); return originalRead(entry); };
        vault.cachedRead = async entry => { if (readDelay) await wait(readDelay); return originalCached(entry); };
        const { client, approvals } = makeClient(app);
        const readCall = () => call(client, 'read', { path: 'Notes/a.md' });
        const writeCall = () => call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' });

        const results = order === 'read-first'
            ? await Promise.all([readCall(), writeCall()])
            : await Promise.all([writeCall(), readCall()]);
        const refused = order === 'read-first' ? results[1] : results[0];
        t.true(Boolean((refused as { isError?: boolean }).isError), `order=${order} read=${readDelay} write=${writeDelay}`);
        t.is((refused as { error?: string }).error, refusal);
        t.false(approvals.some(request => request.toolName === 'write' || request.type === 'vault.write'), 'odmowa przed pytaniem usera o zapis');
        t.is(files.get('Notes/a.md'), 'stare linie', 'równoległy odczyt nie uprawnia zapisu z tej samej tury');

        const next = await writeCall();
        t.like(next, { success: true }, 'replace w następnej turze przechodzi');
        t.is(files.get('Notes/a.md'), 'nowe');
    }
});

test.serial('read memory is per conversation, per agent and per helper run; clearing the conversation clears it', async t => {
    const { app, files } = makeApp({ 'a.md': 'treść' });
    const { client } = makeClient(app);
    const otherSession = { agentName: 'Tester', sessionPath: 'sessions/active/s2.md' };

    await call(client, 'read', { path: 'a.md' });
    const otherConversation = await call(client, 'write', { path: 'a.md', mode: 'replace', content: 'X' }, { autonomy: 'edge', origin: otherSession });
    t.true(otherConversation.isError, 'inna rozmowa nie dziedziczy odczytu');

    const helper = await call(client, 'write', { path: 'a.md', mode: 'replace', content: 'X' }, { autonomy: 'edge', subRunContext: subRun });
    t.true(helper.isError, 'pomocnik nie dziedziczy odczytu prowadzącego');
    t.like(await call(client, 'read', { path: 'a.md' }, { autonomy: 'edge', subRunContext: subRun }), { success: true });
    t.like(await call(client, 'write', { path: 'a.md', mode: 'replace', content: 'helper' }, { autonomy: 'edge', subRunContext: subRun }), { success: true });
    const anotherHelper = await call(client, 'write', { path: 'a.md', mode: 'replace', content: 'Y' }, {
        autonomy: 'edge', subRunContext: { ...subRun, runId: 'sub-2' },
    });
    t.true(anotherHelper.isError, 'drugi bieg pomocnika ma własną pamięć');
    t.like(await call(client, 'read', { path: 'a.md' }), { success: true, content: 'helper' });
    t.like(await call(client, 'write', { path: 'a.md', mode: 'replace', content: 'lead' }), { success: true });

    client.sessionWriteConsent.clearSession(origin.sessionPath);
    const cleared = await call(client, 'write', { path: 'a.md', mode: 'replace', content: 'Z' });
    t.true(cleared.isError, 'czyszczenie rozmowy czyści też pamięć odczytów');
    t.is(files.get('a.md'), 'lead');
});
