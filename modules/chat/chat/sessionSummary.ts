/**
 * sessionSummary - streszczenie starej rozmowy robione na miejscu, gdy nie ma jeszcze gotowego.
 *
 * Prompt kompresji (`Summarizer`), nie prompt podsumowań L1: tu chodzi o to, żeby agent mógł
 * ciągnąć rozmowę (stan pracy, otwarte wątki), a `summary_prompt` opisuje syntezę pięciu sesji.
 * Materiał i podział są wspólne z L1 (`conversationTurns`/`splitConversation` w memory). Dłuższa
 * rozmowa idzie częściami przez „poprzednie podsumowanie", czyli tak, jak działa kompresja okna.
 *
 * Bez `obsidian` i bez zapisów: wynik trafia wyłącznie do okna rozmowy, nie do `summaries/L1`.
 */
import { conversationCharBudget, splitConversation, streamToComplete } from '../../memory/index.js';
import type { ConversationTurn, StreamChatModelLike, StreamToCompleteOptions } from '../../memory/index.js';
import { parseMemoryCandidates } from './memoryCandidates.js';
import { Summarizer } from './Summarizer.js';

export interface SessionSummaryOptions {
    model: StreamChatModelLike;
    /** rozstrzygnięty `compression_prompt`; puste = fabryczny */
    compressionPrompt?: string;
    /** plik rozmowy, podawany agentowi w stopce streszczenia */
    sessionPath?: string;
    stream?: StreamToCompleteOptions;
    /** wołane po KAŻDYM zapytaniu */
    onUsage?: (usage: unknown) => void;
}

/**
 * Części rozmowy; ich liczba = liczba zapytań do modelu, którą okno pokazuje przed kliknięciem.
 * Budżet części: mniejsza z wartości `pkmAssistant.maxContextTokens` i znanego okna modelu.
 */
export function sessionSummaryParts(turns: readonly ConversationTurn[], maxContextTokens?: number, modelContextTokens?: number): ConversationTurn[][] {
    return splitConversation(turns, conversationCharBudget(maxContextTokens, modelContextTokens));
}

/** Streszcza całą rozmowę, część po części. Rzuca przy pustej rozmowie, błędzie, zwisie, przerwaniu i pustej odpowiedzi. */
export async function summarizeConversation(parts: readonly ConversationTurn[][], options: SessionSummaryOptions): Promise<string> {
    const { model, compressionPrompt, sessionPath, stream, onUsage } = options;
    if (parts.length === 0) throw new Error('No conversation to summarize');
    const summarizer = new Summarizer({ compressionPrompt });
    let summary = '';
    for (const part of parts) {
        const prompt = summarizer.getSummaryPrompt(part, summary, { sessionPath });
        const { text, usage } = await streamToComplete(model, [{ role: 'user', content: prompt }], stream);
        onUsage?.(usage);
        // Kandydatów pamięci nie zapisujemy: rozmowa zostaje na dysku i dalej czeka na konsolidację.
        summary = parseMemoryCandidates(text).summary.trim();
        if (!summary) throw new Error('Empty conversation summary');
    }
    return summary;
}
