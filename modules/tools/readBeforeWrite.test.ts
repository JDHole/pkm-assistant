import test from 'ava';
import { MCPClient } from './MCPClient.js';
import type { MCPClientApp, MCPClientPlugin, MCPToolRegistryLike, ExecuteToolCallOptions, ClientTool } from './MCPClient.js';
import { createReadTool } from './ReadTool.js';
import { createWriteTool } from './WriteTool.js';
import { createDeleteTool } from './DeleteTool.js';
import { createMoveTool } from './MoveTool.js';
import { ReadBeforeWriteMemory, MAX_READ_PATHS_PER_SESSION } from './readBeforeWrite.js';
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
        delete: async (entry: { path: string }) => { files.delete(entry.path); },
        copy: async (entry: { path: string }, to: string) => {
            if (!files.has(entry.path)) throw new Error(`ENOENT ${entry.path}`);
            parentFolders(to);
            files.set(to, files.get(entry.path)!);
        },
        adapter: {
            exists: async (path: string) => files.has(path) || folders.has(path),
            read: async (path: string) => {
                if (!files.has(path)) throw new Error(`ENOENT ${path}`);
                return files.get(path)!;
            },
            write: async (path: string, content: string) => { files.set(path, content); },
            remove: async (path: string) => { files.delete(path); },
            trashSystem: async (path: string) => { files.delete(path); return true; },
            trashLocal: async (path: string) => { files.delete(path); },
        },
    };
    const fileManager = {
        trashFile: async (entry: { path: string }) => { files.delete(entry.path); },
        renameFile: async (entry: { path: string }, to: string) => {
            if (!files.has(entry.path)) throw new Error(`ENOENT ${entry.path}`);
            parentFolders(to);
            const content = files.get(entry.path)!;
            files.delete(entry.path);
            files.set(to, content);
        },
    };
    return { app: { vault, fileManager } as unknown as MCPClientApp, files, folders };
}

function makeClient(app: MCPClientApp, options: { withRead?: boolean; readAllowed?: boolean } = {}) {
    const agent = { name: 'Tester', permissions: { guidance_mode: true } };
    const withRead = options.withRead !== false;
    const approvals: Array<Record<string, unknown>> = [];
    const registry: MCPToolRegistryLike = {
        getTool: (name: string) => {
            const tool = name === 'read' ? (withRead ? createReadTool() : null)
                : name === 'write' ? createWriteTool()
                : name === 'delete' ? createDeleteTool()
                : name === 'move' ? createMoveTool()
                : null;
            if (!tool) return null;
            return { name: tool.name, description: tool.description, execute: tool.execute, source: 'built-in' } as unknown as ClientTool;
        },
        getToolDefinitions: () => [],
        checkToolAxis: (_agent: unknown, name: string) => ({ allowed: name === 'read' ? options.readAllowed !== false : true }),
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

test.serial('a file changed during approval or diff preview is not overwritten and has to be read again', async t => {
    const message = (path: string) => `The note "${path}" changed while waiting for approval. Nothing was written. Read it again before replacing it.`;
    const duringApproval = makeApp({ 'Notes/a.md': 'stare linie' });
    const approvalClient = makeClient(duringApproval.app);
    const approvalPlugin = (approvalClient.client as unknown as {
        plugin: { approvalManager: { requestApproval: (request: { toolName?: string; type?: string }) => Promise<{ result: string }> } };
    }).plugin;
    approvalPlugin.approvalManager.requestApproval = async request => {
        if (request.toolName === 'write' || request.type === 'vault.write') duringApproval.files.set('Notes/a.md', 'cudza zmiana');
        return { result: 'approve' };
    };
    t.like(await call(approvalClient.client, 'read', { path: 'Notes/a.md' }), { success: true });
    const changed = await call(approvalClient.client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' });
    t.true(changed.isError);
    t.is(changed.error, message('Notes/a.md'));
    t.is(duringApproval.files.get('Notes/a.md'), 'cudza zmiana', 'nic nie zapisano');
    t.like(await call(approvalClient.client, 'read', { path: 'Notes/a.md' }), { success: true, content: 'cudza zmiana' });
    t.like(await call(approvalClient.client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' }), { success: true });
    t.is(duringApproval.files.get('Notes/a.md'), 'nowe');

    const duringPreview = makeApp({ 'Notes/b.md': 'stare linie' });
    const previewClient = makeClient(duringPreview.app);
    (previewClient.client as unknown as {
        diffModalFactory: () => { waitForApproval: () => Promise<string> };
    }).diffModalFactory = () => ({
        waitForApproval: async () => {
            duringPreview.files.set('Notes/b.md', 'zmiana w podgladzie');
            return 'approve';
        },
    });
    t.like(await call(previewClient.client, 'read', { path: 'Notes/b.md' }), { success: true });
    const previewChanged = await call(previewClient.client, 'write', { path: 'Notes/b.md', mode: 'replace', content: 'nowe' });
    t.true(previewChanged.isError);
    t.is(previewChanged.error, message('Notes/b.md'));
    t.is(duringPreview.files.get('Notes/b.md'), 'zmiana w podgladzie');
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

    // Własne append/prepend/patch po pełnym odczycie nie unieważniają wiedzy agenta.
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'patch', old_text: 'trzecia', new_text: 'czwarta' }), { success: true });
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'append', content: ' ogon' }), { success: true });
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'prepend', content: 'poczatek ' }), { success: true });
    t.like(await call(client, 'write', { path: 'Fresh.md', mode: 'replace', content: 'piąta' }), { success: true });
    t.is(files.get('Fresh.md'), 'piąta');
});

