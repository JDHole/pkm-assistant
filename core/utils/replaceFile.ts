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
import { SETTINGS_LAST_GOOD_PATH, SETTINGS_PATH } from '../runtime/contracts.js';
import { hostWindow } from './hostWindow.js';
import { log } from './Logger.js';
import { probeFile } from './vaultFs.js';

export const PENDING_WRITES_DIR = '.pkm-assistant/pending-writes';
/**
 * Plik obok celu na komputerze. Cel jest wtedy cały, więc nic nie szkodzi, że Syncthing pomija nazwy z tym początkiem
 * i sam kasuje je po dobie. Git: `VAULT_GITIGNORE_ENTRIES`.
 */
const TEMP_PREFIX = '~syncthing~pkm-';
/**
 * Dziennik: urządzenie, ścieżka celu, numer. Bywa jedyną pełną kopią, więc NIE może nosić nazwy, którą sprząta Syncthing.
 * Dociera przez to na inne urządzenia, ale one go pomijają, a po skończeniu przez właściciela znika też u nich.
 */
const JOURNAL_NAME = /^pkm-([0-9a-f]{16}|local)-([0-9a-f]{8})-(\d{1,9})\.json$/;
/** Dzienniki z testowych wydań 2.6. Syncthing ich nie wysyłał, więc są stąd. */
const FIRST_JOURNAL_NAME = /^~syncthing~pkm-([0-9a-f]{8})\.json$/;
/** Ustawienia i ich kopie niosą klucze API: ich treść nie może trafić do dziennika. */
const CARRIES_KEYS = /^\.pkm-assistant\/(?:backups\/)?settings\b[^/]*$/;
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

const replacements = new WeakMap<object, { replace: Replace; journals: Journals }>();

/** Zapisuje całą treść pliku. Rzuca, gdy się nie udało. */
export async function replaceFile(adapter: WriteAdapter, path: string, content: string): Promise<void> {
    const installed = replacements.get(adapter);
    if (installed) await installed.replace(path, content);
    else await adapter.write(path, content);
}

const codeOf = (error: unknown): unknown => typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
const nameOf = (path: string): string => path.split('/').pop() ?? '';

/** Reszta plików bywa cudza (`.obsidian/`): nie wiemy, co niosą, więc piszemy je zwyczajnie. */
const mayBeJournaled = (path: string): boolean => path.startsWith('.pkm-assistant/') && !path.split('/').includes('..') && !CARRIES_KEYS.test(path);

function hashOf(path: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, '0');
}

interface JournalEntry { path: string; content: string }

function parseEntry(text: string): JournalEntry | null {
    let entry: unknown;
    try { entry = JSON.parse(text); } catch { return null; }
    if (typeof entry !== 'object' || entry === null || !('path' in entry) || typeof entry.path !== 'string'
        || !('content' in entry) || typeof entry.content !== 'string') return null;
    return { path: entry.path, content: entry.content };
}

/** Dzienniki tego urządzenia. */
class Journals {
    constructor(private readonly adapter: ReplacementAdapter, private readonly device: string) {}

    private fileFor(path: string): string {
        return `${PENDING_WRITES_DIR}/pkm-${this.device}-${hashOf(path)}-1.json`;
    }

    /** Zapis z pełną kopią obok na czas, w którym cel jest niecały. */
    async replace(path: string, content: string): Promise<void> {
        if (path === SETTINGS_PATH) {
            // Kopia, która i tak powstaje przy starcie i też niesie klucze: git ją pomija, a `finish` umie z niej wrócić.
            await this.adapter.write(SETTINGS_LAST_GOOD_PATH, content);
            await this.adapter.write(path, content);
            return;
        }
        if (!mayBeJournaled(path)) {
            await this.adapter.write(path, content);
            return;
        }
        const journal = this.fileFor(path);
        const entry = JSON.stringify({ path, content } satisfies JournalEntry);
        try {
            await this.adapter.write(journal, entry);
        } catch {
            await this.adapter.mkdir(PENDING_WRITES_DIR);
            await this.adapter.write(journal, entry);
        }
        // Gdy ten zapis się nie uda, dziennik zostaje: cel może być już wyczyszczony.
        await this.adapter.write(path, content);
        try { await this.adapter.remove(journal); }
        catch (error) { log.warn(SCOPE, 'Journal left behind', error); }
    }

