import test from 'ava';
import { getLocale, setInstructionLanguage, setLocale } from '../../core/i18n/index.js';
import {
    createReadTool,
    createWriteTool,
    createSearchTool,
    createGenerateImageTool,
    createAddTextToImageTool,
    createWebReadTool,
    createWebSearchTool,
    createMemorySaveTool,
    createSubagentChangesTool,
    createKomunikatorTools,
    createDelegateTool,
    createSubAgentTool,
    createArtifactUpdateTool,
    createObsidianAppTool,
} from './index.js';
import { PermissionSystem } from '../../core/index.js';
import { __test__ as modelsTest } from '../models/index.js';
import { createToolCallDisplay } from '../ui-components/index.js';

const savedLocale = getLocale();
test.afterEach.always(() => {
    setLocale(savedLocale);
    setInstructionLanguage('en');
});

test.serial('kafelek tłumaczy angielską odmowę i zachowuje angielską treść notatki', t => {
    setLocale('pl');
    setInstructionLanguage('en');

    const denied = createToolCallDisplay({
        name: 'write',
        status: 'error',
        error: 'Permission denied: Private draft storage',
    }, document);
    const body = (tile: HTMLElement) => Array.from(tile.children)
        .find(el => el.className === 'cs-tile__body')?.children[0];
    t.is(body(denied)?.textContent?.trim(),
        'Odmowa dostępu: Prywatny magazyn kopii roboczych');

    const original = 'File not found: report.md';
    const read = createToolCallDisplay({ name: 'read', status: 'error', output: { success: false, content: original } }, document);
    t.true(body(read)?.textContent?.includes(original));
});

test.serial('definicje narzędzi używają tm(): angielskie przy polskim UI, polskie przy trybie interface bez przeładowania', t => {
    setLocale('pl');
    setInstructionLanguage('en');

    const read = createReadTool();
    const write = createWriteTool();
    const search = createSearchTool();
    const gen = createGenerateImageTool();
    const appTool = createObsidianAppTool({} as never);

    t.true(read.description.startsWith('Read one file.'));
    t.true(write.description.startsWith('Create or edit a note of the user:'));
    t.true(search.description.startsWith('Search file contents.'));
    t.is(read.inputSchema.properties.path.description, 'Vault-relative path, or memory filename.');
    t.false(gen.description.includes('{{platforms}}'));
    t.true(gen.description.startsWith('Generate an image with the provider set in plugin settings.'));
    t.is(appTool.description, 'Inspect workspace tabs or open a vault file.');

    setInstructionLanguage('interface');
    t.true(read.description.startsWith('Przeczytaj jeden plik.'));
    t.true(write.description.startsWith('Utwórz lub zmień notatkę użytkownika:'));
    t.true(search.description.startsWith('Przeszukaj treść plików.'));
    t.is(read.inputSchema.properties.path.description, 'Ścieżka w vaultcie albo nazwa pliku pamięci.');
    t.true(gen.description.startsWith('Wygeneruj obraz dostawcą ustawionym w pluginie.'));
    t.is(appTool.description, 'Sprawdź karty lub otwórz plik vaulta.');
});

test.serial('parametry z usun_opis_parametru nie mają pola description w definicji', t => {
    setLocale('en');
    setInstructionLanguage('en');

    const addText = createAddTextToImageTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    for (const key of ['text', 'position', 'fontSize', 'fontFamily', 'shadow', 'shadowColor', 'bold', 'italic', 'outline', 'outlineColor', 'outlineWidth']) {
        t.false('description' in addText[key], `add_text_to_image.${key} nie powinien mieć description`);
    }
    t.is(addText.path.description, 'Source image path in the vault.');

    const artUpdate = createArtifactUpdateTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in artUpdate.id);
    t.false('description' in artUpdate.ops);

    const gen = createGenerateImageTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in gen.prompt);

    const komSend = createKomunikatorTools().find(tool => tool.name === 'kom_send')!.inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in komSend.content);

    const subAgent = createSubAgentTool({}).inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in subAgent.action);

    const subChanges = createSubagentChangesTool({} as never).inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in subChanges.action);
    t.false('description' in subChanges.draft_id);

    const webRead = createWebReadTool().inputSchema.properties as Record<string, Record<string, unknown>>;
    t.false('description' in webRead.url);

    const delegateTasks = createDelegateTool({}).inputSchema.properties.tasks.items.properties as Record<string, Record<string, unknown>>;
    for (const key of ['task', 'aspect', 'reason', 'context', 'context_mode']) {
        t.false('description' in delegateTasks[key], `delegate.tasks[].${key} nie powinien powtarzać opisu`);
    }
    t.is(delegateTasks.id.description, 'Required for every task once any depends_on is used.');
});

