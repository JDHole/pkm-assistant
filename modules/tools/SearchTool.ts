/**
 * SearchTool — jedno narzędzie `search`.
 *
 * Konsoliduje 12 dawnych narzędzi retrieval (vault_search/grep/semantic/glob/
 * filter_yaml/links + memory_* analogi + memory_sessions/summaries) w JEDNO.
 *
 * Silnik: `RetrievalEngine.runSearch()` z modules/memory (RRF keyword+semantic,
 * excerpt z dysku, scope vault/memory). Tool = thin wrapper: buduje engine z
 * kontekstu pluginu, sanityzuje folder, bramkuje uprawnienie pamięci (fail-closed),
 * dokłada uczciwą notę degradacji semantyki.
 */

import { tm } from '../../core/i18n/index.js';
import { RetrievalEngine, EmbeddingHelper } from '../memory/index.js';
import { searchVectorTopK } from '../embedding/index.js';
import { emptySearchNote, retryStem, stemRetryNote } from './searchHints.js';
import { validateVaultFolder, invocationHasAdminAccess, getInvocationAgentName } from './vault_path_validator.js';
import type { AgentIdentityLike } from './vault_path_validator.js';
import { log } from '../../core/utils/Logger.js';
import { draftSearchBase } from './draftToolHost.js';
import { runTextSearch } from './TextSearch.js';
import type { BuiltinToolExecutionContext } from './ToolRegistry.js';

type SemanticScope = 'vault' | 'memory';

/** Filtry kandydatów (`where`) wg `inputSchema`.
 * `export` zdjęty — homonim z `modules/memory/RetrievalEngine.ts:120`
 * (ten sam identyfikator, inny kształt); zero konsumentów tej lokalnej definicji poza plikiem. */
interface SearchWhere {
    path?: string;
    folder?: string;
    glob?: string;
    yaml?: Record<string, unknown>;
    links_to?: string;
    links_from?: string;
}

/** Argumenty `search` wg `inputSchema`. */
export interface SearchToolArgs {
    query?: unknown;
    scope?: string;
    where?: unknown;
    mode?: string;
    limit?: number;
    _invocationAgentName?: unknown;
    /** Zaufany znacznik z `MCPClient`/`SubAgentRunner` — patrz `resolveSearchScope`. */
    _invocationDelegationDepth?: unknown;
    [extra: string]: unknown;
}

/** Agent w zakresie, jaki czyta to narzędzie: tożsamość + bramka pamięci. */
interface SearchToolAgent extends AgentIdentityLike {
    permissions?: { memory?: unknown; guidance_mode?: unknown } | null;
}

/** Minimalny widok AgentManagera. Wszystko opcjonalne — wołane defensywnie (`?.`). */
interface SearchToolAgentManager {
    getActiveAgent?(): SearchToolAgent | null | undefined;
    getAgent?(name: string | null): SearchToolAgent | null | undefined;
    getAgentMemory?(name: string): unknown;
    getActiveMemory?(): unknown;
}

/**
 * Minimalny widok pluginu. `oramaDb` publikuje `VaultIndexer` — `null` = tylko keyword.
 * Status indeksera odróżnia brak trafień od niedostępnej semantyki.
 */
export interface SearchToolPlugin {
    app?: { vault?: unknown; metadataCache?: unknown } | null;
    env?: unknown;
    oramaDb?: unknown;
    vaultIndexer?: { getStatus?: () => { status?: string } | null | undefined } | null;
    agentManager?: SearchToolAgentManager | null;
}

function resolveAgentMemory(plugin: SearchToolPlugin | null | undefined, agentName: string | null): unknown {
    const am = plugin?.agentManager;
    if (!am) return null;
    // FAIL-CLOSED — patrz komentarz w ReadTool.getInvocationMemory.
    return (agentName ? am.getAgentMemory?.(agentName) : am.getActiveMemory?.()) || null;
}

