/**
 * Myślenie w historii rozmowy, którą prowadziło więcej niż jeden model.
 *
 * `reasoning_content` jest prywatnym śladem modelu, który je napisał. Odsyłamy je tylko jemu:
 * cudze nie pomaga, zajmuje okno, a część dostawców odbija nieznane pole błędem 400.
 */
import type { ModelRef, OpenAiRequestMessage } from './contracts.js';

/** Kto napisał wiadomość; `platform: null` = stary zapis bez dostawcy. */
export interface MessageAuthor {
    platform: string | null;
    model: string;
}

export function isForeignReasoning(author: MessageAuthor, target: ModelRef): boolean {
    if (author.platform !== target.platform) return true;
    // Modele DeepSeek dzielą jeden protokół myślenia; za pośrednikiem i na hoście lokalnym
    // ten sam dostawca nie znaczy ten sam model.
    return target.platform !== 'deepseek' && author.model !== target.model;
}

/**
 * Czy model żąda odesłania myślenia z KAŻDEJ wcześniejszej odpowiedzi, gdy żądanie niesie narzędzia
 * (https://api-docs.deepseek.com/guides/thinking_mode; brak = 400). `deepseek-chat` nie myśli
 * (nazwa wycofana 2026-07-24, zostaje w regule dla zapisanych ustawień).
 */
export function needsReasoningHistory(platform: string, model: string): boolean {
    return platform === 'deepseek' && model !== 'deepseek-chat';
}

/** Czy w historii jest odpowiedź asystenta bez myślenia. */
export function hasReasoningGap(messages: ReadonlyArray<Pick<OpenAiRequestMessage, 'role' | 'reasoning_content'>>): boolean {
    return messages.some(message => message.role === 'assistant' && !message.reasoning_content);
}
