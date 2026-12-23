import test, { type ExecutionContext } from 'ava';
import { register } from 'node:module';
import { mock } from 'node:test';
import { ConfirmModal } from '../../ui-components/index.js';
import { Platform, Modal } from 'obsidian';
import { setLocale } from '../../../core/i18n/index.js';
import { AgentMemory, parseDeviceId, type DeviceId } from '../../memory/index.js';
import { SessionWriteConsent } from '../../../core/index.js';
import { SubTaskRegistry } from '../../sub-agents/index.js';
import { createTodoTool } from '../../tools/index.js';
import { SvgHelper } from '../../crystal-soul/index.js';
import { log } from '../../../core/utils/Logger.js';
import type { ChatViewLike } from './chatViewShape.js';

// Reuse the harness Menu, including its opened/close lifecycle. Only record events/notices.
const hostSource = `
export * from 'obsidian';
export { default } from 'obsidian';
import { Notice as BaseNotice, Menu as BaseMenu } from 'obsidian';
export const notices = [], menus = [];
export const getOpenMenus = () => BaseMenu.opened;
export class Notice extends BaseNotice {
    constructor(message, timeout) { super(message, timeout); notices.push(message); }
}
export class Menu extends BaseMenu {
    showAtMouseEvent(event) { this.event = event; menus.push(this); return super.showAtMouseEvent(event); }
    // Prawdziwy Menu ma hide() jako główne zamknięcie (close() to przestarzały alias); atrapa harnessu zna tylko close().
    hide() { this.close(); return this; }
}`;
const hostUrl = 'data:text/javascript,' + encodeURIComponent(hostSource);
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
    if (specifier === 'obsidian' && context.parentURL !== ${JSON.stringify(hostUrl)})
        return { url: ${JSON.stringify(hostUrl)}, shortCircuit: true };
    return next(specifier, context);
}
export async function load(url, context, next) {
    if (url.endsWith('.md')) return { format: 'module', source: 'export default ""', shortCircuit: true };
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
type Item = { title: string; icon: string; disabled: boolean; callback(): Promise<void> | void };
type HostMenu = { items: (Item | 'separator')[]; event: Event; close(): void };
const host = await import('obsidian') as unknown as typeof import('obsidian') & {
    menus: HostMenu[]; notices: string[]; getOpenMenus(): HostMenu[];
};
const { ChatView } = await import('../chat_view.js');
const { default: Plugin } = await import('../../../src/main.js');
const { SessionCloseModal } = await import('../SessionCloseModal.js');
const { SaveSessionModal } = await import('../SaveSessionModal.js');
const { OpenSessionModal } = await import('../OpenSessionModal.js');
const { getSessionActions } = await import('./sessionActions.js');

/** `archive_new` nie ma już guzika w oknie, ale silnik archiwizacji nadal go zna. */
function decide(review: InstanceType<typeof SaveSessionModal>, action: 'archive' | 'archive_new' | 'archive_close') {
    if (action === 'archive_new') review._resolveWith(action);
    else review.contentEl.querySelector('.pkm-review__actions')!.children[action === 'archive' ? 0 : 1].dispatchEvent(new Event('click'));
}

const patched = new WeakSet<HTMLElement>();
function browserEvents(el: HTMLElement): HTMLElement {
    if (patched.has(el)) return el;
    patched.add(el);
    el.querySelector = ((selector: string) => descendants(el).slice(1).find(child =>
        selector.startsWith('.') && child.className.split(' ').includes(selector.slice(1))) ?? null) as typeof el.querySelector;
    el.querySelectorAll = ((selector: string) => descendants(el).slice(1).filter(child =>
        selector.startsWith('.') && child.className.split(' ').includes(selector.slice(1)))) as unknown as typeof el.querySelectorAll;
    el.classList.add = (...names) => { el.className = [...new Set([...el.className.split(' ').filter(Boolean), ...names])].join(' '); };
    el.classList.remove = (...names) => { el.className = el.className.split(' ').filter(name => !names.includes(name)).join(' '); };
    el.classList.contains = name => el.className.split(' ').includes(name);
    el.classList.toggle = (name, force) => { const value = force ?? !el.classList.contains(name); if (value) el.classList.add(name); else el.classList.remove(name); return value; };
    el.addClass = (...names) => el.classList.add(...names);
    el.appendText = value => { el.textContent = (el.textContent ?? '') + value; };
    el.removeClass = (...names) => el.classList.remove(...names);
    const attributes = new Map<string, string>();
    el.setAttribute = (key, value) => { attributes.set(key, value); };
    el.getAttribute = key => attributes.get(key) ?? null;
    const events = new EventTarget();
    el.addEventListener = events.addEventListener.bind(events);
    el.removeEventListener = events.removeEventListener.bind(events);
    el.dispatchEvent = events.dispatchEvent.bind(events);
    Object.defineProperty(el, 'firstChild', { configurable: true, get: () => el.children[0] ?? null });
    Object.defineProperty(el, 'parentElement', { configurable: true, writable: true, value: null });
    const append = el.appendChild.bind(el);
    el.appendChild = ((child: HTMLElement) => {
        child.parentElement?.removeChild(child);
        Object.defineProperty(child, 'parentElement', { configurable: true, writable: true, value: el });
        return append(child);
    }) as typeof el.appendChild;
    const div = el.createDiv.bind(el), span = el.createSpan.bind(el), create = el.createEl.bind(el);
    const decorate = (child: HTMLElement, options: unknown) => {
        browserEvents(child);
        Object.defineProperty(child, 'parentElement', { configurable: true, writable: true, value: el });
        if (options && typeof options === 'object' && 'attr' in options && options.attr) {
            for (const [key, value] of Object.entries(options.attr)) child.setAttribute(key, String(value));
        }
        return child;
    };
    el.createDiv = options => decorate(div(options), options) as HTMLDivElement;
    el.createSpan = options => decorate(span(options), options) as HTMLSpanElement;
    el.createEl = ((tag, options) => decorate(create(tag, options), options)) as typeof el.createEl;
    return el;
}
function descendants(el: Element): Element[] { return [el, ...Array.from(el.children).flatMap(descendants)]; }
async function until<T>(read: () => T | undefined): Promise<T> {
    for (let i = 0; i < 200; i++) {
        const value = read();
        if (value !== undefined) return value;
        await new Promise<void>(resolve => setImmediate(resolve));
    }
    throw new Error('UI did not settle');
}
async function fixture(t: ExecutionContext, platform = 'phone', locale = 'en', deviceId: DeviceId | null = null) {
    Platform.isPhone = platform === 'phone'; Platform.isMobile = platform !== 'desktop'; setLocale(locale);
    host.notices.length = 0; host.menus.length = 0;
    for (const menu of host.getOpenMenus()) menu.close();
    const div = globalThis.createDiv;
    globalThis.createDiv = ((...args: Parameters<typeof createDiv>) => browserEvents(div(...args))) as typeof createDiv;
    const windowEvents = new EventTarget();
    window.addEventListener = windowEvents.addEventListener.bind(windowEvents);
    window.removeEventListener = windowEvents.removeEventListener.bind(windowEvents);
    const files = new Map<string, string>(), dirs = new Set<string>();
    let binned = 0;
    const trashed = () => [...files.keys()].filter(p => p.startsWith('system-trash/'));
    const adapter = {
        exists: async (path: string) => files.has(path) || dirs.has(path),
        read: async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error('missing'); return text; },
        write: async (path: string, text: string) => { files.set(path, text); },
        append: async (path: string, text: string) => { files.set(path, (files.get(path) ?? '') + text); },
        remove: async (path: string) => { files.delete(path); }, mkdir: async (path: string) => { dirs.add(path); },
        // Kosz hosta: bajty wychodzą poza folder agenta, pod `system-trash/<n>/`.
        trashSystem: async (path: string) => { files.set(`system-trash/${++binned}/${path.split('/').pop()}`, files.get(path)!); files.delete(path); return true; },
        trashLocal: async (path: string) => { files.set(`.trash/${path.split('/').pop()}`, files.get(path)!); files.delete(path); },
        list: async (path: string) => ({ files: [...files.keys()].filter(p => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/')), folders: [] }),
    };
    const memory = new AgentMemory({ adapter }, 'Mira', {}, deviceId);
    await memory.ensureMemoryStructure();
    const agent = { name: 'Mira', color: '#123456' };
    const app = { workspace: { getActiveFile: () => null }, vault: { adapter, getMarkdownFiles: () => [], getAllLoadedFiles: () => [] } };
    const settings = { pkmAssistant: { enableOczko: false, enableAutoSummarization: false } };
    const plugin = { app, env: { settings }, settings, agentManager: {
        getActiveAgent: () => agent, getAgent: () => agent, getActiveAgentSkills: () => [], getAllAgents: () => [agent],
        getActiveMemory: () => memory, getAgentMemory: () => memory, switchAgent() {},
    } };
    const opened: Modal[] = [];
    const closed = new Set<Modal>();
    const open = Modal.prototype.open, close = Modal.prototype.close, svg = SvgHelper.toElement;
    Modal.prototype.open = function () { browserEvents(this.contentEl); opened.push(this); this.onOpen(); };
    Modal.prototype.close = function () { closed.add(this); this.onClose(); };
    SvgHelper.toElement = () => document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const view = new ChatView({ app, id: 'session-menu' }, plugin as never) as ChatViewLike;
    browserEvents(view.container);
    await view.renderView();
    t.teardown(() => {
        view._dismissPhoneSessionMenu();
        view.attachmentManager?.destroy(); view.mentionAutocomplete?.destroy(); view._tokenViewer?.closePopover();
        view._closeTriggerPopup();
        Modal.prototype.open = open; Modal.prototype.close = close; SvgHelper.toElement = svg;
        globalThis.createDiv = div; Platform.isPhone = false; Platform.isMobile = false; setLocale('en');
    });
    const find = (cls: string) => descendants(view.container).find(el => el.className.split(' ').includes(cls));
    /** Wejścia na komputerze: ikona i krzyżyk u góry, wiersz menu „⋯", wiersz okienka kółka. */
    async function desktopInvoke(id: string) {
        const direct = { new: 'cs-head__new', close: 'cs-head__close' }[id];
        if (!direct && !view._popover) find(id === 'summarize' ? 'cs-composer__ring' : 'cs-head__menu')!.dispatchEvent(new Event('click'));
        const key = id === 'summarize' ? 'compress' : id;
        const target = direct ? find(direct) : descendants(view.container).find(el => (el as HTMLElement).dataset?.key === key);
        if (!target) throw new Error(`Brak wejścia: ${id}`);
        target.dispatchEvent(new Event('click'));
    }
    const menuIndex: Record<string, number> = { new: 0, save: 1, close: 2, summarize: 4, consolidate: 5, artifacts: 7, tokens: 8 };
    async function menu() {
        const count = host.menus.length;
        const button = view.container.querySelector('.cs-chat-menu')!;
        const event = new Event('click'); button.dispatchEvent(event);
        const result = await until(() => host.menus[count]);
        t.is(result.event, event);
        return result;
    }
    async function invoke(entry: 'menu' | 'desktop', id: string) {
        if (entry === 'menu') {
            const item = (await menu()).items[menuIndex[id]];
            if (item === 'separator') throw new Error('Expected menu action');
            if (!item.disabled) await item.callback();
        } else {
            await desktopInvoke(id);
        }
    }
    return { view, memory, files, trashed, adapter, opened, closed, find, menu, invoke };
}

for (const platform of ['phone', 'tablet', 'desktop']) for (const locale of ['pl', 'en']) {
    test.serial(`U2 topbar: ${platform}/${locale}`, async t => {
        const f = await fixture(t, platform, locale);
        const button = f.view.container.querySelector('.cs-chat-menu');
        if (platform === 'phone') {
            t.is(button?.parentElement?.className, 'cs-chat-topbar cs-root');
            t.is(button?.getAttribute('aria-label'), locale === 'pl' ? 'Menu rozmowy' : 'Conversation menu');
            t.deepEqual((await f.menu()).items.map(item => item === 'separator' ? item : [item.title, item.icon, item.disabled]),
                (locale === 'pl' ? ['Nowy chat', 'Zapisz sesję', 'Zamknij chat', 'separator', 'Sumaryzuj chat', 'Zapisz i zakończ', 'separator', 'Artefakty', 'Kontekst tokenów'] :
                    ['New chat', 'Save session', 'Close chat', 'separator', 'Summarize chat', 'Save and finish', 'separator', 'Artifacts', 'Token Context'])
                    .map((label, i) => label === 'separator' ? label : [label, ['refresh-cw', 'save', 'x', '', 'layers', 'brain', '', 'clipboard', 'chart-pie'][i], false]));
        } else {
            t.is(button, null);
            t.is(f.view.container.querySelector('.cs-chat-topbar'), null);
            // Każdy cel to guzik z nazwą, a prawa para stoi poza przewijanymi zakładkami.
            t.deepEqual(descendants(f.find('cs-head')!).filter(el => el.tagName.toLowerCase() === 'button')
                .map(el => [el.getAttribute('aria-label') ?? el.getAttribute('title'), el.parentElement!.className]),
            locale === 'pl' ? [['Mira', 'cs-head__tab is-active'], ['Zamknij: Mira', 'cs-head__tab is-active'], ['Otwórz rozmowę z innym agentem', 'cs-head cs-root'],
                ['Nowy chat', 'cs-head__actions'], ['Menu rozmowy', 'cs-head__actions']]
                : [['Mira', 'cs-head__tab is-active'], ['Close: Mira', 'cs-head__tab is-active'], ['Open a conversation with another agent', 'cs-head cs-root'],
                    ['New chat', 'cs-head__actions'], ['Conversation menu', 'cs-head__actions']]);
            f.find('cs-head__menu')!.dispatchEvent(new Event('click'));
            t.deepEqual(descendants(f.find('cs-pop')!).filter(el => el.className === 'cs-pop__title' || el.className === 'cs-pop__desc').map(el => el.textContent),
                locale === 'pl' ? ['Zapisz i zakończ rozmowę', 'notatki do pamięci, potem archiwum', 'Wyrzuć rozmowę', 'Profil agenta', 'Ustawienia']
                    : ['Save and finish the conversation', 'notes to memory, then the archive', 'Discard the conversation', 'Agent profile', 'Settings']);
        }
    });
}

const platformOf = (entry: 'menu' | 'desktop') => entry === 'menu' ? 'phone' : 'desktop';
test.serial('U2 menu: save writes the real session transcript', async t => {
    const f = await fixture(t);
    await f.view.rollingWindow.addMessage('user', 'Remember the blue notebook.');
    await f.view.rollingWindow.addMessage('assistant', 'The notebook is blue.');
    await f.invoke('menu', 'save');
    await until(() => f.memory.activeSessionPath && f.files.get(f.memory.activeSessionPath) ? true : undefined);
    const loaded = await f.memory.loadActiveSession(f.memory.activeSessionPath!);
    t.deepEqual(loaded.messages.map(m => m.content), ['Remember the blue notebook.', 'The notebook is blue.']);
});
for (const entry of ['menu', 'desktop'] as const) {
    test.serial(`U2 ${entry}: new conversation opens real archive/discard modal; cancel retains transcript`, async t => {
        const f = await fixture(t, platformOf(entry));
        await f.view.rollingWindow.addMessage('user', 'Keep this conversation.');
        const running = f.invoke(entry, 'new');
        const modal = await until(() => f.opened.find((m): m is InstanceType<typeof SessionCloseModal> => m instanceof SessionCloseModal));
        t.deepEqual([modal.agentName, modal.messageCount], ['Mira', 1]);
        t.deepEqual(descendants(modal.contentEl).filter(el => el.tagName.toLowerCase() === 'button').map(el => el.className),
            ['cs-session-close__btn cs-session-close__btn--primary', 'cs-session-close__btn cs-session-close__btn--cancel', 'cs-session-close__btn cs-session-close__btn--cancel']);
        modal.contentEl.children[3].children[0].dispatchEvent(new Event('click'));
        await running;
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Keep this conversation.']);
    });
    test.serial(`U2 ${entry}: close persists messages and clears the last conversation`, async t => {
        const f = await fixture(t, platformOf(entry));
        await f.view.rollingWindow.addMessage('user', 'Save before closing.');
        const oldWindow = f.view.rollingWindow;
        await f.invoke(entry, 'close');
        await until(() => f.view.rollingWindow !== oldWindow ? true : undefined);
        t.deepEqual((await f.memory.loadActiveSession(f.memory.activeSessionPath!)).messages.map(m => m.content), ['Save before closing.']);
        t.deepEqual(f.view.rollingWindow.messages, []);
        t.deepEqual(f.view.chatTabs.map(tab => [tab.agentName, tab.isActive]), [['Mira', true]]);
    });
    test.serial(`U2 ${entry}: summarize asks once, summarizes below the threshold and says from what to what`, async t => {
        const f = await fixture(t, platformOf(entry));
        for (let i = 1; i <= 6; i++) await f.view.rollingWindow.addMessage(i % 2 ? 'user' : 'assistant', `wiadomość ${i} `.repeat(300));
        const emergency: boolean[] = [];
        // Tylko model jest atrapą: kompresja idzie prawdziwą drogą okna.
        const summarizer = { triggerThreshold: 0.9, summarize: async (_messages: unknown, _previous: string, options: { isEmergency: boolean }) => {
            emergency.push(options.isEmergency);
            return 'krótko';
        } };
        f.view.rollingWindow._ensureSummarizer = () => { f.view.rollingWindow.summarizer = summarizer as never; return true; };
        const running = f.invoke(entry, 'summarize');
        const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
        t.is(f.view.rollingWindow.messages.length, 6, 'przed zgodą nic się nie dzieje');
        confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
        await running;
        await until(() => host.notices.length ? true : undefined);
        t.is(f.view.rollingWindow.messages.length, 4);
        t.deepEqual(emergency, [false], 'ręczne skracanie nie udaje awarii');
        t.is(f.opened.length, 1);
        t.regex(host.notices[0], /^Conversation shortened: from [\d.]+K to [\d.]+K tokens\.$/);
    });
    for (const generating of [false, true]) {
        test.serial(`U2 ${entry}: consolidate opens the same review, generating=${generating}`, async t => {
            const f = await fixture(t, platformOf(entry));
            await f.view.rollingWindow.addMessage('user', 'one'); await f.view.rollingWindow.addMessage('assistant', 'two');
            f.view.is_generating = generating;
            f.view.consolidateSession = async () => { new SaveSessionModal(f.view.app, { agentName: 'Mira', messageCount: 2 }).open(); };
            await f.invoke(entry, 'consolidate');
            await until(() => f.opened.length ? true : undefined);
            // O wyniku mówi przepływ zapisu, nie guzik: tu okno jest otwarte i nic jeszcze nie zapisano.
            t.deepEqual(host.notices, ['Save and finish: reading the conversation...']);
            t.deepEqual(f.opened.map(modal => modal.contentEl.className), ['cs-save-session-modal pkm-review']);
        });
    }
    for (const disk of [false, true]) test.serial(`U2 ${entry}: consolidation eligibility with disk=${disk}`, async t => {
        const f = await fixture(t, platformOf(entry));
        f.memory.getUnconsolidatedSessions = async () => disk ? [{ path: 'older.md' } as never] : [];
        f.view.consolidateSession = async () => { new SaveSessionModal(f.view.app, { agentName: 'Mira' }).open(); };
        await f.invoke(entry, 'consolidate');
        await until(() => (disk ? f.opened.length : host.notices.length) ? true : undefined);
        t.deepEqual(host.notices, disk ? ['Save and finish: reading the conversation...'] : ['There is no conversation to save.']);
        t.deepEqual(f.opened.map(modal => modal.contentEl.className), disk ? ['cs-save-session-modal pkm-review'] : []);
    });
}

for (const entry of ['menu', 'desktop'] as const) for (const action of ['new', 'consolidate', 'summarize'] as const) {
    test.serial(`U2 ${entry}: ${action} failure reports the existing notice and clears busy`, async t => {
        const f = await fixture(t, platformOf(entry));
        const contents = ['one', 'two', 'three', 'four', 'five'];
        for (const content of contents) await f.view.rollingWindow.addMessage('user', content);
        const fail = async () => { throw new Error('test failure'); };
        if (action === 'new') f.view.handleNewSession = fail;
        else if (action === 'consolidate') f.view.consolidateSession = fail;
        else f.view.rollingWindow.performTwoPhaseCompression = fail;
        const running = f.invoke(entry, action);
        if (action === 'summarize') {
            (await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal))).contentEl.children[1].children[1].dispatchEvent(new Event('click'));
        }
        await running;
        const expected = action === 'new' ? ['Could not start a new conversation. Check whether the session was archived.'] :
            action === 'consolidate' ? ['Save and finish: reading the conversation...', 'Could not save and finish the conversation.'] : ['Could not shorten the conversation because the model returned no summary. Nothing changed.'];
        await until(() => host.notices.length === expected.length ? true : undefined);
        t.deepEqual(host.notices, expected);
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), contents);
        t.false(getSessionActions(f.view).some(item => item.busy));
    });
}

