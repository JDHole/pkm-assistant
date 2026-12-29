import test from 'ava';
import { deepseekProvider } from './deepseek.js';
import { collect, collectEvents, makeCtx } from '../testing/harness.js';
import type { ChatRequest, ProviderContext, StreamEvent } from '../contracts.js';

/**
 * Przechwycenie `usage` ze streamu (opcja `stream_options: { include_usage: true }`).
 * Bez niej API OpenAI-kształtne NIE zwraca zużycia tokenów w streamingu, więc pętla agenta
 * spada na estymatę i zaniża koszt wielokrotnie.
 *
 * ⚠️ `usage` bez danych zostaje PUSTYM OBIEKTEM - nie `undefined`, nie zera.
 * Pusty obiekt jest sygnałem dla pętli „estymuj".
 */
const REQ: ChatRequest = { messages: [{ role: 'user', content: 'hej' }] };
const CTX: ProviderContext = makeCtx({ modelId: 'deepseek-flash' });

function decode(chunks: string[]) {
    return collect(deepseekProvider.createStreamDecoder(REQ, CTX), chunks);
}

test('parser streamu przechwytuje usage z ostatniego chunka (choices: [])', t => {
    const out = decode([
        'data: {"id":"c1","choices":[{"delta":{"content":"Cześć"}}]}',
        // Chunk zamykający z include_usage: PUSTE choices + usage.
        'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":1234,"completion_tokens":56,"total_tokens":1290}}',
    ]);

    t.is(out.usage.prompt_tokens, 1234);
    t.is(out.usage.completion_tokens, 56);
    // Treść zebrana wcześniej nie ucierpiała.
    t.is(out.choices[0].message.content, 'Cześć');
});

test('bez chunka z usage zwrotka zostaje pusta — czyli pętla wie, że ma estymować', t => {
    const out = decode(['data: {"id":"c1","choices":[{"delta":{"content":"hej"}}]}']);
    t.is(out.usage.prompt_tokens, undefined);
    t.is(out.usage.completion_tokens, undefined);
    t.deepEqual(out.usage, {}, 'pusty obiekt, nie undefined i nie zera');
});

/**
 * Granice ramek i sentinel końca tury (mutacje na `isCompleteFrame` / `consumeLine`).
 *
 * Sieć nie tnie porcji na granicach ramek, więc dekoder musi umieć trzy rzeczy naraz:
 * domknąć turę ramką, która przyszła BEZ kończącego znaku nowej linii, poczekać na resztę
 * bajtów ramki rozciętej w środku JSON-a i nie pomylić jednego z drugim.
 */
/** Widoczna treść wypuszczona przez dekoder, w kolejności. */
const texts = (events: StreamEvent[]): string[] =>
    events.filter((e): e is Extract<StreamEvent, { type: 'text' }> => e.type === 'text').map(e => e.delta);

const DONE_FRAME = 'data: {"choices":[{"delta":{"content":"hej"},"finish_reason":"stop"}]}\ndata: [DONE]';

test('sentinel bez kończącej nowej linii kończy turę JUŻ w tej porcji', t => {
    const decoder = deepseekProvider.createStreamDecoder(REQ, CTX);
    const events = decoder.feed(DONE_FRAME);

    t.true(events.some(e => e.type === 'done'), 'ogon porcji jest kompletną ramką — nie ma na co czekać');
    t.is(events.filter(e => e.type === 'done').length, 1, 'koniec tury dokładnie raz');
    t.is(decoder.droppedFrames, 0);
});

test('sentinel bez spacji po `data:` też kończy turę i nie ląduje w koszu', t => {
    const decoder = deepseekProvider.createStreamDecoder(REQ, CTX);
    const events = decoder.feed('data:[DONE]\n');

    t.true(events.some(e => e.type === 'done'), 'liczy się ŁADUNEK ramki, nie odstęp po dwukropku');
    t.is(decoder.droppedFrames, 0, '`[DONE]` nie jest JSON-em — bez rozpoznania sentinela poszedłby do kosza');
});

