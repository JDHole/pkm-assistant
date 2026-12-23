/** Blok konta ChatGPT w Ustawieniach (sekcja kluczy API): logowanie, stan konta i modele konta. */
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import { clearModelCache, getModelAvailability, isLocalPlatform, resolveModelSelection } from '../modelResolver.js';
import type { ModelInfo, ResolverPluginLike } from '../contracts.js';
import type { ModelsSectionCtx } from '../SettingsContent.js';
import type { ChatGptAccount } from './account.js';
import { CATALOG_SETTINGS_RETRY_MS } from './catalog.js';
import type { AccountView, SignInFailure } from './session.js';

const FAILURE_TEXT: Record<SignInFailure, string> = {
    expired: 'chatgpt.failure.expired',
    wrong_address: 'chatgpt.failure.wrong_address',
    wrong_state: 'chatgpt.failure.wrong_state',
    denied: 'chatgpt.failure.denied',
    refused: 'chatgpt.failure.refused',
    registration: 'chatgpt.failure.refused',
    network: 'chatgpt.failure.network',
    code_rejected: 'chatgpt.failure.expired',
    identity: 'chatgpt.failure.identity',
    other_account: 'chatgpt.failure.other_account',
    storage: 'chatgpt.failure.storage',
};

function accountOf(ctx: ModelsSectionCtx): ChatGptAccount | undefined {
    const env = ctx.env as { config?: { chat?: { accounts?: { chatgpt?: ChatGptAccount } } } };
    return env.config?.chat?.accounts?.chatgpt;
}

function statusText({ status, attempt, busy }: AccountView): string {
    if (busy) return t('chatgpt.busy');
    if (attempt) return t(attempt === 'paste' ? 'chatgpt.paste_hint' : 'chatgpt.waiting');
    if (status.kind === 'signed_out') return t(status.ended ? 'chatgpt.ended' : 'chatgpt.desc');
    const account = t('chatgpt.signed_in_as', { account: status.email ?? 'ChatGPT' });
    return `${account} ${t(status.plan ? 'chatgpt.plan_on' : 'chatgpt.plan_off')}`;
}

