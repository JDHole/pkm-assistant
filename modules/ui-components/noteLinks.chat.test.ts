/**
 * Test integracyjny klikalnych linków do notatek (`[[Notatka]]`, `[[Folder/Notatka|alias]]`,
 * `[[Notatka#Nagłówek]]`) przez prawdziwą drogę renderowania dymka w `ChatView`:
 * `renderView` -> `append_message` / `render_messages` -> `renderUntrustedMarkdown` ->
 * delegacja na `messages_container` -> `setNoteOpener` / `makeNoteOpener`.
 */
import test from 'ava';
import { register } from 'node:module';
import { setLocale } from '../../core/i18n/index.js';
import type { ChatViewLike } from '../chat/index.js';

const hostSource = `
export * from 'obsidian';
export { default } from 'obsidian';
import { Notice as BaseNotice } from 'obsidian';
export const notices = [];
export class Notice extends BaseNotice {
    constructor(message, timeout) { super(message, timeout); notices.push(message); }
}`;
const hostUrl = 'data:text/javascript,' + encodeURIComponent(hostSource);
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
    if (specifier === 'obsidian' && context.parentURL !== ${JSON.stringify(hostUrl)})
        return { url: ${JSON.stringify(hostUrl)}, shortCircuit: true };
    return next(specifier, context);
}
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const host = await import('obsidian') as unknown as typeof import('obsidian') & { notices: unknown[] };
const { MarkdownRenderer, Platform, TFile } = host;
const { openNoteWithRegistry } = await import('./noteLink.js');
const { ChatView } = await import('../chat/index.js');
const { renderUntrustedMarkdown } = await import('./untrustedMarkdown.js');

