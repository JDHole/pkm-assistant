/**
 * Dokumenty okien Obsidiana - jedyny most do `document` w kodzie pluginu.
 *
 * PO CO: Obsidian ma okna wyskakujące (popout), każde z własnym `document`. Reguła katalogu
 * `obsidianmd/prefer-active-doc` zabrania gołego globalnego `document`, bo to zawsze dokument
 * okna głównego. Ten sam kod jedzie jednak też w Node (testy AVA, harness), gdzie nie ma
 * `activeDocument`, a atrapa elementu nie zwraca prawdziwego `ownerDocument`; stąd dwa
 * helpery z bezpiecznym zejściem do `hostWindow.document` (w Obsidianie to dokument okna
 * głównego, w Node atrapa harnessu).
 *
 * KIEDY KTÓRY:
 *   * `docOf(el)` - kod działa na konkretnym widoku/elemencie (nasłuchy na dokumencie, nakładki
 *     w `body`, `hasFocus`). Dokument liczysz RAZ i trzymasz do sprzątania: nasłuch dodany
 *     na jednym dokumencie zdejmuje się z tego samego.
 *   * `activeDoc()` - nie ma elementu, a chodzi o okno, w którym użytkownik teraz pracuje
 *     (np. tworzenie odłączonego elementu).
 *   * `mainWindowDoc()` - stan, który wtyczka świadomie trzyma tylko w oknie głównym
 *     (klasy i zmienne na `body`, arkusze `adoptedStyleSheets`). Popouty nie dostają
 *     tych styli także dziś; zmiana tego to osobna funkcja, nie poprawka lintu.
 */
import { hostWindow } from './hostWindow.js';

/** Dokument okna głównego (w Node: atrapa harnessu). Brak okna = `null`. */
export function mainWindowDoc(): Document | null {
    return hostWindow?.document ?? null;
}

/** Dokument okna, które ma fokus; bez `activeDocument` (Node, stary Obsidian) dokument okna głównego. */
export function activeDoc(): Document {
    return (typeof activeDocument !== 'undefined' ? activeDocument : hostWindow.document);
}

/**
 * Dokument, w którym leży węzeł. Atrapy DOM w testach nie mają prawdziwego `ownerDocument`
 * (Proxy harnessu zwraca tam funkcję), więc przyjmujemy tylko obiekt; w innym wypadku `activeDoc()`.
 */
export function docOf(node: Node | null | undefined): Document {
    const owner: unknown = node?.ownerDocument;
    return typeof owner === 'object' && owner !== null ? (owner as Document) : activeDoc();
}
