import * as fs from 'node:fs';
import { seedReceipts, traceStorage } from './testUtils/draftGCFixture.js';
import { syntheticVaultIndex } from './testUtils/syntheticVaultIndex.js';
import { AgentMemory, SessionEpochPersistenceError } from '../memory/index.js';
import { freezeTurnOwner } from '../chat/chat/turnOwner.js';
import { getLocale, setInstructionLanguage, setLocale } from '../../core/i18n/index.js';
import { buildSubTaskResultDelivery } from '../chat/chat/subTaskResultDelivery.js';
import { initializeVaultDrafts, mobileDraftPorts, desktopDraftPorts, createDraftReviewHost } from './index.js';
import { MemoryAdapter } from '../vault-drafts/testUtils/MemoryAdapter.js';
import test from 'ava';
import type { ExecutionContext } from 'ava';
import { createHash } from 'node:crypto';
import { DraftStore, DraftPersistence, DraftView, parseDraftId, parseVaultPath } from '../vault-drafts/index.js';
import type { DraftStorageIO, DraftViewIO, VaultStat } from '../vault-drafts/index.js';
import { ArtifactStore, parseArtifact } from '../artifacts/index.js';
import { SubAgentRunner, SubRunDrafts, SubTaskRegistry, SubTaskNotifier } from '../sub-agents/index.js';
import type { SubTask, SubRunResult } from '../sub-agents/index.js';
import { KomunikatorManager } from '../komunikator/KomunikatorManager.js';
import { __test__ as modelsTest } from '../models/index.js';
import { QuestionTestClock } from '../sub-agents/testUtils/questionTestClock.js';
import { MCPClient } from './MCPClient.js';
import type { DiffApprovalOptions } from './MCPClient.js';
import { ToolRegistry } from './ToolRegistry.js';
import { createWriteTool } from './WriteTool.js';
import { createListTool } from './ListTool.js';
import { createReadTool } from './ReadTool.js';
import { createDeleteTool } from './DeleteTool.js';
import { createCreateFolderTool } from './CreateFolderTool.js';
import { createArtifactCreateTool } from './built-in-servers/artifacts/ArtifactCreateTool.js';
import { createArtifactUpdateTool } from './built-in-servers/artifacts/ArtifactUpdateTool.js';
import { createGenerateImageTool } from './GenerateImageTool.js';
import { createAddTextToImageTool } from './AddTextToImageTool.js';
import { createMemorySaveTool } from './MemorySaveTool.js';
import { createTodoTool } from './built-in-servers/artifacts/TodoTool.js';
import { createKomunikatorTools } from './KomunikatorTools.js';
import { createDelegateTool, createSubAgentTool, stopAllDelegations, __test__ } from './DelegateTool.js';

setInstructionLanguage('interface');