function enhanceDom(rootDoc?: Document) {
    const activeLoads: string[] = [];
    const selectionState = { isCollapsed: true, rangeCount: 0, text: '' };
    function makeDoc(): Document {
        const docListeners = new Map<string, Array<(ev: Event) => void>>();
        const viewEvents = new EventTarget();
        const doc = {
            defaultView: Object.assign(viewEvents, {
                innerHeight: 800,
                getSelection: () => ({
                    isCollapsed: selectionState.isCollapsed,
                    rangeCount: selectionState.rangeCount,
                    toString: () => selectionState.text,
                }),
            }),
            body: null as unknown as HTMLElement,
            addEventListener(name: string, listener: unknown) {
                if (typeof listener === 'function') {
                    const list = docListeners.get(name) ?? [];
                    list.push(listener as (ev: Event) => void);
                    docListeners.set(name, list);
                }
            },
            removeEventListener(name: string, listener: unknown) {
                const list = docListeners.get(name);
                if (!list) return;
                docListeners.set(name, list.filter(item => item !== listener));
            },
            createElement: makeElement,
            createTextNode(value: string) {
                const el = makeElement('#text');
                el.setText(value);
                return el;
            },
        } as unknown as Document;

        function makeElement(tag: string): HTMLElement {
            const el = createEl(tag as 'div');
            const attrs = new Map<string, string>();
            const classes = new Set<string>();
            const children: HTMLElement[] = [];
            const listeners = new Map<string, Array<(ev: Event) => void>>();
            let text = '';

            const syncClassAttr = () => {
                if (classes.size) attrs.set('class', [...classes].join(' '));
                else attrs.delete('class');
            };

            Object.defineProperties(el, {
                ownerDocument: { value: doc, configurable: true },
                nodeType: { value: tag === '#text' ? 3 : 1 },
                localName: { value: tag },
                namespaceURI: { value: ['svg', 'image', 'path'].includes(tag) ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml' },
                className: {
                    get: () => [...classes].join(' '),
                    set: (value: string) => {
                        classes.clear();
                        for (const item of String(value || '').split(/\s+/).filter(Boolean)) classes.add(item);
                        syncClassAttr();
                    },
                },
                classList: {
                    value: {
                        add: (...names: string[]) => { for (const n of names) if (n) classes.add(n); syncClassAttr(); },
                        remove: (...names: string[]) => { for (const n of names) classes.delete(n); syncClassAttr(); },
                        toggle: (name: string, force?: boolean) => {
                            const next = force === undefined ? !classes.has(name) : !!force;
                            if (next) classes.add(name); else classes.delete(name);
                            syncClassAttr();
                            return next;
                        },
                        contains: (name: string) => classes.has(name),
                    },
                },
                attributes: { get: () => [...attrs].map(([name, value]) => ({ name, localName: name.split(':').at(-1), value })) },
                children: { get: () => children },
                childNodes: { get: () => children },
                firstChild: { get: () => children[0] ?? null },
                nextSibling: { get: () => el.parentElement?.children[Array.from(el.parentElement.children).indexOf(el) + 1] ?? null },
                textContent: {
                    get: () => text + children.map(child => child.textContent).join(''),
                    set: (value: string) => { text = value ?? ''; children.length = 0; },
                },
            });

            el.setAttribute = (name, value) => {
                if (name === 'class') { el.className = value; return; }
                attrs.set(name, value);
                if (tag === 'img' && name === 'src' && /^(?:https?:|\/\/)/i.test(value)) activeLoads.push(value);
            };
            el.getAttribute = name => (name === 'class' ? (classes.size ? el.className : null) : attrs.get(name) ?? null);
            el.hasAttribute = name => (name === 'class' ? classes.size > 0 : attrs.has(name));
            el.removeAttribute = name => {
                if (name === 'class') classes.clear();
                attrs.delete(name);
            };
            el.setText = value => { el.textContent = String(value); };
            el.addClass = (...names: string[]) => { el.classList.add(...names); return el; };
            el.removeClass = (...names: string[]) => { el.classList.remove(...names); return el; };
            el.toggleClass = (names: string | string[], force?: boolean) => {
                for (const n of Array.isArray(names) ? names : [names]) el.classList.toggle(n, force);
                return el;
            };
            el.remove = () => { el.parentElement?.removeChild(el); };
            el.removeChild = child => {
                const index = children.indexOf(child as Node as HTMLElement);
                if (index >= 0) children.splice(index, 1);
                Object.assign(child, { parentElement: null, parentNode: null });
                return child;
            };
            el.insertBefore = (child, before) => {
                child.parentNode?.removeChild(child);
                const index = before === null ? children.length : children.indexOf(before as HTMLElement);
                children.splice(index < 0 ? children.length : index, 0, child as Node as HTMLElement);
                Object.assign(child, { parentElement: el, parentNode: el });
                return child;
            };
            el.appendChild = child => el.insertBefore(child, null);
            el.replaceWith = (...nodes) => {
                for (const node of nodes) if (typeof node !== 'string') el.parentElement?.insertBefore(node, el);
                el.remove();
            };
            el.empty = () => { for (const child of [...children]) child.remove(); return el; };
            el.contains = node => node === el || children.some(child => child.contains(node));
            el.matches = selector => {
                if (selector === 'a.internal-link') return tag.toLowerCase() === 'a' && classes.has('internal-link');
                return false;
            };
            el.closest = ((selector: string) => {
                let cur: HTMLElement | null = el;
                while (cur) {
                    if (cur.matches(selector)) return cur;
                    cur = cur.parentElement;
                }
                return null;
            }) as typeof el.closest;
            el.createEl = ((name: string, opts?: DomElementInfo) => {
                const child = doc.createElement(name);
                if (opts?.text != null) child.setText(String(opts.text));
                if (opts?.cls) child.className = Array.isArray(opts.cls) ? opts.cls.join(' ') : String(opts.cls);
                for (const [key, value] of Object.entries(opts?.attr ?? {})) child.setAttribute(key, String(value));
                return el.appendChild(child);
            }) as typeof el.createEl;
            el.createDiv = opts => el.createEl('div', opts);
            el.createSpan = opts => el.createEl('span', opts);
            el.addEventListener = (name: string, listener: unknown) => {
                if (typeof listener === 'function') {
                    const list = listeners.get(name) ?? [];
                    list.push(listener as (ev: Event) => void);
                    listeners.set(name, list);
                }
            };
            el.removeEventListener = (name: string, listener: unknown) => {
                const list = listeners.get(name);
                if (!list) return;
                listeners.set(name, list.filter(item => item !== listener));
            };
            el.dispatchEvent = event => {
                if (!event.target) Object.defineProperty(event, 'target', { value: el, configurable: true });
                for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event);
                if (event.bubbles && !event.cancelBubble && el.parentElement) {
                    el.parentElement.dispatchEvent(event);
                }
                return !event.defaultPrevented;
            };
            el.querySelectorAll = (selector: string) => {
                const out: HTMLElement[] = [];
                const wantCls = selector.startsWith('.') ? selector.slice(1) : null;
                for (const child of children) {
                    if ((wantCls && child.classList.contains(wantCls)) || child.localName === selector) out.push(child);
                    out.push(...Array.from(child.querySelectorAll<HTMLElement>(selector)));
                }
                return out as unknown as NodeListOf<Element>;
            };
            el.querySelector = (selector: string) => el.querySelectorAll(selector)[0] ?? null;
            el.click = () => { el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); };
            return el;
        }

        doc.body = makeElement('body');
        return doc;
    }

    const doc = rootDoc ?? makeDoc();
    return { doc, root: doc.createElement('div'), activeLoads, selectionState };
}