test.serial('U2 busy: a reopened menu shows the running compression, and a second request does not start another', async t => {
    const f = await fixture(t);
    for (const content of ['one', 'two', 'three', 'four', 'five']) await f.view.rollingWindow.addMessage('user', content);
    let finish!: () => void, runs = 0;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    f.view.rollingWindow.performTwoPhaseCompression = async () => { runs++; await pending; return { phase: 1, trimDetails: [], savedChars: 0, summaryFailed: false, summarized: false, trimmed: 0 }; };
    const running = f.invoke('menu', 'summarize');
    (await until(() => f.opened[0])).contentEl.children[1].children[1].dispatchEvent(new Event('click'));
    await until(() => runs ? true : undefined);
    const item = (await f.menu()).items[4] as Item;
    t.deepEqual([item.title, item.icon, item.disabled], ['Summarize chat', 'loader', false]);
    await item.callback();
    finish();
    await running;
    t.is(runs, 1);
    t.is(((await f.menu()).items[4] as Item).icon, 'layers');
});

test.serial('U2 menu opens real artifact picker and token viewer; artifacts retain generation guard', async t => {
    const f = await fixture(t);
    f.view.is_generating = true;
    t.deepEqual((await f.menu()).items.filter((item): item is Item => item !== 'separator').map(item => [item.title, item.disabled]),
        [['New chat', false], ['Save session', false], ['Close chat', false], ['Summarize chat', false], ['Save and finish', false], ['Artifacts', true], ['Token Context', false]]);
    f.view.is_generating = false;
    // Real picker can attach to the real input panel in this local DOM boundary.
    f.view.input_area.closest = (() => f.view._inputRow!.parentElement) as typeof f.view.input_area.closest;
    await f.invoke('menu', 'artifacts');
    t.deepEqual(descendants(f.view._chatBody!).filter(el => el.className === 'pkm-trigger-picker__empty').map(el => el.textContent), ['No artifacts for this agent.']);
    await f.invoke('menu', 'tokens');
    t.deepEqual(descendants(f.view._chatBody!).filter(el => el.className === 'cs-token-popover__title').map(el => el.textContent), ['Token Context']);
});

