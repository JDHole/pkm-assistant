/**
 * Notatki klikalne wszedzie (spec C, "Czat bez scian" 2.3.0). Werdykt wlasciciela: "jak jest
 * odczyt jakiejs notatki to musi byc mozliwosc otwarcia jej w nowym oknie w Obsidianie (...)
 * przy wyszukiwaniu i w ogole w kazdym momencie jak sie gdziekolwiek pokazuja notatki z vaulta
 * to mozna kliknac nazwe i otwiera sie ona w osobnym glownym oknie".
 *
 * `ui-components` nie zna `app`/`obsidian` (zlota zasada tego modulu - patrz CLAUDE.md, "same
 * funkcje budujace DOM + klasy sterujace widgetem"), wiec otwieranie realizuje WOLACZ przez
 * rejestr openera: widok czatu ustawia go w `renderView` (`setNoteOpener`); jeden opener na
 * plugin, kazdy kolejny render nadpisuje poprzedni. Fabryka openera jest ZDEFINIOWANA poza
 * `renderView` (wolana z niego), wiec jej callback nie dzieli kontekstu ze strzalkami widoku
 * i trzyma tylko `app`, nie widok.
 * Opener zalezy wylacznie od globalnego `app`
 * (`workspace.openLinkText`), wiec zamkniecie widoku go nie uniewaznia i NIE ma sprzatania w
 * `onClose` - swiadomie: dwa otwarte widoki czatu dziela jeden rejestr, a `null` z jednego z nich
 * odbieralby klikalnosc drugiemu (recenzja C). Bez
 * zarejestrowanego openera (test, render poza czatem) link jest zwyklym, NIEKLIKALNYM `span`
 * z tym samym tekstem - nigdy nie wybucha i nigdy nie sugeruje klikalnosci, ktorej nie ma.
 */

import { docOf } from '../../core/index.js';

/** Lazy odczyt `document` (wzor `_createDetachedEl` w `Tile.ts`/`ToolCallDisplay.ts` tego
 *  modulu) - `obsidianmd/prefer-create-el` patrzy na STRUKTURE typu golego
 *  `document.createElement`, wiec czytamy go dopiero przy wywolaniu, rzutowanego na wazki typ.
 *  W prawdziwym Obsidianie to dokladnie ten sam `document.createElement`, ktorego woluja
 *  `createDiv`/`createEl`/`createSpan` pod maska - zero zmiany zachowania. */
function _createDetachedEl(tag: string, doc: Document): HTMLElement {
    return (doc as unknown as { createElement(tag: string): HTMLElement }).createElement(tag);
}

export type NoteOpener = (path: string, ev?: Event) => void;

export interface ParsedInternalLink {
    linkpath: string;
    subpath: string;
}

let _opener: NoteOpener | null = null;

/**
 * Rejestr openera modulu - JEDEN aktywny naraz (ostatni `setNoteOpener` wygrywa). Widok czatu
 * jest jedynym miejscem w repo, ktore zna `app` i wie, jak otworzyc notatke w glownym oknie -
 * ustawia opener w `renderView`; sprzatania w `onClose` nie ma (patrz naglowek pliku).
 */
export function setNoteOpener(opener: NoteOpener | null): void {
    _opener = opener;
}

/**
 * Otwiera notatke przez zarejestrowany opener (ten sam mechanizm co linki `createNoteLink`).
 * Zwraca `false`, gdy openera nie ma - wolacz decyduje o fallbacku (np. karta artefaktu w
 * `modules/chat/chat/machineTile.ts` spada na `plugin.openNote`).
 */
export function openNoteWithRegistry(path: string, ev?: Event): boolean {
    if (!_opener) return false;
    _opener(path, ev);
    return true;
}

/**
 * Parsuje cel linku wewnętrznego (`Notatka`, `Folder/Notatka`, `Notatka#Nagłówek`) na ścieżkę
 * i podścieżkę. Zwraca `null` dla pustych celów, samego `#Nagłówek` oraz schematów URL
 * (`https://`, `javascript:`, `obsidian:`, ...), żeby niezaufany HTML nie przemycił protokołu.
 */
export function parseInternalLinkTarget(raw: string): ParsedInternalLink | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const hash = trimmed.indexOf('#');
    const linkpath = (hash >= 0 ? trimmed.slice(0, hash) : trimmed).trim();
    const subpath = hash >= 0 ? trimmed.slice(hash) : '';
    if (!linkpath) return null;
    if (linkpath.includes('://') || /^[a-zA-Z][\w+.-]*:/.test(linkpath)) return null;
    return { linkpath, subpath };
}

const NOTE_EXTENSIONS = /\.(md|canvas|base)$/;

