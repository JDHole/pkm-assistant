/**
 * Czyj jest Esc. Obsidian zamyka swoje okno, menu albo podpowiedź w fazie przechwytywania, zanim zdarzenie
 * dojdzie do czatu, a `preventDefault` stawia przy każdym Esc. Po fakcie nie widać więc ani zamkniętego
 * elementu, ani różnicy w zdarzeniu. Zostaje pamiętać, kiedy coś ostatnio zniknęło z dokumentu.
 */
const OVERLAYS = '.modal-container, .menu, .suggestion-container';

const isOverlay = (node: Node): boolean => (node as Partial<Element>).matches?.(OVERLAYS) === true;

export interface OverlayWatch {
    /** Esc zamyka albo właśnie zamknął coś, co leży nad czatem. */
    ownsEscape(event: KeyboardEvent): boolean;
    detach(): void;
}

export function watchOverlays(doc: Document): OverlayWatch {
    // Zegar okna, w którym leży czat: `timeStamp` zdarzenia liczy się od jego otwarcia, nie od głównego.
    const clock = doc.defaultView?.performance ?? performance;
    let closedAt = -1;
    const note = (records: MutationRecord[]) => {
        if (records.some(record => Array.from(record.removedNodes).some(isOverlay))) closedAt = clock.now();
    };
    const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(note);
    observer?.observe(doc.body, { childList: true });
    return {
        ownsEscape(event) {
            note(observer?.takeRecords() ?? []);
            const target = event.target as Partial<Element> | null;
            return closedAt >= event.timeStamp
                || Array.from(doc.body?.children ?? []).some(isOverlay)
                || target?.isConnected === false;
        },
        detach() { observer?.disconnect(); },
    };
}
