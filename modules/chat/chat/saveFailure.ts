import { Notice } from 'obsidian';
import { ForeignSessionError, SessionConflictError, SessionFileReplacedError, SessionRemovalConflictError } from '../../memory/index.js';
import { FileChangedError } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { isArchiving } from '../archiveLock.js';
import type { RollingWindow } from './RollingWindow.js';

/** Rozmowy, których ostatni zapis się nie udał. Seria kończy się na pierwszym udanym zapisie. */
const failing = new WeakSet<RollingWindow>();

/** Rozmowy, o których użytkownik już wie, że ich pliku nie da się uzupełnić. */
const toldLost = new WeakSet<RollingWindow>();

function failureText(error: unknown, agent: string): string {
    if (error instanceof SessionRemovalConflictError) return t('chat.session.removal_conflict');
    if (error instanceof SessionConflictError) return t('chat.session.sync_conflict');
    if (error instanceof ForeignSessionError) return t('chat.session.save_failed_foreign', { agent });
    if (error instanceof FileChangedError) return t('chat.session.save_failed_changed', { agent });
    return t('chat.session.save_failed', { agent });
}

/** Zapis leci po każdej turze i z timera, więc komunikat należy się raz na serię błędów. */
export function reportSaveFailure(window: RollingWindow, agent: string, error?: unknown): void {
    if (failing.has(window)) return;
    failing.add(window);
    new Notice(failureText(error, agent), 10000);
}

/**
 * Dysk działa, a pliku i tak nie da się uzupełnić o to, czego wcześniej nie przyjął. Mówimy o tym raz i wprost, także
 * w trwającej serii: jej komunikat radził tylko sprawdzić dysk.
 *
 * @param gone - pliku nie ma, więc rozmowa dostanie nowy
 */
export function reportLostFile(window: RollingWindow, agent: string, error: unknown, gone = false): void {
    const replaced = error instanceof SessionFileReplacedError;
    const final = gone || replaced || error instanceof SessionRemovalConflictError || error instanceof SessionConflictError
        || error instanceof ForeignSessionError;
    if (!final || toldLost.has(window)) return;
    toldLost.add(window);
    failing.add(window);
    const reason = replaced ? t('chat.session.file_replaced', { agent }) : failureText(error, agent);
    new Notice(gone ? t('chat.session.file_gone', { agent }) : `${reason} ${t('chat.session.file_incomplete')}`, 15000);
}

/** Udany zapis milczy i zamyka serię. */
export function endSaveFailures(window: RollingWindow): void {
    failing.delete(window);
    toldLost.delete(window);
}

export function isSaveFailing(window: RollingWindow): boolean {
    return failing.has(window);
}

/** Zapis na życzenie: w odróżnieniu od autozapisu zawsze mówi, co się stało. */
export async function saveOnRequest(view: { rollingWindow: RollingWindow; handleSaveSession(): Promise<unknown> }): Promise<void> {
    const window = view.rollingWindow;
    if (!window.messages.length) {
        new Notice(t('chat.no_sessions'));
        return;
    }
    // W trwającej serii błędów następny komunikat by się nie pokazał.
    endSaveFailures(window);
    await view.handleSaveSession();
    if (!isSaveFailing(window)) new Notice(t('chat.session.saved'));
}

/** Archiwizowana rozmowa nie przyjmuje zmian: przepadłyby razem z oknem. `true` = odmowa, user wie dlaczego. */
export function refuseWhileArchiving(window: RollingWindow): boolean {
    if (!isArchiving(window)) return false;
    new Notice(t('chat.session.archiving_wait'), 6000);
    return true;
}
