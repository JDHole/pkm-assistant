/**
 * Strażnik strukturalny `esbuild.js` / `release.mjs` / `package.json` / CI — wzorem
 * `docs_kontrakt.test.ts`.
 *
 * DLACZEGO ten plik istnieje: bez niego `esbuild.js` nie miałby ani jednego testu
 * jednostkowego, bramki CI mogłyby rozjechać się z krokami `RELEASE_PROCESS.md` bez
 * żadnego strażnika, a liczba komend w dokumentacji mogłaby przestać zgadzać się
 * z `package.json`.
 *
 * Testy tego pliku czytają `esbuild.js`/`release.mjs` jako TEKST (nie import) i celowo
 * działają NIEZALEŻNIE od tego, czy ciało jest realne czy stubem — bo strażniki tego pliku
 * pilnują KSZTAŁTU ŹRÓDŁA (literał `external`, rozszerzenia importów, brak zakazanego słownictwa),
 * nie zachowania w runtime. To zamierzone: struktura jest częścią kontraktu od pierwszego
 * commita, treść przybywa później.
 */
import test from 'ava';
import ts from 'typescript';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { forbiddenVocabulary } from './core/forbiddenVocabulary.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const esbuildSource = read('esbuild.js');
const releaseSource = read('release.mjs');

/** Wzorzec, którym DWA niezależne testy w `core/` czytają listę `external` z esbuild.js. */
const ESBUILD_EXTERNAL_REGEX = /external:\s*\[([\s\S]*?)\]/;

function electronReferences(source: string): number {
    const file = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
    let count = 0;
    const visit = (node: ts.Node): void => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === 'electron') count++;
        if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteral(node.moduleReference.expression) && node.moduleReference.expression.text === 'electron') count++;
        if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'electron') count++;
        ts.forEachChild(node, visit);
    };
    visit(file);
    return count;
}

test('electron scanner ignores text and counts AST consumers', t => {
    t.is(electronReferences("// require('electron')\n/* import x from 'electron' */"), 0);
    t.is(electronReferences(`const text = "require('electron')"`), 0);
    t.is(electronReferences("import {\n x\n} from 'electron'"), 1);
    t.is(electronReferences(`import('electron'); require("electron")`), 2);
    t.is(electronReferences("import x = require('electron')"), 1);
});

// ── Electron w external tylko z jedynym konsumentem portu zrzutu ─────────────────────

test('external zawiera electron wtedy i tylko wtedy, gdy używa go port zrzutu', t => {
    const match = ESBUILD_EXTERNAL_REGEX.exec(esbuildSource);
    t.truthy(match, 'esbuild.js nie ma bloku external: [...] jako literal - dwa strażniki w core/ oślepną');

    const list = [...(match ? match[1] : '').matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]);
    t.true(list.includes('obsidian'), 'lista external musi zawierac "obsidian"');
    const consumers: string[] = [];
    const scan = (dir: string) => {
        for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) scan(path);
            else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
                for (let i = 0; i < electronReferences(read(path)); i++) consumers.push(path);
            }
        }
    };
    scan('src'); scan('modules');
    t.true(consumers.length === 0 || (consumers.length === 1 && consumers[0] === 'src/main.ts'), 'electron może mieć tylko jednego konsumenta: port zrzutu w src/main.ts');
    t.is(list.includes('electron'), consumers.length === 1, 'electron musi być w external dokładnie wtedy, gdy istnieje jego konsument');
});

// ── Strażnik `new Function` (Ajv) w bundlu — esbuild.js musi go mieć, uruchomiony PRZED deployem ──

