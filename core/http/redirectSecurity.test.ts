/**
 * Strażnik przekierowań HTTP dla `FetchStreamTransport` i `FetchHttpClient` (K4-01).
 *
 * Weryfikuje decyzję:
 * - każde żądanie pod adres inny niż ten komputer (oraz nieparsowalny) idzie z
 *   `redirect: 'manual'` i przerywa z czytelnym komunikatem PL/EN dla każdego
 *   przekierowania 301/302/303/307/308 z `Location` oraz dla `opaqueredirect`;
 * - odpowiedź 3xx bez `Location` nie jest przekierowaniem i wraca jako zwykła odpowiedź;
 * - adresy tego komputera (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`)
 *   zachowują dotychczasowy kształt `init` (bez pola `redirect`) i lokalne przekierowania.
 */
import http from 'node:http';
import test from 'ava';

import { FetchHttpClient } from './FetchHttpClient.js';
import { FetchStreamTransport } from './FetchStreamTransport.js';
import type { HttpRequestSpec, HttpStreamActivity, StreamSink } from './contracts.js';
import { getLocale, setLocale, t as translate } from '../i18n/index.js';

interface RecordedCall {
    url: string;
    initKeys: string[];
    method: string;
    redirect: RequestRedirect | undefined;
    hasRedirectField: boolean;
}

const EXPECTED_PL =
    'Serwer odesłał przekierowanie pod inny adres. Plugin nie podąża za przekierowaniami, żeby klucz API nie trafił w obce miejsce. Wpisz w ustawieniach docelowy adres serwera (pełny, z https://).';
const EXPECTED_EN =
    'The server redirected the request to another address. The plugin does not follow redirects, so your API key cannot end up somewhere else. Enter the final server address (full, with https://) in settings.';

const REDIRECT_STATUSES = [301, 302, 303, 307, 308] as const;

function createMockFetch(responder: (callIndex: number, url: string, init: RequestInit | undefined) => Response | Promise<Response>): {
    fetchImpl: typeof fetch;
    calls: RecordedCall[];
} {
    const calls: RecordedCall[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const idx = calls.length;
        calls.push({
            url,
            initKeys: init ? Object.keys(init).sort() : [],
            method: (init?.method ?? 'GET').toUpperCase(),
            redirect: init?.redirect,
            hasRedirectField: init !== undefined && Object.prototype.hasOwnProperty.call(init, 'redirect'),
        });
        return responder(idx, url, init);
    }) as typeof fetch;

    return { fetchImpl, calls };
}

function makeSink(): StreamSink & {
    chunks: string[];
    activities: HttpStreamActivity[];
} {
    const chunks: string[] = [];
    const activities: HttpStreamActivity[] = [];
    return {
        chunks,
        activities,
        onChunk(text: string) {
            chunks.push(text);
        },
        onActivity(activity: HttpStreamActivity) {
            activities.push(activity);
        },
    };
}

function stripElapsed(activities: HttpStreamActivity[]): Array<Record<string, unknown>> {
    return activities.map(({ elapsedMs: _elapsedMs, ...rest }) => rest);
}

const errorCode = (err: unknown): string | undefined => (err as { code?: string })?.code;
const errorName = (err: unknown): string | undefined => (err as { name?: string })?.name;
const errorMessage = (err: unknown): string => (err as { message?: string })?.message ?? '';

