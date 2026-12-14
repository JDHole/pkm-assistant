/**
 * POP-CORE-03: UI przypisanych folderów w zakładce Uprawnienia profilu agenta (`profile_permissions.ts`).
 *
 * - Dopisuje `/` wyłącznie folderom, które według reguły 4 byłyby wzięte za plik (`Projekt.Alfa`, `v2.0`),
 *   zostawiając bez dopisku numerowane foldery (`1. Projekty`) i podfoldery z kropką tylko w rodzicu (`1. Projekty/Sub`).
 * - Ręczne dodanie `Projekt.Alfa/` (lub wybór z podpowiedzi), gdy na liście jest stary wpis `Projekt.Alfa`
 *   bez ukośnika, zastępuje stary wpis nowym z zachowaniem jego poziomu dostępu (`read` / `readwrite`).
 */
import test from 'ava';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const { renderPermissionsTab } = await import('./profile_permissions.js');
const { setLocale } = await import('../../../core/i18n/index.js');

type Listener = (event?: unknown) => void;

interface FakeEl {
    tagName: string;
    className: string;
    textContent: string;
    value: string;
    disabled: boolean;
    title: string;
    type: string;
    placeholder: string;
    href: string;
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
    createDiv: (opts?: { cls?: string; text?: string } | string) => FakeEl;
    createEl: (tag: string, opts?: { cls?: string; text?: string; type?: string; placeholder?: string; value?: string; href?: string; attr?: Record<string, unknown> }) => FakeEl;
    createSpan: (opts?: { cls?: string; text?: string }) => FakeEl;
    appendText: (text: string) => void;
    setAttribute: () => void;
    empty: () => void;
    addEventListener: (event: string, cb: Listener) => void;
    dispatchEvent: (event: { type: string; key?: string; stopPropagation?: () => void }) => void;
    focus: () => void;
}