test('ramka rozcięta w środku JSON-a czeka na resztę bajtów zamiast iść do kosza', t => {
    const decoder = deepseekProvider.createStreamDecoder(REQ, CTX);
    const first = decoder.feed('data: {"choices":[{"delta":{"content":"he');

    t.deepEqual(first, [], 'niedomknięty JSON nie jest kompletną ramką');
    t.is(decoder.droppedFrames, 0, 'czekanie na resztę porcji to nie jest zgubiona ramka');

    const second = decoder.feed('llo"}}]}\n');
    t.deepEqual(
        texts(second),
        ['hello'],
        'skleiona ramka oddaje CAŁĄ treść',
    );
    t.is(decoder.droppedFrames, 0);
});

test('ramka trwale niesparsowalna ląduje w koszu, ale nie kończy strumienia', t => {
    const decoder = deepseekProvider.createStreamDecoder(REQ, CTX);
    const events = decoder.feed('data: {nie-json}\ndata: {"choices":[{"delta":{"content":"dalej"}}]}\n');

    t.is(decoder.droppedFrames, 1, 'kosz zostawia ślad, z którego ChatModel robi ostrzeżenie');
    t.deepEqual(
        texts(events),
        ['dalej'],
        'kolejna ramka po śmieciu ma dojść w całości',
    );
});

// ── payload.error z kluczem NIESTANDARDOWYM w treści ────────────
//
// `consumePayload` normalizuje `payload.error` przez `normalizeError`, potem `secureProviderError`
// (redakcja PO WARTOŚCI + maska WZORCEM, w tej kolejności). `maskSensitiveData` (wzorzec
// kształtu) sam nie łapie klucza bez znanego prefiksu (np. `sk-` za krótki, żeby dopasować się
// do wzorca OpenAI — `{20,}` znaków); nazwa pola `key:` przed sekretem JEST wrażliwa
// (`SENSITIVE_KEY_RE`), więc maska po nazwie pola by go też znalazła — ale dałaby maskowanie
// CZĘŚCIOWE (`sk-l***1234`), nie pełne `[REDACTED]`. Redakcja PO WARTOŚCI klucza użytego w
// żądaniu (`ctx.apiKey`) jest jedyną warstwą, która daje dokładnie ten wynik.

test('payload.error z kluczem NIESTANDARDOWYM w treści — klucz NIE ma prawa wyjść w error.message', t => {
    const ctx = makeCtx({ modelId: 'deepseek-flash', apiKey: 'sk-live-ABCDEFGH1234' });
    const decoder = deepseekProvider.createStreamDecoder(REQ, ctx);

    const events = collectEvents(decoder, [
        'data: {"error":{"message":"bad key: sk-live-ABCDEFGH1234"}}\n',
    ]);

    const errorEvent = events.find((e): e is Extract<StreamEvent, { type: 'error' }> => e.type === 'error');
    t.truthy(errorEvent, 'dekoder musi wypuścić zdarzenie error dla payloadu z polem error');
    t.false(errorEvent!.error.message.includes('ABCDEFGH1234'), errorEvent!.error.message);
    t.is(errorEvent!.error.message, 'bad key: [REDACTED]');
});

test('payload.error z kluczem — redakcja działa mimo końcowej nowej linii w ctx.apiKey (trim przed porównaniem)', t => {
    const ctx = makeCtx({ modelId: 'deepseek-flash', apiKey: 'sk-live-ABCDEFGH1234\n' });
    const decoder = deepseekProvider.createStreamDecoder(REQ, ctx);

    const events = collectEvents(decoder, [
        'data: {"error":{"message":"bad key: sk-live-ABCDEFGH1234"}}\n',
    ]);

    const errorEvent = events.find((e): e is Extract<StreamEvent, { type: 'error' }> => e.type === 'error');
    t.truthy(errorEvent, 'dekoder musi wypuścić zdarzenie error dla payloadu z polem error');
    t.is(errorEvent!.error.message, 'bad key: [REDACTED]',
        'klucz z końcową nową linią w kontekście musi zredagować treść błędu bez niej');
});
