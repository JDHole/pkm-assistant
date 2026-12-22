/**
 * Arkusze wtyczki w osobnych oknach Obsidiana. Arkusza konstruowanego w jednym dokumencie nie wolno
 * podpiąć do drugiego, więc każde okno dostaje własną kopię reguł i znaczniki z `body` okna głównego.
 */
import type { EventRef, Workspace } from 'obsidian';
import { docOf, mainWindowDoc } from '../../core/index.js';

type OwnSheet = Pick<CSSStyleSheet, 'cssRules'>;

const windows = new Map<Document, CSSStyleSheet>();
let source: () => Iterable<OwnSheet> = () => [];

/** Wołane przez `styleSheets.ts`: skąd brać arkusze. */
export function setPopoutSource(read: () => Iterable<object>): void {
    source = read as typeof source;
}

function copyBodyMarks(doc: Document): void {
    const main = mainWindowDoc()?.body;
    if (!main) return;
    doc.body.classList.toggle('pkm-skin-root', main.classList.contains('pkm-skin-root'));
    const skin = main.getAttribute('data-pkm-skin');
    if (skin) doc.body.setAttribute('data-pkm-skin', skin);
    for (let i = 0; i < main.style.length; i++) {
        const name = main.style.item(i);
        if (/^--(cs|pkm)-/.test(name)) doc.body.style.setProperty(name, main.style.getPropertyValue(name));
    }
}

function fill(doc: Document, sheet: CSSStyleSheet): void {
    sheet.replaceSync(Array.from(source(), own => Array.from(own.cssRules, rule => rule.cssText).join('\n')).join('\n'));
    copyBodyMarks(doc);
}

export function dressWindow(doc: Document): void {
    const view = doc.defaultView as (Window & typeof globalThis) | null;
    if (!view || doc === mainWindowDoc()) return;
    let sheet = windows.get(doc);
    if (!sheet) {
        sheet = new view.CSSStyleSheet();
        windows.set(doc, sheet);
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    }
    fill(doc, sheet);
}

export function undressWindow(doc: Document): void {
    const sheet = windows.get(doc);
    if (!sheet) return;
    windows.delete(doc);
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(item => item !== sheet);
}

/** Wtyczka dołożyła albo zdjęła arkusz w oknie głównym. */
export function refreshWindows(): void {
    for (const [doc, sheet] of windows) fill(doc, sheet);
}

export function undressAllWindows(): void {
    for (const doc of [...windows.keys()]) undressWindow(doc);
}

export function watchPopouts(workspace: Workspace, registerEvent: (ref: EventRef) => void): void {
    registerEvent(workspace.on('window-open', (_leaf, win) => dressWindow(win.document)));
    registerEvent(workspace.on('window-close', (_leaf, win) => undressWindow(win.document)));
    // Okna otwarte, zanim wtyczka wstała.
    workspace.onLayoutReady(() => workspace.iterateAllLeaves(leaf => dressWindow(docOf(leaf.view.containerEl))));
}
