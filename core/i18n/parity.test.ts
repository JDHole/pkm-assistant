/**
 * Parity PL ↔ EN.
 *
 * Reguła repo: każdy string UI idzie przez `t('...')`, a klucz istnieje w OBU plikach.
 * Brak klucza nie wybucha — `t()` zwraca sam klucz, więc user widzi „backstage.foo" zamiast
 * tekstu. Cichy błąd = najgorszy rodzaj; ten test robi z niego głośny.
 */
import test from 'ava';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pl } from './pl.js';
import { en } from './en.js';

test('i18n: PL i EN mają dokładnie ten sam zestaw kluczy', t => {
    const plKeys = new Set(Object.keys(pl));
    const enKeys = new Set(Object.keys(en));

    const missingInEn = [...plKeys].filter(k => !enKeys.has(k));
    const missingInPl = [...enKeys].filter(k => !plKeys.has(k));

    t.deepEqual(missingInEn, [], 'klucze obecne w pl.js, brakujące w en.js');
    t.deepEqual(missingInPl, [], 'klucze obecne w en.js, brakujące w pl.js');
    t.is(plKeys.size, enKeys.size);
});

test('i18n: żadna wartość nie jest pusta ani nie jest własnym kluczem', t => {
    // Asercja tylko po to, żeby TS nie zrobił z pary `[słownik, nazwa]` unii — kształt
    // tablicy jest tu literalny i niezmienny.
    for (const [dict, name] of [[pl, 'pl'], [en, 'en']] as [Record<string, string>, string][]) {
        for (const [key, value] of Object.entries(dict)) {
            t.is(typeof value, 'string', `${name}: ${key} nie jest stringiem`);
            t.not(value.trim(), '', `${name}: ${key} jest puste`);
            t.not(value, key, `${name}: ${key} to placeholder (wartość = klucz)`);
        }
    }
});

test('i18n: placeholdery {{...}} zgadzają się między PL i EN', t => {
    const placeholders = (value: string): Set<string> =>
        new Set([...String(value).matchAll(/\{\{(\w+)\}\}/g)].map(m => m[1]));
    const mismatched = [];

    for (const key of Object.keys(pl)) {
        if (!(key in en)) continue;
        const a = placeholders(pl[key]);
        const b = placeholders(en[key]);
        if (a.size !== b.size || [...a].some(p => !b.has(p))) {
            mismatched.push(`${key}: pl={${[...a].join(',')}} en={${[...b].join(',')}}`);
        }
    }

    t.deepEqual(mismatched, [], 'te klucze mają rozjechane placeholdery — interpolacja zgubi dane');
});

// ─── Klucz użyty w kodzie, którego NIE MA w ŻADNYM słowniku ───
//
// Parytet pl↔en przepuszcza literówkę i klucz wymyślony od zera: brak w OBU plikach
// jest „zgodny". `KomunikatorManager` wołał tak czterech kluczy (`komunikator.*`),
// więc user dostawał w `Notice` napis „komunikator.invalid_recipient", a model ten sam
// napis w polu `error` narzędzia `kom_send`/`kom_read`. Ten test skanuje ŹRÓDŁA.

// Zasięg obejmuje całe drzewo źródłowe pluginu, nie jeden katalog — wąski skan łapie
// tylko literówki w jednym module, a klucze mieszkające gdzie indziej świecą gołym
// kluczem bez żadnego strażnika. Charakteryzacja mechanizmu + pin stanu repo:
// `core/i18n/parity_repo.test.ts` (ten sam regex, ten sam zestaw katalogów).