/**
 * Decyzja o ZAKRESIE `search`, w tej samej formie dla bramki (`contextExtractor`) i dla
 * wykonania (`execute`) — JEDNA funkcja, DWÓCH wołaczy, żeby obie strony nigdy nie oceniły
 * innego zakresu dla tego samego wywołania (patrz gotcha "bramka i zlew oglądają jeden ciąg",
 * `modules/tools/CLAUDE.md`).
 *
 * `source` mówi DLACZEGO padł dany zakres:
 * - `'explicit'` — model podał `scope:"vault"` albo `scope:"memory"` wprost. Zachowanie
 *   BEZ ZMIAN (włącznie z bramkami fail-closed dla `scope:"memory"` — `denied_memory`/`no_agent`
 *   liczą się dalej w `execute`, ta funkcja ich nie powiela).
 * - `'default'` — brak `scope` (albo nierozpoznana wartość, np. literówka `"Vault"`) i wołający
 *   ma czynną pamięć → **nowy default: pamięć wołającego agenta**, nie notatki usera.
 * - `'default_fallback'` — brak `scope`, ale domyślna pamięć nie ma sensu dla TEGO wywołania →
 *   spadek na `vault`, z powodem:
 *   - `'sub_agent'` — wywołanie z wnętrza sub-agenta (`_invocationDelegationDepth > 0`, zaufany
 *     znacznik wstrzykiwany przez `MCPClient.ts`/`SubAgentRunner.ts`). Sub nie ma własnej
 *     szuflady pamięci — jego robota to notatki usera; rama suba każe mu podać `scope="memory"`
 *     jawnie, gdy naprawdę chce pamięć rodzica (`modules/sub-agents/framePrompt.ts`).
 *   - `'memory_off'` — agent (ta sama tożsamość i ten sam warunek, co bramka `denied_memory`
 *     w `execute`) ma `permissions.memory === false`. Fallback na `vault` zamiast odmowy —
 *     domyślne wywołanie bez `scope` ma dalej znaleźć notatki usera, nie zwrócić błąd.
 *   - `'no_memory'` — `resolveAgentMemory` nie znalazła pamięci (brak `agentManagera` albo brak
 *     wpisu dla tożsamości). Bez tego domyślne `search` kończyłoby się `no_agent`.
 *
 * Tożsamość wołającego liczy WYŁĄCZNIE `getInvocationAgentName` (ten sam kanon co reszta
 * modułu) — zero nowego zjazdu na "aktywnego agenta".
 */
export type SearchScopeDecision =
    | { scope: 'vault' | 'memory'; source: 'explicit' }
    | { scope: 'memory'; source: 'default' }
    | { scope: 'vault'; source: 'default_fallback'; reason: 'sub_agent' | 'memory_off' | 'no_memory' };

export function resolveSearchScope(
    args: SearchToolArgs | null | undefined,
    plugin: SearchToolPlugin | null | undefined,
): SearchScopeDecision {
    if (args?.scope === 'vault' || args?.scope === 'memory') {
        return { scope: args.scope, source: 'explicit' };
    }

    const delegationDepth = args?._invocationDelegationDepth;
    if (typeof delegationDepth === 'number' && delegationDepth > 0) {
        return { scope: 'vault', source: 'default_fallback', reason: 'sub_agent' };
    }

    const agentManager = plugin?.agentManager;
    const invocationAgentName = getInvocationAgentName(args, agentManager);
    // Tożsamość i bramka `permissions.memory` — DOKŁADNIE ten sam warunek, co `denied_memory`
    // w `execute` (jawne `scope:"memory"`), żeby default i jawne wywołanie zgadzały się co do
    // tego, komu wolno dostać pamięć.
    const agent = agentManager?.getAgent?.(invocationAgentName) || agentManager?.getActiveAgent?.();
    if (agent?.permissions?.memory === false) {
        return { scope: 'vault', source: 'default_fallback', reason: 'memory_off' };
    }

    if (!resolveAgentMemory(plugin, invocationAgentName)) {
        return { scope: 'vault', source: 'default_fallback', reason: 'no_memory' };
    }

    return { scope: 'memory', source: 'default' };
}

/** Fragment `app`, z którego silnik bierze kandydatów w scope=vault. */
interface EngineAppView {
    vault: {
        getMarkdownFiles?: () => Array<{ path: string }>;
        getAbstractFileByPath?: (path: string) => unknown;
        cachedRead?: (file: unknown) => Promise<string>;
    };
    metadataCache?: unknown;
}

