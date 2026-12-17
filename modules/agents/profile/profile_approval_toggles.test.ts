/**
 * Regression test for POP-AGENTS-01:
 * Saving an agent profile from any tab (including without ever opening Permissions or Advanced)
 * must preserve all `approval_toggles` (including keys not rendered by Permissions tab).
 */
import test from 'ava';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const { AgentManager } = await import('../AgentManager.js');
const { AgentLoader } = await import('../AgentLoader.js');
const { renderAgentProfileView } = await import('../AgentProfileView.js');
const { handleSave } = await import('./profile_advanced.js');
const { setLocale } = await import('../../../core/i18n/index.js');

type Listener = (event?: unknown) => void;

interface FakeEl {
    tagName: string;
    className: string;
    textContent: string;
    value: string;
    checked: boolean;
    disabled: boolean;
    title: string;
    type: string;
    rows: number;
    dataset: Record<string, string>;
    style: { setProperty: (k: string, v: string) => void };
    children: FakeEl[];
    listeners: Record<string, Listener[]>;
    classList: {
        add: (...names: string[]) => void;
        remove: (...names: string[]) => void;
        toggle: (name: string, force?: boolean) => boolean;
        contains: (name: string) => boolean;
    };
    addClass: (...names: string[]) => FakeEl;
    removeClass: (...names: string[]) => FakeEl;
    createDiv: (opts?: { cls?: string; text?: string; attr?: Record<string, string> } | string) => FakeEl;
    createEl: (tag: string, opts?: { cls?: string; text?: string; type?: string; placeholder?: string; value?: string; href?: string; attr?: Record<string, unknown> }) => FakeEl;
    createSpan: (opts?: { cls?: string; text?: string }) => FakeEl;
    appendText: (text: string) => void;
    setAttribute: () => void;
    empty: () => void;
    remove: () => void;
    addEventListener: (event: string, cb: Listener) => void;
    dispatchEvent: (event: { type: string; stopPropagation?: () => void }) => void;
    querySelectorAll: (selector: string) => FakeEl[];
    querySelector: (selector: string) => FakeEl | null;
    focus: () => void;
    select: () => void;
    blur: () => void;
}

function makeFakeEl(tagName = 'DIV'): FakeEl {
    const classes = new Set<string>();
    const syncClassName = (el: FakeEl) => { el.className = [...classes].join(' '); };
    const el: FakeEl = {
        tagName: tagName.toUpperCase(),
        className: '',
        textContent: '',
        value: '',
        checked: false,
        disabled: false,
        title: '',
        type: '',
        rows: 0,
        dataset: {},
        style: { setProperty() { /* noop */ } },
        children: [],
        listeners: {},
        classList: {
            add(...names) { for (const n of names) if (n) for (const p of n.split(/\s+/)) if (p) classes.add(p); syncClassName(el); },
            remove(...names) { for (const n of names) if (n) for (const p of n.split(/\s+/)) if (p) classes.delete(p); syncClassName(el); },
            toggle(name, force) {
                const next = force !== undefined ? force : !classes.has(name);
                if (next) classes.add(name); else classes.delete(name);
                syncClassName(el);
                return next;
            },
            contains(name) { return classes.has(name); },
        },
        addClass(...names) { el.classList.add(...names); return el; },
        removeClass(...names) { el.classList.remove(...names); return el; },
        createDiv(opts) {
            const child = makeFakeEl('DIV');
            if (typeof opts === 'string') child.addClass(opts);
            else if (opts) {
                if (opts.cls) child.addClass(opts.cls);
                if (opts.text !== undefined) child.textContent = opts.text;
            }
            el.children.push(child);
            return child;
        },
        createEl(tag, opts) {
            const child = makeFakeEl(tag);
            if (opts?.cls) child.addClass(opts.cls);
            if (opts?.text !== undefined) child.textContent = opts.text;
            if (opts?.type !== undefined) child.type = opts.type;
            if (opts?.value !== undefined) child.value = opts.value;
            if (opts?.attr?.value !== undefined) child.value = String(opts.attr.value);
            el.children.push(child);
            return child;
        },
        createSpan(opts) {
            return el.createEl('span', opts);
        },
        appendText(text) { el.textContent += text; },
        setAttribute() { /* noop */ },
        empty() { el.children = []; },
        remove() { /* noop */ },
        addEventListener(event, cb) { (el.listeners[event] ||= []).push(cb); },
        dispatchEvent(event) {
            const evt = { target: el, stopPropagation() { /* noop */ }, ...event };
            for (const cb of el.listeners[event.type] || []) cb(evt);
        },
        querySelectorAll(selector) {
            const cls = selector.startsWith('.') ? selector.slice(1) : null;
            const out: FakeEl[] = [];
            const walk = (node: FakeEl) => {
                for (const c of node.children) {
                    if (cls && c.classList.contains(cls)) out.push(c);
                    walk(c);
                }
            };
            walk(el);
            return out;
        },
        querySelector(selector) { return el.querySelectorAll(selector)[0] || null; },
        focus() { /* noop */ },
        select() { /* noop */ },
        blur() { /* noop */ },
    };
    return el;
}

