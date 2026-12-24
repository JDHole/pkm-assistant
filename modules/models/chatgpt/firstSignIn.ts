/**
 * Co dzieje się po pierwszym logowaniu na tym urządzeniu: okno z informacją o planie i zestaw modeli na start.
 * Działa niezależnie od otwartych Ustawień, bo przeglądarka potrafi wrócić, gdy są już zamknięte.
 */
import type { ResolverPluginLike } from '../contracts.js';
import type { ChatGptAccount } from './account.js';
import { addStarterModels } from './accountModels.js';
import { asRecord } from './protocol.js';

const FIRST_SIGN_IN_KEY = 'pkm-assistant.chatgpt-first-sign-in';

export interface FirstSignInPorts {
    account: Pick<ChatGptAccount, 'state' | 'models' | 'onChange'>;
    plugin: ResolverPluginLike;
    /** Pamięć lokalna Obsidiana: osobna dla urządzenia, poza vaultem. */
    storage: { loadLocalStorage?(key: string): unknown; saveLocalStorage?(key: string, value: unknown): void };
    save: () => Promise<void> | void;
    welcome: () => void;
}

/** Zwraca odpięcie. */
export function watchFirstSignIn({ account, plugin, storage, save, welcome }: FirstSignInPorts): () => void {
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
    return account.onChange(() => {
        if (account.state() !== 'available') return;
        if (!read().welcomed) {
            mark('welcomed');
            welcome();
        }
        const models = account.models();
        if (read().models || !models?.length) return;
        mark('models');
        if (addStarterModels(plugin, models)) void save();
    });
}
