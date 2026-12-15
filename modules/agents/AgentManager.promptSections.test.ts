import test from 'ava';
import { register } from 'node:module';
import { setLocale } from '../../core/i18n/index.js';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const { AgentManager } = await import('./AgentManager.js');
const { Agent } = await import('./Agent.js');
const { PromptBuilder } = await import('../prompts/index.js');

function createManager(disabledPromptSections?: string[]) {
    const settings = disabledPromptSections
        ? { pkmAssistant: { disabledPromptSections } }
        : { pkmAssistant: {} };
    return new AgentManager({ adapter: {}, getName: () => 'TestVault' } as never, settings as never);
}

function makeMemoryVault(initialFiles: Record<string, string> = {}) {
    const files = new Map<string, string>(Object.entries(initialFiles));
    const folders = new Set<string>(['.pkm-assistant', '.pkm-assistant/agents']);
    return {
        adapter: {
            async exists(path: string) {
                return files.has(path) || folders.has(path) || [...files.keys()].some(p => p.startsWith(`${path}/`));
            },
            async read(path: string) {
                const v = files.get(path);
                if (v === undefined) throw new Error(`ENOENT: ${path}`);
                return v;
            },
            async write(path: string, content: string) { files.set(path, content); },
            async mkdir(path: string) { folders.add(path); },
            async list(path: string) {
                const prefix = `${path}/`;
                return {
                    files: [...files.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/')),
                    folders: [...folders].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/')),
                };
            },
            async remove(path: string) { files.delete(path); },
            async rmdir(path: string) { folders.delete(path); },
        },
        getName: () => 'TestVault',
    };
}

test.serial('POP-AGENTS-03: getActiveSystemPromptWithMemory excludes section disabled in agent.prompt_overrides.disabledSections', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        personality: 'UNIQUE_ADA_PERSONALITY_MARKER',
        prompt_overrides: { disabledSections: ['rules'] },
    });
    manager.agents.set('Ada', ada);
    manager.activeAgent = ada;

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatPrompt.includes('## Rules'), 'disabled section header must be omitted from chat prompt');
    t.true(chatPrompt.includes('## Environment'), 'enabled section header must remain in chat prompt');
    t.true(chatPrompt.includes('## Permissions and Restrictions'), 'permissions section must remain in chat prompt');
    t.true(chatPrompt.includes('UNIQUE_ADA_PERSONALITY_MARKER'), 'personality must remain in chat prompt');

    const syncPrompt = manager.getActiveSystemPrompt();
    t.false(syncPrompt.includes('## Rules'), 'disabled section header must be omitted from getActiveSystemPrompt');
    t.true(syncPrompt.includes('## Environment'));

    const inspector = await manager.getPromptInspectorDataForAgent('Ada');
    const rulesSection = inspector.sections.find(s => s.key === 'rules');
    const envSection = inspector.sections.find(s => s.key === 'environment');
    t.is(rulesSection?.enabled, false, 'inspector without extraContext must show agent-disabled section as disabled');
    t.is(envSection?.enabled, true);

    const inspectorMerged = await manager.getPromptInspectorDataForAgent('Ada', { disabledPromptSections: ['rules'] });
    const inspectorPrompt = inspectorMerged.sections.filter(s => s.enabled).map(s => s.content).join('\n\n');
    t.false(inspectorPrompt.includes('## Rules'));
    t.true(inspectorPrompt.includes('## Environment'));
});

test.serial('POP-AGENTS-03: global and per-agent disabledSections merge as union without duplicates', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager(['environment', 'rules']);
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['rules', 'permissions'] },
    });
    manager.agents.set('Ada', ada);

    const baseContext = manager._buildBaseContext(ada);
    t.deepEqual(
        [...(baseContext.disabledPromptSections || [])].sort(),
        ['environment', 'permissions', 'rules'],
    );
    t.is(baseContext.disabledPromptSections?.length, 3, 'duplicate section key must not appear twice');

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatPrompt.includes('## Environment'));
    t.false(chatPrompt.includes('## Rules'));
    t.false(chatPrompt.includes('## Permissions and Restrictions'));
    t.true(chatPrompt.includes('## How to work - decision tree'));
});

