/**
 * Pamięć lokalna trafia na dysk dopiero, gdy przeglądarka uzna za stosowne: przy ciągłym pisaniu po około minucie. Do tej pory
 * nagle zabity Obsidian gubił jej ostatni stan, a dla niewysłanego tekstu nie ma innej kopii.
 *
 * Electron umie wypchnąć ją od razu. Tekst zostaje w tym samym miejscu, w profilu Obsidiana poza vaultem, więc nie powstaje plik,
 * który mógłby trafić do gita albo na inne urządzenie. Telefon nie ma tej funkcji i zostaje przy zapisie przeglądarki.
 */
import { hostWindow } from '../../core/index.js';
import { log } from '../../core/utils/Logger.js';

/** Najczęściej tak trafia na dysk, gdy ktoś pisze bez przerwy, i tyle najwyżej ginie przy nagłym zabiciu. */
export const FLUSH_DELAY_MS = 1500;

let timer: number | null = null;

function field(value: unknown, name: string): unknown {
    return (typeof value === 'object' && value !== null) || typeof value === 'function' ? Reflect.get(value, name) : undefined;
}

function call(value: unknown, name: string): unknown {
    const method = field(value, name);
    return typeof method === 'function' ? Reflect.apply(method, value, []) as unknown : undefined;
}

function flush(): void {
    timer = null;
    try {
        const load = (hostWindow as typeof hostWindow & { require?: (id: string) => unknown }).require;
        const contents = call(field(load?.('electron'), 'remote'), 'getCurrentWebContents');
        call(field(contents, 'session'), 'flushStorageData');
    } catch (error) {
        log.debug('Chat', 'Local storage could not be flushed to disk', error);
    }
}

/** Po zapisie w pamięci lokalnej. Kolejne zapisy w tym odstępie idą na dysk razem. */
export function flushDeviceStorage(): void {
    timer ??= hostWindow.setTimeout(flush, FLUSH_DELAY_MS);
}
