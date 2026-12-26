/**
 * Profile Prompt tab: older user versions, keep/switch decisions, profile save preserving
 * fields the screen does not show, and absence of the legacy block without legacy data.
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
const { setLocale, t: i18n, setInstructionLanguage } = await import('../../../core/i18n/index.js');
const { factoryPromptFingerprint } = await import('../../prompts/index.js');
const { workPromptFingerprint } = await import('./prompt_rules_ui.js');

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
    placeholder: string;
    dataset: Record<string, string>;
    style: { display: string; setProperty: (k: string, v: string) => void };
    children: FakeEl[];
    listeners: Record<string, Listener[]>;
    classList: {
        add: (...names: string[]) => void;
        remove: (...names: string[]) => void;
        toggle: (name: string, force?: boolean) => boolean;
        contains: (name: string) => boolean;
    };
    addClass: (...names: string[]) => FakeEl;
    createDiv: (opts?: { cls?: string; text?: string } | string) => FakeEl;
    createEl: (tag: string, opts?: { cls?: string; text?: string; type?: string; placeholder?: string; value?: string }) => FakeEl;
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
    const sync = (el: FakeEl) => { el.className = [...classes].join(' '); };
    const el: FakeEl = {
        tagName: tagName.toUpperCase(),
        className: '',
        textContent: '',
        value: '',
        checked: false,
        disabled: false,
        title: '',
        type: '',
        placeholder: '',
        dataset: {},
        style: { display: '', setProperty() { /* noop */ } },
        children: [],
        listeners: {},
        classList: {
            add(...names) { for (const n of names) if (n) for (const p of n.split(/\s+/)) if (p) classes.add(p); sync(el); },
            remove(...names) { for (const n of names) if (n) for (const p of n.split(/\s+/)) if (p) classes.delete(p); sync(el); },
            toggle(name, force) {
                const next = force !== undefined ? force : !classes.has(name);
                if (next) classes.add(name); else classes.delete(name);
                sync(el);
                return next;
            },
            contains(name) { return classes.has(name); },
        },
        addClass(...names) { el.classList.add(...names); return el; },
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
            if (opts?.placeholder !== undefined) child.placeholder = opts.placeholder;
            el.children.push(child);
            return child;
        },
        createSpan(opts) { return el.createEl('span', opts); },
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

function textOf(el: FakeEl): string {
    let out = el.textContent;
    for (const c of el.children) out += textOf(c);
    return out.replace(/<svg[\s\S]*?<\/svg>/g, '');
}

function buttons(root: FakeEl, label: string): FakeEl[] {
    return findAll(root, el => el.tagName === 'BUTTON' && textOf(el).trim() === label.trim());
}

function cardContaining(root: FakeEl, cls: string, needle: string): FakeEl | undefined {
    return findAll(root, el => el.classList.contains(cls) && textOf(el).includes(needle))[0];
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
    for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0));
}

function click(el: FakeEl) {
    el.dispatchEvent({ type: 'click' });
}

function changeValue(el: FakeEl, value: string) {
    el.value = value;
    el.dispatchEvent({ type: 'change' });
}

function profilePlugin(manager: InstanceType<typeof AgentManager>, vault: ReturnType<typeof makeMemoryVault>, pkmAssistant: Record<string, unknown> = {}) {
    return {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
}

async function renderProfileEditor(agentName: string, pkmAssistant: Record<string, unknown> = {}) {
    const yaml = [
        `name: ${agentName}`,
        'access_policy_version: 2',
        'agent_rules: OLD_AGENT_RULES',
        'prompt_overrides:',
        '  environment: OLD_AGENT_ENV',
        '  some_unknown_field: KEEP_ME',
        '  disabledSections:',
        '    - personality',
        '  decisionTreeInstructions:',
        '    mem_proactive: false',
        '    mem_save: OLD_DT_RULE',
        '    retired_rule_abc: DEAD_AGENT_TEXT',
        '    custom_agent:',
        '      text: CUSTOM_RULE_TEXT',
        '      tool: read',
        'compression_prompt: AGENT_OWN_COMPRESSION',
        '',
    ].join('\n');
    const vault = makeMemoryVault({ [`.pkm-assistant/agents/${agentName.toLowerCase()}.yaml`]: yaml });
    const manager = new AgentManager(vault as never, { pkmAssistant } as never);
    const container = makeFakeEl();
    const plugin = profilePlugin(manager, vault, pkmAssistant);
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };
    await manager.initialize();
    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName });
    await flushAsync();

    const promptTab = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'prompt')[0];
    click(promptTab);
    await flushAsync();
    const editorTab = findAll(container, el => el.tagName === 'BUTTON' && textOf(el).trim() === i18n('profile.prompt.editor').trim())[0];
    if (!editorTab) throw new Error('editor sub-tab must exist');
    click(editorTab);
    await flushAsync();
    return { manager, vault, container, plugin, nav };
}