for (const [section, marker] of [['skills', '@@skill:daily'], ['sub-agents', '@sub-agent:mira-helper'], ['mcp', '@@tool:docs__search']] as const) {
    test.serial(`U2 slash ${section}: direct tap-generated mousedown selects the row without hover`, async t => {
        const f = await fixture(t);
        Object.assign(f.view.plugin.agentManager!, {
            getActiveAgentSkills: () => [{ name: 'daily', slug: 'daily' }],
            subAgentLoader: { getAllSubAgents: () => [{ name: 'mira-helper', description: 'helper' }] },
        });
        f.view.plugin.toolRegistry = { filterByAgent: () => [{ name: 'docs__search', source: 'user', serverName: 'docs' }] } as never;
        f.view.input_area.value = '/'; f.view.input_area.selectionStart = 1;
        f.view._openTriggerPopup(0);
        const popup = f.view._triggerPopup!;
        const index = popup.filteredItems.findIndex(item => item.section === section);
        t.true(index > 0, 'tap targets a row other than the initially selected one');
        const row = descendants(popup.popupEl!).find(el => el.className.includes('pkm-trigger-popup__item') && (el as HTMLElement).dataset.index === String(index))!;
        row.dispatchEvent(new Event('mousedown', { cancelable: true }));
        t.is(f.view.input_area.value, marker + ' ');
        t.is(popup.isOpen(), false);
    });
}

test.serial('U3 closing ChatView closes its menu before pending admission and ignores stale actions', async t => {
    const f = await fixture(t);
    await f.view.rollingWindow.addMessage('user', 'Keep the closed conversation.');
    const menu = await f.menu();
    t.deepEqual(host.getOpenMenus(), [menu]);
    let finish!: () => void;
    f.view._waitForSendAdmissions = () => new Promise<void>(resolve => { finish = resolve; });
    const closing = f.view.onClose();
    try {
        t.is(host.getOpenMenus().length, 0);
        // Even a retained native callback cannot close the conversation or open UI.
        for (const index of [2, 7, 8]) await (menu.items[index] as Item).callback();
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Keep the closed conversation.']);
        t.is(f.view.container.querySelector('.cs-token-popover'), null);
        t.is(f.view.container.querySelector('.pkm-trigger-picker'), null);
    } finally { finish(); await closing; }
    t.deepEqual((await f.memory.loadActiveSession(f.memory.activeSessionPath!)).messages.map(m => m.content),
        ['Keep the closed conversation.']);
});

for (const rebuild of ['init', 'topbar', 'view'] as const) {
    test.serial(`U3 ${rebuild} rebuild dismisses the old menu and invalidates its actions`, async t => {
        const f = await fixture(t);
        await f.view.rollingWindow.addMessage('user', 'Still the current conversation.');
        const menu = await f.menu();
        t.deepEqual(host.getOpenMenus(), [menu]);
        if (rebuild === 'init') f.view._initTabs();
        else if (rebuild === 'topbar') f.view._renderTabBar(f.view._tabBarContainer!);
        else await f.view.renderView();
        t.is(host.getOpenMenus().length, 0);
        await (menu.items[2] as Item).callback();
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Still the current conversation.']);
        const current = await f.menu();
        await (current.items[2] as Item).callback();
        t.deepEqual((await f.memory.loadActiveSession(f.memory.activeSessionPath!)).messages.map(m => m.content),
            ['Still the current conversation.']);
        t.deepEqual(f.view.rollingWindow.messages, []);
    });
}

for (const boundary of ['close', 'rebuild'] as const) {
    test.serial(`U3 lazy menu import cannot open after ${boundary}`, async t => {
        const f = await fixture(t);
        const previous = await f.menu();
        t.deepEqual(host.getOpenMenus(), [previous]);
        const button = f.view.container.querySelector('.cs-chat-menu')!;
        // import().then always yields, even when the module is already cached.
        button.dispatchEvent(new Event('click'));
        if (boundary === 'close') await f.view.onClose();
        else await f.view.renderView();
        await import('./phoneSessionMenu.js');
        await new Promise<void>(resolve => setImmediate(resolve));
        button.dispatchEvent(new Event('click')); // Detached/closed entry is inert too.
        await new Promise<void>(resolve => setImmediate(resolve));
        t.deepEqual(host.menus, [previous]);
        t.is(host.getOpenMenus().length, 0);
        if (boundary === 'rebuild') {
            const current = await f.menu();
            t.deepEqual(host.getOpenMenus(), [current]);
        }
    });
}

for (const entry of ['menu', 'desktop'] as const) {
    test.serial(`U3 ${entry}: close failure is caught and logged, retaining the conversation`, async t => {
        const f = await fixture(t, platformOf(entry));
        await f.view.rollingWindow.addMessage('user', 'Retain on close failure.');
        const warnings: unknown[][] = [];
        const warn = log.warn;
        log.warn = (...args) => { if (args[0] === 'Chat') warnings.push(args); };
        t.teardown(() => { log.warn = warn; });
        // Real close handler reaches this boundary after capturing the active session.
        f.view._createRollingWindow = () => { throw new Error('close failed'); };
        await f.invoke(entry, 'close');
        await until(() => warnings.length ? true : undefined);
        t.deepEqual(warnings, [['Chat', 'Close tab failed: close failed']]);
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Retain on close failure.']);
        t.deepEqual((await f.memory.loadActiveSession(f.memory.activeSessionPath!)).messages.map(m => m.content),
            ['Retain on close failure.']);
    });
}


