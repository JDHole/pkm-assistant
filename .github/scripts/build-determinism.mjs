// Powtarzalność builda wydania: dwa buildy tych samych źródeł muszą dać bajt w bajt te same
// `dist/main.js`, `dist/manifest.json` i `dist/styles.css`.
//
// Po co: katalog wtyczek Obsidiana buduje wtyczkę sam ze źródeł (czysty klon, `npm ci`, pierwszy
// istniejący skrypt z `build` / `build:plugin` / `compile`) i porównuje wynik z assetem wydania.
// Nie wiadomo, czy jego kopia ma `.git`, pod jaką ścieżką leży ani o której buduje, więc ten
// skrypt zmienia naraz wszystko, od czego bundle NIE MA PRAWA zależeć:
//
//   kopia A: `<tmp>/a/pkm-assistant`, z repozytorium gita (`git init` + commit), TZ=UTC, LANG=C;
//   kopia B: `<tmp>/b/inna ścieżka/głębiej/pkm`, BEZ `.git`, z obcym `.env`, TZ=Pacific/Kiritimati
//            (UTC+14), inny LANG, build po odstępie (domyślnie 3 s).
//
// Każda kopia dostaje źródła z drzewa roboczego (pliki śledzone + nieśledzone nieignorowane,
// czyli dokładnie to, co trafiłoby do commita), własne `npm ci` z lockfile i `npm run build`,
// jak u skanera katalogu. `DESTINATION_VAULTS` jest wymuszone puste: żadnego deployu.
//
// Drugie porównanie: `dist/main.js`, `dist/manifest.json` i `dist/styles.css` Z CHECKOUTU (te
// pliki publikuje wydanie, więc to one muszą być tym, co skaner zbuduje sam) kontra wynik czystej
// kopii A. Łapie rzecz, której porównanie A z B nie złapie: coś obecnego tylko w checkoucie
// (nieśledzony/ignorowany plik, stary `dist/`, `.env`, `node_modules` inne niż z lockfile) wpływa
// na bundle. Wymaga `dist/` z checkoutu, czyli uruchomionego wcześniej `npm run build`.
//
// Użycie (lokalnie i w CI):
//   node .github/scripts/build-determinism.mjs [--odstep <sekundy>] [--zostaw] [--wymagaj-dist]
//     kod 0: trzy pliki identyczne między kopiami A i B oraz (gdy jest `dist/`) z checkoutem
//            (sumy sha256 na wyjściu);
//     kod 1: różnica (z pierwszym różniącym się bajtem i kontekstem) albo błąd kroku.
//   Bez `dist/` w checkoucie porównanie z nim jest POMINIĘTE (komunikat na wyjściu, kod bez zmian);
//   `--wymagaj-dist` (używa go CI) zamienia to pominięcie w błąd, żeby bramka nie znikła po cichu.
//   Lokalnie: `npm run build && npm run build:determinism`.
//   Katalog roboczy: `os.tmpdir()` (zmienna TMPDIR). `--zostaw` nie sprząta kopii po biegu.
//
// Rozszerzenie `.mjs` jest celowe: skaner katalogu Obsidiana pomija `*.mjs` przy lincie.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ARTIFACTS = ['main.js', 'manifest.json', 'styles.css'];
/** Nigdy nie kopiujemy: zależności (każda kopia robi własne `npm ci`), wyniki buildu, git, sekrety. */
const NEVER_COPY = new Set(['node_modules', 'dist', '.git', '.harness-ci', '.env']);

function arg(name, fallback) {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

/** Pliki źródeł względem ROOT: z gita, gdy jest; bez gita przegląd katalogu z listą wykluczeń. */
function sourceFiles() {
    try {
        const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        return [...new Set(out.split('\0').filter(Boolean))]
            .filter(rel => !NEVER_COPY.has(rel.split('/')[0]) && fs.existsSync(path.join(ROOT, rel)));
    } catch {
        const files = [];
        const walk = dir => {
            for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
                const rel = dir ? `${dir}/${entry.name}` : entry.name;
                if (NEVER_COPY.has(entry.name)) continue;
                if (entry.isDirectory()) walk(rel);
                else if (entry.isFile()) files.push(rel);
            }
        };
        walk('');
        return files;
    }
}

