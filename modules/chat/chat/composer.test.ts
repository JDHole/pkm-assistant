/** Czyste kawałki nowego rzędu: geometria okienka, ustępowanie miejsca, listy i liczby. */
import test from 'ava';
import { register } from 'node:module';
import { Platform } from 'obsidian';
import type { App } from 'obsidian';
import { getLocale, setLocale } from '../../../core/i18n/index.js';
import { TokenTracker } from '../../../core/index.js';
import { popoverBox, togglePopover } from './popover.js';
import type { PopoverHost } from './popover.js';
import { contextUsage, conversationUsage, formatTokens, getContextLevel } from './contextUsage.js';
import { RollingWindow } from './RollingWindow.js';
import type { SubTask } from '../../sub-agents/index.js';

register('data:text/javascript,' + encodeURIComponent(`export async function load(url, context, next) {
    if (url.endsWith('.css') || url.endsWith('.md')) return { format: 'module', source: 'export default ""', shortCircuit: true };
    return next(url, context);
}`));
const { compactModelName, fitComposerBar } = await import('./composerBar.js');
const { toolGroups } = await import('./toolGroups.js');
const { countDelegationResult, countFinishedRun } = await import('./subUsage.js');

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });

for (const width of [200, 300, 600]) for (const height of [260, 860]) {
    test(`okienko mieści się w panelu ${width}x${height} przy skrajnych guzikach`, t => {
        const host = box(1000, 40, width, height);
        for (const [left, align] of [[1006, 'start'], [1000 + width - 40, 'end'], [1000 + width - 60, 'start']] as const) {
            const anchor = box(left, 40 + height - 45, 30, 30);
            const above = popoverBox(host, anchor, { side: 'above', align, width: 300 });
            t.true(above.left >= 0 && above.left + above.width <= width);
            t.is(host.bottom - above.bottom! + 6, anchor.top, 'stoi 6 px nad guzikiem');
            t.true(above.maxHeight > 0 && above.bottom! + above.maxHeight <= height);
            const below = popoverBox(host, box(left, 44, 30, 30), { side: 'below', align, width: 300 });
            t.true(below.top! + below.maxHeight <= height);
        }
    });
}

test('Esc i ponowny klik zamykają okienko, oddają fokus guzikowi i zdejmują nasłuchy', t => {
    const listeners = new Map<string, (event: unknown) => void>();
    const ownerDocument = { activeElement: null, body: null, querySelector: () => null,
        addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, listener); },
        removeEventListener: (type: string) => { listeners.delete(type); } };
    const container = createDiv();
    Object.defineProperty(container, 'ownerDocument', { configurable: true, value: ownerDocument });
    const anchor = createEl('button');
    let focused = 0;
    anchor.focus = () => { focused++; };
    const host: PopoverHost = { app: {} as App, container, _getAgentRgb: () => '1,2,3' };
    const open = () => togglePopover(host, { id: 'model', label: 'Model', side: 'above', align: 'start', width: 200, anchor: () => anchor, render() {} });

    open();
    t.deepEqual([...listeners.keys()].sort(), ['keydown', 'pointerdown']);
    let stopped = 0;
    listeners.get('keydown')!({ key: 'Escape', target: null, preventDefault() { stopped++; }, stopPropagation() { stopped++; } });
    t.is(stopped, 2, 'Esc nie idzie dalej, więc nie przerywa odpowiedzi');
    t.is(host._popover, null);
    t.is(listeners.size, 0);
    t.is(focused, 1);

    t.not(open(), null);
    t.is(open(), null, 'ponowny klik zamyka');
    t.is(host._popover, null);
    t.is(listeners.size, 0);
    t.is(focused, 2);
});