function findAll(root: FakeEl, pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl) => {
        if (pred(node)) out.push(node);
        for (const c of node.children) walk(c);
    };
    walk(root);
    return out;
}

function makeMemoryVault(initialFiles: Record<string, string> = {}) {
    const files = new Map<string, string>(Object.entries(initialFiles));
    const folders = new Set<string>(['.pkm-assistant', '.pkm-assistant/agents']);
    return {
        files,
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
    };
}

async function flushAsync() {
    for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0));
}

test.serial('POP-AGENTS-01: saving custom agent from Persona tab without opening Permissions or Advanced preserves all approval_toggles', async t => {
    setLocale('en');
    const yaml = [
        'name: Sentinel',
        'personality: Original persona',
        'access_policy_version: 2',
        'approval_toggles:',
        '  vault_write: false',
        '  web_search: false',
        '  custom_unrendered_gate: true',
        '',
    ].join('\n');

    const vault = makeMemoryVault({
        '.pkm-assistant/agents/sentinel.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const container = makeFakeEl();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: {} } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };

    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'Sentinel' });
    await flushAsync();

    // Switch to Persona tab (never opening Permissions or Advanced) and edit personality
    const personaTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'profile')[0];
    if (!personaTabBtn) throw new Error('Persona tab button not found');
    personaTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    const textarea = findAll(container, el => el.tagName === 'TEXTAREA')[0];
    if (!textarea) throw new Error('Persona textarea not found');
    textarea.value = 'Updated persona';
    textarea.dispatchEvent({ type: 'change' });

    // Click Save
    const saveBtn = findAll(container, el => el.tagName === 'BUTTON' && el.classList.contains('cs-btn--primary'))[0];
    if (!saveBtn) throw new Error('Save button not found');
    saveBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    // Reload from disk using a fresh AgentLoader
    const freshLoader = new AgentLoader(vault as never);
    const reloaded = await freshLoader.loadAgentFromFile('.pkm-assistant/agents/sentinel.yaml');
    t.is(reloaded?.name, 'Sentinel');
    t.is(reloaded!.personality, 'Updated persona');
    t.deepEqual(reloaded!.approvalToggles, {
        vault_write: false,
        web_search: false,
        custom_unrendered_gate: true,
    });
});

test.serial('POP-AGENTS-01: saving built-in agent (Jaskier) from Overview tab without opening Permissions preserves approval_toggles in overrides', async t => {
    setLocale('en');
    const overridesYaml = [
        'access_policy_version: 2',
        'approval_toggles:',
        '  web_search: false',
        '  custom_unrendered_gate: true',
        '',
    ].join('\n');

    const vault = makeMemoryVault({
        '.pkm-assistant/agents/jaskier_overrides.yaml': overridesYaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const container = makeFakeEl();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: {} } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };

    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'Jaskier' });
    await flushAsync();

    // Stay on Overview tab (neither Permissions nor Advanced opened) and click Save
    const saveBtn = findAll(container, el => el.tagName === 'BUTTON' && el.classList.contains('cs-btn--primary'))[0];
    if (!saveBtn) throw new Error('Save button not found');
    saveBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    // Reload from disk with fresh AgentLoader
    const freshLoader = new AgentLoader(vault as never);
    const [reloadedJaskier] = await freshLoader.loadBuiltInAgents();
    t.deepEqual(reloadedJaskier.approvalToggles, {
        web_search: false,
        custom_unrendered_gate: true,
    });
});

