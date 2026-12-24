/**
 * `BufferedStreamTransport` - "strumień" z klienta bez strumienia: całe ciało jedną porcją.
 *
 * Dla telefonu i serwerów bez CORS: `fetch` odpada, Node'a nie ma, a `requestUrl` oddaje treść
 * dopiero na końcu i nie daje się przerwać. Stop rozstrzyga więc obietnicę od razu, a ciało,
 * które przyjdzie później, przepada.
 */
import type { HttpClient, HttpRequestSpec, HttpStreamActivity, StreamOpenResult, StreamSink, StreamTransport } from './contracts.js';
import { STREAM_TRANSPORT_TIMEOUT_MS } from './contracts.js';
import { KOD_LIMIT_CZASU, KOD_PRZERWANE, bladTransportu } from './transportErrors.js';

export class BufferedStreamTransport implements StreamTransport {
    readonly buffered = true;
    private readonly http: HttpClient;

    constructor(http: HttpClient) {
        this.http = http;
    }

    async open(spec: HttpRequestSpec, sink: StreamSink, signal: AbortSignal): Promise<StreamOpenResult> {
        const startedAt = Date.now();
        const about = { url: spec.url, method: spec.method, headers: spec.headers };
        const observe = (activity: HttpStreamActivity): void => {
            try { sink.onActivity?.(activity); } catch { /* observation never owns the stream */ }
        };
        let status: number | null = null;
        let bytes = 0;
        let outcome: Extract<HttpStreamActivity, { kind: 'end' }>['outcome'] = 'complete';
        let onAbort: (() => void) | undefined;

        try {
            if (signal.aborted) throw bladTransportu('Strumień przerwany przed wysłaniem', about, KOD_PRZERWANE);
            const aborted = new Promise<never>((_, reject) => {
                onAbort = () => reject(bladTransportu('Strumień przerwany', about, KOD_PRZERWANE));
                signal.addEventListener('abort', onAbort, { once: true });
            });
            const pending = this.http.send({ ...spec, timeoutMs: spec.timeoutMs ?? STREAM_TRANSPORT_TIMEOUT_MS });
            pending.catch(() => { /* po Stopie nikt już na to nie czeka */ });
            const response = await Promise.race([pending, aborted]);

            status = response.status;
            observe({ kind: 'response', status, elapsedMs: Date.now() - startedAt });
            if (response.text) {
                bytes = new TextEncoder().encode(response.text).byteLength;
                observe({ kind: 'chunk', chunkIndex: 1, byteLength: bytes, elapsedMs: Date.now() - startedAt });
            }
            // Obserwator też potrafi wcisnąć Stop; wtedy porcja nie ma prawa dojść do odbiornika.
            if (signal.aborted) throw bladTransportu('Strumień przerwany', about, KOD_PRZERWANE);
            if (status !== 200) return { status, headers: response.headers, body: response.text };
            if (response.text) sink.onChunk(response.text);
            return { status, headers: response.headers, body: '' };
        } catch (error) {
            const code = (error as { code?: unknown } | null)?.code;
            outcome = code === KOD_PRZERWANE ? 'aborted' : code === KOD_LIMIT_CZASU ? 'timeout' : 'error';
            throw error;
        } finally {
            if (onAbort) signal.removeEventListener('abort', onAbort);
            observe({ kind: 'end', status, outcome, chunkCount: bytes ? 1 : 0, byteCount: bytes, elapsedMs: Date.now() - startedAt });
        }
    }
}
