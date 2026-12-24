import { Notice } from 'obsidian';
import type { App } from 'obsidian';
import type { PluginApi } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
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
        pull: () => plugin.env?.settingsStore?.pull(),
        save: () => plugin.env?.settingsStore?.save(),
        saveFailed: () => { new Notice(t('chatgpt.models.save_failed'), 12_000); },
        welcome: () => new ChatGptWelcomeModal(app, openChatGptUsage).open(),
    });
}
