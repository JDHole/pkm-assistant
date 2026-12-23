/** Dysk w pamięci z podmianą plików jak na komputerze. Umie wstawić cudzą zmianę dokładnie wtedy, gdy zapis czeka na plik. */
import { installFileReplacement } from '../utils/replaceFile.js';

const missing = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });

export function changingDisk(files: Map<string, string> = new Map<string, string>()) {
    const times = new Map<string, number>(), dirs = new Set<string>(), inPlace: string[] = [];
    let clock = Date.now(), intrusion: { path: (path: string) => boolean; times: number; change: (text: string | undefined, path: string) => string } | null = null;
    const put = (path: string, text: string) => { files.set(path, text); times.set(path, ++clock); };
    const get = (path: string) => { const text = files.get(path); if (text === undefined) throw missing(path); return text; };
    const drop = (path: string) => { if (!files.delete(path)) throw missing(path); };
    const inside = (path: string) => (item: string) => item.startsWith(`${path}/`) && !item.slice(path.length + 1).includes('/');
    const adapter = {
        exists: async (path: string) => files.has(path) || dirs.has(path) || [...files.keys()].some(file => file.startsWith(`${path}/`)),
        read: async (path: string) => get(path),
        write: async (path: string, text: string) => { inPlace.push(path); put(path, text); },
        append: async (path: string, text: string) => put(path, (files.get(path) ?? '') + text),
        remove: async (path: string) => drop(path),
        stat: async (path: string) => files.has(path) ? { type: 'file', mtime: times.get(path) ?? 0, size: Buffer.byteLength(get(path)) } : null,
        mkdir: async (path: string) => { dirs.add(path); },
        rmdir: async (path: string) => {
            for (const file of [...files.keys()]) if (file.startsWith(`${path}/`)) files.delete(file);
            for (const dir of [...dirs]) if (dir === path || dir.startsWith(`${path}/`)) dirs.delete(dir);
        },
        list: async (path: string) => ({ files: [...files.keys()].filter(inside(path)), folders: [...dirs].filter(inside(path)) }),
        getFullPath: (path: string) => path,
    };
    const promises = {
        open: async (path: string) => ({
            writeFile: async (text: string) => put(path, text), chmod: async () => {}, sync: async () => {}, close: async () => {},
        }),
        mkdir: async (path: string) => { dirs.add(path); },
        realpath: async (path: string) => path,
        stat: async (path: string) => ({ mode: 0o644, size: Buffer.byteLength(get(path)), mtimeMs: times.get(path) ?? 0 }),
        unlink: async (path: string) => drop(path),
        rename: async (from: string, to: string) => {
            if (intrusion && intrusion.times > 0 && intrusion.path(to)) {
                intrusion.times--;
                put(to, intrusion.change(files.get(to), to));
                throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
            }
            put(to, get(from));
            files.delete(from);
        },
    };
    const host = window as unknown as { require?: unknown };
    const previous = host.require;
    host.require = (id: string) => id === 'fs' ? { promises } : undefined;
    try { installFileReplacement(adapter, { mobile: false, device: '00000000000000aa' }); } finally { host.require = previous; }
    return {
        files, adapter,
        /** Pliki zapisane drogą, która najpierw je czyści. */
        inPlace,
        /** Podczas najbliższych `times` podmian pasującego pliku ktoś inny zapisuje w nim swoją wersję. */
        intrude(path: string | ((path: string) => boolean), change: (text: string | undefined, path: string) => string, count = 1) {
            intrusion = { path: typeof path === 'string' ? item => item === path : path, change, times: count };
        },
    };
}