/** Atrapa renderera Obsidiana dla wikilinków, osadzeń ![[plik]], linków zewnętrznych i surowego HTML. */
function obsidianLikeMarkdown(markdown: string, target: HTMLElement): void {
    const attrs = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    const p = target.createEl('p');
    const stack: HTMLElement[] = [p];
    for (const match of markdown.matchAll(/!\[\[[^\]]+\]\]|\[\[[^\]]+\]\]|!?\[[^\]]*\]\([^)]*\)|<\/?[a-z][^>]*>|[^!\[<]+|./gis)) {
        const token = match[0];
        const parent = stack[stack.length - 1];
        const html = /^<(\/?)([\w-]+)/.exec(token);
        const mdLink = /^(!?)\[([^\]]*)\]\(([^)]*)\)$/.exec(token);
        if (html) {
            if (html[1]) { if (stack.length > 1) stack.pop(); continue; }
            const el = parent.createEl(html[2] as 'div');
            for (const attr of token.matchAll(attrs)) el.setAttribute(attr[1], attr[2] ?? attr[3] ?? attr[4]);
            if (!['img', 'source', 'link', 'input', 'embed'].includes(html[2])) stack.push(el);
        } else if (token.startsWith('![[')) {
            const inner = token.slice(3, -2);
            parent.createEl('span', { cls: 'internal-embed', attr: { src: inner, alt: inner } })
                .createEl('img', { attr: { src: inner } });
        } else if (token.startsWith('[[')) {
            const inner = token.slice(2, -2);
            const pipe = inner.indexOf('|');
            const targetHref = pipe >= 0 ? inner.slice(0, pipe) : inner;
            const label = pipe >= 0 ? inner.slice(pipe + 1) : targetHref.replace('#', ' > ');
            parent.createEl('a', {
                cls: 'internal-link',
                text: label,
                attr: { 'data-href': targetHref, href: targetHref, target: '_blank', rel: 'noopener nofollow' },
            });
        } else if (mdLink) {
            if (mdLink[1]) {
                parent.createEl('img', { attr: { src: mdLink[3], alt: mdLink[2] } });
            } else {
                parent.createEl('a', {
                    cls: 'external-link',
                    text: mdLink[2],
                    attr: { href: mdLink[3], target: '_blank', rel: 'noopener nofollow' },
                });
            }
        } else if (token.trim()) {
            parent.appendChild(parent.ownerDocument.createTextNode(token));
        }
    }
}

function collectElements(root: Element, predicate: (el: HTMLElement) => boolean): HTMLElement[] {
    const result: HTMLElement[] = [];
    for (const child of Array.from(root.children) as HTMLElement[]) {
        if (predicate(child)) result.push(child);
        result.push(...collectElements(child, predicate));
    }
    return result;
}

