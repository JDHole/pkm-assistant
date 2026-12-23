/**
 * Wspólny kontrakt okienek czatu: treść, odświeżanie w miejscu i zamykanie z powodem. Komputer i tablet pokazują
 * je przy guziku (`popover.ts`), telefon jako arkusz od dołu (`sheet.ts`). Naraz otwarte jest najwyżej jedno na widok.
 */
import type { App } from 'obsidian';
import { docOf } from '../../../core/index.js';
import type { OverlayWatch } from './overlayWatch.js';

let headingSeq = 0;
const FOCUSABLE = 'button, input, select, textarea';

export interface PopoverHost {
    app: App;
    container: HTMLElement;
    _popover?: ChatPanel | null;
    _getAgentRgb(): string;
    /** Okienko zniknęło i żadne nie zajęło jego miejsca. */
    _popoverClosed?(): void;
    _overlays?: OverlayWatch | null;
    /** Podpowiedź pola wpisywania (`/`, `@`) jest otwarta i Esc należy do niej. */
    _fieldPopupOpen?(): boolean;
}

/** `dismiss`: user zamknął okienko (Esc, guzik, uchwyt, Wstecz); `outside`: klik obok; `done`: zamknął je kod. */
export type PopoverCloseReason = 'dismiss' | 'outside' | 'done';

export interface PopoverSpec {
    id: string;
    /** Nazwa okienka dla czytnika ekranu, zwykle ta sama co jego nagłówek. */
    label: string;
    /** Czytany przy każdym użyciu: pasek zakładek i rząd pod polem powstają na nowo. */
    anchor: () => HTMLElement | null;
    side: 'above' | 'below';
    align: 'start' | 'end';
    width: number;
    /** W środku jest coś wpisane: odświeżenie rzędu tego nie przerysowuje, a klik obok nie zamyka. */
    keepsInput?: boolean;
    /** `false`: okienko wraca samo, więc nie zabiera fokusu polu ani guzikowi. */
    takesFocus?: boolean;
    onClose?(reason: PopoverCloseReason): void;
    render(body: HTMLElement, popover: ChatPanel): void;
}

export abstract class ChatPanel {
    /** Element z treścią; to on się przewija. */
    declare readonly el: HTMLElement;
    declare protected readonly host: PopoverHost;
    declare readonly spec: PopoverSpec;
    declare protected readonly doc: Document;
    declare protected closed: boolean;
    declare private readonly headingId: string;
    /** Podlista ustawia tu powrót do swojej listy; po każdym rysowaniu ustawia go od nowa. */
    declare back: (() => void) | null;

    constructor(host: PopoverHost, spec: PopoverSpec, el: HTMLElement) {
        this.host = host;
        this.spec = spec;
        this.el = el;
        this.doc = docOf(host.container);
        this.closed = false;
        this.back = null;
        this.headingId = `cs-pop-name-${++headingSeq}`;
    }

    /** Miejsce i rozmiar na ekranie. */
    abstract place(): void;
    /** Element z rolą okna dialogowego: jego nazwą jest nagłówek treści. */
    protected abstract get dialog(): HTMLElement;
    /** Zdejmij okienko z ekranu razem z nasłuchami. */
    protected abstract remove(): void;
    /** Komu należy się fokus po zamknięciu. */
    protected abstract returnFocus(reason: PopoverCloseReason): void;
    /** Fokus po otwarciu i po wejściu do podlisty. */
    abstract focusFirst(): void;

    /**
     * Nazwę wskazuje `aria-labelledby`, bo Obsidian robi dymek z każdego `aria-label` i ten zasłaniał rząd
     * guzików przy każdym zatrzymaniu myszy w okienku. Dymki guzików w środku zostają.
     */
    protected render(): void {
        this.back = null;
        this.el.empty();
        this.spec.render(this.el, this);
        const heading = Array.from(this.el.querySelectorAll<HTMLElement>('.cs-pop__heading')).find(item => item.textContent === this.spec.label)
            ?? this.el.createSpan({ text: this.spec.label, attr: { hidden: '' } });
        heading.id = this.headingId;
        this.dialog.setAttribute('aria-labelledby', this.headingId);
    }

    /** Przerysuj treść w miejscu; przewinięcie i fokus zostają na tej samej pozycji (`data-key`). */
    refresh(): void {
        if (this.closed) return;
        if (this.spec.keepsInput) {
            this.spec.anchor()?.setAttribute('aria-expanded', 'true');
            this.place();
            return;
        }
        const active = this.doc.activeElement as HTMLElement | null;
        const inside = !!active && this.el.contains(active);
        const key = inside ? active.dataset.key : undefined;
        const lists = () => Array.from(this.el.querySelectorAll<HTMLElement>('.cs-pop__list'));
        const scroll = [this.el.scrollTop, ...lists().map(list => list.scrollTop)];
        this.render();
        this.spec.anchor()?.setAttribute('aria-expanded', 'true');
        this.place();
        this.el.scrollTop = scroll[0];
        lists().forEach((list, index) => { list.scrollTop = scroll[index + 1] ?? 0; });
        if (!inside) return;
        const same = key ? this.items().find(item => item.dataset.key === key) : undefined;
        if (same) same.focus({ preventScroll: true });
        else this.focusFirst();
    }

    /**
     * @param reason - `outside`: klik obok, fokus zostaje tam, gdzie poszedł klik; `done`: okienko
     *   samo ustawiło fokus (np. w polu); reszta oddaje go guzikowi
     */
    close(reason: PopoverCloseReason = 'dismiss'): void {
        if (this.closed) return;
        this.closed = true;
        this.remove();
        if (this.host._popover === this) this.host._popover = null;
        this.spec.onClose?.(reason);
        // Po bieżącym zdarzeniu: zamknięcie bywa pierwszą połową otwierania następnego okienka.
        queueMicrotask(() => { if (!this.host._popover) this.host._popoverClosed?.(); });
        this.spec.anchor()?.setAttribute('aria-expanded', 'false');
        this.returnFocus(reason);
    }

    protected items(): HTMLElement[] {
        return Array.from(this.el.querySelectorAll<HTMLElement>(FOCUSABLE));
    }
}