export function renderChatGptAccount(container: HTMLElement, ctx: ModelsSectionCtx): void {
    const account = accountOf(ctx);
    if (!account) return;
    const { Setting, Notice, pkm, chat, env, owner, save } = ctx;
    const { session } = account;
    session.reload();
    account.refreshStaleCatalog(CATALOG_SETTINGS_RETRY_MS);
    const box = container.createDiv({ cls: 'pkm-chatgpt-account' });
    let pasted = '';
    let chosen = '';
    let signedIn = account.state() === 'available';
    /** Tylko tuż po zalogowaniu: kto sam opróżnił bibliotekę, nie ma dostać modelu z powrotem. */
    let offerFirst = false;

    const run = (action: () => Promise<unknown>): void => {
        action().catch((error: unknown) => {
            log.warn('ChatGPT', 'Account action failed', error);
            new Notice(t('chatgpt.failure.storage'));
        });
    };

    const addModel = async (role: 'main' | 'minion', model: string): Promise<void> => {
        const library = (pkm.modelLibrary ??= {});
        const entries = (library[role] ??= []);
        if (entries.some(entry => entry.platform === 'chatgpt' && entry.model === model)) {
            new Notice(t('settings.notice_model_exists'));
            return;
        }
        entries.push({ platform: 'chatgpt', model, isDefault: entries.length === 0 });
        owner._syncLegacyModelKeys(pkm, chat);
        clearModelCache();
        env.chatModel = null;
        await save();
        new Notice(t('chatgpt.model_added', { model }));
    };

    /** Świeża wtyczka bez żadnego działającego modelu: po zalogowaniu ma się dać od razu rozmawiać. */
    const adoptFirst = (models: readonly ModelInfo[]): void => {
        offerFirst = false;
        const plugin = ctx.plugin as ResolverPluginLike;
        const current = resolveModelSelection(plugin, 'main');
        // Bez żadnych ustawień drabinka wskazuje Ollamę, choć nikt jej nie skonfigurował.
        const usable = !!current && (isLocalPlatform(current.platform)
            ? chat.platform === current.platform || !!chat.hosts?.[current.platform]
            : getModelAvailability(plugin, current.platform) === 'available');
        if (pkm.modelLibrary?.main?.length || usable) return;
        run(() => addModel('main', models[0].id));
    };

    const drawModels = (): void => {
        const models = account.models() ?? [];
        const row = new Setting(box).setName(t('chatgpt.models')).setDesc(t(models.length ? 'chatgpt.models_desc' : account.loadingModels ? 'chatgpt.models_loading' : 'chatgpt.models_empty'));
        if (models.length) {
            if (!models.some(model => model.id === chosen)) chosen = models[0].id;
            row.addDropdown(dropdown => {
                for (const model of models) dropdown.addOption(model.id, model.name ?? model.id);
                dropdown.setValue(chosen).onChange(value => { chosen = value; });
            });
            row.addButton(button => button.setButtonText(t('chatgpt.add_main')).onClick(() => run(() => addModel('main', chosen))));
            row.addButton(button => button.setButtonText(t('chatgpt.add_sub')).onClick(() => run(() => addModel('minion', chosen))));
        }
        row.addExtraButton(button => button.setIcon('refresh-cw').setTooltip(t('chatgpt.refresh_models')).onClick(() => run(async () => {
            const loaded = await account.refreshModels();
            if (!loaded.length) new Notice(t('chatgpt.models_failed'));
        })));
        if (offerFirst && models.length) adoptFirst(models);
    };

    const draw = (): void => {
        box.empty();
        const view = session.view();
        const { status, attempt, busy, failure } = view;
        new Setting(box).setName('ChatGPT').setHeading();
        const row = new Setting(box).setName(t('chatgpt.title')).setDesc(statusText(view));
        const signIn = (otherAccount: boolean): void => {
            // Adres z poprzedniej próby skleiłby się z nowym.
            pasted = '';
            run(() => session.startSignIn({ otherAccount }));
        };
        const signInButton = (): void => {
            row.addButton(button => button.setButtonText(t('chatgpt.continue')).setCta().onClick(() => signIn(false)));
        };
        if (attempt === 'paste') {
            row.addText(text => {
                text.setPlaceholder('http://127.0.0.1/…').setValue(pasted).onChange(value => { pasted = value; });
                text.inputEl.addClass('pkm-setting-input--w280');
            });
            row.addButton(button => button.setButtonText(t('chatgpt.finish')).setCta().onClick(() => run(() => session.submitAddress(pasted))));
        }
        if (attempt || busy) {
            row.addButton(button => button.setButtonText(t('generic.cancel')).setDisabled(busy && status.kind === 'signed_in').onClick(() => session.cancelSignIn()));
        } else if (status.kind === 'signed_out') {
            signInButton();
            if (status.known) {
                row.addButton(button => button.setButtonText(t('chatgpt.other_account')).onClick(() => signIn(true)));
            }
        } else {
            if (!status.plan) signInButton();
            row.addButton(button => button.setButtonText(t('chatgpt.sign_out')).onClick(() => run(async () => {
                if (!await session.signOut()) new Notice(t('chatgpt.sign_out_unconfirmed'), 12000);
            })));
        }
        const ready = account.state() === 'available';
        if (failure && !ready) {
            // Brak sieci przed wymianą kodu nie zużywa próby, więc nie każemy zaczynać od nowa.
            const text = failure === 'network' && attempt ? 'chatgpt.failure.network_retry' : FAILURE_TEXT[failure];
            box.createEl('p', { text: t(text), cls: 'pkm-chatgpt-account__failure' });
        }
        if (ready) drawModels();
    };

    const stop = account.onChange(() => {
        // Ustawienia przerysowują się w całości; stary blok sam się wypisuje.
        if (box.isConnected === false) { stop(); return; }
        const now = account.state() === 'available';
        if (now && !signedIn) { offerFirst = true; pasted = ''; }
        signedIn = now;
        draw();
    });
    draw();
}