async function makeChatFixture(t: import('ava').ExecutionContext, opts?: {
    notes?: Record<string, string>;
    files?: string[];
    mobile?: boolean;
    phone?: boolean;
    locale?: 'pl' | 'en';
}) {
    const prevMobile = Platform.isMobile;
    const prevPhone = Platform.isPhone;
    const prevRender = MarkdownRenderer.render;
    const prevWinAdd = window.addEventListener;
    const prevWinRemove = window.removeEventListener;
    const winEvents = new EventTarget();
    window.addEventListener = winEvents.addEventListener.bind(winEvents);
    window.removeEventListener = winEvents.removeEventListener.bind(winEvents);
    Platform.isMobile = !!opts?.mobile;
    Platform.isPhone = !!opts?.phone;
    setLocale(opts?.locale ?? 'pl');
    host.notices.length = 0;

    const notes = new Map<string, string>(Object.entries(opts?.notes ?? {
        Notatka: 'Notatka.md',
        'Folder/Notatka': 'Folder/Notatka.md',
        'Notatka.md': 'Notatka.md',
        'Folder/Notatka.md': 'Folder/Notatka.md',
    }));
    const vaultFiles = new Set<string>([...notes.values(), ...(opts?.files ?? [])]);
    const fileAt = (path: string) => {
        const file = new TFile();
        file.path = path;
        file.name = path.split('/').pop() || path;
        file.basename = file.name.replace(/\.[^.]+$/, '');
        file.extension = file.name.includes('.') ? file.name.split('.').pop()! : '';
        return file;
    };
    const opened: Array<{ path: string; state: unknown }> = [];
    const openLinkTextCalls: string[] = [];
    const metadataLookups: string[] = [];

    const app = {
        workspace: {
            getActiveFile: () => null,
            getLeaf: (mode: string) => ({ mode, openFile: async (file: InstanceType<typeof TFile>, state: unknown) => { opened.push({ path: file.path, state }); } }),
            openLinkText: async (linktext: string) => {
                openLinkTextCalls.push(linktext);
            },
        },
        vault: {
            getMarkdownFiles: () => [],
            getAllLoadedFiles: () => [],
            getAbstractFileByPath: (path: string) => vaultFiles.has(path) ? fileAt(path) : null,
        },
        metadataCache: {
            getFirstLinkpathDest: (linkpath: string) => {
                metadataLookups.push(linkpath);
                const resolved = notes.get(linkpath);
                return resolved ? fileAt(resolved) : null;
            },
        },
    };
    const agent = { name: 'Jaskier' };
    const settings = { pkmAssistant: { enableOczko: false } };
    const plugin = {
        app,
        env: { settings },
        settings,
        agentManager: {
            getActiveAgent: () => agent,
            getAgent: () => agent,
            getActiveAgentSkills: () => [],
            getAllAgents: () => [agent],
        },
    };

    const domEnv = enhanceDom();
    const view = new ChatView({ app, id: 'note-links-chat' }, plugin as never) as ChatViewLike;
    // Podmień container na węzeł z prawdziwymi classList/closest/bubbles w osobnym oknie doc.
    (view as unknown as { container: HTMLElement }).container = domEnv.root;
    MarkdownRenderer.render = async (_app, markdown, target) => {
        obsidianLikeMarkdown(markdown, target);
    };

    t.teardown(async () => {
        await view.onClose();
        MarkdownRenderer.render = prevRender;
        window.addEventListener = prevWinAdd;
        window.removeEventListener = prevWinRemove;
        Platform.isMobile = prevMobile;
        Platform.isPhone = prevPhone;
        setLocale('en');
        host.notices.length = 0;
    });

    await view.renderView();
    return { view, notes, opened, openLinkTextCalls, metadataLookups, vaultFiles, domEnv };
}