test.serial('POP-AGENTS-03: empty agent disabledSections preserves global-only and default behavior', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const managerWithGlobal = createManager(['environment']);
    t.teardown(() => managerWithGlobal.dispose());

    const emptyListAgent = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: [] },
    });
    const noOverridesAgent = new Agent({ name: 'Borys' });
    managerWithGlobal.agents.set('Ada', emptyListAgent);
    managerWithGlobal.agents.set('Borys', noOverridesAgent);

    const promptAda = await managerWithGlobal.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(promptAda.includes('## Environment'));
    t.true(promptAda.includes('## Rules'));
    t.true(promptAda.includes('## Permissions and Restrictions'));

    const promptBorys = await managerWithGlobal.getActiveSystemPromptWithMemory({}, 'Borys');
    t.false(promptBorys.includes('## Environment'));
    t.true(promptBorys.includes('## Rules'));

    const managerNoGlobal = createManager();
    t.teardown(() => managerNoGlobal.dispose());
    managerNoGlobal.agents.set('Ada', emptyListAgent);
    const promptAllEnabled = await managerNoGlobal.getActiveSystemPromptWithMemory({}, 'Ada');
    t.true(promptAllEnabled.includes('## Environment'));
    t.true(promptAllEnabled.includes('## Rules'));
    t.true(promptAllEnabled.includes('## Permissions and Restrictions'));
});

test.serial('POP-AGENTS-03: section disabled on agent A does not leak to agent B', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const agentA = new Agent({
        name: 'AgentA',
        prompt_overrides: { disabledSections: ['rules'] },
    });
    const agentB = new Agent({
        name: 'AgentB',
        prompt_overrides: {},
    });
    manager.agents.set('AgentA', agentA);
    manager.agents.set('AgentB', agentB);
    manager.activeAgent = agentA;

    const promptA = await manager.getActiveSystemPromptWithMemory({}, 'AgentA');
    const promptB = await manager.getActiveSystemPromptWithMemory({}, 'AgentB');

    t.false(promptA.includes('## Rules'));
    t.true(promptB.includes('## Rules'), 'section disabled on AgentA must still be present for AgentB');
    t.true(promptB.includes('## Environment'));
});

test.serial('POP-AGENTS-03: Agent.getSystemPrompt and getPromptSections apply agent.promptOverrides.disabledSections directly', t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['rules'] },
    });

    const directPrompt = ada.getSystemPrompt({ vaultName: 'TestVault', currentDate: '2026-12-14' });
    t.false(directPrompt.includes('## Rules'), 'direct Agent.getSystemPrompt must exclude agent-disabled section');
    t.true(directPrompt.includes('## Environment'));

    const mergedPrompt = ada.getSystemPrompt({
        vaultName: 'TestVault',
        currentDate: '2026-12-14',
        disabledPromptSections: ['environment', 'rules'],
    });
    t.false(mergedPrompt.includes('## Rules'));
    t.false(mergedPrompt.includes('## Environment'));
    t.true(mergedPrompt.includes('## Permissions and Restrictions'));

    const { sections } = ada.getPromptSections({ vaultName: 'TestVault', currentDate: '2026-12-14' });
    t.is(sections.find(s => s.key === 'rules')?.enabled, false);
    t.is(sections.find(s => s.key === 'environment')?.enabled, true);
});

test.serial('POP-AGENTS-03: getPromptInspectorDataForAgent honors explicit live-preview disabledPromptSections override', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['rules'] },
    });
    manager.agents.set('Ada', ada);

    const unsavedReenabled = await manager.getPromptInspectorDataForAgent('Ada', { disabledPromptSections: [] });
    t.is(unsavedReenabled.sections.find(s => s.key === 'rules')?.enabled, true);

    const unsavedExtraDisabled = await manager.getPromptInspectorDataForAgent('Ada', {
        disabledPromptSections: ['rules', 'environment'],
    });
    t.is(unsavedExtraDisabled.sections.find(s => s.key === 'rules')?.enabled, false);
    t.is(unsavedExtraDisabled.sections.find(s => s.key === 'environment')?.enabled, false);
    t.is(unsavedExtraDisabled.sections.find(s => s.key === 'permissions')?.enabled, true);

    const savedDefault = await manager.getPromptInspectorDataForAgent('Ada');
    t.is(savedDefault.sections.find(s => s.key === 'rules')?.enabled, false);
    t.is(savedDefault.sections.find(s => s.key === 'environment')?.enabled, true);
});

