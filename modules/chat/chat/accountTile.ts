/**
 * Kafelek w rozmowie, gdy ChatGPT odmówił: limit, brak logowania, brak zgody na plan. Rozpoznajemy go wyłącznie
 * po kodzie błędu. Nie mówimy, kiedy limit wróci, bo serwer tego nie podaje.
 */
import { Notice } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import { getAccountSignIn, hasSignedInSince, openChatGptUsage } from '../../models/index.js';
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
/** Te znikają same po nowym logowaniu; limitu ono nie zmienia. */
const FIXED_BY_SIGN_IN: ReadonlySet<AccountProblemKind> = new Set<AccountProblemKind>(['session', 'signed_out', 'plan_off']);

export interface AccountProblem {
    kind: AccountProblemKind;
    /** Logowanie, z którym poszło odrzucone żądanie. Serwer potrafi odrzucić konto, które tu nadal wygląda na działające. */
    signIn: string | null;
}

const shownTiles = new WeakMap<ChatViewLike, Map<HTMLElement, AccountProblem>>();

/** Znak logowania do zapamiętania przy wysyłaniu żądania. */
export function currentSignIn(view: Pick<ChatViewLike, 'plugin'>): string | null {
    return getAccountSignIn(view.plugin, 'chatgpt');
}

/** @param signIn - logowanie z chwili wysłania; odmowa potrafi przyjść już po następnym */
export function accountProblem(error: unknown, signIn: string | null): AccountProblem | null {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
    if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(KIND_BY_CODE, code)) return null;
    return { kind: KIND_BY_CODE[code], signIn };
}

/** Prośba o logowanie, po której ktoś się już zalogował. */
export function isSettled(view: Pick<ChatViewLike, 'plugin'>, { kind, signIn }: AccountProblem): boolean {
    return FIXED_BY_SIGN_IN.has(kind) && hasSignedInSince(view.plugin, 'chatgpt', signIn);
}

export function sayAccountWorks(): void {
    new Notice(t('chat.account.signed_in'));
}

export function accountProblemText(kind: AccountProblemKind): string {
    return `${t(`chat.account.${kind}.title`)}. ${t(`chat.account.${kind}.text`)}`;
}

export function buildAccountTile(view: ChatViewLike, problem: AccountProblem): HTMLElement {
    const { kind } = problem;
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
    const tiles = shownTiles.get(view) ?? new Map<HTMLElement, AccountProblem>();
    shownTiles.set(view, tiles.set(tile, problem));
    return tile;
}

/** Nowa wiadomość unieważnia stare odmowy. */
export function clearAccountTiles(view: ChatViewLike): void {
    removeTiles(view, () => true);
}

/** Po zmianie konta: zdejmij prośby o logowanie, które są już załatwione, i powiedz, co dalej. */
export function settleAccountTiles(view: ChatViewLike): void {
    if (removeTiles(view, problem => isSettled(view, problem))) sayAccountWorks();
}

/** `true` = zniknął kafelek, który użytkownik miał przed oczami; przerysowana historia zdejmuje je sama. */
function removeTiles(view: ChatViewLike, matches: (problem: AccountProblem) => boolean): boolean {
    const tiles = shownTiles.get(view);
    let removed = false;
    for (const [tile, problem] of tiles ?? []) {
        if (!matches(problem)) continue;
        removed ||= !!tile.parentElement;
        tile.remove();
        tiles!.delete(tile);
    }
    return removed;
}