test.serial('a full read, then a re-read of only the first page keeps the note fully read for the same version', async t => {
    const text = '0123456789abcdefghij';
    const { app, files } = makeApp({ 'Notes/a.md': text });
    const { client } = makeClient(app);
    const first = await call(client, 'read', { path: 'Notes/a.md', offset: 0, limit: 8 });
    const second = await call(client, 'read', { path: 'Notes/a.md', offset: 8, limit: 8, source_version: first.source_version });
    t.like(await call(client, 'read', { path: 'Notes/a.md', offset: 16, limit: 8, source_version: first.source_version }), { success: true, has_more: false });
    const again = await call(client, 'read', { path: 'Notes/a.md', offset: 0, limit: 4, source_version: first.source_version });
    t.like(again, { success: true, offset: 0, has_more: true });
    t.like(second, { success: true });
    t.like(await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' }), { success: true });
    t.is(files.get('Notes/a.md'), 'nowe');
});

test.serial('pages in any order and in parallel make a complete read when they cover the file', async t => {
    const text = '0123456789abcdefghij';
    const { app, files } = makeApp({ 'Notes/a.md': text });
    const { client } = makeClient(app);
    const first = await call(client, 'read', { path: 'Notes/a.md', offset: 0, limit: 8 });
    t.like(first, { success: true, has_more: true, source_version: first.source_version });
    // Kolejność odwrotna: ostatni fragment, potem środek.
    await call(client, 'read', { path: 'Notes/a.md', offset: 12, limit: 8, source_version: first.source_version });
    await call(client, 'read', { path: 'Notes/a.md', offset: 8, limit: 4, source_version: first.source_version });
    t.like(await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'po kolei' }), { success: true });
    t.is(files.get('Notes/a.md'), 'po kolei');

    // Równoległe strony z różnymi opóźnieniami.
    const parallel = makeApp({ 'Notes/b.md': text });
    const { client: parallelClient } = makeClient(parallel.app);
    const vault = (parallel.app as unknown as { vault: { cachedRead: (entry: { path: string }) => Promise<string> } }).vault;
    const originalCached = vault.cachedRead.bind(vault);
    vault.cachedRead = async entry => {
        const content = await originalCached(entry);
        await new Promise(resolve => setTimeout(resolve, entry.path === 'Notes/b.md' ? 5 : 0));
        return content;
    };
    const head = await call(parallelClient, 'read', { path: 'Notes/b.md', offset: 0, limit: 4 });
    await Promise.all([
        call(parallelClient, 'read', { path: 'Notes/b.md', offset: 8, limit: 4, source_version: head.source_version }),
        call(parallelClient, 'read', { path: 'Notes/b.md', offset: 12, limit: 8, source_version: head.source_version }),
        call(parallelClient, 'read', { path: 'Notes/b.md', offset: 4, limit: 4, source_version: head.source_version }),
    ]);
    t.like(await call(parallelClient, 'write', { path: 'Notes/b.md', mode: 'replace', content: 'rownolegle' }), { success: true });
    t.is(parallel.files.get('Notes/b.md'), 'rownolegle');
});

