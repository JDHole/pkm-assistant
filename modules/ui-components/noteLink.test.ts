/**
 * `noteLink.ts` - notatki klikalne wszedzie (spec C, "Czat bez scian" 2.3.0). Zero `obsidian`
 * w pliku pod testem, wiec test wola go w golym Node podstawiajac WLASNA, minimalna atrape
 * `document` (wzor `Tile.test.ts`/`ToolCallDisplay.truncate.test.ts` w tym module) - `test.serial`,
 * bo atrapa siedzi na `globalThis.document`, wspoldzielonym stanem miedzy testami.
 */
import test from 'ava';
import {
    createNoteLink,
    installNoteLinkDelegation,
    isVaultNotePath,
    parseInternalLinkTarget,
    setNoteOpener,
} from './noteLink.js';
import type { NoteOpener } from './noteLink.js';

type Listener = (ev: unknown) => void;

interface FakeEl {
    tagName: string;
    className: string;
    textContent: string;
    href: string;
    parentElement: FakeEl | null;
    listeners: Record<string, Listener[]>;
    children: FakeEl[];
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    addEventListener(type: string, cb: Listener): void;
    removeEventListener(type: string, cb: Listener): void;
    appendChild(child: FakeEl): FakeEl;
    closest(selector: string): FakeEl | null;
    fire(type: string, ev?: unknown): void;
}

function makeFakeEl(tag: string): FakeEl {
    const attrs = new Map<string, string>();
    const el: FakeEl = {
        tagName: tag,
        className: '',
        textContent: '',
        href: '',
        parentElement: null,
        listeners: {},
        children: [],
        setAttribute(name, value) { attrs.set(name, value); },
        getAttribute(name) { return attrs.has(name) ? attrs.get(name)! : null; },
        addEventListener(type, cb) { (el.listeners[type] ||= []).push(cb); },
        removeEventListener(type, cb) {
            el.listeners[type] = (el.listeners[type] || []).filter(fn => fn !== cb);
        },
        appendChild(child) { child.parentElement = el; el.children.push(child); return child; },
        closest(selector) {
            let cur: FakeEl | null = el;
            while (cur) {
                const classes = cur.className.split(/\s+/).filter(Boolean);
                if (selector === 'a.internal-link' && cur.tagName.toLowerCase() === 'a' && classes.includes('internal-link')) {
                    return cur;
                }
                cur = cur.parentElement;
            }
            return null;
        },
        fire(type, ev) {
            if (ev && typeof ev === 'object' && 'preventDefault' in ev && !('bubbles' in ev)) {
                for (const cb of [...(el.listeners[type] || [])]) cb(ev);
                return ev;
            }
            const event = {
                type,
                target: el,
                defaultPrevented: false,
                preventDefault() { (event as { defaultPrevented: boolean }).defaultPrevented = true; },
                ...(typeof ev === 'object' && ev !== null ? ev : {}),
            };
            let cur: FakeEl | null = el;
            while (cur) {
                for (const cb of [...(cur.listeners[type] || [])]) cb(event);
                cur = cur.parentElement;
            }
            return event;
        },
    };
    return el;
}

function withFakeDocument<T>(fn: () => T): T {
    const prevDoc = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = { createElement: (tag: string) => makeFakeEl(tag) };
    try {
        return fn();
    } finally {
        (globalThis as Record<string, unknown>).document = prevDoc;
        setNoteOpener(null);
    }
}

// ── isVaultNotePath: tabela literalow (spec C) ────────────────────────────────

test('isVaultNotePath: tabela literalow ze spec', t => {
    t.true(isVaultNotePath('Home.md'));
    t.false(isVaultNotePath('https://x'));
    t.false(isVaultNotePath('folder/'));
});

test('isVaultNotePath: .canvas i .base tez licza sie jako notatka', t => {
    t.true(isVaultNotePath('Board.canvas'));
    t.true(isVaultNotePath('Table.base'));
});

test('isVaultNotePath: biale znaki na koncach odrzucone', t => {
    t.false(isVaultNotePath(' Home.md'));
    t.false(isVaultNotePath('Home.md '));
});

test('isVaultNotePath: schemat bez // (obsidian:, mailto:) odrzucony', t => {
    t.false(isVaultNotePath('obsidian://open?file=Home.md'));
    t.false(isVaultNotePath('mailto:x@y.pl'));
});

test('isVaultNotePath: nie-string i pusty string odrzucone', t => {
    t.false(isVaultNotePath(''));
    t.false(isVaultNotePath(null as unknown as string));
    t.false(isVaultNotePath(undefined as unknown as string));
});