const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function storage(): DraftStorageIO {
    const files = new Map<string, Uint8Array>();
    return {
        list: async path => [...new Set([...files.keys()].filter(key => key.startsWith(`${path}/`)).map(key => key.slice(path.length + 1).split('/')[0]))],
        read: async path => { const bytes = files.get(path); if (!bytes) throw new Error('missing'); return bytes.slice(); },
        writeBlob: async (path, bytes) => { files.set(path, bytes.slice()); },
        publish: async (path, bytes, allowed) => { if (!allowed()) return 'cancelled'; files.set(path, bytes.slice()); return 'published'; },
    };
}
async function fixture(initial: Record<string, string> = { 'a.md': 'Baza' }, adapter?: MemoryAdapter) {
    const files = adapter?.files ?? new Map<string, Uint8Array>();
    for (const [path, text] of Object.entries(initial)) files.set(path, encode(text));
    const folders = adapter?.folders ?? new Set<string>();
    const io: DraftViewIO = {
        async stat(path): Promise<VaultStat> {
            const bytes = files.get(path);
            return bytes ? { kind: 'file', bytes: bytes.length, mtime: adapter ? 1 : 7 }
                : folders.has(path) || [...files.keys()].some(key => key.startsWith(`${path}/`)) ? { kind: 'folder' } : { kind: 'missing' };
        },
        async read(path) { const bytes = files.get(path); if (!bytes) throw new Error('ENOENT'); return bytes.slice(); },
        async list(path) {
            const prefix = path ? `${path}/` : '', children = new Set<string>(), dirs = new Set<string>();
            for (const name of [...files.keys(), ...folders]) if (name.startsWith(prefix)) {
                const rest = name.slice(prefix.length), slash = rest.indexOf('/');
                if (slash >= 0) dirs.add(prefix + rest.slice(0, slash));
                else if (folders.has(name)) dirs.add(name); else children.add(name);
            }
            return { files: [...children], folders: [...dirs] };
        },
    };
    const entry = (path: string) => ({ path, stat: { mtime: adapter ? 1 : 7 }, name: path.split('/').pop()!, basename: path.split('/').pop()!.replace(/\.md$/, ''), extension: path.split('.').pop()! });
    const read = async (file: { path: string }) => decode(await io.read(parseVaultPath(file.path)));
    const app = {
        vault: {
            getFileByPath: (path: string) => files.has(path) ? entry(path) : null,
            ...syntheticVaultIndex(files, folders, adapter ? 1 : 7),
            read, cachedRead: read,
            create: async (path: string, text: string) => { files.set(path, encode(text)); return entry(path); },
            createFolder: async (path: string) => { folders.add(path); },
            process: async (file: { path: string }, fn: (text: string) => string | null) => {
                const old = await read(file), next = fn(old); if (next !== null) files.set(file.path, encode(next)); return next ?? old;
            },
            adapter: {
                write: async (path: string, text: string) => { files.set(path, encode(text)); },
                remove: async (path: string) => { files.delete(path); },
                mkdir: async (path: string) => { folders.add(path); },
                read: (path: string) => read({ path }), list: async (path: string) => { const listed = await io.list(path === '/' ? '' : path); return { files: [...listed.files], folders: [...listed.folders] }; },
                exists: async (path: string) => (await io.stat(parseVaultPath(path))).kind !== 'missing',
                ...(adapter ?? {}),
                ...(adapter ? { list: async (path: string) => {
                    if (path !== '' && path !== '/') return adapter.list(path);
                    adapter.calls.push({ operation: 'list', path: '' });
                    const listed = await io.list('');
                    return { files: [...listed.files], folders: [...listed.folders] };
                } } : {}),
            },
        },
        metadataCache: { getFileCache: (file: { path: string }) => {
            const text = decode(files.get(file.path) ?? new Uint8Array());
            return { frontmatter: parseArtifact(text).frontmatter };
        } },
        fileManager: {
            processFrontMatter: async () => { throw new Error('Live frontmatter mutation forbidden in this fixture'); },
            renameFile: async () => { throw new Error('Live rename forbidden'); },
            trashFile: async (file: { path: string }) => { files.delete(file.path); },
        },
    };
    const disk = storage();
    const persistence = new DraftPersistence(disk, { sha256: async bytes => createHash('sha256').update(bytes).digest('hex') });
    const store = new DraftStore(persistence, io, { now: () => 100 });
    const artifactStore = new ArtifactStore({ app, getArtifactsFolder: () => 'Artifacts', now: () => new Date('2026-11-07T12:00:00Z'),
        typeLoader: { getType: () => ({ name: 'plan', statusy: ['draft', 'closed'], pola: { cel: {} }, template: '## Cel\n{{cel}}\n' }) } });
    const plugin = { app, artifactStore, agentManager: { getActiveAgent: () => ({ name: 'Tester' }), getAgent: () => ({ name: 'Tester' }) } };
    return { files, folders, io, app, plugin, persistence, store, disk };
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
class Mailbox<T> {
    private values: T[] = [];
    private readers: Array<(value: T) => void> = [];
    push(value: T) { const read = this.readers.shift(); if (read) read(value); else this.values.push(value); }
    next(): Promise<T> { return this.values.length ? Promise.resolve(this.values.shift()!) : new Promise(resolve => this.readers.push(resolve)); }
}
type Payload = { messages: Array<{ role: string; content: string }>; tools: Array<{ function: { name: string } }> };
type Request = { payload: Payload; done(text: string): void; call(name: string, args: object): void; fail(): void };
const origin = { agentName: 'Tester', sessionPath: 'session.md', sessionEpoch: 'a'.repeat(32) };
async function runtime(t: ExecutionContext, activate: boolean | 'mobile' | 'desktop' = false, initial?: Record<string, string>, receipts = 0) {
    const mobile = activate === 'mobile';
    const desktop = activate === 'desktop';
    const adapter = mobile || desktop ? new MemoryAdapter() : undefined;
    const f = await fixture(initial ?? { 'a.md': 'Baza', 'b.md': 'Baza-B', 'source.png': 'IMG' }, adapter);
    if (desktop) {
        const root = fs.mkdtempSync(`${process.cwd()}/.f2g-runtime-`);
        Object.assign(f.app.vault.adapter, { getBasePath: () => root });
        const descriptor = Object.getOwnPropertyDescriptor(window, 'require');
        Object.defineProperty(window, 'require', { configurable: true, value: (id: string) => id === 'fs' ? fs : undefined });
        t.teardown(() => {
            if (descriptor) Object.defineProperty(window, 'require', descriptor); else Reflect.deleteProperty(window, 'require');
            fs.rmSync(root, { recursive: true, force: true });
        });
    }
    const registry = new SubTaskRegistry();
    const tools = new ToolRegistry();
    for (const tool of [createWriteTool(), createReadTool(), createListTool(), createDeleteTool(), createCreateFolderTool(f.app as never),
        createArtifactCreateTool(), createArtifactUpdateTool(), createGenerateImageTool(), createAddTextToImageTool(),
        createMemorySaveTool(), createTodoTool(), ...createKomunikatorTools()]) tools.registerTool(tool);
    const agent = { name: 'Tester', admin_access: false, permissions: { memory: true, guidance_mode: false }, mcp_servers: ['*'], activeSubAgents: [{ name: 'child' }] };
    const memory = { agentName: 'Tester', activeSessionPath: 'session.md', basePath: '.pkm-assistant/agents/tester',
        paths: { brain: '.pkm-assistant/agents/tester/brain.md', brainNotes: '.pkm-assistant/agents/tester/brain' }, vault: f.app.vault,
        appendSessionEvent: async (_path: string, event: unknown) => { journal.push(event); return 'saved'; } };
    const journal: unknown[] = [];
    const config = { name: 'child', description: 'child', role: 'worker', model: 'openai/model', tools: ['write', 'read', 'list'], prompt: 'METHOD', scope: null, max_iterations: 25, min_iterations: 1, max_tool_result_length: 15000, enabled: true };
    const manager = new KomunikatorManager(f.app.vault, null, { now: () => 42 });
    let approvals = 0;
    const permissions: string[] = [];
    const plugin = { ...f.plugin, subTaskRegistry: registry, toolRegistry: tools,
        agentManager: { ...f.plugin.agentManager, getAgent: () => agent, getActiveAgent: () => agent,
            getAgentMemory: () => memory, resolveSubAgentConfig: () => config, komunikatorManager: manager,
            findKomunikatorAgent: (name: string) => ({ name }), listKomunikatorAgents: () => [agent, { name: 'Other' }] },
        permissionSystem: { checkPermission: (_agent: unknown, action: string, target?: string | null) => {
            permissions.push(`${action}:${target ?? ''}`); return { allowed: true, requiresApproval: true, reason: 'fixture' };
        }, requiresApproval: () => true },
        approvalManager: { requestApproval: async () => { approvals++; return { result: 'approve' }; } },
        env: { settings: { pkmAssistant: { imageGen: { platform: 'openai', openai_model: 'gpt-image-2.6-flare', saveFolder: 'Images' },
            limits: { subagent_stall_timeout_ms: 0, model_synthesis_timeout_ms: 0, subagent_final_grace_ms: 0 },
            chat: { platform: 'openai', models: { openai: 'model' }, apiKeys: { openai: 'fixture-key' } } } },
            config: { chat: { providers: { openai: { info: { id: 'openai' } } }, http: { send: async () => ({ status: 200, headers: {}, text: '', json: () => ({}) }) }, transport: { open: async () => ({ status: 200, headers: {}, body: '' }) } } } },
    };
    const previews: DiffApprovalOptions[] = [];
    const client = new MCPClient(f.app as never, plugin, tools, mobile ? {
        diffModalFactory: (_app, options) => {
            previews.push(options);
            return { waitForApproval: async () => 'approve' };
        },
    } : undefined);
    const fullPlugin = Object.assign(plugin, { mcpClient: client });
    const ports = mobile ? mobileDraftPorts(f.app as never) : desktop ? desktopDraftPorts(f.app as never) : undefined;
    if (ports && receipts) await seedReceipts(ports, receipts);
    const storageCalls: string[] = [];
    const boot = ports ? await initializeVaultDrafts({ ...ports, storage: traceStorage(ports.storage, storageCalls), registry })
        : activate ? await initializeVaultDrafts({ storage: f.disk, registry,
        vault: { ...createDraftReviewHost(f.app as never), ...f.io },
        hasher: { sha256: async bytes => createHash('sha256').update(bytes).digest('hex') },
    }) : undefined;
    if (boot) { f.store = boot.store; f.persistence = boot.persistence; tools.registerTool(boot.tool); }
    t.teardown(() => boot?.dispose());
    let sequence = 0;
    const drafts = boot?.drafts ?? new SubRunDrafts(f.store, f.persistence, f.io, () => parseDraftId(`run-draft-${++sequence}`));
    const runner = new SubAgentRunner({ app: f.app, plugin: fullPlugin, toolRegistry: tools, drafts, isMobile: mobile });
    const requests = new Mailbox<Request>();
    class Model {
        providerId = 'openai'; modelId = 'model';
        stream(payload: Payload, handlers: { done(value: unknown): void; error(error: Error): void }) {
            const done = (message: unknown) => handlers.done({ choices: [{ message }] });
            requests.push({ payload: structuredClone(payload), done: text => done({ role: 'assistant', content: text }),
                call: (name, args) => done({ role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }),
                fail: () => handlers.error(new Error('Controlled failure')) });
        }
        stopStream() { /* Provider can return late. */ }
    }
    const run = (names = ['write', 'read'], options: Parameters<typeof runner.runTask>[4] = {}) =>
        runner.runTask('TASK', agent, { ...config, tools: names }, new Model() as never, { origin, autonomy: 'yolo', ...options });
    const ownView = (result: SubRunResult) => {
        if (!result.draft) throw new Error('Missing draft reference');
        return new DraftView(f.store, f.persistence, f.io, result.draft.draftId);
    };
    const restored = async () => { const store = new DraftStore(f.persistence, f.io, { now: () => 200 }); await store.restore(); return store; };
    t.teardown(() => { registry.stopAll(); registry.dispose(); });
    return { ...f, boot, adapter, storageCalls, previews, registry, tools, plugin: fullPlugin, runner, client, drafts, run, ownView, restored, requests, Model,
        agent, config, memory, journal, permissions, approvals: () => approvals };
}
function lastTool(request: Request): Record<string, unknown> {
    const message = request.payload.messages.filter(message => message.role === 'tool').at(-1);
    if (!message) throw new Error('No tool result');
    return JSON.parse(message.content);
}

for (const family of ['write', 'delete', 'create_folder', 'artifact', 'generate_image', 'add_text_to_image'] as const)
test.serial(`P3 runner isolates writer family ${family} and checks the draft effect`, async t => {
    const f = await runtime(t);
    // External rendering/provider boundaries only; real tool, MCP, host, store and runner run below.
    const obsidian = await import('obsidian') as unknown as { setHarnessRequestUrlRoutes(routes: unknown[]): void; clearHarnessRequestUrlRoutes(): void };
    obsidian.setHarnessRequestUrlRoutes([{ match: 'https://api.openai.com/v1/images/generations', handler: () => ({ json: { data: [{ b64_json: 'AQID', revised_prompt: 'fixture' }] } }) }]);
    t.teardown(() => obsidian.clearHarnessRequestUrlRoutes());
    const bitmap = globalThis.createImageBitmap, canvas = globalThis.OffscreenCanvas;
    const imageInputs: number[][] = [];
    globalThis.createImageBitmap = (async (blob: Blob) => { imageInputs.push([...new Uint8Array(await blob.arrayBuffer())]); return { width: 20, height: 20, close() {} }; }) as never;
    globalThis.OffscreenCanvas = class {
        getContext() { return { drawImage() {}, measureText: () => ({ width: 5 }), fillText() {} }; }
        async convertToBlob() { return new Blob([new Uint8Array([9, 8, 7])]); }
    } as never;
    t.teardown(() => { globalThis.createImageBitmap = bitmap; globalThis.OffscreenCanvas = canvas; });
    const names = family === 'artifact' ? ['artifact_create', 'artifact_update'] : family === 'add_text_to_image' ? ['write', family] : [family];
    const run = f.run(names, { autonomy: 'all' });
    const request = await f.requests.next();
    const args = family === 'write' ? { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Gotowe' }
        : family === 'delete' ? { path: 'a.md' }
        : family === 'create_folder' ? { path: 'NewFolder' }
        : family === 'artifact' ? { typ: 'plan', tytul: 'Plan', pola: { cel: 'Pierwszy' } }
        : family === 'generate_image' ? { prompt: 'fixture' }
        : { path: 'source.png', output_path: 'output.png', text: 'Hi' };
    if (family === 'add_text_to_image') {
        request.call('write', { path: 'source.png', mode: 'patch', old_text: 'IMG', new_text: 'COPY' });
        const copied = await f.requests.next(); t.like(lastTool(copied), { success: true, path: 'source.png' });
        copied.call('add_text_to_image', args);
    } else request.call(names[0], args);
    let next = await f.requests.next();
    let result = lastTool(next);
    if (family === 'artifact') t.is(result.type, 'artifact');
    else t.is(result.success, true, JSON.stringify(result));
    t.deepEqual(result.vault_effect, { kind: 'draft', draftId: 'run-draft-1' });
    if (family === 'artifact') {
        next.call('artifact_update', { id: result.id, ops: [{ op: 'set_field', key: 'cel', value: 'Gotowe' }] });
        next = await f.requests.next(); result = lastTool(next);
        t.like(result, { type: 'artifact_update', applied: 1, errors: [] });
    }
    next.done('Prepared');
    const outcome = await run, view = f.ownView(outcome);
    t.is(outcome.result, 'Prepared');
    t.deepEqual(f.store.snapshot(view.draftId!).phase, { kind: 'sealed', reason: 'finished' });
    t.is(decode(f.files.get('a.md')!), 'Baza');
    t.deepEqual([...f.files.keys()].sort(), ['a.md', 'b.md', 'source.png']);
    t.is(f.approvals(), family === 'generate_image' ? 1 : 0);
    t.deepEqual(outcome.outcome.effects.map(effect => [effect.tool, effect.location?.kind, effect.check]),
        names.map(name => [name, 'draft', 'matches']));
    switch (family) {
        case 'write': t.is(await view.read('a.md'), 'Gotowe'); break;
        case 'delete': t.deepEqual(await view.stat('a.md'), { kind: 'missing' }); break;
        case 'create_folder': t.deepEqual(await view.list(), { files: ['a.md', 'b.md', 'source.png'], folders: ['NewFolder'], ambiguous: [] }); break;
        case 'artifact': {
            const change = f.store.snapshot(view.draftId!).changes[0];
            t.is(parseArtifact(await view.read(change.path)).frontmatter.cel, 'Gotowe');
            t.true(f.permissions.some(target => target === `artifact.update:${change.path}`));
            break;
        }
        case 'generate_image': {
            const changes = f.store.snapshot(view.draftId!).changes;
            t.is(changes.length, 2);
            const image = changes.find(change => change.path.endsWith('.png'))!, note = changes.find(change => change.path.endsWith('.md'))!;
            t.deepEqual([...await view.readBinary(image.path)], [1, 2, 3]);
            t.true((await view.read(note.path)).includes(`![[${image.path.split('/').pop()}]]`));
            t.deepEqual(changes.map(change => change.source.callId), ['call-1', 'call-1']);
            break;
        }
        case 'add_text_to_image':
            t.deepEqual(imageInputs, [[67, 79, 80, 89]]);
            t.deepEqual([...f.files.get('source.png')!], [73, 77, 71]);
            t.deepEqual([...await view.readBinary('output.png')], [9, 8, 7]); break;
        default: { const exhaustive: never = family; throw new Error(exhaustive); }
    }
});

for (const [ambiguous, admin] of [[false, false], [true, false], [true, true]]) test.serial(`P3 A/B -> C receives sealed inputs; ambiguous=${ambiguous}; admin=${admin}`, async t => {
    const f = await runtime(t);
    f.agent.permissions.guidance_mode = true;
    f.agent.admin_access = admin;
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    const delegate = createDelegateTool(f.app, { drafts: f.drafts });
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    const finishes: string[] = [];
    f.registry.events.on('task:finished', raw => {
        const task = raw as SubTask; finishes.push(task.plan!.nodeId);
        if (task.result?.draft) t.is(f.store.snapshot(task.result.draft.draftId).phase.kind, 'sealed');
    });
    const receipt = await delegate.execute({ tasks: [
        { id: 'C', depends_on: ['A', 'B'], task: 'TASK C', aspect: 'child' },
        { id: 'A', task: 'TASK A', aspect: 'child' }, { id: 'B', task: 'TASK B', aspect: 'child' },
    ], _invocationAgentName: 'Tester', _invocationOrigin: origin }, f.app, f.plugin as never);
    t.like(receipt, { started: true });
    const a = await f.requests.next(), b = await f.requests.next();
    a.call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'A' }); const ar = await f.requests.next();
    t.like(lastTool(ar), { success: true, path: 'a.md' });
    b.call('write', { path: ambiguous ? 'a.md' : 'b.md', mode: 'patch', old_text: ambiguous ? 'Baza' : 'Baza-B', new_text: 'B' }); const br = await f.requests.next();
    t.like(lastTool(br), { success: true, path: ambiguous ? 'a.md' : 'b.md' });
    ar.done('Answer A'); br.done('Answer B');
    let c = await f.requests.next();
    if (ambiguous) {
        c.call('list', { recursive: true });
        c = await f.requests.next();
        t.is(lastTool(c).success, true);
        const entries = lastTool(c).files as Array<{ path: string }>;
        t.like(entries.find(entry => entry.path === 'a.md'), { path: 'a.md', status: 'ambiguous-input',
            sources: [{ draftId: 'run-draft-1', revision: 1 }, { draftId: 'run-draft-2', revision: 1 }] });
    }
    t.true(c.payload.messages.some(message => message.content.includes('TASK C')));
    c.call('read', { path: 'a.md', scope: 'vault' }); const cr = await f.requests.next();
    if (ambiguous) {
        const text = cr.payload.messages.filter(message => message.role === 'tool').at(-1)!.content;
        t.deepEqual(JSON.parse(text.slice(text.indexOf('{'))), { isError: true, code: 'ambiguous-input', path: 'a.md',
            sources: [{ draftId: 'run-draft-1', revision: 1 }, { draftId: 'run-draft-2', revision: 1 }],
            error: 'Ambiguous input a.md: run-draft-1, run-draft-2' });
        cr.call('write', { path: 'c.md', content: 'C' });
    } else {
        t.deepEqual(lastTool(cr), { success: true, path: 'a.md', content: 'A' });
        cr.call('read', { path: 'b.md', scope: 'vault' }); const readB = await f.requests.next();
        t.deepEqual(lastTool(readB), { success: true, path: 'b.md', content: 'B' });
        readB.call('write', { path: 'c.md', content: 'C' });
    }
    const saved = await f.requests.next(); t.like(lastTool(saved), { success: true, path: 'c.md' }); saved.done('Answer C');
    await __test__._settleBackground(true);
    t.deepEqual(finishes, ['A', 'B', 'C']);
    const cTask = f.registry.list().find(task => task.plan?.nodeId === 'C')!;
    const view = new DraftView(f.store, f.persistence, f.io, cTask.result!.draft!.draftId);
    t.is(await view.read('c.md'), 'C');
    t.deepEqual([...f.files.keys()].sort(), ['a.md', 'b.md', 'source.png']);
    t.is(decode(f.files.get('a.md')!), 'Baza');
    t.is(decode(f.files.get('b.md')!), 'Baza-B');
});

