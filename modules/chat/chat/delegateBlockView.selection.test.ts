import test from 'ava';
import { setLocale } from '../../../core/i18n/index.js';
import { createSubAgentBlock } from '../../ui-components/index.js';
import { buildDelegateBlockOptions, selectionTextFromArgs } from './delegateBlockView.js';

type FakeEl = {
    tagName: string;
    children: FakeEl[];
    parent: FakeEl | null;
    classList: { add(...c: string[]): void; remove(...c: string[]): void; toggle(c: string, force?: boolean): void; contains(c: string): boolean };
    className: string;
    textContent: string;
    listeners: Record<string, Array<(ev: unknown) => void>>;
    appendText(t: string): void;
    empty(): void;
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    removeAttribute(name: string): void;
    hasAttribute(name: string): boolean;
    appendChild(child: FakeEl): FakeEl;
    createDiv(opts?: { cls?: string }): FakeEl;
    createSpan(opts?: { cls?: string }): FakeEl;
    insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl;
    addEventListener(ev: string, cb: (ev: unknown) => void): void;
    fire(ev: string, data?: unknown): void;
};

function makeFakeEl(tag = 'div'): FakeEl {
    const classes = new Set<string>();
    const attrs = new Map<string, string>();
    let text = '';
    const el: FakeEl = {
        tagName: tag,
        children: [],
        parent: null,
        classList: {
            add: (...c) => { c.forEach(x => classes.add(x)); },
            remove: (...c) => { c.forEach(x => classes.delete(x)); },
            toggle: (c, force) => {
                const next = force === undefined ? !classes.has(c) : force;
                if (next) classes.add(c); else classes.delete(c);
            },
            contains: (c) => classes.has(c),
        },
        get className() { return [...classes].join(' '); },
        set className(v: string) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
        get textContent() { return text; },
        set textContent(v: string) { text = v; el.children = []; },
        appendText(t) { text += t; },
        empty() { text = ''; el.children = []; },
        setAttribute(name, value) { attrs.set(name, value); },
        getAttribute(name) { return attrs.has(name) ? attrs.get(name)! : null; },
        removeAttribute(name) { attrs.delete(name); },
        hasAttribute(name) { return attrs.has(name); },
        appendChild(child) { child.parent = el; el.children.push(child); return child; },
        createDiv(opts) { const child = makeFakeEl('div'); if (opts?.cls) child.className = opts.cls; return el.appendChild(child); },
        createSpan(opts) { const child = makeFakeEl('span'); if (opts?.cls) child.className = opts.cls; return el.appendChild(child); },
        insertBefore(child, ref) {
            child.parent = el;
            const idx = ref ? el.children.indexOf(ref) : -1;
            if (ref && idx >= 0) el.children.splice(idx, 0, child);
            else el.children.push(child);
            return child;
        },
        listeners: {},
        addEventListener(evName, cb) { (el.listeners[evName] ||= []).push(cb); },
        fire(evName, data = {}) { (el.listeners[evName] || []).forEach(cb => cb(data)); },
    } as FakeEl;
    return el;
}

function findByClass(root: FakeEl, cls: string): FakeEl | null {
    if (root.classList.contains(cls)) return root;
    for (const child of root.children) {
        const found = findByClass(child, cls);
        if (found) return found;
    }
    return null;
}

function withFakeDocument<T>(fn: () => T): T {
    const prevDoc = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = { createElement: (tag: string) => makeFakeEl(tag) };
    try {
        return fn();
    } finally {
        (globalThis as Record<string, unknown>).document = prevDoc;
    }
}

function allText(el: FakeEl): string { return el.textContent + el.children.map(allText).join(''); }


test.serial('wybór suba pokazuje powód albo wybór użytkownika, worker nie ma linii', t => {
    setLocale('pl');
    try {
        withFakeDocument(() => {
            const block = (args: unknown) => createSubAgentBlock(buildDelegateBlockOptions('wynik', { type: 'delegate', selectionText: selectionTextFromArgs(args) })) as unknown as FakeEl;
            const model = findByClass(block({ aspect: 'Iga', reason: 'liczy i układa dane w tabele' }), 'cs-subagent-selection');
            t.is(model && allText(model), '✧Dobrany do zadania: liczy i układa dane w tabele');
            const user = findByClass(block({ aspect: 'Marek', aspect_explicit: true }), 'cs-subagent-selection');
            t.is(user && allText(user), '✧Wybrany przez Ciebie');
            t.is(findByClass(block({}), 'cs-subagent-selection'), null);
        });
    } finally { setLocale('en'); }
});

