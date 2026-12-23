/** Kolejność jak w Obsidianie: host zamyka swoje w fazie przechwytywania, czat dostaje Esc po fakcie. */
import test from 'ava';
import { register } from 'node:module';
import { watchOverlays } from './overlayWatch.js';
import type { App } from 'obsidian';
import { togglePopover } from './popover.js';
import type { PopoverHost } from './popover.js';

register('data:text/javascript,' + encodeURIComponent(`export async function load(url, context, next) {
    if (url.endsWith('.css') || url.endsWith('.md')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const { handleGlobalKeydown } = await import('./chat_ui.js');

type FakeNode = { className: string; isConnected: boolean; matches(selector: string): boolean };

function fixture(t: import('ava').ExecutionContext) {
    let now = 1000, observing = false;
    const records: { removedNodes: FakeNode[] }[] = [];
    const children: FakeNode[] = [];
    const real = globalThis.MutationObserver;
    let deliver = (_records: { removedNodes: FakeNode[] }[]) => {};
    globalThis.MutationObserver = class {
        constructor(callback: typeof deliver) { deliver = callback; }
        observe() { observing = true; }
        disconnect() { observing = false; }
        takeRecords() { return records.splice(0); }
    } as unknown as typeof MutationObserver;
    t.teardown(() => { globalThis.MutationObserver = real; });
    const doc = { body: { children }, defaultView: { performance: { now: () => now } } } as unknown as Document;
    const node = (className: string): FakeNode => ({ className, isConnected: true, matches: selector => selector.split(', ').includes(`.${className}`) });
    const field = node('cs-input-textarea');
    const overlays = watchOverlays(doc);
    const view = { is_generating: true, stops: 0, rollingWindow: {}, _overlays: overlays, stop_generation() { this.stops++; this.is_generating = false; } };
    const escape = (target: FakeNode = field) => ({ key: 'Escape', timeStamp: now, target, preventDefault() {}, stopPropagation() {} } as unknown as KeyboardEvent);
    return {
        view, overlays, node, observing: () => observing,
        open(className: string) { const el = node(className); children.push(el); return el; },
        /** Host zamyka element w trakcie tego samego zdarzenia. */
        hostCloses(el: FakeNode) { now += 1; children.splice(children.indexOf(el), 1); el.isConnected = false; records.push({ removedNodes: [el] }); now += 1; },
        escape,
        press(event: KeyboardEvent) { handleGlobalKeydown.call(view as never, event); return view.stops; },
        /** Mikrozadanie obserwatora po zdarzeniu, potem chwila spokoju. */
        later() { if (records.length) deliver(records.splice(0)); now += 500; },
    };
}

for (const kind of ['modal-container', 'menu', 'suggestion-container']) {
    test.serial(`U-04: Esc, którym Obsidian zamknął ${kind}, nie przerywa odpowiedzi, następny już tak`, t => {
        const f = fixture(t);
        const el = f.open(kind);
        // Fokus został w polu czatu, więc sam cel zdarzenia niczego nie zdradza.
        const event = f.escape();
        f.hostCloses(el);
        t.is(f.press(event), 0);
        f.later();
        t.is(f.press(f.escape()), 1, 'nic nie jest otwarte');
    });
}

test.serial('U-04: okno nadal otwarte albo cel odpięty z dokumentu też zatrzymują Esc', t => {
    const f = fixture(t);
    const el = f.open('modal-container');
    t.is(f.press(f.escape()), 0, 'okno nad oknem: zamknęło się tylko górne');
    f.hostCloses(el);
    f.later();
    const gone = f.node('prompt-input');
    gone.isConnected = false;
    t.is(f.press(f.escape(gone)), 0);
    t.is(f.press(f.escape()), 1);
});

test.serial('U-04: zniknięcie zwykłego elementu Esc nie zabiera, a po odpięciu nikt nie patrzy', t => {
    const f = fixture(t);
    const notice = f.open('notice');
    const event = f.escape();
    f.hostCloses(notice);
    t.is(f.press(event), 1);
    t.true(f.observing());
    f.overlays.detach();
    t.false(f.observing());
});

test.serial('U-04: Esc zamykający menu Obsidiana zostawia okienko czatu', t => {
    const f = fixture(t);
    const listeners = new Map<string, (event: unknown) => void>();
    const container = createDiv();
    Object.defineProperty(container, 'ownerDocument', { configurable: true, value: { activeElement: null, body: null, querySelector: () => null,
        addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, listener); }, removeEventListener() {} } });
    const host: PopoverHost = { app: {} as App, container, _getAgentRgb: () => '1,2,3', _overlays: f.overlays };
    const popover = togglePopover(host, { id: 'model', label: 'Model', side: 'above', align: 'start', width: 200, anchor: () => null, render() {} });
    const el = f.open('menu'), event = f.escape();
    f.hostCloses(el);
    listeners.get('keydown')!(event);
    t.is(host._popover, popover);
    f.later();
    listeners.get('keydown')!(f.escape());
    t.is(host._popover, null);
});