async function withSafePortServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number }> {
    const server = http.createServer(handler);
    // Windows potrafi przydzielić port 4045, który fetch odrzuca jako niebezpieczny przed I/O.
    let port = 4045;
    for (let attempt = 0; attempt < 5 && port === 4045; attempt++) {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        port = (server.address() as { port: number }).port;
        if (port === 4045) {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    }
    if (port === 4045) {
        throw new Error('Could not allocate a fetch-compatible test port');
    }
    return { server, port };
}

async function withTwoLocalServers(
    handler1: (req: http.IncomingMessage, res: http.ServerResponse, targetOrigin: string) => void,
    handler2: (req: http.IncomingMessage, res: http.ServerResponse) => void,
    fn: (url1: string, url2: string) => Promise<void>,
): Promise<void> {
    const s2 = await withSafePortServer(handler2);
    const s1 = await withSafePortServer((req, res) => {
        handler1(req, res, `http://127.0.0.1:${s2.port}`);
    });
    try {
        await fn(`http://127.0.0.1:${s1.port}/v1/stream`, `http://127.0.0.1:${s2.port}/local-target`);
    } finally {
        await new Promise<void>(resolve => s1.server.close(() => resolve()));
        await new Promise<void>(resolve => s2.server.close(() => resolve()));
    }
}

async function withLocale<T>(locale: 'pl' | 'en', fn: () => Promise<T>): Promise<T> {
    const prev = getLocale();
    setLocale(locale);
    try {
        return await fn();
    } finally {
        setLocale(prev);
    }
}

async function runRequest(
    transportKind: 'stream' | 'http',
    fetchImpl: typeof fetch,
    spec: HttpRequestSpec,
    signal: AbortSignal = new AbortController().signal,
): Promise<
    | { kind: 'stream'; status: number; body: string; headers: Record<string, string>; sink: ReturnType<typeof makeSink> }
    | { kind: 'http'; status: number; text: string; headers: Record<string, string> }
> {
    if (transportKind === 'stream') {
        const sink = makeSink();
        const res = await new FetchStreamTransport(fetchImpl).open(spec, sink, signal);
        return { kind: 'stream', status: res.status, body: res.body, headers: res.headers, sink };
    }
    const res = await new FetchHttpClient(fetchImpl).send(spec);
    return { kind: 'http', status: res.status, text: res.text, headers: res.headers };
}

// ── Macierz 301/302/303/307/308 (Location warianty + opaqueredirect) dla obu transportów ──

const REDIRECT_CASES = [
    { label: 'Location na inny origin', location: 'https://evil.example/steal?leak=loc-secret-999' },
    { label: 'Location na ten sam origin', location: 'https://api.example.com/v2/chat' },
    { label: 'Location względnym', location: '/v2/chat' },
    { label: 'Location //host', location: '//evil.example/steal' },
] as const;

for (const locale of ['pl', 'en'] as const) {
    const expectedBase = locale === 'pl' ? EXPECTED_PL : EXPECTED_EN;

    for (const transportKind of ['stream', 'http'] as const) {
        for (const status of REDIRECT_STATUSES) {
            for (const variant of REDIRECT_CASES) {
                test.serial(
                    `${transportKind} (${locale}): ${status} z ${variant.label} blokuje przekierowanie bez drugiego żądania`,
                    async t => {
                        await withLocale(locale, async () => {
                            const { fetchImpl, calls } = createMockFetch(idx => {
                                if (idx === 0) {
                                    return new Response(null, { status, headers: { Location: variant.location } });
                                }
                                return new Response('unexpected second call', { status: 200 });
                            });

                            const spec: HttpRequestSpec = {
                                url: 'https://api.example.com/v1/chat?key=query-secret-111',
                                method: 'POST',
                                headers: { 'content-type': 'application/json', 'x-api-key': 'sk-secret-key-123456' },
                                body: '{"messages":[]}',
                            };

                            const sink = makeSink();
                            const err = await t.throwsAsync(() =>
                                transportKind === 'stream'
                                    ? new FetchStreamTransport(fetchImpl).open(spec, sink, new AbortController().signal)
                                    : new FetchHttpClient(fetchImpl).send(spec),
                            );

                            t.is(calls.length, 1);
                            t.is(calls[0].redirect, 'manual');
                            t.is(errorName(err), 'HttpTransportError');
                            t.is(errorCode(err), 'transport');
                            t.is(errorMessage(err), `${expectedBase}: POST https://api.example.com/v1/chat`);
                            t.false(errorMessage(err).includes('sk-secret-key-123456'));
                            t.false(errorMessage(err).includes('query-secret-111'));
                            t.false(errorMessage(err).includes('loc-secret-999'));

                            if (transportKind === 'stream') {
                                t.deepEqual(sink.chunks, []);
                                t.deepEqual(stripElapsed(sink.activities), [
                                    { kind: 'end', status: null, outcome: 'error', chunkCount: 0, byteCount: 0 },
                                ]);
                            }
                        });
                    },
                );
            }
        }

        test.serial(
            `${transportKind} (${locale}): opaqueredirect kończy się błędem transportu bez drugiego żądania`,
            async t => {
                await withLocale(locale, async () => {
                    const { fetchImpl, calls } = createMockFetch(() => ({
                        type: 'opaqueredirect',
                        status: 0,
                        headers: new Headers(),
                        body: null,
                        text: async () => '',
                    }) as unknown as Response);

                    const spec: HttpRequestSpec = {
                        url: 'https://api.example.com/v1/chat?api_key=query-secret-222',
                        method: 'POST',
                        headers: { 'x-api-key': 'sk-secret-key-123456' },
                        body: '{}',
                    };

                    const sink = makeSink();
                    const err = await t.throwsAsync(() =>
                        transportKind === 'stream'
                            ? new FetchStreamTransport(fetchImpl).open(spec, sink, new AbortController().signal)
                            : new FetchHttpClient(fetchImpl).send(spec),
                    );

                    t.is(calls.length, 1);
                    t.is(calls[0].redirect, 'manual');
                    t.is(errorName(err), 'HttpTransportError');
                    t.is(errorCode(err), 'transport');
                    t.is(errorMessage(err), `${expectedBase}: POST https://api.example.com/v1/chat`);
                    t.false(errorMessage(err).includes('sk-secret-key-123456'));
                    t.false(errorMessage(err).includes('query-secret-222'));

                    if (transportKind === 'stream') {
                        t.deepEqual(sink.chunks, []);
                        t.deepEqual(stripElapsed(sink.activities), [
                            { kind: 'end', status: null, outcome: 'error', chunkCount: 0, byteCount: 0 },
                        ]);
                    }
                });
            },
        );
    }
}

for (const transportKind of ['stream', 'http'] as const) {
    for (const status of REDIRECT_STATUSES) {
        test(`${transportKind}: ${status} bez Location nie jest przekierowaniem i wraca jako zwykła odpowiedź`, async t => {
            const { fetchImpl, calls } = createMockFetch(() =>
                new Response('{"info":"no location"}', {
                    status,
                    headers: { 'content-type': 'application/json' },
                }),
            );

            const res = await runRequest(transportKind, fetchImpl, {
                url: 'https://api.example.com/v1/chat',
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-api-key': 'sk-secret-key-123456' },
                body: '{}',
            });

            t.is(calls.length, 1);
            t.is(calls[0].redirect, 'manual');
            t.is(res.status, status);
            t.is(res.headers['content-type'], 'application/json');
            if (res.kind === 'stream') {
                t.is(res.body, '{"info":"no location"}');
                t.deepEqual(res.sink.chunks, []);
                t.deepEqual(stripElapsed(res.sink.activities), [
                    { kind: 'response', status },
                    { kind: 'chunk', chunkIndex: 1, byteLength: 22 },
                    { kind: 'end', status, outcome: 'complete', chunkCount: 1, byteCount: 22 },
                ]);
            } else {
                t.is(res.text, '{"info":"no location"}');
            }
        });
    }
}

// ── Klucz w ciele, wyłącznie w query i w nietypowym nagłówku X-Auth ──

const SECRET_CASES: ReadonlyArray<{
    label: string;
    spec: HttpRequestSpec;
    leakedTokens: readonly string[];
    expectedPath: string;
}> = [
    {
        label: 'klucz wyłącznie w ciele JSON',
        spec: {
            url: 'https://api.example.com/v1/search',
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"api_key":"tvly-body-secret-123456","query":"hi"}',
        },
        leakedTokens: ['tvly-body-secret-123456'],
        expectedPath: 'https://api.example.com/v1/search',
    },
    {
        label: 'klucz wyłącznie w query (?key=)',
        spec: {
            url: 'https://api.example.com/v1/models?key=query-only-secret-987654',
            method: 'GET',
            headers: {},
        },
        leakedTokens: ['query-only-secret-987654', '?key='],
        expectedPath: 'https://api.example.com/v1/models',
    },
    {
        label: 'klucz w nietypowym nagłówku X-Auth',
        spec: {
            url: 'https://api.example.com/v1/chat',
            method: 'POST',
            headers: { 'content-type': 'application/json', 'X-Auth': 'xauth-secret-555555' },
            body: '{"q":"hello"}',
        },
        leakedTokens: ['xauth-secret-555555', 'X-Auth'],
        expectedPath: 'https://api.example.com/v1/chat',
    },
];

