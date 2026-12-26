import { SessionWriteConsent, hostWindow } from '../../core/index.js';

/**
 * Pamięć „co model przeczytał w całości" per sesja i właściciel (agent albo bieg pomocnika).
 * Dziedziczy po SessionWriteConsent, więc czat czyszcząc zgodę sesyjną
 * (`sessionWriteConsent.clearSession(path)`) czyści razem i tę pamięć.
 * Wyłącznie RAM - nic nie trafia na dysk.
 */
export class ReadBeforeWriteMemory extends SessionWriteConsent {
    private readonly reads = new Map<string, Map<string, Map<string, ReadCoverage>>>();

    private bucket(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        runId: string | null | undefined,
        create: boolean,
    ): Map<string, ReadCoverage> | null {
        if (!sessionKey || !agentName) return null;
        const owner = runId ? `${agentName}::${runId}` : agentName;
        let byOwner = this.reads.get(sessionKey);
        if (!byOwner) {
            if (!create) return null;
            byOwner = new Map();
            this.reads.set(sessionKey, byOwner);
        }
        let byPath = byOwner.get(owner);
        if (!byPath) {
            if (!create) return null;
            byPath = new Map();
            byOwner.set(owner, byPath);
        }
        return byPath;
    }

    /** Cały plik przeczytany jednym odczytem albo zapisany w całości przez model. */
    recordFull(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        path: string | null | undefined,
        version: string | null | undefined,
        runId?: string | null,
    ): void {
        if (!path || !version) return;
        const byPath = this.bucket(sessionKey, agentName, runId, true);
        if (!byPath) return;
        byPath.set(path, { version, ranges: [[0, Number.MAX_SAFE_INTEGER]], complete: true });
    }

    /** Jedna strona czytana przez `read`; komplet dopiero gdy strony pokrywają całą treść. */
    recordPage(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        path: string | null | undefined,
        page: ReadPageInfo,
        runId?: string | null,
    ): void {
        if (!path || !page.version) return;
        if (![page.offset, page.contentLength, page.sourceLength].every(value => Number.isFinite(value) && value >= 0)) return;
        const byPath = this.bucket(sessionKey, agentName, runId, true);
        if (!byPath) return;
        const previous = byPath.get(path);
        if (previous && previous.version === page.version && previous.complete) return;
        const ranges = previous && previous.version === page.version
            ? [...previous.ranges, [page.offset, page.offset + page.contentLength] as [number, number]]
            : [[page.offset, page.offset + page.contentLength] as [number, number]];
        const merged = mergeRanges(ranges);
        const complete = coversFromZero(merged, page.sourceLength);
        byPath.set(path, { version: page.version, ranges: merged, complete });
    }

    /**
     * Migawka stanu wiedzy o jednym pliku, robiona synchronicznie na wejściu wywołania.
     * Decyzja o `replace` opiera się na tym, co model wiedział PRZED wydaniem polecenia,
     * nie na odczytach równoległych z tej samej tury.
     */
    snapshot(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        path: string | null | undefined,
        runId?: string | null,
    ): ReadSnapshot | null {
        if (!path) return null;
        const record = this.bucket(sessionKey, agentName, runId, false)?.get(path);
        return record ? { version: record.version, complete: record.complete } : null;
    }

    isFullyRead(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        path: string | null | undefined,
        currentVersion: string,
        runId?: string | null,
    ): boolean {
        if (!path) return false;
        const record = this.bucket(sessionKey, agentName, runId, false)?.get(path);
        return !!record && record.complete && record.version === currentVersion;
    }

    forget(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        path: string | null | undefined,
        runId?: string | null,
    ): void {
        if (!path) return;
        this.bucket(sessionKey, agentName, runId, false)?.delete(path);
    }

    override clearSession(sessionKey: string | null | undefined): void {
        super.clearSession(sessionKey);
        if (sessionKey) this.reads.delete(sessionKey);
    }

    override clear(): void {
        super.clear();
        this.reads.clear();
    }
}

export type CanonicalWriteMode = 'create' | 'append' | 'prepend' | 'replace' | 'patch';

/** Normalizuje `mode` zapisu przed ochroną i zapisem; `null` = nieznany tryb. */
export function normalizeWriteMode(raw: unknown): CanonicalWriteMode | null {
    if (raw === undefined || raw === null) return 'replace';
    if (typeof raw !== 'string') return null;
    const lowered = raw.trim().toLowerCase();
    if (lowered === 'overwrite') return 'replace';
    if (lowered === 'create' || lowered === 'append' || lowered === 'prepend' || lowered === 'replace' || lowered === 'patch') {
        return lowered;
    }
    return null;
}

export type ReadSnapshot = { version: string; complete: boolean };

type ReadCoverage = { version: string; ranges: Array<[number, number]>; complete: boolean };

export interface ReadPageInfo {
    version: string;
    sourceLength: number;
    offset: number;
    contentLength: number;
    hasMore: boolean;
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
    const sorted = ranges.filter(([start, end]) => end >= start).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: Array<[number, number]> = [];
    for (const [start, end] of sorted) {
        const last = merged[merged.length - 1];
        if (last && start <= last[1]) last[1] = Math.max(last[1], end);
        else merged.push([start, end]);
    }
    return merged;
}

function coversFromZero(ranges: Array<[number, number]>, length: number): boolean {
    if (length === 0) return ranges.length === 0 || ranges[0]![0] === 0;
    let reach = 0;
    for (const [start, end] of ranges) {
        if (start > reach) return false;
        if (end > reach) reach = end;
        if (reach >= length) return true;
    }
    return reach >= length;
}

/** SHA-256 w tym samym formacie co `source_version` z `ReadTool` (scope vault). */
export async function vaultContentVersion(path: string, content: string): Promise<string> {
    const subtle = hostWindow?.crypto?.subtle;
    if (!subtle) throw new Error('Web Crypto is unavailable');
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`vault\0${path}\0${content}`));
    return `sha256:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}