    async finish(): Promise<void> {
        await this.finishSettings();
        let files: string[];
        try { files = (await this.adapter.list(PENDING_WRITES_DIR))?.files ?? []; }
        catch { return; /* Nie ma folderu, więc nic nie zostało. */ }
        for (const file of files) {
            const name = nameOf(file);
            const journal = FIRST_JOURNAL_NAME.test(name) || JOURNAL_NAME.exec(name)?.[1] === this.device;
            if (!journal && !(name.startsWith(TEMP_PREFIX) && name.endsWith('.tmp'))) continue;
            try {
                if (!journal || await this.finishOne(file)) await this.adapter.remove(file);
            } catch (error) {
                log.warn(SCOPE, `Interrupted write could not be finished: ${file}`, error);
            }
        }
    }

    private async finishSettings(): Promise<void> {
        try {
            const current = await this.adapter.read(SETTINGS_PATH);
            const copy = await this.adapter.read(SETTINGS_LAST_GOOD_PATH);
            if (isCutShort(current, copy)) await this.adapter.write(SETTINGS_PATH, copy);
        } catch { /* Bez jednego z plików nie ma czego kończyć; resztę rozstrzyga `settingsArmor`. */ }
    }

    /** @returns czy dziennik spełnił swoją rolę. Błąd odczytu niczego nie dowodzi, więc rzuca i dziennik zostaje. */
    private async finishOne(journal: string): Promise<boolean> {
        const entry = parseEntry(await this.adapter.read(journal));
        // Ucięty dziennik nie jest poprawnym JSON-em, a celu nikt wtedy jeszcze nie ruszył.
        if (!entry || !entry.path.startsWith('.pkm-assistant/') || entry.path.split('/').includes('..')) return true;
        const { path, content } = entry;
        let current: string;
        try { current = await this.adapter.read(path); }
        catch (error) {
            // Zapis nigdy nie kasuje celu, więc brak pliku znaczy, że zniknął już po nim (archiwum, kosz).
            if (await probeFile(this.adapter, path) === 'missing') return true;
            throw error;
        }
        if (!isCutShort(current, content)) return true;
        await this.adapter.write(path, content);
        if (await this.adapter.read(path) !== content) return false;
        log.warn(SCOPE, `Finished a write interrupted by closing: ${path}`);
        return true;
    }
}

function desktopReplacement(fs: ReplacementFileSystem, fullPath: (path: string) => string, journals: Journals): Replace {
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
            log.warn(SCOPE, `Rename refused, writing in place: ${path}`, error);
            await journals.replace(path, content);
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

/**
 * @param options.device - identyfikator urządzenia z pamięci lokalnej; bez niego dziennik jest `local`
 * @returns wybrana droga; `plain` = adapter nie ma wymaganych metod i pisze zwyczajnie
 */
export function installFileReplacement(adapter: unknown, options: { mobile: boolean; device?: string | null }): 'rename' | 'journal' | 'plain' {
    if (!isReplacementAdapter(adapter)) return 'plain';
    const journals = new Journals(adapter, options.device ?? 'local');
    const fs = options.mobile ? null : desktopFileSystem();
    const { getFullPath } = adapter;
    if (fs && typeof getFullPath === 'function') {
        replacements.set(adapter, { replace: inOrder(desktopReplacement(fs, path => String(getFullPath.call(adapter, path)), journals)), journals });
        return 'rename';
    }
    replacements.set(adapter, { replace: inOrder((path, content) => journals.replace(path, content)), journals });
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
 * Kończy zapisy, które na TYM urządzeniu przerwało zamknięcie, i sprząta po nich. Wołać przy starcie, zanim ktokolwiek czyta
 * ustawienia i rozmowy. Plik, który jest cały (stary, nowy albo zmieniony od tamtej pory), zostaje nietknięty.
 */
export async function finishPendingWrites(adapter: unknown): Promise<void> {
    if (typeof adapter === 'object' && adapter !== null) await replacements.get(adapter)?.journals.finish();
}
