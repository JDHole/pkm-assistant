import test from 'ava';
import { register } from 'node:module';
import { setInstructionLanguage, setLocale, t as translate, tm } from '../../core/i18n/index.js';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const { AgentManager } = await import('./AgentManager.js');
const { Agent } = await import('./Agent.js');
const { collectUserRules, factoryPromptFingerprint } = await import('../prompts/index.js');

const persona = 'PERSONA_MARKER';
const delegation = () => tm('prompt.section.delegation');
const workspace = () => tm('prompt.heading.workspace');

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
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality'] },
    });
    manager.agents.set('Ada', ada);
    manager.activeAgent = ada;

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatPrompt.includes(persona), 'disabled section header must be omitted from chat prompt');
    t.true(chatPrompt.includes(delegation()), 'enabled section header must remain in chat prompt');
    t.true(chatPrompt.includes(workspace()), 'permissions section must remain in chat prompt');

    const syncPrompt = manager.getActiveSystemPrompt();
    t.false(syncPrompt.includes(persona), 'disabled section header must be omitted from getActiveSystemPrompt');
    t.true(syncPrompt.includes(delegation()));

    const inspector = await manager.getPromptInspectorDataForAgent('Ada');
    const rulesSection = inspector.sections.find(s => s.key === 'personality');
    const envSection = inspector.sections.find(s => s.key === 'delegation');
    t.is(rulesSection?.enabled, false, 'inspector without extraContext must show agent-disabled section as disabled');
    t.is(envSection?.enabled, true);

    const inspectorMerged = await manager.getPromptInspectorDataForAgent('Ada', { disabledPromptSections: ['personality'] });
    const inspectorPrompt = inspectorMerged.sections.filter(s => s.enabled).map(s => s.content).join('\n\n');
    t.false(inspectorPrompt.includes(persona));
    t.true(inspectorPrompt.includes(delegation()));
});

test.serial('POP-AGENTS-03: global and per-agent disabledSections merge as union without duplicates', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager(['delegate_guide', 'personality']);
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality', 'workspace'] },
    });
    manager.agents.set('Ada', ada);

    const baseContext = manager._buildBaseContext(ada);
    t.deepEqual(
        [...(baseContext.disabledPromptSections || [])].sort(),
        ['delegate_guide', 'personality', 'workspace'],
    );
    t.is(baseContext.disabledPromptSections?.length, 3, 'duplicate section key must not appear twice');

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatPrompt.includes(delegation()));
    t.false(chatPrompt.includes(persona));
    t.true(chatPrompt.includes(workspace()));
});

test.serial('POP-AGENTS-03: empty agent disabledSections preserves global-only and default behavior', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const managerWithGlobal = createManager(['delegate_guide']);
    t.teardown(() => managerWithGlobal.dispose());

    const emptyListAgent = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: [] },
    });
    const noOverridesAgent = new Agent({ name: 'Borys', personality: persona });
    managerWithGlobal.agents.set('Ada', emptyListAgent);
    managerWithGlobal.agents.set('Borys', noOverridesAgent);

    const promptAda = await managerWithGlobal.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(promptAda.includes(delegation()));
    t.true(promptAda.includes(persona));
    t.true(promptAda.includes(workspace()));

    const promptBorys = await managerWithGlobal.getActiveSystemPromptWithMemory({}, 'Borys');
    t.false(promptBorys.includes(delegation()));
    t.true(promptBorys.includes(persona));

    const managerNoGlobal = createManager();
    t.teardown(() => managerNoGlobal.dispose());
    managerNoGlobal.agents.set('Ada', emptyListAgent);
    const promptAllEnabled = await managerNoGlobal.getActiveSystemPromptWithMemory({}, 'Ada');
    t.true(promptAllEnabled.includes(delegation()));
    t.true(promptAllEnabled.includes(persona));
    t.true(promptAllEnabled.includes(workspace()));
});

