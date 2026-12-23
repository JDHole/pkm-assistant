import type { ChatViewLike } from './chatViewShape.js';

const renders = new WeakMap<ChatViewLike, number>();

/** `render_messages` zgłasza każde przerysowanie historii. */
export function markHistoryRender(view: ChatViewLike): void {
    renders.set(view, historyRenderMark(view) + 1);
}

/**
 * Znacznik ostatniego przerysowania. Kto dopisuje wiadomość do okna i maluje ją dopiero po
 * `await`, bierze go PRZED dopisaniem: inny znacznik po `await` znaczy, że historia narysowała
 * tę wiadomość sama (szybkie A-B-A) i drugi dymek byłby dublem.
 */
export function historyRenderMark(view: ChatViewLike): number {
    return renders.get(view) ?? 0;
}
