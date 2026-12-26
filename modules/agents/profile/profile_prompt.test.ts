/**
 * Regression test for POP-AGENTS-03 (profile_prompt.ts):
 * - Unchecking a section in Prompt Inspector must immediately propagate to "Copy" and
 *   "Prompt preview" (fresh disabledPromptSections computation on each click).
 * - Non-array disabledSections in agent YAML (e.g. string 'personality') must not split into
 *   characters or throw TypeError when rendering Inspector or toggling a checkbox.
 */
import test from 'ava';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const { AgentManager } = await import('../AgentManager.js');
const { renderAgentProfileView } = await import('../AgentProfileView.js');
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
    appendChild: (node: unknown) => void;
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
        appendChild() { /* noop */ },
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

function stubClipboardAndWindow(t: { teardown: (cb: () => void) => void }, copiedTexts: string[]) {
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origNav = globalThis.navigator;
    const origClipboard = origNav?.clipboard;
    if (origNav && Object.getOwnPropertyDescriptor(origNav, 'clipboard')?.configurable !== false) {
        Object.defineProperty(origNav, 'clipboard', {
            configurable: true,
            value: { writeText: async (text: string) => { copiedTexts.push(text); } },
        });
        t.teardown(() => {
            if (origClipboard !== undefined) {
                Object.defineProperty(origNav, 'clipboard', { configurable: true, value: origClipboard });
            } else {
                delete (origNav as unknown as Record<string, unknown>).clipboard;
            }
        });
    } else {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: { clipboard: { writeText: async (text: string) => { copiedTexts.push(text); } } },
        });
        t.teardown(() => {
            if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
        });
    }

    const hadWindow = 'window' in globalThis;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    if (!hadWindow || !prevWindow) {
        (globalThis as Record<string, unknown>).window = { setTimeout: () => 0 };
        t.teardown(() => {
            if (hadWindow) (globalThis as Record<string, unknown>).window = prevWindow;
            else delete (globalThis as Record<string, unknown>).window;
        });
    }
}

test.serial('POP-AGENTS-03: unchecking a section in Prompt Inspector passes updated disabledPromptSections to Copy and Preview', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const copiedTexts: string[] = [];
    stubClipboardAndWindow(t, copiedTexts);

    const yaml = [
        'name: InspectorAgent',
        'personality: PROFILE_NOTE',
        'access_policy_version: 2',
        '',
    ].join('\n');
    const vault = makeMemoryVault({
        '.pkm-assistant/agents/inspectoragent.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: {} } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const inspectorCalls: Array<{ agentName?: string; context?: Record<string, unknown> }> = [];
    const origInspector = manager.getPromptInspectorDataForAgent.bind(manager);
    manager.getPromptInspectorDataForAgent = async (agentName?: string, context?: Record<string, unknown>) => {
        inspectorCalls.push({
            agentName,
            context: context ? { ...context, disabledPromptSections: Array.isArray(context.disabledPromptSections) ? [...context.disabledPromptSections] : context.disabledPromptSections } : undefined,
        });
        return origInspector(agentName, context);
    };

    const container = makeFakeEl();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: {} } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };

    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'InspectorAgent' });
    await flushAsync();

    // Open Prompt tab (defaults to Inspector sub-tab)
    const promptTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'prompt')[0];
    if (!promptTabBtn) throw new Error('Prompt tab button not found');
    promptTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.is(inspectorCalls.length, 1);
    t.deepEqual(inspectorCalls[0].context, { disabledPromptSections: [] });

    // Uncheck the "Personality" section checkbox
    const rows = findAll(container, el => el.classList.contains('cs-prompt-row'));
    const personalityRow = rows.find(r => findAll(r, c => c.classList.contains('cs-prompt-row__label') && c.textContent === 'Personality').length > 0);
    if (!personalityRow) throw new Error('Personality row not found');
    const personalityCheckbox = findAll(personalityRow, el => el.tagName === 'INPUT' && el.type === 'checkbox')[0];
    if (!personalityCheckbox) throw new Error('Personality checkbox not found');
    personalityCheckbox.dispatchEvent({ type: 'click' });

    // Click "Copy"
    const copyBtn = findAll(container, el => el.tagName === 'BUTTON' && el.textContent.includes('Copy'))[0];
    if (!copyBtn) throw new Error('Copy button not found');
    copyBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.is(inspectorCalls.length, 2);
    t.deepEqual(inspectorCalls[1].context, { disabledPromptSections: ['personality'] });
    t.is(copiedTexts.length, 1);
    t.false(copiedTexts[0].includes('PROFILE_NOTE'), 'copied prompt must omit section unchecked in Inspector');
    t.true(copiedTexts[0].includes('# Workspace'), 'copied prompt must keep enabled sections');

    // Click "Prompt preview"
    const previewBtn = findAll(container, el => el.tagName === 'BUTTON' && el.textContent.includes('Prompt preview'))[0];
    if (!previewBtn) throw new Error('Prompt preview button not found');
    previewBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.is(inspectorCalls.length, 3);
    t.deepEqual(inspectorCalls[2].context, { disabledPromptSections: ['personality'] });
});