test.serial('POP-AGENTS-01: toggling one permission in Permissions tab and saving from Overview preserves unrendered and untouched approval_toggles', async t => {
    setLocale('en');
    const yaml = [
        'name: Auditor',
        'access_policy_version: 2',
        'approval_toggles:',
        '  vault_write: false',
        '  web_search: false',
        '  custom_unrendered_gate: true',
        '',
    ].join('\n');

    const vault = makeMemoryVault({
        '.pkm-assistant/agents/auditor.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const container = makeFakeEl();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: {} } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };

    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'Auditor' });
    await flushAsync();

    // Open Permissions tab
    const permTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'permissions')[0];
    permTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    // Find the web_search approval row and click its toggle (starts false -> becomes true)
    const permRows = findAll(container, el => el.classList.contains('cs-perm-row'));
    const webSearchRow = permRows.find(r =>
        findAll(r, c => c.classList.contains('cs-perm-row__name') && c.textContent === 'Web search').length > 0
        && findAll(r, c => c.classList.contains('cs-perm-row__desc') && c.textContent === 'ask before acting').length > 0);
    if (!webSearchRow) throw new Error('Web search approval row not found');
    const toggleEl = findAll(webSearchRow, el => el.classList.contains('cs-toggle'))[0];
    if (!toggleEl) throw new Error('Web search toggle element not found');
    toggleEl.dispatchEvent({ type: 'click' });

    // Switch back to Overview (never opening Advanced) and save
    const overviewTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'overview')[0];
    overviewTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    const saveBtn = findAll(container, el => el.tagName === 'BUTTON' && el.classList.contains('cs-btn--primary'))[0];
    saveBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    const freshLoader = new AgentLoader(vault as never);
    const reloaded = await freshLoader.loadAgentFromFile('.pkm-assistant/agents/auditor.yaml');
    t.deepEqual(reloaded!.approvalToggles, {
        vault_write: false,
        web_search: true,
        custom_unrendered_gate: true,
    });
});

