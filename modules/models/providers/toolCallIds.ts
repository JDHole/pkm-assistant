/**
 * Identyfikatory wywołań narzędzi z cudzej historii w kształcie, który przyjmie dostawca docelowy.
 *
 * Zamiana zależy wyłącznie od treści transkryptu, a ten tylko rośnie, więc ten sam identyfikator
 * dostaje to samo imię w każdej turze (inaczej prefiks cache promptu przestawałby pasować).
 */
import type { OpenAiRequestMessage } from '../contracts.js';

/** Czego wymaga dostawca. Identyfikator, który już pasuje, zostaje bez zmian. */
export interface ToolIdRule {
    accepts: RegExp;
    /** Ile czytelnych znaków oryginału zostaje przed skrótem (skrót ma najwyżej 14 znaków). */
    readable: number;
    /** Skrót o dokładnie tej długości, bez czytelnej części. */
    exactLength?: number;
}

/** Wzór: https://platform.claude.com/docs/en/api/messages/create. Limit 64 znaków jest nasz. */
export const ANTHROPIC_TOOL_IDS: ToolIdRule = { accepts: /^[a-zA-Z0-9_-]{1,64}$/, readable: 32 };

/**
 * Dokumentacja OpenAI limitu nie podaje, ale API odbija dłuższe błędem `string_above_max_length`
 * „Expected a string with maximum length 40"
 * (https://forum.cursor.com/t/custom-azure-channels-cannot-use-tool/68877).
 */
export const OPENAI_TOOL_IDS: ToolIdRule = { accepts: /^[\s\S]{1,40}$/, readable: 25 };

/** „must be a-z, A-Z, 0-9, with a length of 9" (https://github.com/RooCodeInc/Roo-Code/pull/10102). */
export const MISTRAL_TOOL_IDS: ToolIdRule = { accepts: /^[a-zA-Z0-9]{9}$/, readable: 0, exactLength: 9 };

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

/**
 * Zamiennik dla każdej nazwy, której dostawca nie przyjmie. Pasujące zostają, a dwie różne nigdy nie
 * dostają tej samej: skrót liczy się z całej nazwy, a przy zderzeniu dochodzi sól.
 */
export function mapToAccepted(originals: readonly string[], rule: ToolIdRule): Map<string, string> {
    const taken = new Set(originals.filter(id => rule.accepts.test(id)));
    const mapped = new Map<string, string>();
    for (const id of originals) {
        if (rule.accepts.test(id) || mapped.has(id)) continue;
        const readable = id.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, rule.readable);
        let candidate = '';
        for (let salt = 0; !candidate || taken.has(candidate); salt++) {
            const short = hash(salt ? `${salt}:${id}` : id);
            candidate = rule.exactLength ? short.padEnd(rule.exactLength, '0').slice(0, rule.exactLength) : `${readable}_${short}`;
        }
        taken.add(candidate);
        mapped.set(id, candidate);
    }
    return mapped;
}

/** Tłumacz identyfikatorów jednego żądania; ta sama funkcja obsługuje wywołanie i jego wynik. */
export function createToolIdMapper(messages: readonly OpenAiRequestMessage[], rule: ToolIdRule): (id: string) => string {
    const originals: string[] = [];
    for (const message of messages) {
        for (const call of message?.tool_calls ?? []) if (call?.id) originals.push(call.id);
        if (message?.tool_call_id) originals.push(message.tool_call_id);
    }
    const mapped = mapToAccepted(originals, rule);
    return id => mapped.get(id) ?? id;
}

/** Transkrypt w kształcie OpenAI z identyfikatorami przyjmowanymi przez dostawcę; bez zmian = ta sama tablica. */
export function withAcceptedToolIds(messages: OpenAiRequestMessage[], rule: ToolIdRule): OpenAiRequestMessage[] {
    const toolId = createToolIdMapper(messages, rule);
    const fits = (id: unknown) => typeof id !== 'string' || toolId(id) === id;
    if (messages.every(message => fits(message.tool_call_id) && (message.tool_calls ?? []).every(call => fits(call.id)))) return messages;
    return messages.map(message => ({
        ...message,
        ...(typeof message.tool_call_id === 'string' ? { tool_call_id: toolId(message.tool_call_id) } : {}),
        ...(message.tool_calls ? { tool_calls: message.tool_calls.map(call => typeof call.id === 'string' ? { ...call, id: toolId(call.id) } : call) } : {}),
    }));
}
