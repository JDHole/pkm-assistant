import test from 'ava';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { transform } from 'esbuild';
import {
    CONTENT_MARKER_LENGTH,
    createWatchBuildMarker,
    RELEASE_MARKER_PLACEHOLDER,
    stampContentMarker,
} from './buildManifest.js';
import { runDeviceDiagnostics } from '../modules/diagnostics/index.js';
import type { DiagnosticInput } from '../modules/diagnostics/index.js';
import { setLocale } from '../core/i18n/index.js';

const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

// ── Build wydania: skrót treści zamiast SHA gita i zegara ──────────────────────────────

test('release marker is the first 12 hex chars of sha256 over the bundle with the placeholder', t => {
    const bundle = `var a="${RELEASE_MARKER_PLACEHOLDER}";console.log(a,"${RELEASE_MARKER_PLACEHOLDER}");`;
    const result = stampContentMarker(bundle, sha256Hex);
    // Literal: sha256 of the exact bundle text above, computed once with `sha256sum`.
    t.is(result.marker, 'c97cddf29610');
    t.is(result.occurrences, 2);
    t.is(result.text, 'var a="c97cddf29610";console.log(a,"c97cddf29610");');
});

test('release marker is stable for the same bundle and changes with the bundle content', t => {
    const one = stampContentMarker(`x="${RELEASE_MARKER_PLACEHOLDER}";1`, sha256Hex);
    const again = stampContentMarker(`x="${RELEASE_MARKER_PLACEHOLDER}";1`, sha256Hex);
    const other = stampContentMarker(`x="${RELEASE_MARKER_PLACEHOLDER}";2`, sha256Hex);
    t.is(one.text, again.text);
    t.not(one.marker, other.marker);
    t.is(one.marker.length, CONTENT_MARKER_LENGTH);
});

test('release marker refuses a bundle without the placeholder and a non-hex digest', t => {
    t.throws(() => stampContentMarker('var a="dev";', sha256Hex), { message: /nie ma placeholdera/ });
    t.throws(() => stampContentMarker(`"${RELEASE_MARKER_PLACEHOLDER}"`, () => 'not-a-hex-digest'), { message: /oczekiwano 12 znakow hex/ });
});

// ── Watch: SHA gita, czas startu kontekstu, dopisek watch ───────────────────────────────

test('watch marker combines trimmed commit hash, UTC start time and the watch suffix', t => {
    t.is(createWatchBuildMarker(() => 'ea775b9\n', new Date('2026-11-13T07:40:59.306Z')), 'ea775b9 2026-11-13T07:40:59.306Z watch');
});

test('watch marker without git falls back to dev', t => {
    t.is(createWatchBuildMarker(() => { throw new Error('git missing'); }, new Date('2026-11-13T12:00:00Z')), 'dev 2026-11-13T12:00:00.000Z watch');
});

// ── define dociera do kodu, źródła bez builda dają `dev` ────────────────────────────────

test('esbuild define reaches the runtime marker and source execution needs no build', async t => {
    const source = readFileSync(new URL('../modules/diagnostics/buildInfo.ts', import.meta.url), 'utf8');
    const built = await transform(source, { loader: 'ts', format: 'esm', define: { __PKM_BUILD__: JSON.stringify('a7c3fc7b8d3f') } });
    const dev = await transform(source, { loader: 'ts', format: 'esm' });
    const read = async (code: string): Promise<unknown> => {
        const module: { BUILD_MARKER: unknown } = await import('data:text/javascript,' + encodeURIComponent(code));
        return module.BUILD_MARKER;
    };
    t.is(await read(built.code), 'a7c3fc7b8d3f');
    t.is(await read(dev.code), 'dev');
});

// ── Oba kształty przechodzą zamknięty słownik diagnostyki, placeholder nie ──────────────

/** Minimal RAM vault adapter: enough for the report write and the built-in file probes. */
function ramAdapter(): DiagnosticInput['adapter'] {
    const files = new Map<string, string | ArrayBuffer>();
    const folders = new Set<string>(['']);
    const parent = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
    const text = (p: string) => { const v = files.get(p); if (typeof v !== 'string') throw new Error('File missing'); return v; };
    return {
        exists: async p => files.has(p) || folders.has(p),
        mkdir: async p => { folders.add(p); },
        write: async (p, v) => { files.set(p, v); },
        read: async p => text(p),
        append: async (p, v) => { files.set(p, text(p) + v); },
        writeBinary: async (p, d) => { files.set(p, d.slice(0)); },
        readBinary: async p => { const v = files.get(p); if (!(v instanceof ArrayBuffer)) throw new Error('File missing'); return v.slice(0); },
        stat: async p => {
            const v = files.get(p);
            if (v !== undefined) return { type: 'file', size: typeof v === 'string' ? v.length : v.byteLength, mtime: 0, ctime: 0 };
            return folders.has(p) ? { type: 'folder', size: 0, mtime: 0, ctime: 0 } : null;
        },
        rename: async (from, to) => { const v = files.get(from); if (v === undefined) throw new Error('File missing'); files.delete(from); files.set(to, v); },
        list: async p => ({ files: [...files.keys()].filter(f => parent(f) === p), folders: [...folders].filter(f => f !== p && parent(f) === p) }),
        remove: async p => { if (!files.delete(p)) throw new Error('File missing'); },
        rmdir: async p => {
            for (const f of [...files.keys()]) if (f.startsWith(p + '/')) files.delete(f);
            for (const f of [...folders]) if (f === p || f.startsWith(p + '/')) folders.delete(f);
        },
    };
}

async function reportedBuild(marker: string): Promise<[string, string]> {
    setLocale('en');
    const adapter = ramAdapter();
    const report = await runDeviceDiagnostics({
        adapter, platform: 'desktop', settings: {}, facts: { 'plugin.build': marker }, capabilities: {},
        consent: async () => false,
        connection: async () => ({ status: 'ok', httpStatus: 200, chunks: 1, firstChunkMs: 1, totalMs: 1 }),
        now: () => 0, date: () => new Date('2026-12-17T06:00:00.000Z'),
    });
    const saved = await adapter.read(report.path);
    const row = saved.split('\n').find(line => line.startsWith('| plugin.build |')) ?? '';
    const check = report.checks.find(c => c.name === 'plugin.build');
    return [row, `${check?.status ?? ''} ${check?.detail ?? ''}`];
}

test('diagnostic report accepts the release content marker and the watch marker', async t => {
    t.deepEqual(await reportedBuild('a7c3fc7b8d3f'), ['| plugin.build | OK | 0 | a7c3fc7b8d3f |', 'ok a7c3fc7b8d3f']);
    t.deepEqual(await reportedBuild('ea775b9 2026-11-13T07:40:59.306Z watch'),
        ['| plugin.build | OK | 0 | ea775b9 2026-11-13T07:40:59.306Z watch |', 'ok ea775b9 2026-11-13T07:40:59.306Z watch']);
});

test('an unreplaced placeholder never passes the diagnostic vocabulary', async t => {
    t.deepEqual(await reportedBuild(RELEASE_MARKER_PLACEHOLDER), ['| plugin.build | SKIPPED | 0 | Unavailable |', 'skipped Unavailable']);
});
