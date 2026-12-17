/**
 * „Użyj u agenta…" (karty Zaplecza): klasa `cs-template-use--open` na wrapperze zastępuje
 * w CSS telefonu `.cs-template-use:has(> .cs-template-use__menu:not(.cs-collapsed))`.
 * Musi być obecna dokładnie wtedy, gdy menu jest rozwinięte.
 */
import test from 'ava';
import { renderUseAtAgentButton } from './backstage_helpers.js';

type Listener = (e: { stopPropagation(): void }) => void;

/** Atrapa elementu z prawdziwym zbiorem klas i nasłuchami (atrapa harnessu klas nie pamięta). */
class FakeEl {
    classes: Set<string>;
    children: FakeEl[] = [];
    listeners: Record<string, Listener[]> = {};
    text = '';
    classList = {
        add: (...names: string[]) => { for (const n of names) this.classes.add(n); },
        remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
        contains: (name: string) => this.classes.has(name),
        toggle: (name: string, force?: boolean) => {
            const on = force ?? !this.classes.has(name);
            if (on) this.classes.add(name); else this.classes.delete(name);
            return on;
        },
    };
    constructor(cls = '', text = '') {
        this.classes = new Set(cls.split(/\s+/).filter(Boolean));
        this.text = text;
    }
    createDiv(opts: { cls?: string; text?: string } = {}) { return this.createEl('div', opts); }
    createEl(_tag: string, opts: { cls?: string; text?: string } = {}) {
        const child = new FakeEl(opts.cls, opts.text);
        this.children.push(child);
        return child;
    }
    empty() { this.children = []; }
    appendText(text: string) { this.text += text; }
    appendChild(child: FakeEl) { this.children.push(child); return child; }
    addEventListener(type: string, cb: Listener) { (this.listeners[type] ??= []).push(cb); }
    click() { for (const cb of this.listeners.click ?? []) cb({ stopPropagation() { /* noop */ } }); }
    find(cls: string): FakeEl {
        const hit = this.children.find(c => c.classes.has(cls));
        if (!hit) throw new Error(`brak .${cls}`);
        return hit;
    }
}

function render() {
    const container = new FakeEl();
    const picked: string[] = [];
    const wrap = renderUseAtAgentButton(container as unknown as HTMLElement, [{ name: 'Ezra' }, { name: 'Jaskier' }],
        name => { picked.push(name); }, 'Użyj u agenta') as unknown as FakeEl;
    return { wrap, btn: wrap.find('cs-template-use__btn'), menu: wrap.find('cs-template-use__menu'), picked };
}
const sorted = (el: FakeEl) => [...el.classes].sort();

test('Użyj u agenta: kliknięcie guzika otwiera menu i oznacza wrapper, drugie zamyka oba', t => {
    const { wrap, btn, menu } = render();
    t.deepEqual(sorted(wrap), ['cs-template-use']);
    t.deepEqual(sorted(menu), ['cs-collapsed', 'cs-template-use__menu']);

    btn.click();
    t.deepEqual(sorted(wrap), ['cs-template-use', 'cs-template-use--open']);
    t.deepEqual(sorted(menu), ['cs-template-use__menu']);

    btn.click();
    t.deepEqual(sorted(wrap), ['cs-template-use']);
    t.deepEqual(sorted(menu), ['cs-collapsed', 'cs-template-use__menu']);
});

test('Użyj u agenta: wybór agenta zamyka menu, zdejmuje klasę i przekazuje nazwę', t => {
    const { wrap, btn, menu, picked } = render();
    btn.click();

    const jaskier = menu.children.find(c => c.text === 'Jaskier')!;
    jaskier.click();

    t.deepEqual(picked, ['Jaskier']);
    t.deepEqual(sorted(wrap), ['cs-template-use']);
    t.deepEqual(sorted(menu), ['cs-collapsed', 'cs-template-use__menu']);
});
