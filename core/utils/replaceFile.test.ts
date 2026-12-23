/** Zabicie procesu w dowolnym momencie podmiany pliku, na prawdziwym dysku (komputer) i na adapterze (telefon). */
import test from 'ava';
import type { ExecutionContext } from 'ava';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileChangedError, finishPendingWrites, installFileReplacement, PENDING_WRITES_DIR, removeFile, replaceFile, rereadOnChange } from './replaceFile.js';

const FILE = '.pkm-assistant/agents/mira/memory/sessions/active/mira.md';
const BACKUPS = '.pkm-assistant/backups';
const OLD = 'stara rozmowa\n'.repeat(400);
const PHONE = '00000000000000aa', LAPTOP = '00000000000000bb';
const NEW = OLD + 'nowa wiadomość: zażółć gęślą jaźń\n'.repeat(400);

/**
 * Vault na dysku. `kill(n)` = proces ginie w n-tym zapisie na dysk, a sam zapis zdążył tylko wyczyścić plik
 * albo wpisać kawałek. Po śmierci każda operacja wisi, tak jak po prawdziwym zamknięciu.
 */
function vault(t: ExecutionContext, before: string | null = OLD, { root = fs.mkdtempSync(join(tmpdir(), 'pkm-replace-')), device = PHONE as string | null } = {}) {
    t.teardown(() => fs.rmSync(root, { recursive: true, force: true }));
    const full = (path: string) => join(root, path);
    fs.mkdirSync(full(FILE.slice(0, FILE.lastIndexOf('/'))), { recursive: true });
    if (before !== null) fs.writeFileSync(full(FILE), before);
    let step = 0, killAt = 0, cut = 0, refuse: NodeJS.ErrnoException | null = null;
    let died!: () => void;
    const death = new Promise<void>(resolve => { died = resolve; });
    const steps: string[] = [];
    /** Trwający błąd operacji, np. `read target` -> `EBUSY`. */
    const faults = new Map<string, string>();
    const place = (path: string) => path.startsWith(PENDING_WRITES_DIR) ? 'journal' : path.startsWith(BACKUPS) ? 'copy' : 'target';
    const failing = (name: string) => { const code = faults.get(name); if (code) throw Object.assign(new Error(code), { code }); };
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
        read: async (path: string) => { failing(`read ${place(path)}`); return fs.readFileSync(full(path), 'utf8'); },
        write: (path: string, data: string) => act(`write ${place(path)}`, () => {
            if (faults.has(`write ${place(path)}`)) fs.writeFileSync(full(path), '');
            failing(`write ${place(path)}`);
            fs.writeFileSync(full(path), data);
        }, partly(full(path), data)),
        exists: async (path: string) => fs.existsSync(full(path)),
        stat: async (path: string) => { const stat = fs.statSync(full(path)); return { mtime: stat.mtimeMs, size: stat.size }; },
        mkdir: async (path: string) => { fs.mkdirSync(full(path), { recursive: true }); },
        remove: (path: string) => act(`remove ${place(path)}`, () => fs.unlinkSync(full(path))),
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
        try { return installFileReplacement(adapter, { mobile, device }); } finally { host.require = previous; }
    };
    return {
        adapter, install, steps, death, full, root, faults,
        kill: (at: number, bytes: number) => { step = 0; killAt = at; cut = bytes; },
        revive: () => { killAt = 0; },
        refuseRename: (code: string | null) => { refuse = code ? Object.assign(new Error(code), { code }) : null; },
        text: () => fs.readFileSync(full(FILE), 'utf8'),
        /** Pliki podmiany sprzed pół godziny, tak jak po prawdziwym restarcie. */
        age: () => { for (const name of fs.existsSync(full(PENDING_WRITES_DIR)) ? fs.readdirSync(full(PENDING_WRITES_DIR)) : []) if (name.endsWith('.tmp')) fs.utimesSync(full(`${PENDING_WRITES_DIR}/${name}`), Date.now() / 1000 - 1800, Date.now() / 1000 - 1800); },
        copies: () => fs.existsSync(full(BACKUPS)) ? fs.readdirSync(full(BACKUPS)).map(name => fs.readFileSync(full(`${BACKUPS}/${name}`), 'utf8')) : [],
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
            v.age();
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
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/pkm-${PHONE}-00000001-1.json`), JSON.stringify({ path: 'Notatka.md', content: 'cudza' }));
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/pkm-${PHONE}-00000002-1.json`), JSON.stringify({ path: '.pkm-assistant/../Notatka.md', content: 'cudza' }));
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/moje.txt`), 'x');
    await finishPendingWrites(v.adapter);
    t.is(fs.readFileSync(v.full('Notatka.md'), 'utf8'), '');
    t.deepEqual(v.leftovers(), ['moje.txt']);
});

const firstRename = async (v: ReturnType<typeof vault>) => { while (!v.steps.includes('rename')) await new Promise(resolve => setTimeout(resolve, 5)); };

/** Telefon, który zginął w środku zapisu: cel jest ucięty, a całość jest tylko w dzienniku. */
async function interrupted(t: ExecutionContext, cut = 0) {
    const v = vault(t);
    v.install(true);
    fs.mkdirSync(v.full(PENDING_WRITES_DIR), { recursive: true });
    v.kill(2, cut);
    void replaceFile(v.adapter, FILE, NEW);
    await v.death;
    v.revive();
    t.is(v.text(), NEW.slice(0, cut));
    return v;
}

test('Z-01: dziennika nie sprząta Syncthing, a inne urządzenie ani go nie kończy, ani nie kasuje', async t => {
    const phone = await interrupted(t);
    const names = phone.leftovers();
    t.is(names.length, 1);
    t.notRegex(names[0], /^(?:~syncthing~|\.syncthing\.)/);

    const laptop = vault(t, null, { root: phone.root, device: LAPTOP });
    laptop.install(false);
    await finishPendingWrites(laptop.adapter);
    t.is(laptop.text(), '');
    t.deepEqual(laptop.leftovers(), names);

    await finishPendingWrites(phone.adapter);
    t.is(phone.text(), NEW);
    t.deepEqual(phone.leftovers(), []);
});

test('Z-01: klucze z ustawień nie trafiają do dziennika, a zabity zapis ustawień wraca z ich kopii', async t => {
    const settings = '.pkm-assistant/settings.json', key = 'sk-wymyslony-klucz';
    const before = JSON.stringify({ pkmAssistant: { language: 'pl' } }), after = JSON.stringify({ pkmAssistant: { language: 'pl', key } });
    for (const mobile of [true, false]) for (const cut of [0, 9]) for (let at = 1; at <= 2; at++) {
        const v = vault(t);
        v.install(mobile);
        if (!mobile) v.refuseRename('EXDEV');
        fs.writeFileSync(v.full(settings), before);
        fs.writeFileSync(v.full('.pkm-assistant/settings.last-good.json'), before);
        v.kill(at + (mobile ? 0 : 2), cut);
        void replaceFile(v.adapter, settings, after);
        await v.death;
        for (const name of v.leftovers()) t.false(name.endsWith('.json'), `${name} niesie klucze`);
        v.revive();
        await finishPendingWrites(v.adapter);
        t.is(fs.readFileSync(v.full(settings), 'utf8'), at === 1 ? before : after);
    }
});

test('Z-02: chwilowy błąd odczytu przy starcie zostawia dziennik do następnego startu', async t => {
    for (const fault of ['read target', 'read journal']) {
        const v = await interrupted(t);
        v.faults.set(fault, 'EBUSY');
        await finishPendingWrites(v.adapter);
        t.is(v.leftovers().length, 1, fault);
        v.faults.clear();
        await finishPendingWrites(v.adapter);
        t.is(v.text(), NEW, fault);
        t.deepEqual(v.leftovers(), []);
    }
});

test('Z-03: udany zapis unieważnia dziennik starszego, nieudanego', async t => {
    const longer = '- a\n- b\n', shorter = '- a\n';
    const v = vault(t, 'przed\n');
    v.install(false);
    v.refuseRename('EXDEV');
    v.faults.set('write target', 'EBUSY');
    await t.throwsAsync(replaceFile(v.adapter, FILE, longer));
    t.is(v.leftovers().length, 1, 'cel jest wyczyszczony, więc dziennik zostaje');
    v.refuseRename(null);
    v.faults.clear();
    await replaceFile(v.adapter, FILE, longer);
    await replaceFile(v.adapter, FILE, shorter);
    t.deepEqual(v.leftovers(), []);
    await finishPendingWrites(v.adapter);
    t.is(v.text(), shorter);
});

test('Z-03: zabicie między podmianą a skasowaniem starego dziennika nie cofa nowszej treści', async t => {
    for (const mobile of [false, true]) for (let at = 1; at <= 6; at++) {
        const v = vault(t, 'przed\n');
        v.install(mobile);
        v.refuseRename('EXDEV');
        v.faults.set('write target', 'EBUSY');
        await t.throwsAsync(replaceFile(v.adapter, FILE, '- a\n- b\n'));
        v.refuseRename(null);
        v.faults.clear();
        v.steps.length = 0;
        v.kill(at, 1);
        const done = replaceFile(v.adapter, FILE, '- a\n');
        const killed = await Promise.race([v.death.then(() => true), done.then(() => false)]);
        const published = v.steps.slice(0, killed ? -1 : undefined).some(step => step === 'rename' || step === 'write target');
        v.revive();
        await finishPendingWrites(v.adapter);
        t.is(v.text(), published || v.text() === '- a\n' ? '- a\n' : '- a\n- b\n', `${mobile ? 'telefon' : 'komputer'}, krok ${at}: ${v.steps.join(', ')}`);
    }
});

test('Z-04: dziennik, który nie pasuje do pliku, zostaje obok jako kopia, a nowsza treść w pliku się nie zmienia', async t => {
    const v = await interrupted(t);
    fs.writeFileSync(v.full(FILE), 'starsza wersja odtworzona na komputerze');
    await finishPendingWrites(v.adapter);
    t.is(v.text(), 'starsza wersja odtworzona na komputerze');
    t.deepEqual(v.copies(), [NEW]);
    t.deepEqual(v.leftovers(), []);
});

test('Z-04: plik wyczyszczony albo skrócony długo po przerwanym zapisie zostaje taki, a treść jest obok', async t => {
    for (const later of ['', NEW.slice(0, 100)]) {
        const v = await interrupted(t);
        fs.writeFileSync(v.full(FILE), later);
        fs.utimesSync(v.full(FILE), Date.now() / 1000 + 3600, Date.now() / 1000 + 3600);
        await finishPendingWrites(v.adapter);
        t.is(v.text(), later);
        t.deepEqual(v.copies(), [NEW]);
    }
});

test('Z-04: nowy plik, którego zapis nie zdążył założyć, nie przepada', async t => {
    const v = vault(t, null);
    v.install(true);
    v.faults.set('write target', 'EIO');
    await t.throwsAsync(replaceFile(v.adapter, FILE, NEW));
    fs.unlinkSync(v.full(FILE));
    await finishPendingWrites(v.adapter);
    t.false(fs.existsSync(v.full(FILE)));
    t.deepEqual(v.copies(), [NEW]);
});

test('Z-04: następny zapis policzony z uciętego pliku nie kasuje pełnej treści z dziennika', async t => {
    const v = vault(t);
    v.install(true);
    v.faults.set('write target', 'EIO');
    await t.throwsAsync(replaceFile(v.adapter, FILE, NEW));
    v.faults.clear();
    await replaceFile(v.adapter, FILE, 'policzone z pustego pliku');
    t.is(v.text(), 'policzone z pustego pliku');
    t.deepEqual(v.copies(), [NEW]);
    t.deepEqual(v.leftovers(), []);
});

test('Z-04: kopii jest najwyżej 20 i żadna nie leży dłużej niż 90 dni, a cudze kopie zostają', async t => {
    const v = await interrupted(t);
    fs.mkdirSync(v.full(BACKUPS), { recursive: true });
    const day = 24 * 60 * 60 * 1000, put = (name: string) => fs.writeFileSync(v.full(`${BACKUPS}/${name}`), 'x');
    for (let i = 1; i <= 25; i++) put(`unfinished-${Date.now() - i * day}-0000000${i % 10}-x.md.bak`);
    put(`unfinished-${Date.now() - 91 * day}-00000000-x.md.bak`);
    put('session-mira-x-1000.md.bak');
    fs.writeFileSync(v.full(FILE), 'inna treść');
    await finishPendingWrites(v.adapter);
    const names = fs.readdirSync(v.full(BACKUPS));
    t.is(names.filter(name => name.startsWith('unfinished-')).length, 20);
    t.true(v.copies().includes(NEW), 'zostają najnowsze');
    t.true(names.includes('session-mira-x-1000.md.bak'));
});

test('Z-04: ustawień z kluczami nie odkładamy', async t => {
    const v = vault(t);
    v.install(true);
    fs.mkdirSync(v.full(PENDING_WRITES_DIR), { recursive: true });
    fs.writeFileSync(v.full('.pkm-assistant/settings.json'), '{"nowsze":true}');
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/~syncthing~pkm-8d0ea42e.json`), JSON.stringify({ path: '.pkm-assistant/settings.json', content: '{"key":"sk-wymyslony"}' }));
    await finishPendingWrites(v.adapter);
    t.is(fs.readFileSync(v.full('.pkm-assistant/settings.json'), 'utf8'), '{"nowsze":true}');
    t.deepEqual(v.copies(), []);
    t.deepEqual(v.leftovers(), []);
});

