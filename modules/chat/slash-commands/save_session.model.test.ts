/** Którym modelem idą propozycje z `/save session`, a którym konsolidacja uruchomiona po zapisie. */
import test from 'ava';
import { runSaveSessionFlow } from './save_session.js';
import { SaveSessionModal } from '../SaveSessionModal.js';
import { _setModalClassForTests } from '../consolidationRunner.js';
import { ArchiveWorkflow, SaveSessionWorkflow, memoryOpsCenter } from '../../memory/index.js';
import { CHAT_PROVIDERS, clearModelCache, createModelForRole } from '../../models/index.js';
import type { ChatModel } from '../../models/index.js';

type Dynamic = any;
const GROQ = { platform: 'groq', model: 'openai/gpt-oss-120b' };

async function save(modelChoice?: Dynamic, apiKeys: Record<string, string> = { openai: 'k', groq: 'k' }, main = { platform: 'openai', model: 'gpt-5' }, account = 'signed_out', usage: Dynamic = null) {
    clearModelCache();
    const env = {
        settings: { pkmAssistant: { modelLibrary: { main: [{ ...main, isDefault: true }] }, chat: { apiKeys } } },
        config: { chat: { accounts: { chatgpt: { state: () => account, models: () => undefined, connect: () => undefined, signature: () => 'konto' } }, providers: CHAT_PROVIDERS, http: { send: async () => { throw new Error('offline'); } }, transport: { open: async () => { throw new Error('offline'); } } } },
    };
    const agent = { name: 'Mira' };
    const chatModel = createModelForRole({ env } as Dynamic, 'main', agent);
    const notes = Array.from({ length: 25 }, (_, i) => ({ filename: `${i}.md`, name: `n${i}` }));
    const files = new Map<string, string>();
    const memory = {
        agentName: 'Mira', activeSessionPath: 'a.md', _persistActiveSession: async () => {}, startActiveSession: async () => 'b.md',
        stateManager: { read: async () => ({}) }, listBrainNotes: async () => notes, listArchiveSessions: async () => [],
        listUncoveredL1s: async () => [], listUncoveredL2s: async () => [],
        paths: {}, vault: { adapter: { list: async () => ({ files: [], folders: [] }), exists: async (path: string) => files.has(path),
            read: async (path: string) => files.get(path) ?? '', write: async (path: string, data: string) => { files.set(path, data); } } },
    };
    const used: { proposals?: ChatModel | null; consolidation?: ChatModel | null } = {};
    const original = { prepare: SaveSessionWorkflow.prototype.prepareProposals, apply: SaveSessionWorkflow.prototype.applyDecision,
        prompt: SaveSessionModal.prototype.prompt, run: ArchiveWorkflow.prototype.runWithRun };
    SaveSessionWorkflow.prototype.prepareProposals = async function (this: Dynamic) {
        used.proposals = this.model;
        return { sessionPath: 'a.md', messages: [], notes: [], brainUpdates: [], handoff: '', llmDriven: false, messageCount: 1, usage };
    } as Dynamic;
    SaveSessionWorkflow.prototype.applyDecision = (async () => ({ cancelled: false, action: 'archive', notesCreated: [], brainChanged: false,
        archivedPath: 'x.md', shouldTriggerArchive: true, consolidationInclude: { sessions: true, dedup: true } })) as Dynamic;
    SaveSessionModal.prototype.prompt = (() => new Promise(resolve => setTimeout(() => resolve({ action: 'archive', notes: [], brainUpdates: [] }), 5))) as Dynamic;
    const consolidated = new Promise<void>(resolve => {
        ArchiveWorkflow.prototype.runWithRun = async function (this: Dynamic, run: Dynamic) { used.consolidation = this.model; resolve(); return run; } as Dynamic;
    });
    _setModalClassForTests(class { open() {} close() {} } as Dynamic);
    try {
        await runSaveSessionFlow({
            view: { app: {}, chatTabs: [{ isActive: true, sessionPath: 'a.md' }], rollingWindow: { messages: [{ role: 'user', content: 'x' }], modelChoice },
                _createRollingWindow: () => ({ messages: [] }), _renderTabBar() {}, _stopConversationWork: async () => {}, _saveForArchive: async () => 'a.md' } as Dynamic,
            plugin: { env, settings: env.settings, agentManager: { getActiveMemory: () => memory, getActiveAgent: () => agent } } as Dynamic,
        });
        await Promise.race([consolidated, new Promise(resolve => setTimeout(resolve, 200))]);
    } finally {
        SaveSessionWorkflow.prototype.prepareProposals = original.prepare;
        SaveSessionWorkflow.prototype.applyDecision = original.apply;
        SaveSessionModal.prototype.prompt = original.prompt;
        ArchiveWorkflow.prototype.runWithRun = original.run;
        _setModalClassForTests(null);
        if (memoryOpsCenter.getActiveRun()) memoryOpsCenter.finishRun();
    }
    return { used, chatModel, files };
}

test.serial('bez wyboru obie prace idą modelem domyślnym, na osobnej instancji niż czat', async t => {
    const { used, chatModel } = await save();
    t.is(used.proposals?.modelId, 'gpt-5');
    t.is(used.consolidation?.modelId, 'gpt-5');
    // Wspólna instancja oznaczałaby, że Stop w czacie przerywa zapis sesji i odwrotnie.
    t.not(used.proposals, chatModel);
});

test.serial('propozycje idą modelem rozmowy, konsolidacja zostaje przy domyślnym', async t => {
    const { used } = await save({ model: GROQ });
    t.deepEqual([used.proposals?.providerId, used.proposals?.modelId], ['groq', GROQ.model]);
    t.deepEqual([used.consolidation?.providerId, used.consolidation?.modelId], ['openai', 'gpt-5']);
});

test.serial('niedostępny model rozmowy: propozycje bez modelu, nie cudzym', async t => {
    const { used } = await save({ model: GROQ }, { openai: 'k' });
    t.is(used.proposals, null);
    t.is(used.consolidation?.modelId, 'gpt-5');
});

test.serial('ChatGPT bez logowania: ani propozycje, ani konsolidacja nie biorą innego modelu, a podsumowania czekają', async t => {
    const gpt = { platform: 'chatgpt', model: 'gpt-6.2-sol' };
    const byDefault = await save(undefined, undefined, gpt);
    t.is(byDefault.used.proposals, null);
    t.false('consolidation' in byDefault.used, 'bez modelu powstałyby na stałe sklejone podsumowania');
    const chosen = await save({ model: gpt });
    t.is(chosen.used.proposals, null);
    t.is(chosen.used.consolidation?.modelId, 'gpt-5', 'konsolidacja zawsze idzie modelem domyślnym');
});

for (const [platform, cost] of [['openai', 7], ['chatgpt', 0]] as const) {
    test.serial(`zapis sesji księguje koszt tylko przy kluczu API: ${platform}`, async t => {
        const { used, files } = await save(undefined, undefined, { platform, model: 'gpt-6.2-sol' }, 'available',
            { prompt_tokens: 1_000_000, completion_tokens: 500_000 });
        t.is(used.proposals?.providerId, platform);
        const entry = JSON.parse(files.get('.pkm-assistant/cost_log.jsonl')!);
        t.like(entry, { role: 'save-session', model: 'gpt-6.2-sol', input_tokens: 1_000_000, output_tokens: 500_000, cost_usd: cost });
    });
}
