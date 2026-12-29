import { tm } from '../../core/i18n/index.js';

/**
 * Rdzeń zapytania: z NAJDŁUŻSZEGO słowa mającego co najmniej 4 litery (nie z pierwszego).
 * Krótkie słowa ("jest", "do") nie dają fałszywego rdzenia.
 */
export function firstWordStem(query: string): string {
    const words = query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    let longest = '';
    for (const word of words) {
        const letters = word.match(/\p{L}/gu)?.length ?? 0;
        if (letters < 4) continue;
        if (!longest || word.length > longest.length) longest = word;
    }
    const word = longest.toLowerCase();
    if (!word) return '';
    return word.length > 6 ? word.slice(0, -2) : word.length > 4 ? word.slice(0, -1) : word;
}

export interface EmptySearchOptions {
    /** Folder istnieje i agent może go widzieć (inaczej zostaje ostrożne `(it may not exist)`). */
    folderAccessible?: boolean;
    /** Czy wołający ma dostępne narzędzie `list`. */
    hasList?: boolean;
    /** Aktywne filtry poza folderem: where.path, where.glob, where.yaml, where.links_to, where.links_from. */
    filters?: string[];
    /** Rdzeń, który to samo wywołanie już sprawdziło (nie radzimy szukać go drugi raz). */
    stem?: string;
    /** Ucięty skan: powiedz, że przeszukano tylko część zbioru. */
    truncated?: { scanned: number; candidates: number };
}

function filteredNote(query: string, filters: string[], stem?: string): string {
    const names = filters.join(', ');
    if (!query) return tm('mcp.search.empty_filtered_no_query', { filters: names });
    if (stem) return tm('mcp.search.empty_filtered_stem', { query, stem, filters: names });
    return tm('mcp.search.empty_filtered', { query, filters: names });
}

export function emptySearchNote(query: string, folder?: string, options: EmptySearchOptions = {}): string | undefined {
    const trimmed = query.trim();
    const filters = options.filters ?? [];
    if (options.truncated) {
        return folder
            ? tm('mcp.search.empty_partial_folder', { folder, ...options.truncated })
            : tm('mcp.search.empty_partial', options.truncated);
    }
    if (folder) {
        if (filters.length > 0) return filteredNote(trimmed, ['where.folder', ...filters], options.stem);
        if (options.folderAccessible) {
            const hasList = options.hasList === true;
            if (trimmed) {
                return tm(hasList ? 'mcp.search.empty_folder_visible' : 'mcp.search.empty_folder_visible_no_list', { folder, query: trimmed });
            }
            return tm(hasList ? 'mcp.search.empty_folder_visible_no_query' : 'mcp.search.empty_folder_visible_no_query_no_list', { folder });
        }
        return tm('mcp.search.empty_folder', { folder });
    }
    if (filters.length > 0) return filteredNote(trimmed, filters, options.stem);
    if (!trimmed) return undefined;
    if (options.stem) return tm('mcp.search.empty_with_stem', { query: trimmed, stem: options.stem });
    const stem = firstWordStem(trimmed);
    if (!/\s/.test(trimmed) && (!stem || stem === trimmed.toLowerCase())) {
        return tm('mcp.search.empty_word_no_stem', { query: trimmed });
    }
    if (/\s/.test(trimmed)) {
        return stem
            ? tm('mcp.search.empty_phrase', { query: trimmed, stem })
            : tm('mcp.search.empty_word_no_stem', { query: trimmed });
    }
    return tm('mcp.search.empty_word', { query: trimmed, stem });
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
