import { tm } from '../../core/i18n/index.js';

export function firstWordStem(query: string): string {
    const words = query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    const word = (words.find(word => word.length > 3) ?? words[0] ?? '').toLowerCase();
    return word.length > 6 ? word.slice(0, -2) : word.length > 4 ? word.slice(0, -1) : word;
}

export function emptySearchNote(query: string, folder?: string): string | undefined {
    if (folder) return tm('mcp.search.empty_folder', { folder });
    const stem = firstWordStem(query);
    if (!stem) return undefined;
    return tm(/\s/.test(query) ? 'mcp.search.empty_phrase' : 'mcp.search.empty_word', { query, stem });
}

/** Stem worth one retry: non-empty and different from the whole trimmed query. */
export function retryStem(query: string): string | undefined {
    const trimmed = query.trim();
    if (!trimmed) return undefined;
    const stem = firstWordStem(trimmed);
    return stem && stem !== trimmed.toLowerCase() ? stem : undefined;
}

export function stemRetryNote(query: string, stem: string): string {
    return tm('mcp.search.stem_retry', { query, stem });
}