// U5 exercises the production decision dialogs, view and memory with controlled I/O.
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}
async function sessionFixture(t: ExecutionContext, entry: 'menu' | 'desktop') {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-13T12:00:00Z') });
    t.teardown(() => mock.timers.reset());
    const f = await fixture(t, entry === 'menu' ? 'phone' : 'desktop');
    await f.view.rollingWindow.addMessage('user', 'Keep the blue notebook.');
    await f.view.rollingWindow.addMessage('assistant', 'The notebook stays blue.');
    await f.view.handleSaveSession();
    const path = f.memory.activeSessionPath!;
    const tab = f.view.chatTabs[0];
    tab.sessionPath = path; tab.sessionEpoch = f.memory.sessionEpoch;
    f.view.input_area.value = 'Unsent draft';
    const bytes = await f.adapter.read(path);
    const originalWindow = f.view.rollingWindow;
    let action = Promise.resolve();
    const newSession = f.view.handleNewSession.bind(f.view);
    f.view.handleNewSession = () => { action = newSession(); return action; };
    t.teardown(() => { for (const modal of f.opened) if (!f.closed.has(modal)) modal.close(); });
    return { ...f, path, bytes, originalWindow,
        async begin() {
            const invocation = f.invoke(entry, 'new');
            const modal = await until(() => f.opened.find((m): m is InstanceType<typeof SessionCloseModal> => m instanceof SessionCloseModal));
            return { modal, done: Promise.all([invocation, action]) };
        },
    };
}
async function assertRetained(t: ExecutionContext, f: Awaited<ReturnType<typeof sessionFixture>>) {
    t.is(await f.adapter.read(f.path), f.bytes, 'active transcript retains every byte');
    t.deepEqual(f.trashed(), []);
    t.deepEqual((await f.adapter.list(f.memory.paths.sessionsArchive)).files, []);
    t.is(f.view.rollingWindow, f.originalWindow);
    t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
    t.is(f.view.input_area.value, 'Unsent draft');
    t.is(f.view.chatTabs[0].sessionPath, f.path);
    t.deepEqual((await f.memory.loadActiveSession(f.path)).messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
}

for (const entry of ['menu', 'desktop'] as const) {
    for (const phase of ['decision', 'confirmation', 'confirmed'] as const) {
        test.serial(`U5 ${entry}: close during ${phase} cancels new chat and retains transcript and draft`, async t => {
            const f = await sessionFixture(t, entry);
            const { modal, done } = await f.begin();
            t.deepEqual([modal.agentName, modal.messageCount], ['Mira', 2]);
            if (phase !== 'decision') {
                modal.contentEl.children[2].children[1].dispatchEvent(new Event('click'));
                const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
                t.is(confirm.opts.destructive, true);
                if (phase === 'confirmed') confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
            }
            const closing = f.view.onClose();
            t.deepEqual(f.opened.map(m => f.closed.has(m)), phase === 'decision' ? [true] : [true, true]);
            await closing;
            await done;
            await assertRetained(t, f);
        });
    }
    test.serial(`U5 ${entry}: close during pre-save never opens a decision`, async t => {
        const f = await sessionFixture(t, entry);
        const entered = deferred(), release = deferred();
        const read = f.adapter.read;
        let held = false;
        f.adapter.read = async path => {
            if (!held && path === f.path) { held = true; entered.resolve(); await release.promise; }
            return read(path);
        };
        const running = f.invoke(entry, 'new');
        await entered.promise;
        const closing = f.view.onClose();
        release.resolve();
        await Promise.all([closing, running]);
        t.deepEqual(f.opened, []);
        await assertRetained(t, f);
    });
    test.serial(`U5 ${entry}: admitted discard finishes storage but never resets the closed view`, async t => {
        const f = await sessionFixture(t, entry);
        const entered = deferred(), release = deferred();
        const trash = f.adapter.trashSystem;
        f.adapter.trashSystem = async path => { entered.resolve(); await release.promise; return trash(path); };
        const { modal, done } = await f.begin();
        modal.contentEl.children[2].children[1].dispatchEvent(new Event('click'));
        const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
        confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
        await entered.promise;
        const closing = f.view.onClose();
        release.resolve();
        await Promise.all([closing, done]);
        t.deepEqual(f.trashed(), ['system-trash/1/mira_2026-11-13_12-00.md']);
        t.is(await f.adapter.read(f.trashed()[0]), f.bytes);
        t.deepEqual((await f.adapter.list(f.memory.paths.sessionsActive)).files, []);
        t.like(JSON.parse(await f.adapter.read(f.memory.paths.state)), { active_sessions: [], last_used: null });
        t.is(f.memory.activeSessionPath, null);
        t.is(f.view.rollingWindow, f.originalWindow);
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
        t.is(f.view.input_area.value, 'Unsent draft');
    });
    for (const choice of ['discard', 'archive'] as const) {
        test.serial(`U5 ${entry}: live view completes ${choice} through real buttons`, async t => {
            const f = await sessionFixture(t, entry);
            const { modal, done } = await f.begin();
            modal.contentEl.children[2].children[choice === 'archive' ? 0 : 1].dispatchEvent(new Event('click'));
            if (choice === 'discard') {
                const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
                confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
            } else {
                const review = await until(() => f.opened.find((m): m is InstanceType<typeof SaveSessionModal> => m instanceof SaveSessionModal && m.state === 'proposals'));
                review.contentEl.querySelector('.pkm-review__actions')!.children[0].dispatchEvent(new Event('click'));
            }
            await done;
            t.deepEqual(f.view.rollingWindow.messages, []);
            const saved = choice === 'discard' ? f.trashed() : (await f.adapter.list(f.memory.paths.sessionsArchive)).files;
            t.deepEqual(saved, [(choice === 'discard' ? 'system-trash/1' : f.memory.paths.sessionsArchive) + '/mira_2026-11-13_12-00.md']);
            t.deepEqual((await (choice === 'discard' ? f.memory.loadActiveSession(saved[0]) : f.memory.loadSession(saved[0]))).messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
            t.deepEqual((await f.adapter.list(f.memory.paths.sessionsActive)).files, []);
        });
    }
    for (const dialog of ['save-loading', 'save-review', 'save-decided', 'open', 'open-decided'] as const) {
        test.serial(`U5 ${entry}: close cancels ${dialog} without changing the draft or session`, async t => {
            const f = await sessionFixture(t, entry);
            const entered = deferred(), release = deferred();
            const read = f.adapter.read;
            if (dialog === 'save-loading') f.adapter.read = async path => {
                if (path === f.memory.paths.brain) { entered.resolve(); await release.promise; }
                return read(path);
            };
            const running = dialog.startsWith('open') ? f.view.handleLoadSession(f.path)
                : f.view.slashCommands.execute('/save session', { view: f.view, plugin: f.view.plugin });
            const modal = await until(() => f.opened.find(m => dialog.startsWith('open') ? m instanceof OpenSessionModal
                : m instanceof SaveSessionModal && (dialog === 'save-loading' || m.state === 'proposals')));
            if (dialog === 'save-loading') {
                await entered.promise;
                t.is((modal as InstanceType<typeof SaveSessionModal>).state, 'loading');
            }
            if (dialog === 'save-decided') modal.contentEl.querySelector('.pkm-review__actions')!.children[0].dispatchEvent(new Event('click'));
            if (dialog === 'open-decided') modal.contentEl.querySelector('.cs-open-session__actions')!.children[1].dispatchEvent(new Event('click'));
            await f.view.onClose();
            await running;
            release.resolve();
            // Let the non-LLM proposal read return after cancellation as well.
            await new Promise<void>(resolve => setImmediate(resolve));
            t.true(f.closed.has(modal));
            await assertRetained(t, f);
        });
    }
}

for (const stage of ['archive-file', 'clear-before-new', 'new-file'] as const) {
    test.serial(`U5 archive_new: close during ${stage} preserves the closed window and completes admitted storage`, async t => {
        const f = await sessionFixture(t, 'desktop');
        const entered = deferred(), release = deferred();
        const write = f.adapter.write;
        let cleared = 0;
        f.adapter.write = async (path, bytes) => {
            if (path === f.memory.paths.activeSessionMeta && bytes === '{}') cleared++;
            const match = stage === 'archive-file' ? path.startsWith(f.memory.paths.sessionsArchive + '/')
                : stage === 'clear-before-new' ? path === f.memory.paths.activeSessionMeta && bytes === '{}' && cleared === 2
                : path.startsWith(f.memory.paths.sessionsActive + '/') && path.endsWith('_2.md');
            if (match) { entered.resolve(); await release.promise; }
            await write(path, bytes);
        };
        const running = f.view.slashCommands.execute('/save session', { view: f.view, plugin: f.view.plugin });
        const review = await until(() => f.opened.find((m): m is InstanceType<typeof SaveSessionModal> => m instanceof SaveSessionModal && m.state === 'proposals'));
        decide(review, 'archive_new');
        await entered.promise;
        // A new draft written after acceptance must survive even the post-archive I/O.
        f.view.input_area.value = 'Draft during archive';
        const closing = f.view.onClose();
        release.resolve();
        await Promise.all([running, closing]);
        t.is(f.view.rollingWindow, f.originalWindow);
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
        t.is(f.view.input_area.value, 'Draft during archive');
        t.is(f.view.chatTabs[0].sessionPath, f.path);
        const archive = f.memory.paths.sessionsArchive + '/mira_2026-11-13_12-00.md';
        t.deepEqual((await f.memory.loadSession(archive)).messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
        const next = f.memory.paths.sessionsActive + '/mira_2026-11-13_12-00_2.md';
        t.deepEqual((await f.adapter.list(f.memory.paths.sessionsActive)).files, stage === 'new-file' ? [next] : []);
        t.like(JSON.parse(await f.adapter.read(f.memory.paths.state)), {
            active_sessions: stage === 'new-file' ? ['mira_2026-11-13_12-00_2.md'] : [], archived_since_last_consolidation: 1,
        });
        t.is(f.memory.activeSessionPath, stage === 'new-file' ? next : null);
    });
}

for (const entry of ['menu', 'desktop'] as const) {
    for (const phase of ['eligibility', 'review'] as const) {
        test.serial(`U5 ${entry}: consolidation ${phase} does not announce success after close`, async t => {
            const f = await sessionFixture(t, entry);
            const entered = deferred(), release = deferred();
            const list = f.memory.getUnconsolidatedSessions.bind(f.memory);
            if (phase === 'eligibility') f.memory.getUnconsolidatedSessions = async () => {
                entered.resolve(); await release.promise;
                return list();
            };
            const running = f.invoke(entry, 'consolidate');
            if (phase === 'eligibility') await entered.promise;
            else {
                await until(() => f.opened.find(m => m instanceof SaveSessionModal && m.state === 'proposals'));
                t.deepEqual(host.notices, ['Save and finish: reading the conversation...']);
            }
            await f.view.onClose();
            release.resolve();
            await running;
            await new Promise<void>(resolve => setImmediate(resolve));
            t.deepEqual(host.notices, phase === 'review' ? ['Save and finish: reading the conversation...'] : []);
            await assertRetained(t, f);
        });
    }
}

for (const entry of ['menu', 'desktop'] as const) {
    test.serial(`U5 ${entry}: without a system trash the discarded conversation goes to the local one`, async t => {
        const f = await cleanupFixture(t, entry);
        f.adapter.trashSystem = async () => false;
        const { modal, done } = await f.begin();
        await confirmDiscard(f, modal);
        await done;
        t.is(await f.adapter.read('.trash/mira_2026-11-13_12-00.md'), f.bytes);
        t.is(await f.adapter.exists(f.path), false);
        t.deepEqual(f.view.rollingWindow.messages, []);
    });
    test.serial(`U5 ${entry}: trash failure keeps the conversation and its data, and says so`, async t => {
        const f = await cleanupFixture(t, entry);
        f.adapter.trashSystem = async () => { throw new Error('system trash broken'); };
        f.adapter.trashLocal = async () => { throw new Error('local trash broken'); };
        const tabs = structuredClone(f.view.chatTabs);
        const { modal, done } = await f.begin();
        await confirmDiscard(f, modal);
        await done;
        await assertRetained(t, f);
        t.deepEqual(host.notices, ['Could not move the conversation to the trash. The conversation was kept.']);
        t.deepEqual(f.view.chatTabs, tabs);
        t.like(JSON.parse(await f.adapter.read(f.memory.paths.state)), {
            active_sessions: ['mira_2026-11-13_12-00.md'], last_used: 'mira_2026-11-13_12-00.md',
        });
        t.is(f.memory.activeSessionPath, f.path);
        t.is(f.consent.has(f.path, 'Important.md'), true);
        t.is(await f.adapter.read(f.todoPath), f.todoBytes);
        t.is(f.oldThread.phase, 'idle');
        t.is(f.registry.getTask('old-run')?.status, 'done');
    });
}

/** U6 uses production registries and the public todo tool, not cleanup spies. */
async function cleanupFixture(t: ExecutionContext, entry: 'menu' | 'desktop') {
    const f = await sessionFixture(t, entry);
    const consent = new SessionWriteConsent();
    const registry = new SubTaskRegistry();
    Object.assign(f.view.plugin, { mcpClient: { sessionWriteConsent: consent }, subTaskRegistry: registry });
    function idleThread(id: string, path: string, agentName = 'Mira') {
        const owner = { agentName, sessionPath: path, sessionEpoch: `${id}-epoch` };
        const thread = registry.createThread({ threadId: id, name: 'worker', owner, origin: owner, config: {} });
        const task = registry.create({ id: `${id}-run`, name: 'worker', agentName, threadId: id, origin: owner });
        registry.finish(task, { text: 'Completed task', toolsUsed: [], durationMs: 1, usage: null });
        registry.endRun(id, { successful: true, transcript: [{ role: 'assistant', content: 'Completed task' }] });
        return thread;
    }
    const oldThread = idleThread('old', f.path);
    const otherThread = idleThread('other', 'sessions/other.md');
    const otherAgent = idleThread('other-agent', f.path, 'Borys');
    consent.grant(f.path, 'Important.md');
    consent.grant('sessions/other.md', 'Important.md');
    const todo = createTodoTool();
    const todoPlugin = { app: { vault: { adapter: f.adapter } }, agentManager: {
        getActiveAgent: () => ({ name: 'Mira' }),
        getActiveMemory: () => ({ activeSessionPath: f.memory.activeSessionPath ?? undefined }),
    } };
    const created = await todo.execute({ action: 'create', items: ['old task'] }, f.view.app, todoPlugin);
    t.like(created, { type: 'todo', total: 1, items: [{ text: 'old task', checked: false }] });
    t.is(oldThread.phase, 'idle');
    t.is(registry.getTask('old-run')?.status, 'done');
    const todoPath = '.pkm-assistant/artifacts/todo/mira-mira_2026_11_13_12_00.md';
    const todoBytes = await f.adapter.read(todoPath);
    return { ...f, consent, registry, oldThread, otherThread, otherAgent, todo, todoPlugin, todoPath, todoBytes };
}
function assertClosedConversation(t: ExecutionContext, f: Awaited<ReturnType<typeof cleanupFixture>>, tabSnapshot: unknown) {
    t.is(f.view.rollingWindow, f.originalWindow);
    t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
    t.is(f.view.input_area.value, 'Unsent draft');
    t.deepEqual(f.view.chatTabs, tabSnapshot);
    t.is(f.consent.has('sessions/other.md', 'Important.md'), true);
    t.is(f.otherThread.phase, 'idle');
    t.is(f.otherAgent.phase, 'idle');
}
async function confirmDiscard(f: Awaited<ReturnType<typeof cleanupFixture>>, modal: InstanceType<typeof SessionCloseModal>) {
    modal.contentEl.children[2].children[1].dispatchEvent(new Event('click'));
    const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
    confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
}

for (const entry of ['menu', 'desktop'] as const) {
    for (const stage of ['discard-trash', 'todo-remove'] as const) {
        test.serial(`U6 ${entry}: close during ${stage} retires consent, todo and threads before path reuse`, async t => {
            const f = await cleanupFixture(t, entry);
            const entered = deferred(), release = deferred();
            t.teardown(() => release.resolve());
            const trash = f.adapter.trashSystem, remove = f.adapter.remove;
            f.adapter.trashSystem = async path => {
                if (stage === 'discard-trash') { entered.resolve(); await release.promise; }
                return trash(path);
            };
            f.adapter.remove = async path => {
                if (stage === 'todo-remove' && path === f.todoPath) { entered.resolve(); await release.promise; }
                await remove(path);
            };
            const { modal, done } = await f.begin();
            await confirmDiscard(f, modal);
            await entered.promise;
            const tabs = structuredClone(f.view.chatTabs);
            const closing = f.view.onClose();
            const notices = [...host.notices];
            release.resolve();
            await Promise.all([closing, done]);
            t.is(f.consent.has(f.path, 'Important.md'), false);
            t.is(await f.adapter.exists(f.todoPath), false);
            t.is(f.oldThread.phase, 'closed');
            t.is(f.registry.getTask('old-run'), undefined);
            assertClosedConversation(t, f, tabs);
            t.deepEqual(host.notices, notices);
            t.is(await f.adapter.read('system-trash/1/mira_2026-11-13_12-00.md'), f.bytes);

            const next = new ChatView({ app: f.view.app, id: 'replacement' }, f.view.plugin) as ChatViewLike;
            browserEvents(next.container);
            await next.renderView();
            t.teardown(() => next.onClose());
            await next.rollingWindow.addMessage('user', 'A separate new conversation.');
            await next.handleSaveSession();
            t.is(f.memory.activeSessionPath, f.path, 'the same minute really reuses the discarded path');
            t.is(f.consent.has(f.memory.activeSessionPath, 'Important.md'), false);
            t.like(await f.todo.execute({ action: 'list' }, next.app, f.todoPlugin), { type: 'todo', total: 0, items: [] });
            t.deepEqual((await f.memory.loadActiveSession(f.path)).messages.map(m => m.content), ['A separate new conversation.']);
        });
    }
    for (const source of ['new', 'slash'] as const) for (const action of ['archive', 'archive_new', 'archive_close'] as const) {
        test.serial(`U6 ${entry}/${source}/${action}: admitted archive cleans the session after view close`, async t => {
            const f = await cleanupFixture(t, entry);
            const entered = deferred(), release = deferred();
            t.teardown(() => release.resolve());
            const write = f.adapter.write;
            f.adapter.write = async (path, bytes) => {
                if (path.startsWith(f.memory.paths.sessionsArchive + '/')) { entered.resolve(); await release.promise; }
                await write(path, bytes);
            };
            let done: Promise<unknown>;
            if (source === 'new') {
                const begun = await f.begin();
                done = begun.done;
                begun.modal.contentEl.children[2].children[0].dispatchEvent(new Event('click'));
            } else done = f.view.slashCommands.execute('/save session', { view: f.view, plugin: f.view.plugin });
            const review = await until(() => f.opened.find((m): m is InstanceType<typeof SaveSessionModal> => m instanceof SaveSessionModal && m.state === 'proposals'));
            decide(review, action);
            await entered.promise;
            const tabs = structuredClone(f.view.chatTabs);
            const closing = f.view.onClose();
            const notices = [...host.notices];
            release.resolve();
            await Promise.all([closing, done]);
            t.is(f.consent.has(f.path, 'Important.md'), false);
            t.is(f.oldThread.phase, 'closed');
            t.is(f.registry.getTask('old-run')?.status, undefined, 'both entries end the conversation, so both prune its finished runs');
            assertClosedConversation(t, f, tabs);
            t.deepEqual(host.notices, notices);
            t.deepEqual((await f.adapter.list(f.memory.paths.sessionsActive)).files, []);
            t.is(f.memory.activeSessionPath, null);
            const archive = f.memory.paths.sessionsArchive + '/mira_2026-11-13_12-00.md';
            t.deepEqual((await f.memory.loadSession(archive)).messages.map(m => m.content), ['Keep the blue notebook.', 'The notebook stays blue.']);
        });
    }
    for (const action of ['discard', 'archive', 'archive_new', 'archive_close'] as const) {
        test.serial(`U6 ${entry}/${action}: close before admission keeps consent, todo and idle threads`, async t => {
            const f = await cleanupFixture(t, entry);
            let done: Promise<unknown>;
            if (action === 'discard') {
                const begun = await f.begin();
                done = begun.done;
                begun.modal.contentEl.children[2].children[1].dispatchEvent(new Event('click'));
                const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
                confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
            } else {
                done = f.view.slashCommands.execute('/save session', { view: f.view, plugin: f.view.plugin });
                const review = await until(() => f.opened.find((m): m is InstanceType<typeof SaveSessionModal> => m instanceof SaveSessionModal && m.state === 'proposals'));
                decide(review, action);
            }
            // No await between the click and onClose: memory has not admitted the decision.
            await f.view.onClose();
            await done;
            await assertRetained(t, f);
            t.is(f.consent.has(f.path, 'Important.md'), true);
            t.is(await f.adapter.read(f.todoPath), f.todoBytes);
            t.like(await f.todo.execute({ action: 'list' }, f.view.app, f.todoPlugin), { type: 'todo', total: 1, items: [{ text: 'old task', checked: false }] });
            t.is(f.oldThread.phase, 'idle');
            t.is(f.registry.getTask('old-run')?.status, 'done');
        });
    }
}

const label = (el: Element) => (el.textContent ?? '').replace(/^<svg.*<\/svg>/, '').trim();
const oldSession = '---\nagent: Mira\n---\n## User\nStare pytanie\n## Assistant\nStara odpowiedź\n';
for (const platform of ['phone', 'desktop']) for (const locale of ['pl', 'en']) for (const ready of [true, false])
test.serial(`okno starej rozmowy ${platform}/${locale}, gotowe streszczenie=${ready}: przyciski, główny, fokus, klik`, async t => {
    const f = await fixture(t, platform, locale);
    const path = f.memory.paths.sessionsArchive + '/old.md';
    f.files.set(path, oldSession);
    if (ready) f.files.set(f.memory.paths.l1 + '/week.md', '---\nlevel: L1\nsessions:\n  - old.md\n---\n\nGotowe streszczenie');
    let requests = 0;
    f.view.get_chat_model = (() => ({ stream(_payload: unknown, cb: { done(value: unknown): void }) {
        requests++;
        cb.done({ choices: [{ message: { content: 'Streszczenie na miejscu' } }] });
    } })) as never;
    const focused: string[] = [];
    const onOpen = OpenSessionModal.prototype.onOpen;
    OpenSessionModal.prototype.onOpen = function () {
        onOpen.call(this);
        for (const el of descendants(this.contentEl)) if (el.tagName.toLowerCase() === 'button') {
            (el as HTMLElement).focus = () => { focused.push(label(el)); };
        }
    };
    t.teardown(() => { OpenSessionModal.prototype.onOpen = onOpen; });
    const opening = f.view.handleLoadSession(path);
    const modal = await until(() => f.opened.find((m): m is InstanceType<typeof OpenSessionModal> => m instanceof OpenSessionModal));
    const buttons = descendants(modal.contentEl).filter(el => el.tagName.toLowerCase() === 'button');
    const pl = locale === 'pl';
    const [compress, proceed, fresh, cancel] = pl
        ? ['Skompresuj kontekst', 'Kontynuuj sesję', 'Nowy chat z perspektywy agenta', 'Anuluj']
        : ['Compress context', 'Continue session', 'Fresh chat with agent perspective', 'Cancel'];
    const write = pl ? 'Zrób streszczenie teraz (jedno zapytanie do modelu)' : 'Summarize now (one model request)';
    t.deepEqual(buttons.map(label), ready ? [compress, proceed, fresh, cancel] : [proceed, write, fresh, cancel]);
    const main = ready ? compress : proceed;
    t.deepEqual(buttons.filter(el => el.className.includes('--primary')).map(label), [main]);
    await new Promise(resolve => setTimeout(resolve, 10)); // fokus idzie przez setTimeout(0)
    t.deepEqual(focused, [main]);
    t.is(requests, 0, 'samo otwarcie okna nie pyta modelu');
    buttons[ready ? 0 : 1].dispatchEvent(new Event('click'));
    await opening;
    t.is(requests, ready ? 0 : 1);
    t.deepEqual(f.view.rollingWindow.messages.map(m => [m.role, m.content]), [['system', ready
        ? 'Kontekst poprzedniej sesji (L1 summary):\n\nGotowe streszczenie'
        : (pl ? 'Kontekst poprzedniej rozmowy (streszczenie):' : 'Context of the previous conversation (summary):') + '\n\nStreszczenie na miejscu']]);
});

for (const locale of ['pl', 'en']) for (const ending of ['awaria', 'zmiana rozmowy'] as const)
test.serial(`streszczenie na miejscu: komunikaty, gdy ${ending}/${locale}`, async t => {
    const f = await fixture(t, 'phone', locale);
    const path = f.memory.paths.sessionsArchive + '/old.md';
    f.files.set(path, oldSession);
    f.view.get_chat_model = (() => ({ stream(_payload: unknown, cb: { done(value: unknown): void; error(error: Error): void }) {
        if (ending === 'awaria') { cb.error(new Error('500')); return; }
        void f.view.rollingWindow.addMessage('user', 'Nowe pytanie').then(() => cb.done({ choices: [{ message: { content: 'Za późno' } }] }));
    } })) as never;
    const opening = f.view.handleLoadSession(path);
    const modal = await until(() => f.opened.find((m): m is InstanceType<typeof OpenSessionModal> => m instanceof OpenSessionModal));
    host.notices.length = 0;
    descendants(modal.contentEl).filter(el => el.tagName.toLowerCase() === 'button')[1].dispatchEvent(new Event('click'));
    await opening;
    const waiting = locale === 'pl'
        ? 'Streszczam całą rozmowę, to może chwilę potrwać. Wysłanie wiadomości albo zmiana zakładki przerwie streszczanie.'
        : 'Summarizing the whole conversation, this may take a moment. Sending a message or switching tabs will stop it.';
    const result = ending === 'awaria'
        ? (locale === 'pl' ? 'Streszczenie się nie udało. Wczytano całą rozmowę (wiadomości: 2).' : 'The summary failed. Loaded the whole conversation (messages: 2).')
        : (locale === 'pl' ? 'Przerwano streszczanie starej rozmowy, bo w czacie coś się zmieniło. Niczego nie wczytano.' : 'Stopped summarizing the old conversation because something changed in the chat. Nothing was loaded.');
    t.deepEqual(host.notices, [waiting, result]);
    t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ending === 'awaria' ? ['Stare pytanie', 'Stara odpowiedź'] : ['Nowe pytanie']);
});

for (const locale of ['pl', 'en']) for (const choice of ['cancel', 'takeover'] as const) for (const bom of [false, true])
test.serial(`D2: real phone takeover dialog ${choice}/${locale}/BOM=${bom}`, async t => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-15T10:00:00.000Z') });
    t.teardown(() => mock.timers.reset());
    const f = await fixture(t, 'phone', locale, parseDeviceId('bbbbbbbbbbbbbbbb'));
    const remote = new AgentMemory({ adapter: { ...f.adapter } }, 'Mira', {}, parseDeviceId('aaaaaaaaaaaaaaaa'));
    const path = await remote.saveSession([{ role: 'user', content: 'Rozmowa z laptopa' }, { role: 'assistant', content: 'Wspólny kontekst' }]);
    if (bom) f.files.set(path, '\uFEFF' + f.files.get(path)!);
    const before = [...f.files];
    const opening = f.view.handleLoadSession(path);
    const modal = await until(() => f.opened.find((m): m is InstanceType<typeof OpenSessionModal> => m instanceof OpenSessionModal));
    const buttons = descendants(modal.contentEl).filter(el => el.tagName.toLowerCase() === 'button');
    t.deepEqual(buttons.map(el => el.textContent), locale === 'pl' ? ['Przejmij rozmowę', 'Anuluj'] : ['Take over conversation', 'Cancel']);
    const text = descendants(modal.contentEl).map(el => el.textContent).join('\n');
    t.true(text.includes(locale === 'pl' ? 'Bezpieczniejsza droga: zarchiwizuj ją tam i otwórz tutaj z archiwum.' : 'The safer option is to archive it there and open it here from the archive.'));
    t.deepEqual([...f.files], before, 'opening confirmation is read-only');
    buttons[choice === 'takeover' ? 0 : 1].dispatchEvent(new Event('click'));
    await opening;
    if (choice === 'cancel') {
        t.deepEqual([...f.files], before);
        t.deepEqual(f.view.rollingWindow.messages, []);
    } else {
        t.is(f.files.get(path), before.find(([p]) => p === path)![1].replace('device: aaaaaaaaaaaaaaaa\n', 'device: bbbbbbbbbbbbbbbb\ntaken_over: 2026-11-15T10:00:00.000Z\n'));
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Rozmowa z laptopa', 'Wspólny kontekst']);
        t.is(f.view.chatTabs.find(tab => tab.isActive)?.sessionPath, path);
        t.is(f.memory.activeSessionPath, path);
        await f.view.rollingWindow.addMessage('user', 'Kontynuacja na telefonie');
        await f.view.handleSaveSession();
        t.deepEqual((await f.memory.loadActiveSession(path)).messages.map(m => m.content),
            ['Rozmowa z laptopa', 'Wspólny kontekst', 'Kontynuacja na telefonie']);
    }
});

test.serial('D2: production restore creates only own tab; foreign empty and nonempty entries and sub histories remain untouched', async t => {
    const f = await fixture(t, 'phone', 'pl', parseDeviceId('aaaaaaaaaaaaaaaa'));
    const path = await f.memory.saveSession([{ role: 'user', content: 'Rozmowa telefonu' }]);
    const remote = new AgentMemory({ adapter: { ...f.adapter } }, 'Mira', {}, parseDeviceId('bbbbbbbbbbbbbbbb'));
    const foreign = await remote.saveSession([{ role: 'user', content: 'Rozmowa laptopa' }]);
    remote.setActiveSessionIdentity(null, null);
    const empty = await remote.startActiveSession();
    const stateBefore = f.files.get(f.memory.paths.state);
    const imports: string[] = [];
    const registry = new SubTaskRegistry();
    const importHistory = registry.importHistory.bind(registry);
    mock.method(registry, 'importHistory', (...args: Parameters<typeof importHistory>) => { imports.push(args[1].sessionPath); return importHistory(...args); });
    t.teardown(() => mock.restoreAll());
    f.view.plugin.subTaskRegistry = registry;
    // The real list requires stat; memory adapter supports this host port.
    Object.assign(f.adapter, { stat: async () => ({ mtime: 1, size: 100 }) });
    const reads: string[] = [];
    const read = f.adapter.read;
    f.adapter.read = async p => { reads.push(p); return read(p); };
    await f.view._restoreActiveSession();
    t.deepEqual(f.view.chatTabs.map(tab => tab.sessionPath), [path]);
    t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Rozmowa telefonu']);
    t.deepEqual(imports, [path]);
    t.is(reads.filter(p => p === foreign).length, 1, 'foreign is inspected by list only');
    t.is(reads.filter(p => p === empty).length, 1);
    t.is(f.files.get(f.memory.paths.state), stateBefore);
});

test.serial('D2: taking back an already open foreign tab discards its stale RAM snapshot without appending it', async t => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-15T10:00:00.000Z') });
    t.teardown(() => mock.timers.reset());
    const f = await fixture(t, 'phone', 'en', parseDeviceId('bbbbbbbbbbbbbbbb'));
    const remote = new AgentMemory({ adapter: { ...f.adapter } }, 'Mira', {}, parseDeviceId('aaaaaaaaaaaaaaaa'));
    const path = await remote.saveSession([{ role: 'user', content: 'Aktualna rozmowa laptopa' }]);
    const before = f.files.get(path)!;
    Object.assign(f.view.chatTabs[0], { sessionPath: path, sessionEpoch: remote.sessionEpoch });
    f.memory.setActiveSessionIdentity(path, remote.sessionEpoch);
    await f.view.rollingWindow.addMessage('user', 'Stare pytanie');
    await f.view.rollingWindow.addMessage('assistant', 'Stara odpowiedź spoza synchronizacji');
    const opening = f.view.handleLoadSession(path);
    const modal = await until(() => f.opened.find((m): m is InstanceType<typeof OpenSessionModal> => m instanceof OpenSessionModal));
    descendants(modal.contentEl).find(el => el.tagName.toLowerCase() === 'button' && el.textContent === 'Take over conversation')!.dispatchEvent(new Event('click'));
    await opening;
    t.is(f.files.get(path), before.replace('device: aaaaaaaaaaaaaaaa\n', 'device: bbbbbbbbbbbbbbbb\ntaken_over: 2026-11-15T10:00:00.000Z\n'));
    t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Aktualna rozmowa laptopa']);
    t.is(f.view.chatTabs[0].sessionPath, path);
});

