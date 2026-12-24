/** Napis "Using ChatGPT plan" nad polem: tylko gdy następna wiadomość pójdzie z planu ChatGPT. */
import { t } from '../../../core/i18n/index.js';
import { openChatGptUsage, usesAccount } from '../../models/index.js';
import type { CurrentModel } from './modelChoice.js';
import type { ChatViewLike } from './chatViewShape.js';

export function usesChatGptPlan(current: Pick<CurrentModel, 'platform' | 'availability'> | null): boolean {
    return !!current && usesAccount(current.platform) && current.availability === 'available';
}

/** Stoi między rozmową a polem. Cały jest guzikiem, żeby na telefonie dało się w niego trafić. */
export function renderPlanLine(main: HTMLElement): HTMLElement {
    const line = main.createEl('button', { cls: 'cs-plan-line is-hidden', attr: { type: 'button' } });
    // Znak ChatGPT z zatwierdzonych materiałów OpenAI stanąłby przed tym napisem.
    line.createSpan({ text: t('chatgpt.using_plan') });
    line.createSpan({ text: '·', attr: { 'aria-hidden': 'true' } });
    line.createSpan({ cls: 'cs-plan-line__link', text: t('chatgpt.manage_usage') });
    line.addEventListener('click', openChatGptUsage);
    return line;
}

/** Tyle zajmuje napis na telefonie po odjęciu ujemnych marginesów i tyle ma zostać rozmowy (`chat_view.css`). */
const LINE_ROOM_PX = 25;
const MESSAGES_ROOM_PX = 44;

/**
 * Dodatki nad polem (załączniki, zadania) same się skurczą, więc liczy się tylko to, co się nie kurczy.
 * Suma części, nie wysokość panelu: ta ma górną granicę, a nadmiar z niego wystaje.
 */
export function hasRoomForPlanLine(mainHeight: number, parts: Iterable<Pick<HTMLElement, 'offsetHeight' | 'classList'>>): boolean {
    let fixed = 0;
    for (const part of parts) if (!part.classList.contains('cs-input-extras')) fixed += part.offsetHeight;
    return mainHeight - fixed >= MESSAGES_ROOM_PX + LINE_ROOM_PX;
}

/** Telefon: gdy klawiatura i długi tekst zabierają cały ekran, napis ustępuje, żeby nie zepchnąć Wyślij i Stop. */
export function keepSendAbovePlanLine(line: HTMLElement, panel: HTMLElement): void {
    const main = panel.parentElement;
    if (!main || typeof ResizeObserver === 'undefined') return;
    // Części czytamy za każdym razem, bo pasek kolejki dochodzi później; o jego przyjściu mówi wysokość panelu.
    const parts = () => Array.from(panel.children) as HTMLElement[];
    const observer = new ResizeObserver(() => { line.classList.toggle('is-squeezed', !hasRoomForPlanLine(main.clientHeight, parts())); });
    for (const el of [main, panel, ...parts()]) observer.observe(el);
}

export function syncPlanLine(view: Pick<ChatViewLike, '_planLine'>, current: CurrentModel | null): void {
    view._planLine?.classList.toggle('is-hidden', !usesChatGptPlan(current));
}
