/**
 * Co dzieje się po pierwszym logowaniu na tym urządzeniu: okno z informacją o planie i zestaw modeli na start.
 * Działa niezależnie od otwartych Ustawień, bo przeglądarka potrafi wrócić, gdy są już zamknięte.
 */
import { log } from '../../../core/utils/Logger.js';
import type { ResolverPluginLike } from '../contracts.js';
import type { ChatGptAccount } from './account.js';
import { addStarterModels } from './accountModels.js';
import { asRecord } from './protocol.js';
import type { SharedModelLibrary } from './sharedLibrary.js';

const FIRST_SIGN_IN_KEY = 'pkm-assistant.chatgpt-first-sign-in';

export interface FirstSignInPorts {
    account: Pick<ChatGptAccount, 'state' | 'models' | 'onChange'>;
    plugin: ResolverPluginLike;
    /** Pamięć lokalna Obsidiana: osobna dla urządzenia, poza vaultem. */
    storage: { loadLocalStorage?(key: string): unknown; saveLocalStorage?(key: string, value: unknown): void };
    /** Dokłada modele z pliku, bo biblioteka mogła już dostać modele ChatGPT na drugim urządzeniu. */
    library: Pick<SharedModelLibrary, 'change'>;
    /** Zestaw modeli nie zapisał się na dysku. */
    saveFailed: () => void;
    welcome: () => void;
}

/** Zwraca odpięcie. */
export function watchFirstSignIn({ account, plugin, storage, library, saveFailed, welcome }: FirstSignInPorts): () => void {
    let done: { welcomed?: boolean; models?: boolean } | null = null;
    const read = () => {
        if (done) return done;
        try { done = { ...asRecord(storage.loadLocalStorage?.(FIRST_SIGN_IN_KEY)) }; } catch { done = {}; }
        return done;
    };
    const mark = (step: 'welcomed' | 'models') => {
        done = { ...read(), [step]: true };
        try { storage.saveLocalStorage?.(FIRST_SIGN_IN_KEY, done); } catch { /* bez zapisu krok wróci dopiero po restarcie */ }
    };
    /** Zestaw jest już w pamięci, ale nie na dysku. */
    let unsaved = false;
    let working = false;
    let told = false;
    const addModels = async () => {
        working = true;
        try {
            let ready = false;
            await library.change(() => {
                const models = account.models();
                ready = account.state() === 'available' && !!models?.length;
                if (ready) unsaved = addStarterModels(plugin, models!) || unsaved;
                return ready && unsaved;
            });
            if (!ready) return;
            // Dopiero po zapisie: inaczej po restarcie nie byłoby ani modeli, ani drugiej próby.
            unsaved = false;
            mark('models');
        } catch (error) {
            log.warn('ChatGPT', 'Starter models could not be saved', error);
            // Konto zmienia się kilka razy pod rząd i każda zmiana ponawia zapis, a zdanie wystarczy jedno.
            if (!told) saveFailed();
            told = true;
        } finally { working = false; }
    };
    return account.onChange(() => {
        if (account.state() !== 'available') return;
        if (!read().welcomed) {
            mark('welcomed');
            welcome();
        }
        if (!working && !read().models && account.models()?.length) void addModels();
    });
}
