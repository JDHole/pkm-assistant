/**
 * "Ponów odpowiedź": ostatnie pytanie idzie jeszcze raz drogą kolejki, jako podmiana samego siebie.
 *
 * Stare pytanie z odpowiedzią zostają w oknie i w pliku, dopóki nowe się nie zapisze, więc po porażce nie ma czego cofać.
 * Ponowienie nie czyta pola i nigdy do niego nie wraca: w polu stoi szkic usera.
 */
import type { RollingMessage, RollingWindow } from './RollingWindow.js';

/** Jawny znacznik wysyłki, która podmienia własne pytanie. */
export function isRegeneration(meta: object): boolean {
    return '_regenerate' in meta && (meta as { _regenerate?: unknown })._regenerate === true;
}

/** Przypomnienia dla modelu (`_nudge`) mają rolę `user`, a pytaniem nie są. */
export function lastQuestion(window: RollingWindow): RollingMessage | undefined {
    return [...window.messages].reverse().find(message => message.role === 'user' && !message._nudge);
}