test('esbuild.js ma strażnik zero-new-Function w bundlu, wołany przed kopiowaniem/deployem', t => {
    t.true(
        esbuildSource.includes('function assertNoAjvNewFunction'),
        'esbuild.js nie ma funkcji strażnika assertNoAjvNewFunction - build mógłby po cichu wrócić do Ajv/new Function w bundlu bez żadnego błędu',
    );
    t.true(
        esbuildSource.includes('ajvProviderShimPlugin'),
        'esbuild.js nie ma aliasu ajvProviderShimPlugin - bez niego SDK i tak statycznie importuje i konstruuje AjvJsonSchemaValidator jako fallback, więc ajv trafia do bundla mimo opcji jsonSchemaValidator',
    );

    // Strażnik ma liczyć dosłowne "new Function" w tekście gotowego bundla.
    t.regex(esbuildSource, /match\(\/new Function\/g\)/, 'strażnik ma szukać dosłownego "new Function" w bundlu (regex /new Function/g)');

    // `onEnd` wywołuje strażnik PRZED copyStaticArtifacts/deployToVaults, w tej samej funkcji -
    // rzucony wyjątek ma zablokować kopiowanie i deploy zepsutego builda, nie tylko go zalogować.
    const onEndBlock = esbuildSource.split(/build\.onEnd\(result => \{/)[1]?.split(/\n\s*\}\);/)[0] ?? '';
    t.true(onEndBlock.length > 0, 'nie znaleziono ciała build.onEnd(...) w esbuild.js - kształt strażnika się zmienił, popraw ten test');
    const guardIdx = onEndBlock.indexOf('assertNoAjvNewFunction');
    const copyIdx = onEndBlock.indexOf('copyStaticArtifacts');
    const deployIdx = onEndBlock.indexOf('deployToVaults');
    t.true(guardIdx >= 0 && copyIdx >= 0 && deployIdx >= 0, 'onEnd nie woła wszystkich trzech: strażnika, copyStaticArtifacts, deployToVaults');
    t.true(guardIdx < copyIdx && guardIdx < deployIdx, 'strażnik new-Function musi być wołany PRZED copyStaticArtifacts i deployToVaults w onEnd - inaczej zepsuty build mógłby zdążyć się wdrożyć do vaultów zanim strażnik go złapie');
});

// ── Helpery importowane z rozszerzeniem .ts (jedyny wyjatek od reguly, ze specifiery importow koncza sie na .js) ─────────────────────

test('esbuild.js i release.mjs importuja lokalne helpery z rozszerzeniem .ts', t => {
    const localSpecifierRe = /from\s+['"](\.\/[^'"]+)['"]/g;

    for (const [label, source] of [['esbuild.js', esbuildSource], ['release.mjs', releaseSource]] as const) {
        const specifiers = [...source.matchAll(localSpecifierRe)].map(m => m[1]);
        t.true(specifiers.length > 0, `${label} nie ma ani jednego lokalnego importu do sprawdzenia`);
        for (const specifier of specifiers) {
            t.false(specifier.endsWith('.js'), `${label}: specyfier "${specifier}" konczy sie na .js - Node nie przepisuje rozszerzen, plik na dysku to .ts (ERR_MODULE_NOT_FOUND)`);
            t.true(specifier.endsWith('.ts'), `${label}: specyfier "${specifier}" powinien konczyc sie na .ts`);
        }
    }
});

// ── Dokladnie 10 znanych komend w package.json.scripts ────────────────────────────────
//
// Komendy `harness:*` nie mieszkaja tutaj: harness zyje w osobnym repo
// (https://github.com/JDHole/pkm-assistant-harness), bo walidator katalogu lintuje CALE repo,
// a harness nie jest czescia pluginu. Bramka harnessu nie znikla — jedzie w CI z tamtego repo
// (patrz test nizej).

const PACKAGE_SCRIPT_NAMES = [
    'build', 'dev', 'release', 'test', 'typecheck', 'lint', 'lint:obsidian',
    'lint:css', 'audit', 'build:determinism',
] as const;

test('package.json.scripts to dokladnie 10 znanych komend', t => {
    const pkg = JSON.parse(read('package.json')) as { scripts?: Record<string, string> };
    const actual = Object.keys(pkg.scripts ?? {}).sort();

    t.deepEqual(actual, [...PACKAGE_SCRIPT_NAMES].sort());
});