test.serial('POP-AGENTS-01: handleSave preserves agent.approvalToggles when formData.approval_toggles is omitted', async t => {
    setLocale('en');
    const yaml = [
        'name: DirectSave',
        'access_policy_version: 2',
        'approval_toggles:',
        '  vault_write: false',
        '  custom_unrendered_gate: true',
        '',
    ].join('\n');

    const vault = makeMemoryVault({
        '.pkm-assistant/agents/directsave.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const agent = manager.getAgent('DirectSave')!;
    await handleSave({
        agent,
        agentManager: manager,
        plugin: {
            app: { vault: { adapter: vault.adapter } },
            env: { settings: { pkmAssistant: {} } },
            agentManager: manager,
            showCrystalNotice() { /* noop */ },
        },
        nav: { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } },
        container: makeFakeEl(),
        activeSkillsSubTab: 'skills',
        activeEkipaSubTab: 'minions',
        activeMemorySubTab: 'brain',
        activePromptSubTab: 'inspector',
        promptExpandedSet: new Set(),
        dtExpandedGroups: new Set(),
        memorySessionPage: 0,
        memorySessionFilter: '',
        renderActiveTab: async () => { /* noop */ },
        formData: {
            name: agent.name,
            color: agent.color,
            personality: 'Changed directly',
            description: agent.description,
            createdAt: agent.createdAt,
            temperature: agent.temperature,
            language: agent.language,
            default_autonomy: agent.default_autonomy || '',
            admin_access: agent.admin_access,
            komunikator_visible: agent.komunikator_visible,
            focus_folders: [...agent.focusFolders],
            model: agent.model,
            skills: [...agent._skills],
            artifact_types: [...agent.artifact_types],
            disabled_tools: [...agent.disabled_tools],
            preferred_servers: [...agent.preferredServers],
            mcp_servers: [...agent.mcp_servers],
            sub_agents: [...agent._subAgents],
            sub_agent_enabled: true,
            permissions: { ...agent.permissions },
            models: { ...agent.models },
            prompt_overrides: { ...agent.promptOverrides },
            agent_rules: agent.agentRules,
            crystal_seed: agent.crystalSeed,
            compression_prompt: agent.compression_prompt,
            save_session_prompt: agent.save_session_prompt,
            archive_prompt: agent.archive_prompt,
            summary_prompt: agent.summary_prompt,
            subagent_frame_prompt: agent.subagent_frame_prompt,
            memory_rescue: agent.memory_rescue,
        },
    } as unknown as Parameters<typeof handleSave>[0]);

    const freshLoader = new AgentLoader(vault as never);
    const reloaded = await freshLoader.loadAgentFromFile('.pkm-assistant/agents/directsave.yaml');
    t.is(reloaded!.personality, 'Changed directly');
    t.deepEqual(reloaded!.approvalToggles, {
        vault_write: false,
        custom_unrendered_gate: true,
    });
});

test.serial('POP-AGENTS-01: after saving profile, toggling approval_toggles or prompt_overrides without saving (Cancel) does not mutate live agent', async t => {
    setLocale('en');
    const yaml = [
        'name: IsolateAgent',
        'access_policy_version: 2',
        'approval_toggles:',
        '  vault_write: true',
        '  web_search: false',
        'prompt_overrides:',
        '  decisionTreeInstructions:',
        '    mem_proactive: false',
        '',
    ].join('\n');

    const vault = makeMemoryVault({
        '.pkm-assistant/agents/isolateagent.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const container = makeFakeEl();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: {} } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
    let popped = 0;
    const nav = { pop() { popped += 1; }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };

    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'IsolateAgent' });
    await flushAsync();

    // First save (profile remains open)
    const saveBtn = findAll(container, el => el.tagName === 'BUTTON' && el.classList.contains('cs-btn--primary'))[0];
    if (!saveBtn) throw new Error('Save button not found');
    saveBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    // Switch to Permissions tab and toggle vault_write (true -> false) WITHOUT saving
    const permTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'permissions')[0];
    permTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    const permRows = findAll(container, el => el.classList.contains('cs-perm-row'));
    const vaultWriteRow = permRows.find(r =>
        findAll(r, c => c.classList.contains('cs-perm-row__name') && c.textContent === 'Create a new file (create-only)').length > 0);
    if (!vaultWriteRow) throw new Error('vault_write approval row not found');
    const toggleEl = findAll(vaultWriteRow, el => el.classList.contains('cs-toggle'))[0];
    if (!toggleEl) throw new Error('vault_write toggle element not found');
    toggleEl.dispatchEvent({ type: 'click' });

    // Switch to Advanced tab and toggle mem_proactive (false -> true) WITHOUT saving
    const advTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'advanced')[0];
    advTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();
    const advRows = findAll(container, el => el.classList.contains('cs-perm-row'));
    const memProactiveRow = advRows.find(r =>
        findAll(r, c => c.classList.contains('cs-perm-row__name') && c.textContent === '💾 Saves facts on its own').length > 0);
    if (!memProactiveRow) throw new Error('Proactive memory row not found');
    const memToggle = findAll(memProactiveRow, el => el.classList.contains('cs-toggle'))[0];
    if (!memToggle) throw new Error('Proactive memory toggle not found');
    memToggle.dispatchEvent({ type: 'click' });

    // Click Cancel
    const cancelBtn = findAll(container, el => el.tagName === 'BUTTON' && el.textContent === 'Cancel')[0];
    if (!cancelBtn) throw new Error('Cancel button not found');
    cancelBtn.dispatchEvent({ type: 'click' });
    t.is(popped, 1);

    const liveAgent = manager.getAgent('IsolateAgent')!;
    t.deepEqual(liveAgent.approvalToggles, {
        vault_write: true,
        web_search: false,
    });
    t.deepEqual(liveAgent.promptOverrides, {
        decisionTreeInstructions: {
            mem_proactive: false,
        },
    });
});

