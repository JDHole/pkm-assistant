/**
 * Okienko czatu na telefonie: arkusz od dołu w szerokości widoku czatu.
 *
 * Stoi na publicznym `Modal`, bo tylko tak wtyczka dostaje systemowy Wstecz: Obsidian oddaje go ostatnio
 * otwartemu oknu (`onHistoryBack`), a dopiero bez okien zamyka szufladę. Z tego samego źródła są Esc, schowanie
 * klawiatury, animacja i przeciąganie nagłówka w dół. Okno leży poza szufladą, więc jej gesty go nie widzą.
 */
import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { ChatPanel } from './chatPanel.js';
import type { PopoverHost, PopoverSpec } from './chatPanel.js';

class SheetModal extends Modal {
    declare private readonly sheet: () => ChatSheet;

    constructor(app: App, sheet: () => ChatSheet) {
        super(app);
        this.sheet = sheet;
        // Oddanie zaznaczenia oddałoby też fokus polu, a z nim klawiaturę.
        this.shouldRestoreSelection = false;
    }

    override onHistoryBack(): void {
        const { back } = this.sheet();
        if (back) back();
        else this.close();
    }

    /** Uchwyt, Esc, Wstecz i zamykane okno aplikacji. */
    override close(): void { this.sheet().close('dismiss'); }

    leave(): void { super.close(); }
}

export class ChatSheet extends ChatPanel {
    declare private readonly modal: SheetModal;
    declare private observer: ResizeObserver | null;
    declare private readonly onResize: () => void;

