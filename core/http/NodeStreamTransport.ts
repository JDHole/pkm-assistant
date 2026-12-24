/**
 * `NodeStreamTransport` - strumień przez moduł `https` Node'a (tylko komputer).
 *
 * Po co, skoro jest `FetchStreamTransport`: część serwerów nie wysyła
 * `access-control-allow-origin`, więc `fetch` z okna `app://obsidian.md` odrzuca nawet udaną
 * odpowiedź. Żądanie z Node'a nie podlega tej regule okna, a w odróżnieniu od `requestUrl`
 * oddaje porcje na bieżąco i daje się przerwać.
 *
 * Moduł `https` jest WSTRZYKIWANY: na telefonie nie istnieje, a testy podają zwykły `http`.
 * Kontrakt jest ten sam co w `FetchStreamTransport`, z jedną różnicą: Node sam za przekierowaniem
 * nie idzie, więc każde przekierowanie z `Location` jest błędem, także pod adresem lokalnym.
 *
 * Node nie zna ustawień sieci systemu (proxy, certyfikaty dodane przez firmę albo antywirusa). Gdy przez to
 * nie dojdzie nawet do połączenia, `failedBeforeSending(error)` pozwala wołaczowi powtórzyć żądanie inną drogą.
 */
import type { HttpRequestSpec, HttpStreamActivity, StreamOpenResult, StreamSink, StreamTransport } from './contracts.js';
import { STREAM_TRANSPORT_TIMEOUT_MS } from './contracts.js';
import { KOD_LIMIT_CZASU, KOD_PRZERWANE, KOD_TRANSPORT, bladTransportu } from './transportErrors.js';
import { hostWindow } from '../utils/hostWindow.js';
import { t } from '../i18n/index.js';

/** Odpowiedź Node'a w używanym zakresie. Lint katalogu biegnie bez typów Node, stąd własny opis. */
export interface NodeResponseLike {
    statusCode?: number;
    headers: Record<string, string | string[] | undefined>;
    on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
    on(event: 'end' | 'close', listener: () => void): unknown;
    on(event: 'error', listener: (error: unknown) => void): unknown;
}

export interface NodeSocketLike {
    /** `false` przy pierwszym spojrzeniu = gniazdo z puli, już połączone. */
    connecting?: boolean;
    /** `true` dla TLS: gotowe dopiero po uzgodnieniu i sprawdzeniu certyfikatu. */
    encrypted?: boolean;
    once(event: 'connect' | 'secureConnect', listener: () => void): unknown;
}

export interface NodeRequestLike {
    on(event: 'error', listener: (error: unknown) => void): unknown;
    on(event: 'socket', listener: (socket: NodeSocketLike) => void): unknown;
    end(body?: Uint8Array): unknown;
    destroy(): unknown;
}

/** Moduł `https` (w testach `http`). */
export interface NodeRequestModule {
    request(
        url: string,
        options: { method: string; headers: Record<string, string> },
        onResponse: (response: NodeResponseLike) => void,
    ): NodeRequestLike;
}

/** Zapora, która po cichu gubi pakiety, trzymałaby samo łączenie nawet kilka minut. */
const CONNECT_TIMEOUT_MS = 20_000;

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function flatHeaders(headers: NodeResponseLike['headers']): Record<string, string> {
    const flat: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
        if (value !== undefined) flat[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
    }
    return flat;
}

/** Odrzucenie dokładnie tym, co rzucił odbiornik, nawet gdy to nie jest `Error`. */
function rethrow(cause: unknown): Promise<never> {
    return Promise.resolve().then(() => { throw cause; });
}

export class NodeStreamTransport implements StreamTransport {
    private readonly node: NodeRequestModule;
    private readonly connectTimeoutMs: number;

    constructor(node: NodeRequestModule, connectTimeoutMs = CONNECT_TIMEOUT_MS) {
        this.node = node;
        this.connectTimeoutMs = connectTimeoutMs;
    }

