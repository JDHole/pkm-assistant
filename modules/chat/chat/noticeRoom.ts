/**
 * Dymki Obsidiana wychodzą w prawym górnym rogu okna i przez kilka sekund zasłaniały zakładki,
 * „Nowy chat" i menu rozmowy. Gdy pasek czatu leży w tym rogu, dymki zaczynają się pod nim.
 */
import { docOf } from '../../../core/index.js';

const CLASS = 'pkm-notices-below-chat';
const TOP = '--pkm-notice-top';
/** Najszerszy dymek Obsidiana z marginesem. */
const NOTICE_WIDTH = 340;

export function makeNoticeRoom(root: HTMLElement, bar: HTMLElement): () => void {
    const doc = docOf(root), win = doc.defaultView;
    if (!win || typeof ResizeObserver === 'undefined') return () => {};
    let moved = false;
    const release = () => {
        if (!moved) return;
        moved = false;
        doc.body.classList.remove(CLASS);
        doc.body.style.removeProperty(TOP);
    };
    const update = () => {
        const rect = bar.getBoundingClientRect();
        const inCorner = rect.width > 0 && rect.right > win.innerWidth - NOTICE_WIDTH && rect.top < win.innerHeight / 3;
        if (!inCorner) return release();
        moved = true;
        doc.body.classList.add(CLASS);
        doc.body.style.setProperty(TOP, `${Math.round(rect.bottom)}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(root);
    observer.observe(bar);
    win.addEventListener('resize', update);
    return () => {
        observer.disconnect();
        win.removeEventListener('resize', update);
        release();
    };
}
