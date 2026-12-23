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
import { SETTINGS_BACKUPS_DIR, SETTINGS_LAST_GOOD_PATH, SETTINGS_PATH } from '../runtime/contracts.js';
import { t } from '../i18n/index.js';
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
/** Treść, której nie wolno było wpisać do pliku: czas, ścieżka celu, nazwa. */
const COPY_NAME = /^unfinished-(\d+)-([0-9a-f]{8})-.+\.bak$/;
const MAX_COPIES = 20;
const MAX_COPY_AGE_MS = 90 * 24 * 60 * 60 * 1000;
/** Tyle najwyżej trwa jeden zapis. Cel zmieniony później ktoś zmienił naprawdę, a starszego pliku podmiany nikt już nie używa. */
const SAME_WRITE_MS = 10 * 60 * 1000;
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
    exists?(path: string): Promise<boolean>;
    stat?(path: string): Promise<{ mtime?: number } | null>;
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
    stat(path: string): Promise<{ mode: number; mtimeMs: number; size: number }>;
    rename(from: string, to: string): Promise<unknown>;
    unlink(path: string): Promise<unknown>;
}

type Replace = (path: string, content: string) => Promise<void>;

/** Plik zmienił się między przygotowaniem a podmianą. Nic nie nadpisano, więc wołacz ma go przeczytać od nowa. */
export class FileChangedError extends Error {
    /** Próby się skończyły (`rereadOnChange`), więc zewnętrzna pętla nie zaczyna ich od początku. */
    final = false;
    constructor() {
        super(t('generic.file_changed'));
        this.name = 'FileChangedError';
    }
}

/**
 * Powtórz odczyt i zapis, gdy plik zmienił się w ich trakcie. `run` MUSI za każdym razem czytać plik od nowa: powtórka
 * samego zapisu nadpisałaby cudzą zmianę. Tylko cudza zmiana daje powtórkę, a prób jest najwyżej trzy.
 *
 * @param run - dostaje `true` w ostatniej próbie
 */
export async function rereadOnChange<T>(run: (last: boolean) => Promise<T>): Promise<T> {
    for (let left = 2; ; left--) {
        try { return await run(left === 0); }
        catch (error) {
            if (!(error instanceof FileChangedError) || error.final) throw error;
            if (left === 0) {
                error.final = true;
                throw error;
            }
        }
    }
}

const replacements = new WeakMap<object, { replace: Replace; journals: Journals; device: string; lane: Lane }>();

/** Zapisuje całą treść pliku. Rzuca, gdy się nie udało. */
export async function replaceFile(adapter: WriteAdapter, path: string, content: string): Promise<void> {
    const installed = replacements.get(adapter);
    if (installed) await installed.replace(path, content);
    else await adapter.write(path, content);
}

/**
 * Usuwa plik po zapisach, które już na niego czekają: usunięcie obok kolejki wyprzedza podmianę, a ta odtwarza plik.
 * Znika też dziennik, więc usuniętej treści nie przywróci start.
 *
 * @param remove - inny sposób usunięcia (kosz); jego błąd zostawia dziennik. Nie może sam zapisywać tego pliku
 */