    constructor(host: PopoverHost, spec: PopoverSpec) {
        const modal = new SheetModal(host.app, () => this);
        super(host, spec, modal.contentEl);
        this.modal = modal;
        const { containerEl, modalEl } = modal;
        containerEl.addClass('cs-sheet-host');
        containerEl.style.setProperty('--cs-agent-color-rgb', host._getAgentRgb());
        modalEl.addClass('cs-sheet');
        modalEl.addClass('cs-root');
        this.el.addClass('cs-pop');
        for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['tabindex', '-1']]) modalEl.setAttribute(name, value);
        containerEl.addEventListener('click', event => {
            const inside = modalEl.contains(event.target as Node | null);
            if (inside && !this.closed) return;
            // Obok albo w arkusz, który już zjeżdża: jego guziki należą do poprzedniego stanu rozmowy.
            event.stopPropagation();
            event.preventDefault();
            if (!this.spec.keepsInput) this.close('outside');
        }, true);

        this.render();
        spec.anchor()?.setAttribute('aria-expanded', 'true');
        modal.open();
        this.place();
        this.onResize = () => { this.place(); };
        const win = this.doc.defaultView;
        for (const event of KEYBOARD_EVENTS) win?.addEventListener(event, this.onResize);
        win?.visualViewport?.addEventListener('resize', this.onResize);
        this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.onResize);
        this.observer?.observe(host.container);
        this.observer?.observe(this.el);
        if (spec.takesFocus !== false) this.focusFirst();
    }

    protected get dialog(): HTMLElement { return this.modal.modalEl; }

    protected remove(): void {
        this.observer?.disconnect();
        this.observer = null;
        const win = this.doc.defaultView;
        for (const event of KEYBOARD_EVENTS) win?.removeEventListener(event, this.onResize);
        win?.visualViewport?.removeEventListener('resize', this.onResize);
        // Ściągnięty palcem jest już na dole: nie ma czego osłaniać.
        const pulledDown = !!win && this.modal.modalEl.getBoundingClientRect().top >= win.innerHeight - 1;
        if (!pulledDown) shieldTaps(this.doc);
        this.modal.containerEl.addClass('is-leaving');
        this.modal.leave();
    }

    /** Guzik nie otwiera klawiatury; pole dostaje fokus tylko od wstawienia, które woła je samo. */
    protected returnFocus(reason: string): void {
        if (reason !== 'done') this.spec.anchor()?.focus({ preventScroll: true });
    }

    /** Fokus na samym arkuszu, żeby czytnik ekranu go odczytał, a żaden wiersz nie wyglądał na wybrany. */
    focusFirst(): void {
        this.el.scrollTop = 0;
        this.modal.modalEl.focus({ preventScroll: true });
        this.reveal(this.el.querySelector<HTMLElement>('.is-current'));
    }

    /** Nowe ostrzeżenie staje pod listą, więc przy długiej trzeba do niego zjechać. */
    override refresh(): void {
        const warning = () => Array.from(this.el.querySelectorAll<HTMLElement>('.cs-pop__note.is-warning')).at(-1);
        const before = warning()?.textContent;
        super.refresh();
        const after = warning();
        if (after && after.textContent !== before) this.reveal(after);
    }

    place(): void {
        const win = this.doc.defaultView, view = this.host.container.getBoundingClientRect();
        if (!win || !view.width) return;
        const { style } = this.modal.containerEl, viewport = win.visualViewport;
        style.setProperty('--cs-sheet-left', `${view.left}px`);
        style.setProperty('--cs-sheet-width', `${view.width}px`);
        style.setProperty('--cs-sheet-area', `${win.innerHeight - Math.max(0, view.top)}px`);
        style.setProperty('--cs-sheet-keyboard', `${viewport ? Math.max(0, win.innerHeight - viewport.height - viewport.offsetTop) : 0}px`);
        for (const group of Array.from(this.el.querySelectorAll<HTMLElement>('.cs-pop__choice'))) {
            // Cztery guziki, które się nie mieszczą, stoją 2 na 2 zamiast 3 i 1.
            group.classList.remove('is-square');
            const [first] = Array.from(group.children) as HTMLElement[], last = group.lastElementChild as HTMLElement | null;
            group.classList.toggle('is-square', group.children.length === 4 && first.offsetTop !== last?.offsetTop);
        }
        const active = this.doc.activeElement as HTMLElement | null;
        if (active?.matches('input, textarea, select') && this.el.contains(active)) this.reveal(active);
    }

    /** `scrollIntoView` ruszyłby też aplikację pod spodem, bo arkusz wjeżdża spoza ekranu. */
    private reveal(item: HTMLElement | null | undefined): void {
        if (!item) return;
        const area = this.el.getBoundingClientRect(), box = item.getBoundingClientRect();
        if (box.bottom > area.bottom) this.el.scrollTop += box.bottom - area.bottom + EDGE;
        else if (box.top < area.top) this.el.scrollTop += box.top - area.top - EDGE;
    }
}

/**
 * Drugie z dwóch szybkich stuknięć trafiłoby przez zjeżdżający arkusz w kosz albo Stop pod spodem. Osłona ma własny
 * czas, bo okno Obsidiana zjeżdża od 100 do 500 ms zależnie od wersji i wysokości. Czeka na podniesienie palca, który
 * jej dotknął: przeglądarka wybiera cel kliknięcia dopiero wtedy.
 */
function shieldTaps(doc: Document): void {
    const shield = doc.body.createDiv({ cls: 'cs-sheet-shield' });
    const until = Date.now() + DOUBLE_TAP_MS;
    const removeIn = (ms: number) => window.setTimeout(() => { shield.remove(); }, ms);
    let timer = removeIn(DOUBLE_TAP_MS);
    shield.addEventListener('pointerdown', () => { window.clearTimeout(timer); });
    for (const lifted of ['pointerup', 'pointercancel']) {
        shield.addEventListener(lifted, () => { timer = removeIn(Math.max(CLICK_AFTER_LIFT_MS, until - Date.now())); });
    }
}

const CLICK_AFTER_LIFT_MS = 50;
const DOUBLE_TAP_MS = 350;
const EDGE = 8;
const KEYBOARD_EVENTS = ['resize', 'keyboardWillShow', 'keyboardWillHide'];
