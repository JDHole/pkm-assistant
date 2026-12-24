/** Karta ChatGPT na górze sekcji "Połączenie z AI": stan konta, wylogowanie i modele konta. */
import { Notice } from 'obsidian';
import type { App } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import { log } from '../../../core/utils/Logger.js';
import type { PluginApi } from '../../../core/index.js';
import { confirmModal } from '../../ui-components/index.js';
import {
    CATALOG_SETTINGS_RETRY_MS, helperAccountModel, listAccountModels, modelFamily, openChatGptUsage, pickStarterModels,
    setDefaultAccountModel, setHelperAccountModel, showAccountModel,
} from '../../models/index.js';
import type { ChatGptAccount, ModelInfo, ResolverPluginLike, SharedModelLibrary } from '../../models/index.js';
import { ChatGptSignInModal, continueButton, runAccountAction, signInFailureText } from './SignInModal.js';

const DESCRIBED_FAMILIES: ReadonlySet<string> = new Set(['astra', 'sol', 'luna']);

export interface ChatGptCardCtx {
    app: App;
    plugin: PluginApi;
    /** Zmiany w bibliotece modeli; przed każdą dochodzą modele dodane na drugim urządzeniu. */
    library: Pick<SharedModelLibrary, 'change'>;
}

export function chatGptAccountOf(plugin: PluginApi | null | undefined): ChatGptAccount | undefined {
    // Kontrakt core zna z konta tylko sieć; całość składa `config/chatGptAccount.ts`.
    return plugin?.env?.config?.chat?.accounts?.chatgpt as ChatGptAccount | undefined;
}

/** Trzyma `draw` na bieżąco. Zwraca odpięcie, a gdy wołacz się spóźni, odpina się też samo po wypadnięciu `el` z dokumentu. */
function followAccount(account: ChatGptAccount, el: HTMLElement, draw: () => void): () => void {
    const stop = account.onChange(() => { if (el.isConnected === false) stop(); else draw(); });
    draw();
    return stop;
}

/** Po co są klucze: druga droga albo dodatek do konta. Zwraca odpięcie. */
export function describeApiKeys(el: HTMLElement, plugin: PluginApi): () => void {
    const account = chatGptAccountOf(plugin);
    if (!account) return () => {};
    return followAccount(account, el, () => {
        el.setText(t(account.state() === 'available' ? 'settings.api_keys_next_to_chatgpt' : 'settings.api_keys_second_way'));
    });
}