test.serial('POP-AGENTS-03: section disabled on agent A does not leak to agent B', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const agentA = new Agent({
        name: 'AgentA', personality: persona,
        prompt_overrides: { disabledSections: ['personality'] },
    });
    const agentB = new Agent({
        name: 'AgentB', personality: persona,
        prompt_overrides: {},
    });
    manager.agents.set('AgentA', agentA);
    manager.agents.set('AgentB', agentB);
    manager.activeAgent = agentA;

    const promptA = await manager.getActiveSystemPromptWithMemory({}, 'AgentA');
    const promptB = await manager.getActiveSystemPromptWithMemory({}, 'AgentB');

    t.false(promptA.includes(persona));
    t.true(promptB.includes(persona), 'section disabled on AgentA must still be present for AgentB');
    t.true(promptB.includes(delegation()));
});

test.serial('POP-AGENTS-03: Agent.getSystemPrompt and getPromptSections apply agent.promptOverrides.disabledSections directly', t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const ada = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality'] },
    });

    const directPrompt = ada.getSystemPrompt({ vaultName: 'TestVault', currentDate: '2026-12-14' });
    t.false(directPrompt.includes(persona), 'direct Agent.getSystemPrompt must exclude agent-disabled section');
    t.true(directPrompt.includes(delegation()));

    const mergedPrompt = ada.getSystemPrompt({
        vaultName: 'TestVault',
        currentDate: '2026-12-14',
        disabledPromptSections: ['delegate_guide', 'personality'],
    });
    t.false(mergedPrompt.includes(persona));
    t.false(mergedPrompt.includes(delegation()));
    t.true(mergedPrompt.includes(workspace()));

    const { sections } = ada.getPromptSections({ vaultName: 'TestVault', currentDate: '2026-12-14' });
    t.is(sections.find(s => s.key === 'personality')?.enabled, false);
    t.is(sections.find(s => s.key === 'delegation')?.enabled, true);
});

test.serial('POP-AGENTS-03: getPromptInspectorDataForAgent honors explicit live-preview disabledPromptSections override', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality'] },
    });
    manager.agents.set('Ada', ada);

    const unsavedReenabled = await manager.getPromptInspectorDataForAgent('Ada', { disabledPromptSections: [] });
    t.is(unsavedReenabled.sections.find(s => s.key === 'personality')?.enabled, true);

    const unsavedExtraDisabled = await manager.getPromptInspectorDataForAgent('Ada', {
        disabledPromptSections: ['personality', 'delegate_guide'],
    });
    t.is(unsavedExtraDisabled.sections.find(s => s.key === 'personality')?.enabled, false);
    t.is(unsavedExtraDisabled.sections.find(s => s.key === 'delegation')?.enabled, false);
    t.is(unsavedExtraDisabled.sections.find(s => s.key === 'workspace')?.enabled, true);

    const savedDefault = await manager.getPromptInspectorDataForAgent('Ada');
    t.is(savedDefault.sections.find(s => s.key === 'personality')?.enabled, false);
    t.is(savedDefault.sections.find(s => s.key === 'delegation')?.enabled, true);
});

test.serial('POP-AGENTS-03: disabling memory section per-agent or globally excludes memoryContext in getSystemPrompt, chat, and inspector', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const adaDisabledMem = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['memory'] },
    });
    const adaEnabledMem = new Agent({ name: 'Ada', personality: persona });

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
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['nonexistent_key', 'personality'] },
    });
    manager.agents.set('Ada', ada);

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(chatPrompt.includes(persona));
    t.true(chatPrompt.includes(delegation()));

    const directPrompt = ada.getSystemPrompt({ vaultName: 'TestVault', currentDate: '2026-12-14' });
    t.false(directPrompt.includes(persona));
    t.true(directPrompt.includes(delegation()));
});