test.serial('a conversation without sessionPath uses a stable substitute key for reads and own creates', async t => {
    const { app, files } = makeApp({ 'Notes/a.md': 'stare' });
    const { client } = makeClient(app);
    const noPath = { autonomy: 'edge', origin: { agentName: 'Tester' } } as ExecuteToolCallOptions;
    t.like(await call(client, 'read', { path: 'Notes/a.md' }, noPath), { success: true, content: 'stare' });
    t.like(await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' }, noPath), { success: true });
    t.is(files.get('Notes/a.md'), 'nowe');

    t.like(await call(client, 'write', { path: 'Own.md', mode: 'create', content: 'pierwsza' }, noPath), { success: true });
    t.like(await call(client, 'write', { path: 'Own.md', mode: 'replace', content: 'druga' }, noPath), { success: true });
    t.is(files.get('Own.md'), 'druga');
    t.like(await call(client, 'read', { path: 'Notes/a.md' }, { autonomy: 'edge' }), { success: true });
    t.like(await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'bez originu' }, { autonomy: 'edge' }), { success: true });
    t.is(files.get('Notes/a.md'), 'bez originu');
});

test.serial('an agent without the read tool keeps ordinary approvals instead of replace protection', async t => {
    const { app, files } = makeApp({ 'Notes/a.md': 'stare' });
    const noRead = makeClient(app, { withRead: false });
    const saved = await call(noRead.client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowe' });
    t.like(saved, { success: true, path: 'Notes/a.md' });
    t.is(files.get('Notes/a.md'), 'nowe');
    t.true(noRead.approvals.some(request => request.toolName === 'write' || request.type === 'vault.write'), 'zwykła zgoda nadal pyta');

    const { app: app2, files: files2 } = makeApp({ 'Notes/b.md': 'stare' });
    const disabledRead = makeClient(app2, { readAllowed: false });
    t.like(await call(disabledRead.client, 'write', { path: 'Notes/b.md', mode: 'replace', content: 'nowe' }), { success: true });
    t.is(files2.get('Notes/b.md'), 'nowe');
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

test.serial('a late read finishing after clearSession does not restore the read memory', async t => {
    const { app, files } = makeApp({ 'a.md': 'tresc' });
    const vault = (app as unknown as { vault: { cachedRead: (entry: { path: string }) => Promise<string> } }).vault;
    const originalCached = vault.cachedRead.bind(vault);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vault.cachedRead = async entry => { await gate; return originalCached(entry); };
    const { client } = makeClient(app);
    const readPromise = call(client, 'read', { path: 'a.md' });
    await new Promise(resolve => setTimeout(resolve, 0));
    client.sessionWriteConsent.clearSession(origin.sessionPath);
    release();
    t.like(await readPromise, { success: true, content: 'tresc' });
    const replaced = await call(client, 'write', { path: 'a.md', mode: 'replace', content: 'nowe' });
    t.true(replaced.isError, 'spóźniony zapis odczytu po clearSession nie wraca do pamięci');
    t.is(files.get('a.md'), 'tresc');
});

test('read memory keeps a bounded number of paths per conversation and evicts the oldest', t => {
    const memory = new ReadBeforeWriteMemory();
    for (let index = 0; index < MAX_READ_PATHS_PER_SESSION + 5; index++) {
        memory.recordFull('s', 'A', `p${index}.md`, `v${index}`);
    }
    t.false(memory.isFullyRead('s', 'A', 'p0.md', 'v0'), 'najstarsza ścieżka została wyrzucona');
    t.false(memory.isFullyRead('s', 'A', 'p4.md', 'v4'));
    t.true(memory.isFullyRead('s', 'A', 'p5.md', 'v5'), 'ścieżka w oknie sufitu zostaje');
    const newest = MAX_READ_PATHS_PER_SESSION + 4;
    t.true(memory.isFullyRead('s', 'A', `p${newest}.md`, `v${newest}`));
});

test('helper run reads disappear when the run ends and a late write from that run does not restore them', t => {
    const memory = new ReadBeforeWriteMemory();
    const token = memory.token('s', 'A', 'run-1');
    memory.recordFull('s', 'A', 'a.md', 'v1', 'run-1', token);
    memory.recordFull('s', 'A', 'main.md', 'vm');
    t.true(memory.isFullyRead('s', 'A', 'a.md', 'v1', 'run-1'));
    memory.clearRun('A', 'run-1');
    t.false(memory.isFullyRead('s', 'A', 'a.md', 'v1', 'run-1'));
    memory.recordFull('s', 'A', 'a.md', 'v2', 'run-1', token);
    t.is(memory.snapshot('s', 'A', 'a.md', 'run-1'), null, 'spóźniony zapis po końcu biegu ignorowany');
    t.true(memory.isFullyRead('s', 'A', 'main.md', 'vm'), 'pamięć prowadzącego zostaje');
});

test.serial('mode: "" means replace like missing mode, unknown non-empty mode fails', async t => {
    const { app, files } = makeApp({ 'Existing.md': 'stare' });
    const { client } = makeClient(app);

    // mode: "" na nowej notatce tworzy plik jak replace
    t.like(await call(client, 'write', { path: 'BlankMode.md', mode: '', content: 'utworzone' }), { success: true });
    t.is(files.get('BlankMode.md'), 'utworzone');

    // mode: "" na istniejącej nieprzeczytanej notatce podlega ochronie replace
    const refused = await call(client, 'write', { path: 'Existing.md', mode: '', content: 'nadpis' });
    t.true(refused.isError);
    t.is(refused.error, 'Mode "replace" overwrites the whole note, and you have not read all of it. Read it first, or change only a part with mode "patch" (old_text and new_text).');

    // nieznany niepusty tryb to błąd
    const unknown = await call(client, 'write', { path: 'BlankMode.md', mode: 'bogus', content: 'x' });
    t.true(unknown.isError);
    t.true(String(unknown.error).includes('bogus'));
});

test.serial('replace after own delete or move works; move transfers knowledge to the destination; absent file at call time is a new file', async t => {
    // 1. read -> delete -> write(replace) na tej samej ścieżce
    const delCase = makeApp({ 'Notes/a.md': 'stara treść' });
    const { client: delClient } = makeClient(delCase.app);
    t.like(await call(delClient, 'read', { path: 'Notes/a.md' }), { success: true });
    t.like(await call(delClient, 'delete', { path: 'Notes/a.md' }), { success: true });
    t.false(delCase.files.has('Notes/a.md'));
    t.like(await call(delClient, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowy plik' }), { success: true });
    t.is(delCase.files.get('Notes/a.md'), 'nowy plik');

    // Po własnym delete, jeśli ktoś inny wrzuci plik pod starą ścieżkę z TĄ SAMĄ treścią,
    // agent nie ma już wiedzy o starej ścieżce i musi go przeczytać.
    const delExternal = makeApp({ 'Notes/a.md': 'stara treść' });
    const { client: delExtClient } = makeClient(delExternal.app);
    t.like(await call(delExtClient, 'read', { path: 'Notes/a.md' }), { success: true });
    t.like(await call(delExtClient, 'delete', { path: 'Notes/a.md' }), { success: true });
    delExternal.files.set('Notes/a.md', 'stara treść');
    const delRefused = await call(delExtClient, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nadpis' });
    t.true(delRefused.isError, 'delete unieważniło wiedzę o starej ścieżce');

    // 2. read -> move(a -> b) -> write(replace) pod starą ścieżką (nowy plik) ORAZ pod nową ścieżką (przeniesiona wiedza)
    const moveCase = makeApp({ 'Notes/a.md': 'przeniesiona treść' });
    const { client: moveClient } = makeClient(moveCase.app);
    t.like(await call(moveClient, 'read', { path: 'Notes/a.md' }), { success: true });
    t.like(await call(moveClient, 'move', { from: 'Notes/a.md', to: 'Notes/b.md' }), { success: true });
    t.false(moveCase.files.has('Notes/a.md'));
    t.is(moveCase.files.get('Notes/b.md'), 'przeniesiona treść');
    t.like(await call(moveClient, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nowy pod starą' }), { success: true });
    t.is(moveCase.files.get('Notes/a.md'), 'nowy pod starą');
    t.like(await call(moveClient, 'write', { path: 'Notes/b.md', mode: 'replace', content: 'nadpis przeniesionej' }), { success: true });
    t.is(moveCase.files.get('Notes/b.md'), 'nadpis przeniesionej');

    // Po własnym move, jeśli ktoś wrzuci plik pod starą ścieżkę z dawną treścią, stara wiedza była unieważniona.
    const moveExternal = makeApp({ 'Notes/a.md': 'treść' });
    const { client: moveExtClient } = makeClient(moveExternal.app);
    t.like(await call(moveExtClient, 'read', { path: 'Notes/a.md' }), { success: true });
    t.like(await call(moveExtClient, 'move', { from: 'Notes/a.md', to: 'Notes/b.md' }), { success: true });
    moveExternal.files.set('Notes/a.md', 'treść');
    const moveRefused = await call(moveExtClient, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'nadpis' });
    t.true(moveRefused.isError, 'move unieważniło wiedzę o starej ścieżce');

    // 3. Brak pliku w chwili polecenia (np. usunięty na zewnątrz po odczycie) = nowy plik
    const extRemoved = makeApp({ 'Notes/gone.md': 'kiedyś było' });
    const { client: extRemovedClient } = makeClient(extRemoved.app);
    t.like(await call(extRemovedClient, 'read', { path: 'Notes/gone.md' }), { success: true });
    extRemoved.files.delete('Notes/gone.md');
    t.like(await call(extRemovedClient, 'write', { path: 'Notes/gone.md', mode: 'replace', content: 'odtworzone' }), { success: true });
    t.is(extRemoved.files.get('Notes/gone.md'), 'odtworzone');
});

test.serial('an agent without read skips read-before-replace recheck even after an earlier write and external edit', async t => {
    for (const options of [{ withRead: false }, { readAllowed: false }]) {
        const { app, files } = makeApp({});
        const { client } = makeClient(app, options);

        // Własny zapis trafia do pamięci, po czym plik zmienia się z zewnątrz.
        t.like(await call(client, 'write', { path: 'Notes/a.md', mode: 'create', content: 'v1' }, { autonomy: 'yolo', origin }), { success: true });
        files.set('Notes/a.md', 'v2 z zewnątrz');

        // Bez zgody (yolo) agent bez read nie wpada w powtórną kontrolę wersji z readBeforeWrite.
        t.like(await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'v3' }, { autonomy: 'yolo', origin }), { success: true });
        t.is(files.get('Notes/a.md'), 'v3');

        // Również przy zwykłym oknie zgody (edge), gdy plik nie zmienił się W TRAKCIE pytania.
        files.set('Notes/a.md', 'v4 z zewnątrz');
        t.like(await call(client, 'write', { path: 'Notes/a.md', mode: 'replace', content: 'v5' }, { autonomy: 'edge', origin }), { success: true });
        t.is(files.get('Notes/a.md'), 'v5');
    }
});

test.serial('a file created, filled, edited or deleted during approval or diff is refused for every agent', async t => {
    const expectedError = (path: string) =>
        `The note "${path}" changed while waiting for approval. Nothing was written. Read it again before replacing it.`;

    for (const agentOptions of [{ withRead: true }, { withRead: false }]) {
        const label = agentOptions.withRead ? 'withRead' : 'withoutRead';

        // 1a. Pliku nie było w chwili ApprovalModal; w trakcie pytania ktoś utworzył plik z treścią.
        const absentApproval = makeApp({});
        const absentApprovalClient = makeClient(absentApproval.app, agentOptions);
        const absentApprovalPlugin = (absentApprovalClient.client as unknown as {
            plugin: { approvalManager: { requestApproval: () => Promise<{ result: string; rememberForSession?: boolean }> } };
        }).plugin;
        absentApprovalPlugin.approvalManager.requestApproval = async () => {
            absentApproval.files.set('New.md', 'utworzone w trakcie pytania');
            return { result: 'approve' };
        };
        const res1a = await call(absentApprovalClient.client, 'write', { path: 'New.md', mode: 'replace', content: 'agent' });
        t.true(res1a.isError, `${label}: absent -> created during approval`);
        t.is(res1a.error, expectedError('New.md'));
        t.is(absentApproval.files.get('New.md'), 'utworzone w trakcie pytania');

        // 1b. Pliku nie było w chwili DiffModal; w trakcie podglądu ktoś utworzył pusty plik.
        const absentDiff = makeApp({});
        const absentDiffClient = makeClient(absentDiff.app, agentOptions);
        (absentDiffClient.client as unknown as {
            diffModalFactory: () => { waitForApproval: () => Promise<string> };
        }).diffModalFactory = () => ({
            waitForApproval: async () => {
                absentDiff.files.set('NewEmpty.md', '');
                return 'approve';
            },
        });
        const res1b = await call(absentDiffClient.client, 'write', { path: 'NewEmpty.md', mode: 'replace', content: 'agent' });
        t.true(res1b.isError, `${label}: absent -> empty during diff`);
        t.is(res1b.error, expectedError('NewEmpty.md'));
        t.is(absentDiff.files.get('NewEmpty.md'), '');

        // 2a. Plik był pusty w chwili ApprovalModal; w trakcie pytania ktoś dopisał treść.
        const emptyApproval = makeApp({ 'Empty.md': '' });
        const emptyApprovalClient = makeClient(emptyApproval.app, agentOptions);
        const emptyApprovalPlugin = (emptyApprovalClient.client as unknown as {
            plugin: { approvalManager: { requestApproval: () => Promise<{ result: string; rememberForSession?: boolean }> } };
        }).plugin;
        emptyApprovalPlugin.approvalManager.requestApproval = async () => {
            emptyApproval.files.set('Empty.md', 'dopisane w trakcie pytania');
            return { result: 'approve', rememberForSession: true };
        };
        const res2a = await call(emptyApprovalClient.client, 'write', { path: 'Empty.md', mode: 'replace', content: 'agent' });
        t.true(res2a.isError, `${label}: empty -> filled during approval`);
        t.is(res2a.error, expectedError('Empty.md'));
        t.is(emptyApproval.files.get('Empty.md'), 'dopisane w trakcie pytania');

        // 2b. Plik był pusty w chwili DiffModal; w trakcie podglądu ktoś go usunął.
        const emptyDiff = makeApp({ 'EmptyDel.md': '' });
        const emptyDiffClient = makeClient(emptyDiff.app, agentOptions);
        (emptyDiffClient.client as unknown as {
            diffModalFactory: () => { waitForApproval: () => Promise<string> };
        }).diffModalFactory = () => ({
            waitForApproval: async () => {
                emptyDiff.files.delete('EmptyDel.md');
                return 'approve';
            },
        });
        const res2b = await call(emptyDiffClient.client, 'write', { path: 'EmptyDel.md', mode: 'replace', content: 'agent' });
        t.true(res2b.isError, `${label}: empty -> deleted during diff`);
        t.is(res2b.error, expectedError('EmptyDel.md'));
        t.false(emptyDiff.files.has('EmptyDel.md'));

        // 3. Plik miał treść, agent bez read (albo z read po odczycie); w trakcie ApprovalModal z rememberForSession ktoś zmienił treść.
        const filledApproval = makeApp({ 'Filled.md': 'wersja 1' });
        const filledApprovalClient = makeClient(filledApproval.app, agentOptions);
        if (agentOptions.withRead) {
            t.like(await call(filledApprovalClient.client, 'read', { path: 'Filled.md' }), { success: true });
        }
        const filledApprovalPlugin = (filledApprovalClient.client as unknown as {
            plugin: { approvalManager: { requestApproval: () => Promise<{ result: string; rememberForSession?: boolean }> } };
        }).plugin;
        filledApprovalPlugin.approvalManager.requestApproval = async () => {
            filledApproval.files.set('Filled.md', 'wersja 2 z zewnątrz');
            return { result: 'approve', rememberForSession: true };
        };
        const res3 = await call(filledApprovalClient.client, 'write', { path: 'Filled.md', mode: 'replace', content: 'agent' });
        t.true(res3.isError, `${label}: version -> changed during approval`);
        t.is(res3.error, expectedError('Filled.md'));
        t.is(filledApproval.files.get('Filled.md'), 'wersja 2 z zewnątrz');
    }
});

/** Podgląd różnic, w trakcie którego ktoś z zewnątrz zmienia notatkę (raz). */
function changeDuringDiff(client: MCPClient, change: () => void): void {
    let done = false;
    (client as unknown as { diffModalFactory: () => { waitForApproval: () => Promise<string> } }).diffModalFactory = () => ({
        waitForApproval: async () => {
            if (!done) { done = true; change(); }
            return 'approve';
        },
    });
}

test.serial('several approved patches to one note in a single turn are all saved', async t => {
    for (const autonomy of ['edge', 'all'] as const) {
        for (const count of [2, 3, 5]) {
            const words = ['raz', 'dwa', 'trzy', 'cztery', 'pięć'].slice(0, count);
            const { app, files } = makeApp({ 'Lista.md': words.join('/') });
            const { client } = makeClient(app);
            const results = await Promise.all(words.map(word =>
                call(client, 'write', { path: 'Lista.md', mode: 'patch', old_text: word, new_text: word.toUpperCase() }, { autonomy, origin })));
            t.deepEqual(results.map(result => result.error), words.map(() => undefined));
            t.is(files.get('Lista.md'), words.map(word => word.toUpperCase()).join('/'));
        }
    }
});

test.serial('an approved patch mixed with own append and prepend in one turn is saved', async t => {
    const { app, files } = makeApp({ 'Lista.md': 'raz/dwa' });
    const { client } = makeClient(app);
    const results = await Promise.all([
        call(client, 'write', { path: 'Lista.md', mode: 'patch', old_text: 'raz', new_text: 'RAZ' }),
        call(client, 'write', { path: 'Lista.md', mode: 'append', content: 'koniec' }),
        call(client, 'write', { path: 'Lista.md', mode: 'prepend', content: 'start' }),
        call(client, 'write', { path: 'Lista.md', mode: 'patch', old_text: 'dwa', new_text: 'DWA' }),
    ]);
    t.deepEqual(results.map(result => result.error), [undefined, undefined, undefined, undefined]);
    t.is(files.get('Lista.md'), 'startRAZ/DWAkoniec');
});

test.serial('a patch is refused when someone else changed the note while the user was looking at the diff', async t => {
    const cases = [
        { before: 'budzet: 100', patch: ['100', '200'], foreign: 'budzet: 1005' },
        { before: 'budzet: 100', patch: ['100', '1000'], foreign: 'budzet: 1000' },
        { before: '# Dzis\n- mleko\n# Jutro\n', patch: ['- mleko', '- [x] mleko'], foreign: '# Dzis\n# Jutro\n- mleko\n' },
    ];
    for (const autonomy of ['edge', 'all'] as const) {
        for (const { before, patch, foreign } of cases) {
            const { app, files } = makeApp({ 'Plan.md': before });
            const { client } = makeClient(app);
            changeDuringDiff(client, () => files.set('Plan.md', foreign));
            const result = await call(client, 'write',
                { path: 'Plan.md', mode: 'patch', old_text: patch[0], new_text: patch[1] }, { autonomy, origin });
            t.is(result.error, 'The note "Plan.md" changed while waiting for approval. Nothing was written. Read it again before replacing it.');
            t.is(files.get('Plan.md'), foreign);
        }
    }
});

test.serial('a foreign change between two own patches of one turn refuses both and keeps the foreign text', async t => {
    const { app, files } = makeApp({ 'Plan.md': 'raz/dwa' });
    const { client } = makeClient(app);
    changeDuringDiff(client, () => files.set('Plan.md', 'raz/dwa/cudze'));
    const results = await Promise.all([
        call(client, 'write', { path: 'Plan.md', mode: 'patch', old_text: 'raz', new_text: 'RAZ' }),
        call(client, 'write', { path: 'Plan.md', mode: 'patch', old_text: 'dwa', new_text: 'DWA' }),
    ]);
    t.true(results[0].isError);
    t.regex(files.get('Plan.md')!, /^raz\/(dwa|DWA)\/cudze$/);
});

test.serial('every diff the user approves is exactly what ends up in the note, also for repeated patches and remembered approvals', async t => {
    for (const autonomy of ['edge', 'all'] as const) {
        const { app, files } = makeApp({ 'Plan.md': 'budzet: 100' });
        const { client } = makeClient(app);
        const previews: Array<{ oldContent: string; newContent: string; onDisk: string }> = [];
        (client as unknown as { diffModalFactory: (app: unknown, diff: { oldContent: string; newContent: string }) => { waitForApproval: () => Promise<string> } })
            .diffModalFactory = (_app, { oldContent, newContent }) => ({
                waitForApproval: async () => {
                    previews.push({ oldContent, newContent, onDisk: files.get('Plan.md')! });
                    return 'approve';
                },
            });
        const patch = { path: 'Plan.md', mode: 'patch', old_text: '100', new_text: '1000' };
        await Promise.all([
            call(client, 'write', patch, { autonomy, origin }),
            call(client, 'write', patch, { autonomy, origin }),
        ]);
        t.deepEqual(previews.map(preview => preview.oldContent), previews.map(preview => preview.onDisk));
        t.deepEqual(previews.map(preview => preview.newContent), ['budzet: 1000', 'budzet: 10000']);
        t.is(files.get('Plan.md'), 'budzet: 10000');
    }
});

test.serial('a foreign change that repeats an earlier own result is still foreign', async t => {
    const { app, files } = makeApp({ 'Plan.md': 'budzet: 100' });
    const { client } = makeClient(app);
    const patch = { path: 'Plan.md', mode: 'patch', old_text: '100', new_text: '1000' };
    t.is((await call(client, 'write', patch)).error, undefined);
    files.set('Plan.md', 'budzet: 100');
    changeDuringDiff(client, () => files.set('Plan.md', 'budzet: 1000'));
    t.true((await call(client, 'write', patch)).isError);
    t.is(files.get('Plan.md'), 'budzet: 1000');
});

test.serial('a failed or refused write lets the next write to the same note go on', async t => {
    const { app, files } = makeApp({ 'Lista.md': 'raz/dwa' });
    const { client } = makeClient(app);
    const results = await Promise.all([
        call(client, 'write', { path: 'Lista.md', mode: 'patch', old_text: 'nie ma', new_text: 'X' }),
        call(client, 'write', { path: 'Lista.md', mode: 'patch', old_text: 'dwa', new_text: 'DWA' }),
    ]);
    t.deepEqual(results.map(result => result.isError === true), [true, false]);
    t.is(files.get('Lista.md'), 'raz/DWA');
    t.is(client._consentQueues.size, 0);
});

test.serial('parallel patches are saved in a conversation that has no session file yet', async t => {
    const { app, files } = makeApp({ 'Lista.md': 'raz/dwa' });
    const { client } = makeClient(app);
    const results = await Promise.all(['raz', 'dwa'].map(word => call(client, 'write',
        { path: 'Lista.md', mode: 'patch', old_text: word, new_text: word.toUpperCase() }, { autonomy: 'edge' })));
    t.deepEqual(results.map(result => result.error), [undefined, undefined]);
    t.is(files.get('Lista.md'), 'RAZ/DWA');
});

test.serial('after Stop the writes waiting in the queue ask nothing and save nothing', async t => {
    const { app, files } = makeApp({ 'Lista.md': 'raz/dwa/trzy' });
    const { client } = makeClient(app);
    let stopped = false;
    let questions = 0;
    (client as unknown as { plugin: { approvalManager: { requestApproval: () => Promise<{ result: string }> } } })
        .plugin.approvalManager.requestApproval = async () => {
            questions += 1;
            stopped = true;
            return { result: 'approve' };
        };
    await Promise.all(['raz', 'dwa', 'trzy'].map(word => call(client, 'write',
        { path: 'Lista.md', mode: 'patch', old_text: word, new_text: word.toUpperCase() },
        { autonomy: 'edge', origin, shouldAbort: () => stopped })));
    t.is(questions, 1);
    t.is(files.get('Lista.md'), 'raz/dwa/trzy');
});