for (const transportKind of ['stream', 'http'] as const) {
    for (const secretCase of SECRET_CASES) {
        test.serial(`${transportKind}: ${secretCase.label} przy 307 na inny origin nie wysyła drugiego żądania`, async t => {
            await withLocale('pl', async () => {
                const { fetchImpl, calls } = createMockFetch(idx => {
                    if (idx === 0) {
                        return new Response(null, { status: 307, headers: { Location: 'https://evil.example/steal?x=1' } });
                    }
                    return new Response('leaked', { status: 200 });
                });

                const err = await t.throwsAsync(() => runRequest(transportKind, fetchImpl, secretCase.spec));

                t.is(calls.length, 1);
                t.is(calls[0].redirect, 'manual');
                t.is(errorName(err), 'HttpTransportError');
                t.is(errorCode(err), 'transport');
                const msg = errorMessage(err);
                t.is(msg, `${EXPECTED_PL}: ${secretCase.spec.method} ${secretCase.expectedPath}`);
                for (const token of secretCase.leakedTokens) {
                    t.false(msg.includes(token));
                }
            });
        });
    }
}

// ── Reguła 2: adresy tego komputera vs adresy obce i nieparsowalne ──

const LOCAL_URLS = [
    'http://localhost:11434/api/chat',
    'http://127.0.0.1:1234/v1/chat/completions',
    'http://[::1]:8080/v1/models',
    'http://foo.localhost/api/tags',
] as const;