function makeFakeEl(tagName = 'DIV'): FakeEl {
    const classes = new Set<string>();
    const sync = (el: FakeEl) => { el.className = [...classes].join(' '); };
    const el: FakeEl = {
        tagName: tagName.toUpperCase(),
        className: '',
        textContent: '',
        value: '',
        disabled: false,
        title: '',
        type: '',
        placeholder: '',
        href: '',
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
            if (opts?.placeholder !== undefined) child.placeholder = opts.placeholder;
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
        addEventListener(event, cb) { (el.listeners[event] ||= []).push(cb); },
        dispatchEvent(event) {
            const evt = { target: el, stopPropagation() { /* noop */ }, preventDefault() { /* noop */ }, ...event };
            for (const cb of el.listeners[event.type] || []) cb(evt);
        },
        focus() { /* noop */ },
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

function makeFolderTree() {
    return {
        name: '',
        path: '/',
        children: [
            {
                name: '1. Projekty',
                path: '1. Projekty',
                children: [
                    { name: 'Sub', path: '1. Projekty/Sub', children: [] },
                ],
            },
            { name: 'Projekt.Alfa', path: 'Projekt.Alfa', children: [] },
            { name: 'v2.0', path: 'v2.0', children: [] },
            { name: 'Notatki', path: 'Notatki', children: [{ name: 'lista.md', path: 'Notatki/lista.md' }] },
        ],
    };
}

function renderTab(initialFocusFolders: Array<{ path?: string; access?: string; group?: string }>) {
    setLocale('en');
    const container = makeFakeEl();
    const formData = {
        focus_folders: initialFocusFolders,
        permissions: { guidance_mode: false },
        disabled_tools: [] as string[],
        approval_toggles: {},
    };
    const ctx = {
        formData,
        agent: {
            permissions: { guidance_mode: false },
            disabled_tools: [],
            approvalToggles: {},
        },
        plugin: {
            app: {
                vault: {
                    getRoot: makeFolderTree,
                },
                setting: {},
            },
            env: { settings: { pkmAssistant: { vaultGroups: [] } } },
            toolRegistry: { getAllToolNames: () => [] },
        },
    };
    renderPermissionsTab(ctx as never, container as unknown as HTMLElement);
    return { container, formData };
}

test('POP-CORE-03: profile_permissions dopisuje "/" tylko dla folderów z reguły 4 i zostawia 1. Projekty oraz 1. Projekty/Sub bez dopisku', t => {
    const { container, formData } = renderTab([]);
    const input = findAll(container, el => el.classList.contains('cs-focus-input'))[0];
    const addBtn = findAll(container, el => el.classList.contains('cs-focus-add-btn'))[0];

    for (const entry of ['1. Projekty', '1. Projekty/Sub', 'Projekt.Alfa', 'v2.0', 'Notatki/lista.md']) {
        input.value = entry;
        addBtn.dispatchEvent({ type: 'click' });
    }

    t.deepEqual(formData.focus_folders, [
        { path: '1. Projekty', access: 'readwrite' },
        { path: '1. Projekty/Sub', access: 'readwrite' },
        { path: 'Projekt.Alfa/', access: 'readwrite' },
        { path: 'v2.0/', access: 'readwrite' },
        { path: 'Notatki/lista.md', access: 'readwrite' },
    ]);

    // Wybór z dropdowna podpowiedzi też nie dopisuje `/` do `1. Projekty/Sub`
    const { container: c2 } = renderTab([]);
    const input2 = findAll(c2, el => el.classList.contains('cs-focus-input'))[0];
    const dropdown2 = findAll(c2, el => el.classList.contains('cs-focus-dropdown'))[0];
    input2.value = 'Sub';
    input2.dispatchEvent({ type: 'input' });
    const suggestions = findAll(dropdown2, el => el.classList.contains('cs-focus-suggestion'));
    t.is(suggestions.length, 1);
    suggestions[0].dispatchEvent({ type: 'click' });
    t.is(input2.value, '1. Projekty/Sub');
});

test('POP-CORE-03: profile_permissions ręczne dodanie Projekt.Alfa/ zastępuje stary wpis Projekt.Alfa i zachowuje jego access', t => {
    const { container, formData } = renderTab([{ path: 'Projekt.Alfa', access: 'read' }]);
    const input = findAll(container, el => el.classList.contains('cs-focus-input'))[0];
    const addBtn = findAll(container, el => el.classList.contains('cs-focus-add-btn'))[0];

    input.value = 'Projekt.Alfa/';
    addBtn.dispatchEvent({ type: 'click' });

    t.deepEqual(formData.focus_folders, [
        { path: 'Projekt.Alfa/', access: 'read' },
    ]);
    t.is(input.value, '');

    const chipNames = findAll(container, el => el.classList.contains('cs-focus-chip__name')).map(el => el.textContent);
    t.is(chipNames.length, 1);
    t.is(chipNames[0].endsWith('Projekt.Alfa/'), true);
    t.is(chipNames[0].includes('Projekt.Alfa//'), false);
});

test('POP-CORE-03: profile_permissions podpowiedź pokazuje stary wpis Projekt.Alfa bez "/" i po wyborze zastępuje go z zachowaniem access', t => {
    const { container, formData } = renderTab([{ path: 'Projekt.Alfa', access: 'read' }]);
    const input = findAll(container, el => el.classList.contains('cs-focus-input'))[0];
    const addBtn = findAll(container, el => el.classList.contains('cs-focus-add-btn'))[0];
    const dropdown = findAll(container, el => el.classList.contains('cs-focus-dropdown'))[0];

    input.value = 'Projekt.Alfa';
    input.dispatchEvent({ type: 'input' });
    const suggestions = findAll(dropdown, el => el.classList.contains('cs-focus-suggestion'));
    t.is(suggestions.length, 1);
    suggestions[0].dispatchEvent({ type: 'click' });
    t.is(input.value, 'Projekt.Alfa/');

    addBtn.dispatchEvent({ type: 'click' });
    t.deepEqual(formData.focus_folders, [
        { path: 'Projekt.Alfa/', access: 'read' },
    ]);
});
