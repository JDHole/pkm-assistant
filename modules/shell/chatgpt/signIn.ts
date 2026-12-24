import { Notice } from 'obsidian';
import type { App } from 'obsidian';
import { SETTINGS_PATH } from '../../../core/index.js';
import type { PluginApi, SecretsStorage } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { SharedModelLibrary, openChatGptUsage, watchFirstSignIn } from '../../models/index.js';
import type { ResolverPluginLike } from '../../models/index.js';
import { chatGptAccountOf } from './AccountCard.js';
import { ChatGptSignInModal, ChatGptWelcomeModal } from './SignInModal.js';

const libraries = new WeakMap<object, SharedModelLibrary>();

/** Jedna na wtyczkę: zmiany z karty i z pierwszego logowania mają wspólną kolejkę. */
export function sharedLibraryOf(plugin: PluginApi): SharedModelLibrary {
    const known = libraries.get(plugin);
    if (known) return known;
    const read = () => plugin.app.vault.adapter.read(SETTINGS_PATH);
    const library = new SharedModelLibrary({
        settings: () => plugin.env?.settingsStore?.raw.pkmAssistant,
        // Zapis ustawień idzie tą samą kolejką, więc czytamy dopiero po tych, które już trwają.
        read: () => (plugin.secretsStorage as SecretsStorage | undefined)?.runSerialized(read) ?? read(),
        save: () => plugin.env?.settingsStore?.save(),
        modelsChanged: () => { if (plugin.env) plugin.env.chatModel = null; },
    });
    libraries.set(plugin, library);
    return library;
}

export function openChatGptSignIn(app: App, plugin: PluginApi): void {
    const account = chatGptAccountOf(plugin);
    if (account) new ChatGptSignInModal(app, account).open();
}

/** Od gotowości wtyczki do jej wyłączenia; `account.dispose()` zdejmuje nasłuch razem z kontem. */
export function watchChatGptFirstSignIn(app: App, plugin: PluginApi): void {
    const account = chatGptAccountOf(plugin);
    if (!account) return;
    watchFirstSignIn({
        account, storage: app, plugin: plugin as unknown as ResolverPluginLike,
        library: sharedLibraryOf(plugin),
        saveFailed: () => { new Notice(t('chatgpt.models.save_failed'), 12_000); },
        welcome: () => new ChatGptWelcomeModal(app, openChatGptUsage).open(),
    });
}