for (const entry of ['menu', 'desktop'] as const)
test.serial(`R-01 ${entry}: a conversation with an unresolved sync conflict can be discarded and a new one works`, async t => {
    const f = await fixture(t, entry === 'menu' ? 'phone' : 'desktop', 'en', parseDeviceId('aaaaaaaaaaaaaaaa'));
    await f.view.rollingWindow.addMessage('user', 'Keep the blue notebook.');
    await f.view.handleSaveSession();
    const path = f.memory.activeSessionPath!;
    Object.assign(f.view.chatTabs[0], { sessionPath: path, sessionEpoch: f.memory.sessionEpoch });
    const event = (content: string) => `## 2026-12-01T10:00:00.000Z — user message\n\n**content:**\n\n${content}\n\n**seq:**\n\n9\n\n`;
    const conflicted = f.files.get(path)! + `<<<<<<< HEAD\n<<<<<<< nested\n${event('Phone')}=======\n${event('Laptop')}>>>>>>> laptop\n`;
    f.files.set(path, conflicted);
    t.is((await f.memory.loadActiveSession(path)).conflict, 'unresolved');

    const running = f.invoke(entry, 'new');
    const modal = await until(() => f.opened.find((m): m is InstanceType<typeof SessionCloseModal> => m instanceof SessionCloseModal));
    modal.contentEl.children[2].children[1].dispatchEvent(new Event('click'));
    const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
    confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
    await running;
    await until(() => f.view.chatTabs[0].sessionPath === undefined ? true : undefined);

    t.deepEqual(f.trashed().map(p => f.files.get(p)), [conflicted]);
    t.false(f.files.has(path));
    t.deepEqual(f.view.rollingWindow.messages, []);
    t.deepEqual(host.notices, ['This conversation has a synchronization conflict that could not be merged automatically. Saving is blocked. The original or its backup has been preserved.']);
    await f.view.rollingWindow.addMessage('user', 'A new conversation');
    await f.view.handleSaveSession();
    t.deepEqual((await f.memory.loadActiveSession(f.memory.activeSessionPath!)).messages.map(m => m.content), ['A new conversation']);
});