test.serial('POP-AGENTS-03: Prompt Inspector safely handles non-array disabledSections in YAML without splitting string or throwing', async t => {
    setLocale('en');
    t.teardown(() => setLocale('en'));

    const copiedTexts: string[] = [];
    stubClipboardAndWindow(t, copiedTexts);

    const yaml = [
        'name: MalformedAgent',
        'personality: PROFILE_NOTE',
        'access_policy_version: 2',
        'prompt_overrides:',
        '  disabledSections: personality',
        '',
    ].join('\n');
    const vault = makeMemoryVault({
        '.pkm-assistant/agents/malformedagent.yaml': yaml,
    });

    const manager = new AgentManager(vault as never, { pkmAssistant: { disabledPromptSections: ['environment'] } } as never);
    t.teardown(() => manager.dispose());
    await manager.initialize();

    const inspectorCalls: Array<{ context?: Record<string, unknown> }> = [];
    const origInspector = manager.getPromptInspectorDataForAgent.bind(manager);
    manager.getPromptInspectorDataForAgent = async (agentName?: string, context?: Record<string, unknown>) => {
        inspectorCalls.push({
            context: context ? { ...context, disabledPromptSections: Array.isArray(context.disabledPromptSections) ? [...context.disabledPromptSections] : context.disabledPromptSections } : undefined,
        });
        return origInspector(agentName, context);
    };

    const container = makeFakeEl();
    const plugin = {
        app: { vault: { adapter: vault.adapter, getRoot: () => ({ name: '', path: '/', children: [] }) }, setting: {} },
        env: { settings: { pkmAssistant: { disabledPromptSections: ['environment'] } } },
        agentManager: manager,
        showCrystalNotice() { /* noop */ },
    };
    const nav = { pop() { /* noop */ }, push() { /* noop */ }, goHome() { /* noop */ }, markProfileView() { /* noop */ } };

    renderAgentProfileView(container as unknown as HTMLElement, plugin as never, nav as never, { agentName: 'MalformedAgent' });
    await flushAsync();

    const promptTabBtn = findAll(container, el => el.tagName === 'BUTTON' && el.dataset.tab === 'prompt')[0];
    promptTabBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    // The malformed string is not a list of section keys.
    t.deepEqual(inspectorCalls[0].context, { disabledPromptSections: ['environment'] });

    // Unchecking Personality when po.disabledSections was non-array must not throw
    const rows = findAll(container, el => el.classList.contains('cs-prompt-row'));
    const personalityRow = rows.find(r => findAll(r, c => c.classList.contains('cs-prompt-row__label') && c.textContent === 'Personality').length > 0);
    const personalityCheckbox = findAll(personalityRow!, el => el.tagName === 'INPUT' && el.type === 'checkbox')[0];
    personalityCheckbox.dispatchEvent({ type: 'click' });

    const copyBtn = findAll(container, el => el.tagName === 'BUTTON' && el.textContent.includes('Copy'))[0];
    copyBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.deepEqual(inspectorCalls[1].context, { disabledPromptSections: ['environment', 'personality'] });
    t.is(copiedTexts.length, 1);
    t.false(copiedTexts[0].includes('PROFILE_NOTE'));
    t.true(copiedTexts[0].includes('# Workspace'));
});
