/**
 * Polityka 429 - okno backoffu.
 *
 * Transport NIE ponawia niczego: ujawnia `status` i `headers`, a politykę prowadzi
 * `ChatModel`. Testy przechwytują seam `ChatModel.scheduleRetry` - zero realnego czekania,
 * zero pomiarów zegara ściennego (klasa usterki, której ten projekt już raz się nauczył
 * unikać: patrz nagłówek `ChatModel.concurrent.test.ts`).
 */
import test from 'ava';
import { ChatModel } from './ChatModel.js';
import { openaiProvider } from './providers/openai.js';
import { STREAM_RETRY_BASE_DELAY_MS, STREAM_MAX_RETRIES } from './contracts.js';
import { __test__ as gateTest, acquireSlot } from './requestGate.js';
import { CapturingHttpClient, ScriptedTransport, makeCtx, makeSettings } from './testing/harness.js';
import type { ChatRequest, NormalizedError, StreamHandlers } from './contracts.js';

const REQ: ChatRequest = { messages: [{ role: 'user', content: 'czesc' }] };

/** Podklasa z przechwyconym seamem czasu: zaplanowane ponowienia lądują w `scheduled`. */
function makeRetryModel(endpoint?: string) {
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    class SeamModel extends ChatModel {
        static override scheduleRetry(fn: () => void, ms: number): void { scheduled.push({ fn, ms }); }
    }
    const transport = new ScriptedTransport();
    const model = new SeamModel({
        provider: openaiProvider,
        ctx: makeCtx({ modelId: 'gpt-4o', apiKey: 'sk-test', ...(endpoint !== undefined ? { endpoint } : {}) }),
        http: new CapturingHttpClient(),
        transport,
        gate: { acquireSlot },
        settings: makeSettings({ chat: { platform: 'openai' } }),
    });
    return { model, transport, scheduled };
}

const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise(res => setImmediate(res));
};

test.beforeEach(() => { gateTest.reset(); });

test.serial('okno backoffu 429 rośnie wykładniczo od STREAM_RETRY_BASE_DELAY_MS', async t => {
    const { model, transport, scheduled } = makeRetryModel();
    const p = model.stream(REQ, {});

    // Trzy kolejne 429 - po każdym model planuje ponowienie przez seam i sam je odpala.
    for (let round = 0; round < STREAM_MAX_RETRIES; round++) {
        await flush();
        t.is(transport.opens, round + 1, `runda ${round}: transport otwarty dokładnie raz na próbę`);
        transport.fail(429, '', {});
        await flush();
        t.is(scheduled.length, round + 1, `runda ${round}: zaplanowano dokładnie jedno ponowienie`);
        scheduled[round].fn();
    }

    await flush();
    transport.fail(429, '', {});
    await p.catch(() => { /* wyczerpany sufit */ });

    t.deepEqual(
        scheduled.map(s => s.ms),
        [STREAM_RETRY_BASE_DELAY_MS, STREAM_RETRY_BASE_DELAY_MS * 2, STREAM_RETRY_BASE_DELAY_MS * 4],
        'kolejne okna: 1500, 3000, 6000 ms — wykładniczo ×2 od bazy z kontraktu',
    );
    t.is(STREAM_RETRY_BASE_DELAY_MS, 1500, 'baza jest faktem kontraktowym');
});

test.serial('429 z nagłówkiem Retry-After wygrywa nad backoffem wykładniczym', async t => {
    const { model, transport, scheduled } = makeRetryModel();
    const p = model.stream(REQ, {});

    await flush();
    transport.fail(429, '', { 'retry-after': '7' });
    await flush();

    t.is(scheduled.length, 1, 'jedno zaplanowane ponowienie');
    t.is(scheduled[0].ms, 7000, 'Retry-After w sekundach (7) wygrywa nad bazą 1500 ms');

    // Sprzątanie: odpalamy i domykamy turę sentinelem.
    scheduled[0].fn();
    await flush();
    transport.push('data: [DONE]\n\n');
    transport.closeOk();
    await p.catch(() => { /* sprzątanie */ });
});

/**
 * `Retry-After: 0` to poprawna odpowiedź serwera („ponów od razu"), a nie brak nagłówka.
 * Zaostrzenie warunku do `> 0` bez tego testu przechodziłoby cały pakiet: model dokładałby
 * userowi 1,5 s czekania tam, gdzie serwer wyraźnie powiedział „już".
 */
test.serial('Retry-After: 0 daje ZEROWE okno backoffu, nie bazowe 1500 ms', async t => {
    const { model, transport, scheduled } = makeRetryModel();
    const p = model.stream(REQ, {});

    await flush();
    transport.fail(429, '', { 'retry-after': '0' });
    await flush();

    t.is(scheduled.length, 1, 'jedno zaplanowane ponowienie');
    t.is(scheduled[0].ms, 0, 'serwer powiedział „ponów natychmiast" — model nie ma prawa dokładać własnego backoffu');

    // Sprzątanie: odpalamy ponowienie i domykamy turę sentinelem.
    scheduled[0].fn();
    await flush();
    transport.push('data: [DONE]\n\n');
    transport.closeOk();
    await p.catch(() => { /* sprzątanie */ });
});

