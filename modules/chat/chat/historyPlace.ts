/**
 * Gdzie ma stanąć rozmowa po przerysowaniu historii na komputerze i tablecie.
 *
 * Zapamiętana liczba pikseli nie wystarcza: przerysowana rozmowa ma zwinięte bloki, a markdown, obrazy
 * i osadzenia dostają wysokość dopiero później. Dlatego pamiętamy miejsce (koniec albo wiadomość, którą
 * user czytał) i pilnujemy go przy każdej zmianie wysokości, aż user sam ruszy listę.
 *
 * Miejsce należy do okna rozmowy, jak podążanie za odpowiedzią (`answerScroll.ts`). Telefon ma własną
 * drogę: `phoneHistoryScroll.ts`.
 */
import { Platform } from 'obsidian';
import { endFollowing, isAtBottom, isFollowingAnswer } from './answerScroll.js';
import type { ChatViewLike } from './chatViewShape.js';

/** `top` zostaje na wypadek, gdy wiadomości już nie ma, bo okno rozmowy zostało skrócone. */
interface ReadingPlace { message: object | null; offset: number; top: number }
/** `answer` = początek ostatniej odpowiedzi, tak samo jak po odpowiedzi skończonej na oczach usera. */
type HistoryPlace = 'bottom' | 'answer' | ReadingPlace;
interface Hold { place: HistoryPlace; standing(): boolean; release(): void }

const places = new WeakMap<object, HistoryPlace>();
const holds = new WeakMap<ChatViewLike, Hold>();
const messageOf = new WeakMap<Element, object>();

/** Dymek narysowany z tej wiadomości; po przerysowaniu nowy dymek dostaje tę samą wiadomość. */
export function noteMessageElement(bubble: Element | null, message: object | undefined): void {
    if (bubble && message) messageOf.set(bubble, message);
}

/** Od góry treści listy. `offsetTop` pomija animację wejścia dymka, a `getBoundingClientRect` nie. */
function topOf(el: HTMLElement, messages: HTMLElement): number {
    let top = 0;
    for (let node: HTMLElement | null = el; node && node !== messages; node = node.offsetParent as HTMLElement | null) top += node.offsetTop;
    return top;
}

/** Czytany jest tekst, a kafelki nad nim po przerysowaniu są zwinięte, więc odległość liczymy od tekstu. */
function textOf(bubble: Element): HTMLElement {
    return (Array.from(bubble.children).filter(el => el.classList.contains('cs-message__text')).at(-1) ?? bubble) as HTMLElement;
}

/** Pierwsza wiadomość, która zaczyna się na ekranie, a w środku długiej ta, która go wypełnia. */
function readingPlace(messages: HTMLElement): ReadingPlace {
    const top = messages.scrollTop || 0;
    const place: ReadingPlace = { message: null, offset: 0, top };
    for (const bubble of Array.from(messages.children ?? [])) {
        const message = messageOf.get(bubble);
        const offset = message ? topOf(textOf(bubble), messages) - top : NaN;
        if (!message || !Number.isFinite(offset)) continue;
        if (offset >= messages.clientHeight) break;
        Object.assign(place, { message, offset });
        if (offset >= 0) break;
    }
    return place;
}

function topFor(place: HistoryPlace, messages: HTMLElement): number {
    const end = messages.scrollHeight - messages.clientHeight;
    if (place === 'bottom') return end;
    const bubbles = Array.from(messages.children);
    const target = place === 'answer' ? bubbles.filter(el => el.classList.contains('cs-message--agent')).at(-1)
        : bubbles.find(el => place.message && messageOf.get(el) === place.message);
    const wanted = !target ? (place === 'answer' ? end : place.top)
        : place === 'answer' ? topOf(target as HTMLElement, messages) : topOf(textOf(target), messages) - place.offset;
    return Math.max(0, Math.min(Number.isFinite(wanted) ? wanted : end, end));
}

/** Przed zejściem z rozmowy: nietknięte przez usera miejsce zostaje, inaczej liczy się to, co widać. */
export function rememberHistoryPlace(view: ChatViewLike): void {
    const messages = view.messages_container;
    if (Platform.isPhone || !messages) return;
    const hold = holds.get(view);
    places.set(view.rollingWindow, hold?.standing() ? hold.place
        : isFollowingAnswer(view) || isAtBottom(messages) ? 'bottom' : readingPlace(messages));
}

/** Odpowiedź przyszła, gdy rozmowa była w tle: po powrocie pokaż jej początek. */
export function showAnswerNext(view: ChatViewLike): void {
    endFollowing(view);
    places.set(view.rollingWindow, 'answer');
}

/** Na końcu czeka coś, co user ma zobaczyć: ważniejsze niż miejsce, w którym czytał. */
export function showEndNext(view: ChatViewLike): void {
    places.set(view.rollingWindow, 'bottom');
}

/** Koniec pilnowania: user przejął listę, przewija ją co innego albo historia rysuje się od nowa. */
export function releaseHistoryPlace(view: ChatViewLike): void {
    holds.get(view)?.release();
}

/** Widok sam zjeżdża na dół: pilnowany koniec zostaje, każde inne miejsce traci ważność. */
export function releaseUnlessBottom(view: ChatViewLike): void {
    if (holds.get(view)?.place !== 'bottom') releaseHistoryPlace(view);
}

/**
 * Ustaw świeżo narysowaną historię w zapamiętanym miejscu, a bez niego na końcu, i pilnuj go dalej.
 * Wołać zaraz po synchronicznej części `render_messages`, bo obserwowane są dymki, które wtedy stoją.
 *
 * @param rendered - koniec rysowania; wystarcza tam, gdzie nie ma `ResizeObserver`
 */
export function holdHistoryPlace(view: ChatViewLike, rendered?: Promise<unknown>): void {
    releaseHistoryPlace(view);
    const messages = view.messages_container, window = view.rollingWindow;
    if (Platform.isPhone || !messages || !window.messages.length) return;
    const place = places.get(window) ?? 'bottom';
    let lastTop: number | null = null;
    // Cofnięcie bez zdarzenia wejścia (suwak, szukanie). Skrócona treść też cofa listę, ale zostawia ją na dole.
    const standing = () => lastTop === null || messages.scrollTop >= lastTop - 1 || isAtBottom(messages);
    const settle = () => {
        if (holds.get(view) !== hold) return;
        if (view.messages_container !== messages || view.rollingWindow !== window) { hold.release(); return; }
        // Schowany panel nie ma wymiarów; obserwator odezwie się, gdy wróci.
        if (!messages.clientHeight) { lastTop = null; return; }
        if (place === 'bottom' && !standing()) { hold.release(); return; }
        const top = topFor(place, messages);
        // `scroll-behavior: smooth` animowałby zwykłe przypisanie do celu, który za chwilę jest nieaktualny.
        if (Math.abs(messages.scrollTop - top) >= 1) messages.scrollTo({ top, behavior: 'instant' });
        lastTop = messages.scrollTop;
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(settle);
    const release = () => {
        if (holds.get(view) === hold) holds.delete(view);
        observer?.disconnect();
        for (const event of READER_EVENTS) messages.removeEventListener(event, release);
    };
    const hold: Hold = { place, standing: () => place !== 'bottom' || standing(), release };
    holds.set(view, hold);
    for (const event of READER_EVENTS) messages.addEventListener(event, release, { passive: true });
    settle();
    // Sama lista daje znać o szerokości panelu i o miejscu zarezerwowanym pod polem.
    for (const el of [messages, ...Array.from(messages.children)]) observer?.observe(el);
    void rendered?.then(settle);
}

const READER_EVENTS = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;
