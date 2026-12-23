import test from 'ava';
import 'obsidian'; // atrapa DOM harnessu wchodzi razem z nim
import { adoptSheet, removeAdoptedSheets } from './styleSheets.js';
import { dressWindow, undressWindow, watchPopouts } from './popoutSheets.js';

/** Okno ma własny konstruktor arkuszy, jak w przeglądarce: cudzy arkusz jest odrzucany. */
function popout() {
    class CSSStyleSheet { text = ''; replaceSync(text: string) { this.text = text; } }
    let sheets: unknown[] = ['motyw Obsidiana'];
    const body = createDiv();
    return {
        body, defaultView: { CSSStyleSheet },
        get adoptedStyleSheets() { return sheets; },
        set adoptedStyleSheets(next: unknown[]) {
            if (next.some(item => typeof item === 'object' && !(item instanceof CSSStyleSheet))) throw new Error('NotAllowedError');
            sheets = next;
        },
        rules: () => sheets.map(item => item instanceof CSSStyleSheet ? item.text : item),
    };
}
const sheet = (...rules: string[]) => ({ cssRules: rules.map(cssText => ({ cssText })) });
const asDocument = (doc: ReturnType<typeof popout>) => doc as unknown as Document;
const main = () => ({ adoptedStyleSheets: [] as object[] });

test.serial('osobne okno dostaje reguły wtyczki, także z arkusza dołożonego później', t => {
    const host = main(), doc = popout();
    t.teardown(() => { removeAdoptedSheets(host); });
    adoptSheet(sheet('.czat { color: red; }', '.pole { color: blue; }'), host);
    dressWindow(asDocument(doc));
    dressWindow(asDocument(doc));
    t.deepEqual(doc.rules(), ['motyw Obsidiana', '.czat { color: red; }\n.pole { color: blue; }']);
    adoptSheet(sheet('.profil { color: green; }'), host);
    t.is(doc.rules()[1], '.czat { color: red; }\n.pole { color: blue; }\n.profil { color: green; }');
});

test.serial('zamknięcie okna i wyłączenie wtyczki zdejmują tylko jej arkusz', t => {
    const host = main(), first = popout(), second = popout();
    adoptSheet(sheet('.czat { color: red; }'), host);
    dressWindow(asDocument(first));
    dressWindow(asDocument(second));
    undressWindow(asDocument(first));
    t.deepEqual(first.rules(), ['motyw Obsidiana']);
    t.is(second.rules().length, 2);
    removeAdoptedSheets(host);
    t.deepEqual(second.rules(), ['motyw Obsidiana']);
});

test.serial('okna otwarte przed startem i otwierane później są ubierane, a główne zostaje przy swoim', t => {
    const host = main(), early = popout(), late = popout();
    t.teardown(() => { removeAdoptedSheets(host); });
    adoptSheet(sheet('.czat { color: red; }'), host);
    const events = new Map<string, (leaf: unknown, win: { document: Document }) => void>();
    const leafIn = (doc: unknown) => ({ view: { containerEl: { ownerDocument: doc } } });
    watchPopouts({
        on: (name: string, handler: never) => { events.set(name, handler); return {}; },
        onLayoutReady: (callback: () => void) => { callback(); },
        iterateAllLeaves: (callback: (leaf: unknown) => void) => { [leafIn(document), leafIn(early)].forEach(callback); },
    } as never, () => {});
    t.is(early.rules().length, 2);
    events.get('window-open')!(null, { document: asDocument(late) });
    t.is(late.rules().length, 2);
    events.get('window-close')!(null, { document: asDocument(late) });
    t.is(late.rules().length, 1);
});