test.serial('POP-AGENTS-03: non-array disabledSections and mixed-type arrays are safely ignored/filtered', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const malformedValues: unknown[] = ['personality', null, 42, { rules: true }];
    for (const raw of malformedValues) {
        const manager = createManager();
        t.teardown(() => manager.dispose());

        const ada = new Agent({
            name: 'Ada', personality: persona,
            prompt_overrides: { disabledSections: raw as unknown as string[] },
        });
        manager.agents.set('Ada', ada);

        const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
        t.true(chatPrompt.includes(persona), `non-array ${String(raw)} must not disable the persona`);
        t.true(chatPrompt.includes(delegation()));

        const inspector = await manager.getPromptInspectorDataForAgent('Ada');
        t.is(inspector.sections.find(s => s.key === 'personality')?.enabled, true);
    }

    const mixedManager = createManager();
    t.teardown(() => mixedManager.dispose());
    const mixedAda = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality', 42, null] as unknown as string[] },
    });
    mixedManager.agents.set('Ada', mixedAda);

    const mixedChatPrompt = await mixedManager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.false(mixedChatPrompt.includes(persona));
    t.true(mixedChatPrompt.includes(delegation()));
});

test.serial('POP-AGENTS-03: built-in Jaskier respects jaskier_overrides.yaml disabledSections and works without overrides', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const defaultVault = makeMemoryVault();
    const defaultManager = new AgentManager(defaultVault as never, { pkmAssistant: {} } as never);
    t.teardown(() => defaultManager.dispose());
    await defaultManager.initialize();

    const defaultPrompt = await defaultManager.getActiveSystemPromptWithMemory({}, 'Jaskier');
    const defaultPersona = defaultManager.getAgent('Jaskier')?.personality;
    if (!defaultPersona) throw new Error('Missing built-in persona');
    t.true(defaultPrompt.includes(defaultPersona));
    t.true(defaultPrompt.includes(delegation()));

    const overrideVault = makeMemoryVault({
        '.pkm-assistant/agents/jaskier_overrides.yaml': [
            'access_policy_version: 2',
            'prompt_overrides:',
            '  disabledSections:',
            '    - personality',
            '',
        ].join('\n'),
    });
    const overrideManager = new AgentManager(overrideVault as never, { pkmAssistant: {} } as never);
    t.teardown(() => overrideManager.dispose());
    await overrideManager.initialize();

    const overriddenPrompt = await overrideManager.getActiveSystemPromptWithMemory({}, 'Jaskier');
    t.false(overriddenPrompt.includes(defaultPersona));
    t.true(overriddenPrompt.includes(delegation()));

    const overriddenInspector = await overrideManager.getPromptInspectorDataForAgent('Jaskier');
    t.is(overriddenInspector.sections.find(s => s.key === 'personality')?.enabled, false);
    t.is(overriddenInspector.sections.find(s => s.key === 'delegation')?.enabled, true);
});

test.serial('POP-AGENTS-03: inspector context without disabledPromptSections keeps agent overrides active and supports overrideDisabledPromptSections: false', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality'] },
    });
    manager.agents.set('Ada', ada);

    const otherContextInspector = await manager.getPromptInspectorDataForAgent('Ada', { isLocalModel: true });
    t.is(otherContextInspector.sections.find(s => s.key === 'personality')?.enabled, false);
    t.is(otherContextInspector.sections.find(s => s.key === 'delegation')?.enabled, true);

    const mergedExplicitFalse = await manager.getPromptInspectorDataForAgent('Ada', {
        disabledPromptSections: ['delegate_guide'],
        overrideDisabledPromptSections: false,
    });
    t.is(mergedExplicitFalse.sections.find(s => s.key === 'personality')?.enabled, false);
    t.is(mergedExplicitFalse.sections.find(s => s.key === 'delegation')?.enabled, false);
    t.is(mergedExplicitFalse.sections.find(s => s.key === 'workspace')?.enabled, true);
});

