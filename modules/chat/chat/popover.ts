/**
 * Okienko czatu na komputerze i tablecie: pozycja przy guziku, zamykanie, fokus i klawiatura.
 *
 * Okienko jest dzieckiem widoku, a nie swojego guzika. Klik w środku nie dociera więc do guzika
 * (dawne okienka otwierały się od tego drugi raz), a guzik wolno przerysować pod otwartym okienkiem.
 * {@link togglePopover} otwiera to samo okienko na telefonie jako arkusz od dołu.
 */
import { Platform } from 'obsidian';
import { ChatPanel } from './chatPanel.js';
import type { PopoverCloseReason, PopoverHost, PopoverSpec } from './chatPanel.js';
import { ChatSheet } from './sheet.js';

const GAP = 6;
const EDGE = 6;

export type { PopoverHost, PopoverSpec } from './chatPanel.js';

export class ChatPopover extends ChatPanel {
    declare private observer: ResizeObserver | null;
    declare private readonly onKey: (event: KeyboardEvent) => void;
    declare private readonly onPointer: (event: Event) => void;

    constructor(host: PopoverHost, spec: PopoverSpec) {
        super(host, spec, host.container.createDiv({
            cls: 'cs-pop cs-root', attr: { role: 'dialog', tabindex: '-1' },
        }));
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

    protected get dialog(): HTMLElement { return this.el; }

    protected remove(): void {
        this.doc.removeEventListener('keydown', this.onKey, true);
        this.doc.removeEventListener('pointerdown', this.onPointer, true);
        this.observer?.disconnect();
        this.observer = null;
        this.el.remove();
    }

    protected returnFocus(reason: PopoverCloseReason): void {
        if (reason === 'dismiss') this.spec.anchor()?.focus();
        if (reason !== 'outside') return;
        // Klik w martwe miejsce zostawia fokus na `body`; wtedy należy się guzikowi.
        window.setTimeout(() => {
            const active = this.doc.activeElement;
            if (!this.host._popover && (!active || active === this.doc.body)) this.spec.anchor()?.focus();
        }, 0);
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

/** Otwórz: na telefonie arkusz, gdzie indziej okienko przy guziku. Ponowne wywołanie dla otwartego je zamyka. */
export function togglePopover(host: PopoverHost, spec: PopoverSpec): ChatPanel | null {
    const open = host._popover;
    open?.close(open.spec.id === spec.id ? 'dismiss' : 'done');
    if (open?.spec.id === spec.id) return null;
    return host._popover = Platform.isPhone ? new ChatSheet(host, spec) : new ChatPopover(host, spec);
}
