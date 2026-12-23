/**
 * Jeden mechanizm okienek czatu na komputerze i tablecie: pozycja, zamykanie, fokus i klawiatura.
 *
 * Okienko jest dzieckiem widoku, a nie swojego guzika. Klik w środku nie dociera więc do guzika
 * (dawne okienka otwierały się od tego drugi raz), a guzik wolno przerysować pod otwartym okienkiem.
 * Naraz otwarte jest najwyżej jedno na widok.
 */
import { docOf } from '../../../core/index.js';
import type { OverlayWatch } from './overlayWatch.js';

const GAP = 6;
const EDGE = 6;
let headingSeq = 0;
const FOCUSABLE = 'button, input, select, textarea';

export interface PopoverHost {
    container: HTMLElement;
    _popover?: ChatPopover | null;
    _getAgentRgb(): string;
    /** Okienko zniknęło i żadne nie zajęło jego miejsca. */
    _popoverClosed?(): void;
    _overlays?: OverlayWatch | null;
    /** Podpowiedź pola wpisywania (`/`, `@`) jest otwarta i Esc należy do niej. */
    _fieldPopupOpen?(): boolean;
}

/** `dismiss`: user zamknął okienko (Esc, guzik); `outside`: klik obok; `done`: zamknął je kod. */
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
    render(body: HTMLElement, popover: ChatPopover): void;
}

export class ChatPopover {
    declare readonly el: HTMLElement;
    declare private readonly host: PopoverHost;
    declare readonly spec: PopoverSpec;
    declare private readonly doc: Document;
    declare private observer: ResizeObserver | null;
    declare private closed: boolean;
    declare private readonly headingId: string;
    declare private readonly onKey: (event: KeyboardEvent) => void;
    declare private readonly onPointer: (event: Event) => void;