test.serial('POP-AGENTS-03: getActiveSystemPromptWithMemory merges explicit context.disabledPromptSections with agent list', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality'] },
    });
    manager.agents.set('Ada', ada);

    const promptNoExtra = await manager.getActiveSystemPromptWithMemory({ isLocalModel: true }, 'Ada');
    t.false(promptNoExtra.includes(persona));
    t.true(promptNoExtra.includes(delegation()));

    const promptWithExtra = await manager.getActiveSystemPromptWithMemory(
        { disabledPromptSections: ['delegate_guide'], isLocalModel: true },
        'Ada',
    );
    t.false(promptWithExtra.includes(persona));
    t.false(promptWithExtra.includes(delegation()));
    t.true(promptWithExtra.includes(workspace()));
});

test.serial('POP-AGENTS-03: reading and merging disabledPromptSections never mutates global settings or agent arrays', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const globalDisabled = ['delegate_guide'];
    const manager = createManager(globalDisabled);
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['personality'] },
    });
    manager.agents.set('Ada', ada);
    manager.activeAgent = ada;

    manager._buildBaseContext(ada);
    await manager.getActiveSystemPromptWithMemory({ disabledPromptSections: ['workspace'] }, 'Ada');
    manager.getActiveSystemPrompt({ disabledPromptSections: ['decision_tree'] });
    await manager.getPromptInspectorDataForAgent('Ada');
    await manager.getPromptInspectorDataForAgent('Ada', { disabledPromptSections: [] });
    ada.getSystemPrompt({ vaultName: 'TestVault', currentDate: '2026-12-14', disabledPromptSections: ['workspace'] });
    ada.getPromptSections({ vaultName: 'TestVault', currentDate: '2026-12-14', disabledPromptSections: ['workspace'] });

    t.deepEqual(globalDisabled, ['delegate_guide']);
    t.is(globalDisabled.length, 1);
    t.deepEqual(ada.promptOverrides.disabledSections, ['personality']);
    t.is((ada.promptOverrides.disabledSections as string[]).length, 1);
});

test.serial('POP-AGENTS-03: required section listed in agent disabledSections remains enabled in prompt', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const manager = createManager();
    t.teardown(() => manager.dispose());

    const ada = new Agent({
        name: 'Ada', personality: persona,
        prompt_overrides: { disabledSections: ['core', 'personality'] },
    });
    manager.agents.set('Ada', ada);

    const chatPrompt = await manager.getActiveSystemPromptWithMemory({}, 'Ada');
    t.true(chatPrompt.includes('You are Ada'), 'required core must stay in chat prompt');
    t.false(chatPrompt.includes(persona), 'non-required rules section must still be disabled');

    const inspector = await manager.getPromptInspectorDataForAgent('Ada');
    const core = inspector.sections.find(s => s.key === 'core');
    const rulesSec = inspector.sections.find(s => s.key === 'personality');
    t.is(core?.required, true);
    t.is(core?.enabled, true);
    t.is(rulesSec?.enabled, false);
});