test.serial('otwieracz: dokładna ścieżka z # lub :, ukryty i świeży plik, nagłówek, a brak pliku nic nie tworzy', async t => {
    const { view, opened, openLinkTextCalls, metadataLookups, vaultFiles } = await makeChatFixture(t, {
        files: [
            'Zadanie #1.md',
            'Spotkanie: budzet.md',
            '.pkm-assistant/agents/x/brain.md',
            'Swieza.md',
        ],
    });
    t.truthy(view);
    for (const path of ['Zadanie #1.md', 'Spotkanie: budzet.md', '.pkm-assistant/agents/x/brain.md', 'Swieza.md']) {
        openNoteWithRegistry(path);
    }
    openNoteWithRegistry('Notatka#Nagłówek');
    openNoteWithRegistry('Brak.md');

    t.deepEqual(opened, [
        { path: 'Zadanie #1.md', state: undefined },
        { path: 'Spotkanie: budzet.md', state: undefined },
        { path: '.pkm-assistant/agents/x/brain.md', state: undefined },
        { path: 'Swieza.md', state: undefined },
        { path: 'Notatka.md', state: { eState: { subpath: '#Nagłówek' } } },
    ]);
    t.false(metadataLookups.includes('Zadanie #1.md'));
    t.false(metadataLookups.includes('Spotkanie: budzet.md'));
    t.false(metadataLookups.includes('.pkm-assistant/agents/x/brain.md'));
    t.false(metadataLookups.includes('Swieza.md'));
    t.deepEqual(openLinkTextCalls, [], 'openLinkText umie założyć brakującą notatkę');
    t.deepEqual(host.notices, ['Nie znaleziono notatki: Brak.md']);
    t.false(vaultFiles.has('Brak.md'));
});

test.serial('dymek asystenta: [[Notatka]], [[Folder/Notatka|alias]] i [[Notatka#Nagłówek]] otwierają nową kartę po kliku, Ctrl/Cmd-kliku, środkowym i Enterze', async t => {
    const { view, opened } = await makeChatFixture(t);
    const md = 'Zobacz [[Notatka]], [[Folder/Notatka|mój alias]] oraz [[Notatka#Nagłówek]].';
    await view.append_message('assistant', md);

    const links = collectElements(view.messages_container, el => el.localName === 'a' && el.classList.contains('internal-link'));
    t.is(links.length, 3);
    t.deepEqual(links.map(l => [l.getAttribute('data-href'), l.textContent, l.classList.contains('is-unresolved')]), [
        ['Notatka', 'Notatka', false],
        ['Folder/Notatka', 'mój alias', false],
        ['Notatka#Nagłówek', 'Notatka > Nagłówek', false],
    ]);

    links[0].click();
    links[1].dispatchEvent(Object.assign(new Event('click', { bubbles: true, cancelable: true }), { ctrlKey: true }));
    links[1].dispatchEvent(Object.assign(new Event('click', { bubbles: true, cancelable: true }), { metaKey: true }));
    links[2].dispatchEvent(Object.assign(new Event('auxclick', { bubbles: true, cancelable: true }), { button: 1 }));
    links[2].dispatchEvent(Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key: 'Enter' }));

    t.deepEqual(opened, [
        { path: 'Notatka.md', state: undefined },
        { path: 'Folder/Notatka.md', state: undefined },
        { path: 'Folder/Notatka.md', state: undefined },
        { path: 'Notatka.md', state: { eState: { subpath: '#Nagłówek' } } },
        { path: 'Notatka.md', state: { eState: { subpath: '#Nagłówek' } } },
    ]);
    t.deepEqual(host.notices, []);
});

