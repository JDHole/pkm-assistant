import { SessionWriteConsent, hostWindow } from '../../core/index.js';

/**
 * Pamięć „co model przeczytał w całości" per sesja i właściciel (agent albo bieg pomocnika).
 * Dziedziczy po SessionWriteConsent, więc czat czyszcząc zgodę sesyjną
 * (`sessionWriteConsent.clearSession(path)`) czyści razem i tę pamięć.
 * Wyłącznie RAM - nic nie trafia na dysk.
 */
export const MAX_READ_PATHS_PER_SESSION = 1000;

export class ReadBeforeWriteMemory extends SessionWriteConsent {
    private readonly reads = new Map<string, Map<string, Map<string, ReadCoverage>>>();
    /** sessionKey → (owner\0path) w kolejności zapisu: najstarsze na początku, do eviction. */
    private readonly order = new Map<string, Map<string, true>>();
    private readonly sessionEpochs = new Map<string, number>();
    private readonly runEpochs = new Map<string, number>();
    private globalEpoch = 0;

    private ownerKey(agentName: string, runId: string | null | undefined): string {
        return runId ? `${agentName}::${runId}` : agentName;
    }

    private bucket(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        runId: string | null | undefined,
        create: boolean,
    ): Map<string, ReadCoverage> | null {
        if (!sessionKey || !agentName) return null;
        const owner = this.ownerKey(agentName, runId);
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

    /** Znacznik czasu pamięci: spóźniony zapis z tokenem sprzed `clearSession`/`clear` jest ignorowany. */
    token(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        runId?: string | null,
    ): string | null {
        if (!sessionKey || !agentName) return null;
        const owner = this.ownerKey(agentName, runId);
        return `${this.globalEpoch}:${this.sessionEpochs.get(sessionKey) ?? 0}:${this.runEpochs.get(owner) ?? 0}`;
    }

    private tokenMatches(
        token: string | null | undefined,
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        runId: string | null | undefined,
    ): boolean {
        if (token === undefined) return true;
        return token === this.token(sessionKey, agentName, runId);
    }

    private trackPath(sessionKey: string, owner: string, path: string): void {
        let entries = this.order.get(sessionKey);
        if (!entries) {
            entries = new Map();
            this.order.set(sessionKey, entries);
        }
        const key = `${owner}\0${path}`;
        if (entries.has(key)) entries.delete(key);
        entries.set(key, true);
        // Map trzyma kolejność wstawiania, więc pierwszy klucz jest najstarszy.
        for (const oldest of entries.keys()) {
            if (entries.size <= MAX_READ_PATHS_PER_SESSION) break;
            entries.delete(oldest);
            const separator = oldest.indexOf('\0');
            if (separator < 0) continue;
            const oldOwner = oldest.slice(0, separator);
            const oldPath = oldest.slice(separator + 1);
            const byOwner = this.reads.get(sessionKey);
            const byPath = byOwner?.get(oldOwner);
            if (byPath) {
                byPath.delete(oldPath);
                if (byPath.size === 0) byOwner!.delete(oldOwner);
            }
        }
    }

    private untrackPath(sessionKey: string, agentName: string, path: string, runId?: string | null): void {
        this.order.get(sessionKey)?.delete(`${this.ownerKey(agentName, runId)}\0${path}`);
    }

    /** Cały plik przeczytany jednym odczytem albo zapisany w całości przez model. */
    recordFull(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        path: string | null | undefined,
        version: string | null | undefined,
        runId?: string | null,
        token?: string | null,
    ): void {
        if (!path || !version) return;
        if (!sessionKey || !agentName) return;
        if (!this.tokenMatches(token, sessionKey, agentName, runId)) return;
        const byPath = this.bucket(sessionKey, agentName, runId, true);
        if (!byPath) return;
        byPath.set(path, { version, ranges: [[0, Number.MAX_SAFE_INTEGER]], complete: true });
        this.trackPath(sessionKey, this.ownerKey(agentName, runId), path);
    }

    /** Jedna strona czytana przez `read`; komplet dopiero gdy strony pokrywają całą treść. */
    recordPage(
        sessionKey: string | null | undefined,
        agentName: string | null | undefined,
        path: string | null | undefined,
        page: ReadPageInfo,
        runId?: string | null,
        token?: string | null,
    ): void {
        if (!path || !page.version) return;
        if (![page.offset, page.contentLength, page.sourceLength].every(value => Number.isFinite(value) && value >= 0)) return;
        if (!sessionKey || !agentName) return;
        if (!this.tokenMatches(token, sessionKey, agentName, runId)) return;
        const byPath = this.bucket(sessionKey, agentName, runId, true);
        if (!byPath) return;
        const previous = byPath.get(path);
        if (previous && previous.version === page.version && previous.complete) {
            this.trackPath(sessionKey, this.ownerKey(agentName, runId), path);
            return;
        }
        const ranges = previous && previous.version === page.version
            ? [...previous.ranges, [page.offset, page.offset + page.contentLength] as [number, number]]
            : [[page.offset, page.offset + page.contentLength] as [number, number]];
        const merged = mergeRanges(ranges);
        const complete = coversFromZero(merged, page.sourceLength);
        byPath.set(path, { version: page.version, ranges: merged, complete });
        this.trackPath(sessionKey, this.ownerKey(agentName, runId), path);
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
        if (!path || !sessionKey || !agentName) return;
        this.bucket(sessionKey, agentName, runId, false)?.delete(path);
        this.untrackPath(sessionKey, agentName, path, runId);
    }

    /** Koniec biegu pomocnika: jego odczyty znikają, a spóźnione zapisy z tego biegu są ignorowane. */
    clearRun(agentName: string | null | undefined, runId: string | null | undefined): void {
        if (!agentName || !runId) return;
        const owner = `${agentName}::${runId}`;
        this.runEpochs.set(owner, (this.runEpochs.get(owner) ?? 0) + 1);
        for (const [sessionKey, byOwner] of this.reads) {
            byOwner.delete(owner);
            const entries = this.order.get(sessionKey);
            if (!entries) continue;
            for (const key of [...entries.keys()]) {
                if (key.startsWith(`${owner}\0`)) entries.delete(key);
            }
        }
    }

    override clearSession(sessionKey: string | null | undefined): void {
        super.clearSession(sessionKey);
        if (!sessionKey) return;
        this.reads.delete(sessionKey);
        this.order.delete(sessionKey);
        this.sessionEpochs.set(sessionKey, (this.sessionEpochs.get(sessionKey) ?? 0) + 1);
    }

    override clear(): void {
        super.clear();
        this.reads.clear();
        this.order.clear();
        this.sessionEpochs.clear();
        this.runEpochs.clear();
        this.globalEpoch += 1;
    }
}

/** Ile ostatnich własnych zapisów pamięta `OwnWriteTrail`; starsze wypadają (skutek: ostrożna odmowa). */
const MAX_OWN_WRITE_STEPS = 200;

/**
 * Ślad własnych zapisów: z jakiego stanu pliku do jakiego prowadził każdy z nich. Pozwala
 * odróżnić „notatkę zmieniła wcześniejsza poprawka tego samego agenta" od „zmienił ją ktoś inny".
 * Klucz to właściciel zapisu i ścieżka, więc zapis innego agenta albo biegu pozostaje cudzy.
 */
export class OwnWriteTrail {
    private readonly steps: Array<{ key: string; before: string; after: string }> = [];

    record(key: string, before: string, after: string): void {
        if (before === after) return;
        this.steps.push({ key, before, after });
        if (this.steps.length > MAX_OWN_WRITE_STEPS) this.steps.shift();
    }

    /** Czy od stanu `from` do `to` prowadzą wyłącznie własne zapisy (także zero zapisów). */
    leads(key: string, from: string, to: string): boolean {
        const reached = new Set([from]);
        const queue = [from];
        for (let state = queue.pop(); state !== undefined; state = queue.pop()) {
            if (state === to) return true;
            for (const step of this.steps) {
                if (step.key !== key || step.before !== state || reached.has(step.after)) continue;
                reached.add(step.after);
                queue.push(step.after);
            }
        }
        return false;
    }
}

export type CanonicalWriteMode = 'create' | 'append' | 'prepend' | 'replace' | 'patch';

/** Normalizuje `mode` zapisu przed ochroną i zapisem; `null` = nieznany tryb. */
export function normalizeWriteMode(raw: unknown): CanonicalWriteMode | null {
    if (raw === undefined || raw === null || raw === '') return 'replace';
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
    if (length === 0) return ranges.length === 0 || ranges[0][0] === 0;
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