test.serial('chat and inspector use the available tool names and fence context in order', async t => {
    const manager = createManager();
    t.teardown(() => manager.dispose());
    const ada = new Agent({ name: 'Ada', personality: persona, agent_rules: 'PROFILE_RULE' });
    manager.agents.set(ada.name, ada);
    const context = {
        availableToolNames: ['memory_save', 'delegate', 'artifact_create', 'kom_send', 'kom_list'],
        skills: [{ name: 'sk-test', path: 'skills/sk-test/SKILL.md' }],
        delegateAssignments: [{ name: 'Helper', overrides: { behavior_inject: 'HELPER_RULE' } }],
        delegateList: [{ name: 'Helper', description: 'TEAM_MARKER' }],
        artifactList: [{ id: 'art-test', tytul: 'ARTIFACT_MARKER' }],
        agentList: [{ name: 'Recipient', description: 'MAIL_MARKER' }],
        memoryContext: 'MEMORY_MARKER',
        previousHandoff: { text: 'HANDOFF_MARKER', archivedAt: '2026-01-02T03:04:00Z' },
    };
    const { sections, breakdown } = await manager.getPromptInspectorDataForAgent(ada.name, context);
    const expected = [
        'core', 'memory_guide', 'delegation', 'plans', 'skills_guide', 'mail',
        'delegate_behavior_Helper', 'personality', 'user_rules', 'workspace',
        'skills', 'artifacts', 'team', 'mail_agents', 'memory', 'previous_conversation',
    ];
    t.deepEqual(sections.map(s => s.key), expected);
    t.deepEqual(breakdown.sections.map(s => s.key), expected);
    t.is(await manager.getActiveSystemPromptWithMemory(context, ada), sections.map(s => s.content).join('\n\n'));
    for (const section of sections.slice(-6)) {
        t.true(section.content.includes(`<vault_content source="${section.key}">`));
        t.true(section.content.endsWith('</vault_content>'));
    }

    const noTools = await manager.getPromptInspectorDataForAgent(ada.name, { ...context, availableToolNames: [], skills: [] });
    t.deepEqual(noTools.sections.map(s => s.key), [
        'core', 'delegate_behavior_Helper', 'personality', 'user_rules', 'workspace',
        'memory', 'previous_conversation',
    ]);
    const sendOnly = await manager.getPromptInspectorDataForAgent(ada.name, { ...context, availableToolNames: ['kom_send'] });
    t.false(sendOnly.sections.some(s => s.key === 'mail'));
    t.true(sendOnly.sections.some(s => s.key === 'mail_agents'));
    const listOnly = await manager.getPromptInspectorDataForAgent(ada.name, { ...context, availableToolNames: ['kom_list'] });
    t.false(listOnly.sections.some(s => s.key.startsWith('mail')));
});

test.serial('memory injection respects settings and permission in chat and inspector', async t => {
    for (const globallyDisabled of [false, true]) {
        const manager = new AgentManager({ adapter: {} } as never, {
            pkmAssistant: { injectMemoryToPrompt: !globallyDisabled },
        } as never);
        t.teardown(() => manager.dispose());
        const agent = new Agent({ name: 'Ada', default_permissions: { memory: globallyDisabled } });
        manager.agents.set(agent.name, agent);
        manager.agentMemories.set(agent.name, { getMemoryContext: async () => { throw new Error('Unexpected read'); } } as never);
        const context = { availableToolNames: [], memoryContext: 'HIDDEN_MEMORY' };
        const chat = await manager.getActiveSystemPromptWithMemory(context, agent);
        t.false(chat.includes('HIDDEN_MEMORY'));
        const { sections } = await manager.getPromptInspectorDataForAgent(agent.name, context);
        t.false(sections.some(section => section.key.startsWith('memory')));

        const withTool = await manager.getPromptInspectorDataForAgent(agent.name, { ...context, availableToolNames: ['memory_save'] });
        t.true(withTool.sections.some(section => section.key === 'memory_guide'));
        t.false(withTool.sections.some(section => section.key === 'memory'));
    }
});

test.serial('chat prompt is byte-stable as the date, note, inbox and selected artifact change', async t => {
    const manager = createManager();
    t.teardown(() => manager.dispose());
    const agent = new Agent({ name: 'Ada' });
    manager.agents.set(agent.name, agent);
    manager.agentMemories.set(agent.name, { getMemoryContext: async () => 'STABLE_MEMORY' } as never);
    let pingReads = 0;
    let activeReads = 0;
    manager.getInboxPing = async () => { pingReads++; return { count: 8, senders: ['INBOX'] }; };
    manager.plugin = {
        toolRegistry: { filterByAgent: () => [{ name: 'memory_save' }, { name: 'kom_send' }, { name: 'kom_list' }] },
        artifactStore: { list: () => [], read: async () => { activeReads++; return null; } },
    } as never;

    const dateFormat = Date.prototype.toLocaleDateString;
    Date.prototype.toLocaleDateString = () => 'DATE_ONE';
    t.teardown(() => { Date.prototype.toLocaleDateString = dateFormat; });
    const first = await manager.getActiveSystemPromptWithMemory({ activeNote: 'A.md', activeArtifactId: 'art-a' }, agent);
    Date.prototype.toLocaleDateString = () => 'DATE_TWO';
    const second = await manager.getActiveSystemPromptWithMemory({
        activeNote: 'B.md', activeArtifactId: 'art-b', inboxPing: { count: 21, senders: ['OTHER_INBOX'] },
    }, agent);
    t.is(first, second);
    t.true(first.includes('STABLE_MEMORY'));
    t.is(pingReads, 0);
    t.is(activeReads, 0);
});

