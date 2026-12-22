/**
 * @module replaceFile
 * Podmiana CAŁEGO pliku tak, żeby zabity w środku proces zostawił całą poprzednią albo całą nową treść.
 *
 * `adapter.write` i `adapter.process` Obsidiana najpierw czyszczą plik, a dopiero potem piszą, więc przerwany
 * zapis zostawia 0 bajtów. `adapter.rename` odmawia, gdy cel istnieje. Stąd dwie drogi:
 *  - komputer: pełna treść w pliku obok, `fsync`, systemowe `rename` na cel (jeden krok),
 *  - telefon oraz komputer, na którym `rename` się nie udał (plik trzyma inny program): pełna treść w dzienniku,
 *    zwykły zapis celu, skasowanie dziennika. Przerwany zapis kończy `finishPendingWrites` przy starcie.
 *
 * Drogę wybiera composition root (`installFileReplacement`). Adapter bez niej (testy, harness) pisze zwyczajnie.
 * Tylko dla plików w folderze z kropką: zapis omija indeks Obsidiana.
 */
import { hostWindow } from './hostWindow.js';
import { log } from './Logger.js';

export const PENDING_WRITES_DIR = '.pkm-assistant/pending-writes';
/** Syncthing pomija nazwy z tym początkiem i sam kasuje takie pliki po dobie. Git: `VAULT_GITIGNORE_ENTRIES`. */
const TEMP_PREFIX = '~syncthing~pkm-';
const SCOPE = 'ReplaceFile';
/** Na Windowsie antywirus albo synchronizator potrafi trzymać plik przez chwilę. */
const RENAME_DELAYS_MS = [20, 60, 150, 350];

export interface WriteAdapter {
    write(path: string, data: string): Promise<unknown>;
}

interface ReplacementAdapter extends WriteAdapter {
    read(path: string): Promise<string>;
    mkdir(path: string): Promise<unknown>;
    remove(path: string): Promise<unknown>;
    list(path: string): Promise<{ files?: string[] } | null>;
}

/** Wymagany wycinek `fs.promises` (`require('fs')` na komputerze). */
export interface ReplacementFileSystem {
    open(path: string, flags: string): Promise<{
        writeFile(data: string, encoding: 'utf8'): Promise<unknown>;
        chmod(mode: number): Promise<unknown>;
        sync(): Promise<unknown>;
        close(): Promise<unknown>;
    }>;
    mkdir(path: string, options: { recursive: true }): Promise<unknown>;
    realpath(path: string): Promise<string>;
    stat(path: string): Promise<{ mode: number }>;
    rename(from: string, to: string): Promise<unknown>;
    unlink(path: string): Promise<unknown>;
}

type Replace = (path: string, content: string) => Promise<void>;

const replacements = new WeakMap<object, Replace>();

/** Zapisuje całą treść pliku. Rzuca, gdy się nie udało. */
export async function replaceFile(adapter: WriteAdapter, path: string, content: string): Promise<void> {
    const replace = replacements.get(adapter);
    if (replace) await replace(path, content);
    else await adapter.write(path, content);
}

const codeOf = (error: unknown): unknown => typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;

function journalPath(path: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193) >>> 0;
    return `${PENDING_WRITES_DIR}/${TEMP_PREFIX}${hash.toString(16).padStart(8, '0')}.json`;
}

function journalReplacement(adapter: ReplacementAdapter): Replace {
    return async (path, content) => {
        const journal = journalPath(path);
        const entry = JSON.stringify({ path, content });
        try {
            await adapter.write(journal, entry);
        } catch {
            await adapter.mkdir(PENDING_WRITES_DIR);
            await adapter.write(journal, entry);
        }
        // Gdy ten zapis się nie uda, dziennik zostaje: cel może być już wyczyszczony.
        await adapter.write(path, content);
        try { await adapter.remove(journal); }
        catch (error) { log.warn(SCOPE, 'Journal left behind', error); }
    };
}

function desktopReplacement(fs: ReplacementFileSystem, fullPath: (path: string) => string, fallback: Replace): Replace {
    const stage = async (temporary: string, content: string, mode: number | undefined) => {
        const file = await fs.open(temporary, 'wx');
        try {
            if (mode !== undefined) await file.chmod(mode).catch(() => {});
            await file.writeFile(content, 'utf8');
            await file.sync();
        } finally { await file.close(); }
    };
    const publish = async (temporary: string, target: string) => {
        for (const delay of [...RENAME_DELAYS_MS, null]) {
            try {
                await fs.rename(temporary, target);
                return;
            } catch (error) {
                if (delay === null || !['EPERM', 'EACCES', 'EBUSY'].includes(String(codeOf(error)))) throw error;
                await new Promise<void>(resolve => { hostWindow.setTimeout(resolve, delay); });
            }
        }
    };
    return async (path, content) => {
        // `rename` na dowiązanie zastąpiłby samo dowiązanie, więc celem jest plik, na który wskazuje.
        const target = await fs.realpath(fullPath(path)).catch(() => fullPath(path));
        const mode = await fs.stat(target).then(stat => stat.mode & 0o777, () => undefined);
        const temporary = fullPath(`${PENDING_WRITES_DIR}/${TEMP_PREFIX}${hostWindow.crypto.randomUUID()}.tmp`);
        try {
            try {
                await stage(temporary, content, mode);
            } catch (error) {
                if (codeOf(error) !== 'ENOENT') throw error;
                await fs.mkdir(fullPath(PENDING_WRITES_DIR), { recursive: true });
                await stage(temporary, content, mode);
            }
        } catch (error) {
            await fs.unlink(temporary).catch(() => {});
            throw error;
        }
        try {
            await publish(temporary, target);
        } catch (error) {
            await fs.unlink(temporary).catch(() => {});
            // Brak folderu celu to błąd wołacza, a nie zajęty plik.
            if (codeOf(error) === 'ENOENT') throw error;
            log.warn(SCOPE, `Rename refused, writing through the journal: ${path}`, error);
            await fallback(path, content);
        }
    };
}

