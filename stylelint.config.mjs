// Bramka `npm run lint:css`: CSS wtyczki bez uwag przeglądu katalogu Obsidiana.
//
// Dwie reguły, obie jako błąd (skrypt i tak trzyma `--max-warnings 0`):
//
// 1. Zakaz `:has(...)`. Przegląd katalogu 2.5.0 wytknął każde jego użycie, choć Chromium 138
//    go wspiera, więc sprawdzenie wsparcia przeglądarki z punktu 2 by go nie złapało.
//
// 2. Wsparcie przeglądarki jak w przeglądzie ("only partially supported by Obsidian 1.9.12"):
//    `stylelint-no-unsupported-browser-features` (doiuse + caniuse) z celem Chrome 138.
//    Źródło wersji: wpis "Obsidian 1.9.12 Desktop (Public)" z 2025-08-26 w
//    https://obsidian.md/changelog.xml - "The installer has been updated to use Electron
//    v37.3.1", a https://releases.electronjs.org/release/v37.3.1 podaje Chromium 138.0.7204.235.
//    Częściowe wsparcie też jest uwagą (`ignorePartialSupport: false`): tak przegląd złapał
//    `column-gap` w kontenerze flex/grid, który doiuse kwalifikuje jako cechę `multicolumn`
//    (w Chromium częściowa: brak `break-*` w kolumnach). Fałszywy alarm dla flex/grid, ale
//    przegląd liczy go tak samo, więc bramka też.
//
// Zakres: wszystkie `*.css` repozytorium (skrypt podaje `--ignore-path .gitignore`) bez listy
// wykluczeń skanera katalogu (ta sama lista co w .github/scripts/lint-obsidian.mjs).
// Rozszerzenie `.mjs` jest celowe: skaner katalogu pomija `*.mjs` przy lincie.

/** Docelowe Chromium: Obsidian 1.9.12 = Electron 37.3.1 = Chromium 138 (źródła wyżej). */
export const OBSIDIAN_CHROMIUM = 'Chrome 138';

const SCANNER_EXCLUDES = [
    'node_modules', 'dist', 'build', 'pkg', 'test-vault', '.pnpm-store', '.obsidian',
    'automation', 'test', 'tests', '__tests__', 'testUtils', 'e2e-tests', 'mocks', '__mocks__',
    'vite', 'scripts', 'docs', 'i18n', 'i18next', 'locale', 'locales', 'translations', 'l10n',
];

export default {
    plugins: ['stylelint-no-unsupported-browser-features'],
    ignoreFiles: [
        ...SCANNER_EXCLUDES.map(dir => `**/${dir}/**`),
        '**/*.test.*', '**/*.tests.*', '**/*.spec.*', '**/*.specs.*',
    ],
    rules: {
        'selector-pseudo-class-disallowed-list': [['has'], {
            message: ':has() jest zakazany w CSS wtyczki (uwaga przeglądu katalogu Obsidiana) - użyj klasy ustawianej z kodu',
        }],
        'plugin/no-unsupported-browser-features': [true, {
            browsers: [OBSIDIAN_CHROMIUM],
            ignorePartialSupport: false,
            severity: 'error',
        }],
    },
};