test.serial('POP-AGENTS-03: disabling memory section per-agent or globally excludes memoryContext in getSystemPrompt, chat, and inspector', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const adaDisabledMem = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['memory'] },
    });
    const adaEnabledMem = new Agent({ name: 'Ada' });

    const directDisabled = adaDisabledMem.getSystemPrompt({
        vaultName: 'TestVault',
        currentDate: '2026-12-14',
        memoryContext: 'MARKER_MEM',
    });
    t.false(directDisabled.includes('MARKER_MEM'), 'memory disabled per-agent must omit MARKER_MEM');

    const directEnabled = adaEnabledMem.getSystemPrompt({
        vaultName: 'TestVault',
        currentDate: '2026-12-14',
        memoryContext: 'MARKER_MEM',
    });
    t.true(directEnabled.includes('MARKER_MEM'), 'agent without memory override must include MARKER_MEM');

    const managerAgentOverride = createManager();
    t.teardown(() => managerAgentOverride.dispose());
    managerAgentOverride.agents.set('Ada', adaDisabledMem);
    managerAgentOverride.agentMemories.set('Ada', { getMemoryContext: async () => 'MARKER_MEM' } as never);

    const chatDisabled = await managerAgentOverride.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatDisabled.includes('MARKER_MEM'), 'chat prompt must omit MARKER_MEM when memory is disabled per-agent');

    const inspectorAgentOverride = await managerAgentOverride.getPromptInspectorDataForAgent('Ada');
    const memSecAgent = inspectorAgentOverride.sections.find(s => s.key === 'memory');
    t.is(memSecAgent?.enabled, false, 'inspector must report memory section as disabled for per-agent override');

    const managerGlobalOverride = createManager(['memory']);
    t.teardown(() => managerGlobalOverride.dispose());
    managerGlobalOverride.agents.set('Ada', adaEnabledMem);
    managerGlobalOverride.agentMemories.set('Ada', { getMemoryContext: async () => 'MARKER_MEM' } as never);

    const chatGlobalDisabled = await managerGlobalOverride.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatGlobalDisabled.includes('MARKER_MEM'), 'chat prompt must omit MARKER_MEM when memory is disabled globally');

    const inspectorGlobalOverride = await managerGlobalOverride.getPromptInspectorDataForAgent('Ada');
    const memSecGlobal = inspectorGlobalOverride.sections.find(s => s.key === 'memory');
    t.is(memSecGlobal?.enabled, false, 'inspector must report memory section as disabled for global override');
});

test.serial('POP-AGENTS-03: unknown section keys alongside valid ones disable valid section without throwing', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['nonexistent_key', 'rules'] },
    });
    manager.agents.set('Ada', ada);

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatPrompt.includes('## Rules'));
    t.true(chatPrompt.includes('## Environment'));

    const directPrompt = ada.getSystemPrompt({ vaultName: 'TestVault', currentDate: '2026-12-14' });
    t.false(directPrompt.includes('## Rules'));
    t.true(directPrompt.includes('## Environment'));
});

test.serial('POP-AGENTS-03: non-array disabledSections and mixed-type arrays are safely ignored/filtered', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const malformedValues: unknown[] = ['rules', null, 42, { rules: true }];
    for (const raw of malformedValues) {
        const manager = createManager();
        t.teardown(() => manager.dispose());

        const ada = new Agent({
            name: 'Ada',
            prompt_overrides: { disabledSections: raw as unknown as string[] },
        });
        manager.agents.set('Ada', ada);

        const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
        t.true(chatPrompt.includes('## Rules'), `non-array ${String(raw)} must not disable rules`);
        t.true(chatPrompt.includes('## Environment'));

        const inspector = await manager.getPromptInspectorDataForAgent('Ada');
        t.is(inspector.sections.find(s => s.key === 'rules')?.enabled, true);
    }

    const mixedManager = createManager();
    t.teardown(() => mixedManager.dispose());
    const mixedAda = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['rules', 42, null] as unknown as string[] },
    });
    mixedManager.agents.set('Ada', mixedAda);

    const mixedChatPrompt = await mixedManager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(mixedChatPrompt.includes('## Rules'));
    t.true(mixedChatPrompt.includes('## Environment'));
});

test.serial('POP-AGENTS-03: built-in Jaskier respects jaskier_overrides.yaml disabledSections and works without overrides', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const defaultVault = makeMemoryVault();
    const defaultManager = new AgentManager(defaultVault as never, { pkmAssistant: {} } as never);
    t.teardown(() => defaultManager.dispose());
    await defaultManager.initialize();

    const defaultPrompt = await defaultManager.getActiveSystemPromptWithMemory({}, 'Jaskier');
    t.true(defaultPrompt.includes('## Rules'));
    t.true(defaultPrompt.includes('## Environment'));

    const overrideVault = makeMemoryVault({
        '.pkm-assistant/agents/jaskier_overrides.yaml': [
            'access_policy_version: 2',
            'prompt_overrides:',
            '  disabledSections:',
            '    - rules',
            '',
        ].join('\n'),
    });
    const overrideManager = new AgentManager(overrideVault as never, { pkmAssistant: {} } as never);
    t.teardown(() => overrideManager.dispose());
    await overrideManager.initialize();

    const overriddenPrompt = await overrideManager.getActiveSystemPromptWithMemory({}, 'Jaskier');
    t.false(overriddenPrompt.includes('## Rules'));
    t.true(overriddenPrompt.includes('## Environment'));

    const overriddenInspector = await overrideManager.getPromptInspectorDataForAgent('Jaskier');
    t.is(overriddenInspector.sections.find(s => s.key === 'rules')?.enabled, false);
    t.is(overriddenInspector.sections.find(s => s.key === 'environment')?.enabled, true);
});