test.serial('stare parametry zniknęły z definicji, ale kod dalej przyjmuje je po cichu', async t => {
    const memSave = createMemorySaveTool();
    t.false('fact' in memSave.inputSchema.properties);

    const writtenMem = new Map<string, string>();
    const memRes = await memSave.execute(
        { fact: 'User prefers dark roast coffee' },
        {},
        {
            agentManager: {
                getActiveAgent: () => ({ name: 'Tester' }),
                getAgentMemory: () => ({
                    agentName: 'Tester',
                    paths: { brainNotes: '.pkm-assistant/agents/tester/memory/brain', brain: '.pkm-assistant/agents/tester/memory/brain.md' },
                    vault: {
                        adapter: {
                            exists: async (p: string) => writtenMem.has(p),
                            write: async (p: string, data: string) => { writtenMem.set(p, data); },
                        },
                    },
                }),
            },
        },
    ) as { success: boolean; path?: string };
    t.true(memRes.success);
    t.true(Boolean(memRes.path && writtenMem.get(memRes.path)?.includes('User prefers dark roast coffee')));

    const addText = createAddTextToImageTool();
    t.false('image_path' in addText.inputSchema.properties);
    t.is(addText.contextExtractor({ image_path: 'Attachments/photo.png' }).targetPath, 'Attachments/photo_text.png');
    const reads: string[] = [];
    const bytes = new Map<string, Uint8Array>();
    const prevBitmap = globalThis.createImageBitmap;
    const prevCanvas = globalThis.OffscreenCanvas;
    globalThis.createImageBitmap = (async () => ({ width: 10, height: 10, close() {} })) as typeof createImageBitmap;
    globalThis.OffscreenCanvas = class {
        getContext() { return { drawImage() {}, measureText: () => ({ width: 1 }), fillText() {} }; }
        async convertToBlob() { return new Blob([new Uint8Array([7])]); }
    } as unknown as typeof OffscreenCanvas;
    t.teardown(() => {
        globalThis.createImageBitmap = prevBitmap;
        globalThis.OffscreenCanvas = prevCanvas;
    });
    const agent = { name: 'Tester', permissions: { guidance_mode: true }, focusFolders: [] };
    const overlayRes = await addText.execute(
        { _invocationAgentName: 'Tester', image_path: 'Attachments/photo.png', text: 'hi' },
        {
            vault: {
                getAbstractFileByPath: (p: string) => (p === 'Attachments/photo.png' ? { path: p } : null),
                readBinary: async (file: { path: string }) => { reads.push(file.path); return new ArrayBuffer(4); },
                createBinary: async (p: string, data: ArrayBuffer) => { bytes.set(p, new Uint8Array(data)); },
                modifyBinary: async () => {},
                createFolder: async () => {},
                adapter: { exists: async () => false, readBinary: async () => new ArrayBuffer(4), writeBinary: async () => {}, mkdir: async () => {} },
            },
        } as never,
        {
            permissionSystem: new PermissionSystem(null as never, {} as never),
            agentManager: { getAgent: () => agent, getActiveAgent: () => agent },
        } as never,
    ) as { success: boolean; path?: string };
    t.true(overlayRes.success);
    t.deepEqual(reads, ['Attachments/photo.png']);
    t.is(overlayRes.path, 'Attachments/photo_text.png');

    const webSearch = createWebSearchTool();
    t.false('lang' in webSearch.inputSchema.properties);

    const seenTimeouts: Array<number | undefined> = [];
    const delegate = createDelegateTool({}, {
        makeRunner: () => ({
            runTask: async (_cfg: unknown, _task: string, _ctx: unknown, _model: unknown, opts?: { modelTimeout?: number }) => {
                seenTimeouts.push(opts?.modelTimeout);
                return { success: true, text: 'done' };
            },
        }) as never,
    });
    t.false('aspect_explicit' in delegate.inputSchema.properties);
    t.false('timeout_ms' in delegate.inputSchema.properties);
    t.false('aspect_explicit' in delegate.inputSchema.properties.tasks.items.properties);
    t.false('timeout_ms' in delegate.inputSchema.properties.tasks.items.properties);

    modelsTest.setChatModelFactory((deps) => ({
        providerId: deps.provider.info.id,
        modelId: deps.ctx.modelId,
        stream: async () => {},
        stopStream: () => {},
    }) as never);
    t.teardown(() => modelsTest.reset());
    const makeDelegatePlugin = () => ({
        agentManager: {
            getActiveAgent: () => ({ name: 'Lead', activeSubAgents: [{ name: 'ResearcherAlpha', role: 'researcher' }] }),
            getAgent: () => ({ name: 'Lead', activeSubAgents: [{ name: 'ResearcherAlpha', role: 'researcher' }] }),
            resolveSubAgentConfig: (name: string) => (name === 'ResearcherAlpha' ? { name, role: 'researcher' } : null),
        },
        env: {
            config: {
                chat: {
                    providers: { ollama: { info: { id: 'ollama' } } },
                    http: { send: async () => ({ status: 200, headers: {}, text: '', json: () => ({}) }) },
                    transport: { open: async () => ({ status: 200, headers: {}, body: '' }) },
                },
            },
            settings: {
                pkmAssistant: {
                    chat: { platform: 'ollama', hosts: { ollama: 'http://localhost:11434' } },
                    modelLibrary: { minion: [{ platform: 'ollama', model: 'm1', isDefault: true }] },
                },
            },
        },
        toolRegistry: {},
    });
    // `aspect_explicit: true` wymaga dokładnej nazwy (częściowa "Researcher" ma zostać odrzucona,
    // podczas gdy bez aspect_explicit dopasowałaby "ResearcherAlpha").
    const exactFail = await delegate.execute(
        { task: 'Check', aspect: 'Researcher', aspect_explicit: true, timeout_ms: 4321 } as never,
        {},
        makeDelegatePlugin() as never,
    ) as { success: boolean; error?: string };
    t.false(exactFail.success);
    t.regex(exactFail.error ?? '', /Researcher/);

    // `timeout_ms` w tasks[] i `aspect_explicit` w tasks[] nadal działają po cichu.
    const batch = await delegate.execute(
        {
            tasks: [
                { task: 'A', aspect: 'Researcher', aspect_explicit: true, timeout_ms: 4321 },
            ],
        } as never,
        {},
        makeDelegatePlugin() as never,
    ) as { success: boolean; results?: Array<{ success: boolean; error?: string }> };
    t.false(batch.success);
    t.regex(batch.results?.[0]?.error ?? '', /Researcher/);

    // Udane wywołania z `timeout_ms` (górnym i w `tasks[]`) nadal przekazują budżet do runnera.
    const timedSingle = await delegate.execute(
        { task: 'Check', aspect: 'ResearcherAlpha', aspect_explicit: true, timeout_ms: 4321 } as never,
        {},
        makeDelegatePlugin() as never,
    ) as { success: boolean };
    t.true(timedSingle.success);

    const timedBatch = await delegate.execute(
        { tasks: [{ task: 'Check', aspect: 'ResearcherAlpha', aspect_explicit: true, timeout_ms: 5432 }] } as never,
        {},
        makeDelegatePlugin() as never,
    ) as { success: boolean };
    t.true(timedBatch.success);
    t.deepEqual(seenTimeouts, [4321, 5432]);
});
