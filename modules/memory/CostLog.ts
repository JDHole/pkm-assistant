/**
 * CostLog - append-only JSONL log per LLM call.
 *
 * Path: `.pkm-assistant/cost_log.jsonl` (per-vault, NIE per-agent - global view).
 *
 * Zapisuje minimalne entries dla archivist runs + przyszłych sub-agentów.
 *
 * Entry shape:
 *   {
 *     ts: ISO8601,
 *     agent: "Jaskier",
 *     role: "prep-memory",
 *     model: "claude-haiku-4-5",
 *     input_tokens: 8500,
 *     output_tokens: 220,
 *     cost_usd: 0.0012,
 *     session_id?: "2026-04-27_...",
 *     status: "ok" | "error",
 *     error?: "msg"
 *   }
 */

import { log } from '../../core/utils/Logger.js';
import { ensureAdapterFolder, probeFile, readIfExists } from '../../core/index.js';

const COST_LOG_PATH = '.pkm-assistant/cost_log.jsonl';

/**
 * Krótki, czytelny opis `cause` z `readIfExists` - do wklejenia w komunikat
 * warn zamiast suchego „nie mogę odczytać X" bez powodu. Ta sama logika
 * co `causeText` w `AgentMemory.ts` - duplikat świadomy, bez zależności od runtime pamięci.
 */
function causeText(cause: unknown): string {
    if (cause instanceof Error) return cause.message;
    if (cause === undefined) return 'brak szczegółów — adapter bez metody read()';
    return _rawToString(cause);
}

/**
 * Osobna funkcja graniczna: dopiero jej wywołanie resetuje zawężenie TS z powrotem do gołego
 * `unknown`, więc `String()` tutaj nie zgłasza no-base-to-string (ten sam wzorzec co
 * `_safeStringify` w `core/utils/errorUtils.ts`).
 */
function _rawToString(value: unknown): string {
    return String(value);
}

/**
 * Approximate USD cost per 1M tokens (input/output).
 * Used as fallback when LLM API doesn't return cost.
 * Claude, Gemini i gpt-4o: ceny z 2026-04. Reszta OpenAI: cennik OpenAI z 2026-12-25.
 * Te same nazwy z abonamentu ChatGPT nic nie kosztują: o tym decyduje wołacz, nie tabela.
 */
const PRICE_PER_M: Record<string, { input: number; output: number }> = {
    'claude-haiku-4-5': { input: 1.0, output: 5.0 },
    'claude-sonnet-4-6': { input: 3.0, output: 15.0 },
    'claude-opus-4-7':   { input: 15.0, output: 75.0 },
    'gpt-4o':            { input: 2.5, output: 10.0 },
    'gpt-4o-mini':       { input: 0.15, output: 0.6 },
    'gpt-6.3-astra':     { input: 8, output: 40 },
    'gpt-6.2-astra':     { input: 8, output: 40 },
    'gpt-6-astra':       { input: 10, output: 50 },
    'gpt-6.2-sol':       { input: 2, output: 10 },
    'gpt-6.1-sol':       { input: 2, output: 10 },
    'gpt-6-sol':         { input: 2, output: 10 },
    'gpt-6.1-terra':     { input: 1, output: 5 },
    'gpt-6-luna':        { input: 0.1, output: 0.5 },
    'gpt-5.6-sol':       { input: 5, output: 30 },
    'gpt-5.6':           { input: 5, output: 30 }, // alias sol
    'gpt-5.6-terra':     { input: 2, output: 12 },
    'gpt-5.6-luna':      { input: 0.2, output: 1.2 },
    'gpt-5.5':           { input: 5, output: 30 },
    'gpt-5.5-pro':       { input: 30, output: 180 },
    'gpt-5.4':           { input: 2.5, output: 15 },
    'gpt-5.4-pro':       { input: 30, output: 180 },
    'gpt-5.4-mini':      { input: 0.75, output: 4.5 },
    'gpt-5.4-nano':      { input: 0.2, output: 1.25 },
    'gpt-5.3-codex':     { input: 1.75, output: 14 },
    'gpt-5.2':           { input: 1.75, output: 14 },
    'gpt-5.2-pro':       { input: 21, output: 168 },
    'gpt-5.1':           { input: 1.25, output: 10 },
    'chat-latest':       { input: 5, output: 30 },
    'gpt-4.1':           { input: 2, output: 8 },
    'gpt-4.1-mini':      { input: 0.4, output: 1.6 },
    'gemini-2.5-flash':  { input: 0.3, output: 2.5 },
    // Local models = $0
    'ollama':            { input: 0, output: 0 },
    'lm-studio':         { input: 0, output: 0 }
};

