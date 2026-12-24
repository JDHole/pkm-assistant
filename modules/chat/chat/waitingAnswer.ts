/**
 * Czekanie na odpowiedź, która przyjdzie w całości (telefon). Bywa, że trwa ponad półtorej minuty, więc zamiast
 * samych kropek widać upływający czas i zdanie, że to normalne.
 */
import { Platform } from 'obsidian';
import { hostWindow } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { shouldFollowAnswer } from './answerScroll.js';
import type { ChatStreamContext, ChatViewLike } from './chatViewShape.js';

const TICK_MS = 1000;
const JUST_SENT_MS = 3000;
/** Klasa wskaźnika, który ma już zegar. */
const WHOLE_CLS = 'cs-typing--whole';

/** Trwająca tura tej zakładki, jeśli jej odpowiedź przyjdzie jednym kawałkiem. */
function wholeAnswerTurn(view: Pick<ChatViewLike, 'chatTabs' | '_streamCtxMap'>): ChatStreamContext | null {
    const tab = view.chatTabs?.find(item => item.isActive);
    if (!tab || !view._streamCtxMap) return null;
    for (const turn of view._streamCtxMap.values()) {
        if (turn.tab === tab) return !turn.abort.isAborted() && turn.chatModel?.answersAtOnce === true ? turn : null;
    }
    return null;
}

/** Własna wiadomość wysłana przed chwilą: użytkownik jest na dole rozmowy, nawet jeśli lista jeszcze się przewija. */
function justSent({ own, startedAt = 0 }: Pick<ChatStreamContext, 'own' | 'startedAt'>): boolean {
    return own === true && Date.now() - startedAt < JUST_SENT_MS;
}

export function elapsedText(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return seconds < 60 ? t('chat.waiting.seconds', { seconds }) : t('chat.waiting.minutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
}

/**
 * Wołane przy każdym pokazaniu wskaźnika: stoi on już od przygotowania tury, a model poznajemy dopiero tuż przed
 * zapytaniem. Zwykła odpowiedź na żywo niczego nie dostaje.
 */
export function showWaiting(view: ChatViewLike, indicator: HTMLElement): void {
    const turn = wholeAnswerTurn(view);
    if (!turn || indicator.classList.contains(WHOLE_CLS)) return;
    // Pytamy przed urośnięciem wskaźnika; świeżo wysłaną wiadomość lista dopiero dogania płynnym przewijaniem.
    const follows = shouldFollowAnswer(view) || justSent(turn);
    renderWaiting(indicator, turn.startedAt ?? Date.now(), view._getAgentRgb());
    if (follows) view.scrollToBottom(false);
}

/** Zegar, pasek i zdanie. Czas liczy się od początku tury, więc powrót na zakładkę go nie zeruje. */
function renderWaiting(indicator: HTMLElement, since: number, agentRgb: string): void {
    indicator.addClass(WHOLE_CLS);
    indicator.style.setProperty('--cs-agent-color-rgb', agentRgb);
    // Czytnik ekranu ma usłyszeć stan raz, a nie co sekundę.
    const clock = indicator.createSpan({ cls: 'cs-typing__time', text: elapsedText(Date.now() - since), attr: { 'aria-hidden': 'true' } });
    indicator.createDiv({ cls: 'cs-typing__bar', attr: { 'aria-hidden': 'true' } });
    indicator.createDiv({ cls: 'cs-typing__note', text: t(Platform.isPhone ? 'chat.waiting.whole_phone' : 'chat.waiting.whole') });
    const timer = hostWindow.setInterval(() => {
        // Wskaźnik znika na wiele sposobów (chunk, Stop, zakładka, zamknięcie), a każdy odpina go z dokumentu.
        if (!indicator.isConnected) hostWindow.clearInterval(timer);
        else clock.textContent = elapsedText(Date.now() - since);
    }, TICK_MS);
}
