/**
 * `utils/buildManifest.ts` — czyste funkcje builda wyjęte z `esbuild.js`:
 * stemplowanie manifestu wersją z `package.json`, rozbiór zmiennej deployu i
 * wyliczenie katalogu docelowego wtyczki w vaultcie oraz znacznik builda (skrót treści
 * w buildzie wydania, hash gita i czas tylko w trybie watch).
 *
 * Po co osobny plik: `esbuild.js` jest skryptem CLI (czyta dysk, odpala esbuild),
 * więc pod AVA nie da się go uruchomić. Logika, która ma bramkę, mieszka tutaj.
 *
 * Plik jest świadomą sierotą grafu produkcyjnego — woła go build, nie kod wtyczki.
 *
 * `pluginDeployDir` nie importuje wbudowanego modułu `path` — walidator katalogu
 * Obsidiana lintuje ten plik BEZ typów Node (`@types/node` jest w `devDependencies`
 * repo, ale walidator jedzie własną konfiguracją, która ich nie widzi), więc
 * `import * as path` byłby dla niego typem-błędem. `join` wchodzi jako parametr;
 * `esbuild.js` woła funkcję z prawdziwym `path.join`.
 */

/** Marker dla community-pluginu Hot-Reload: pusty plik zakładany przy każdym deployu. */
export const HOT_RELOAD_MARKER = '.hotreload';

/** Katalog wyjściowy builda produkcyjnego, względem roota repo. */
export const DIST_DIR_NAME = 'dist';

/**
 * Komplet instalacyjny: CI sprawdza istnienie DOKŁADNIE tych trzech plików w `dist/`;
 * katalog społeczności pobiera dokładnie te trzy z assetów wydania. Kolejność jest
 * kontraktem (deploy i lista assetów idą w tej kolejności).
 */
export const DIST_ARTIFACTS = ['main.js', 'manifest.json', 'styles.css'] as const;

/** Podzbiór manifestu, który interesuje build. Reszta kluczy przechodzi bez zmian. */
interface ManifestShape {
    version?: unknown;
    [key: string]: unknown;
}

/**
 * Stempluje wersję z `package.json` w ŹRÓDŁOWYM `manifest.json`.
 *
 * ⚠️ NAJWAŻNIEJSZY NIEZMIENNIK CAŁEGO KLASTRA. CI robi po buildzie
 * `git diff --exit-code manifest.json versions.json`, więc serializacja musi być
 * bajt w bajt taka, jak plik zapisany w repozytorium: `JSON.stringify(m, null, 2)`
 * — wcięcie dwie spacje, końce linii LF, kolejność kluczy zachowana i BEZ znaku
 * nowej linii na końcu. Dopisanie `'\n'` albo inne wcięcie = CI czerwone przy
 * KAŻDYM buildzie.
 *
 * Kolejność kluczy zostaje, bo przypisanie do ISTNIEJĄCEGO klucza nie przenosi go
 * na koniec obiektu — a `version` w manifeście istnieje od zawsze.
 *
 * @param manifestJsonText surowa treść `manifest.json`
 * @param version wartość `package.json.version`
 * @returns nowa treść pliku; gdy wersja już się zgadza — string identyczny
 *          z tym, co dałoby ponowne stemplowanie (idempotencja).
 */
export function stampManifestVersion(manifestJsonText: string, version: string): string {
    const manifest = JSON.parse(manifestJsonText) as ManifestShape;
    manifest.version = version;
    return JSON.stringify(manifest, null, 2);
}

/**
 * Rozbiór zmiennej `DESTINATION_VAULTS` z `.env` (lista vaultów do auto-deployu
 * po każdym udanym buildzie).
 *
 * - lista rozdzielona przecinkami, każdy wpis przycięty z białych znaków;
 * - wpisy puste po przycięciu są POMIJANE (`'a,,b'` → dwa wpisy);
 * - `undefined`, `''` i `'   '` → `[]`. CI ustawia jawnie pusty string, żeby nie
 *   polegać na braku pliku `.env` — deploy ma być wtedy zerowy, bez błędu
 *   i bez ostrzeżenia.
 */
export function parseDestinationVaults(raw: string | undefined): string[] {
    if (!raw) return [];
    return raw
        .split(',')
        .map(entry => entry.trim())
        .filter(entry => entry.length > 0);
}