test.serial('POP-AGENTS-01: explicit empty formData.approval_toggles = {} clears prior toggles and does not restore them', async t => {
    setLocale('en');
    const yaml = [
        'name: ClearToggles',
        'access_policy_version: 2',
        'approval_toggles:',
        '  vault_write: false',
        '  custom_unrendered_gate: true',
        '',
    ].join('\n');

    const vault = makeMemoryVault({
        '.pkm-assistant/agents/cleartoggles.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const agent = manager.getAgent('ClearToggles')!;
    await handleSave({
        agent,
        agentManager: manager,
        plugin: {
            app: { vault: { adapter: vault.adapter } },
            env: { settings: { pkmAssistant: {} } },
            agentManager: manager,
            showCrystalNotice() { /* noop */ },
        },
        nav: { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } },
        container: makeFakeEl(),
        activeSkillsSubTab: 'skills',
        activeEkipaSubTab: 'minions',
        activeMemorySubTab: 'brain',
        activePromptSubTab: 'inspector',
        promptExpandedSet: new Set(),
        dtExpandedGroups: new Set(),
        memorySessionPage: 0,
        memorySessionFilter: '',
        renderActiveTab: async () => { /* noop */ },
        formData: {
            name: agent.name,
            color: agent.color,
            personality: agent.personality,
            description: agent.description,
            createdAt: agent.createdAt,
            temperature: agent.temperature,
            language: agent.language,
            default_autonomy: agent.default_autonomy || '',
            admin_access: agent.admin_access,
            komunikator_visible: agent.komunikator_visible,
            focus_folders: [...agent.focusFolders],
            model: agent.model,
            skills: [...agent._skills],
            artifact_types: [...agent.artifact_types],
            disabled_tools: [...agent.disabled_tools],
            preferred_servers: [...agent.preferredServers],
            mcp_servers: [...agent.mcp_servers],
            sub_agents: [...agent._subAgents],
            sub_agent_enabled: true,
            permissions: { ...agent.permissions },
            approval_toggles: {},
            models: { ...agent.models },
            prompt_overrides: { ...agent.promptOverrides },
            agent_rules: agent.agentRules,
            crystal_seed: agent.crystalSeed,
            compression_prompt: agent.compression_prompt,
            save_session_prompt: agent.save_session_prompt,
            archive_prompt: agent.archive_prompt,
            summary_prompt: agent.summary_prompt,
            subagent_frame_prompt: agent.subagent_frame_prompt,
            memory_rescue: agent.memory_rescue,
        },
    } as unknown as Parameters<typeof handleSave>[0]);

    const freshLoader = new AgentLoader(vault as never);
    const reloaded = await freshLoader.loadAgentFromFile('.pkm-assistant/agents/cleartoggles.yaml');
    t.deepEqual(reloaded!.approvalToggles, {});
    t.false((vault.files.get('.pkm-assistant/agents/cleartoggles.yaml') || '').includes('approval_toggles'));
});

test.serial('POP-AGENTS-01: canceling before first save leaves live agent and disk YAML unchanged', async t => {
    setLocale('en');
    const yaml = [
        'name: CancelBeforeSave',
        'access_policy_version: 2',
        'approval_toggles:',
        '  vault_write: true',
        '  web_search: false',
        '',
    ].join('\n');

    const vault = makeMemoryVault({
        '.pkm-assistant/agents/cancelbeforesave.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const container = makeFakeEl();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: {} } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
    let popped = 0;
    const nav = { pop() { popped += 1; }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };

    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'CancelBeforeSave' });
    await flushAsync();

    // Open Permissions and toggle vault_write without saving
    const permTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'permissions')[0];
    permTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    const permRows = findAll(container, el => el.classList.contains('cs-perm-row'));
    const vaultWriteRow = permRows.find(r =>
        findAll(r, c => c.classList.contains('cs-perm-row__name') && c.textContent === 'Create a new file (create-only)').length > 0);
    if (!vaultWriteRow) throw new Error('vault_write approval row not found');
    findAll(vaultWriteRow, el => el.classList.contains('cs-toggle'))[0].dispatchEvent({ type: 'click' });

    const cancelBtn = findAll(container, el => el.tagName === 'BUTTON' && el.textContent === 'Cancel')[0];
    cancelBtn.dispatchEvent({ type: 'click' });
    t.is(popped, 1);

    const liveAgent = manager.getAgent('CancelBeforeSave')!;
    t.deepEqual(liveAgent.approvalToggles, { vault_write: true, web_search: false });

    const freshLoader = new AgentLoader(vault as never);
    const reloaded = await freshLoader.loadAgentFromFile('.pkm-assistant/agents/cancelbeforesave.yaml');
    t.deepEqual(reloaded!.approvalToggles, { vault_write: true, web_search: false });
});

