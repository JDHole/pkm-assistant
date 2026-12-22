/** Zabicie procesu w dowolnym momencie podmiany pliku, na prawdziwym dysku (komputer) i na adapterze (telefon). */
import test from 'ava';
import type { ExecutionContext } from 'ava';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finishPendingWrites, installFileReplacement, PENDING_WRITES_DIR, replaceFile } from './replaceFile.js';

const FILE = '.pkm-assistant/agents/mira/memory/sessions/active/mira.md';
const OLD = 'stara rozmowa\n'.repeat(400);
const NEW = OLD + 'nowa wiadomość: zażółć gęślą jaźń\n'.repeat(400);

/**
 * Vault na dysku. `kill(n)` = proces ginie w n-tym zapisie na dysk, a sam zapis zdążył tylko wyczyścić plik
 * albo wpisać kawałek. Po śmierci każda operacja wisi, tak jak po prawdziwym zamknięciu.
 */
function vault(t: ExecutionContext, before: string | null = OLD) {
    const root = fs.mkdtempSync(join(tmpdir(), 'pkm-replace-'));
    t.teardown(() => fs.rmSync(root, { recursive: true, force: true }));
    const full = (path: string) => join(root, path);
    fs.mkdirSync(full(FILE.slice(0, FILE.lastIndexOf('/'))), { recursive: true });
    if (before !== null) fs.writeFileSync(full(FILE), before);
    let step = 0, killAt = 0, cut = 0, refuse: NodeJS.ErrnoException | null = null;
    let died!: () => void;
    const death = new Promise<void>(resolve => { died = resolve; });
    const steps: string[] = [];
    const act = async <T>(name: string, run: () => T, dying?: () => void): Promise<T> => {
        steps.push(name);
        if (killAt && ++step >= killAt) {
            if (step === killAt) { dying?.(); died(); }
            return new Promise<T>(() => {});
        }
        return run();
    };
    const partly = (path: string, data: string) => () => {
        try { fs.writeFileSync(path, Buffer.from(data).subarray(0, cut)); } catch { /* folder jeszcze nie powstał */ }
    };
    const adapter = {
        read: async (path: string) => fs.readFileSync(full(path), 'utf8'),
        write: (path: string, data: string) => act(`write ${path.startsWith(PENDING_WRITES_DIR) ? 'journal' : 'target'}`, () => fs.writeFileSync(full(path), data), partly(full(path), data)),
        mkdir: async (path: string) => { fs.mkdirSync(full(path), { recursive: true }); },
        remove: (path: string) => act('remove', () => fs.unlinkSync(full(path))),
        list: async (path: string) => ({ files: fs.readdirSync(full(path)).map(name => `${path}/${name}`) }),
        getFullPath: full,
    };
    const promises = {
        ...fs.promises,
        open: async (path: string, flags: string) => {
            const file = await fs.promises.open(path, flags);
            return {
                chmod: (mode: number) => file.chmod(mode), sync: () => file.sync(), close: () => file.close(),
                writeFile: (data: string) => act('stage', () => file.writeFile(data, 'utf8'), partly(path, data)),
            };
        },
        rename: (from: string, to: string) => act('rename', () => { if (refuse) throw refuse; fs.renameSync(from, to); }),
    };
    const install = (mobile: boolean) => {
        const host = window as unknown as { require?: unknown };
        const previous = host.require;
        host.require = (id: string) => id === 'fs' ? { promises } : undefined;
        try { return installFileReplacement(adapter, { mobile }); } finally { host.require = previous; }
    };
    return {
        adapter, install, steps, death, full,
        kill: (at: number, bytes: number) => { step = 0; killAt = at; cut = bytes; },
        revive: () => { killAt = 0; },
        refuseRename: (code: string | null) => { refuse = code ? Object.assign(new Error(code), { code }) : null; },
        text: () => fs.readFileSync(full(FILE), 'utf8'),
        leftovers: () => fs.existsSync(full(PENDING_WRITES_DIR)) ? fs.readdirSync(full(PENDING_WRITES_DIR)) : [],
    };
}