test('isVaultNotePath: rozszerzenie spoza listy odrzucone', t => {
    t.false(isVaultNotePath('Zdjecie.png'));
    t.false(isVaultNotePath('Notatka.txt'));
    // Ukryte segmenty (recenzja C): pamiec agenta, konfiguracja Obsidiana - klik dawalby pusta karte.
    t.false(isVaultNotePath('.pkm-assistant/agents/claudzik/memory/brain.md'));
    t.false(isVaultNotePath('.obsidian/plugins/x/notatka.md'));
    t.false(isVaultNotePath('Folder/.ukryty/Notatka.md'));
    t.true(isVaultNotePath('Folder.v2/Notatka.md'));
});

// ── createNoteLink: z zarejestrowanym openerem ────────────────────────────────

test.serial('createNoteLink z openerem: klik woła opener z dokladna sciezka', t => {
    withFakeDocument(() => {
        const calls: Array<{ path: string; ev: unknown }> = [];
        const opener: NoteOpener = (path, ev) => { calls.push({ path, ev }); };
        setNoteOpener(opener);
        const parent = makeFakeEl('div');
        const el = createNoteLink(parent as unknown as HTMLElement, 'Notes/Foo.md') as unknown as FakeEl;

        t.is(el.tagName, 'a');
        t.is(el.className, 'cs-note-link');
        t.is(el.getAttribute('data-path'), 'Notes/Foo.md');
        t.is(el.textContent, 'Foo');
        t.is(el.href, '#');

        let prevented = false;
        const fakeEvent = { type: 'click', preventDefault() { prevented = true; } };
        el.fire('click', fakeEvent);
        t.true(prevented, 'href="#" nie ma skoczyc po stronie');
        t.is(calls.length, 1);
        t.is(calls[0].path, 'Notes/Foo.md');
        t.is(calls[0].ev, fakeEvent);
    });
});

test.serial('createNoteLink: label jawny wygrywa z nazwa pliku', t => {
    withFakeDocument(() => {
        setNoteOpener(() => { /* noop */ });
        const parent = makeFakeEl('div');
        const el = createNoteLink(parent as unknown as HTMLElement, 'Notes/Foo.md', 'Wlasna etykieta') as unknown as FakeEl;
        t.is(el.textContent, 'Wlasna etykieta');
    });
});

test.serial('createNoteLink: nazwa domyslna to basename bez rozszerzenia i bez folderow', t => {
    withFakeDocument(() => {
        setNoteOpener(() => { /* noop */ });
        const parent = makeFakeEl('div');
        const el = createNoteLink(parent as unknown as HTMLElement, 'a/b/Plan porzadkow.md') as unknown as FakeEl;
        t.is(el.textContent, 'Plan porzadkow');
    });
});

// ── createNoteLink: bez openera ───────────────────────────────────────────────

test.serial('createNoteLink bez openera: element bez href i bez obslugi kliku', t => {
    withFakeDocument(() => {
        setNoteOpener(null);
        const parent = makeFakeEl('div');
        const el = createNoteLink(parent as unknown as HTMLElement, 'Notes/Foo.md') as unknown as FakeEl;

        t.is(el.tagName, 'span');
        t.is(el.href, '');
        t.falsy(el.listeners.click);
        t.is(el.getAttribute('data-path'), 'Notes/Foo.md');
        t.is(el.textContent, 'Foo');
    });
});

test.serial('createNoteLink: element powstaje w dokumencie rodzica, nie w dokumencie z fokusem', t => {
    // Dwa okna: "z fokusem" (globalny document) i okno wyskakujące, w którym wisi rodzic.
    const created: string[] = [];
    const popoutDoc = { createElement: (tag: string) => { created.push(`popout:${tag}`); return makeFakeEl(tag); } };
    const prevDoc = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = { createElement: (tag: string) => { created.push(`fokus:${tag}`); return makeFakeEl(tag); } };
    try {
        const parent = makeFakeEl('div') as FakeEl & { ownerDocument?: unknown };
        parent.ownerDocument = popoutDoc;
        const link = createNoteLink(parent as unknown as HTMLElement, 'Home.md');
        t.deepEqual(created, ['popout:span']);
        t.is((link as unknown as FakeEl).getAttribute('data-path'), 'Home.md');
        t.is(parent.children.length, 1);
    } finally {
        (globalThis as Record<string, unknown>).document = prevDoc;
        setNoteOpener(null);
    }
});

// ── parseInternalLinkTarget ───────────────────────────────────────────────────

test('parseInternalLinkTarget: obsługuje [[Notatka]], [[Folder/Notatka]], [[Notatka#Nagłówek]] i odrzuca protokoły', t => {
    t.deepEqual(parseInternalLinkTarget('Notatka'), { linkpath: 'Notatka', subpath: '' });
    t.deepEqual(parseInternalLinkTarget('Folder/Notatka'), { linkpath: 'Folder/Notatka', subpath: '' });
    t.deepEqual(parseInternalLinkTarget('Notatka#Nagłówek'), { linkpath: 'Notatka', subpath: '#Nagłówek' });
    t.deepEqual(parseInternalLinkTarget('  Notatka#^blok  '), { linkpath: 'Notatka', subpath: '#^blok' });
    t.is(parseInternalLinkTarget('#Nagłówek'), null);
    t.is(parseInternalLinkTarget(''), null);
    t.is(parseInternalLinkTarget('   '), null);
    t.is(parseInternalLinkTarget('https://evil.example/doc'), null);
    t.is(parseInternalLinkTarget('javascript:alert(1)'), null);
    t.is(parseInternalLinkTarget('obsidian://open?file=Notatka'), null);
});