test('Z-05: wersja, która przyszła podczas ponawiania, zostaje, a wołacz dowiaduje się o niej', async t => {
    for (const later of ['wersja z drugiego urządzenia', null]) for (const releases of [true, false]) {
        const v = vault(t);
        v.install(false);
        v.refuseRename('EBUSY');
        const writing = t.throwsAsync(replaceFile(v.adapter, FILE, NEW), { instanceOf: FileChangedError });
        await firstRename(v);
        if (later === null) fs.unlinkSync(v.full(FILE)); else fs.writeFileSync(v.full(FILE), later);
        if (releases) v.refuseRename(null);
        await writing;
        t.is(fs.existsSync(v.full(FILE)) ? v.text() : null, later);
        t.deepEqual(v.leftovers(), []);
    }
});

test('Z-05: powtórka czyta plik od nowa, kończy się po trzech próbach i nie mnoży się w zagnieżdżeniu', async t => {
    const v = vault(t, '1');
    v.install(false);
    v.refuseRename('EBUSY');
    const writing = rereadOnChange(async () => replaceFile(v.adapter, FILE, `${await v.adapter.read(FILE)}+1`));
    await firstRename(v);
    fs.writeFileSync(v.full(FILE), '10');
    v.refuseRename(null);
    await writing;
    t.is(v.text(), '10+1');

    let runs = 0;
    await t.throwsAsync(rereadOnChange(() => rereadOnChange(async () => { runs++; throw new FileChangedError(); })), { instanceOf: FileChangedError });
    t.is(runs, 3);
    await t.throwsAsync(rereadOnChange(async () => { runs++; throw new Error('EIO'); }), { message: 'EIO' });
    t.is(runs, 4, 'błąd dysku leci od razu');
});