for (const platform of ['komputer', 'telefon', 'komputer z zajętym plikiem'] as const) {
    test(`${platform}: zabity w dowolnym kroku zapis zostawia po starcie całą starą albo całą nową treść`, async t => {
        const prepare = (v: ReturnType<typeof vault>) => {
            t.is(v.install(platform === 'telefon'), platform === 'telefon' ? 'journal' : 'rename');
            if (platform === 'komputer z zajętym plikiem') v.refuseRename('EXDEV');
        };
        const whole = vault(t);
        prepare(whole);
        await replaceFile(whole.adapter, FILE, NEW);
        t.is(whole.text(), NEW);
        t.deepEqual(whole.leftovers(), [], 'po udanym zapisie nic nie zostaje');
        t.true(whole.steps.length >= 2);

        const seen = new Set<string>();
        for (let at = 1; at <= whole.steps.length; at++) for (const cut of [0, 1, 7000, 14001]) {
            const v = vault(t);
            prepare(v);
            v.kill(at, cut);
            void replaceFile(v.adapter, FILE, NEW);
            await v.death;
            if (platform === 'komputer') t.true([OLD, NEW].includes(v.text()), 'na komputerze plik jest cały nawet bez naprawy przy starcie');
            v.revive();
            await finishPendingWrites(v.adapter);
            t.true([OLD, NEW].includes(v.text()), `krok ${whole.steps[at - 1]}, ${cut} B: ${v.text().length} B`);
            t.deepEqual(v.leftovers(), []);
            seen.add(v.text() === NEW ? 'nowa' : 'stara');
        }
        t.true(seen.has('stara'));
    });
}

test('bez zainstalowanej podmiany zwykły zapis zostawia pusty plik, więc to ona chroni', async t => {
    const v = vault(t);
    v.kill(1, 0);
    void replaceFile(v.adapter, FILE, NEW);
    await v.death;
    t.is(v.text(), '');
});

test('nowy plik powstaje, a uprawnienia i dowiązanie istniejącego zostają', async t => {
    const v = vault(t, null);
    v.install(false);
    await replaceFile(v.adapter, FILE, 'pierwsza');
    t.is(v.text(), 'pierwsza');

    const real = v.full('.pkm-assistant/prawdziwy.md');
    fs.renameSync(v.full(FILE), real);
    fs.chmodSync(real, 0o600);
    fs.symlinkSync(real, v.full(FILE));
    await replaceFile(v.adapter, FILE, 'druga');
    t.is(fs.readFileSync(real, 'utf8'), 'druga');
    t.true(fs.lstatSync(v.full(FILE)).isSymbolicLink());
    t.is(fs.statSync(real).mode & 0o777, 0o600);
});

for (const released of [true, false]) test(`inny program trzyma plik, ${released ? 'potem puszcza: wystarcza podmiana' : 'nie puszcza: zapis idzie przez dziennik'}`, async t => {
    const v = vault(t);
    v.install(false);
    v.refuseRename('EPERM');
    if (released) setTimeout(() => v.refuseRename(null), 40);
    await replaceFile(v.adapter, FILE, NEW);
    t.is(v.text(), NEW);
    t.is(v.steps.includes('write journal'), !released);
    t.deepEqual(v.leftovers(), []);
});

test('kolejne zapisy tej samej ścieżki lądują w kolejności wywołania', async t => {
    for (const mobile of [false, true]) {
        const v = vault(t);
        v.install(mobile);
        await Promise.all(['a'.repeat(50_000), 'b', 'c'].map(text => replaceFile(v.adapter, FILE, text)));
        t.is(v.text(), 'c');
    }
});

test('nieudany zapis rzuca, a stara treść zostaje', async t => {
    const v = vault(t);
    v.install(false);
    fs.rmSync(v.full(PENDING_WRITES_DIR), { recursive: true, force: true });
    fs.writeFileSync(v.full(PENDING_WRITES_DIR), 'plik zamiast folderu');
    await t.throwsAsync(replaceFile(v.adapter, FILE, NEW));
    t.is(v.text(), OLD);
});

test('start nie rusza pliku zmienionego po przerwanym zapisie ani takiego, który zniknął', async t => {
    for (const later of ['wersja z drugiego urządzenia', null]) {
        const v = vault(t);
        v.install(true);
        v.kill(2, 0);
        void replaceFile(v.adapter, FILE, NEW);
        await v.death;
        v.revive();
        if (later === null) fs.unlinkSync(v.full(FILE)); else fs.writeFileSync(v.full(FILE), later);
        await finishPendingWrites(v.adapter);
        t.is(fs.existsSync(v.full(FILE)) ? v.text() : null, later);
        t.deepEqual(v.leftovers(), []);
    }
});

test('start pomija dziennik ze ścieżką spoza folderu wtyczki i obce pliki', async t => {
    const v = vault(t);
    v.install(true);
    fs.mkdirSync(v.full(PENDING_WRITES_DIR), { recursive: true });
    fs.writeFileSync(v.full('Notatka.md'), '');
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/~syncthing~pkm-1.json`), JSON.stringify({ path: 'Notatka.md', content: 'cudza' }));
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/~syncthing~pkm-2.json`), JSON.stringify({ path: '.pkm-assistant/../Notatka.md', content: 'cudza' }));
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/moje.txt`), 'x');
    await finishPendingWrites(v.adapter);
    t.is(fs.readFileSync(v.full('Notatka.md'), 'utf8'), '');
    t.deepEqual(v.leftovers(), ['moje.txt']);
});