for (const locale of ['pl', 'en'] as const) for (const cause of ['disk full', 'file gone'] as const)
test.serial(`R-06 ${cause}/${locale}: a conversation without a file is not promised the trash and can still be left`, async t => {
    const f = await fixture(t, 'desktop', locale, parseDeviceId('aaaaaaaaaaaaaaaa'));
    const { write } = f.adapter;
    await f.view.rollingWindow.addMessage('user', 'Never saved.');
    if (cause === 'disk full') f.adapter.write = async () => { throw new Error('ENOSPC'); };
    else {
        await f.view.handleSaveSession();
        Object.assign(f.view.chatTabs[0], { sessionPath: f.memory.activeSessionPath, sessionEpoch: f.memory.sessionEpoch });
        f.files.delete(f.memory.activeSessionPath!);
    }
    const running = f.invoke('desktop', 'new');
    const modal = await until(() => f.opened.find((m): m is InstanceType<typeof SessionCloseModal> => m instanceof SessionCloseModal));
    const discard = modal.contentEl.children[2].children[1] as HTMLButtonElement;
    t.is(discard.title, locale === 'pl' ? 'Ta rozmowa nie ma pliku, więc nic nie trafi do kosza - wymaga potwierdzenia'
        : 'This conversation has no file, so nothing goes to the trash - requires confirmation');
    discard.dispatchEvent(new Event('click'));
    const confirm = await until(() => f.opened.find((m): m is ConfirmModal => m instanceof ConfirmModal));
    t.is(confirm.contentEl.children[0].textContent, locale === 'pl'
        ? 'Ta rozmowa nie ma pliku, który można przenieść do kosza. Wiadomości, których wcześniej nie zapisano, przepadną. Na pewno?'
        : 'This conversation has no file to move to the trash. Messages that were not saved earlier will be lost. Are you sure?');
    f.adapter.write = write;
    confirm.contentEl.children[1].children[1].dispatchEvent(new Event('click'));
    await running;
    await until(() => f.view.rollingWindow.messages.length === 0 ? true : undefined);
    t.deepEqual(f.trashed(), []);
    t.deepEqual(host.notices, [locale === 'pl'
        ? 'Nie udało się zapisać rozmowy z Mira. Najnowsze wiadomości są tylko w tym oknie i przepadną po jego zamknięciu. Sprawdź wolne miejsce na dysku i dostęp do folderu vaulta.'
        : 'The conversation with Mira could not be saved. The newest messages exist only in this window and will be lost when it closes. Check free disk space and access to the vault folder.']);
    t.is(f.view.chatTabs[0].sessionPath, undefined);
    await f.view.rollingWindow.addMessage('user', 'A new conversation');
    await f.view.handleSaveSession();
    t.deepEqual((await f.memory.loadActiveSession(f.memory.activeSessionPath!)).messages.map(m => m.content), ['A new conversation']);
});