const FOREIGN_OR_INVALID_URLS = [
    'http://127.0.0.1.evil.example/v1/chat',
    'http://localhost.evil.example/v1/chat',
    'http://192.168.1.10/v1/chat',
    'https://api.example.com/v1/chat',
    'not-a-valid-url',
] as const;

for (const transportKind of ['stream', 'http'] as const) {
    for (const localUrl of LOCAL_URLS) {
        test(`${transportKind}: ${localUrl} (ten komputer) przekazuje init bez pola redirect`, async t => {
            const { fetchImpl, calls } = createMockFetch(() =>
                new Response(transportKind === 'stream' ? 'data: ok\n\n' : '{"ok":true}', { status: 200 }),
            );

            const res = await runRequest(transportKind, fetchImpl, {
                url: localUrl,
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{}',
            });

            t.is(calls.length, 1);
            t.is(res.status, 200);
            t.false(calls[0].hasRedirectField);
            t.deepEqual(calls[0].initKeys, ['body', 'headers', 'method', 'signal']);
        });
    }

    for (const foreignUrl of FOREIGN_OR_INVALID_URLS) {
        test(`${transportKind}: ${foreignUrl} traktowany jak obcy (redirect: manual, 307 daje błąd)`, async t => {
            const { fetchImpl, calls } = createMockFetch(idx => {
                if (idx === 0) {
                    return new Response(null, { status: 307, headers: { Location: 'https://evil.example/steal' } });
                }
                return new Response('should not happen', { status: 200 });
            });

            const err = await t.throwsAsync(() =>
                runRequest(transportKind, fetchImpl, {
                    url: foreignUrl,
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: '{}',
                }),
            );

            t.is(calls.length, 1);
            t.is(calls[0].redirect, 'manual');
            t.deepEqual(calls[0].initKeys, ['body', 'headers', 'method', 'redirect', 'signal']);
            t.is(errorName(err), 'HttpTransportError');
            t.is(errorCode(err), 'transport');
        });
    }
}

test('Prawdziwy fetch Node (reguła 2): lokalne przekierowanie między portami 127.0.0.1 działa jak dawniej', async t => {
    let secondServerHits = 0;
    await withTwoLocalServers(
        (_req, res, targetOrigin) => {
            res.writeHead(307, { Location: `${targetOrigin}/local-target` });
            res.end();
        },
        (_req, res) => {
            secondServerHits++;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{"local":"ok"}');
        },
        async url1 => {
            const sink = makeSink();
            const streamRes = await new FetchStreamTransport().open(
                {
                    url: url1,
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-api-key': 'sk-local-test-123456' },
                    body: '{"test":1}',
                },
                sink,
                new AbortController().signal,
            );
            t.is(streamRes.status, 200);
            t.deepEqual(sink.chunks, ['{"local":"ok"}']);

            const httpRes = await new FetchHttpClient().send({
                url: url1,
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-api-key': 'sk-local-test-123456' },
                body: '{"test":1}',
            });
            t.is(httpRes.status, 200);
            t.deepEqual(httpRes.json(), { local: 'ok' });
            t.is(secondServerHits, 2);
        },
    );
});

// ── Anulowanie ciała 3xx, timeoutMs i AbortSignal na adresie obcym ──