/**
 * Silnik tnie wyniki do `limit` i z tego samego zbioru liczy `total`, więc filtr dostępu musi
 * stać PRZED nim: kandydaci z indeksu plików i trafienia semantyczne.
 */
function accessScopedDeps(app: EngineAppView, filterByAccess: NonNullable<BuiltinToolExecutionContext['filterByAccess']>) {
    const { vault } = app;
    return {
        app: {
            vault: {
                getMarkdownFiles: vault.getMarkdownFiles && (() => filterByAccess(vault.getMarkdownFiles!())),
                getAbstractFileByPath: vault.getAbstractFileByPath?.bind(vault),
                cachedRead: vault.cachedRead?.bind(vault),
            },
            metadataCache: app.metadataCache,
        },
        vectorSearch: async (...[db, vector, options]: Parameters<typeof searchVectorTopK>) => {
            const found = await searchVectorTopK(db, vector, options);
            const pathOf = (hit: (typeof found.hits)[number]): string => {
                const doc: unknown = hit.document;
                return doc && typeof doc === 'object' && 'path' in doc && typeof doc.path === 'string' ? doc.path : '';
            };
            const visible = new Set(filterByAccess(found.hits.map(pathOf).filter(Boolean)));
            return { ...found, hits: found.hits.filter(hit => visible.has(pathOf(hit))) };
        },
    };
}

/** Czy folder istnieje w przeszukanym hostcie i wołający może go widzieć (podpowiedź po pustym wyniku). */
async function folderAccessibleForHint(
    plugin: SearchToolPlugin | undefined,
    folder: string,
    context: BuiltinToolExecutionContext | undefined,
): Promise<boolean> {
    const vault = plugin?.app?.vault as {
        getAbstractFileByPath?: (path: string) => unknown;
        adapter?: { exists?: (path: string) => Promise<boolean> };
    } | null | undefined;
    if (!vault) return false;
    let exists = false;
    if (typeof vault.getAbstractFileByPath === 'function') {
        try { exists = !!vault.getAbstractFileByPath(folder); } catch { exists = false; }
    }
    if (!exists && typeof vault.adapter?.exists === 'function') {
        try { exists = await vault.adapter.exists(folder); } catch { exists = false; }
    }
    if (!exists) return false;
    try {
        if (typeof context?.filterByAccess === 'function') return context.filterByAccess([folder]).length > 0;
        if (typeof context?.authorizeFileRead === 'function') return context.authorizeFileRead(folder).allowed === true;
    } catch { return false; }
    return false;
}

/** Treść przeczytana przez pierwsze wyszukiwanie; replay czyta wyłącznie z niej. */
type EngineReadSource =
    | { kind: 'capture'; contents: Map<string, string> }
    | { kind: 'replay'; contents: Map<string, string> };

function filePathOf(value: unknown): string | null {
    return value && typeof value === 'object' && 'path' in value && typeof value.path === 'string' ? value.path : null;
}

/**
 * Wariant `accessScopedDeps`, który przy pierwszym szukaniu zapamiętuje treści,
 * a przy ponowieniu oddaje je bez dotykania vaulta (brak treści kończy się błędem
 * przechwyconym przez silnik jako brak treści, nie odczytem z dysku).
 */
function engineReadDeps(
    app: EngineAppView,
    filterByAccess: BuiltinToolExecutionContext['filterByAccess'] | undefined,
    reads: EngineReadSource,
) {
    const { vault } = app;
    const rawCachedRead = vault.cachedRead?.bind(vault);
    const cachedRead = rawCachedRead
        ? async (file: unknown): Promise<string> => {
            const path = filePathOf(file);
            if (reads.kind === 'replay') {
                if (path === null || !reads.contents.has(path)) throw new Error('Replay read unavailable');
                return reads.contents.get(path) as string;
            }
            const content = await rawCachedRead(file);
            if (path !== null) reads.contents.set(path, content);
            return content;
        }
        : undefined;
    const getMarkdownFiles = vault.getMarkdownFiles && (() =>
        filterByAccess ? filterByAccess(vault.getMarkdownFiles!()) : vault.getMarkdownFiles!());
    return {
        app: {
            vault: {
                getMarkdownFiles,
                getAbstractFileByPath: vault.getAbstractFileByPath?.bind(vault),
                cachedRead,
            },
            metadataCache: app.metadataCache,
        },
        ...(filterByAccess ? {
            vectorSearch: async (...[db, vector, options]: Parameters<typeof searchVectorTopK>) => {
                const found = await searchVectorTopK(db, vector, options);
                const pathOf = (hit: (typeof found.hits)[number]): string => {
                    const doc: unknown = hit.document;
                    return doc && typeof doc === 'object' && 'path' in doc && typeof doc.path === 'string' ? doc.path : '';
                };
                const visible = new Set(filterByAccess(found.hits.map(pathOf).filter(Boolean)));
                return { ...found, hits: found.hits.filter(hit => visible.has(pathOf(hit))) };
            },
        } : {}),
    };
}