function copySources(files, target) {
    for (const rel of files) {
        const to = path.join(target, rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(path.join(ROOT, rel), to);
    }
}

/** Środowisko kopii: bez zmiennych deployu i bez npm_* rodzica (`npm run` przekazuje własne). */
// Git nie szuka repozytorium powyżej katalogu biegu: kopia B leżąca pod drzewem roboczym
// (np. TMPDIR wewnątrz repo) inaczej znalazłaby nadrzędny `.git` i przestałaby być „bez gita".
let CEILING = '';

function childEnv(extra) {
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (key.startsWith('DESTINATION_') || key.startsWith('npm_')) continue;
        env[key] = value;
    }
    return { ...env, DESTINATION_VAULTS: '', GIT_CEILING_DIRECTORIES: CEILING, ...extra };
}

function run(cmd, args, cwd, env) {
    // Powłoka tylko dla `npm.cmd` na Windowsie (bez niej Node odmawia startu `.cmd`). Powłoka skleja
    // argumenty bez cudzysłowów, więc git z komunikatem "kopia A" musi iść wprost.
    const viaShell = process.platform === 'win32' && cmd === 'npm';
    execFileSync(viaShell ? 'npm.cmd' : cmd, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], shell: viaShell });
}

function buildCopy(label, dir, env) {
    console.log(`\n[determinizm] ${label}: ${dir}`);
    run('npm', ['ci', '--no-audit', '--no-fund', '--prefer-offline'], dir, env);
    run('npm', ['run', 'build'], dir, env);
    const sums = {};
    for (const name of ARTIFACTS) {
        sums[name] = createHash('sha256').update(fs.readFileSync(path.join(dir, 'dist', name))).digest('hex');
    }
    return sums;
}

/** sha256 plików wydania z checkoutu (`ROOT/dist`); `null` gdy któregoś brakuje. */
function checkoutSums() {
    const sums = {};
    for (const name of ARTIFACTS) {
        const file = path.join(ROOT, 'dist', name);
        if (!fs.existsSync(file)) return { sums: null, missing: name };
        sums[name] = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    }
    return { sums, missing: null };
}

/** Pierwszy różniący się bajt z kontekstem: od razu widać, czy to znacznik, ścieżka czy kolejność. */
function firstDifference(a, b) {
    const x = fs.readFileSync(a);
    const y = fs.readFileSync(b);
    const n = Math.min(x.length, y.length);
    let i = 0;
    while (i < n && x[i] === y[i]) i++;
    const ctx = buf => JSON.stringify(buf.subarray(Math.max(0, i - 60), i + 60).toString('utf8'));
    return `rozmiary ${x.length} / ${y.length} B, pierwsza różnica na bajcie ${i}\n    A: ${ctx(x)}\n    B: ${ctx(y)}`;
}