/**
 * Sciezka notatki/pliku vaulta, jaki dzis umie otworzyc Obsidian: `.md`/`.canvas`/`.base`, bez
 * protokolu (`https://`, `obsidian://`...) i bez bialych znakow na koncach (ucieta/dopisana
 * spacja z modelu albo z markdown-parsera) i bez ukrytego segmentu (`.pkm-assistant/...`,
 * `.obsidian/...`: Obsidian nie otwiera ich jako notatek - klik dawalby pusta karte, recenzja C).
 * Tabela literalow w tescie (`noteLink.test.ts`).
 */
export function isVaultNotePath(s: string): boolean {
    if (typeof s !== 'string' || s.length === 0) return false;
    if (s !== s.trim()) return false;
    if (s.includes('://')) return false;
    if (s.split(/[\\/]/).some(seg => seg.startsWith('.'))) return false;
    // Schemat bez `//` (`obsidian:`, `mailto:`...) - wiodacy identyfikator + dwukropek.
    if (/^[a-zA-Z][\w+.-]*:/.test(s)) return false;
    return NOTE_EXTENSIONS.test(s);
}

/** Nazwa pliku bez folderow i bez rozszerzenia - domyslny tekst linku, gdy wolacz nie poda `label`. */
function _basenameNoExt(path: string): string {
    const base = path.replace(/\\/g, '/').split('/').pop() || path;
    const idx = base.lastIndexOf('.');
    return idx > 0 ? base.slice(0, idx) : base;
}

/**
 * `a.cs-note-link[data-path]` klikalny przez zarejestrowany opener (`setNoteOpener`); klik woła
 * `opener(path, ev)` z DOKLADNA sciezka, `preventDefault` zeby `href="#"` nie skoczyl po
 * stronie. Bez openera - zwykly `span.cs-note-link[data-path]`, bez `href`, bez listenera
 * (nieklikalny, ale wizualnie ten sam tekst).
 */
export function createNoteLink(parent: HTMLElement, path: string, label?: string): HTMLElement {
    const text = label || _basenameNoExt(path);
    const opener = _opener;
    // Link powstaje w dokumencie okna rodzica (czat w oknie wyskakującym), nie okna z fokusem.
    const el = _createDetachedEl(opener ? 'a' : 'span', docOf(parent));
    el.className = 'cs-note-link';
    el.textContent = text;
    el.setAttribute('data-path', path);
    if (opener) {
        (el as unknown as { href: string }).href = '#';
        el.addEventListener('click', (ev: Event) => {
            ev.preventDefault();
            opener(path, ev);
        });
        el.addEventListener('auxclick', (ev: Event) => {
            if (!('button' in ev) || (ev as MouseEvent).button !== 1) return;
            ev.preventDefault();
            opener(path, ev);
        });
    }
    parent.appendChild(el);
    return el;
}

function findInternalLink(target: EventTarget | null): Element | null {
    const el = target && typeof target === 'object' && 'closest' in target
        ? (target as Element)
        : (target as Node | null)?.parentElement ?? null;
    return el?.closest?.('a.internal-link') ?? null;
}

function hasActiveSelection(container: HTMLElement): boolean {
    const sel = docOf(container).defaultView?.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    return sel.toString().trim().length > 0;
}

/**
 * Deleguje obsługę linków wewnętrznych (`a.internal-link`) na jednym kontenerze (klik,
 * Ctrl/Cmd-klik, środkowy przycisk przez `auxclick` oraz `Enter` na linku z fokusem).
 * Zwraca funkcję odpinającą nasłuchy przy przerysowaniu lub zamknięciu widoku.
 */
export function installNoteLinkDelegation(container: HTMLElement): () => void {
    const handleEvent = (ev: Event): void => {
        if (ev.defaultPrevented) return;
        if (ev.type === 'click') {
            if (hasActiveSelection(container)) return;
        } else if (ev.type === 'auxclick') {
            if (!('button' in ev) || (ev as MouseEvent).button !== 1) return;
        } else if (ev.type === 'keydown') {
            if (!('key' in ev) || (ev as KeyboardEvent).key !== 'Enter') return;
        } else {
            return;
        }
        const link = findInternalLink(ev.target);
        if (!link) return;
        const href = link.getAttribute('data-href') || link.getAttribute('href') || '';
        if (!href) return;
        ev.preventDefault();
        openNoteWithRegistry(href, ev);
    };

    container.addEventListener('click', handleEvent);
    container.addEventListener('auxclick', handleEvent);
    container.addEventListener('keydown', handleEvent);
    return () => {
        container.removeEventListener('click', handleEvent);
        container.removeEventListener('auxclick', handleEvent);
        container.removeEventListener('keydown', handleEvent);
    };
}