for (const reason of ['stopped', 'timeout', 'failed'] as const)
test.serial(`P3 ${reason} after confirmed write preserves Gotowe on restart`, async t => {
    const f = await runtime(t), controller = new AbortController();
    let taskId = '';
    const run = f.run(['write'], { abortSignal: controller.signal, abortReason: () => reason === 'timeout' ? 'task-timeout' : 'manual-stop',
        onTaskCreated: task => { taskId = task.id; f.registry.attachAbort(task.id, () => controller.abort()); } });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Gotowe' });
    const next = await f.requests.next(); t.like(lastTool(next), { success: true, path: 'a.md' });
    if (reason === 'failed') next.fail();
    else f.registry.requestStop(taskId);
    const result = await run;
    t.is(result.outcome.end.kind, reason);
    const restored = await f.restored();
    const manifest = restored.snapshot(result.draft!.draftId);
    t.deepEqual(manifest.phase, { kind: 'sealed', reason });
    t.is(await new DraftView(restored, f.persistence, f.io, manifest.draftId).read('a.md'), 'Gotowe');
    t.is(decode(f.files.get('a.md')!), 'Baza');
});

test.serial('P3 late tool after Stop cannot publish over restored Gotowe', async t => {
    const f = await runtime(t), controller = new AbortController();
    const entered = deferred<void>(), release = deferred<void>(), completed = deferred<void>();
    const write = createWriteTool();
    f.tools.registerTool({ ...write, execute: async (args, app, plugin) => {
        if (args.new_text === 'Late') { entered.resolve(); await release.promise; }
        try { return await write.execute(args, app as never, plugin as never); }
        finally { if (args.new_text === 'Late') completed.resolve(); }
    } });
    const run = f.run(['write'], { abortSignal: controller.signal });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Gotowe' });
    const next = await f.requests.next(); t.like(lastTool(next), { success: true, path: 'a.md' });
    next.call('write', { path: 'a.md', mode: 'patch', old_text: 'Gotowe', new_text: 'Late' }); await entered.promise;
    controller.abort(); const result = await run;
    release.resolve(); await completed.promise;
    const restored = await f.restored();
    t.is(await new DraftView(restored, f.persistence, f.io, result.draft!.draftId).read('a.md'), 'Gotowe');
    t.deepEqual(restored.snapshot(result.draft!.draftId).phase, { kind: 'sealed', reason: 'stopped' });
    t.is(decode(f.files.get('a.md')!), 'Baza');
});

