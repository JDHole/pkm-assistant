import { bindSessionMessageId, sessionMessageId } from '../../memory/index.js';

/** Remove incomplete tool exchanges before restoring them into the rolling window. */
export function normalizeRestoredTranscript<T extends {
    role: string;
    content: string;
    toolCallId?: string;
    toolCalls?: { id: string }[];
}>(messages: T[]): { messages: T[]; omitted: number } {
    const pending = new Map<string, { messageIndex: number; callIndex: number }>();
    const answered = new Set<string>();
    const acceptedResults = new Set<number>();
    messages.forEach((message, messageIndex) => {
        if (message.role === 'assistant') {
            message.toolCalls?.forEach((call, callIndex) => {
                if (call.id) pending.set(call.id, { messageIndex, callIndex });
            });
        } else if (message.role === 'tool' && message.toolCallId) {
            const parent = pending.get(message.toolCallId);
            if (parent) {
                answered.add(`${parent.messageIndex}:${parent.callIndex}`);
                acceptedResults.add(messageIndex);
                pending.delete(message.toolCallId);
            }
        }
    });

    let omitted = 0;
    const normalized: T[] = [];
    messages.forEach((message, messageIndex) => {
        if (message.role === 'tool' && !acceptedResults.has(messageIndex)) {
            omitted++;
            return;
        }
        if (message.role === 'assistant' && message.toolCalls) {
            const calls = message.toolCalls.filter((_, index) => answered.has(`${messageIndex}:${index}`));
            omitted += message.toolCalls.length - calls.length;
            if (calls.length !== message.toolCalls.length) {
                const copy = { ...message };
                // Ta sama wiadomość: z nowym identyfikatorem następny zapis dopisałby ją do pliku drugi raz.
                bindSessionMessageId(copy, sessionMessageId(message));
                if (calls.length) copy.toolCalls = calls;
                else delete copy.toolCalls;
                normalized.push(copy);
                return;
            }
        }
        normalized.push(message);
    });
    return { messages: normalized, omitted };
}
