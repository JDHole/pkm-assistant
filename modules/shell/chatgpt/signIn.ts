import type { App } from 'obsidian';
import type { PluginApi } from '../../../core/index.js';
import { openChatGptUsage, watchFirstSignIn } from '../../models/index.js';
import type { ResolverPluginLike } from '../../models/index.js';
import { chatGptAccountOf } from './AccountCard.js';
import { ChatGptSignInModal, ChatGptWelcomeModal } from './SignInModal.js';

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
        save: () => plugin.env?.settingsStore?.save(),
        welcome: () => new ChatGptWelcomeModal(app, openChatGptUsage).open(),
    });
}