test('U-11: Tab krąży w okienku, a po Esc fokus ma guzik', t => {
    let keydown: (event: unknown) => void = () => {};
    const focused: string[] = [];
    const doc = { activeElement: null, body: null, querySelector: () => null, removeEventListener() {},
        addEventListener: (type: string, listener: (event: unknown) => void) => { if (type === 'keydown') keydown = listener; } };
    const container = createDiv();
    Object.defineProperty(container, 'ownerDocument', { configurable: true, value: doc });
    const node = (name: string) => ({ name, isConnected: true, matches: () => false, focus() { focused.push(name); } });
    const anchor = createEl('button');
    anchor.focus = () => { focused.push('guzik'); };
    const items = ['pierwszy', 'drugi', 'ostatni'].map(node);
    const host: PopoverHost = { app: {} as App, container, _getAgentRgb: () => '1,2,3' };
    togglePopover(host, { id: 'session', label: 'Menu', side: 'below', align: 'end', width: 200, anchor: () => anchor, render(body) {
        body.querySelectorAll = ((selector: string) => selector.startsWith('button') ? items : []) as never;
        body.querySelector = () => null;
        body.contains = other => items.includes(other as never);
    } });
    /** `true` = okienko samo przeniosło fokus; `false` = zrobi to przeglądarka. */
    const press = (key: string, target: unknown, shiftKey = false) => {
        let taken = false;
        focused.length = 0;
        keydown({ key, shiftKey, target, preventDefault() { taken = true; }, stopPropagation() {} });
        return [taken, ...focused];
    };
    t.deepEqual(press('Tab', items[2]), [true, 'pierwszy']);
    t.deepEqual(press('Tab', items[0], true), [true, 'ostatni']);
    t.deepEqual(press('Tab', items[0]), [false]);
    t.deepEqual(press('Tab', items[1], true), [false]);
    t.deepEqual(press('Tab', node('pole czatu')), [false], 'poza okienkiem Tab jest zwykły');
    t.deepEqual(press('Escape', items[1]), [true, 'guzik']);
});

/** Atrapa layoutu: szerokość treści zależy od tego, co klasy już schowały. */
function fakeBar(panel: number, widths: Record<string, number>, modelWidth = 100) {
    const classes = new Set<string>();
    const bar = { classList: { add: (name: string) => { classes.add(name); }, remove: (...names: string[]) => { names.forEach(name => classes.delete(name)); } } };
    // Prawa część się nie kurczy, więc brak miejsca widać tylko w lewej.
    const left = { clientWidth: panel, get scrollWidth() { return widths[[...classes].at(-1) ?? 'full']; } };
    fitComposerBar(bar as unknown as HTMLElement, { offsetWidth: modelWidth, parentElement: left } as unknown as HTMLElement);
    return [...classes];
}

test('rząd oddaje miejsce po kolei: napisy, procent, nazwa modelu, na końcu sama ikona modelu', t => {
    const widths = { full: 420, 'is-compact': 290, 'is-tight': 260, 'is-tiny': 180, 'is-micro': 180 };
    t.deepEqual(fakeBar(430, widths), []);
    t.deepEqual(fakeBar(300, widths), ['is-compact']);
    t.deepEqual(fakeBar(270, widths), ['is-compact', 'is-tight']);
    t.deepEqual(fakeBar(230, widths, 70), ['is-compact', 'is-tight', 'is-tiny']);
    t.deepEqual(fakeBar(200, widths, 30), ['is-compact', 'is-tight', 'is-tiny', 'is-micro']);
});

test.serial('telefon oddaje najpierw procent, a z nazwy modelu nigdy nie robi ikony', t => {
    Platform.isPhone = true;
    t.teardown(() => { Platform.isPhone = false; });
    const widths = { full: 300, 'is-tight': 270, 'is-compact': 230, 'is-tiny': 180 };
    t.deepEqual(fakeBar(310, widths), []);
    t.deepEqual(fakeBar(280, widths), ['is-tight']);
    t.deepEqual(fakeBar(240, widths), ['is-tight', 'is-compact']);
    t.deepEqual(fakeBar(150, widths, 10), ['is-tight', 'is-compact', 'is-tiny']);
});

test('kółko zmienia kolor od 50, 70 i 90 procent', t => {
    t.deepEqual([49, 50, 69, 70, 89, 90].map(getContextLevel), ['calm', 'warm', 'warm', 'hot', 'hot', 'critical']);
});

test('skrócona nazwa modelu zostawia to, co go odróżnia', t => {
    t.is(compactModelName('claude-sonnet-5-5'), 'sonnet-5-5');
    t.is(compactModelName('claude-haiku-5-5-20260801'), 'haiku-5-5');
    t.is(compactModelName('gemma'), 'gemma');
});