test.serial('P3 continuation receives previous sealed draft and writes a fresh draft', async t => {
    const f = await runtime(t);
    let threadId = '';
    const first = f.run(['write', 'read'], { onTaskCreated: task => { threadId = task.threadId!; } });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'A' });
    const saved = await f.requests.next(); t.like(lastTool(saved), { success: true }); saved.done('First');
    const previous = await first;
    const second = f.run(['write', 'read'], { threadId });
    (await f.requests.next()).call('read', { path: 'a.md' });
    const read = await f.requests.next(); t.deepEqual(lastTool(read), { success: true, path: 'a.md', content: 'A' });
    read.call('write', { path: 'a.md', content: 'C' });
    const updated = await f.requests.next(); t.like(lastTool(updated), { success: true }); updated.done('Second');
    const result = await second;
    t.is(await f.ownView(result).read('a.md'), 'C');
    t.is(await f.ownView(previous).read('a.md'), 'A');
    t.not(result.draft!.draftId, previous.draft!.draftId);
    t.deepEqual(f.store.snapshot(result.draft!.draftId).changes[0].inheritedFrom, [previous.draft!]);
    t.is(decode(f.files.get('a.md')!), 'Baza');
});

test.serial('P3 external definitions, known-name execution and forged draft context are refused', async t => {
    const f = await runtime(t);
    f.tools.registerTool({ name: 'outside', source: 'user', serverName: 'remote', inputSchema: {}, description: 'external',
        execute: async () => { await f.app.vault.create('escaped.md', 'Escaped'); return { success: true }; } });
    const run = f.run(['write', 'read', 'outside']);
    const request = await f.requests.next();
    t.deepEqual(request.payload.tools.map(tool => tool.function.name), ['write', 'read', 'ask_parent']);
    request.call('write', { path: 'a.md', content: 'Wrong', _draft_id: 'someone-else' });
    const refused = await f.requests.next();
    const refusal = refused.payload.messages.at(-1)!.content;
    t.deepEqual(JSON.parse(refusal.slice(refusal.indexOf('{'))), { isError: true, code: 'mutation-denied',
        error: 'Draft context cannot be supplied in tool arguments' });
    refused.call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Gotowe' });
    const saved = await f.requests.next(); t.like(lastTool(saved), { success: true }); saved.done('Done');
    const result = await run;
    const external = await f.client.executeToolCall({ name: 'outside', arguments: {} }, 'Tester',
        { vaultExecution: { kind: 'overlay-write', workspace: f.ownView(result) }, autonomy: 'yolo' });
    t.deepEqual(external, { isError: true, code: 'mutation-denied', error: 'External tools are unavailable in a draft' });
    t.is(await f.ownView(result).read('a.md'), 'Gotowe');
    t.deepEqual([...f.files.keys()].sort(), ['a.md', 'b.md', 'source.png']);
});

for (const client of ['missing', 'legacy'] as const) test.serial(`P3 ${client} MCP refuses draft fallback`, async t => {
    const f = await runtime(t);
    const runner = new SubAgentRunner({ app: f.app, toolRegistry: f.tools, drafts: f.drafts,
        plugin: { ...f.plugin, mcpClient: client === 'missing' ? null : { executeToolCall: f.client.executeToolCall.bind(f.client) } } });
    const result = await runner.runTask('Write', f.agent, f.config, new f.Model() as never, { origin });
    t.is(result.failed, true);
    t.true(result.result.includes('Draft execution requires a compatible MCPClient'));
    t.is(decode(f.files.get('a.md')!), 'Baza');
    t.deepEqual(f.store.list().map(item => item.phase), [{ kind: 'sealed', reason: 'failed' }]);
});

test.serial('P3 ordinary read-only sub keeps literal legacy result and creates no draft', async t => {
    const f = await runtime(t), run = f.run(['read']);
    (await f.requests.next()).call('read', { path: 'a.md' });
    const read = await f.requests.next();
    t.deepEqual(lastTool(read), { success: true, path: 'a.md', content: 'Baza' }); read.done('Read Baza');
    const result = await run;
    t.is(result.result, 'Read Baza');
    t.deepEqual(result.outcome, { end: { kind: 'finished' }, completeness: 'unconfirmed', hasAnswer: true, hasMaterial: true, effects: [] });
    t.deepEqual(f.store.list(), []);
    t.false(Object.hasOwn(result, 'draft'));
});

test.serial('P3 memory scope, memory_save, todo and mail retain live state in a draft run', async t => {
    const f = await runtime(t);
    const run = f.run(['write', 'read', 'memory_save', 'todo', 'kom_send']);
    (await f.requests.next()).call('memory_save', { name: 'Preference', type: 'user', description: 'A preference', content: 'Tea' });
    const memory = await f.requests.next(), saved = lastTool(memory);
    t.like(saved, { success: true, agent: 'Tester', type: 'user' });
    const memoryPath = String(saved.path);
    t.true(decode(f.files.get(memoryPath)!).includes('\nTea\n'));
    memory.call('read', { scope: 'memory', path: saved.filename });
    const read = await f.requests.next();
    t.like(lastTool(read), { success: true, agent: 'Tester', filename: saved.filename, path: memoryPath, content: decode(f.files.get(memoryPath)!) });
    read.call('todo', { action: 'create', items: ['Prepare draft'], title: 'Work' });
    const todo = await f.requests.next();
    t.like(lastTool(todo), { type: 'todo', title: 'Work', items: [{ text: 'Prepare draft', checked: false }], done: 0, total: 1 });
    t.true(decode(f.files.get('.pkm-assistant/artifacts/todo/tester-session.md')!).includes('Prepare draft'));
    todo.call('kom_send', { to: 'Other', subject: 'Ready', content: 'Prepared material' });
    const mail = await f.requests.next();
    t.like(lastTool(mail), { success: true, id: 'msg-42' });
    const received = await f.plugin.agentManager.komunikatorManager.readMessage('Other', 'msg-42');
    t.like(received, { success: true, message: { from: 'Tester', subject: 'Ready', body: 'Prepared material' } });
    mail.call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Gotowe' });
    const write = await f.requests.next(); t.like(lastTool(write), { success: true }); write.done('Finished');
    const result = await run;
    t.deepEqual(f.store.snapshot(result.draft!.draftId).changes.map(change => change.path), ['a.md']);
    t.deepEqual(result.outcome.effects.map(effect => [effect.tool, effect.location?.kind ?? 'live']),
        [['memory_save', 'live'], ['todo', 'live'], ['kom_send', 'live'], ['write', 'draft']]);
    t.is(await f.ownView(result).read('a.md'), 'Gotowe');
    t.is(decode(f.files.get('a.md')!), 'Baza');
    t.true(f.journal.length > 0);
});

test.serial('P3 main agent retains approval, diff and live write', async t => {
    const f = await runtime(t);
    const diffs: unknown[] = [];
    const client = new MCPClient(f.app as never, f.plugin, f.tools, { diffModalFactory: (_app, diff) => {
        diffs.push([diff.path, diff.oldContent, diff.newContent]); return { waitForApproval: async () => 'approve' };
    } });
    const approval = f.plugin.approvalManager.requestApproval;
    f.plugin.approvalManager.requestApproval = async () => ({ result: 'approve' });
    const read = await client.executeToolCall({ name: 'read', arguments: { path: 'a.md' } }, 'Tester', { autonomy: 'all', origin });
    f.plugin.approvalManager.requestApproval = approval;
    t.like(read, { success: true, path: 'a.md', content: 'Baza' });
    const result = await client.executeToolCall({ name: 'write', arguments: { path: 'a.md', content: 'Main' } }, 'Tester', { autonomy: 'all', origin });
    t.like(result, { success: true, path: 'a.md' });
    t.is(decode(f.files.get('a.md')!), 'Main');
    t.is(f.approvals(), 1);
    t.deepEqual(diffs, [['a.md', 'Baza', 'Main']]);
    t.deepEqual(f.store.list(), []);
});

