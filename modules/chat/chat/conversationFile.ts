/**
 * @module conversationFile
 * Co okno rozmowy wie o swoim pliku. Okno się skraca, a plik ma mieć wszystko, więc tej wiedzy nie da się
 * odczytać z samych `messages`.
 *
 * Bez `obsidian` i bez I/O: pisze `chat_session.ts`, okno i tura tylko zgłaszają, co się stało.
 */
import { sessionMessageId } from '../../memory/index.js';

class ConversationFile {
    /** Wiadomości, które zastąpiło streszczenie. Przycięte bez streszczenia tu nie trafiają: nic o nich nie mówi. */
    readonly replaced = new Set<string>();

    noteReplaced(messages: readonly object[]): void {
        for (const message of messages) this.replaced.add(sessionMessageId(message));
    }
}

const files = new WeakMap<object, ConversationFile>();

export function conversationFile(window: object): ConversationFile {
    let file = files.get(window);
    if (!file) files.set(window, file = new ConversationFile());
    return file;
}

export function forgetConversationFile(window: object): void {
    files.delete(window);
}
