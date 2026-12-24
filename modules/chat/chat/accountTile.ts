/**
 * Kafelek w rozmowie, gdy ChatGPT odmówił: limit, brak logowania, brak zgody na plan. Rozpoznajemy go wyłącznie
 * po kodzie błędu. Nie mówimy, kiedy limit wróci, bo serwer tego nie podaje.
 */
import { Notice } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import { getModelAvailability, openChatGptUsage } from '../../models/index.js';
import type { ChatViewLike } from './chatViewShape.js';

export type AccountProblemKind = 'limit' | 'session' | 'signed_out' | 'plan_off' | 'not_eligible';

const KIND_BY_CODE: Readonly<Record<string, AccountProblemKind>> = {
    subscription_sharing_usage_limit_exceeded: 'limit',
    chatgpt_session_ended: 'session',
    subscription_sharing_invalid_user: 'session',
    chatgpt_signed_out: 'signed_out',
    chatgpt_plan_off: 'plan_off',
    subscription_sharing_user_not_eligible: 'not_eligible',
};

const CLS = 'cs-account-tile';
/** Te znikają same, gdy konto znów działa; limitu logowanie nie zmienia. */
const FIXED_BY_SIGN_IN: ReadonlySet<AccountProblemKind> = new Set<AccountProblemKind>(['session', 'signed_out', 'plan_off']);

const shownTiles = new WeakMap<ChatViewLike, Map<HTMLElement, AccountProblemKind>>();

export function accountProblem(error: unknown): AccountProblemKind | null {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
    return typeof code === 'string' && Object.prototype.hasOwnProperty.call(KIND_BY_CODE, code) ? KIND_BY_CODE[code] : null;
}

export function accountProblemText(kind: AccountProblemKind): string {
    return `${t(`chat.account.${kind}.title`)}. ${t(`chat.account.${kind}.text`)}`;
}

export function buildAccountTile(view: ChatViewLike, kind: AccountProblemKind): HTMLElement {
    const tile = createDiv({ cls: CLS, attr: { role: 'alert' } });
    tile.setAttribute('data-kind', kind);
    // Znak ChatGPT z zatwierdzonych materiałów OpenAI stanąłby przed tą nazwą.
    tile.createDiv({ cls: `${CLS}__brand`, text: 'ChatGPT' });
    tile.createDiv({ cls: `${CLS}__title`, text: t(`chat.account.${kind}.title`) });
    tile.createDiv({ cls: `${CLS}__text`, text: t(`chat.account.${kind}.text`) });
    const row = tile.createDiv({ cls: `${CLS}__buttons` });
    const button = (text: string, cls: string, onClick: () => void) => {
        row.createEl('button', { text, cls, attr: { type: 'button' } }).addEventListener('click', onClick);
    };
    if (kind === 'limit') button(t('chatgpt.manage_usage'), 'mod-cta', openChatGptUsage);
    if (FIXED_BY_SIGN_IN.has(kind)) button(t('chatgpt.continue'), `${CLS}__continue`, () => { view.plugin?.openChatGptSignIn?.(); });
    else button(t('chat.account.change_model'), '', () => { view._openModelChoice(); });
    const tiles = shownTiles.get(view) ?? new Map<HTMLElement, AccountProblemKind>();
    shownTiles.set(view, tiles.set(tile, kind));
    return tile;
}

/** Nowa wiadomość unieważnia stare odmowy. */
export function clearAccountTiles(view: ChatViewLike): void {
    removeTiles(view, () => true);
}

/** Po zmianie konta: zdejmij prośby o logowanie, które są już załatwione, i powiedz, co dalej. */
export function settleAccountTiles(view: ChatViewLike): void {
    if (getModelAvailability(view.plugin, 'chatgpt') !== 'available') return;
    if (removeTiles(view, kind => FIXED_BY_SIGN_IN.has(kind))) new Notice(t('chat.account.signed_in'));
}

/** `true` = zniknął kafelek, który użytkownik miał przed oczami; przerysowana historia zdejmuje je sama. */
function removeTiles(view: ChatViewLike, matches: (kind: AccountProblemKind) => boolean): boolean {
    const tiles = shownTiles.get(view);
    let removed = false;
    for (const [tile, kind] of tiles ?? []) {
        if (!matches(kind)) continue;
        removed ||= !!tile.parentElement;
        tile.remove();
        tiles!.delete(tile);
    }
    return removed;
}
