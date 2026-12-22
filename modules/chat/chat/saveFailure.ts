import { Notice } from 'obsidian';
import { ForeignSessionError, SessionConflictError, SessionRemovalConflictError } from '../../memory/index.js';
import { t } from '../../../core/i18n/index.js';
import { isArchiving } from '../archiveLock.js';
import type { RollingWindow } from './RollingWindow.js';

/** Rozmowy, których ostatni zapis się nie udał. Seria kończy się na pierwszym udanym zapisie. */
const failing = new WeakSet<RollingWindow>();

function failureText(error: unknown, agent: string): string {
    if (error instanceof SessionRemovalConflictError) return t('chat.session.removal_conflict');
    if (error instanceof SessionConflictError) return t('chat.session.sync_conflict');
    if (error instanceof ForeignSessionError) return t('chat.session.save_failed_foreign', { agent });
    return t('chat.session.save_failed', { agent });
}

/** Zapis leci po każdej turze i z timera, więc komunikat należy się raz na serię błędów. */
export function reportSaveFailure(window: RollingWindow, agent: string, error?: unknown): void {
    if (failing.has(window)) return;
    failing.add(window);
    new Notice(failureText(error, agent), 10000);
}

/** Udany zapis milczy i zamyka serię. */
export function endSaveFailures(window: RollingWindow): void {
    failing.delete(window);
}

export function isSaveFailing(window: RollingWindow): boolean {
    return failing.has(window);
}

/** Archiwizowana rozmowa nie przyjmuje zmian: przepadłyby razem z oknem. `true` = odmowa, user wie dlaczego. */
export function refuseWhileArchiving(window: RollingWindow): boolean {
    if (!isArchiving(window)) return false;
    new Notice(t('chat.session.archiving_wait'), 6000);
    return true;
}