/** `Retry-After` z datą (RFC 9110 dopuszcza obie formy) NIE jest liczbą - wraca backoff. */
test.serial('Retry-After z datą jest ignorowany — zostaje backoff wykładniczy', async t => {
    const { model, transport, scheduled } = makeRetryModel();
    const p = model.stream(REQ, {});

    await flush();
    transport.fail(429, '', { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' });
    await flush();

    t.is(scheduled[0].ms, STREAM_RETRY_BASE_DELAY_MS, 'nieliczbowa wartość nie może zamienić się w 0 ani w NaN');

    scheduled[0].fn();
    await flush();
    transport.push('data: [DONE]\n\n');
    transport.closeOk();
    await p.catch(() => { /* sprzątanie */ });
});

test.serial('429 przy wyczerpanych środkach kończy turę od razu bez ponowień', async t => {
    const { model, transport, scheduled } = makeRetryModel();
    let handlerError: Parameters<NonNullable<StreamHandlers['error']>>[0] | null = null;
    const p = model.stream(REQ, { error: err => { handlerError = err; } });

    await flush();
    t.is(transport.opens, 1);
    transport.fail(429, JSON.stringify({
        error: {
            message: 'Your credit balance is too low.',
            type: 'insufficient_quota',
            param: null,
            code: 'credit_balance_exhausted',
        },
    }), {});
    await flush();

    t.is(transport.opens, 1, 'odmowa rozliczeniowa otwiera transport dokładnie raz');
    t.is(scheduled.length, 0, 'zero zaplanowanych ponowień');

    const rejected = await Promise.race([
        p.then(() => null, (err: NormalizedError) => err),
        flush().then(() => null),
    ]);
    t.truthy(rejected, 'tura odrzucona błędem');
    t.is(rejected!.http_status, 429);
    t.is(rejected!.code, 'credit_balance_exhausted');
    t.is(rejected!.message, 'Your credit balance is too low.');
    t.deepEqual(handlerError, rejected, 'komunikat serwera dociera też do handlers.error');
});

test.serial('429 dla rate_limit_exceeded z type tokens nadal ponawia się 3 razy', async t => {
    const { model, transport, scheduled } = makeRetryModel();
    const p = model.stream(REQ, {});
    const body = JSON.stringify({
        error: {
            message: 'Rate limit reached for tokens per min.',
            type: 'tokens',
            param: null,
            code: 'rate_limit_exceeded',
        },
    });

    for (let round = 0; round < 3; round++) {
        await flush();
        t.is(transport.opens, round + 1);
        transport.fail(429, body, {});
        await flush();
        t.is(scheduled.length, round + 1);
        scheduled[round].fn();
    }

    await flush();
    t.is(transport.opens, 4);
    transport.fail(429, body, {});
    const err = await p.then(() => null, (e: NormalizedError) => e);

    t.is(transport.opens, 4);
    t.is(scheduled.length, 3);
    t.is(err?.http_status, 429);
    t.is(err?.code, 'rate_limit_exceeded');
});

test.serial('429 dla limitu wydatków bez typu insufficient_quota otwiera transport raz', async t => {
    const { model, transport, scheduled } = makeRetryModel();
    const p = model.stream(REQ, {});

    await flush();
    transport.fail(429, JSON.stringify({
        error: {
            message: 'Project spend limit exceeded.',
            type: null,
            param: null,
            code: 'project_spend_limit_exceeded',
        },
    }), {});
    await flush();

    t.is(transport.opens, 1);
    t.is(scheduled.length, 0);
    const err = await Promise.race([
        p.then(() => null, (e: NormalizedError) => e),
        flush().then(() => null),
    ]);
    t.is(err?.http_status, 429);
    t.is(err?.code, 'project_spend_limit_exceeded');
});

test.serial('ta sama odmowa 429 pod własnym adresem nadal ponawia się jak dotąd', async t => {
    const { model, transport, scheduled } = makeRetryModel('https://most.example.com/v1/chat/completions');
    const p = model.stream(REQ, {});
    const body = JSON.stringify({
        error: {
            message: 'Your credit balance is too low.',
            type: 'insufficient_quota',
            param: null,
            code: 'credit_balance_exhausted',
        },
    });

    for (let round = 0; round < 3; round++) {
        await flush();
        t.is(transport.opens, round + 1);
        transport.fail(429, body, {});
        await flush();
        t.is(scheduled.length, round + 1);
        scheduled[round].fn();
    }

    await flush();
    t.is(transport.opens, 4);
    transport.fail(429, body, {});
    const err = await p.then(() => null, (e: NormalizedError) => e);

    t.is(transport.opens, 4);
    t.is(scheduled.length, 3);
    t.is(err?.http_status, 429);
    t.is(err?.code, 'credit_balance_exhausted');
});