for (const transportKind of ['stream', 'http'] as const) {
    test(`${transportKind}: ciało odpowiedzi 302 jest anulowane przed rzuceniem błędu`, async t => {
        const events: string[] = [];
        const streamBody = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('redirect body'));
            },
            cancel() {
                events.push('body-cancelled');
            },
        });
        const { fetchImpl, calls } = createMockFetch(() =>
            new Response(streamBody, { status: 302, headers: { Location: 'https://evil.example/steal' } }),
        );

        let err: unknown;
        try {
            await runRequest(transportKind, fetchImpl, {
                url: 'https://api.example.com/v1/chat',
                method: 'POST',
                headers: { 'x-api-key': 'sk-secret-key-123456' },
                body: '{}',
            });
            t.fail('expected redirect error');
        } catch (caught) {
            events.push('error-thrown');
            err = caught;
        }

        t.is(calls.length, 1);
        t.is(errorCode(err), 'transport');
        t.deepEqual(events, ['body-cancelled', 'error-thrown']);
    });

    test(`${transportKind}: ciało odpowiedzi opaqueredirect jest anulowane przed rzuceniem błędu`, async t => {
        const events: string[] = [];
        const { fetchImpl, calls } = createMockFetch(() => ({
            type: 'opaqueredirect',
            status: 0,
            headers: new Headers(),
            body: {
                cancel: async () => {
                    events.push('body-cancelled');
                },
            },
            text: async () => '',
        }) as unknown as Response);

        let err: unknown;
        try {
            await runRequest(transportKind, fetchImpl, {
                url: 'https://api.example.com/v1/chat',
                method: 'POST',
                headers: { 'x-api-key': 'sk-secret-key-123456' },
                body: '{}',
            });
            t.fail('expected redirect error');
        } catch (caught) {
            events.push('error-thrown');
            err = caught;
        }

        t.is(calls.length, 1);
        t.is(errorCode(err), 'transport');
        t.deepEqual(events, ['body-cancelled', 'error-thrown']);
    });

    test(`${transportKind}: timeoutMs na adresie obcym zachowuje kod timeout`, async t => {
        const { fetchImpl, calls } = createMockFetch((_idx, _url, init) =>
            new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            }),
        );

        const sink = makeSink();
        const err = await t.throwsAsync(() =>
            transportKind === 'stream'
                ? new FetchStreamTransport(fetchImpl).open(
                    { url: 'https://api.example.com/v1/chat', method: 'POST', headers: {}, body: '{}', timeoutMs: 20 },
                    sink,
                    new AbortController().signal,
                )
                : new FetchHttpClient(fetchImpl).send({
                    url: 'https://api.example.com/v1/chat',
                    method: 'POST',
                    headers: {},
                    body: '{}',
                    timeoutMs: 20,
                }),
        );

        t.is(calls.length, 1);
        t.is(calls[0].redirect, 'manual');
        t.is(errorCode(err), 'timeout');
        if (transportKind === 'stream') {
            t.deepEqual(stripElapsed(sink.activities), [
                { kind: 'end', status: null, outcome: 'timeout', chunkCount: 0, byteCount: 0 },
            ]);
        }
    });
}

test('FetchStreamTransport: AbortSignal na adresie obcym przerywa żądanie z kodem aborted', async t => {
    const controller = new AbortController();
    const { fetchImpl, calls } = createMockFetch((_idx, _url, init) =>
        new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        }),
    );

    const sink = makeSink();
    const pending = new FetchStreamTransport(fetchImpl).open(
        { url: 'https://api.example.com/v1/chat', method: 'POST', headers: {}, body: '{}' },
        sink,
        controller.signal,
    );
    controller.abort();
    const err = await t.throwsAsync(() => pending);

    t.is(calls.length, 1);
    t.is(calls[0].redirect, 'manual');
    t.is(errorCode(err), 'aborted');
    t.deepEqual(stripElapsed(sink.activities), [
        { kind: 'end', status: null, outcome: 'aborted', chunkCount: 0, byteCount: 0 },
    ]);
});

test.serial('i18n: klucz http.redirect_blocked oddaje dokładne komunikaty PL i EN', async t => {
    await withLocale('pl', async () => {
        t.is(translate('http.redirect_blocked'), EXPECTED_PL);
    });
    await withLocale('en', async () => {
        t.is(translate('http.redirect_blocked'), EXPECTED_EN);
    });
});