test.serial('narzędzia: tylko te, które agent ma, w grupach, z opisem dla człowieka', t => {
    const locale = getLocale(); setLocale('pl'); t.teardown(() => setLocale(locale));
    const groups = toolGroups({ toolRegistry: { filterByAgent: () => [
        { name: 'read', description: 'Read a file from the vault. Use offset...', source: 'built-in' },
        { name: 'web_search', description: 'Search', source: 'built-in' },
        { name: 'docs__find_page', description: '[Dokumenty] Finds a page', serverName: 'docs', source: 'user' },
    ] } }, { name: 'Mira' });
    t.deepEqual(groups, [
        { label: 'Vault', tools: [{ name: 'read', label: 'Czytanie notatek', desc: 'Czyta notatkę albo plik.' }] },
        { label: 'Web', tools: [{ name: 'web_search', label: 'Szukanie w sieci', desc: 'Szuka w internecie.' }] },
        { label: 'docs', tools: [{ name: 'docs__find_page', label: 'find_page', desc: 'Finds a page' }] },
    ]);
});

test('wiadomości oraz instrukcje z narzędziami dają razem dokładnie zajętość okna', async t => {
    const window = new RollingWindow({ maxTokens: 10000 });
    window.setSystemPrompt('Instrukcja. '.repeat(100));
    window.setContextTokenSources({ system_tools: 700, mcp_tools_active: 50 });
    await window.addMessage('user', 'Pytanie '.repeat(50));
    const usage = contextUsage({ rollingWindow: window });
    t.is(usage.used, window.getCurrentTokenCount());
    t.is(usage.messages + usage.instructions, usage.used);
    t.true(usage.instructions > 750 && usage.messages > 50);
});

test('zużycie agenta i subów osobno, także pod dawną nazwą roli', t => {
    const tracker = new TokenTracker();
    tracker.record('main', 1000, 200);
    tracker.record('researcher', 300, 40, { estimated: true });
    tracker.record('minion', 10, 5);
    t.deepEqual(conversationUsage({ tokenTracker: tracker }), {
        main: { input: 1000, output: 200, estimated: false }, subs: { input: 310, output: 45, estimated: true },
    });
    tracker.record('worker', 70000, 2000);
    tracker.record('moja-rola', 900, 0);
    t.deepEqual(conversationUsage({ tokenTracker: tracker }).subs, { input: 71210, output: 2045, estimated: true });
});

test('U-03: bieg, na który tura czekała, liczy się raz, bez względu na kolejność rejestru i wyniku narzędzia', t => {
    const usage = { prompt_tokens: 1000, completion_tokens: 50 };
    const run = (id: string, name = 'explorer') => ({ id, name, agentName: 'Mira', status: 'done', createdAt: 1, steps: [{ at: 1, type: 'loop.start', fields: {} }], budget: {},
        result: { text: 'Wynik', toolsUsed: [], durationMs: 1, usage } }) as SubTask;
    const result = { success: true, result: 'Wynik', aspect: 'explorer', aspect_type: 'explorer', usage };
    const subs = (count: (tracker: TokenTracker) => void) => {
        const tracker = new TokenTracker();
        count(tracker);
        const { input, output } = conversationUsage({ tokenTracker: tracker }).subs;
        return [input, output];
    };
    t.deepEqual(subs(tracker => { countFinishedRun(tracker, run('a')); countDelegationResult(tracker, result, 'Zadanie'); }), [1000, 50]);
    t.deepEqual(subs(tracker => { countDelegationResult(tracker, result, 'Zadanie'); countFinishedRun(tracker, run('a')); countFinishedRun(tracker, run('a')); }), [1000, 50]);
    t.deepEqual(subs(tracker => { countDelegationResult(tracker, result, 'Zadanie'); }), [1000, 50], 'host bez rejestru');
    t.deepEqual(subs(tracker => {
        for (const id of ['a', 'b']) countFinishedRun(tracker, run(id));
        countDelegationResult(tracker, { success: true, results: [result, result] }, '');
    }), [2000, 100], 'lista zadań');
    t.deepEqual(subs(tracker => { countDelegationResult(tracker, { success: true, started: true, aspect: 'explorer' }, 'Zadanie'); }), [0, 0], 'pokwitowanie to nie praca');
    t.deepEqual(subs(tracker => { countDelegationResult(tracker, { ...result, success: false }, 'Zadanie'); }), [1000, 50], 'nieudany bieg też kosztował');
});

test.serial('liczby po polsku i po angielsku', t => {
    const locale = getLocale(); t.teardown(() => setLocale(locale));
    setLocale('pl'); t.is(formatTokens(13900).replace(/\s/g, ' '), '13,9 tys.');
    setLocale('en'); t.is(formatTokens(13900), '13.9K');
});