function main() {
    const delaySeconds = Number(arg('--odstep', '3'));
    const keep = process.argv.includes('--zostaw');
    const requireDist = process.argv.includes('--wymagaj-dist');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pkm-determinizm-'));
    const dirA = path.join(base, 'a', 'pkm-assistant');
    const dirB = path.join(base, 'b', 'inna ścieżka', 'głębiej', 'pkm');
    CEILING = base;
    let ok = false;
    try {
        const files = sourceFiles();
        console.log(`[determinizm] ${files.length} plików źródeł z ${ROOT}`);
        copySources(files, dirA);
        copySources(files, dirB);

        // A: repozytorium gita z własnym commitem (inny SHA niż oryginał: znacznik nie może go czytać).
        const gitEnv = childEnv({ GIT_AUTHOR_NAME: 'determinizm', GIT_AUTHOR_EMAIL: 'determinizm@example.invalid', GIT_COMMITTER_NAME: 'determinizm', GIT_COMMITTER_EMAIL: 'determinizm@example.invalid' });
        run('git', ['init', '-q'], dirA, gitEnv);
        run('git', ['add', '-A'], dirA, gitEnv);
        run('git', ['commit', '-q', '--no-verify', '--no-gpg-sign', '-m', 'kopia A'], dirA, gitEnv);
        // B: bez gita, z obcym `.env` (nie może wpłynąć na bundle; deploy i tak wymuszony pusty).
        fs.writeFileSync(path.join(dirB, '.env'), 'PKM_DETERMINIZM_PROBA=1\nDESTINATION_CONFIG_DIR=proba\n', 'utf8');

        const sumsA = buildCopy('kopia A (git, UTC)', dirA, childEnv({ TZ: 'UTC', LANG: 'C', LC_ALL: 'C' }));
        console.log(`[determinizm] odstęp ${delaySeconds} s przed kopią B`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delaySeconds * 1000);
        const sumsB = buildCopy('kopia B (bez gita, UTC+14)', dirB, childEnv({ TZ: 'Pacific/Kiritimati', LANG: 'pl_PL.UTF-8', LC_ALL: 'pl_PL.UTF-8' }));

        console.log('\n[determinizm] sha256 artefaktów:');
        const diffs = [];
        for (const name of ARTIFACTS) {
            const same = sumsA[name] === sumsB[name];
            console.log(`  ${same ? 'OK  ' : 'RÓŻNE'} ${name}\n    A ${sumsA[name]}\n    B ${sumsB[name]}`);
            if (!same) diffs.push(`  ${name}: ${firstDifference(path.join(dirA, 'dist', name), path.join(dirB, 'dist', name))}`);
        }
        if (diffs.length > 0) {
            console.error(`\n::error::Build nie jest powtarzalny (${diffs.length}/${ARTIFACTS.length} plików różnych):\n${diffs.join('\n')}`);
            return 1;
        }
        console.log('\n[determinizm] kopie A i B: trzy artefakty identyczne bajt w bajt.');

        // Checkout vs kopia A: to, co wydanie publikuje, musi być tym, co zbuduje czysta kopia.
        const { sums: sumsC, missing } = checkoutSums();
        if (!sumsC) {
            if (requireDist) {
                console.error(`\n::error::Brak dist/${missing} w checkoucie, a podano --wymagaj-dist: porównanie z publikowanym buildem nie jest możliwe. Uruchom najpierw \`npm run build\`.`);
                return 1;
            }
            console.log(`\n[determinizm] POMINIĘTO porównanie z checkoutem: brak dist/${missing} (uruchom \`npm run build\` przed tym skryptem, żeby je wykonać).`);
        } else {
            console.log('\n[determinizm] checkout (dist/) vs kopia A:');
            const checkoutDiffs = [];
            for (const name of ARTIFACTS) {
                const same = sumsC[name] === sumsA[name];
                console.log(`  ${same ? 'OK  ' : 'RÓŻNE'} ${name}\n    checkout ${sumsC[name]}\n    kopia A  ${sumsA[name]}`);
                if (!same) checkoutDiffs.push(`  ${name}: ${firstDifference(path.join(ROOT, 'dist', name), path.join(dirA, 'dist', name))}`);
            }
            if (checkoutDiffs.length > 0) {
                console.error(`\n::error::dist/ z checkoutu różni się od czystej kopii (${checkoutDiffs.length}/${ARTIFACTS.length} plików): publikowany asset nie jest tym, co zbuduje skaner katalogu ze źródeł:\n${checkoutDiffs.join('\n')}`);
                return 1;
            }
            console.log('\n[determinizm] checkout i kopia A: trzy artefakty identyczne bajt w bajt.');
        }
        ok = true;
        console.log('\n[determinizm] OK.');
        return 0;
    } catch (err) {
        console.error(`\n::error::Sprawdzenie powtarzalności przerwane: ${err?.message ?? err}`);
        return 1;
    } finally {
        if (keep || !ok) console.log(`[determinizm] kopie zostają w ${base}`);
        else fs.rmSync(base, { recursive: true, force: true });
    }
}

process.exitCode = main();
