/** Arkusz telefonu: ten sam kontrakt co okienko komputera, a Wstecz, Esc i uchwyt idą przez publiczne metody `Modal`. */
import test, { type ExecutionContext } from 'ava';
import { register } from 'node:module';
import { mock } from 'node:test';
import type { App, Modal as HostModal } from 'obsidian';
import type { ChatPanel, PopoverHost, PopoverSpec } from './chatPanel.js';

// Atrapa okna robi to, co host: `open` pokazuje, `close` chowa, a kliknięcia trafiają do nasłuchów.
const hostUrl = 'data:text/javascript,' + encodeURIComponent(`
export * from 'obsidian';
export { default } from 'obsidian';
import { Modal as BaseModal } from 'obsidian';
export const shown = [], left = [], clicks = [];
export class Modal extends BaseModal {
    constructor(app) {
        super(app);
        this.containerEl.addEventListener = (type, listener) => { if (type === 'click') clicks.push(listener); };
        this.modalEl.contains = node => node === 'w arkuszu';
    }
    open() { shown.push(this); }
    close() { left.push(this); }
}`);
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
    if (specifier === 'obsidian' && context.parentURL !== ${JSON.stringify(hostUrl)}) return { url: ${JSON.stringify(hostUrl)}, shortCircuit: true };
    return next(specifier, context);
}`));
const { Platform, shown, left, clicks } = await import('obsidian') as unknown as typeof import('obsidian') & {
    shown: HostModal[]; left: HostModal[]; clicks: Array<(event: unknown) => void>;
};
const { togglePopover } = await import('./popover.js');

function fixture(t: ExecutionContext, spec: Partial<PopoverSpec> = {}) {
    Platform.isPhone = true;
    t.teardown(() => { Platform.isPhone = false; });
    shown.length = left.length = clicks.length = 0;
    const reasons: string[] = [], anchor = createEl('button');
    let focused = 0;
    anchor.focus = () => { focused++; };
    const host: PopoverHost = { app: {} as App, container: createDiv(), _getAgentRgb: () => '1,2,3', _popoverClosed: () => { reasons.push('po zamknięciu'); } };
    const show = () => togglePopover(host, {
        id: 'insert', label: 'Dodaj', side: 'above', align: 'start', width: 200, anchor: () => anchor,
        onClose: reason => { reasons.push(reason); }, render() {}, ...spec,
    });
    /** `true` = kliknięcie dochodzi do tego, na co trafiło. */
    const click = (target: string) => {
        let passes = true;
        clicks.at(-1)!({ target, preventDefault() {}, stopPropagation() { passes = false; } });
        return passes;
    };
    return { host, show, click, reasons, focused: () => focused };
}

test.serial('Wstecz z podlisty wraca do listy, a dopiero następny zamyka arkusz', t => {
    let section: string | null = 'skille';
    const drawn: Array<string | null> = [];
    const f = fixture(t, { render: (_body: HTMLElement, panel: ChatPanel) => {
        drawn.push(section);
        panel.back = section ? () => { section = null; panel.refresh(); } : null;
    } });
    f.show();
    const [modal] = shown;
    modal.onHistoryBack();
    t.deepEqual([drawn, left.length, f.reasons], [['skille', null], 0, []]);
    modal.onHistoryBack();
    t.deepEqual([left, f.reasons, f.host._popover], [[modal], ['dismiss'], null]);
});

test.serial('uchwyt i Esc zamykają cały arkusz także z podlisty, raz, i oddają fokus guzikowi, nie polu', async t => {
    const f = fixture(t, { render: (_body: HTMLElement, panel: ChatPanel) => { panel.back = () => { t.fail('to nie był Wstecz'); }; } });
    f.show();
    const [modal] = shown;
    // Obsidian woła `close()` po przeciągnięciu nagłówka, po Esc i przy zamykaniu okna aplikacji.
    modal.close();
    modal.close();
    await Promise.resolve();
    t.deepEqual([left.length, f.reasons, f.focused()], [1, ['dismiss', 'po zamknięciu'], 1]);
    t.false(modal.shouldRestoreSelection, 'oddane zaznaczenie otworzyłoby klawiaturę');
});

test.serial('arkusz zamknięty przez kod nie rusza fokusu, a spóźnione odświeżenie nic nie rysuje', t => {
    let drawn = 0;
    const f = fixture(t, { render: () => { drawn++; } });
    const sheet = f.show()!;
    sheet.close('done');
    sheet.refresh();
    t.deepEqual([drawn, f.reasons, f.focused()], [1, ['done'], 0]);
});

test.serial('drugie okienko zastępuje pierwsze, a ponowne wywołanie tego samego je zamyka', t => {
    const f = fixture(t);
    f.show();
    const second = togglePopover(f.host, { id: 'model', label: 'Model', side: 'above', align: 'start', width: 200, anchor: () => null, render() {} });
    t.deepEqual([f.reasons, shown.length, left.length], [['done'], 2, 1]);
    t.is(f.host._popover, second);
    togglePopover(f.host, second!.spec);
    t.is(f.host._popover, null);
});

test.serial('stuknięcie obok zamyka, w arkuszu działa, a zjeżdżający arkusz nie przyjmuje już niczego', t => {
    const f = fixture(t);
    f.show();
    t.true(f.click('w arkuszu'));
    t.false(f.click('obok'), 'nie dochodzi do tła okna, które zamknęłoby je drugi raz');
    t.deepEqual(f.reasons, ['outside']);
    t.false(f.click('w arkuszu'), 'wiersz dotyczył poprzedniego stanu rozmowy');
    t.deepEqual(f.reasons, ['outside']);
});

test.serial('stuknięcie obok nie gubi wpisanych odpowiedzi', t => {
    const f = fixture(t, { keepsInput: true });
    const sheet = f.show();
    t.false(f.click('obok'));
    t.deepEqual([f.reasons, f.host._popover], [[], sheet]);
    shown[0].onHistoryBack();
    t.deepEqual(f.reasons, ['dismiss']);
});

test.serial('stuknięcie w miejsce zjeżdżającego arkusza zbiera osłona: znika sama, ale nie spod palca', t => {
    mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    t.teardown(() => mock.timers.reset());
    const shields: EventTarget[] = [], { createDiv: create } = document.body;
    document.body.createDiv = (() => {
        const shield = Object.assign(new EventTarget(), { remove: () => { shields.splice(shields.indexOf(shield), 1); } });
        shields.push(shield);
        return shield;
    }) as unknown as typeof document.body.createDiv;
    t.teardown(() => { document.body.createDiv = create; });
    const f = fixture(t);
    /** Osłony po kolejnych odcinkach czasu od zamknięcia. */
    const after = (...steps: number[]) => steps.map(ms => { mock.timers.tick(ms); return shields.length; });

    f.show();
    t.is(shields.length, 0, 'pod otwartym arkuszem jej nie ma');
    f.click('obok');
    t.deepEqual(after(0, 300, 100), [1, 1, 0]);

    f.show();
    shown.at(-1)!.close();
    mock.timers.tick(100);
    shields[0].dispatchEvent(new Event('pointerdown'));
    shields[0].dispatchEvent(new Event('pointerup'));
    t.deepEqual(after(200, 100), [1, 0], 'krótkie stuknięcie jej nie skraca');

    f.show();
    f.click('obok');
    mock.timers.tick(300);
    const [held] = shields;
    held.dispatchEvent(new Event('pointerdown'));
    t.deepEqual(after(1000), [1], 'cel kliknięcia wybiera podniesienie palca');
    held.dispatchEvent(new Event('pointerup'));
    t.deepEqual(after(0, 100), [1, 0]);

    Object.assign(document, { defaultView: { innerHeight: 900, addEventListener() {}, removeEventListener() {} } });
    t.teardown(() => { Reflect.deleteProperty(document, 'defaultView'); });
    f.show();
    shown.at(-1)!.modalEl.getBoundingClientRect = () => ({ top: 899 }) as DOMRect;
    shown.at(-1)!.close();
    t.is(shields.length, 0, 'ściągnięty palcem jest już na dole i niczego nie blokuje');
});