// ── createNoteLink: środkowy przycisk ─────────────────────────────────────────

test.serial('createNoteLink: środkowy przycisk (auxclick button=1) otwiera notatkę, prawy nie', t => {
    withFakeDocument(() => {
        const opened: string[] = [];
        setNoteOpener((path) => { opened.push(path); });
        const parent = makeFakeEl('div');
        const el = createNoteLink(parent as unknown as HTMLElement, 'Notes/Foo.md') as unknown as FakeEl;

        el.fire('auxclick', { button: 2 });
        t.deepEqual(opened, []);

        el.fire('auxclick', { button: 1 });
        t.deepEqual(opened, ['Notes/Foo.md']);
    });
});

// ── installNoteLinkDelegation ─────────────────────────────────────────────────

test.serial('installNoteLinkDelegation: klik, Ctrl/Cmd-klik, środkowy przycisk, Enter oraz dziecko wewnątrz linku', t => {
    withFakeDocument(() => {
        const calls: Array<{ path: string; type: string }> = [];
        setNoteOpener((path, ev) => { calls.push({ path, type: ev?.type ?? '' }); });
        const container = makeFakeEl('div');
        const link = makeFakeEl('a');
        link.className = 'internal-link';
        link.setAttribute('data-href', 'Folder/Notatka#Sekcja');
        const strong = makeFakeEl('strong');
        strong.textContent = 'alias';
        link.appendChild(strong);
        container.appendChild(link);

        const ext = makeFakeEl('a');
        ext.className = 'external-link';
        ext.setAttribute('href', 'https://example.com');
        container.appendChild(ext);

        const detach = installNoteLinkDelegation(container as unknown as HTMLElement);

        strong.fire('click', {});
        link.fire('click', { ctrlKey: true });
        link.fire('click', { metaKey: true });
        link.fire('auxclick', { button: 1 });
        link.fire('keydown', { key: 'Enter' });

        // Zdarzenia nieotwierające: prawy przycisk, inny klawisz, link zewnętrzny.
        link.fire('auxclick', { button: 2 });
        link.fire('keydown', { key: 'Escape' });
        const extEv = ext.fire('click', {}) as unknown as { defaultPrevented: boolean };
        t.false(extEv.defaultPrevented);

        t.deepEqual(calls, [
            { path: 'Folder/Notatka#Sekcja', type: 'click' },
            { path: 'Folder/Notatka#Sekcja', type: 'click' },
            { path: 'Folder/Notatka#Sekcja', type: 'click' },
            { path: 'Folder/Notatka#Sekcja', type: 'auxclick' },
            { path: 'Folder/Notatka#Sekcja', type: 'keydown' },
        ]);

        detach();
        calls.length = 0;
        link.fire('click', {});
        link.fire('auxclick', { button: 1 });
        link.fire('keydown', { key: 'Enter' });
        t.deepEqual(calls, []);
    });
});

test.serial('installNoteLinkDelegation: aktywne zaznaczenie tekstu (menu Cytuj) wstrzymuje otwarcie kliknięciem, bierze okno z docOf(container)', t => {
    const selectionState = { isCollapsed: false, rangeCount: 1, toString: () => 'wybrany tekst' };
    const prevDoc = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = { createElement: (tag: string) => makeFakeEl(tag) };
    try {
        const opened: string[] = [];
        setNoteOpener((path) => { opened.push(path); });
        const container = makeFakeEl('div') as FakeEl & { ownerDocument?: unknown };
        container.ownerDocument = {
            defaultView: { getSelection: () => selectionState },
        };
        const link = makeFakeEl('a');
        link.className = 'internal-link';
        link.setAttribute('data-href', 'Notatka');
        container.appendChild(link);

        const detach = installNoteLinkDelegation(container as unknown as HTMLElement);
        const blockedEv = link.fire('click', {}) as unknown as { defaultPrevented: boolean };
        t.false(blockedEv.defaultPrevented);
        t.deepEqual(opened, []);

        selectionState.isCollapsed = true;
        const allowedEv = link.fire('click', {}) as unknown as { defaultPrevented: boolean };
        t.true(allowedEv.defaultPrevented);
        t.deepEqual(opened, ['Notatka']);
        detach();
    } finally {
        (globalThis as Record<string, unknown>).document = prevDoc;
        setNoteOpener(null);
    }
});