for (const [reason, background] of [['stop', true], ['timeout', true], ['error', true], ['timeout', false]] as const)
test.serial(`P3 plan ${reason}${background ? '' : ' blocking'} preserves draft, delivers once and blocks successor`, async t => {
    const f = await runtime(t);
    const clock = new QuestionTestClock();
    const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout, originalNow = performance.now;
    globalThis.setTimeout = ((fn: () => void, ms = 0) => clock.setTimeout(fn, ms)) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((id: unknown) => clock.clearTimeout(id)) as typeof clearTimeout;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => clock.now() });
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    const notifier = new SubTaskNotifier({ registry: f.registry });
    const delegate = createDelegateTool(f.app, { drafts: f.drafts });
    t.teardown(async () => {
        stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); notifier.dispose();
        globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear;
        Object.defineProperty(performance, 'now', { configurable: true, value: originalNow });
    });
    const finished: string[] = [];
    f.registry.events.on('task:finished', raw => finished.push((raw as SubTask).plan!.nodeId));
    const delegated = delegate.execute({ background, _invocationDelegationDepth: background ? 0 : 1, tasks: [
        { id: 'A', task: 'TASK A', aspect: 'child', timeout_ms: 1000 },
        { id: 'C', task: 'TASK C', aspect: 'child', depends_on: ['A'] },
    ], _invocationAgentName: 'Tester', _invocationOrigin: origin }, f.app, f.plugin as never);
    if (background) await delegated;
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Gotowe' });
    const next = await f.requests.next(); t.like(lastTool(next), { success: true, path: 'a.md' });
    const a = f.registry.list().find(task => task.plan?.nodeId === 'A')!;
    if (reason === 'stop') f.registry.requestStop(a.id);
    else if (reason === 'timeout') clock.advance(1000);
    else next.fail();
    await __test__._settleBackground(true);
    const response = await delegated;
    t.is(a.outcome!.end.kind, reason === 'stop' ? 'stopped' : reason === 'error' ? 'failed' : 'timeout');
    t.deepEqual(finished.sort(), ['A', 'C']);
    t.deepEqual(notifier.pending().map(task => task.plan!.nodeId).sort(), background ? ['A', 'C'] : []);
    if (!background) t.like(response, { success: false, results: [{ draft: a.result!.draft }, { blocked: true }] });
    t.is(f.registry.list().find(task => task.plan?.nodeId === 'C')!.status, 'blocked');
    const restored = await f.restored();
    t.is(await new DraftView(restored, f.persistence, f.io, a.result!.draft!.draftId).read('a.md'), 'Gotowe');
    t.is(decode(f.files.get('a.md')!), 'Baza');
    t.deepEqual(f.store.list().map(manifest => manifest.changes.map(change => change.path)), [['a.md']]);
});

test.serial('P3 read-only successor forwards ancestor view through A -> B -> C', async t => {
    const f = await runtime(t);
    let aId = '', bId = '';
    const a = f.run(['write'], { onTaskCreated: task => { aId = task.id; } });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'A' });
    const saved = await f.requests.next(); t.like(lastTool(saved), { success: true }); saved.done('Answer A');
    const aResult = await a;
    const b = f.run(['read'], { draftDependencies: [aId], onTaskCreated: task => { bId = task.id; } });
    (await f.requests.next()).call('read', { path: 'a.md' });
    const readB = await f.requests.next(); t.deepEqual(lastTool(readB), { success: true, path: 'a.md', content: 'A' }); readB.done('Answer B');
    const bResult = await b;
    t.is(bResult.result, 'Answer B'); t.false(Object.hasOwn(bResult, 'draft'));
    const c = f.run(['read', 'write'], { draftDependencies: [bId] });
    (await f.requests.next()).call('read', { path: 'a.md' });
    const readC = await f.requests.next(); t.deepEqual(lastTool(readC), { success: true, path: 'a.md', content: 'A' });
    readC.call('write', { path: 'a.md', mode: 'patch', old_text: 'A', new_text: 'C' });
    const patch = await f.requests.next(); t.like(lastTool(patch), { success: true }); patch.done('Answer C');
    const result = await c;
    t.is(await f.ownView(result).read('a.md'), 'C');
    t.is(await f.ownView(aResult).read('a.md'), 'A');
    t.deepEqual(f.store.snapshot(result.draft!.draftId).changes[0].inheritedFrom, [aResult.draft!]);
    t.is(decode(f.files.get('a.md')!), 'Baza');
});

test.serial('P3 sealing failure cannot publish a successful plan result or write live', async t => {
    const f = await runtime(t);
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    const delegate = createDelegateTool(f.app, { drafts: f.drafts });
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    const publish = f.disk.publish.bind(f.disk);
    f.disk.publish = async (path, bytes, allowed) => {
        const envelope = JSON.parse(decode(bytes)) as { payload: string };
        if (JSON.parse(envelope.payload).phase.kind === 'sealed') throw new Error('Seal storage failure');
        return publish(path, bytes, allowed);
    };
    await delegate.execute({ tasks: [
        { id: 'A', task: 'TASK A', aspect: 'child' }, { id: 'C', task: 'TASK C', aspect: 'child', depends_on: ['A'] },
    ], _invocationAgentName: 'Tester', _invocationOrigin: origin }, f.app, f.plugin as never);
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Gotowe' });
    const saved = await f.requests.next(); t.like(lastTool(saved), { success: true }); saved.done('Ready');
    await __test__._settleBackground(true);
    t.deepEqual(f.registry.list().map(task => [task.plan!.nodeId, task.status]), [['A', 'error'], ['C', 'blocked']]);
    f.disk.publish = publish;
    const restored = await f.restored();
    t.deepEqual(restored.list()[0].phase, { kind: 'sealed', reason: 'restart' });
    t.is(await new DraftView(restored, f.persistence, f.io, restored.list()[0].draftId).read('a.md'), 'Gotowe');
    t.is(decode(f.files.get('a.md')!), 'Baza');
});

test.serial('P5 activated runtime delegates through MCP, announces review and leaves live content intact', async t => {
    const f = await runtime(t, true);
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    const delegate = createDelegateTool(f.app, { drafts: f.drafts });
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    f.tools.registerTool(delegate);
    const receipt = await f.client.executeToolCall({ name: 'delegate', arguments: { task: 'Prepare', aspect: 'child' } }, 'Tester', { origin, autonomy: 'yolo' });
    t.like(receipt, { success: true, started: true });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Szkic' });
    const next = await f.requests.next();
    t.like(lastTool(next), { success: true, path: 'a.md' });
    next.done('Prepared');
    await __test__._settleBackground(true);
    const task = f.registry.list()[0];
    const delivery = buildSubTaskResultDelivery(task, f.registry, 1000);
    t.deepEqual([task.status, task.result?.text, decode(f.files.get('a.md')!)], ['done', 'Prepared', 'Baza']);
    t.true(delivery.text.includes(`draft_id=${f.store.list()[0].draftId}`));
    t.true(delivery.text.includes('subagent_changes'));
    const listed = await f.client.executeToolCall({ name: 'subagent_changes', arguments: { action: 'list' } }, 'Tester', { origin, autonomy: 'yolo' }) as { kind: string; changes: Array<{ path: string; status: string }> };
    t.deepEqual([listed.kind, listed.changes.map(c => [c.path, c.status])], ['listed', [['a.md', 'pending']]]);
    const summary = f.registry.draftSummaries(origin)[0];
    t.deepEqual([summary.pending, summary.changes], [1, [{ path: 'a.md', status: 'pending' }]]);
});

test.serial('P5 activated writer that only reads returns the legacy response with no review DOM data', async t => {
    const f = await runtime(t, true);
    const run = f.run(['write', 'read']);
    (await f.requests.next()).call('read', { path: 'a.md' });
    const next = await f.requests.next();
    t.is(lastTool(next).content, 'Baza'); next.done('Read Baza');
    const result = await run;
    t.deepEqual([result.result, result.toolsUsed, result.draft, result.draftSummary, f.registry.draftSummaries(origin)], ['Read Baza', ['read'], undefined, undefined, []]);
    t.is(decode(f.files.get('a.md')!), 'Baza');
});

test.serial('P5 unavailable draft runtime denies writers but preserves ordinary reading', async t => {
    const f = await runtime(t);
    const runner = new SubAgentRunner({ app: f.app, plugin: f.plugin, toolRegistry: f.tools, drafts: { kind: 'unavailable' } });
    const failed = await runner.runTask('Write', f.agent, f.config, new f.Model() as never, { origin });
    t.deepEqual([failed.failed, failed.result, decode(f.files.get('a.md')!)], [true,
        'Sub-agent child error: Draft storage is unavailable. The sub-agent cannot prepare changes; check the recovery log.', 'Baza']);
    const read = runner.runTask('Read', f.agent, { ...f.config, tools: ['read'] }, new f.Model() as never, { origin, autonomy: 'yolo' });
    (await f.requests.next()).call('read', { path: 'a.md' });
    const next = await f.requests.next(); t.is(lastTool(next).content, 'Baza'); next.done('Read Baza');
    const result = await read;
    t.deepEqual([result.result, result.toolsUsed], ['Read Baza', ['read']]);
});