    constructor(host: PopoverHost, spec: PopoverSpec) {
        this.host = host;
        this.spec = spec;
        this.doc = docOf(host.container);
        this.closed = false;
        this.headingId = `cs-pop-name-${++headingSeq}`;
        this.el = host.container.createDiv({
            cls: 'cs-pop cs-root', attr: { role: 'dialog', tabindex: '-1' },
        });
        this.el.style.setProperty('--cs-agent-color-rgb', host._getAgentRgb());
        this.render();
        spec.anchor()?.setAttribute('aria-expanded', 'true');
        this.place();

        this.onKey = event => this.handleKey(event);
        this.onPointer = event => {
            const target = event.target as Element | null;
            if (spec.keepsInput || !target || this.el.contains(target) || spec.anchor()?.contains(target) || isAboveChat(target)) return;
            this.close('outside');
        };
        // Faza przechwytywania: Esc ma trafić tu przed globalnym nasłuchem czatu, który nim przerywa odpowiedź.
        this.doc.addEventListener('keydown', this.onKey, true);
        this.doc.addEventListener('pointerdown', this.onPointer, true);
        this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.place());
        this.observer?.observe(host.container);
        const row = spec.anchor()?.parentElement;
        if (row) this.observer?.observe(row);
        if (spec.takesFocus !== false) this.focusFirst();
    }

    /**
     * Nazwę wskazuje `aria-labelledby`, bo Obsidian robi dymek z każdego `aria-label` i ten zasłaniał rząd
     * guzików przy każdym zatrzymaniu myszy w okienku. Dymki guzików w środku zostają.
     */
    private render(): void {
        this.el.empty();
        this.spec.render(this.el, this);
        const heading = Array.from(this.el.querySelectorAll<HTMLElement>('.cs-pop__heading')).find(item => item.textContent === this.spec.label)
            ?? this.el.createSpan({ text: this.spec.label, attr: { hidden: '' } });
        heading.id = this.headingId;
        this.el.setAttribute('aria-labelledby', this.headingId);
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
        this.doc.removeEventListener('keydown', this.onKey, true);
        this.doc.removeEventListener('pointerdown', this.onPointer, true);
        this.observer?.disconnect();
        this.observer = null;
        this.el.remove();
        if (this.host._popover === this) this.host._popover = null;
        this.spec.onClose?.(reason);
        // Po bieżącym zdarzeniu: zamknięcie bywa pierwszą połową otwierania następnego okienka.
        queueMicrotask(() => { if (!this.host._popover) this.host._popoverClosed?.(); });
        const anchor = this.spec.anchor();
        anchor?.setAttribute('aria-expanded', 'false');
        if (reason === 'dismiss') anchor?.focus();
        if (reason === 'outside') {
            // Klik w martwe miejsce zostawia fokus na `body`; wtedy należy się guzikowi.
            window.setTimeout(() => {
                const active = this.doc.activeElement;
                if (!this.host._popover && (!active || active === this.doc.body)) this.spec.anchor()?.focus();
            }, 0);
        }
    }

    /** Mieści się w widoku przy każdej szerokości i wysokości; nadmiar przewija się w środku. */
    place(): void {
        const anchor = this.spec.anchor()?.getBoundingClientRect();
        const host = this.host.container.getBoundingClientRect();
        if (!anchor || !host.width) return;
        const box = popoverBox(host, anchor, this.spec);
        const style = this.el.style;
        style.width = `${box.width}px`;
        style.left = `${box.left}px`;
        style.maxHeight = `${box.maxHeight}px`;
        style.top = box.top === null ? 'auto' : `${box.top}px`;
        style.bottom = box.bottom === null ? 'auto' : `${box.bottom}px`;
    }

    /** Na bieżący wybór, a gdy go nie ma, na pierwszą pozycję. */
    focusFirst(): void {
        const current = this.el.querySelector<HTMLElement>('.is-current');
        (current ?? this.items()[0] ?? this.el).focus({ preventScroll: true });
        current?.scrollIntoView?.({ block: 'nearest' });
    }

    private items(): HTMLElement[] {
        return Array.from(this.el.querySelectorAll<HTMLElement>(FOCUSABLE));
    }

    private handleKey(event: KeyboardEvent): void {
        const target = event.target as Element | null;
        // Obsidian zamyka swoje okno przed nami, więc jego guzik bywa tu już odpięty od dokumentu.
        if (event.isComposing || (target && (!target.isConnected || isAboveChat(target))) || this.doc.querySelector('.modal-container')) return;
        if (event.key === 'Escape') {
            if (this.host._overlays?.ownsEscape(event) || this.host._fieldPopupOpen?.()) return;
            event.preventDefault();
            event.stopPropagation();
            this.close();
            return;
        }
        if (event.key === 'Tab') return this.keepTabInside(event, target);
        const step = { ArrowDown: 1, ArrowUp: -1, Home: 0, End: 0 }[event.key];
        if (step === undefined || !target || !this.el.contains(target) || target.matches('input, select, textarea')) return;
        const items = this.items();
        if (!items.length) return;
        event.preventDefault();
        event.stopPropagation();
        const current = items.indexOf(target as HTMLElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : current < 0 ? 0 : (current + step + items.length) % items.length;
        items[next].focus();
    }

    /** Na końcach zawijamy sami, w środku przegląda Tab jak zwykle. */
    private keepTabInside(event: KeyboardEvent, target: Element | null): void {
        if (!target || !this.el.contains(target)) return;
        const items = this.items().filter(item => !(item as HTMLButtonElement).disabled);
        const first = items[0], last = items.at(-1);
        const edge = event.shiftKey ? target === first || target === this.el : target === last;
        if (!first || !last || !edge) return;
        event.preventDefault();
        event.stopPropagation();
        (event.shiftKey ? last : first).focus();
    }
}

/** Okna Obsidiana leżą nad czatem i mają własną obsługę klawiszy i kliknięć. */
function isAboveChat(target: Element): boolean {
    return !!target.closest?.('.modal-container, .menu, .notice-container, .suggestion-container');
}

type Box = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'width' | 'height'>;

/** Prostokąt okienka względem widoku. Czysta geometria. */
export function popoverBox(host: Box, anchor: Box, spec: Pick<PopoverSpec, 'side' | 'align' | 'width'>) {
    const width = Math.min(spec.width, host.width - 2 * EDGE);
    const wanted = spec.align === 'start' ? anchor.left - host.left : anchor.right - host.left - width;
    const left = Math.max(EDGE, Math.min(wanted, host.width - width - EDGE));
    return spec.side === 'above'
        ? { width, left, top: null, bottom: host.bottom - anchor.top + GAP, maxHeight: Math.max(0, anchor.top - host.top - GAP - EDGE) }
        : { width, left, top: anchor.bottom - host.top + GAP, bottom: null, maxHeight: Math.max(0, host.bottom - anchor.bottom - GAP - EDGE) };
}

/** Otwórz; ponowne wywołanie dla otwartego okienka je zamyka. */
export function togglePopover(host: PopoverHost, spec: PopoverSpec): ChatPopover | null {
    const open = host._popover;
    open?.close(open.spec.id === spec.id ? 'dismiss' : 'done');
    if (open?.spec.id === spec.id) return null;
    return host._popover = new ChatPopover(host, spec);
}