/** Ponowienie czyta wyłącznie z zapamiętanej treści - adapter nie może dotknąć vaulta. */
function replayVault() {
    return {
        adapter: {
            read: async (): Promise<string> => { throw new Error('Replay must not read the vault'); },
            list: async (): Promise<null> => null,
            exists: async (): Promise<boolean> => false,
        },
    };
}

/** Replay nie może zależeć od ścieżek, których pierwsze wyszukiwanie nie przeczytało przez API. */
function canCaptureReads(plugin: SearchToolPlugin, where: SearchWhere): boolean {
    const app = plugin?.app;
    const vault = app?.vault as { cachedRead?: unknown; getAbstractFileByPath?: unknown; getMarkdownFiles?: unknown } | undefined;
    if (!app || typeof vault?.cachedRead !== 'function' || typeof vault?.getAbstractFileByPath !== 'function'
        || typeof vault?.getMarkdownFiles !== 'function') return false;
    const cache = app.metadataCache as { resolvedLinks?: unknown } | null | undefined;
    if (!cache || typeof cache !== 'object') return false;
    return !((where.links_from || where.links_to) && !cache.resolvedLinks);
}

/** Buduje RetrievalEngine podpięty pod kontekst pluginu dla danego scope. */
function buildEngine(
    plugin: SearchToolPlugin,
    scope: SemanticScope,
    agentName: string | null,
    includeHiddenVault = false,
    filterByAccess?: BuiltinToolExecutionContext['filterByAccess'],
    reads?: EngineReadSource,
) {
    const app = plugin?.app || null;
    const vault = app?.vault;
    if (!vault) throw new Error('Vault unavailable');
    const embeddingHelper = plugin?.env ? new EmbeddingHelper(plugin.env) : null;
    const oramaDb = plugin?.oramaDb || null; // publikowany przez VaultIndexer; null → keyword only
    const agentMemory = scope === 'memory' ? resolveAgentMemory(plugin, agentName) : null;
    // app przekazujemy zawsze — scope=vault jest API-first (getMarkdownFiles/metadataCache),
    // scope=memory i tak spada na adapter (pamięć poza indeksem Obsidiana).
    // `RetrievalEngine` mieszka jeszcze w JS — argumenty przechodzą przez asercję do jego
    // luźnego kontraktu; kształt jest sprawdzony po stronie silnika.
    const scoped = reads
        ? engineReadDeps(app as unknown as EngineAppView, filterByAccess, reads)
        : scope === 'vault' && filterByAccess
            ? accessScopedDeps(app as unknown as EngineAppView, filterByAccess)
            : { app };
    return new RetrievalEngine({
        ...scoped,
        vault: reads?.kind === 'replay' ? replayVault() : vault,
        embeddingHelper, oramaDb, agentMemory, includeHiddenVault,
    } as never);
}

