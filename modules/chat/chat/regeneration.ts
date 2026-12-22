/**
 * Ponowienie odpowiedzi na wiadomość bez podpisu człowieka (wtyczka albo rozmowa odczytana z pliku).
 *
 * Ponowienie najpierw wycina z okna pytanie razem z odpowiedzią, a potem wysyła je od nowa. Tekst człowieka po Stopie
 * wraca do pola, ale ten wrócić tam nie może, bo dostałby przywileje człowieka. Wraca więc do rozmowy.
 */
import type { RollingMessage, RollingWindow } from './RollingWindow.js';

const removed = new WeakMap<RollingWindow, { start: number; messages: RollingMessage[] }>();

/** Tylko ponowienie podaje tekst sprzed załączników osobno, także pusty (`null`). */
export function isRegeneration(meta: object): boolean {
    return 'parentConversationText' in meta;
}

/** Wołać tuż przed wycięciem. */
export function rememberRegeneration(window: RollingWindow, start: number): void {
    removed.set(window, { start, messages: window.messages.slice(start) });
}

export function forgetRegeneration(window: RollingWindow): void {
    removed.delete(window);
}

/** @returns `true` = rozmowa jest znowu cała i trzeba ją przerysować */
export function undoRegeneration(window: RollingWindow): boolean {
    const cut = removed.get(window);
    removed.delete(window);
    return !!cut && window.undoRemoval(cut.start, cut.messages);
}
