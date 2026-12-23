/**
 * Rozmowy, których zakładkę user zamknął na tym urządzeniu. Zostają aktywne i czekają w profilu agenta, ale nie
 * wracają jako zakładki przy następnym otwarciu czatu.
 *
 * W pamięci lokalnej, nie w pliku sesji: drugie urządzenie ma własne zakładki, a zmiana nagłówka psułaby
 * scalanie konfliktów. Tożsamość jak w `modelChoiceStore.ts`: epoka, a dla plików bez niej ścieżka.
 */
import { log } from '../../core/utils/Logger.js';
import type { ConversationIdentity } from './modelChoiceStore.js';

interface LocalStorageApp {
    loadLocalStorage?(key: string): unknown;
    saveLocalStorage?(key: string, value: unknown): void;
}

interface ClosedTab { path: string; epoch: string | null }

export const CLOSED_TABS_STORAGE_KEY = 'pkm-assistant.closed-tabs';
/** Najstarsze wpisy wypadają; ich rozmowy wrócą wtedy jako zakładki, nic nie ginie. */
const MAX_CLOSED_TABS = 300;

function readClosed(app: LocalStorageApp | null | undefined): ClosedTab[] {
    try {
        const raw = app?.loadLocalStorage?.(CLOSED_TABS_STORAGE_KEY);
        if (!Array.isArray(raw)) return [];
        return raw.flatMap((item: unknown): ClosedTab[] => item && typeof item === 'object' && 'path' in item && typeof item.path === 'string'
            ? [{ path: item.path, epoch: 'epoch' in item && typeof item.epoch === 'string' ? item.epoch : null }] : []);
    } catch {
        return [];
    }
}

function writeClosed(app: LocalStorageApp | null | undefined, entries: ClosedTab[]): void {
    try {
        app?.saveLocalStorage?.(CLOSED_TABS_STORAGE_KEY, entries.slice(-MAX_CLOSED_TABS));
    } catch {
        log.warn('Chat', 'Closed chat tab could not be remembered on this device');
    }
}

const isSame = (entry: ClosedTab, { path, epoch }: ConversationIdentity) =>
    entry.epoch && epoch ? entry.epoch === epoch : entry.path === path;

export function rememberClosedTab(app: LocalStorageApp | null | undefined, identity: ConversationIdentity): void {
    const { path } = identity;
    if (path) writeClosed(app, [...readClosed(app).filter(entry => !isSame(entry, identity)), { path, epoch: identity.epoch ?? null }]);
}

/** Rozmowa jest znowu otwarta albo jej plik zniknął z aktywnych (archiwum, kosz) i ścieżka wraca do puli nazw. */
export function forgetClosedTab(app: LocalStorageApp | null | undefined, identity: ConversationIdentity): void {
    const entries = readClosed(app);
    const left = entries.filter(entry => !isSame(entry, identity) && entry.path !== identity.path);
    if (left.length !== entries.length) writeClosed(app, left);
}

export function isClosedTab(app: LocalStorageApp | null | undefined, identity: ConversationIdentity): boolean {
    return readClosed(app).some(entry => isSame(entry, identity));
}