export async function removeFile(adapter: { remove?(path: string): Promise<unknown> }, path: string): Promise<void>;
export async function removeFile<T>(adapter: object, path: string, remove: () => Promise<T>): Promise<T>;
export async function removeFile(adapter: { remove?(path: string): Promise<unknown> }, path: string, remove = async (): Promise<unknown> => adapter.remove?.(path)): Promise<unknown> {
    const installed = replacements.get(adapter);
    if (!installed) return remove();
    return installed.lane(path, async () => {
        const result = await remove();
        await installed.journals.forget(path);
        return result;
    });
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

interface JournalEntry { path: string; content: string; at?: number }

function parseEntry(text: string): JournalEntry | null {
    let entry: unknown;
    try { entry = JSON.parse(text); } catch { return null; }
    if (typeof entry !== 'object' || entry === null || !('path' in entry) || typeof entry.path !== 'string'
        || !('content' in entry) || typeof entry.content !== 'string') return null;
    return { path: entry.path, content: entry.content, ...('at' in entry && typeof entry.at === 'number' ? { at: entry.at } : {}) };
}

interface Journal { file: string; number: number }

/** Dzienniki tego urządzenia. */
class Journals {
    /** Dzienniki leżące na dysku, według ścieżki celu i od najstarszego. `null` = folder jeszcze nieprzeczytany. */
    private known: Map<string, Journal[]> | null = null;

    constructor(private readonly adapter: ReplacementAdapter, private readonly device: string) {}

    private async all(): Promise<Map<string, Journal[]>> {
        if (this.known) return this.known;
        const found = new Map<string, Journal[]>();
        let files: string[];
        try { files = (await this.adapter.list(PENDING_WRITES_DIR))?.files ?? []; }
        catch {
            if (await this.adapter.exists?.(PENDING_WRITES_DIR).catch(() => true)) return found; // Nie wiemy, więc następny zapis zapyta znowu.
            files = [];
        }
        for (const file of files) {
            const [, device, hash, number] = JOURNAL_NAME.exec(nameOf(file)) ?? [];
            const target = device === this.device ? hash : FIRST_JOURNAL_NAME.exec(nameOf(file))?.[1];
            if (target) found.set(target, [...found.get(target) ?? [], { file, number: Number(number ?? 0) }]);
        }
        for (const journals of found.values()) journals.sort((a, b) => a.number - b.number);
        return this.known ??= found; // Równoległy zapis innej ścieżki mógł skończyć czytanie pierwszy.
    }

    private async open(path: string, content: string): Promise<void> {
        const known = await this.all(), hash = hashOf(path), left = known.get(hash) ?? [];
        // Obok, nie w miejscu starego: przerwany zapis dziennika nie może zepsuć jedynej pełnej kopii.
        const number = (left.at(-1)?.number ?? 0) + 1;
        const file = `${PENDING_WRITES_DIR}/pkm-${this.device}-${hash}-${number}.json`;
        const entry = JSON.stringify({ path, at: Date.now(), content } satisfies JournalEntry);
        known.set(hash, [...left, { file, number }]);
        try {
            try {
                await this.adapter.write(file, entry);
            } catch {
                await this.adapter.mkdir(PENDING_WRITES_DIR);
                await this.adapter.write(file, entry);
            }
        } catch (error) {
            await this.withdraw(hash);
            throw error;
        }
    }

    /** @returns `false` = dziennik nadal leży na dysku */
    private async erase(file: string): Promise<boolean> {
        try { await this.adapter.remove(file); }
        catch (error) {
            if (await probeFile(this.adapter, file) === 'missing') return true;
            log.warn(SCOPE, `Journal left behind: ${file}`, error);
            return false;
        }
        return true;
    }

    /** Od najstarszego i do pierwszego błędu: ostatni na dysku musi zostać najnowszy, bo to z niego naprawia start. */
    private async drop(hash: string): Promise<void> {
        const known = await this.all(), left = [...known.get(hash) ?? []];
        while (left.length && await this.erase(left[0].file)) left.shift();
        if (left.length) known.set(hash, left); else known.delete(hash);
    }

    private async newestEntry(journals: readonly Journal[]): Promise<JournalEntry | null> {
        // Ucięty dziennik nie jest poprawnym JSON-em, a celu nikt wtedy jeszcze nie ruszył. Liczy się poprzedni.
        for (const { file } of [...journals].reverse()) {
            const entry = parseEntry(await this.adapter.read(file));
            if (entry) return entry;
        }
        return null;
    }

    /** Wołacz policzył nową treść z niecałego pliku, więc pełna z dziennika mogła do niej nie wejść. */
    private async keepUnapplied(path: string, content: string): Promise<void> {
        const left = (await this.all()).get(hashOf(path));
        if (!left) return;
        let entry: JournalEntry | null, current: string;
        try {
            entry = await this.newestEntry(left);
            current = await this.adapter.read(path);
        } catch { return; }
        if (entry && entry.content !== content && isCutShort(current, entry.content)) await this.setAside(entry);
    }

    /** Ustawień nie odkładamy: niosą klucze, a mają własne kopie. */
    private async setAside({ path, content, at = Date.now() }: JournalEntry): Promise<void> {
        if (CARRIES_KEYS.test(path)) return;
        const copy = `${SETTINGS_BACKUPS_DIR}/unfinished-${at}-${hashOf(path)}-${nameOf(path)}.bak`;
        try { await this.adapter.write(copy, content); }
        catch {
            await this.adapter.mkdir(SETTINGS_BACKUPS_DIR);
            await this.adapter.write(copy, content);
        }
        if (await this.adapter.read(copy) !== content) throw new Error(`Copy could not be verified: ${copy}`);
        log.warn(SCOPE, `File changed after an interrupted write, unsaved content kept in ${copy}: ${path}`);
    }

    private async removeOldCopies(): Promise<void> {
        try {
            const copies = ((await this.adapter.list(SETTINGS_BACKUPS_DIR))?.files ?? []).flatMap(file => {
                const at = COPY_NAME.exec(nameOf(file))?.[1];
                return at ? [{ file, at: Number(at) }] : [];
            }).sort((a, b) => b.at - a.at);
            for (const [index, { file, at }] of copies.entries()) {
                if (index >= MAX_COPIES || Date.now() - at > MAX_COPY_AGE_MS) await this.adapter.remove(file);
            }
        } catch { /* Bez folderu nie ma czego sprzątać, a resztę weźmie następny start. */ }
    }

    /** Zapis z pełną kopią obok na czas, w którym cel jest niecały. Gdy się nie uda, kopia zostaje: cel może być pusty. */
    private async protect(path: string, content: string, write: () => Promise<unknown>): Promise<void> {
        await this.keepUnapplied(path, content);
        await this.open(path, content);
        try { await write(); }
        catch (error) {
            if (error instanceof FileChangedError) await this.withdraw(hashOf(path));
            throw error;
        }
        await this.drop(hashOf(path));
    }

    /** Zapis z ostatniego dziennika nie ruszył celu. Starsze dzienniki rozstrzygnie następny zapis albo start. */
    private async withdraw(hash: string): Promise<void> {
        const known = await this.all(), left = [...known.get(hash) ?? []], last = left.pop();
        if (!last || !await this.erase(last.file)) return;
        if (left.length) known.set(hash, left); else known.delete(hash);
    }

    /**
     * Podmiana jednym krokiem nie potrzebuje dziennika, chyba że leży tu dziennik wcześniejszego, nieudanego zapisu:
     * start wziąłby go za nowszą treść. Do jego skasowania najnowsza treść też musi być w dzienniku.
     */
    async supersede(path: string, content: string, write: () => Promise<unknown>): Promise<void> {
        const stale = (await this.all()).has(hashOf(path));
        if (stale && mayBeJournaled(path)) return this.protect(path, content, write);
        await write();
        if (stale) await this.drop(hashOf(path));
    }

    /** @param unchanged - rzuca, gdy cel zmienił się od początku zapisu */
    async replace(path: string, content: string, unchanged?: () => Promise<void>): Promise<void> {
        const write = async () => {
            await unchanged?.();
            await this.adapter.write(path, content);
        };
        if (mayBeJournaled(path)) return this.protect(path, content, write);
        await this.supersede(path, content, async () => {
            // Kopia, która i tak powstaje przy starcie i też niesie klucze: git ją pomija, a `finish` umie z niej wrócić.
            if (path === SETTINGS_PATH) {
                await unchanged?.();
                await this.adapter.write(SETTINGS_LAST_GOOD_PATH, content);
            }
            await write();
        });
    }

    async forget(path: string): Promise<void> {
        if ((await this.all()).has(hashOf(path))) await this.drop(hashOf(path));
    }

    async finish(): Promise<void> {
        this.known = null;
        for (const [hash, journals] of [...await this.all()]) {
            try {
                if (await this.finishOne(journals)) await this.drop(hash);
            } catch (error) {
                log.warn(SCOPE, `Interrupted write could not be finished: ${journals.map(({ file }) => file).join(', ')}`, error);
            }
        }
        // Po dziennikach: te z testowych wydań 2.6 bywają nowsze niż kopia ustawień.
        await this.finishSettings();
        await this.removeTemporary();
        await this.removeOldCopies();
    }

    private async removeTemporary(): Promise<void> {
        let files: string[];
        try { files = (await this.adapter.list(PENDING_WRITES_DIR))?.files ?? []; }
        catch { return; /* Nie ma folderu, więc nic nie zostało. */ }
        for (const file of files) {
            if (!nameOf(file).startsWith(TEMP_PREFIX) || !file.endsWith('.tmp')) continue;
            // Na wspólnym dysku drugi komputer może właśnie podmieniać plik. Bez daty nie wiemy, więc zostawiamy.
            const mtime = await this.adapter.stat?.(file).then(stat => stat?.mtime, () => undefined);
            if (mtime === undefined || Date.now() - mtime < SAME_WRITE_MS) continue;
            await this.adapter.remove(file).catch((error: unknown) => { log.warn(SCOPE, `Temporary file left behind: ${file}`, error); });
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
    private async finishOne(journals: readonly Journal[]): Promise<boolean> {
        const entry = await this.newestEntry(journals);
        if (!entry || !entry.path.startsWith('.pkm-assistant/') || entry.path.split('/').includes('..')) return true;
        const { path, content } = entry;
        let current: string | null;
        try { current = await this.adapter.read(path); }
        catch (error) {
            // Pliku nie ma, bo zniknął po zapisie albo zapis nie zdążył go założyć. Nie wskrzeszamy go, treść zostaje obok.
            if (await probeFile(this.adapter, path) !== 'missing') throw error;
            current = null;
        }
        if (current === content) return true;
        if (current === null || !isCutShort(current, content) || await this.changedLater(entry)) {
            await this.setAside(entry);
            return true;
        }
        await this.adapter.write(path, content);
        if (await this.adapter.read(path) !== content) return false;
        log.warn(SCOPE, `Finished a write interrupted by closing: ${path}`);
        return true;
    }

    private async changedLater({ path, at }: JournalEntry): Promise<boolean> {
        const mtime = await this.adapter.stat?.(path).then(stat => stat?.mtime, () => undefined);
        return at !== undefined && mtime !== undefined && mtime > at + SAME_WRITE_MS;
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
    const publish = async (temporary: string, target: string, unchanged: () => Promise<void>) => {
        for (const delay of [...RENAME_DELAYS_MS, null]) {
            try {
                await unchanged();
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
        const state = () => fs.stat(target).catch((error: unknown) => { if (codeOf(error) === 'ENOENT') return null; throw error; });
        const before = await state().catch(() => undefined);
        const mode = before ? before.mode & 0o777 : undefined;
        // Kto trzyma plik, ten często właśnie wstawia nowszą wersję (Syncthing).
        const unchanged = async () => {
            if (before === undefined) return;
            const now = await state();
            if (now?.mtimeMs !== before?.mtimeMs || now?.size !== before?.size) throw new FileChangedError();
        };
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
            await journals.supersede(path, content, () => publish(temporary, target, unchanged));
        } catch (error) {
            await fs.unlink(temporary).catch(() => {});
            // Brak folderu celu to błąd wołacza, a nie zajęty plik.
            if (codeOf(error) === 'ENOENT' || error instanceof FileChangedError) throw error;
            log.warn(SCOPE, `Rename refused, writing in place: ${path}`, error);
            await journals.replace(path, content, unchanged);
        }
    };
}

type Lane = <T>(path: string, run: () => Promise<T>) => Promise<T>;

/** Kolejne zapisy i usunięcia tej samej ścieżki idą po kolei, tak jak w kolejce adaptera. */
function inOrder(): Lane {
    const lanes = new Map<string, Promise<void>>();
    return (path, start) => {
        const run = (lanes.get(path) ?? Promise.resolve()).then(start);
        const settled = run.then(() => {}, () => {});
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
    const device = options.device ?? 'local';
    const journals = new Journals(adapter, device);
    const fs = options.mobile ? null : desktopFileSystem();
    const { getFullPath } = adapter;
    const atomic = fs && typeof getFullPath === 'function'
        ? desktopReplacement(fs, path => String(getFullPath.call(adapter, path)), journals) : null;
    const write: Replace = atomic ?? ((path, content) => journals.replace(path, content)), lane = inOrder();
    replacements.set(adapter, { replace: (path, content) => lane(path, () => write(path, content)), journals, device, lane });
    return atomic ? 'rename' : 'journal';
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

/** Czas treści odłożonej dla tej ścieżki, gdy `file` to taka kopia. */
export function unfinishedCopyTime(file: string, path: string): number | null {
    const [, at, hash] = COPY_NAME.exec(nameOf(file)) ?? [];
    return hash === hashOf(path) ? Number(at) : null;
}

/** Kiedy inne urządzenie zaczęło zapis tego pliku, którego nie skończyło. Jego dziennik ma pełną treść, ale kończy go tylko ono. */
export async function writeStartedElsewhere(adapter: Pick<ReplacementAdapter, 'read' | 'list'>, path: string): Promise<number | null> {
    let started: number | null = null;
    try {
        for (const file of (await adapter.list(PENDING_WRITES_DIR))?.files ?? []) {
            const [, device, hash] = JOURNAL_NAME.exec(nameOf(file)) ?? [];
            if (hash !== hashOf(path) || device === replacements.get(adapter)?.device) continue;
            const entry = parseEntry(await adapter.read(file));
            if (entry?.path === path && entry.at !== undefined) started = Math.max(started ?? 0, entry.at);
        }
    } catch { /* Bez folderu albo odczytu nic nie wiemy. */ }
    return started;
}
