/**
 * Rozmowa od zatwierdzenia archiwizacji do jej końca: nie przyjmuje wiadomości, nie startuje tury,
 * nie streszcza się i nic z niej nie ubywa. Archiwum powstaje z pliku zapisanego na początku, więc
 * późniejsza zmiana okna przepadłaby razem z nim. Kluczem jest okno rozmowy, inne zakładki działają.
 *
 * Bez `obsidian` i bez importu z `./chat/`: czyta to okno rozmowy i przepływ `/save session`.
 */
interface ArchiveState {
    readonly settled: Promise<boolean>;
    settle(archived: boolean): void;
}

const states = new WeakMap<object, ArchiveState>();

export interface ArchiveLock {
    /** Plik jest w archiwum. To okno zostaje zamknięte na zawsze, bo nie ma już swojej rozmowy. */
    archived(): void;
    /** Do `finally`: bez archiwum rozmowa wraca do użytku. Po `archived()` nic nie zmienia. */
    release(): void;
}

/** `null` = tę rozmowę archiwizuje już ktoś inny albo jest zarchiwizowana. */
export function lockForArchive(window: object): ArchiveLock | null {
    if (states.has(window)) return null;
    let settle!: (archived: boolean) => void;
    const state: ArchiveState = { settled: new Promise(resolve => { settle = resolve; }), settle: archived => settle(archived) };
    states.set(window, state);
    let done = false;
    return {
        archived() { done = true; state.settle(true); },
        release() {
            if (done) return;
            states.delete(window);
            state.settle(false);
        },
    };
}

export function isArchiving(window: object | null | undefined): boolean {
    return !!window && states.has(window);
}

/** Wynik trwającej archiwizacji (`true` = rozmowa jest w archiwum); `undefined` = nikt jej nie archiwizuje. */
export function archiveSettled(window: object | null | undefined): Promise<boolean> | undefined {
    return window ? states.get(window)?.settled : undefined;
}