/** Ogon nazwy, który nie zmienia ceny modelu. */
const VARIANT_TAIL = /^-(?:\d|latest|preview)/;

/** Wejście szacunku kosztu - `model` bywa nieznane/puste i wtedy szacunek to 0. */
export interface CostEstimateInput {
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
}

export function estimateCostUsd({ model, inputTokens = 0, outputTokens = 0 }: CostEstimateInput): number {
    if (!model) return 0;
    const key = String(model).toLowerCase();
    let prices = PRICE_PER_M[key];
    if (!prices) {
        // Wariant z datą (np. "claude-haiku-4-5-20251001"). Najdłuższy klucz, bo "gpt-4o-mini-..." zaczyna się
        // też od "gpt-4o". Każdy inny ogon ("gpt-6-sol-pro") to osobny model o cenie, której nie znamy.
        const matched = Object.keys(PRICE_PER_M)
            .filter(k => key.startsWith(k) && VARIANT_TAIL.test(key.slice(k.length)))
            .sort((a, b) => b.length - a.length)[0];
        if (matched) prices = PRICE_PER_M[matched];
    }
    if (!prices) return 0; // unknown model
    return (inputTokens / 1_000_000) * prices.input + (outputTokens / 1_000_000) * prices.output;
}

/** Adapter FS vaulta w zakresie potrzebnym logowi kosztów (typowany strukturalnie). */
export interface CostLogVaultLike {
    adapter: {
        exists(path: string): Promise<boolean>;
        read(path: string): Promise<string>;
        write(path: string, data: string): Promise<void>;
        append?(path: string, data: string): Promise<void>;
        mkdir?(path: string): Promise<void>;
    };
}

/** Wpis podawany przez wołacza - wszystko opcjonalne, `append` normalizuje braki. */
export interface CostLogEntryInput {
    agent?: string;
    role?: string;
    model?: string;
    input_tokens?: number;
    output_tokens?: number;
    cached_tokens?: number;
    savings_usd?: number;
    cache?: { cached_tokens?: number; savings_usd?: number } | null;
    cost_usd?: number;
    session_id?: string;
    /** w praktyce `'ok'` albo `'error'`; kontrakt zostaje `string` (wołacze są w .js) */
    status?: string;
    error?: unknown;
}

/** Wiersz realnie zapisany do JSONL (wynik normalizacji). */
export interface CostLogRecord {
    ts: string;
    agent: string;
    role: string;
    model: string;
    input_tokens: number;
    output_tokens: number;
    cached_tokens: number;
    savings_usd: number;
    cost_usd: number;
    session_id?: string;
    status: string;
    error?: string;
}

// Callers create short-lived CostLog instances. Share the same adapter/path queue,
// as AgentMemory does, without retaining adapters after their vault is closed.
const writeQueues = new WeakMap<CostLogVaultLike['adapter'], Map<string, Promise<void>>>();

/** Only recover complete adjacent JSON objects; never salvage a partial line. */
function parseCostLine(line: string): unknown[] {
    try { return [JSON.parse(line)]; } catch { /* try missing newlines */ }
    if (!line.startsWith('{') || !line.endsWith('}')) return [];
    const parts: string[] = [];
    let depth = 0;
    let quoted = false;
    let escaped = false;
    let start = 0;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{') depth++;
        else if (char === '}') {
            depth--;
            if (depth === 0) {
                parts.push(line.slice(start, i + 1));
                start = i + 1;
                if (start < line.length && line[start] !== '{') return [];
            }
        }
    }
    if (parts.length < 2 || start !== line.length) return [];
    try { return parts.map((part): unknown => JSON.parse(part)); } catch { return []; }
}

export class CostLog {
    // `declare` = sama deklaracja typu, zero emitu.
    declare vault: CostLogVaultLike;
    declare path: string;