test.serial('labels follow the interface, and the forced response language replaces the automatic rule', t => {
    setLocale('pl');
    setInstructionLanguage('en');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const agent = new Agent({ name: 'Ada', language: 'pl' });
    const { sections, breakdown } = agent.getPromptSections();
    t.is(sections[0].label, translate('prompt.label.core', undefined, 'pl'));
    t.is(breakdown.sections[0].label, sections[0].label);
    t.true(sections[0].content.includes(tm('prompt.core.language_pl')));
    t.false(sections[0].content.includes(tm('prompt.core.language_auto')));
    t.false(sections[0].content.includes('{{language_rule}}'));
    const en = new Agent({ name: 'Ada', language: 'en' });
    t.true(en.getSystemPrompt().includes(tm('prompt.core.language_en')));
});

test.serial('legacy overrides remain user rules and keep the writable folders and real artifact headings', t => {
    setLocale('pl');
    setInstructionLanguage('en');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const agent = new Agent({
        name: 'Ada', focus_folders: [{ group: 'Selected' }], agent_rules: 'PROFILE_MARKER',
        prompt_overrides: {
            environment: 'OWN_ENVIRONMENT {{user_notes}}', mobile_environment: 'PHONE_ONLY',
            decisionTreeInstructions: {
                custom_agent: { text: 'OWN_CUSTOM {{steps}}', tool: 'read' },
                mem_save: 'OVERRIDE_REQUIRES_MEMORY', unknown_rule: 'UNKNOWN_RULE', suppressed: false,
            },
        },
    });
    const context = {
        availableToolNames: ['read', 'artifact_create'],
        vaultGroups: [{ name: 'Selected', folders: [{ path: 'Work', access: 'readwrite' }] }],
        vaultMapDescriptions: { Work: 'WORK_DESCRIPTION' },
        promptDefaults: {
            user_rules: 'GLOBAL_RULES', environment: 'HIDDEN_GLOBAL_ENV', rules: 'OLD_RULES',
            decisionTreeOverrides: { suppressed: 'HIDDEN_GLOBAL', custom_agent: { text: 'HIDDEN_CUSTOM' } },
        },
    };
    const prompt = agent.getSystemPrompt(context);
    const expected = ['PROFILE_MARKER', 'GLOBAL_RULES', 'OWN_ENVIRONMENT Uwagi usera',
        'OLD_RULES', 'OWN_CUSTOM Kroki', 'UNKNOWN_RULE', 'Work', 'WORK_DESCRIPTION'];
    const offsets = expected.map(fragment => prompt.indexOf(fragment));
    t.true(offsets.every((offset, index) => offset >= 0 && (index === 0 || offset > offsets[index - 1])));
    t.true(prompt.includes(tm('prompt.env.whitelist_header')));
    t.true(prompt.includes(tm('prompt.env.access_readwrite')));
    t.false(prompt.includes('HIDDEN_'));
    t.false(prompt.includes('OVERRIDE_REQUIRES_MEMORY'));
    t.false(prompt.includes('PHONE_ONLY'));
    t.false(prompt.includes('{{'));
    const mobile = agent.getSystemPrompt({ ...context, mobileEnvironment: {
        device: 'tablet', semanticUnavailable: true, screenshotUnavailable: false,
    } });
    t.true(mobile.includes('PHONE_ONLY'));
    const englishPlan = agent.getSystemPrompt({
        ...context,
        artifactTypes: [{ name: 'plan', template: '## User notes' }],
    });
    t.true(englishPlan.includes('OWN_ENVIRONMENT User notes'));
    t.true(englishPlan.includes(tm('prompt.section.plans', { user_notes: 'User notes' })));
    const blocks = collectUserRules(agent.promptOverrides, context.promptDefaults, context);
    t.deepEqual(blocks, [
        { source: 'global', key: 'user_rules', text: 'GLOBAL_RULES' },
        { source: 'agent', key: 'environment', text: 'OWN_ENVIRONMENT {{user_notes}}' },
        { source: 'global', key: 'rules', text: 'OLD_RULES' },
        { source: 'agent', key: 'custom_agent', text: 'OWN_CUSTOM {{steps}}' },
        { source: 'agent', key: 'unknown_rule', text: 'UNKNOWN_RULE' },
    ]);

    const enFingerprint = factoryPromptFingerprint('environment');
    t.is(enFingerprint, factoryPromptFingerprint('delegate_guide'));
    t.not(enFingerprint, factoryPromptFingerprint('compression_prompt', 'Factory text'));
    t.not(factoryPromptFingerprint('compression_prompt', 'Factory text'), factoryPromptFingerprint('compression_prompt', 'Changed text'));
    setLocale('en');
    t.is(factoryPromptFingerprint('environment'), enFingerprint);
});

