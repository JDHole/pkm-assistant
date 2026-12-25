/**
 * Czerwony kafelek błędu w rozmowie i żółty o odpowiedzi uciętej przez limit (`cutOffNotice.ts`).
 * Błąd własnej wiadomości ma być na ekranie od razu, a błąd z zakładki w tle czeka, aż user na nią
 * wróci: w oknie rozmowy go nie ma, więc historia go nie narysuje.
 */
import { UiIcons } from '../../crystal-soul/index.js';
import { createTile } from '../../ui-components/index.js';
import { t } from '../../../core/i18n/index.js';
import { buildAccountTile, isSettled, sayAccountWorks } from './accountTile.js';
import type { AccountProblem } from './accountTile.js';
import { followAnswer } from './answerScroll.js';
import type { ChatTab, ChatViewLike } from './chatViewShape.js';

export interface ChatError {
    /** Odmowa ChatGPT ma własny kafelek z guzikami zamiast czerwonego. */
    account?: AccountProblem;
    titleKey: 'chat.tile.error.title' | 'chat.tile.error.stall' | 'chat.tile.cut_off';
    /** Już bezpieczny tekst, po `safeErrorText`. */
    text: string;
}

/** Szczegóły tylko dla tekstu dłuższego niż nagłówek kafelka (80 znaków, `Tile.ts`). */
function buildErrorTile(view: ChatViewLike, { titleKey, text, account }: ChatError): HTMLElement {
    if (account) return buildAccountTile(view, account);
    return createTile({
        role: 'system',
        // Ucięta odpowiedź to nie awaria: tekst jest, tylko niepełny.
        status: titleKey === 'chat.tile.cut_off' ? 'attention' : 'error',
        expanded: true,
        iconSvg: UiIcons.warning(14),
        title: t(titleKey),
        summary: text,
        details: text.length > 80 ? text : undefined,
    }).el;
}

/** @param own - błąd wiadomości usera: pokazujemy go także wtedy, gdy user jest przewinięty wysoko */
export function showErrorTile(view: ChatViewLike, error: ChatError, own: boolean, parent: HTMLElement = view.messages_container): void {
    // Odmowa potrafi przyjść (albo doczekać powrotu na zakładkę) już po nowym logowaniu.
    if (error.account && isSettled(view, error.account)) { sayAccountWorks(); return; }
    parent.appendChild(buildErrorTile(view, error));
    if (!own) return;
    followAnswer(view);
    view.scrollToBottom(false);
}

const missedErrors = new WeakMap<ChatTab, ChatError>();

export function keepErrorForTab(tab: ChatTab, error: ChatError): void {
    missedErrors.set(tab, error);
}

export function hasMissedError(tab: ChatTab): boolean {
    return missedErrors.has(tab);
}

export function showMissedError(view: ChatViewLike, tab: ChatTab): void {
    const error = missedErrors.get(tab);
    if (!error) return;
    missedErrors.delete(tab);
    showErrorTile(view, error, true);
}
