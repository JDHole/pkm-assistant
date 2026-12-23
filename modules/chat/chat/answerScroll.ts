/**
 * Czy lista wiadomości idzie za odpowiedzią. Własna wysłana wiadomość włącza podążanie, przewinięcie
 * w górę je wyłącza, a powrót na dół włącza z powrotem. Bez żadnego z tych zdarzeń, a na telefonie
 * zawsze, decyduje dotychczasowa odległość od dołu (`scrollGeometry.ts`).
 *
 * Stan należy do rozmowy, nie do widoku: po powrocie na zakładkę w trakcie odpowiedzi jest ten sam.
 */
import { Platform } from 'obsidian';
import { followsChatBottom } from './scrollGeometry.js';
import type { ChatViewLike } from './chatViewShape.js';

const modes = new WeakMap<object, 'follow' | 'stay'>();
/** Tyle od dołu to nadal dół (ułamki pikseli, dosuwanie po zmianie wysokości pola). */
const AT_BOTTOM_PX = 24;
/** Tak długo po ruchu usera przewinięcie w górę uznajemy za jego. */
const USER_INPUT_MS = 1000;

type Scrolled = Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>;

export function isAtBottom(messages: Scrolled): boolean {
    return messages.scrollHeight - messages.scrollTop - messages.clientHeight <= AT_BOTTOM_PX;
}

export function followAnswer(view: ChatViewLike): void {
    if (!Platform.isPhone) modes.set(view.rollingWindow, 'follow');
}

export function isFollowingAnswer(view: ChatViewLike): boolean {
    return modes.get(view.rollingWindow) === 'follow';
}

export function hasLeftAnswer(view: ChatViewLike): boolean {
    return modes.get(view.rollingWindow) === 'stay';
}

/** Odpowiedź skończona i pokazana: dalej znowu decyduje odległość od dołu. */
export function endFollowing(view: ChatViewLike): void {
    modes.delete(view.rollingWindow);
}

export function shouldFollowAnswer(view: ChatViewLike): boolean {
    const mode = modes.get(view.rollingWindow);
    if (mode === 'follow') return true;
    return mode === 'stay' ? isAtBottom(view.messages_container) : followsChatBottom(view.messages_container);
}

/** Przewinięcie usera poznajemy po ruchu wejścia, bo listę przewija też samo malowanie odpowiedzi. */
export function watchAnswerScroll(view: ChatViewLike): void {
    if (Platform.isPhone) return;
    const messages = view.messages_container;
    let lastTop = messages.scrollTop, lastInput = -Infinity, holding = false;
    const input = () => { lastInput = Date.now(); };
    const passive = { passive: true };
    messages.addEventListener('wheel', event => {
        input();
        if (event.deltaY >= 0 || messages.scrollTop <= 0) return;
        // Kółko nad przewiniętym blokiem w środku wiadomości porusza tylko tym blokiem.
        for (let el = event.target as HTMLElement | null; el && el !== messages; el = el.parentElement) if (el.scrollTop > 0) return;
        modes.set(view.rollingWindow, 'stay');
    }, passive);
    messages.addEventListener('touchmove', input, passive);
    messages.addEventListener('keydown', input);
    // Ciągnięty suwak przewijania nie wysyła niczego poza `scroll`, aż mysz wróci nad treść.
    messages.addEventListener('pointerdown', () => { holding = true; });
    messages.addEventListener('pointermove', event => { if (!event.buttons) holding = false; }, passive);
    for (const type of ['pointerup', 'pointercancel'] as const) messages.addEventListener(type, () => { holding = false; });
    messages.addEventListener('scroll', () => {
        const up = messages.scrollTop < lastTop - 1;
        lastTop = messages.scrollTop;
        if (isAtBottom(messages)) {
            if (hasLeftAnswer(view)) followAnswer(view);
        } else if (up && (holding || Date.now() - lastInput < USER_INPUT_MS)) modes.set(view.rollingWindow, 'stay');
    }, passive);
}
