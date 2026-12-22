/**
 * collisionSuffix.ts.
 *
 * JEDNO źródło prawdy dla wzorca „znajdź wolną nazwę pliku przy kolizji", wcześniej
 * powielonego SZEŚĆ razy w `AgentMemory.ts` jako sześć identycznych pętli (`startActiveSession`,
 * `discardActiveSession` - dziś idzie do kosza bez doboru nazwy, `saveSession`, `writeBrainNote`,
 * `writePendingRescue`, `archiveBrainNote`). Mutacyjne testy potwierdziły: podniesienie progu `suffix > 50` w
 * PIĘCIU z sześciu kopii naraz (`throw` zamiast `break`, dokładnie ten błąd, jaki kiedyś miał
 * `ArchiveWorkflow.applyDedup`) zostawiało CAŁY
 * pakiet testów zielonym - strażnik przed cichym zapisem nad cudzym plikiem nie miał
 * pokrycia strony „blokuje" dla pięciu z sześciu kopii.
 *
 * Kontrakt: `probeFile` traktuje `'unknown'` (padnięty odczyt - dyski
 * sieciowe / Dysk Google) TAK SAMO jak `'exists'` - fail-closed, kłamiący `exists()` nie dostaje
 * szansy nadpisać cudzego pliku. Próbuje po kolei: `<dir>/<baseFilename>`, potem
 * `<dir>/<baseFilename bez .md>_2.md`, `_3.md`, ... aż `_50.md` (50 kandydatów łącznie, licząc
 * nazwę bazową). Gdy wszystkie 50 są zajęte (albo padają), RZUCA zamiast oddać zajętą nazwę
 * wołającemu - nic tego kodu nie wolno „uprościć" do przerwania pętli bez `throw`
 * (`break`/`continue`), bo wtedy wołający pisze pod nazwą, o której ta sama pętla przed chwilą
 * orzekła „zajęta".
 *
 * ⚠️ Sufiks dokleja się do GOTOWEJ nazwy pliku (`baseFilename.replace(/\.md$/, ...)`), NIE do
 * tekstu wchodzącego do ewentualnej slugifikacji U WOŁAJĄCEGO - dla nazw
 * ucinanych do stałej długości sufiks dorzucony PRZED ucięciem dawał identyczną nazwę w każdej
 * iteracji, więc pętla mieliła 50 identycznych prób i rzucała już przy pierwszej kolizji.
 * Wołający MUSI więc oddać tu już gotowy `baseFilename` (po slugifikacji), nie surowy tekst.
 */
import { probeFile } from '../../core/index.js';
import type { ProbeCapableAdapter } from '../../core/index.js';

/** Wynik doboru wolnej nazwy: ostateczna ścieżka i sama nazwa pliku (bazowa albo z sufiksem). */
export interface FreeCollisionPath {
    path: string;
    filename: string;
}

/** Sufiks maksymalny (`_2`..`_50`) - 50 kandydatów łącznie z nazwą bazową. Bez zmian od zawsze. */
const MAX_SUFFIX = 50;

/**
 * Znajduje wolną (nieistniejącą wg `probeFile`) ścieżkę `<dir>/<filename>`.
 *
 * @param adapter - adapter vaulta (tylko `exists`/`read` w zakresie, jakiego potrzebuje `probeFile`)
 * @param dir - folder docelowy (bez końcowego `/`)
 * @param baseFilename - GOTOWA nazwa pliku (np. `reference_notatka.md`), już po ewentualnej slugifikacji
 * @param errorPrefix - prefiks komunikatu wyjątku po wyczerpaniu prób, np.
 *   `"writeBrainNote: brak wolnej nazwy notatki"` - do niego dokleja się ` w ${dir}`, żeby każde
 *   z sześciu miejsc zachowało DOKŁADNIE swój dawny tekst błędu (niektóre testy go asertują).
 * @param otherDirs - dodatkowe katalogi rezerwujące te same nazwy (active + archive)
 * @throws gdy wszystkie `MAX_SUFFIX` kandydatów są zajęte (albo `probeFile` nie potrafi
 *   potwierdzić „nie ma" - fail-closed)
 */
export async function findFreeCollisionPath(
    adapter: ProbeCapableAdapter,
    dir: string,
    baseFilename: string,
    errorPrefix: string,
    otherDirs: readonly string[] = [],
): Promise<FreeCollisionPath> {
    for (let suffix = 1; suffix <= MAX_SUFFIX; suffix++) {
        const filename = suffix === 1 ? baseFilename : baseFilename.replace(/\.md$/, `_${suffix}.md`);
        let free = true;
        for (const folder of [dir, ...otherDirs]) {
            if ((await probeFile(adapter, `${folder}/${filename}`)) !== 'missing') {
                free = false;
                break;
            }
        }
        if (free) return { path: `${dir}/${filename}`, filename };
    }
    throw new Error(`${errorPrefix} w ${dir}`);
}