test.serial('[[Zadanie #1]] bez .md najpierw sprawdza plik Zadanie #1.md, dopiero potem notatkę Zadanie z nagłówkiem', async t => {
    const withFile = await makeChatFixture(t, {
        notes: { Zadanie: 'Zadanie.md' },
        files: ['Zadanie #1.md'],
    });
    await withFile.view.append_message('assistant', 'Otwórz [[Zadanie #1]].');
    const [link1] = collectElements(withFile.view.messages_container, el => el.localName === 'a' && el.classList.contains('internal-link'));
    t.truthy(link1);
    t.false(link1.classList.contains('is-unresolved'));
    link1.click();
    t.deepEqual(withFile.opened, [{ path: 'Zadanie #1.md', state: undefined }]);

    // Gdy Zadanie #1.md nie istnieje, spada na notatkę Zadanie z nagłówkiem #1.
    withFile.vaultFiles.delete('Zadanie #1.md');
    link1.click();
    t.deepEqual(withFile.opened, [
        { path: 'Zadanie #1.md', state: undefined },
        { path: 'Zadanie.md', state: { eState: { subpath: '#1' } } },
    ]);

    // Gdy istnieje wyłącznie plik Zadanie #1.md (bez Zadanie.md), link nie jest oznaczony jako is-unresolved.
    const onlyHashFile = await makeChatFixture(t, {
        notes: {},
        files: ['Zadanie #1.md'],
    });
    await onlyHashFile.view.append_message('assistant', 'Otwórz [[Zadanie #1]].');
    const [link2] = collectElements(onlyHashFile.view.messages_container, el => el.localName === 'a' && el.classList.contains('internal-link'));
    t.false(link2.classList.contains('is-unresolved'), 'istniejący plik Zadanie #1.md nie może być wyszarzony');
    link2.click();
    t.deepEqual(onlyHashFile.opened, [{ path: 'Zadanie #1.md', state: undefined }]);
});

test.serial('wczytanie rozmowy (render_messages): linki działają i brak notatki dostaje is-unresolved oraz komunikat PL i EN bez wywołania openLinkText', async t => {
    const { view, notes, opened } = await makeChatFixture(t, { locale: 'pl' });
    view.rollingWindow.messages.push({
        role: 'assistant',
        content: 'Istnieje [[Notatka]], brak [[Nieistniejąca]].',
    });
    await view.render_messages();

    const links = collectElements(view.messages_container, el => el.localName === 'a' && el.classList.contains('internal-link'));
    t.is(links.length, 2);
    t.false(links[0].classList.contains('is-unresolved'));
    t.true(links[1].classList.contains('is-unresolved'));

    links[1].click();
    t.deepEqual(opened, []);
    t.deepEqual(host.notices, ['Nie znaleziono notatki: Nieistniejąca']);

    setLocale('en');
    links[1].click();
    t.deepEqual(opened, []);
    t.deepEqual(host.notices, [
        'Nie znaleziono notatki: Nieistniejąca',
        'Note not found: Nieistniejąca',
    ]);

    // Notatka istniała przy renderze, potem zniknęła z vaulta — klik nadal nie tworzy jej po cichu.
    notes.delete('Notatka');
    links[0].click();
    t.deepEqual(opened, []);
    t.is(host.notices[2], 'Note not found: Notatka');
});

test.serial('bezpieczeństwo untrustedMarkdown: link zewnętrzny, osadzenie ![[plik]], zdalny obraz i fałszywy internal-link z protokołem', async t => {
    const { view, opened, domEnv } = await makeChatFixture(t, { locale: 'pl' });
    const md = [
        'Zewnętrzny: [strona](https://example.com/doc)',
        'Osadzenie: ![[obrazek.png]]',
        'Zdalny obraz: ![a](https://evil.example/p.png?d=SEKRET)',
        'Zdalny wikilink: ![[https://evil.example/w.png]]',
        'XSS HTML: <a class="internal-link" href="javascript:alert(1)">xss</a>',
        'Fałszywy internal-link: <a class="internal-link" data-href="https://evil.example/x">klik</a>',
    ].join(' ');
    await view.append_message('assistant', md);

    t.deepEqual(domEnv.activeLoads, []);
    const textEl = view.messages_container.querySelector<HTMLElement>('.cs-message__text')!;
    const buttons = collectElements(textEl, el => el.localName === 'button');
    t.deepEqual(buttons.map(b => b.textContent), ['Pokaż', 'Pokaż']);

    const ext = collectElements(view.messages_container, el => el.localName === 'a' && el.classList.contains('external-link'));
    t.is(ext.length, 1);
    t.is(ext[0].getAttribute('href'), 'https://example.com/doc');
    const extEvent = new Event('click', { bubbles: true, cancelable: true });
    ext[0].dispatchEvent(extEvent);
    t.false(extEvent.defaultPrevented);
    t.deepEqual(opened, []);

    const embeds = collectElements(view.messages_container, el => el.classList.contains('internal-embed'));
    t.is(embeds.length, 1);
    t.is(embeds[0].getAttribute('src'), 'obrazek.png');

    // Link z javascript: został unieszkodliwiony już w prepareUntrustedMarkdown jako tekst (&lt;a...).
    t.true(textEl.textContent!.includes('&lt;a class="internal-link" href="javascript:alert(1)">'));
    // Fałszywy internal-link z https:// dostaje is-unresolved i nigdy nie otwiera URL-a.
    const spoof = collectElements(view.messages_container, el => el.localName === 'a' && el.classList.contains('internal-link'));
    t.is(spoof.length, 1);
    t.true(spoof[0].classList.contains('is-unresolved'));
    t.is(spoof[0].getAttribute('href'), null);
    spoof[0].click();
    t.deepEqual(opened, []);
    t.deepEqual(host.notices, ['Nie znaleziono notatki: https://evil.example/x']);
});