/** Zwraca odpięcie. */
export function renderChatGptCard(container: HTMLElement, { app, plugin, library }: ChatGptCardCtx): () => void {
    const account = chatGptAccountOf(plugin);
    if (!account) return () => {};
    const { session } = account;
    const resolver = plugin as unknown as ResolverPluginLike;
    session.reload();
    account.refreshStaleCatalog(CATALOG_SETTINGS_RETRY_MS);
    const box = container.createDiv({ cls: 'pkm-chatgpt' });
    let showAll = false;

    const button = (parent: HTMLElement, text: string, onClick: () => void, cls = ''): HTMLButtonElement => {
        const el = parent.createEl('button', { text, cls, attr: { type: 'button' } });
        el.addEventListener('click', onClick);
        return el;
    };
    const signIn = (otherAccount = false): void => { new ChatGptSignInModal(app, account, { otherAccount }).open(); };
    const change = (apply: () => boolean | void): void => runAccountAction(async () => {
        try {
            const applied = await library.change(() => {
                const done = apply() !== false;
                draw();
                return done;
            });
            if (!applied) new Notice(t('chatgpt.models.default_stays'));
        } catch (error) {
            log.warn('ChatGPT', 'Model choice could not be saved', error);
            new Notice(t('chatgpt.models.save_failed'), 12_000);
        }
    });

    const signOut = async (): Promise<void> => {
        if (!await confirmModal(app, { title: t('chatgpt.sign_out.title'), message: t('chatgpt.sign_out.text'), confirmText: t('chatgpt.sign_out') })) return;
        const confirmed = await session.signOut();
        new Notice(t(confirmed ? 'chatgpt.sign_out.done' : 'chatgpt.sign_out_unconfirmed'), confirmed ? 5000 : 12_000);
    };

    const drawIdentity = (card: HTMLElement, email: string | null, state: string, warn = false): void => {
        const who = card.createDiv({ cls: 'pkm-chatgpt__who' });
        if (email) who.createSpan({ cls: 'pkm-chatgpt__email', text: email });
        const line = who.createSpan({ cls: 'pkm-chatgpt__state' });
        line.createSpan({ cls: `pkm-chatgpt__dot${warn ? ' is-warning' : ''}`, attr: { 'aria-hidden': 'true' } });
        line.createSpan({ text: state });
    };

    const drawCard = (): void => {
        const view = session.view();
        const { status, attempt, busy } = view;
        const ready = account.state() === 'available';
        const planOff = status.kind === 'signed_in' && !ready;
        const ended = status.kind === 'signed_out' && status.ended;
        const card = box.createDiv({ cls: `pkm-chatgpt__card${planOff || ended ? ' is-warning' : ''}` });
        card.createDiv({ cls: 'pkm-chatgpt__title', text: t(planOff ? 'chatgpt.card.plan_off' : ready ? 'chatgpt.card.ready' : 'chatgpt.card.offer'), attr: { role: 'heading', 'aria-level': '4' } });
        if (status.kind === 'signed_in') drawIdentity(card, status.email, t(ready ? 'chatgpt.card.connected' : 'chatgpt.card.no_consent'), planOff);
        if (ready) {
            const plan = card.createDiv({ cls: 'pkm-chatgpt__plan' });
            plan.createSpan({ text: t('chatgpt.using_plan') });
            button(plan, t('chatgpt.manage_usage'), openChatGptUsage, 'pkm-chatgpt-link');
        }
        // Przy działającym koncie też: serwer mógł je odrzucić i ktoś właśnie loguje się od nowa.
        if (!ready || attempt) {
            card.createEl('p', { text: t(attempt || busy ? busy ? 'chatgpt.busy' : 'chatgpt.card.unfinished' : planOff ? 'chatgpt.card.plan_off_text' : ended ? 'chatgpt.card.ended' : 'chatgpt.card.offer_text') });
            const failure = signInFailureText(view, 'card');
            if (failure) card.createDiv({ cls: 'pkm-chatgpt-error', text: failure, attr: { role: 'alert' } });
        }
        if (attempt) {
            const row = card.createDiv({ cls: 'pkm-chatgpt-buttons' });
            button(row, t('generic.cancel'), () => session.cancelSignIn());
            button(row, t('chatgpt.card.resume'), () => signIn(), 'mod-cta');
            return;
        }
        if (!ready && !busy) {
            continueButton(card, () => signIn());
            if (status.kind === 'signed_out' && status.known) button(card, t('chatgpt.other_account'), () => signIn(true), 'pkm-chatgpt-text-button');
        }
        if (status.kind === 'signed_in') {
            const row = card.createDiv({ cls: 'pkm-chatgpt__sign-out' });
            button(row, t('chatgpt.sign_out'), () => runAccountAction(signOut)).disabled = busy;
        }
        if (!planOff) card.createEl('p', { cls: 'pkm-chatgpt__small', text: t('chatgpt.card.not_included') });
        if (status.kind === 'signed_out') card.createEl('p', { cls: 'pkm-chatgpt__small', text: t('chatgpt.card.per_device') });
    };

    const drawModels = (models: ModelInfo[]): void => {
        const list = box.createDiv({ cls: 'pkm-chatgpt__models' });
        const head = list.createDiv({ cls: 'pkm-chatgpt__models-head' });
        head.createSpan({ cls: 'pkm-chatgpt__models-title', text: t('chatgpt.models') });
        const reload = () => runAccountAction(async () => {
            if (!(await account.refreshModels()).length) new Notice(t('chatgpt.models_failed'));
        });
        if (!models.length) {
            list.createEl('p', { text: t(account.loadingModels ? 'chatgpt.models_loading' : 'chatgpt.models_empty') });
            if (!account.loadingModels) button(list, t('chatgpt.refresh_models'), reload, 'pkm-chatgpt__more');
            return;
        }
        const rows = listAccountModels(resolver, models);
        head.createSpan({ cls: 'pkm-chatgpt__models-hint', text: t('chatgpt.models.show_in_chat') });

        const starters = new Set(pickStarterModels(models).ids);
        const families = new Set<string>();
        for (const row of rows) {
            const family = modelFamily(row);
            const older = families.has(family);
            families.add(family);
            if (!showAll && !row.shown && !starters.has(row.id)) continue;
            const item = list.createDiv({ cls: 'pkm-chatgpt__model' });
            const label = item.createDiv({ cls: 'pkm-chatgpt__model-name' });
            label.createSpan({ text: row.name });
            if (DESCRIBED_FAMILIES.has(family)) label.createEl('small', { text: t(`chatgpt.family.${family}${older ? '_older' : ''}`) });
            const toggle = item.createEl('button', {
                cls: 'pkm-chatgpt__switch',
                attr: { type: 'button', role: 'switch', 'aria-checked': String(row.shown), 'aria-label': t('chatgpt.models.show_one', { model: row.name }), 'data-model': row.id },
            });
            toggle.createSpan({ attr: { 'aria-hidden': 'true' } });
            toggle.addEventListener('click', () => change(() => showAccountModel(resolver, row.id, !row.shown)));
            if (!row.shown) continue;
            button(item, t(row.isDefault ? 'chatgpt.models.default' : 'chatgpt.models.make_default'), () => {
                if (!row.isDefault) change(() => setDefaultAccountModel(resolver, row.id));
            }, `pkm-chatgpt__default${row.isDefault ? ' is-default' : ''}`).setAttribute('aria-pressed', String(row.isDefault));
        }

        const more = list.createDiv({ cls: 'pkm-chatgpt__more-row' });
        button(more, showAll ? t('chatgpt.models.show_fewer') : t('chatgpt.models.show_all', { count: rows.length }), () => { showAll = !showAll; draw(); }, 'pkm-chatgpt__more');
        if (showAll) button(more, t('chatgpt.refresh_models'), reload, 'pkm-chatgpt__more');

        const helper = box.createDiv({ cls: 'pkm-chatgpt__helper' });
        const about = helper.createDiv({ cls: 'pkm-chatgpt__model-name' });
        about.createSpan({ text: t('chatgpt.models.helper') });
        about.createEl('small', { text: t('chatgpt.models.helper_desc') });
        const select = helper.createEl('select', { cls: 'dropdown', attr: { 'aria-label': t('chatgpt.models.helper') } });
        const chosen = helperAccountModel(resolver) ?? '';
        select.createEl('option', { value: '', text: t('chatgpt.models.helper_none') });
        for (const model of models) select.createEl('option', { value: model.id, text: model.name || model.id });
        if (chosen && !models.some(model => model.id === chosen)) select.createEl('option', { value: chosen, text: chosen });
        select.value = chosen;
        select.addEventListener('change', () => change(() => setHelperAccountModel(resolver, select.value || null)));
    };

    const draw = (): void => {
        const { activeElement } = box.ownerDocument ?? {};
        const focused = activeElement && box.contains(activeElement) ? activeElement.getAttribute('data-model') : null;
        box.empty();
        drawCard();
        if (account.state() === 'available') drawModels(account.models() ?? []);
        if (focused) Array.from(box.querySelectorAll<HTMLElement>('[data-model]')).find(el => el.getAttribute('data-model') === focused)?.focus({ preventScroll: true });
    };
    return followAccount(account, box, draw);
}