    constructor(vault: CostLogVaultLike) {
        this.vault = vault;
        this.path = COST_LOG_PATH;
    }

    /**
     * Append one cost entry to JSONL.
     * Best-effort - błąd zapisu loguje warn ale NIE rzuca (cost log to nie krytyczna ścieżka).
     */
    async append(entry: CostLogEntryInput = {}): Promise<CostLogRecord> {
        const ts = new Date().toISOString();
        const safe: CostLogRecord = {
            ts,
            agent: entry.agent || '?',
            role: entry.role || '?',
            model: entry.model || '?',
            input_tokens: Number(entry.input_tokens) || 0,
            output_tokens: Number(entry.output_tokens) || 0,
            cached_tokens: Number(entry.cached_tokens) || Number(entry.cache?.cached_tokens) || 0,
            savings_usd: Number(entry.savings_usd) || Number(entry.cache?.savings_usd) || 0,
            cost_usd: typeof entry.cost_usd === 'number'
                ? entry.cost_usd
                : estimateCostUsd({
                    model: entry.model,
                    inputTokens: entry.input_tokens || 0,
                    outputTokens: entry.output_tokens || 0
                }),
            ...(entry.session_id ? { session_id: entry.session_id } : {}),
            status: entry.status || 'ok',
            ...(entry.error ? { error: _rawToString(entry.error).slice(0, 500) } : {})
        };
        const line = JSON.stringify(safe) + '\n';
        try {
            await this._enqueueWrite(() => this._appendLine(line));
        } catch (e) {
            log.warn('CostLog', 'append failed (non-fatal):', e);
        }
        return safe;
    }

    private _enqueueWrite(fn: () => Promise<void>): Promise<void> {
        let queues = writeQueues.get(this.vault.adapter);
        if (!queues) {
            queues = new Map();
            writeQueues.set(this.vault.adapter, queues);
        }
        const path = this.path;
        const prev = queues.get(path) || Promise.resolve();
        const run = prev.then(fn, fn);
        const tail = run.then(() => {}, () => {});
        queues.set(path, tail);
        void tail.then(() => {
            if (queues.get(path) === tail) queues.delete(path);
        });
        return run;
    }

    private async _appendLine(line: string): Promise<void> {
        const adapter = this.vault.adapter;
        if (typeof adapter.append === 'function') {
            try {
                await adapter.append(this.path, line);
            } catch (e) {
                // Same missing-file distinction as AgentMemory._appendSessionFile.
                // Never fall back to rewriting an existing/uncertain file after failure.
                if ((await probeFile(adapter, this.path)) !== 'missing') throw e;
                await ensureAdapterFolder(adapter, this.path.slice(0, this.path.lastIndexOf('/')));
                await adapter.write(this.path, line);
            }
            return;
        }
        // Self-append: jak `AgentMemory.appendBrainLog` - `readIfExists` czyta
        // najpierw, więc kłamiący `exists()` (Dysk Google) nie może przepchnąć kodu w
        // gałąź „pierwszy wpis" i nadpisać dotychczasowego dziennika kosztów jedną linią.
        const probe = await readIfExists(this.vault.adapter, this.path);
        if (probe.state === 'unreadable') {
            // Best-effort, jak reszta klasy: pomijamy TEN wpis zamiast ryzykować nadpisanie.
            log.warn('CostLog', `append: nie mogę odczytać ${this.path}, pomijam ten wpis (${causeText(probe.cause)})`);
            return;
        }
        const existing = probe.state === 'content' ? probe.content : '';
        await this.vault.adapter.write(this.path, existing + line);
    }

    /**
     * Read all entries (parsed). Z17 modal użyje do agregacji.
     * Best-effort - corrupt lines skipowane.
     */
    async readAll(): Promise<unknown[]> {
        try {
            if (!(await this.vault.adapter.exists(this.path))) return [];
            const content = await this.vault.adapter.read(this.path);
            const entries: unknown[] = [];
            for (const line of content.split('\n')) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                for (const entry of parseCostLine(trimmed)) entries.push(entry);
            }
            return entries;
        } catch (e) {
            log.warn('CostLog', 'readAll failed:', e);
            return [];
        }
    }
}