test.serial('profile editor shows old texts, keep hides the question, switch removes one key, save preserves the rest', async t => {
    setLocale('en');
    setInstructionLanguage('en');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });

    const { manager, vault, container } = await renderProfileEditor('LegacyAgent');
    t.teardown(() => manager.dispose());

    // Old texts and retired entries are visible.
    t.true(textOf(container).includes('OLD_AGENT_ENV'));
    t.true(textOf(container).includes('OLD_DT_RULE'));
    t.true(textOf(container).includes('CUSTOM_RULE_TEXT'));
    t.true(textOf(container).includes('DEAD_AGENT_TEXT'));
    t.true(textOf(container).includes(i18n('settings.prompt_legacy_title')));

    const retiredCard = cardContaining(container, 'cs-prompt-legacy-card', 'DEAD_AGENT_TEXT')!;
    t.truthy(retiredCard);
    t.is(buttons(retiredCard, i18n('settings.prompt_legacy_delete')).length, 1);
    t.is(buttons(retiredCard, i18n('settings.prompt_legacy_keep')).length, 0);

    // "Keep mine" hides the question for this factory version.
    const envCard = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_AGENT_ENV')!;
    t.is(buttons(envCard, i18n('settings.prompt_legacy_keep')).length, 1);
    click(buttons(envCard, i18n('settings.prompt_legacy_keep'))[0]);
    await flushAsync();
    const envCardAgain = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_AGENT_ENV')!;
    t.is(buttons(envCardAgain, i18n('settings.prompt_legacy_keep')).length, 0, 'question hides after Keep mine');

    // "Switch to factory" on one rule removes only that key.
    const dtCard = cardContaining(container, 'cs-prompt-legacy-card', 'OLD_DT_RULE')!;
    click(buttons(dtCard, i18n('settings.prompt_legacy_switch'))[0]);
    const confirm = findAll(dtCard, el => el.classList.contains('cs-prompt-legacy-confirm'))[0];
    t.false(confirm.classList.contains('cs-prompt-hidden'));
    click(buttons(confirm, i18n('settings.prompt_legacy_confirm_switch'))[0]);
    await flushAsync();

    // Edit the agent rules field and save the profile.
    const rulesArea = findAll(container, el => el.tagName === 'TEXTAREA' && el.value === 'OLD_AGENT_RULES')[0];
    t.truthy(rulesArea);
    changeValue(rulesArea, 'NEW_AGENT_RULES');
    const saveBtn = findAll(container, el => el.tagName === 'BUTTON' && el.classList.contains('cs-btn--primary'))[0];
    click(saveBtn);
    await flushAsync();

    const loader = new AgentLoader(vault as never);
    const reloaded = await loader.loadAgentFromFile('.pkm-assistant/agents/legacyagent.yaml');
    t.truthy(reloaded);
    t.is(reloaded!.agentRules, 'NEW_AGENT_RULES');

    const po = reloaded!.promptOverrides as Record<string, unknown>;
    t.is(po.environment, 'OLD_AGENT_ENV');
    t.is(po.some_unknown_field, 'KEEP_ME');
    t.deepEqual(po.disabledSections, ['personality']);
    const dt = po.decisionTreeInstructions as Record<string, unknown>;
    t.false('mem_save' in dt, 'only the switched rule is removed');
    t.is(dt.mem_proactive, false);
    t.is(dt.retired_rule_abc, 'DEAD_AGENT_TEXT');
    t.deepEqual(dt.custom_agent, { text: 'CUSTOM_RULE_TEXT', tool: 'read' });
    const fps = po.factoryPromptFingerprints as Record<string, string>;
    t.is(fps.environment, factoryPromptFingerprint('environment'));
    t.false('mem_save' in fps);
    t.is(reloaded!.compression_prompt, 'AGENT_OWN_COMPRESSION');
});