export function createSearchTool() {
    return {
        name: 'search',
        get description() { return tm('mcp.search.desc'); },
        get inputSchema() {
            return {
                type: 'object',
                properties: {
                    query: { type: 'string', description: tm('mcp.search.param.query') },
                    scope: { type: 'string', enum: ['vault', 'memory'], description: tm('mcp.search.param.scope') },
                    where: {
                        type: 'object',
                        description: tm('mcp.search.param.where'),
                        properties: {
                            path: { type: 'string', description: tm('mcp.search.param.where.path') },
                            folder: { type: 'string', description: tm('mcp.search.param.where.folder') },
                            glob: { type: 'string', description: tm('mcp.search.param.where.glob') },
                            yaml: { type: 'object', description: tm('mcp.search.param.where.yaml') },
                            links_to: { type: 'string', description: tm('mcp.search.param.where.links_to') },
                            links_from: { type: 'string', description: tm('mcp.search.param.where.links_from') }
                        }
                    },
                    mode: { type: 'string', enum: ['auto', 'keyword', 'semantic', 'text'], description: tm('mcp.search.param.mode') },
                    limit: { type: 'number', description: tm('mcp.search.param.limit') }
                }
            };
        },
        // targetPath dla AccessGuard: memory (jawne albo domyślne) → '' (bramkuje osobno
        // permission pamięci); vault → folder. `resolveSearchScope` jest TĄ SAMĄ funkcją, którą
        // woła `execute` — bramka i egzekucja nie mogą ocenić różny zakres dla tego samego
        // wywołania. Args docierają tu już PO nadpisaniu zaufanych znaczników przez `MCPClient`
        // (`_extractToolContext` woła `contextExtractor` na `argsWithContext`), więc
        // `_invocationDelegationDepth`/`_invocationAgentName` w worku są zaufane.
        contextExtractor: (args: SearchToolArgs, ctx: { plugin?: SearchToolPlugin | null }) => ({
            targetPath: args?.mode === 'text' && args?.scope === 'vault'
                ? ((args.where as SearchWhere)?.path || (args.where as SearchWhere)?.folder || '')
                : resolveSearchScope(args, ctx?.plugin).scope === 'memory'
                ? ''
                : ((args?.where as SearchWhere)?.folder || '')
        }),
        execute: async (args: SearchToolArgs, _app: unknown, plugin: SearchToolPlugin, context?: BuiltinToolExecutionContext) => {
            try {
                if (args?.mode === 'text') {
                    if (args.scope !== 'vault') return { success: false, code: 'invalid_args', isError: true };
                    return await runTextSearch(args, plugin?.app?.vault, context);
                }
                const decision = resolveSearchScope(args, plugin);
                log.debug('SearchTool', 'scope decision', decision);
                const scope: SemanticScope = decision.scope;
                const where: SearchWhere = (args?.where && typeof args.where === 'object' && !Array.isArray(args.where)) ? { ...args.where } : {};
                const agentManager = plugin?.agentManager;
                const invocationAgentName = getInvocationAgentName(args, agentManager);
                const adminAccess = invocationHasAdminAccess(args, plugin);

                // Bramka pamięci — fail-closed: scope=memory wymaga uprawnienia memory agenta.
                // Dla domyślnego memory (`decision.source === 'default'`) ten warunek jest z
                // KONSTRUKCJI zawsze fałszywy — `resolveSearchScope` już sprawdziła to samo
                // uprawnienie i spadłaby na `vault`, gdyby było wyłączone. Bramka zostaje mimo
                // to JEDNYM miejscem tej reguły (nie dwiema kopiami), więc jawne
                // `scope:"memory"` z wyłączonym uprawnieniem dalej kończy się `denied_memory`.
                if (scope === 'memory') {
                    const agent = agentManager?.getAgent?.(invocationAgentName) || agentManager?.getActiveAgent?.();
                    if (agent?.permissions?.memory === false) {
                        return { success: false, error: tm('mcp.search.denied_memory') };
                    }
                }

                // Sanityzacja folderu (tylko vault).
                if (scope === 'vault' && where.folder) {
                    const validation = validateVaultFolder(where.folder, { adminAccess });
                    if (!validation.ok) return { success: false, error: tm('mcp.search.invalid_folder') };
                    where.folder = validation.safePath;
                }

                const basePlugin = scope === 'vault' ? draftSearchBase(plugin) : undefined;
                const overlayAuto = basePlugin && !['keyword', 'semantic'].includes(args.mode ?? 'auto');
                const firstPlugin = basePlugin && args.mode === 'semantic' ? basePlugin : plugin;
                const query = typeof args?.query === 'string' ? args.query : '';
                const stem = scope === 'vault' && !adminAccess ? retryStem(query) : undefined;
                const reads: EngineReadSource | undefined = stem && canCaptureReads(firstPlugin, where)
                    ? { kind: 'capture', contents: new Map() } : undefined;
                const engine = buildEngine(firstPlugin, scope, invocationAgentName, adminAccess,
                    context?.filterByAccess, reads);
                if (scope === 'memory' && !engine.agentMemory) {
                    return { success: false, error: tm('mcp.search.no_agent') };
                }

                const r = await engine.runSearch({
                    query: args?.query,
                    scope,
                    where,
                    mode: overlayAuto ? 'keyword' : args?.mode,
                    limit: args?.limit
                } as never);

                // Nota degradacji: semantyka była oczekiwana ale niedostępna/pusta.
                // Indeks, który odpowiedział i nie jest w budowie ani w błędzie, działa: brak trafień
                // (także dlatego, że wszystkie są niewidoczne) to nie degradacja i noty nie ma.
                const indexStatus = plugin?.vaultIndexer?.getStatus?.()?.status;
                const indexWorked = r.semantic.ran && indexStatus !== 'building' && indexStatus !== 'error';
                const wordsOnly = r.semantic.requested && !r.semantic.used && !indexWorked;

                // Jedno ponowienie rdzeniem, wyłącznie na treści przeczytanej przez pierwsze szukanie.
                let outcome = r;
                let retriedStem: string | undefined;
                if (reads && stem && r.total === 0 && !r.scan?.truncated && !context?.shouldAbort()) {
                    const replay = buildEngine(firstPlugin, scope, invocationAgentName, adminAccess,
                        context?.filterByAccess, { kind: 'replay', contents: reads.contents });
                    const retried = await replay.runSearch({ query: stem, scope, where, mode: 'keyword', limit: args?.limit } as never);
                    if (retried.total > 0) {
                        outcome = retried;
                        retriedStem = stem;
                    }
                }

                // `runSearch` niesie opcjonalne `scan: {candidates, scanned, truncated}`
                // WYŁĄCZNIE gdy skan keyword był obcięty sufitem 300 kandydatów — bez
                // przekazania tego dalej agent nie wie, że nie widział całego vaulta. Odczyt
                // Pole jest nieobecne po pełnym skanie.
                const scan = outcome.scan;
                let hint: string | undefined;
                if (scope === 'vault' && outcome.total === 0 && !scan?.truncated && !context?.shouldAbort()) {
                    const folderAccessible = where.folder
                        ? await folderAccessibleForHint(firstPlugin, where.folder, context)
                        : false;
                    hint = emptySearchNote(query.trim(), where.folder, {
                        folderAccessible,
                        hasList: context?.hasTool?.('list') === true,
                    });
                }
                const note = [
                    retriedStem ? stemRetryNote(query, retriedStem) : undefined,
                    hint,
                    wordsOnly ? tm('mcp.semantic.words_only') : undefined,
                    scope === 'vault' && outcome.results.length > 0 && context?.hasTool?.('write') === true
                        ? tm('mcp.search.read_before_change')
                        : undefined,
                ].filter(Boolean).join('\n');

                return {
                    success: true,
                    query,
                    scope,
                    mode_used: outcome.mode_used,
                    results: outcome.results,
                    total: outcome.total,
                    ...(outcome.total > outcome.results.length ? { truncated: true } : {}),
                    // Model ma dostać wprost, że domyślne (bez `scope`) wywołanie przeszukało
                    // TYLKO pamięć — pusty wynik stąd nie znaczy "notatki nie ma w vaultcie".
                    // Jawne `scope` (memory albo vault) tego pola NIE dostaje — wynik zostaje
                    // bajtowo identyczny jak dziś.
                    ...(decision.source === 'default' ? { scope_hint: tm('mcp.search.scope_hint_default_memory') } : {}),
                    ...(note ? { note } : {}),
                    ...(basePlugin && args.mode === 'semantic' ? { draft_note: tm('mcp.search.draft_semantic') } : {}),
                    ...(overlayAuto ? { draft_note: tm('mcp.search.draft_auto') } : {}),
                    ...(scan ? { scan } : {})
                };
            } catch (e) {
                log.error('SearchTool', 'Error:', e);
                return { success: false, error: (e as Error).message };
            }
        }
    };
}
