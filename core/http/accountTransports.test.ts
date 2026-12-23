/** Transporty dla serwerów bez CORS: Node na komputerze, całe ciało naraz na telefonie. Prawdziwy serwer lokalny. */
import test from 'ava';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BufferedStreamTransport } from './BufferedStreamTransport.js';
import { NodeStreamTransport } from './NodeStreamTransport.js';
import type { NodeRequestModule } from './NodeStreamTransport.js';
import type { HttpClient, HttpRequestSpec, HttpResponse, HttpStreamActivity, StreamSink } from './contracts.js';

const node = http as unknown as NodeRequestModule;
const code = (error: unknown) => (error as { code?: string }).code;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function withServer(handler: http.RequestListener, run: (url: string) => Promise<void>): Promise<void> {
    const server = http.createServer(handler);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`); } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}
const spec = (url: string, extra: Partial<HttpRequestSpec> = {}): HttpRequestSpec => ({ url, method: 'POST', headers: {}, body: '{}', ...extra });
function recorder(): StreamSink & { chunks: string[]; seen: HttpStreamActivity[] } {
    const chunks: string[] = [];
    const seen: HttpStreamActivity[] = [];
    return { chunks, seen, onChunk: text => { chunks.push(text); }, onActivity: activity => { seen.push(activity); } };
}

test('Node: porcje w kolejności, znak rozcięty między porcjami cały, żądanie dochodzi w komplecie', async t => {
    let received = '';
    const bytes = Buffer.from('zażółć 🙂 koniec', 'utf8');
    const cut = Buffer.from('zażółć ', 'utf8').length + 2;
    await withServer((req, res) => {
        t.is(req.method, 'POST');
        t.is(req.headers.authorization, 'Bearer abc');
        req.on('data', (part: Buffer) => { received += part.toString(); });
        req.on('end', () => {
            res.writeHead(200, { 'X-Request-Id': 'r1' });
            res.write(bytes.subarray(0, cut));
            setTimeout(() => res.end(bytes.subarray(cut)), 20);
        });
    }, async url => {
        const sink = recorder();
        const result = await new NodeStreamTransport(node).open(spec(url, { headers: { Authorization: 'Bearer abc' }, body: '{"a":"ż"}' }), sink, new AbortController().signal);
        t.deepEqual([result.status, result.body, result.headers['x-request-id']], [200, '', 'r1']);
        t.is(sink.chunks.join(''), 'zażółć 🙂 koniec');
        t.is(sink.chunks[0], 'zażółć ');
        t.is(received, '{"a":"ż"}');
        t.deepEqual(sink.seen.map(item => item.kind), ['response', 'chunk', 'chunk', 'end']);
        const end = sink.seen[3];
        t.true(end.kind === 'end' && end.outcome === 'complete' && end.byteCount === bytes.length);
    });
});

test('Node: status błędu wraca z ciałem i nie trafia do odbiornika', async t => {
    await withServer((_req, res) => { res.writeHead(429, { 'Retry-After': '7' }); res.end('{"error":{"code":"x"}}'); }, async url => {
        const sink = recorder();
        const result = await new NodeStreamTransport(node).open(spec(url), sink, new AbortController().signal);
        t.deepEqual([result.status, result.body, result.headers['retry-after']], [429, '{"error":{"code":"x"}}', '7']);
        t.deepEqual(sink.chunks, []);
    });
});

test('Node: abort przerywa połączenie, a druga porcja nie dochodzi', async t => {
    let closed = false;
    await withServer((_req, res) => {
        res.on('close', () => { closed = true; });
        res.writeHead(200);
        res.write('pierwsza');
        setTimeout(() => res.write('druga'), 60);
    }, async url => {
        const sink = recorder();
        const stop = new AbortController();
        const pending = new NodeStreamTransport(node).open(spec(url), sink, stop.signal);
        while (!sink.chunks.length) await wait(5);
        stop.abort();
        t.is(code(await t.throwsAsync(pending)), 'aborted');
        await wait(90);
        t.deepEqual(sink.chunks, ['pierwsza']);
        t.true(closed, 'serwer widzi zamknięte połączenie');
    });
});

test('Node: abort przed otwarciem nie wysyła żądania', async t => {
    let hits = 0;
    await withServer((_req, res) => { hits++; res.end(); }, async url => {
        const stop = new AbortController();
        stop.abort();
        t.is(code(await t.throwsAsync(new NodeStreamTransport(node).open(spec(url), recorder(), stop.signal))), 'aborted');
        await wait(20);
        t.is(hits, 0);
    });
});

test('Node: twardy limit czasu, zerwane połączenie i przekierowanie są błędem bez sekretu', async t => {
    const secret = 'eyJsekret-1234567890';
    const failing = async (handler: http.RequestListener, extra: Partial<HttpRequestSpec> = {}) => {
        let error: Error | undefined;
        await withServer(handler, async url => {
            error = await t.throwsAsync(new NodeStreamTransport(node).open(spec(url, { headers: { Authorization: `Bearer ${secret}` }, ...extra }), recorder(), new AbortController().signal));
        });
        t.false(`${error!.message} ${JSON.stringify(error)}`.includes(secret));
        return error!;
    };
    t.is(code(await failing(() => { /* serwer milczy */ }, { timeoutMs: 30 })), 'timeout');
    t.is(code(await failing((_req, res) => { res.writeHead(200); res.write('połowa'); setTimeout(() => res.destroy(), 20); })), 'transport');
    let followed = 0;
    const redirect = await failing((req, res) => {
        if (req.url === '/dalej') { followed++; res.end('ok'); return; }
        res.writeHead(302, { Location: '/dalej' });
        res.end();
    });
    t.is(code(redirect), 'transport');
    t.regex(redirect.message, /redirect/i);
    t.is(followed, 0);
});

test('Node: błąd odbiornika wraca tym samym obiektem i zamyka połączenie', async t => {
    let closed = false;
    const mine = new Error('mój błąd');
    await withServer((_req, res) => { res.on('close', () => { closed = true; }); res.writeHead(200); res.write('x'); }, async url => {
        const error = await t.throwsAsync(new NodeStreamTransport(node).open(spec(url), { onChunk: () => { throw mine; } }, new AbortController().signal));
        t.is(error, mine);
        await wait(20);
        t.true(closed);
    });
});

function client(send: (spec: HttpRequestSpec) => Promise<Partial<HttpResponse>>): HttpClient {
    return { send: async request => ({ status: 200, headers: {}, text: '', json: () => { throw new Error('nieużywane'); }, ...await send(request) }) };
}

test('telefon: całe ciało jedną porcją, błąd z ciałem, znacznik buffered', async t => {
    const sink = recorder();
    const transport = new BufferedStreamTransport(client(async request => {
        t.is(request.timeoutMs, 600000);
        return { text: 'całe ciało', headers: { a: 'b' } };
    }));
    t.true(transport.buffered);
    t.deepEqual(await transport.open(spec('https://x.test'), sink, new AbortController().signal), { status: 200, headers: { a: 'b' }, body: '' });
    t.deepEqual(sink.chunks, ['całe ciało']);
    const refused = await new BufferedStreamTransport(client(async () => ({ status: 403, text: 'nie' }))).open(spec('https://x.test'), sink, new AbortController().signal);
    t.deepEqual([refused.status, refused.body, sink.chunks.length], [403, 'nie', 1]);
});

test('telefon: po Stopie obietnica odrzuca się od razu, a spóźnione ciało przepada', async t => {
    let answer!: (value: Partial<HttpResponse>) => void;
    const sink = recorder();
    const stop = new AbortController();
    const pending = new BufferedStreamTransport(client(() => new Promise(resolve => { answer = resolve; }))).open(spec('https://x.test'), sink, stop.signal);
    stop.abort();
    t.is(code(await t.throwsAsync(pending)), 'aborted');
    answer({ text: 'za późno' });
    await wait(5);
    t.deepEqual(sink.chunks, []);
});