/** Katalogi ze źródłami pluginu skanowane pod kątem literałów `t('...')` i `tm('...')`. */
const SCANNED_DIRS = ['modules', 'core', 'src', 'utils', 'config'];

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Wszystkie `t('klucz')` / `tm('klucz')` z pliku. Klucze składane w locie (szablony, zmienne) są poza zasięgiem. */
function literalKeysIn(source: string): string[] {
    return [...source.matchAll(/\btm?\(\s*(['"])([^'"\n]+)\1/g)].map(match => match[2]);
}

/** Prefiks sklejanego klucza w locie (np. `t('tool.' + name)`, kończy się kropką) — nie da się go rozstrzygnąć statycznie. */
function isComposedPrefix(key: string): boolean {
    return key.endsWith('.');
}

/** Rekurencyjnie zbiera pliki `.ts` z katalogu — pomija testy, deklaracje typów i śmieci builda/zależności. */
function collectSourceFiles(absolute: string): string[] {
    const files: string[] = [];
    for (const entry of readdirSync(absolute)) {
        if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) continue;
        const full = join(absolute, entry);
        if (statSync(full).isDirectory()) { files.push(...collectSourceFiles(full)); continue; }
        if (!entry.endsWith('.ts') || entry.endsWith('.test.ts') || entry.endsWith('.d.ts')) continue;
        files.push(full);
    }
    return files;
}

test('i18n: skaner widzi zarówno t(\'...\') jak i tm(\'...\')', t => {
    t.deepEqual(
        literalKeysIn(`t('a.b'); tm("c.d", { x: 1 }); foo_tm('ignored.one'); get('ignored.two');`),
        ['a.b', 'c.d'],
    );
});

test('i18n: każdy klucz t(\'...\') i tm(\'...\') użyty w kodzie modułów istnieje w pl i en', t => {
    const missing: string[] = [];
    let scannedFiles = 0;
    let scannedKeys = 0;

    for (const dir of SCANNED_DIRS) {
        let files: string[];
        try {
            files = collectSourceFiles(join(REPO_ROOT, dir));
        } catch {
            continue; // katalog nieobecny w tym drzewie — nie wybuchaj, po prostu pomiń
        }
        for (const file of files) {
            scannedFiles++;
            const source = readFileSync(file, 'utf8');
            for (const key of literalKeysIn(source)) {
                if (isComposedPrefix(key)) continue;
                scannedKeys++;
                const inPl = key in pl;
                const inEn = key in en;
                if (!inPl || !inEn) {
                    const relative = file.slice(REPO_ROOT.length + 1).replace(/\\/g, '/');
                    missing.push(`${relative}: ${key} (pl: ${inPl ? 'jest' : 'BRAK'}, en: ${inEn ? 'jest' : 'BRAK'})`);
                }
            }
        }
    }

    t.true(scannedFiles > 0, 'skan nie znalazł ani jednego pliku źródłowego — zła ścieżka?');
    t.true(scannedKeys > 0, 'skan nie znalazł ani jednego wywołania t() — zły regex?');
    t.deepEqual([...new Set(missing)], [], 'te klucze wyjdą do usera i do modelu jako GOŁY KLUCZ');
});

// ── Etykieta przełącznika mówi to, co przełącznik robi ────
// Wiersz popovera Uprawnień gasi WYŁĄCZNIE `create_folder` (`PERMISSION_SWITCH_TOOLS`
// w `modules/agents/toolAxis.ts`). Pliki agent zakłada przez `write {mode:'create'}`,
// czyli wierszem „Edycja notatek" - napis „Tworzenie plików" obiecywał blokadę, której
// ten przełącznik nie daje.
test('i18n: `chat.popover.create_files` opisuje FOLDERY, nie pliki', t => {
    t.regex(pl['chat.popover.create_files'], /folder/i, 'pl: etykieta ma mówić o folderach');
    t.notRegex(pl['chat.popover.create_files'], /plik/i, 'pl: etykieta nie może obiecywać plików');
    t.regex(en['chat.popover.create_files'], /folder/i, 'en: etykieta ma mówić o folderach');
    t.notRegex(en['chat.popover.create_files'], /file/i, 'en: etykieta nie może obiecywać plików');

    // Kontrola: klucz `perm.create_files` (etykieta uprawnienia obejmującego vault.create +
    // create_folder + artifact.create) - tam „pliki" są PRAWDĄ i etykieta zostaje bez zmian.
    // Klucz żyje w i18n dla tej kontroli i etykiet uprawnień - nie kasować.
    t.regex(pl['perm.create_files'], /plik/i);
});

// ── `prompt.dt.rule.mem_proactive` nazywa sekcję "Na teraz"/"Right now" WŁAŚCIWYM
// nagłówkiem swojego języka (`modules/memory/brainSections.ts`, NA_TERAZ_HEADINGS) ────────
// EN wersja mówiła modelowi „Na teraz" (nagłówek PLIKU PL) mimo domyślnego EN brain.md
// niosącego „Right now" — recenzja niezależna, punkt 13.
test('i18n: prompt.dt.rule.mem_proactive nazywa sekcję "Na teraz"/"Right now" po SWOJEMU, nie po sąsiedzku', t => {
    t.true(pl['prompt.dt.rule.mem_proactive'].includes('„Na teraz"'), 'pl: musi nazwać sekcję PL nagłówkiem');
    t.false(pl['prompt.dt.rule.mem_proactive'].includes('Right now'), 'pl: nie ma prawa przeciekać angielski nagłówek');

    t.true(en['prompt.dt.rule.mem_proactive'].includes('Right now'), 'en: musi nazwać sekcję EN nagłówkiem ("Right now"), nie polskim "Na teraz"');
    t.false(en['prompt.dt.rule.mem_proactive'].includes('Na teraz'), 'en: stary bug - EN proza wołała sekcję po polsku');
});

test('zgody mają te same nazwy w czacie, w profilu agenta i w Ustawieniach', t => {
    for (const dictionary of [pl, en] as Record<string, string>[]) for (const mode of ['yolo', 'edge', 'all']) {
        t.is(dictionary[`autonomy.${mode}`], dictionary[`chat.consent.mode.${mode}`]);
    }
});

test('okna i ustawienia mówią o pamięci i rozmowie, nie o plikach i żargonie', t => {
    for (const dictionary of [pl, en] as Record<string, string>[]) for (const [key, text] of Object.entries(dictionary)) {
        if (!/^(modal|profile|settings|chat\.(menu|context|token_viewer|consolid|trigger_popup)|memory\.consolidation|tools)/.test(key)) continue;
        t.notRegex(text, /brain(\.md|\/)|\btranscript(?!ion)|\bLayer \d|\bWarstwa \d|na krawędzi|at the edge|slash commands/i, key);
    }
});