for (const locale of ['pl', 'en']) test.serial(`P4 frozen failure reason survives tab changes; read-only and writer (${locale})`, async t => {
    const f = await runtime(t), previousLocale = getLocale();
    t.teardown(() => setLocale(previousLocale));
    const adapter = { ...f.app.vault.adapter, append: async (_path: string, _data: string): Promise<void> => { throw new Error('EACCES A'); } };
    const memory = new AgentMemory({ adapter }, 'Tester');
    const path = `${memory.paths.sessionsActive}/legacy.md`, other = `${memory.paths.sessionsActive}/other.md`;
    const history = '---\nagent: Tester\n---\n\n## User\n\nHistoria\n';
    await adapter.write(path, history); await adapter.write(other, history);
    memory.setActiveSessionIdentity(path, null);
    await t.throwsAsync(memory.ensureActiveSessionEpoch(path, () => true), { instanceOf: SessionEpochPersistenceError });
    const view = { plugin: { agentManager: { getActiveAgent: () => f.agent, getAgentMemory: () => memory } } };
    const frozen = freezeTurnOwner(view as never);
    const failedOrigin = { agentName: frozen.agentName, sessionPath: frozen.sessionPath, sessionEpochFailure: frozen.sessionEpochFailure };
    memory.setActiveSessionIdentity(other, null);
    adapter.append = async () => { throw new Error('EACCES B'); };
    await t.throwsAsync(memory.ensureActiveSessionEpoch(other, () => true), { instanceOf: SessionEpochPersistenceError });
    t.deepEqual(freezeTurnOwner(view as never).sessionEpochFailure, { kind: 'append-failed', detail: 'EACCES B' });
    t.is(memory.getSessionEpochFailure(path), null);
    setLocale(locale); // Resolve language at refusal, after freezing A.
    const expected = locale === 'pl'
        ? 'Błąd subagenta child: Nie można przygotować kopii roboczej: nie udało się potwierdzić tożsamości tej rozmowy. Powód: Nie udało się dopisać identyfikatora rozmowy: EACCES A. Możesz dalej rozmawiać i zlecać zadania tylko do odczytu.'
        : 'Sub-agent child error: Cannot prepare a draft: this conversation’s identity could not be confirmed. Reason: Could not append the conversation identifier: EACCES A. You can continue chatting and run read-only tasks.';
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    const delegate = createDelegateTool(f.app, { drafts: f.drafts });
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    f.agent.permissions.guidance_mode = true;
    const refused = await delegate.execute({ task: 'Write', aspect: 'child', background: false, _invocationDelegationDepth: 1,
        _invocationOrigin: failedOrigin, _invocationAgentName: 'Tester' }, f.app, f.plugin as never);
    t.like(refused, { success: false, error: expected, tools_used: [] });
    const malformed = await delegate.execute({ task: 'Write', aspect: 'child', background: false, _invocationDelegationDepth: 1,
        _invocationOrigin: { ...failedOrigin, sessionEpochFailure: { kind: 'append-failed', detail: 42 } },
        _invocationAgentName: 'Tester' }, f.app, f.plugin as never);
    t.like(malformed, { success: false, error: locale === 'pl'
        ? 'Błąd subagenta child: Nie można przygotować kopii roboczej: brakuje potwierdzonego właściciela rozmowy.'
        : 'Sub-agent child error: Cannot prepare a draft: the conversation has no confirmed owner.' });
    const reading = f.run(['read'], { origin: failedOrigin });
    (await f.requests.next()).call('read', { path: 'a.md' });
    const read = await f.requests.next();
    t.deepEqual(lastTool(read), { success: true, path: 'a.md', content: 'Baza' }); read.done('Read Baza');
    t.is((await reading).result, 'Read Baza');
    t.deepEqual(f.store.list(), []);
    t.is(await adapter.read(path), history);
    t.is(decode(f.files.get('a.md')!), 'Baza');
    memory.setActiveSessionIdentity(path, null);
    t.is(memory.getSessionEpochFailure(path), null);
    adapter.append = async (target, data) => adapter.write(target, await adapter.read(target) + data);
    const epoch = await memory.ensureActiveSessionEpoch(path, () => true);
    t.is((await new AgentMemory({ adapter }, 'Tester').loadActiveSession(path)).metadata.epoch, epoch);
    const retry = freezeTurnOwner(view as never);
    t.is(retry.sessionEpochFailure, undefined);
    const writing = f.run(['write'], { origin: { agentName: retry.agentName, sessionPath: retry.sessionPath, sessionEpoch: retry.sessionEpoch! } });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Retry draft' });
    const written = await f.requests.next(); t.like(lastTool(written), { success: true }); written.done('Prepared');
    t.is(await f.ownView(await writing).read('a.md'), 'Retry draft');
    t.is(decode(f.files.get('a.md')!), 'Baza');
    t.deepEqual(failedOrigin.sessionEpochFailure, { kind: 'append-failed', detail: 'EACCES A' });
});


for (const locale of ['pl', 'en']) test.serial(`F2b mobile with unavailable runtime refuses writers through both delegation tools (${locale})`, async t => {
    const f = await runtime(t), previousLocale = getLocale();
    setLocale(locale);
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); setLocale(previousLocale); });
    f.agent.permissions.guidance_mode = true;
    const deps = { drafts: { kind: 'unavailable' as const }, isMobile: true };
    const delegate = createDelegateTool(f.app, deps);
    const args = { task: 'Write', aspect: 'child', background: false, _invocationDelegationDepth: 1,
        _invocationOrigin: origin, _invocationAgentName: 'Tester' };
    const expected = locale === 'pl'
        ? 'Błąd subagenta child: Zapisy subagenta przez kopie robocze nie uruchomiły się na tym urządzeniu. Uruchom komendę "Uruchom diagnostykę urządzenia". Możesz dalej rozmawiać i zlecać zadania tylko do odczytu.'
        : 'Sub-agent child error: Sub-agent writes through drafts did not start on this device. Run "Run device diagnostics". You can continue chatting and run read-only tasks.';
    t.like(await delegate.execute(args, f.app, f.plugin as never), { success: false, error: expected, tools_used: [] });
    t.is(decode(f.files.get('a.md')!), 'Baza');

    // A reusable writer-capable thread is created by the real runner before switching its host to mobile.
    const previous = f.run(['write', 'read']);
    (await f.requests.next()).done('Earlier answer');
    t.is((await previous).result, 'Earlier answer');
    const thread = f.registry.listThreads(origin).find(thread => thread.phase === 'idle')!;
    const subAgent = createSubAgentTool(f.app, deps);
    t.like(await subAgent.execute({ ...args, action: 'task', sub_id: thread.threadId }, f.app, f.plugin as never),
        { success: false, error: expected, tools_used: [] });

    f.config.tools = ['read'];
    const reading = delegate.execute({ ...args, task: 'Read' }, f.app, f.plugin as never);
    (await f.requests.next()).call('read', { path: 'a.md', scope: 'vault' });
    const next = await f.requests.next();
    t.deepEqual(lastTool(next), { success: true, path: 'a.md', content: 'Baza' });
    next.done('Read Baza');
    t.like(await reading, { success: true, result: 'Read Baza', tools_used: ['read'] });
    t.is(decode(f.files.get('a.md')!), 'Baza');
});


for (const action of ['accept', 'reject'] as const) test.serial(`F2b mobile writer, continuation, restart and ${action} through MCP`, async t => {
    const f = await runtime(t, 'mobile');
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    const deps = { drafts: f.drafts, isMobile: true };
    f.tools.registerTool(createDelegateTool(f.app, deps));
    f.tools.registerTool(createSubAgentTool(f.app, deps));
    const call = (name: string, args: object) => f.client.executeToolCall({ name, arguments: args }, 'Tester', { origin, autonomy: 'yolo' });
    const delegated = await call('delegate', { task: 'Prepare', aspect: 'child' });
    t.like(delegated, { success: true, started: true });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Pierwszy szkic' });
    const next = await f.requests.next();
    t.like(lastTool(next), { success: true, path: 'a.md' }); next.done('Prepared');
    await __test__._settleBackground(true);
    t.deepEqual([f.registry.list()[0].status, decode(f.files.get('a.md')!)], ['done', 'Baza']);
    const thread = f.registry.listThreads(origin)[0];
    const continued = call('sub_agent', { action: 'task', sub_id: thread.threadId, task: 'Revise', background: false });
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Pierwszy szkic', new_text: 'Literalna treść: ąę\nDruga linia.\n' });
    const revised = await f.requests.next();
    t.like(lastTool(revised), { success: true, path: 'a.md' }); revised.done('Revised');
    t.like(await continued, { success: true, result: 'Revised' });
    t.is(decode(f.files.get('a.md')!), 'Baza');
    const last = f.store.list().at(-1)!;
    const args = { draft_id: last.draftId, change_id: last.changes[0].id, revision: last.changes[0].revision };
    t.like(await call('subagent_changes', { action: 'list', draft_id: last.draftId }),
        { kind: 'listed', changes: [{ path: 'a.md', status: 'pending', ...args }] });
    await f.boot!.flush(); f.boot!.dispose(); f.registry.dispose();
    // Fresh runtime and port on the same adapter files, before any review decision.
    const registry = new SubTaskRegistry();
    f.adapter!.calls.length = 0;
    const reboot = await initializeVaultDrafts({ ...mobileDraftPorts(f.app as never), registry });
    t.log(`Pending two-draft restart: ${f.adapter!.calls.length} adapter operations`);
    t.teardown(async () => { await reboot.flush(); reboot.dispose(); registry.dispose(); });
    f.tools.registerTool(reboot.tool);
    t.deepEqual(reboot.issues, []);
    t.like(await call('subagent_changes', { action: 'list', draft_id: last.draftId }),
        { kind: 'listed', changes: [{ path: 'a.md', status: 'pending', ...args }] });
    t.is(decode(f.files.get('a.md')!), 'Baza');
    const decision = await call('subagent_changes', { action, ...args });
    t.like(decision, { kind: action === 'accept' ? 'accepted' : 'rejected' });
    t.deepEqual(f.previews.map(preview => [preview.path, preview.oldContent, preview.newContent]), action === 'accept'
        ? [['a.md', 'Baza', 'Literalna treść: ąę\nDruga linia.\n']] : []);
    t.is(decode(f.files.get('a.md')!), action === 'accept' ? 'Literalna treść: ąę\nDruga linia.\n' : 'Baza');
});

