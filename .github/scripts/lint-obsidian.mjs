// Bramka `npm run lint:obsidian`: reguły z `eslint.obsidian.config.js`, ZAKRES jak u skanera
// katalogu wtyczek Obsidiana, zero ostrzeżeń i zero błędów.
//
// Dlaczego skrypt, a nie samo `eslint --config ... --max-warnings 0 .`:
//   * skaner lintuje CAŁE repo (czysty klon), pomijając wyłącznie swoją listę wykluczeń;
//     `eslint.obsidian.config.js` ma własne globalne `ignores` (m.in. `esbuild.js`,
//     `eslint.config.js`), a flagi CLI nie umieją ich zdjąć (`--no-ignore` wyłącza też
//     `--ignore-pattern`). Skrypt bierze reguły z configu, a globalne `ignores` podmienia
//     na listę skanera;
//   * skaner sprawdza typy BEZ typów Node (`@types/node`): przegląd 2.5.0 zgłosił
//     `no-unsafe-*` dokładnie tam, gdzie kod woła API Node (`Buffer`, `node:fs`, `require`),
//     a lokalny lint z `@types/node` ich nie widział. Skrypt buduje więc program TypeScript
//     z `tsconfig.json` z `types: []` (sprawdzone: odtwarza zgłoszenia z capture.ts:55,
//     src/main.ts:1263, DesktopDraftStorage.ts i vaultDraftFixture.ts). `npm run typecheck`
//     dalej sprawdza typy z Node - to jest tylko środowisko lintu;
//   * skaner widzi tylko pliki z repozytorium. Lokalnie i w CI w katalogu leżą też rzeczy
//     spoza repo (`.harness-ci/` z klonem harnessu, `node_modules/`, katalogi testów
//     tymczasowych), więc listę plików bierzemy z gita: śledzone + nieśledzone nieignorowane,
//     czyli dokładnie to, co trafiłoby do commita. Bez gita (archiwum źródeł): cały katalog.
//
// Reguły i ich poziomy zostają w `eslint.obsidian.config.js` (jedno źródło). Ten plik ustala
// tylko zakres i próg: każde ostrzeżenie też zatrzymuje bramkę, bo skaner pokazuje ostrzeżenia
// w przeglądzie tak samo jak błędy.
//
// Użycie:
//   node .github/scripts/lint-obsidian.mjs [--json <plik>]
//     kod 0: zero uwag; kod 1: uwagi (lista + podsumowanie per reguła) albo błąd lintera.
//
// Rozszerzenie `.mjs` jest celowe: skaner katalogu pomija `*.mjs`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Lista wykluczeń skanera katalogu Obsidiana, dosłownie z FAQ katalogu (community.obsidian.md).
 * Nazwy katalogów i plików obowiązują na każdej głębokości.
 */
export const SCANNER_EXCLUDES = [
    'node_modules', 'dist', 'build', 'pkg', 'test-vault', '.pnpm-store', '.obsidian',
    'esbuild.config.mjs', 'version-bump.mjs', 'automation',
    '*.test.*', '*.tests.*', '*.spec.*', '*.specs.*',
    'test', 'tests', '__tests__', 'testUtils', 'e2e-tests', 'mocks', '__mocks__',
    '*.cjs', '*.mjs', '*.cts', '*.mts',
    'vite', 'scripts', 'docs', 'i18n', 'i18next', 'locale', 'locales', 'translations', 'l10n',
];

/** Wpis listy skanera -> wzorce flat config ESLint (plik o tej nazwie albo katalog na dowolnej głębokości). */
export function scannerIgnorePatterns() {
    return SCANNER_EXCLUDES.flatMap(entry => [`**/${entry}`, `**/${entry}/**`]);
}

/** Obiekt wyłącznie z `ignores` (opcjonalnie `name`) to w flat config globalne ignorowanie. */
function isGlobalIgnores(block) {
    return block && typeof block === 'object' && Array.isArray(block.ignores)
        && Object.keys(block).every(key => key === 'ignores' || key === 'name');
}

/** Pliki repozytorium względem ROOT; `null`, gdy nie ma gita (wtedy lintujemy cały katalog). */
function repositoryFiles() {
    try {
        const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        return [...new Set(out.split('\0').filter(Boolean))].filter(rel => fs.existsSync(path.join(ROOT, rel)));
    } catch {
        return null;
    }
}

/** Program TypeScript z `tsconfig.json` repo, ale bez automatycznie dołączanych `@types/*` (Node). */
function programWithoutNodeTypes() {
    const configPath = path.join(ROOT, 'tsconfig.json');
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT, undefined, configPath);
    return ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, types: [] } });
}

/**
 * ESLint z regułami `eslint.obsidian.config.js` i zakresem skanera: globalne `ignores` configu
 * zastąpione listą {@link SCANNER_EXCLUDES}. Bloki reguł (także ich własne `files`/`ignores`)
 * przechodzą bez zmian. `typeProgram: false` pomija budowę programu TypeScript (wystarcza
 * do pytań o zakres, np. `isPathIgnored`, nie do lintu reguł typowanych).
 */
export async function createScannerEslint({ typeProgram = true } = {}) {
    const { default: rulesConfig } = await import(pathToFileURL(path.join(ROOT, 'eslint.obsidian.config.js')).href);
    const config = [
        { name: 'pkm/zakres-skanera-katalogu', ignores: scannerIgnorePatterns() },
        ...rulesConfig.filter(block => !isGlobalIgnores(block)),
    ];
    if (typeProgram) {
        config.push({
            name: 'pkm/typy-jak-u-skanera',
            files: ['**/*.ts'],
            languageOptions: { parserOptions: { projectService: false, programs: [programWithoutNodeTypes()] } },
        });
    }
    return new ESLint({ cwd: ROOT, overrideConfigFile: true, overrideConfig: config, errorOnUnmatchedPattern: false });
}

async function main() {
    const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;
    const eslint = await createScannerEslint();

    let targets = ['.'];
    const files = repositoryFiles();
    if (files) {
        // Tylko pliki, dla których config ma reguły i które nie są wykluczone (jawnie podany plik
        // bez pasującego configu ESLint zgłosiłby jako ostrzeżenie „File ignored").
        targets = [];
        for (const rel of files) {
            if (await eslint.isPathIgnored(rel)) continue;
            if (await eslint.calculateConfigForFile(rel)) targets.push(rel);
        }
    }

    const results = await eslint.lintFiles(targets);
    const formatter = await eslint.loadFormatter('stylish');
    const text = await formatter.format(results);
    if (text) console.log(text);
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results.map(r => ({ file: path.relative(ROOT, r.filePath), messages: r.messages.map(m => ({ line: m.line, column: m.column, severity: m.severity, ruleId: m.ruleId, message: m.message })) })), null, 1));

    const byRule = new Map();
    let errors = 0;
    let warnings = 0;
    for (const r of results) {
        errors += r.errorCount + r.fatalErrorCount;
        warnings += r.warningCount;
        for (const m of r.messages) byRule.set(m.ruleId ?? '(parser)', (byRule.get(m.ruleId ?? '(parser)') ?? 0) + 1);
    }
    console.log(`[lint:obsidian] plików: ${results.length}, błędów: ${errors}, ostrzeżeń: ${warnings} (próg: 0)`);
    for (const [rule, n] of [...byRule].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${rule}`);
    return errors + warnings === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().then(code => { process.exitCode = code; }, err => {
        console.error(`[lint:obsidian] BLAD: ${err?.stack ?? err}`);
        process.exitCode = 1;
    });
}
