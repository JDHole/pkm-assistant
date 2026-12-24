/**
 * Zmiany w bibliotece modeli na podstawie konta (zestaw na start, przełącznik, domyślny, subagenci).
 *
 * Biblioteka jeździ z vaultem, a ustawienia czytamy raz, przy starcie. Dlatego przed każdą taką zmianą dokładamy
 * do pamięci modele, które są w pliku, a których tu brakuje. Tylko dokładamy i tylko modele: nie wiadomo, czy drugie
 * urządzenie widziało nasz stan, więc brak wpisu w pliku nie znaczy, że ktoś go usunął.
 */
import { log } from '../../../core/utils/Logger.js';
import { clearModelCache } from '../modelResolver.js';
import type { ModelLibraryEntry, PkmModelSettings } from '../contracts.js';
import { defaultEntry } from './accountModels.js';
import { asRecord, asText, parseJson } from './protocol.js';

type Library = NonNullable<PkmModelSettings['modelLibrary']>;

export interface SharedLibraryPorts {
    /** Surowe `pkmAssistant` z pamięci: samo dołożenie wpisów nie ma planować zapisu. */
    settings(): { modelLibrary?: unknown } | null | undefined;
    /** Treść pliku ustawień po zakończeniu trwających zapisów. */
    read(): Promise<string>;
    save(): Promise<void> | void;
    /** Zmieniło się to, czym idą rozmowy: gotowa instancja modelu jest nieaktualna. */
    modelsChanged(): void;
}

const keyOf = ({ platform, model }: ModelLibraryEntry): string => JSON.stringify([platform, model]);

function defaultKey(entries: readonly ModelLibraryEntry[] | undefined): string | null {
    const found = defaultEntry(entries);
    return found ? keyOf(found) : null;
}

/** Biblioteka z treści pliku; z nieczytelnego, pustego albo cudzego kształtu zostają same poprawne wpisy, czyli też nic. */
function parseLibrary(text: string): Map<string, ModelLibraryEntry[]> {
    const library = asRecord(asRecord(asRecord(parseJson(text))?.pkmAssistant)?.modelLibrary);
    const roles = new Map<string, ModelLibraryEntry[]>();
    for (const [role, list] of Object.entries(library ?? {})) {
        if (role === '__proto__' || !Array.isArray(list)) continue;
        const entries = (list as unknown[]).filter((entry): entry is ModelLibraryEntry => !!asText(asRecord(entry)?.platform) && !!asText(asRecord(entry)?.model));
        if (entries.length) roles.set(role, entries);
    }
    return roles;
}

export class SharedModelLibrary {
    private readonly ports: SharedLibraryPorts;
    /** Domyślne, których nikt tu nie wybierał: z ustawień wczytanych przy starcie albo przejęte z pliku. */
    private readonly inherited = new Map<string, string | null>();
    /** Zdjęte tutaj, ale zapis się nie udał, więc w pliku nadal leżą. */
    private readonly unsavedRemovals = new Set<string>();
    private queue: Promise<unknown> = Promise.resolve();

    /** Twórz po wczytaniu ustawień, a przed pierwszym wyborem użytkownika. */
    constructor(ports: SharedLibraryPorts) {
        this.ports = ports;
        for (const [role, entries] of Object.entries(this.library() ?? {})) this.inherited.set(role, defaultKey(entries));
    }

    /**
     * Dokłada modele z pliku, stosuje zmianę i zapisuje. Zmiany idą po kolei: druga przeczytałaby plik sprzed zapisu
     * pierwszej i przywróciła właśnie wyłączony model.
     *
     * @param apply - `false` = nic do zapisania
     * @returns to, co oddało `apply`; odrzucenie znaczy, że zmiana jest tylko w pamięci
     */
    change(apply: () => boolean | void): Promise<boolean> {
        const run = this.queue.then(() => this.run(apply));
        this.queue = run.catch(() => undefined);
        return run;
    }

    private async run(apply: () => boolean | void): Promise<boolean> {
        this.addMissing(parseLibrary(await this.readFile()));
        const before = this.keys();
        if (apply() === false) return false;
        const after = this.keys();
        for (const key of before) if (!after.has(key)) this.unsavedRemovals.add(key);
        await this.ports.save();
        this.unsavedRemovals.clear();
        return true;
    }

    private async readFile(): Promise<string> {
        try { return await this.ports.read(); } catch (error) {
            log.debug('ChatGPT', 'Settings file could not be read, using models from memory', error);
            return '';
        }
    }

    private library(): Library | undefined {
        return (asRecord(this.ports.settings()?.modelLibrary) ?? undefined) as Library | undefined;
    }

    private keys(): Set<string> {
        return new Set(Object.entries(this.library() ?? {}).flatMap(([role, entries]) => (entries ?? []).map(entry => role + keyOf(entry))));
    }

    /** W miejscu: otwarty ekran ustawień trzyma te same tablice, a nowe wpisy na końcu nie przesuwają jego wierszy. */
    private addMissing(file: ReadonlyMap<string, ModelLibraryEntry[]>): void {
        const settings = this.ports.settings();
        if (!settings) return;
        let changed = false;
        for (const [role, theirs] of file) {
            const ours = this.library()?.[role] ?? [];
            const current = defaultKey(ours);
            const chosenHere = current !== null && current !== (this.inherited.get(role) ?? null);
            const takeDefault = current === null || !chosenHere && theirs.some(entry => entry.platform === 'chatgpt');

            const known = new Set(ours.map(keyOf));
            const missing = theirs.filter(entry => {
                const key = keyOf(entry);
                if (known.has(key) || this.unsavedRemovals.has(role + key)) return false;
                known.add(key);
                return true;
            }).map(entry => structuredClone(entry));
            const fromFile = takeDefault ? defaultKey(theirs) : null;
            const wanted = fromFile !== null && known.has(fromFile) ? fromFile : current;
            if (!missing.length && wanted === current) continue;

            ours.push(...missing);
            for (const entry of wanted === current ? missing : ours) {
                const isDefault = keyOf(entry) === wanted;
                if (!!entry.isDefault !== isDefault) entry.isDefault = isDefault;
            }
            if (wanted !== current) {
                this.inherited.set(role, wanted);
                // Razem z wyborem subagentów z konta idzie to, do czego ma wrócić jego cofnięcie.
                for (const { beforeChatGpt, ...entry } of theirs) {
                    const twin = beforeChatGpt && ours.find(own => keyOf(own) === keyOf(entry));
                    if (twin) twin.beforeChatGpt = true;
                }
            }
            if (!this.library()) settings.modelLibrary = {};
            this.library()![role] = ours;
            changed = true;
        }
        if (!changed) return;
        clearModelCache();
        this.ports.modelsChanged();
    }
}