for (const entry of ['slash', 'desktop', 'menu'] as const) for (const locale of ['pl', 'en'])
for (const timing of ['before', 'dialog'] as const)
test.serial(`D2b ${entry}/${locale}/${timing}: foreign new conversation preserves draft and remote file, then saves a new owned conversation`, async t => {
    const f = await fixture(t, entry === 'menu' ? 'phone' : 'desktop', locale, parseDeviceId('aaaaaaaaaaaaaaaa'));
    const path = await f.memory.saveSession([{ role: 'user', content: 'Stara rozmowa' }]);
    Object.assign(f.view.chatTabs[0], { sessionPath: path, sessionEpoch: f.memory.sessionEpoch });
    await f.view.rollingWindow.addMessage('user', 'Stara rozmowa');
    f.view.input_area.value = entry === 'slash' ? '/clear' : 'Mój niedokończony szkic';
    const remote = new AgentMemory({ adapter: { ...f.adapter } }, 'Mira', {}, parseDeviceId('bbbbbbbbbbbbbbbb'));
    if (timing === 'before') await remote.takeOverActiveSession(path);
    const invoke = entry === 'slash'
        ? f.view.send_message({ meta: { origin: 'human' } })
        : f.invoke(entry, 'new');
    // A real slash send clears the submitted command; typing continues during I/O.
    if (entry === 'slash') f.view.input_area.value = 'Mój niedokończony szkic';
    if (timing === 'dialog') {
        const modal = await until(() => f.opened.find((m): m is InstanceType<typeof SessionCloseModal> => m instanceof SessionCloseModal));
        await remote.takeOverActiveSession(path);
        // User has decided to discard; ownership is rechecked after the dialog.
        modal._resolveWith('discard');
    }
    const remoteBytes = f.files.get(path)!;
    await invoke;
    await until(() => f.view.chatTabs[0].sessionPath === undefined ? true : undefined);
    t.is(f.view.input_area.value, 'Mój niedokończony szkic');
    t.deepEqual(f.view.rollingWindow.messages, []);
    t.is(f.files.get(path), remoteBytes);
    t.deepEqual([...f.files.keys()].filter(p => p.startsWith('system-trash/') || p.includes('/sessions/archive/')), []);
    t.is(host.notices.at(-1), locale === 'pl'
        ? 'Ta rozmowa należy teraz do innego urządzenia. Szkic nie został wysłany. Zsynchronizuj urządzenia i przejmij rozmowę w Profilu agenta, Persona, albo otwórz ją z archiwum.'
        : 'This conversation now belongs to another device. Your draft was not sent. Sync your devices and take over the conversation in Agent profile, Persona, or open it from the archive.');
    await f.view.rollingWindow.addMessage('user', 'Nowa własna rozmowa');
    await f.view.handleSaveSession();
    const fresh = f.memory.activeSessionPath!;
    t.not(fresh, path);
    t.deepEqual((await f.memory.loadActiveSession(fresh)).messages.map(m => m.content), ['Nowa własna rozmowa']);
    t.is((await f.memory.loadActiveSession(fresh)).metadata.device, 'aaaaaaaaaaaaaaaa');
    t.is(f.files.get(path), remoteBytes);
});

