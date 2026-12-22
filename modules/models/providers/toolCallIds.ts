/**
 * Identyfikatory wywołań narzędzi z cudzej historii w kształcie, który przyjmie Anthropic:
 * `^[a-zA-Z0-9_-]+$` (https://platform.claude.com/docs/en/api/messages/create) i najwyżej 64 znaki.
 *
 * Zamiana zależy wyłącznie od treści transkryptu, a ten tylko rośnie, więc ten sam identyfikator
 * dostaje to samo imię w każdej turze (inaczej prefiks cache promptu przestawałby pasować).
 */
import type { OpenAiRequestMessage } from '../contracts.js';

const MAX_LENGTH = 64;
const ALLOWED = /^[a-zA-Z0-9_-]{1,64}$/;

function hash(text: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    }
    return h1.toString(36) + h2.toString(36);
}

/** Tłumacz identyfikatorów jednego żądania; ta sama funkcja obsługuje wywołanie i jego wynik. */
export function createToolIdMapper(messages: readonly OpenAiRequestMessage[]): (id: string) => string {
    const originals: string[] = [];
    for (const message of messages) {
        for (const call of message?.tool_calls ?? []) if (typeof call?.id === 'string') originals.push(call.id);
        if (typeof message?.tool_call_id === 'string') originals.push(message.tool_call_id);
    }
    const taken = new Set(originals.filter(id => ALLOWED.test(id)));
    const mapped = new Map<string, string>();
    for (const id of originals) {
        if (!id || ALLOWED.test(id) || mapped.has(id)) continue;
        const readable = id.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32);
        let candidate = '';
        for (let salt = 0; !candidate || taken.has(candidate); salt++) {
            candidate = `${readable}_${hash(salt ? `${salt}:${id}` : id)}`.slice(0, MAX_LENGTH);
        }
        taken.add(candidate);
        mapped.set(id, candidate);
    }
    return id => mapped.get(id) ?? id;
}