test.serial('POP-AGENTS-03: inspector context without disabledPromptSections keeps agent overrides active and supports overrideDisabledPromptSections: false', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['rules'] },
    });
    manager.agents.set('Ada', ada);

    const otherContextInspector = await manager.getPromptInspectorDataForAgent('Ada', { isLocalModel: true });
    t.is(otherContextInspector.sections.find(s => s.key === 'rules')?.enabled, false);
    t.is(otherContextInspector.sections.find(s => s.key === 'environment')?.enabled, true);

    const mergedExplicitFalse = await manager.getPromptInspectorDataForAgent('Ada', {
        disabledPromptSections: ['environment'],
        overrideDisabledPromptSections: false,
    });
    t.is(mergedExplicitFalse.sections.find(s => s.key === 'rules')?.enabled, false);
    t.is(mergedExplicitFalse.sections.find(s => s.key === 'environment')?.enabled, false);
    t.is(mergedExplicitFalse.sections.find(s => s.key === 'permissions')?.enabled, true);
});

test.serial('POP-AGENTS-03: getActiveSystemPromptWithMemory merges explicit context.disabledPromptSections with agent list', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['rules'] },
    });
    manager.agents.set('Ada', ada);

    const promptNoExtra = await manager.getActiveSystemPromptWithMemory({ isLocalModel: true }, 'Ada');
    t.false(promptNoExtra.includes('## Rules'));
    t.true(promptNoExtra.includes('## Environment'));

    const promptWithExtra = await manager.getActiveSystemPromptWithMemory(
        { disabledPromptSections: ['environment'], isLocalModel: true },
        'Ada',
    );
    t.false(promptWithExtra.includes('## Rules'));
    t.false(promptWithExtra.includes('## Environment'));
    t.true(promptWithExtra.includes('## Permissions and Restrictions'));
});

test.serial('POP-AGENTS-03: reading and merging disabledPromptSections never mutates global settings or agent arrays', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const globalDisabled = ['environment'];
    const manager = createManager(globalDisabled);
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['rules'] },
    });
    manager.agents.set('Ada', ada);
    manager.activeAgent = ada;

    manager._buildBaseContext(ada);
    await manager.getActiveSystemPromptWithMemory({ disabledPromptSections: ['permissions'] }, 'Ada');
    manager.getActiveSystemPrompt({ disabledPromptSections: ['decision_tree'] });
    await manager.getPromptInspectorDataForAgent('Ada');
    await manager.getPromptInspectorDataForAgent('Ada', { disabledPromptSections: [] });
    ada.getSystemPrompt({ vaultName: 'TestVault', currentDate: '2026-12-14', disabledPromptSections: ['permissions'] });
    ada.getPromptSections({ vaultName: 'TestVault', currentDate: '2026-12-14', disabledPromptSections: ['permissions'] });

    t.deepEqual(globalDisabled, ['environment']);
    t.is(globalDisabled.length, 1);
    t.deepEqual(ada.promptOverrides.disabledSections, ['rules']);
    t.is((ada.promptOverrides.disabledSections as string[]).length, 1);
});

test.serial('POP-AGENTS-03: required section listed in agent disabledSections remains enabled in prompt', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const origBuild = PromptBuilder.prototype.build;
    PromptBuilder.prototype.build = function (agent, context) {
        origBuild.call(this, agent, context);
        const identity = this.sections.get('identity');
        if (identity) identity.required = true;
        return this;
    };
    t.teardown(() => { PromptBuilder.prototype.build = origBuild; });

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada',
        prompt_overrides: { disabledSections: ['identity', 'rules'] },
    });
    manager.agents.set('Ada', ada);

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.true(chatPrompt.includes('You are Ada'), 'required identity section must stay in chat prompt');
    t.false(chatPrompt.includes('## Rules'), 'non-required rules section must still be disabled');

    const inspector = await manager.getPromptInspectorDataForAgent('Ada');
    const identitySec = inspector.sections.find(s => s.key === 'identity');
    const rulesSec = inspector.sections.find(s => s.key === 'rules');
    t.is(identitySec?.required, true);
    t.is(identitySec?.enabled, true);
    t.is(rulesSec?.enabled, false);
});