    open(spec: HttpRequestSpec, sink: StreamSink, signal: AbortSignal): Promise<StreamOpenResult> {
        const startedAt = Date.now();
        const about = { url: spec.url, method: spec.method, headers: spec.headers };
        const observe = (activity: HttpStreamActivity): void => {
            try { sink.onActivity?.(activity); } catch { /* observation never owns the stream */ }
        };
        let status: number | null = null;
        let chunkCount = 0;
        let byteCount = 0;

        return new Promise<StreamOpenResult>((resolve, reject) => {
            let settled = false;
            let request: NodeRequestLike | null = null;
            let timer: ReturnType<Window['setTimeout']> | null = null;
            let connectTimer: ReturnType<Window['setTimeout']> | null = null;
            /** Od połączenia ciało mogło już dojść do serwera. */
            let connected = false;

            const finish = (outcome: Extract<HttpStreamActivity, { kind: 'end' }>['outcome'], settle: () => void): void => {
                if (settled) return;
                settled = true;
                if (timer !== null) hostWindow.clearTimeout(timer);
                if (connectTimer !== null) hostWindow.clearTimeout(connectTimer);
                signal.removeEventListener('abort', onAbort);
                if (outcome !== 'complete') {
                    try { request?.destroy(); } catch { /* gniazdo mogło już zejść */ }
                }
                observe({ kind: 'end', status, outcome, chunkCount, byteCount, elapsedMs: Date.now() - startedAt });
                settle();
            };
            const fail = (sentence: string, code: string, cause?: unknown): void => {
                const outcome = code === KOD_PRZERWANE ? 'aborted' : code === KOD_LIMIT_CZASU ? 'timeout' : 'error';
                finish(outcome, () => reject(bladTransportu(sentence, about, code, cause)));
            };
            const failRequest = (cause: unknown): void => {
                const error = bladTransportu('Strumień nie doszedł do skutku', about, KOD_TRANSPORT, cause);
                if (!connected) error.nothingSent = true;
                finish('error', () => reject(error));
            };
            const onConnected = (): void => {
                connected = true;
                if (connectTimer !== null) hostWindow.clearTimeout(connectTimer);
            };
            const onAbort = (): void => fail('Strumień przerwany', KOD_PRZERWANE);
            const noteChunk = (bytes: number): void => {
                chunkCount++;
                byteCount += bytes;
                observe({ kind: 'chunk', chunkIndex: chunkCount, byteLength: bytes, elapsedMs: Date.now() - startedAt });
            };

            if (signal.aborted) {
                fail('Strumień przerwany przed wysłaniem', KOD_PRZERWANE);
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });
            timer = hostWindow.setTimeout(
                () => fail('Strumień przekroczył limit czasu', KOD_LIMIT_CZASU),
                spec.timeoutMs ?? STREAM_TRANSPORT_TIMEOUT_MS,
            );

            const onResponse = (response: NodeResponseLike): void => {
                if (settled) return;
                onConnected();
                status = response.statusCode ?? 0;
                const headers = flatHeaders(response.headers);
                observe({ kind: 'response', status, elapsedMs: Date.now() - startedAt });
                if (settled) return;
                if (REDIRECT_STATUSES.has(status) && headers.location?.trim()) {
                    fail(t('http.redirect_blocked'), KOD_TRANSPORT);
                    return;
                }

                const streaming = status === 200;
                const decoder = new TextDecoder('utf-8');
                let errorBody = '';
                const deliver = (text: string): void => {
                    if (!text) return;
                    if (!streaming) {
                        errorBody += text;
                        return;
                    }
                    // Rzut odbiornika wraca do wołacza nietknięty: to jego błąd, nie awaria sieci.
                    try { sink.onChunk(text); } catch (cause) {
                        finish('error', () => resolve(rethrow(cause)));
                    }
                };

                /** Ciało błędu urwane w połowie: status jest i tak wart więcej niż "awaria sieci". */
                const broken = (cause?: unknown): void => {
                    if (streaming) fail('Strumień nie doszedł do skutku', KOD_TRANSPORT, cause);
                    else finish('error', () => resolve({ status: status ?? 0, headers, body: '' }));
                };

                response.on('data', chunk => {
                    if (settled) return;
                    if (signal.aborted) { onAbort(); return; }
                    noteChunk(chunk.byteLength);
                    if (settled) return;
                    deliver(decoder.decode(chunk, { stream: true }));
                });
                response.on('end', () => {
                    if (settled) return;
                    deliver(decoder.decode());
                    const result = { status: status ?? 0, headers, body: errorBody };
                    finish('complete', () => resolve(result));
                });
                response.on('error', broken);
                // Zamknięcie bez `end` to zerwane połączenie, nawet gdy Node nie zgłosił błędu.
                response.on('close', () => broken());
            };

            try {
                const body = spec.body === undefined ? undefined : new TextEncoder().encode(spec.body);
                const headers = body ? { ...spec.headers, 'Content-Length': String(body.byteLength) } : { ...spec.headers };
                request = this.node.request(spec.url, { method: spec.method, headers }, onResponse);
                request.on('error', failRequest);
                request.on('socket', socket => {
                    if (!socket.connecting) onConnected();
                    else socket.once(socket.encrypted ? 'secureConnect' : 'connect', onConnected);
                });
                connectTimer = hostWindow.setTimeout(() => failRequest({ code: 'ETIMEDOUT' }), this.connectTimeoutMs);
                request.end(body);
            } catch (cause) {
                fail('Strumień nie doszedł do skutku', KOD_TRANSPORT, cause);
            }
        });
    }
}