/**
 * CSS telefonu bez `:has` (przegląd katalogu wtyczek): profil oznacza swoją treść przez
 * `SidebarNav.markProfileView`, a kafel z akcjami ma `cs-shard--has-actions` (zamiast
 * `.cs-shard:has(.cs-shard__corner-toggle)`). Ten sam prawdziwy renderer i ta sama atrapa
 * DOM co testy wyżej; kafle zakładki Artefakty przerysowują się po każdym przełączeniu.
 */
test.serial('CSS bez :has: profil w SidebarNav ma klasy stanu, kafle z przełącznikiem zachowują je po przerysowaniu', async t => {
    setLocale('en');
    const { SidebarNav, PROFILE_CONTENT_CLASS, PROFILE_SIDEBAR_CLASS } = await import('../../shell/sidebar/SidebarNav.js');
    const vault = makeMemoryVault({
        '.pkm-assistant/agents/tiler.yaml': ['name: Tiler', 'personality: x', 'access_policy_version: 2', ''].join('\n'),
    });
    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: {} } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };

    const sidebar = makeFakeEl();
    const nav = new SidebarNav(sidebar as unknown as HTMLElement, plugin as never);
    nav.register('home', () => { /* lista agentów: bez nagłówka profilu */ });
    nav.register('agent-profile', renderAgentProfileView as never);
    nav.push('home');
    nav.push('agent-profile', { agentName: 'Tiler' }, 'Agents');
    await flushAsync();

    const content = sidebar.querySelector('.sidebar-view-content')!;
    t.true(content.classList.contains(PROFILE_CONTENT_CLASS));
    t.true(sidebar.classList.contains(PROFILE_SIDEBAR_CLASS));

    const artifactsTab = findAll(content, el => el.tagName === 'BUTTON' && el.dataset.tab === 'artifacts')[0];
    artifactsTab.dispatchEvent({ type: 'click' });
    await flushAsync();

    const artifactShards = () => findAll(content, el => el.classList.contains('cs-shard--mcp-server'));
    const summary = () => artifactShards().map(s => [
        s.querySelector('.cs-shard__corner-toggle') !== null,
        s.classList.contains('cs-shard--has-actions'),
    ]);
    t.true(artifactShards().length > 0, 'wbudowane typy artefaktów dają kafle');
    t.deepEqual(summary(), artifactShards().map(() => [true, true]));

    // Przełączenie przerysowuje zakładkę: nowe kafle mają klasę od chwili utworzenia.
    artifactShards()[0].querySelector('.cs-shard__corner-toggle')!.dispatchEvent({ type: 'click' });
    await flushAsync();
    t.deepEqual(summary(), artifactShards().map(() => [true, true]));

    // Kafle bez akcji (Przegląd) nie dostają klasy.
    findAll(content, el => el.tagName === 'BUTTON' && el.dataset.tab === 'overview')[0].dispatchEvent({ type: 'click' });
    await flushAsync();
    const overviewShards = findAll(content, el => el.classList.contains('cs-shard'));
    t.true(overviewShards.length > 0);
    t.deepEqual(overviewShards.filter(s => s.classList.contains('cs-shard--has-actions')), []);

    nav.pop();
    t.false(sidebar.classList.contains(PROFILE_SIDEBAR_CLASS), 'lista agentów po cofnięciu nie ma stanu profilu');
    t.false(sidebar.querySelector('.sidebar-view-content')!.classList.contains(PROFILE_CONTENT_CLASS));
});