test.serial('profile editor without legacy versions does not render the legacy block', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));
    const vault = makeMemoryVault({
        '.pkm-assistant/agents/plainagent.yaml': ['name: PlainAgent', 'access_policy_version: 2', 'agent_rules: ONLY_RULES', ''].join('\n'),
    });
    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();
    const container = makeFakeEl();
    const plugin = profilePlugin(manager, vault);
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };
    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'PlainAgent' });
    await flushAsync();
    click(findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'prompt')[0]);
    await flushAsync();
    click(findAll(container, el => el.tagName === 'BUTTON' && textOf(el).trim() === i18n('profile.prompt.editor').trim())[0]);
    await flushAsync();

    const rulesArea = findAll(container, el => el.tagName === 'TEXTAREA' && el.value === 'ONLY_RULES')[0];
    t.truthy(rulesArea, 'agent rules field shows the saved rules');
    t.false(textOf(container).includes(i18n('settings.prompt_legacy_title')));
    t.is(findAll(container, el => el.classList.contains('cs-prompt-legacy-card')).length, 0);
});

test.serial('profile background prompt change notice stamps fingerprint into prompt_overrides and save keeps it', async t => {
    setLocale('en');
    setInstructionLanguage('en');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const { manager, vault, container } = await renderProfileEditor('WorkAgent');
    t.teardown(() => manager.dispose());

    const workCard = findAll(container, el => el.classList.contains('cs-prompt-work'))
        .find(el => textOf(el).includes(i18n('profile.prompt.wp_compression')))!;
    t.truthy(workCard);
    const change = findAll(workCard, el => el.classList.contains('cs-prompt-work-change'))[0];
    t.false(change.classList.contains('cs-prompt-hidden'), 'own text without fingerprint shows the change notice');
    click(buttons(change, i18n('settings.prompt_legacy_keep'))[0]);
    await flushAsync();

    const saveBtn = findAll(container, el => el.tagName === 'BUTTON' && el.classList.contains('cs-btn--primary'))[0];
    click(saveBtn);
    await flushAsync();

    const loader = new AgentLoader(vault as never);
    const reloaded = await loader.loadAgentFromFile('.pkm-assistant/agents/workagent.yaml');
    t.truthy(reloaded);
    const fps = (reloaded!.promptOverrides as Record<string, unknown>).factoryPromptFingerprints as Record<string, string>;
    t.is(fps.compression_prompt, workPromptFingerprint('compression_prompt'));
    t.is(reloaded!.compression_prompt, 'AGENT_OWN_COMPRESSION');
});

test.serial('prompt inspector shows the new sections and core cannot be disabled', async t => {
    setLocale('en');
    setInstructionLanguage('en');
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const vault = makeMemoryVault({
        '.pkm-assistant/agents/inspectagent.yaml': ['name: InspectAgent', 'access_policy_version: 2', 'agent_rules: INSPECT_RULE', ''].join('\n'),
    });
    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();
    const container = makeFakeEl();
    const plugin = profilePlugin(manager, vault);
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };
    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'InspectAgent' });
    await flushAsync();
    click(findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'prompt')[0]);
    await flushAsync();

    const rows = findAll(container, el => el.classList.contains('cs-prompt-row'));
    const labels = rows.map(row => findAll(row, el => el.classList.contains('cs-prompt-row__label'))[0]?.textContent);
    t.true(labels.includes(i18n('prompt.label.core')));
    t.true(labels.includes(i18n('prompt.label.memory_guide')));
    t.true(labels.includes(i18n('prompt.label.delegates')));
    t.true(labels.includes(i18n('prompt.label.user_rules')));
    const coreRow = rows.find(row => findAll(row, el => el.classList.contains('cs-prompt-row__label'))[0]?.textContent === i18n('prompt.label.core'))!;
    const coreCheckbox = findAll(coreRow, el => el.tagName === 'INPUT' && el.type === 'checkbox')[0];
    t.true(coreCheckbox.disabled, 'core cannot be disabled');
});