for (const mode of ['foreign', 'ambiguous', 'unreadable'] as const)
test.serial(`D2b restore EACCES after stale mine listing preserves shared state: ${mode}`, async t => {
    const f = await fixture(t, 'phone', 'pl', parseDeviceId('aaaaaaaaaaaaaaaa'));
    const path = await f.memory.saveSession([{ role: 'user', content: 'Historia do zachowania' }]);
    Object.assign(f.adapter, { stat: async () => ({ mtime: 1, size: 100 }) });
    const state = f.files.get(f.memory.paths.state)!;
    const read = f.adapter.read;
    let reads = 0;
    f.adapter.read = async p => {
        if (p === path && ++reads >= 2) {
            if (mode === 'foreign') f.files.set(path, f.files.get(path)!.replace('device: aaaaaaaaaaaaaaaa', 'device: bbbbbbbbbbbbbbbb'));
            if (mode === 'ambiguous') f.files.set(path, '---\ndevice: bbbbbbbbbbbbbbbb\ndevice: aaaaaaaaaaaaaaaa\n---\n');
            if (reads === 2 || mode === 'unreadable') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        return read(p);
    };
    await f.view._restoreActiveSession();
    t.is(f.files.get(f.memory.paths.state), state);
    t.deepEqual(f.view.chatTabs.map(tab => tab.sessionPath ?? null), [null]);
    t.deepEqual(f.view.rollingWindow.messages, []);
});

for (const mode of ['mine', 'unowned', 'nonempty'] as const)
test.serial(`D2b pruning requires a fresh owned empty session: ${mode}`, async t => {
    const f = await fixture(t, 'phone', 'pl', parseDeviceId('aaaaaaaaaaaaaaaa'));
    const path = await f.memory.startActiveSession();
    if (mode === 'unowned') f.files.set(path, '---\nagent: Mira\n---\n');
    Object.assign(f.adapter, { stat: async () => ({ mtime: 1, size: 100 }) });
    const read = f.adapter.read;
    let reads = 0;
    f.adapter.read = async p => {
        if (p === path && ++reads === 3 && mode === 'nonempty') {
            f.files.set(path, '---\ndevice: aaaaaaaaaaaaaaaa\n---\n\n## User\n\nNowa treść\n');
        }
        return read(p);
    };
    await f.view._restoreActiveSession();
    const state = JSON.parse(f.files.get(f.memory.paths.state)!);
    t.deepEqual(state.active_sessions, mode === 'nonempty' ? [path.split('/').pop()] : []);
    if (mode === 'nonempty') t.is(f.files.get(path), '---\ndevice: aaaaaaaaaaaaaaaa\n---\n\n## User\n\nNowa treść\n');
    else t.is((await f.memory.loadActiveSession(path)).ownership, mode);
});

for (const choice of ['cancel', 'takeover'] as const) for (const locale of ['pl', 'en'])
for (const alreadyOpen of [true, false, 'no-right'] as const)
test.serial(`D2b production profile button opens takeover and chat: ${choice}/${locale}/open=${alreadyOpen}`, async t => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-15T10:00:00.000Z') });
    t.teardown(() => mock.timers.reset());
    const f = await fixture(t, 'phone', locale, parseDeviceId('aaaaaaaaaaaaaaaa'));
    const remote = new AgentMemory({ adapter: { ...f.adapter } }, 'Mira', {}, parseDeviceId('bbbbbbbbbbbbbbbb'));
    const path = await remote.saveSession([{ role: 'user', content: 'Rozmowa z laptopa' }]);
    const before = [...f.files];
    Object.assign(f.adapter, { stat: async () => ({ mtime: 1, size: 100 }) });
    let ready = alreadyOpen === true;
    let visible = false;
    const tabs: string[] = [];
    const leaf = {
        get view() { return ready ? f.view : undefined; },
        async setViewState(state: { type: string; active: boolean }) {
            t.deepEqual(state, { type: 'pkm-assistant-chat', active: true });
            await new Promise<void>(resolve => setImmediate(resolve));
            ready = true;
        },
    };
    Object.assign(f.view.plugin, { openChatView: Plugin.prototype.openChatView });
    Object.assign(f.view.app.workspace, {
        getLeavesOfType: () => ready ? [leaf] : [],
        getRightLeaf: (split: boolean) => { t.false(split); return alreadyOpen === 'no-right' ? null : leaf; },
        getLeaf: (mode: string) => { tabs.push(mode); return leaf; },
        rightSplit: { collapsed: false },
        revealLeaf: async (target: typeof leaf) => { t.is(target, leaf); t.true(ready); visible = true; },
    });
    const { renderProfileTab } = await import('../../agents/profile/profile_persona.js');
    const profile = browserEvents(createDiv());
    await renderProfileTab({ formData: { personality: '' }, agent: { name: 'Mira' },
        plugin: f.view.plugin, agentManager: f.view.plugin.agentManager } as unknown as Parameters<typeof renderProfileTab>[0], profile);
    const button = descendants(profile).find(el => el.className === 'cs-session-takeover') as HTMLButtonElement;
    t.is(button.textContent, locale === 'pl' ? 'Przejmij rozmowę' : 'Take over conversation');
    button.dispatchEvent(new Event('click'));
    const modal = await until(() => f.opened.find((m): m is InstanceType<typeof OpenSessionModal> => m instanceof OpenSessionModal));
    t.is(modal.foreign, true);
    t.true(visible);
    t.deepEqual(tabs, alreadyOpen === 'no-right' ? ['tab'] : []);
    t.deepEqual(host.notices, []);
    t.deepEqual([...f.files], before);
    const buttons = descendants(modal.contentEl).filter(el => el.tagName.toLowerCase() === 'button');
    buttons[choice === 'takeover' ? 0 : 1].dispatchEvent(new Event('click'));
    // Lista odświeża się po zamknięciu okna: stary przycisk wypada z drzewa.
    await until(() => !descendants(profile).includes(button) ? true : undefined);
    const row = descendants(profile).filter(el => ['cs-mem-item__date', 'cs-session-takeover'].includes(el.className));
    const label = '2026-11-15  ' + path.match(/_(\d{2})-(\d{2})\.md$/)!.slice(1).join(':');
    t.deepEqual(row.map(el => el.textContent), choice === 'takeover' ? [label]
        : [`${label} · ${locale === 'pl' ? 'na innym urządzeniu' : 'on another device'}`, locale === 'pl' ? 'Przejmij rozmowę' : 'Take over conversation']);
    t.deepEqual(row.slice(1).map(el => (el as HTMLButtonElement).disabled ?? false), choice === 'takeover' ? [] : [false]);
    if (choice === 'cancel') {
        t.deepEqual([...f.files], before);
        t.deepEqual(f.view.rollingWindow.messages, []);
    } else {
        t.is(f.files.get(path), before.find(([p]) => p === path)![1].replace('device: bbbbbbbbbbbbbbbb\n', 'device: aaaaaaaaaaaaaaaa\ntaken_over: 2026-11-15T10:00:00.000Z\n'));
        t.deepEqual(f.view.rollingWindow.messages.map(m => m.content), ['Rozmowa z laptopa']);
        t.is(f.view.chatTabs[0].sessionPath, path);
    }
});

for (const fields of ['device: bbbbbbbbbbbbbbbb\ndevice: aaaaaaaaaaaaaaaa', '<<<<<<< HEAD\ndevice: aaaaaaaaaaaaaaaa\n=======\n>>>>>>> sync'])
test.serial(`D2b production restore and explicit open reject ambiguous header: ${fields}`, async t => {
    const f = await fixture(t, 'phone', 'pl', parseDeviceId('aaaaaaaaaaaaaaaa'));
    const path = await f.memory.startActiveSession();
    f.files.set(path, `---\n${fields}\n---\n\n## User\n\nNiepewna historia\n`);
    Object.assign(f.adapter, { stat: async () => ({ mtime: 1, size: 100 }) });
    const state = f.files.get(f.memory.paths.state);
    await f.view._restoreActiveSession();
    t.deepEqual(f.view.chatTabs.map(tab => tab.sessionPath ?? null), [null]);
    t.deepEqual(f.view.rollingWindow.messages, []);
    await f.view.handleLoadSession(path);
    t.deepEqual(f.opened, []);
    t.is(host.notices.at(-1), 'wymaga naprawy po synchronizacji');
    t.is(f.files.get(f.memory.paths.state), state);
    t.is(f.files.get(path), `---\n${fields}\n---\n\n## User\n\nNiepewna historia\n`);
});

for (const locale of ['pl', 'en']) test.serial(`D2c /clear waits for the controlled gate and handles rejection: ${locale}`, async t => {
    const f = await fixture(t, 'phone', locale);
    let reject!: (reason: Error) => void;
    const gate = new Promise<void>((_resolve, fail) => { reject = fail; });
    // Observe rejection even under the void mutation so the timing assertion is the failure.
    void gate.catch(() => {});
    f.view.handleNewSession = () => gate;
    f.view.input_area.value = '/clear';
    const errors: unknown[][] = [];
    mock.method(log, 'error', (...args: unknown[]) => { errors.push(args); });
    t.teardown(() => mock.restoreAll());
    let settled = false;
    const command = f.view.slashCommands.execute('/clear', { view: f.view, plugin: f.view.plugin });
    void command.then(() => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    t.false(settled, 'the command must remain pending until handleNewSession settles');
    t.is(f.view.input_area.value, '');
    f.view.input_area.value = 'Szkic podczas oczekiwania';
    reject(new Error('Controlled refusal'));
    t.is(await command, true);
    t.is(settled, true);
    t.is(f.view.input_area.value, 'Szkic podczas oczekiwania');
    t.deepEqual(host.notices, [locale === 'pl' ? 'Nie udało się rozpocząć nowej rozmowy. Sprawdź, czy sesja została zarchiwizowana.' : 'Could not start a new conversation. Check whether the session was archived.']);
    t.is(errors.length, 1);
});
