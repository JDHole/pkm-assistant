/**
 * Rozmowy, których plik jest pusty i nie ma z czego go odtworzyć. Plik zostaje na dysku nietknięty,
 * a użytkownik dowiaduje się o nim raz na tym urządzeniu, nie przy każdym starcie.
 */
import { log } from '../../core/utils/Logger.js';

interface LocalStorageApp {
    loadLocalStorage?(key: string): unknown;
    saveLocalStorage?(key: string, value: unknown): void;
}

export const EMPTY_SESSIONS_STORAGE_KEY = 'pkm-assistant.empty-sessions';
/** Najstarsze wpisy wypadają; o takim pliku komunikat przyjdzie jeszcze raz. */
const MAX_REPORTED = 300;

/** Ścieżki, o których użytkownik jeszcze nie wie. Od tej chwili uchodzą za zgłoszone. */
export function takeUnreportedEmptySessions(app: LocalStorageApp | null | undefined, paths: readonly string[]): string[] {
    let reported: string[] = [];
    try {
        const raw = app?.loadLocalStorage?.(EMPTY_SESSIONS_STORAGE_KEY);
        if (Array.isArray(raw)) reported = raw.filter((path): path is string => typeof path === 'string');
    } catch { /* Bez pamięci urządzenia lepiej powiedzieć drugi raz niż wcale. */ }
    const fresh = paths.filter(path => !reported.includes(path));
    if (fresh.length) {
        try { app?.saveLocalStorage?.(EMPTY_SESSIONS_STORAGE_KEY, [...reported, ...fresh].slice(-MAX_REPORTED)); }
        catch { log.warn('Chat', 'Reported empty conversations could not be remembered on this device'); }
    }
    return fresh;
}