// ── Bramki pluginu w CI i w wydaniu w tej samej kolejnosci co RELEASE_PROCESS ─────────
//
// audit, lint:css i build:determinism doszly w 2.5.1 po przegladzie katalogu Obsidiana
// ("Review: Caution"): podatne zaleznosci, CSS z uwagami i build niezgodny z assetem wydania.

const GATE_COMMANDS = [
    'npm run audit',
    'npm test',
    'npm run typecheck',
    'npm run lint',
    'npm run lint:obsidian',
    'npm run lint:css',
    'npm run build',
    'npm run build:determinism',
] as const;

/** Repo harnessu — bramka `selftest`/`scenarios` jedzie stamtad, nie z package.json pluginu. */
const HARNESS_REPO = 'JDHole/pkm-assistant-harness';

test('bramki pluginu w CI i w wydaniu w tej samej kolejnosci co RELEASE_PROCESS', t => {
    const releaseProcess = read('RELEASE_PROCESS.md');

    // Workflow: wyciagamy kazda linie `run: npm ...` w kolejnosci wystapienia.
    for (const plik of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
        const runs = [...read(plik).matchAll(/run:\s*(npm\s+(?:test|run\s+[a-z:_-]+))/g)].map(m => m[1].trim());
        const gates = runs.filter(cmd => (GATE_COMMANDS as readonly string[]).includes(cmd));
        t.deepEqual(gates, [...GATE_COMMANDS], `${plik} nie ma bramek pluginu w oczekiwanej kolejnosci`);
    }

    // RELEASE_PROCESS.md Krok 3: blok kodu z tymi samymi komendami.
    const step3 = releaseProcess.split(/## Krok 3/)[1]?.split(/## Krok 4/)[0] ?? '';
    for (const gate of GATE_COMMANDS) {
        t.true(step3.includes(gate), `RELEASE_PROCESS.md Krok 3 nie wymienia "${gate}"`);
    }
});

// ── Bramka harnessu jedzie z osobnego repo ──────────────────────────────────────────

test('CI klonuje repo harnessu i puszcza jego bramki na tym checkoutcie', t => {
    for (const plik of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
        const src = read(plik);
        t.true(src.includes(HARNESS_REPO), `${plik} nie klonuje ${HARNESS_REPO} — bramka harnessu zniknela bez sladu`);
        t.true(src.includes('npm run selftest'), `${plik} nie uruchamia selftestu harnessu`);
        t.true(src.includes('npm run scenarios'), `${plik} nie uruchamia scenariuszy harnessu`);
        t.true(src.includes('PKM_ASSISTANT_ROOT'), `${plik} nie wskazuje harnessowi tego checkoutu pluginu`);
    }
    t.true(read('RELEASE_PROCESS.md').includes(HARNESS_REPO), 'RELEASE_PROCESS.md nie mowi, skad wziac harness');
});

// ── Wydanie: przypiety harness i niezmienne opublikowane pliki ───────────────────────

test('wydanie bierze harness z przypietego commita i nie nadpisuje opublikowanych plikow', t => {
    const release = read('.github/workflows/release.yml');
    const sha = read('.github/harness-sha').trim();
    t.regex(sha, /^[0-9a-f]{40}$/, '.github/harness-sha nie jest pelnym SHA commita harnessu');
    t.true(release.includes('.github/harness-sha'), 'release.yml nie czyta przypietego SHA harnessu');
    t.regex(release, /repository:\s*JDHole\/pkm-assistant-harness\s*\n\s*ref:\s*\$\{\{\s*steps\.harness\.outputs\.sha\s*\}\}\s*\n/, 'checkout harnessu w release.yml nie bierze przypietego SHA');
    t.false(release.includes('--clobber'), 'release.yml nadpisuje pliki opublikowanego wydania');
    t.is([...release.matchAll(/node \.github\/scripts\/release-state\.mjs "\$TAG"(?! --po-publikacji)/g)].length, 2, 'stan wydania nie jest sprawdzany na starcie i przed publikacja jednym skryptem');
    t.true(release.includes('node .github/scripts/release-state.mjs "$TAG" --po-publikacji --porownaj dist'), 'workflow nie sprawdza po publikacji, ze wydanie ma komplet plikow z tego buildu');
    t.true(release.includes('node .github/scripts/release-state.mjs "$TAG" --porownaj dist)'), 'przed dograniem plikow workflow nie porownuje wgranych plikow z tym buildem');
    t.false(/gh release upload/.test(release), 'dogrywanie plikow idzie po tagu (moze trafic w draft) zamiast pod id wydania');
    t.true(read('RELEASE_PROCESS.md').includes('.github/harness-sha'), 'RELEASE_PROCESS.md nie mowi, jak przypiac harness');
});

// ── Zero zakazanego słownictwa w skryptach builda/release'u ──────────────────────────────────

/**
 * Ta sama lista, którą trzyma bramka „grep zero" — wspólna, żeby dwie kopie nie rozjechały się
 * po pierwszej zmianie. Wzorzec zapisany jest w `core/forbiddenVocabulary.ts` tak, żeby zakazane
 * słowa nie występowały w tekście ŻADNEGO pliku repo (ten test też jest przez bramkę skanowany).
 */
const FORBIDDEN_NAME_RE = forbiddenVocabulary();

test('zero zakazanego słownictwa w skryptach builda i release\'u', t => {
    const filesToCheck = [
        'esbuild.js',
        'release.mjs',
        'utils/releaseNotes.ts',
        'utils/banner.ts',
        'utils/buildManifest.ts',
        'utils/releasePrep.ts',
        'modules/shell/ReleaseNotesView.ts',
    ];

    for (const file of filesToCheck) {
        const source = read(file);
        t.notRegex(source, FORBIDDEN_NAME_RE, `${file} zawiera zakazane slownictwo`);
    }
});

// ── versions.json ma wpis dla manifest.version rowny minAppVersion ────────────

test('versions.json ma wpis dla manifest.version rowny minAppVersion', t => {
    const manifest = JSON.parse(read('manifest.json')) as { version: string; minAppVersion: string };
    const versions = JSON.parse(read('versions.json')) as Record<string, string>;
    const pkg = JSON.parse(read('package.json')) as { version: string };

    t.is(pkg.version, manifest.version, 'package.json.version i manifest.json.version musza sie zgadzac');
    t.true(Object.prototype.hasOwnProperty.call(versions, manifest.version), `versions.json nie ma wpisu dla ${manifest.version}`);
    t.is(versions[manifest.version], manifest.minAppVersion);
});

// ── Kazdy wpis versions.json ma plik releases/X.Y.Z.md ALBO jest na liscie historycznej ──

/** Notatki sprzed wprowadzenia systemu notatek wydania — swiadomie bez pliku, bez fabrykowania. */
const HISTORICAL_VERSIONS_WITHOUT_NOTES = new Set(['1.1.1', '1.2.1', '2.0.0-rc.1', '2.0.0']);

test('kazdy wpis versions.json ma plik releases/X.Y.Z.md albo jest na liscie historycznej', t => {
    const versions = JSON.parse(read('versions.json')) as Record<string, string>;
    const releasesDir = join(ROOT, 'releases');
    const onDisk = new Set(readdirSync(releasesDir).filter(f => f.endsWith('.md')));

    const braki: string[] = [];
    for (const version of Object.keys(versions)) {
        if (HISTORICAL_VERSIONS_WITHOUT_NOTES.has(version)) continue;
        if (!onDisk.has(`${version}.md`)) braki.push(version);
    }

    t.deepEqual(braki, [], `wersje bez pliku notatek i bez wpisu na liscie historycznej: ${braki.join(', ')}`);
});

test('lista historyczna nie zawiera wersji, ktora juz ma plik notatek', t => {
    // Strażnik odwrotny: gdyby ktoś kiedyś dopisał plik dla wersji z listy historycznej,
    // lista powinna się skurczyć, żeby test wyżej dalej coś pilnował.
    const releasesDir = join(ROOT, 'releases');
    const onDisk = new Set(readdirSync(releasesDir).filter(f => f.endsWith('.md')));

    for (const version of HISTORICAL_VERSIONS_WITHOUT_NOTES) {
        t.false(onDisk.has(`${version}.md`), `${version}.md juz istnieje - usun ${version} z listy historycznej`);
    }
});

// ── Zakres bramki lint:obsidian = zakres skanera katalogu Obsidiana ─────────────────────
//
// Skaner lintuje cale repo poza swoja lista wykluczen. Przeglad 2.5.0 wytknal pliki, ktorych
// dawny `lint:obsidian` (core modules src config utils) nie widzial albo ktore jego config
// ignorowal: pliki w korzeniu repo. Foldery `testUtils` (dawniej `test-support` w modules/) skaner
// pomija z listy wykluczen, wiec bramka tez; `release.mjs` pomija jako `*.mjs`.

test('lint:obsidian widzi pliki skanera i pomija jego wykluczenia', async t => {
    const { createScannerEslint } = await import('./.github/scripts/lint-obsidian.mjs') as { createScannerEslint: (o: { typeProgram: boolean }) => Promise<{ isPathIgnored(p: string): Promise<boolean> }> };
    const eslint = await createScannerEslint({ typeProgram: false });
    const linted: string[] = [];
    const ignored: string[] = [];
    for (const file of [
        'src/main.ts',
        'modules/tools/testUtils/vaultDraftFixture.ts', 'modules/sub-agents/testUtils/questionTestClock.ts',
        'esbuild.js', 'eslint.config.js', 'utils/buildManifest.ts', 'release.mjs',
        'core/i18n/en.ts', 'build_kontrakt.test.ts', 'modules/chat/chat/chat_streaming.test.ts',
        '.github/scripts/lint-obsidian.mjs', 'esbuild.cfworkerValidatorShim.mjs', 'docs/tool-providers.ts', 'dist/main.js',
    ]) (await eslint.isPathIgnored(file) ? ignored : linted).push(file);
    t.deepEqual(linted, [
        'src/main.ts',
        'esbuild.js', 'eslint.config.js', 'utils/buildManifest.ts',
    ]);
    t.deepEqual(ignored, [
        'modules/tools/testUtils/vaultDraftFixture.ts', 'modules/sub-agents/testUtils/questionTestClock.ts',
        'release.mjs', 'core/i18n/en.ts', 'build_kontrakt.test.ts', 'modules/chat/chat/chat_streaming.test.ts',
        '.github/scripts/lint-obsidian.mjs', 'esbuild.cfworkerValidatorShim.mjs', 'docs/tool-providers.ts', 'dist/main.js',
    ]);
});

// ── lint:css lapie uwagi CSS z przegladu 2.5.0 ───────────────────────────────────────────

test('lint:css odrzuca :has i column-gap (multicolumn w Chromium 138), przepuszcza zwykly CSS', async t => {
    const stylelint = (await import('stylelint')).default;
    const { default: config } = await import('./stylelint.config.mjs') as { default: object };
    const check = async (code: string): Promise<string[]> => {
        const { results } = await stylelint.lint({ code, config, configBasedir: ROOT });
        return results.flatMap(r => r.warnings.map(w => `${w.severity} ${w.rule}`));
    };
    t.deepEqual(await check('.a:has(.b) { color: red; }\n'), ['error selector-pseudo-class-disallowed-list']);
    t.deepEqual(await check('.a { display: flex; column-gap: 8px; }\n'), ['error plugin/no-unsupported-browser-features']);
    t.deepEqual(await check('.a { display: flex; gap: 8px; color: var(--text-normal); }\n'), []);
});