test.serial('memory instructions follow the brain headings and respect both proactive switches', t => {
    const context = {
        memoryContext: '## Na teraz: User\n- MEMORY_MARKER',
        availableToolNames: ['memory_save'],
    };
    setLocale('en');
    const agent = new Agent({ name: 'Ada' });
    const guide = (target: InstanceType<typeof Agent>, extra: Record<string, unknown> = {}) =>
        target.getPromptSections({ ...context, ...extra }).sections.find(s => s.key === 'memory_guide')?.content ?? '';

    t.true(guide(agent).includes('"Na teraz"'));
    t.true(guide(agent, { memoryContext: '## Right now: Environment\n- MEMORY_MARKER' }).includes('"Right now"'));
    const verifyDisabled = (text: string) => {
        t.true(text.includes(tm('prompt.section.memory.on_request_only')));
        t.false(text.includes('ephemeral: true'));
        t.false(text.includes(tm('prompt.section.memory.correct')));
    };
    const globalOff = { decisionTreeOverrides: { mem_proactive: false } };
    verifyDisabled(guide(agent, { promptDefaults: globalOff }));
    const agentOff = new Agent({ name: 'Ada', prompt_overrides: { decisionTreeInstructions: { mem_proactive: false } } });
    verifyDisabled(guide(agentOff));
    const agentOverride = new Agent({ name: 'Ada', prompt_overrides: { decisionTreeInstructions: { mem_proactive: 'OWN_MEMORY_RULE' } } });
    const sections = agentOverride.getPromptSections({ ...context, promptDefaults: globalOff }).sections;
    t.true(sections.find(s => s.key === 'memory_guide')?.content.includes('ephemeral: true'));
    t.true(sections.find(s => s.key === 'user_rules')?.content.includes('OWN_MEMORY_RULE'));
});


test.serial('chat and inspector look up memory by the requested agent and report an unreadable index', async t => {
    const manager = createManager();
    t.teardown(() => manager.dispose());
    const ada = new Agent({ name: 'Ada' });
    const borys = new Agent({ name: 'Borys' });
    manager.agents.set(ada.name, ada);
    manager.agents.set(borys.name, borys);
    manager.activeAgent = ada;
    manager.agentMemories.set(ada.name, { getMemoryContext: async () => 'ADA_PRIVATE_MEMORY' } as never);
    const inspector = await manager.getPromptInspectorDataForAgent(borys.name);
    t.false(inspector.sections.some(section => section.key === 'memory'));
    t.false((await manager.getActiveSystemPromptWithMemory({}, borys)).includes('ADA_PRIVATE_MEMORY'));
    manager.agentMemories.set(borys.name, { getMemoryContext: async () => { throw new Error('Unreadable'); } } as never);
    t.true((await manager.getActiveSystemPromptWithMemory({}, borys)).includes(tm('memory.long_term_unavailable')));
});