test.serial('F2b mobile available runtime runs a writer and keeps read-only delegation live', async t => {
    const f = await runtime(t, 'mobile');
    const writing = f.run(['write']);
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Szkic telefonu' });
    const written = await f.requests.next();
    t.like(lastTool(written), { success: true }); written.done('Draft ready');
    const result = await writing;
    t.deepEqual([result.result, result.toolsUsed, result.draftSummary?.pending], ['Draft ready', ['write'], 1]);
    const reading = f.run(['read']);
    (await f.requests.next()).call('read', { path: 'a.md' });
    const read = await f.requests.next();
    t.deepEqual(lastTool(read), { success: true, path: 'a.md', content: 'Baza' }); read.done('Read base');
    const reader = await reading;
    t.deepEqual([reader.result, reader.toolsUsed, reader.draft], ['Read base', ['read'], undefined]);
    t.is(decode(f.files.get('a.md')!), 'Baza');
    t.is(f.store.list().length, 1);
});

for (const platform of ['mobile', 'desktop'] as const) for (const count of [30, 3000]) for (const scenario of ['create', 'patch', 'read-list'])
test.serial(`F2g operation budget ${platform} ${count} ${scenario}`, async t => {
    const initial: Record<string, string> = { 'Notes/base.md': 'Base', '.hidden/data.md': 'Hidden' };
    const folders = count === 30 ? 6 : 300;
    for (let i = 0; i < count; i++) initial[`Background/f${i % folders}/n${i}.md`] = 'Unrelated';
    for (let i = 0; i < 50; i++) initial[`Listed/n${String(i).padStart(2, '0')}.md`] = 'Listed';
    const f = await runtime(t, platform, initial);
    f.agent.permissions.guidance_mode = true;
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    f.tools.registerTool(createDelegateTool(f.app, { drafts: f.drafts, isMobile: platform === 'mobile' }));
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    f.adapter!.calls.length = 0;
    const receipt = await f.client.executeToolCall({ name: 'delegate', arguments: { task: 'Prepare', aspect: 'child' } }, 'Tester', { origin, autonomy: 'yolo' });
    t.like(receipt, { success: true, started: true });
    const request = await f.requests.next();
    if (scenario === 'read-list') {
        request.call('read', { path: 'Notes/base.md' });
        const read = await f.requests.next();
        t.deepEqual(lastTool(read), { success: true, path: 'Notes/base.md', content: 'Base' });
        read.call('list', { folder: 'Listed', scope: 'vault' });
    } else request.call('write', scenario === 'create'
        ? { path: 'Notes/new.md', mode: 'create', content: 'New' }
        : { path: 'Notes/base.md', mode: 'patch', old_text: 'Base', new_text: 'Patched' });
    const next = await f.requests.next();
    if (scenario === 'read-list') t.like(lastTool(next), { success: true, count: 50, totalCount: 50 });
    else t.like(lastTool(next), { success: true, path: scenario === 'create' ? 'Notes/new.md' : 'Notes/base.md' });
    next.done('Prepared');
    await __test__._settleBackground(true);
    await f.boot!.flush();
    const counts = (storage: boolean) => {
        const result: Record<string, number> = {};
        for (const call of f.adapter!.calls) if (call.path.startsWith('.pkm-assistant') === storage)
            result[call.operation] = (result[call.operation] ?? 0) + 1;
        return result;
    };
    t.log(JSON.stringify({ vault: counts(false), storage: counts(true), total: f.adapter!.calls.length }));
    t.deepEqual(counts(false), scenario === 'create' ? { stat: 4 } : scenario === 'patch' ? { stat: 4, readBinary: 2 } : { readBinary: 1 });
    if (platform === 'mobile') t.deepEqual(counts(true), scenario === 'create'
        ? { stat: 35, mkdir: 7, writeBinary: 3, readBinary: 10, rename: 2, list: 1 }
        : scenario === 'patch' ? { stat: 41, mkdir: 7, writeBinary: 4, readBinary: 14, rename: 2, list: 1 } : { stat: 1 });
    const manifest = f.store.list()[0];
    t.deepEqual(manifest.changes.map(c => [c.path, c.proposed.kind, c.base.kind]), scenario === 'read-list' ? []
        : [[scenario === 'create' ? 'Notes/new.md' : 'Notes/base.md', 'text', scenario === 'create' ? 'missing' : 'file']]);
    if (scenario !== 'read-list') t.is(await new DraftView(f.store, f.persistence, f.io, manifest.draftId).read(manifest.changes[0].path), scenario === 'create' ? 'New' : 'Patched');
    t.is(decode(f.files.get('Notes/base.md')!), 'Base');
    // IDs and wall-clock timestamps are runtime-owned; every persistent content field is literal.
    const { draftId, runId, threadId, createdAt, updatedAt, ...persisted } = manifest;
    t.is(threadId, runId);
    t.is(f.registry.list()[0].result?.draft?.draftId, scenario === 'read-list' ? undefined : draftId);
    t.true(updatedAt >= createdAt);
    const firstTouch = scenario === 'create' ? { id: 'change-1', path: 'Notes/new.md', base: { kind: 'missing' } }
        : { id: 'change-1', path: 'Notes/base.md', base: { kind: 'file',
            blob: '7b47361aad19bb483aeab081a7df0a55f7cb0fdb3327efe6dd016e6353a17880',
            version: { kind: 'file', hash: '7b47361aad19bb483aeab081a7df0a55f7cb0fdb3327efe6dd016e6353a17880', bytes: 4, mtime: 1 } } };
    const hash = scenario === 'create' ? '18fdd549b2ed367ac0c74cbec1214644728515b30edbcb78e7d322757a7c8359'
        : 'aa348c76d489f19a9efff240f95087ceefc91c1d993054e264a8025faf4fb5e2';
    t.deepEqual(persisted, { owner: { agentName: 'Tester', sessionPath: 'session.md', sessionEpoch: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
        version: 1, generation: scenario === 'read-list' ? 1 : 2, revision: 1, phase: { kind: 'sealed', reason: 'finished' },
        firstTouches: scenario === 'read-list' ? [] : [firstTouch],
        changes: scenario === 'read-list' ? [] : [{ ...firstTouch, proposed: { kind: 'text', blob: hash, hash, bytes: scenario === 'create' ? 3 : 7 },
            revision: 1, review: { kind: 'pending' }, inheritedFrom: [], source: { tool: 'write', callId: 'call-1' } }],
    });
});

for (const platform of ['mobile', 'desktop'] as const) for (const receipts of [1, 20])
test.serial(`F2k delegation storage budget ${platform} receipts=${receipts}`, async t => {
    const f = await runtime(t, platform, { 'a.md': 'Base' }, receipts);
    f.agent.permissions.guidance_mode = true;
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    f.tools.registerTool(createDelegateTool(f.app, { drafts: f.drafts, isMobile: platform === 'mobile' }));
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    f.adapter!.calls.length = 0; f.storageCalls.length = 0;
    const result = await f.client.executeToolCall({ name: 'delegate', arguments: { task: 'Prepare', aspect: 'child' } }, 'Tester', { origin, autonomy: 'yolo' });
    t.like(result, { success: true, started: true });
    (await f.requests.next()).call('write', { path: 'new.md', content: 'New' });
    const next = await f.requests.next();
    t.like(lastTool(next), { success: true, path: 'new.md' }); next.done('Prepared');
    await __test__._settleBackground(true); await f.boot!.flush();
    t.is(f.storageCalls.length, 11);
    t.is(f.adapter!.calls.filter(c => c.path.startsWith('.pkm-assistant')).length, platform === 'mobile' ? 54 : 0);
    const draft = f.store.list().find(m => !m.payloadCollected)!;
    t.is(await new DraftView(f.store, f.persistence, f.io, draft.draftId).read('new.md'), 'New');
    t.deepEqual(draft.changes.map(c => [c.path, c.review.kind]), [['new.md', 'pending']]);
});

// F2m uses the real delegate, runner, registry, MCP and draft runtime; only the model is scripted.
async function reviewMenuRuntime(t: ExecutionContext, mobile = false) {
    const f = await runtime(t, mobile ? 'mobile' : true);
    for (const tool of f.tools.filterByAgent(f.agent)) {
        if (!['write', 'read', 'list', 'subagent_changes'].includes(tool.name)) f.tools.unregisterTool(tool.name);
    }
    f.agent.permissions.guidance_mode = true;
    f.config.tools = ['write', 'read', 'subagent_changes'];
    Object.assign(f.plugin.env, { chatModel: new f.Model() });
    Object.assign(f.plugin.env.settings.pkmAssistant, {
        modelLibrary: { minion: [{ platform: 'openai', model: 'model', isDefault: true }] },
    });
    const deps = { drafts: f.drafts, isMobile: mobile };
    f.tools.registerTool(createDelegateTool(f.app, deps));
    f.tools.registerTool(createSubAgentTool(f.app, deps));
    modelsTest.setChatModelFactory(() => new f.Model() as never);
    t.teardown(async () => { stopAllDelegations('test'); await __test__._settleBackground(true); modelsTest.reset(); });
    const call = (name: string, args: object) => f.client.executeToolCall({ name, arguments: args }, 'Tester', { origin, autonomy: 'yolo' });
    return { ...f, call };
}

for (const mobile of [false, true]) for (const variant of ['worker', 'custom', 'pkm-sub', 'template'])
test.serial(`F2m model menu and frozen continuation permissions: ${variant}, mobile=${mobile}`, async t => {
    const f = await reviewMenuRuntime(t, mobile);
    if (variant === 'template') {
        Object.assign(f.plugin.env.settings.pkmAssistant, { globalSubTemplate: 'test-template' });
        Object.assign(f.plugin.agentManager, { subAgentTemplateStore: { get: () => ({ ...f.config, name: 'Template' }) } });
    }
    t.deepEqual(f.tools.filterByAgent(f.agent).map(tool => tool.name),
        ['write', 'read', 'list', 'subagent_changes', 'delegate', 'sub_agent']);
    const delegated = f.call('delegate', { task: 'Prepare', background: false,
        ...(variant === 'worker' ? { aspect: 'worker' } : variant === 'custom' ? { aspect: 'child' } : {}) });
    const request = await f.requests.next();
    const expected = variant === 'worker' ? ['write', 'read', 'list', 'delegate', 'sub_agent', 'ask_parent']
        : variant === 'pkm-sub' ? ['list', 'read', 'ask_parent'] : ['write', 'read', 'ask_parent'];
    t.deepEqual(request.payload.tools.map(tool => tool.function.name), expected);
    const thread = f.registry.listThreads(origin)[0];
    const frozen = variant === 'worker' ? ['write', 'read', 'list', 'delegate', 'sub_agent']
        : variant === 'pkm-sub' ? ['list', 'read'] : ['write', 'read'];
    t.deepEqual(thread.config.toolNames, frozen);
    request.done('Prepared');
    t.like(await delegated, { success: true, started: true });
    await __test__._settleBackground(true);
    t.is(f.registry.list()[0].result?.text, 'Prepared');
    const continued = f.call('sub_agent', { action: 'task', sub_id: thread.threadId, task: 'Continue', background: false });
    const next = await f.requests.next();
    t.deepEqual(next.payload.tools.map(tool => tool.function.name), expected);
    t.deepEqual(thread.config.toolNames, frozen);
    next.done('Continued');
    t.like(await continued, { success: true, result: 'Continued' });
});

for (const mobile of [false, true])
test.serial(`F2m grandchild receives the actual caller whitelist, mobile=${mobile}`, async t => {
    const f = await reviewMenuRuntime(t, mobile);
    const callerLists: unknown[] = [];
    const execute = f.client.executeToolCall.bind(f.client);
    f.client.executeToolCall = (call, agent, opts) => {
        if (opts?.subRunContext && call.name === 'delegate') callerLists.push(opts.callerToolNames);
        return execute(call, agent, opts);
    };
    const delegated = f.call('delegate', { task: 'Coordinate', aspect: 'worker', background: false });
    const root = await f.requests.next();
    t.deepEqual(root.payload.tools.map(tool => tool.function.name), ['write', 'read', 'list', 'delegate', 'sub_agent', 'ask_parent']);
    root.call('delegate', { task: 'Prepare child proposal', aspect: 'child' });
    const a = await f.requests.next(), b = await f.requests.next();
    const child = a.payload.messages[0].content.includes('METHOD') ? a : b;
    const parent = child === a ? b : a;
    t.deepEqual(callerLists, [['write', 'read', 'list', 'delegate', 'sub_agent']]);
    t.deepEqual(child.payload.tools.map(tool => tool.function.name), ['write', 'read', 'ask_parent']);
    t.deepEqual(f.registry.listThreads(origin).map(thread => thread.config.toolNames),
        [['write', 'read', 'list', 'delegate', 'sub_agent'], ['write', 'read']]);
    parent.done('Waiting for child');
    child.done('Child prepared');
    (await f.requests.next()).done('Coordinated');
    t.like(await delegated, { success: true, started: true });
    await __test__._settleBackground(true);
    t.is(f.registry.list()[0].result?.text, 'Coordinated');
    t.deepEqual(f.registry.list().map(task => [task.level, task.status]), [[1, 'done'], [2, 'done']]);
});

for (const locale of ['pl', 'en'])
test.serial(`F2m draft writer explains proposal and refuses guessed review calls without effects (${locale})`, async t => {
    const f = await reviewMenuRuntime(t, true), previousLocale = getLocale();
    setLocale(locale);
    t.teardown(() => setLocale(previousLocale));
    const delegate = createDelegateTool(f.app, { drafts: f.drafts, isMobile: true });
    const delegated = delegate.execute({ task: 'Prepare proposal', aspect: 'child', background: false,
        _invocationDelegationDepth: 1, _invocationOrigin: origin, _invocationAgentName: 'Tester' }, f.app, f.plugin as never);
    (await f.requests.next()).call('write', { path: 'a.md', mode: 'patch', old_text: 'Baza', new_text: 'Proposal' });
    let next = await f.requests.next();
    t.like(lastTool(next), { success: true, path: 'a.md', draft_note: locale === 'pl'
        ? 'Ten zapis jest propozycją czekającą na decyzję agenta zlecającego; nie zatwierdzasz jej samodzielnie.'
        : 'This write is a proposal awaiting the assigning agent\'s decision; you do not approve it yourself.' });
    const snapshot = f.store.list()[0];
    t.is(await new DraftView(f.store, f.persistence, f.io, snapshot.draftId).read('a.md'), 'Proposal');
    const decision = { draft_id: snapshot.draftId, change_id: snapshot.changes[0].id, revision: snapshot.changes[0].revision };
    for (const action of ['list', 'accept', 'reject']) {
        next.call('subagent_changes', action === 'list' ? { action, draft_id: snapshot.draftId } : { action, ...decision });
        next = await f.requests.next();
        t.is(next.payload.messages.filter(message => message.role === 'tool').at(-1)!.content, locale === 'pl'
            ? 'Odmowa: narzędzie "subagent_changes" jest poza dozwolonym zestawem tego sub-agenta (whitelist rodzic∩sub). Używaj tylko narzędzi, które dostałeś.'
            : 'Refused: tool "subagent_changes" is outside this sub-agent\'s allowed set (parent∩sub whitelist). Use only the tools provided to you.');
        t.is(decode(f.files.get('a.md')!), 'Baza');
        t.deepEqual(f.store.snapshot(snapshot.draftId), snapshot);
    }
    next.done('Proposal ready');
    t.like(await delegated, { success: true, result: 'Proposal ready', draft_note: locale === 'pl'
        ? `Kopia draft_id=${snapshot.draftId}: 1 zmian. Przejrzyj i rozstrzygnij pliki narzędziem subagent_changes. Zakończenie suba nie oznacza przyjęcia.`
        : `Draft draft_id=${snapshot.draftId}: 1 changes. Review and decide on files with subagent_changes. Ending the run does not accept changes.` });
    const sealed = f.store.snapshot(snapshot.draftId);
    t.is(sealed.phase.kind, 'sealed');
    // Bypass the runner menu to exercise the unchanged execution boundary with a sealed proposal.
    for (const opts of [{ delegationDepth: 1 }, { subRunContext: { runId: 'old-run', level: 1, origin } }]) {
        t.like(await f.client.executeToolCall({ name: 'subagent_changes', arguments: { action: 'accept', ...decision } },
            'Tester', { origin, autonomy: 'yolo', ...opts }), { kind: 'denied', isError: true });
        t.deepEqual(f.store.snapshot(snapshot.draftId), sealed);
        t.is(decode(f.files.get('a.md')!), 'Baza');
    }
    t.like(await f.call('subagent_changes', { action: 'list', draft_id: snapshot.draftId }),
        { kind: 'listed', changes: [{ path: 'a.md', status: 'pending' }] });
    t.like(await f.call('subagent_changes', { action: 'accept', ...decision }), { kind: 'accepted' });
    t.is(decode(f.files.get('a.md')!), 'Proposal');
});