test.serial('telefon i zaznaczanie tekstu (menu Cytuj): dotyk otwiera link, aktywne zaznaczenie nie nawiguje, a zamknięcie widoku odpina delegację', async t => {
    const { view, opened, domEnv } = await makeChatFixture(t, { mobile: true, phone: true });
    await view.append_message('assistant', 'Przeczytaj [[Notatka]].');

    const link = collectElements(view.messages_container, el => el.localName === 'a' && el.classList.contains('internal-link'))[0];

    // Gdy użytkownik ma zaznaczony tekst (menu Cytuj), kliknięcie na zaznaczeniu nie otwiera notatki.
    domEnv.selectionState.isCollapsed = false;
    domEnv.selectionState.rangeCount = 1;
    domEnv.selectionState.text = 'Notatka';
    link.click();
    t.deepEqual(opened, []);

    // Zwykłe dotknięcie (zaznaczenie zwinięte) otwiera notatkę.
    domEnv.selectionState.isCollapsed = true;
    domEnv.selectionState.rangeCount = 0;
    domEnv.selectionState.text = '';
    link.click();
    t.is(opened.length, 1);

    // Przerysowanie widoku nie podwaja nasłuchów, a onClose odpina je całkowicie.
    await view.renderView();
    await view.append_message('assistant', 'Ponownie [[Notatka]].');
    const linkAfterRerender = collectElements(view.messages_container, el => el.localName === 'a' && el.classList.contains('internal-link'))[0];
    linkAfterRerender.click();
    t.is(opened.length, 2);

    const oldContainer = view.messages_container;
    await view.onClose();
    const staleLink = collectElements(oldContainer, el => el.localName === 'a' && el.classList.contains('internal-link'))[0];
    staleLink.click();
    t.is(opened.length, 2);
});

test.serial('strumieniowanie dymka: kolejne klatki renderUntrustedMarkdown zachowują delegację kliku i klasę is-unresolved', async t => {
    const { view, opened } = await makeChatFixture(t, { locale: 'pl' });
    const agentDiv = view.messages_container.createDiv({ cls: 'cs-message cs-message--agent' });
    const textDiv = agentDiv.createDiv({ cls: 'cs-message__text' });

    await renderUntrustedMarkdown(view.app, 'Zobacz [[Not', textDiv, '', view);
    t.is(collectElements(textDiv, el => el.localName === 'a').length, 0);

    await renderUntrustedMarkdown(view.app, 'Zobacz [[Notatka]] i [[Brak]]', textDiv, '', view);
    const links = collectElements(textDiv, el => el.localName === 'a' && el.classList.contains('internal-link'));
    t.is(links.length, 2);
    t.false(links[0].classList.contains('is-unresolved'));
    t.true(links[1].classList.contains('is-unresolved'));

    links[0].click();
    links[1].click();
    t.deepEqual(opened, [{ path: 'Notatka.md', state: undefined }]);
    t.deepEqual(host.notices, ['Nie znaleziono notatki: Brak']);
});
