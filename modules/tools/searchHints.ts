import { tm } from '../../core/i18n/index.js';

export function firstWordStem(query: string): string {
    const words = query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    const word = (words.find(word => word.length > 3) ?? words[0] ?? '').toLowerCase();
    return word.length > 6 ? word.slice(0, -2) : word.length > 4 ? word.slice(0, -1) : word;
}

export interface EmptySearchOptions {
    /** Folder istnieje i agent może go widzieć (inaczej zostaje ostrożne `(it may not exist)`). */
    folderAccessible?: boolean;
    /** Czy wołający ma dostępne narzędzie `list`. */
    hasList?: boolean;
}

export function emptySearchNote(query: string, folder?: string, options: EmptySearchOptions = {}): string | undefined {
    if (folder) {
        if (options.folderAccessible) {
            const hasList = options.hasList === true;
            if (query) {
                return tm(hasList ? 'mcp.search.empty_folder_visible' : 'mcp.search.empty_folder_visible_no_list', { folder, query });
            }
            return tm(hasList ? 'mcp.search.empty_folder_visible_no_query' : 'mcp.search.empty_folder_visible_no_query_no_list', { folder });
        }
        return tm('mcp.search.empty_folder', { folder });
    }
    const trimmed = query.trim();
    const stem = firstWordStem(trimmed);
    if (!stem) return undefined;
    if (!/\s/.test(trimmed) && stem === trimmed.toLowerCase()) {
        return tm('mcp.search.empty_word_no_stem', { query: trimmed });
    }
    return tm(/\s/.test(trimmed) ? 'mcp.search.empty_phrase' : 'mcp.search.empty_word', { query: trimmed, stem });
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