test('Z-07: start nie rusza świeżego pliku podmiany drugiego komputera', async t => {
    const v = vault(t);
    v.install(false);
    v.refuseRename('EBUSY');
    const writing = replaceFile(v.adapter, FILE, NEW);
    await firstRename(v);
    const other = vault(t, null, { root: v.root, device: LAPTOP });
    other.install(false);
    await finishPendingWrites(other.adapter);
    v.refuseRename(null);
    await writing;
    t.is(v.text(), NEW);

    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/~syncthing~pkm-stary.tmp`), 'x');
    v.age();
    await finishPendingWrites(other.adapter);
    t.deepEqual(v.leftovers(), []);
});

test('Z-08: usunięcie w trakcie zapisu nie wskrzesza pliku ani nie zostawia dziennika', async t => {
    for (const mobile of [false, true]) {
        const v = vault(t);
        v.install(mobile);
        const writing = replaceFile(v.adapter, FILE, NEW);
        const removing = removeFile(v.adapter, FILE);
        await Promise.all([writing, removing]);
        t.false(fs.existsSync(v.full(FILE)));

        v.refuseRename('EXDEV');
        v.faults.set('write target', 'EIO');
        await t.throwsAsync(replaceFile(v.adapter, FILE, NEW));
        v.faults.clear();
        await removeFile(v.adapter, FILE);
        await finishPendingWrites(v.adapter);
        t.false(fs.existsSync(v.full(FILE)));
        t.deepEqual(v.leftovers(), []);
        t.deepEqual(v.copies(), [], 'użytkownik usunął plik, więc treść nie zostaje w kopiach');
    }
});

test('Z-08: nieudane usunięcie zostawia dziennik, a własny sposób usunięcia oddaje wynik', async t => {
    const v = vault(t);
    v.install(true);
    v.faults.set('write target', 'EIO');
    await t.throwsAsync(replaceFile(v.adapter, FILE, NEW));
    v.faults.clear();
    await t.throwsAsync(removeFile(v.adapter, FILE, async () => { throw new Error('EPERM'); }), { message: 'EPERM' });
    t.is(v.leftovers().length, 1);
    t.is(await removeFile(v.adapter, FILE, async () => { fs.unlinkSync(v.full(FILE)); return 'kosz'; }), 'kosz');
    t.deepEqual(v.leftovers(), []);
});

test('Z-03: dziennik, którego dysk nie przyjął, nie blokuje sprzątania następnych', async t => {
    const v = vault(t);
    v.install(true);
    v.faults.set('write journal', 'ENOSPC');
    await t.throwsAsync(replaceFile(v.adapter, FILE, NEW), { message: 'ENOSPC' });
    t.is(v.text(), OLD, 'bez dziennika nikt nie rusza celu');
    v.faults.clear();
    for (const text of ['pierwsza', 'druga']) await replaceFile(v.adapter, FILE, text);
    t.is(v.text(), 'druga');
    t.deepEqual(v.leftovers(), []);
    t.deepEqual(v.copies(), []);
});

test('Z-03: dziennik skasowany przez kogoś innego nie blokuje sprzątania następnych', async t => {
    const v = vault(t);
    v.install(true);
    v.faults.set('write target', 'EIO');
    await t.throwsAsync(replaceFile(v.adapter, FILE, NEW));
    v.faults.clear();
    fs.unlinkSync(v.full(`${PENDING_WRITES_DIR}/${v.leftovers()[0]}`));
    for (const text of ['pierwsza', 'druga']) await replaceFile(v.adapter, FILE, text);
    t.deepEqual(v.leftovers(), []);
});

test('Z-04: ustawienia z dziennika testowego wydania wygrywają ze starszą kopią ustawień', async t => {
    const v = vault(t), settings = '.pkm-assistant/settings.json';
    v.install(true);
    fs.mkdirSync(v.full(PENDING_WRITES_DIR), { recursive: true });
    fs.writeFileSync(v.full(settings), '');
    fs.writeFileSync(v.full('.pkm-assistant/settings.last-good.json'), '{"wersja":"starsza"}');
    fs.writeFileSync(v.full(`${PENDING_WRITES_DIR}/~syncthing~pkm-8d0ea42e.json`), JSON.stringify({ path: settings, content: '{"wersja":"nowsza"}' }));
    await finishPendingWrites(v.adapter);
    t.is(fs.readFileSync(v.full(settings), 'utf8'), '{"wersja":"nowsza"}');
    t.deepEqual(v.leftovers(), []);
});