/** Kolejne zapisy tej samej ścieżki idą po kolei, tak jak w kolejce adaptera. */
function inOrder(replace: Replace): Replace {
    const lanes = new Map<string, Promise<void>>();
    return (path, content) => {
        const run = (lanes.get(path) ?? Promise.resolve()).then(() => replace(path, content));
        const settled = run.catch(() => {});
        lanes.set(path, settled);
        void settled.then(() => { if (lanes.get(path) === settled) lanes.delete(path); });
        return run;
    };
}

/** @returns wybrana droga; `plain` = adapter nie ma wymaganych metod i pisze zwyczajnie */
export function installFileReplacement(adapter: unknown, options: { mobile: boolean }): 'rename' | 'journal' | 'plain' {
    if (!isReplacementAdapter(adapter)) return 'plain';
    const journal = journalReplacement(adapter);
    const fs = options.mobile ? null : desktopFileSystem();
    const { getFullPath } = adapter;
    if (fs && typeof getFullPath === 'function') {
        replacements.set(adapter, inOrder(desktopReplacement(fs, path => String(getFullPath.call(adapter, path)), journal)));
        return 'rename';
    }
    replacements.set(adapter, inOrder(journal));
    return 'journal';
}

function isReplacementAdapter(value: unknown): value is ReplacementAdapter & { getFullPath?: (path: string) => unknown } {
    return typeof value === 'object' && value !== null
        && ['read', 'write', 'mkdir', 'remove', 'list'].every(name => typeof Reflect.get(value, name) === 'function');
}

function desktopFileSystem(): ReplacementFileSystem | null {
    const fs = (hostWindow as typeof hostWindow & { require?: (id: string) => unknown }).require?.('fs');
    const promises: unknown = typeof fs === 'object' && fs !== null && 'promises' in fs ? fs.promises : null;
    if (typeof promises !== 'object' || promises === null
        || ['open', 'mkdir', 'realpath', 'stat', 'rename', 'unlink'].some(name => typeof Reflect.get(promises, name) !== 'function')) return null;
    return promises as ReplacementFileSystem; // Metody sprawdzone wyżej.
}

/** Czy to ucięty zapis tej treści: pusty plik, same zera albo jej początek. */
function isCutShort(current: string, content: string): boolean {
    const seen = current.replace(/[\0�]+$/, '');
    return current !== content && content.startsWith(seen);
}

/**
 * Kończy zapisy przerwane zamknięciem i sprząta po nich. Wołać przy starcie, zanim ktokolwiek czyta ustawienia
 * i rozmowy. Plik, który jest cały (stary, nowy albo zmieniony od tamtej pory), zostaje nietknięty.
 */
export async function finishPendingWrites(adapter: unknown): Promise<void> {
    if (!isReplacementAdapter(adapter)) return;
    let files: string[];
    try { files = (await adapter.list(PENDING_WRITES_DIR))?.files ?? []; }
    catch { return; /* Nie ma folderu, więc nic nie zostało. */ }
    for (const file of files) {
        if (!(file.split('/').pop() ?? '').startsWith(TEMP_PREFIX)) continue;
        try {
            if (file.endsWith('.json')) await finishJournal(adapter, file);
            await adapter.remove(file);
        } catch (error) {
            log.warn(SCOPE, `Interrupted write could not be finished: ${file}`, error);
        }
    }
}

async function finishJournal(adapter: ReplacementAdapter, journal: string): Promise<void> {
    let entry: unknown;
    // Ucięty dziennik nie jest poprawnym JSON-em, a celu nikt wtedy jeszcze nie ruszył.
    try { entry = JSON.parse(await adapter.read(journal)); } catch { return; }
    if (typeof entry !== 'object' || entry === null || !('path' in entry) || typeof entry.path !== 'string'
        || !('content' in entry) || typeof entry.content !== 'string') return;
    const { path, content } = entry;
    if (!path.startsWith('.pkm-assistant/') || path.split('/').includes('..')) return;
    let current: string;
    // Zapis nigdy nie kasuje celu, więc brak pliku znaczy, że zniknął już po nim (archiwum, kosz).
    try { current = await adapter.read(path); } catch { return; }
    if (!isCutShort(current, content)) return;
    await adapter.write(path, content);
    log.warn(SCOPE, `Finished a write interrupted by closing: ${path}`);
}