/**
 * Katalog docelowy deployu dla jednego vaulta:
 * `<vaultPath>/<configDir>/plugins/<pluginId>`.
 *
 * ŻADEN z trzech członów nie jest literałem w tym pliku, i to jest cała jego treść:
 * - `pluginId` przychodzi z `manifest.id` — inaczej zmiana identyfikatora wtyczki cicho
 *   rozjechałaby deploy z instalacją;
 * - `configDir` przychodzi ze zmiennej `DESTINATION_CONFIG_DIR` z `.env` (patrz
 *   `esbuild.js`) — nazwę folderu konfiguracji ustala user vaulta docelowego i build
 *   z gołego Node'a nie ma jak jej odczytać, więc jej NIE ZGADUJE: brak zmiennej =
 *   jedno ostrzeżenie i pominięty deploy, nie strzał w domyślną nazwę.
 *
 * `join` wstrzykiwany z wołacza (patrz nagłówek pliku) — `esbuild.js` przekazuje
 * prawdziwe `path.join`.
 */
export function pluginDeployDir(vaultPath: string, configDir: string, pluginId: string, join: (...parts: string[]) => string): string {
    return join(vaultPath, configDir, 'plugins', pluginId);
}

/**
 * Znacznik builda wydania przed podstawieniem: `esbuild.js` wstrzykuje go przez `define`
 * w miejsce `__PKM_BUILD__`, a po zapisie bundla {@link stampContentMarker} zamienia go
 * na skrót treści. Litery spoza `[a-f0-9]` gwarantują, że placeholder nigdy nie przejdzie
 * walidatora `plugin.build` diagnostyki, gdyby podstawienie kiedyś nie zadziałało.
 */
export const RELEASE_MARKER_PLACEHOLDER = 'pkm-build-marker-placeholder';

/** Długość skrótu treści w znaczniku wydania (hex). Mieści się w `[a-f0-9]{7,40}` diagnostyki. */
export const CONTENT_MARKER_LENGTH = 12;

/**
 * Znacznik builda trybu watch (`npm run dev`): krótki SHA gita + czas startu kontekstu
 * + dopisek `watch`. Celowo niedeterministyczny: deweloper widzi w diagnostyce, z którego
 * startu watchera pochodzi wtyczka. Build wydania NIE używa tej funkcji (patrz
 * {@link stampContentMarker}). Dostęp do gita wstrzykuje `esbuild.js`; brak gita = `dev`.
 */
export function createWatchBuildMarker(readHash: () => string, date: Date): string {
    let hash = 'dev';
    try { hash = readHash().trim() || 'dev'; }
    catch { /* Archiwum źródeł bez gita też się buduje. */ }
    return `${hash} ${date.toISOString()} watch`;
}

/**
 * Znacznik builda wydania: pierwsze {@link CONTENT_MARKER_LENGTH} znaków hex sha256 treści
 * bundla z placeholderem, podstawione w miejsce każdego wystąpienia placeholdera.
 *
 * Dlaczego tak, a nie SHA gita i czas: katalog Obsidiana buduje wtyczkę sam (bez gwarancji
 * katalogu `.git`, w innym czasie) i porównuje wynik z assetem wydania bajt w bajt. Skrót
 * treści jest funkcją wyłącznie źródeł i zależności z lockfile, więc dwa buildy z tych samych
 * źródeł dają identyczny bundle, a dwa różne bundle prawie na pewno różne znaczniki.
 *
 * Funkcja jest czysta: `sha256Hex` wstrzykuje wołacz (walidator katalogu lintuje ten plik bez
 * typów Node, więc `node:crypto` tu nie wchodzi, tak samo jak `path` w {@link pluginDeployDir}).
 *
 * @throws gdy placeholdera nie ma w bundlu: `define` przestał trafiać do kodu i znacznik
 *         po cichu zostałby `dev` albo placeholderem.
 */
export function stampContentMarker(bundleText: string, sha256Hex: (text: string) => string): { text: string; marker: string; occurrences: number } {
    const occurrences = bundleText.split(RELEASE_MARKER_PLACEHOLDER).length - 1;
    if (occurrences === 0) {
        throw new Error(`znacznik builda: w bundlu nie ma placeholdera "${RELEASE_MARKER_PLACEHOLDER}" - define __PKM_BUILD__ nie trafil do modules/diagnostics/buildInfo.ts`);
    }
    const marker = sha256Hex(bundleText).slice(0, CONTENT_MARKER_LENGTH);
    if (!/^[a-f0-9]+$/.test(marker) || marker.length !== CONTENT_MARKER_LENGTH) {
        throw new Error(`znacznik builda: sha256Hex zwrocil "${marker}", oczekiwano ${CONTENT_MARKER_LENGTH} znakow hex`);
    }
    return { text: bundleText.split(RELEASE_MARKER_PLACEHOLDER).join(marker), marker, occurrences };
}
