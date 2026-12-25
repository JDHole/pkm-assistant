import test from 'ava';
import { geminiProvider } from './gemini.js';
import { CapturingHttpClient, collect, makeCtx } from '../testing/harness.js';
import type { ChatRequest, OpenAiCompletion, ProviderContext } from '../contracts.js';

/**
 * Testy charakteryzujące dostawcę Gemini.
 *
 * Kontekst: to JEDYNY dostawca w repo, który tłumaczy na kształt SPOZA rodziny OpenAI (role,
 * części treści, `functionCall`, `usageMetadata`, własny akumulator myślenia).
 *
 * Ten plik NICZEGO nie naprawia. Spisuje zachowanie tłumaczy w obie strony (żądanie → Gemini,
 * odpowiedź → kształt kanoniczny), żeby przyszła zmiana musiała się przyznać, co psuje. Piny
 * pod koniec pliku mają być spełnione OD PIERWSZEGO DNIA, więc są zwykłymi testami.
 */
const REQ: ChatRequest = { messages: [{ role: 'user', content: 'hej' }] };
const CTX: ProviderContext = makeCtx({ modelId: 'gemini-2.5-pro', apiKey: 'test-key', maxOutputTokens: 4096 });

test('gemini/request: wynik narzędzia odnajduje nazwę po identyfikatorze', t => {
  const body = geminiBody({ messages: [
    { role: 'assistant', tool_calls: [
      { id: 'a', type: 'function', function: { name: 'first', arguments: '{}' } },
      { id: 'b', type: 'function', function: { name: 'second', arguments: '{}' } },
    ] },
    { role: 'tool', tool_call_id: 'b', content: 'wynik' },
  ] });
  t.deepEqual(body.contents[1], { role: 'user', parts: [{ functionResponse: { name: 'second', response: { result: 'wynik' } } }] });
});

test('gemini/request: równoległe wyniki tej samej funkcji trafiają do jednej tury user w kolejności wywołań', t => {
  const body = geminiBody({ messages: [
    { role: 'user', content: 'odczytaj oba pliki' },
    { role: 'assistant', tool_calls: [
      { id: 'call_A', type: 'function', function: { name: 'read_note', arguments: '{"path":"A.md"}' } },
      { id: 'call_B', type: 'function', function: { name: 'read_note', arguments: '{"path":"B.md"}' } },
    ] },
    { role: 'tool', tool_call_id: 'call_B', content: 'treść B' },
    { role: 'tool', tool_call_id: 'call_A', content: 'treść A' },
  ] });
  t.deepEqual(body.contents, [
    { role: 'user', parts: [{ text: 'odczytaj oba pliki' }] },
    { role: 'model', parts: [
      { functionCall: { name: 'read_note', args: { path: 'A.md' } } },
      { functionCall: { name: 'read_note', args: { path: 'B.md' } } },
    ] },
    { role: 'user', parts: [
      { functionResponse: { name: 'read_note', response: { result: 'treść A' } } },
      { functionResponse: { name: 'read_note', response: { result: 'treść B' } } },
    ] },
  ]);
});

/** Odpowiedź non-streaming przetłumaczona na kształt kanoniczny. */
function respondTo(payload: unknown): OpenAiCompletion {
  return geminiProvider.parseCompletion(payload, REQ, CTX);
}

/** Body żądania rozpakowane z JSON-a, bo `buildRequest` oddaje je stringiem. */
function geminiBody(req: Record<string, unknown>) {
  const spec = geminiProvider.buildRequest({ model: 'gemini-2.5-pro', ...req } as ChatRequest, CTX, false);
  return JSON.parse(spec.body ?? '{}') as {
    contents: Array<{ role?: string; parts: Array<Record<string, unknown>> }>;
    generationConfig: Record<string, unknown>;
    tools?: Array<{ function_declarations: Array<Record<string, unknown>> }>;
    tool_config?: { function_calling_config: { mode: string } };
  };
}

/** Czy porcja niesie koniec strumienia (zdarzenie `done` dekodera). */
const endsStream = (chunk: string) =>
  geminiProvider.createStreamDecoder(REQ, CTX).feed(chunk).some(e => e.type === 'done');

/**
 * Karmi dekoder porcjami i akumuluje zdarzenia w snapshot - zamiennik dawnej pary
 * „przetwórz porcję" + „zamień stan adaptera na kształt kanoniczny".
 */
function streamSnapshot(chunks: string[]): OpenAiCompletion {
  return collect(geminiProvider.createStreamDecoder(REQ, CTX), chunks);
}

// ─────────────────────────────────────────────────────────────────────────────
// Żądanie: OpenAI -> Gemini
// ─────────────────────────────────────────────────────────────────────────────

test('gemini/request: role assistant staje się model, user zostaje, nieznana rola przechodzi bez zmian', t => {
  const body = geminiBody({
    messages: [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'function', content: 'c' },
      { role: 'tool', content: 'd' },
    ],
  });

  t.deepEqual(body.contents.map(c => c.role), ['user', 'model', 'model', 'tool']);
});

test('gemini/request: wiadomości system są zlepiane i wchodzą JAKO PIERWSZA tura user', t => {
  const body = geminiBody({
    messages: [
      { role: 'system', content: 'reguła 1' },
      { role: 'user', content: 'pytanie' },
      { role: 'system', content: 'reguła 2' },
    ],
  });

  // Gemini nie ma roli `system`, więc adapter robi z niej pierwszą turę użytkownika.
  t.is(body.contents.length, 2);
  t.is(body.contents[0].role, 'user');
  t.deepEqual(body.contents[0].parts, [{ text: 'reguła 1\nreguła 2' }]);
  // Kolejność źródłowa systemów zachowana, ogonowy `\n` przycięty.
  t.deepEqual(body.contents[1].parts, [{ text: 'pytanie' }]);
});

test('gemini/request: brak wiadomości system nie dokłada pustej tury', t => {
  const body = geminiBody({ messages: [{ role: 'user', content: 'samo pytanie' }] });

  t.is(body.contents.length, 1);
  t.is(body.contents[0].role, 'user');
});

test('gemini/request: image_url jpg jest przepisywany na image/jpeg, dane brane zza przecinka', t => {
  const body = geminiBody({
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'opisz' },
        { type: 'image_url', image_url: { url: 'data:image/jpg;base64,QUJD' } },
      ],
    }],
  });

  t.deepEqual(body.contents[0].parts[0], { text: 'opisz' });
  // `image/jpg` -> `image/jpeg`: serwer Gemini odrzuca skróconą formę.
  t.deepEqual(body.contents[0].parts[1], { inline_data: { mime_type: 'image/jpeg', data: 'QUJD' } });
});

test('gemini/request: tool_choice inne niż none daje tryb AUTO, none nie dokłada tool_config', t => {
  const tools = [{ type: 'function', function: { name: 'read', description: 'czyta', parameters: { type: 'object' } } }];

  const auto = geminiBody({ messages: [{ role: 'user', content: 'x' }], tools, tool_choice: 'required' });
  // Świadoma decyzja adaptera: ANY łamie zwykłe odpowiedzi, więc nawet `required` schodzi do AUTO.
  t.is(auto.tool_config?.function_calling_config.mode, 'AUTO');
  t.deepEqual(auto.tools?.[0].function_declarations[0], { name: 'read', description: 'czyta', parameters: { type: 'object' } });

  const none = geminiBody({ messages: [{ role: 'user', content: 'x' }], tools, tool_choice: 'none' });
  t.is(none.tool_config, undefined);
  t.truthy(none.tools, 'deklaracje narzędzi jadą nawet przy tool_choice=none');
});

test('gemini/request: thinking=true daje budżet 8192, liczba jedzie wprost, brak pola nie dokłada thinkingConfig', t => {
  t.deepEqual(
    geminiBody({ messages: [{ role: 'user', content: 'x' }], thinking: true }).generationConfig.thinkingConfig,
    { thinkingBudget: 8192 },
  );
  t.deepEqual(
    geminiBody({ messages: [{ role: 'user', content: 'x' }], thinking: 2048 }).generationConfig.thinkingConfig,
    { thinkingBudget: 2048 },
  );
  t.is(
    geminiBody({ messages: [{ role: 'user', content: 'x' }] }).generationConfig.thinkingConfig,
    undefined,
  );
});

test('gemini/request: max_tokens jawnie podane trafia do generationConfig.maxOutputTokens', t => {
  const body = geminiBody({ messages: [{ role: 'user', content: 'x' }], max_tokens: 2048 });
  t.is(body.generationConfig.maxOutputTokens, 2048, 'buildRequest() ma forwardować max_tokens — mutacja usuwająca tę linię ma paść');
});

test('gemini/request: max_tokens BEZ jawnej wartości spada na maxOutputTokens kontekstu', t => {
  const body = geminiBody({ messages: [{ role: 'user', content: 'x' }] });
  // `CTX.maxOutputTokens = 4096` (nagłówek tego pliku) - fallback `req.max_tokens
  // || ctx.maxOutputTokens`, druga strona TEJ SAMEJ decyzji.
  t.is(body.generationConfig.maxOutputTokens, 4096, 'brak jawnego max_tokens ma spaść na fallback kontekstu, nie zniknąć z body');
});

// ─────────────────────────────────────────────────────────────────────────────
// Odpowiedź: Gemini -> OpenAI
// ─────────────────────────────────────────────────────────────────────────────

test('gemini/response: części z thought:true idą do reasoning_content, nie do treści', t => {
  const out = respondTo({
    candidates: [{
      content: { role: 'model', parts: [
        { text: 'liczę w głowie', thought: true },
        { text: 'wynik to 42' },
      ] },
      finishReason: 'STOP',
    }],
  });

  const message = out.choices![0].message as { content: string; reasoning_content?: string };
  t.is(message.content, 'wynik to 42', 'myślenie NIE może wyciec do widocznej treści');
  t.is(message.reasoning_content, 'liczę w głowie');
});

test('gemini/response: functionCall staje się tool_calls z argumentami jako STRING', t => {
  const out = respondTo({
    candidates: [{
      content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name: 'read', args: { path: 'a.md' } } }] },
      finishReason: 'STOP',
    }],
  });

  const calls = (out.choices![0].message as { tool_calls?: Array<Record<string, never>> }).tool_calls!;
  t.is(calls.length, 1);
  t.deepEqual(calls[0] as unknown, {
    id: 'call_1',
    type: 'function',
    function: { name: 'read', arguments: '{"path":"a.md"}' },
  });
});

test('gemini/response: functionCall bez id dostaje id wygenerowane lokalnie', t => {
  const out = respondTo({
    candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'list' } }] }, finishReason: 'STOP' }],
  });

  const calls = (out.choices![0].message as { tool_calls?: Array<{ id: string }> }).tool_calls!;
  t.regex(calls[0].id, /^call_\d+_[a-z0-9]+$/, 'id musi powstać, bo pętla narzędzi paruje po nim wynik');
});

test('gemini/response: słownik powodów zakończenia', t => {
  const reason = (finishReason: string) =>
    respondTo({ candidates: [{ content: { role: 'model', parts: [{ text: '' }] }, finishReason }] })
      .choices[0].finish_reason;

  t.is(reason('STOP'), 'stop');
  t.is(reason('MAX_TOKENS'), 'length');
  t.is(reason('SAFETY'), 'content_filter');
  t.is(reason('RECITATION'), 'content_filter');
  // Powód spoza słownika przechodzi zmałymi literami - kontrakt „nie gub informacji".
  t.is(reason('MALFORMED_FUNCTION_CALL'), 'malformed_function_call');
});

test('gemini/response: usageMetadata mapuje się na liczniki OpenAI, brak metadanych daje nulle', t => {
  const withUsage = respondTo({
    candidates: [{ content: { role: 'model', parts: [{ text: 'x' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 },
  });
  t.deepEqual(withUsage.usage as unknown, { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 });

  const noUsage = respondTo({
    candidates: [{ content: { role: 'model', parts: [{ text: 'x' }] }, finishReason: 'STOP' }],
  });
  t.deepEqual(noUsage.usage as unknown, { prompt_tokens: null, completion_tokens: null, total_tokens: null });
});

test('gemini/response: kandydat BEZ content oddaje pustą wiadomość asystenta', t => {
  // Kandydat istnieje, ale nie ma treści - strażnik ma oddać obiekt wiadomości, nie pusty string.
  const out = respondTo({ candidates: [{ finishReason: 'SAFETY' }] });

  t.deepEqual(out.choices![0].message as unknown, { role: 'assistant', content: '' });
  t.is(out.choices![0].finish_reason, 'content_filter');
});

test('gemini/response: payload z polem `error` oddaje znormalizowany błąd zamiast rzucać', t => {
  const out = respondTo({ error: { message: 'API key not valid.' } }) as unknown as {
    error?: { message: string; code: string; http_status: number | null };
  };

  t.truthy(out.error, 'gałąź błędu ma dojść jako {error:...}, nie wywalić się wyjątkiem na this._res.candidates[0]');
  t.is(out.error!.message, 'API key not valid.');
  t.is(out.error!.code, 'UNKNOWN', 'payload Gemini nie niesie kodu — normalizeError ma dać jawny fallback, nie undefined');
});

// ── payload.error z kluczem NIESTANDARDOWYM w treści ────────────
//
// `parseCompletion`/`feed` normalizują `payload.error` przez `secureGeminiError` (redakcja PO
// WARTOŚCI + maska WZORCEM, ten sam wzorzec co w `OpenAiCompatibleProvider`/`anthropic.ts`).
// Klucz bez znanego prefiksu nie łapie się na wzorzec `maskSensitiveData` sam z siebie -
// redakcja PO WARTOŚCI klucza użytego w żądaniu (`ctx.apiKey`) jest tym, co daje dokładnie
// `[REDACTED]` w wyniku.

test('gemini/response: payload.error z kluczem NIESTANDARDOWYM w treści — klucz NIE ma prawa wyjść w error.message', t => {
  const ctx = makeCtx({ modelId: 'gemini-2.5-pro', apiKey: 'sk-live-ABCDEFGH1234' });
  const out = geminiProvider.parseCompletion({ error: { message: 'bad key: sk-live-ABCDEFGH1234' } }, REQ, ctx) as unknown as {
    error?: { message: string };
  };

  t.truthy(out.error, 'gałąź błędu ma dojść jako {error:...}');
  t.false(out.error!.message.includes('ABCDEFGH1234'), out.error!.message);
  t.is(out.error!.message, 'bad key: [REDACTED]');
});

test('gemini/response: payload.error — redakcja działa mimo końcowej nowej linii w ctx.apiKey (trim przed porównaniem)', t => {
  const ctx = makeCtx({ modelId: 'gemini-2.5-pro', apiKey: 'sk-live-ABCDEFGH1234\n' });
  const out = geminiProvider.parseCompletion({ error: { message: 'bad key: sk-live-ABCDEFGH1234' } }, REQ, ctx) as unknown as {
    error?: { message: string };
  };

  t.truthy(out.error, 'gałąź błędu ma dojść jako {error:...}');
  t.is(out.error!.message, 'bad key: [REDACTED]',
    'klucz z końcową nową linią w kontekście musi zredagować treść błędu bez niej');
});

// ─────────────────────────────────────────────────────────────────────────────
// Strumień - jedyny dostawca w repo, który parsuje TABLICĘ JSON zamiast liniowych ramek SSE.
// ─────────────────────────────────────────────────────────────────────────────

test('gemini/stream: myślenie (thought:true) i tekst w OSOBNYCH porcjach akumulują się do reasoning_content i content', t => {
  const out = streamSnapshot([
    '[' + JSON.stringify({
    candidates: [{ content: { role: 'model', parts: [{ text: 'liczę ', thought: true }] } }],
  }),
    ',' + JSON.stringify({
    candidates: [{ content: { parts: [{ text: 'w głowie', thought: true }] } }],
  }),
    ',' + JSON.stringify({
    candidates: [{ content: { parts: [{ text: 'wynik to 42' }] } }],
  }) + ']',
  ]);
  const message = out.choices![0].message as { content: string; reasoning_content?: string };
  t.is(message.content, 'wynik to 42', 'myślenie ze strumienia NIE może wyciec do widocznej treści');
  t.is(message.reasoning_content, 'liczę w głowie', 'dwie porcje myślenia sklejają się w jedną');
});

test('gemini/stream: functionCall w dwóch kawałkach składa się w jedno wywołanie z pełnymi argumentami', t => {
  const out = streamSnapshot([
    '[' + JSON.stringify({
    candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'vault_read', args: { path: 'a' } } }] } }],
  }),
    ',' + JSON.stringify({
    candidates: [{ content: { parts: [{ functionCall: { name: '', args: { path: '.md' } } }] } }],
  }) + ']',
  ]);
  const calls = (out.choices![0].message as {
    tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
  }).tool_calls!;
  t.is(calls.length, 1);
  t.is(calls[0].function.name, 'vault_read', 'imię narzędzia z pierwszego kawałka nie ginie, drugi kawałek ma pusty name');
  t.deepEqual(JSON.parse(calls[0].function.arguments) as unknown, { path: 'a.md' }, 'argument sklejony ze WSZYSTKICH kawałków, nie tylko z ostatniego');
  // Wywołanie bez `functionCall.id` (modele starsze niż Gemini 3) dostaje to samo lokalnie
  // wygenerowane id co kształt non-streaming bez id (test wyżej).
  t.regex(calls[0].id, /^call_\d+_[a-z0-9]+$/);
});

/** Wywołania złożone ze strumienia: id, nazwa i argumenty. */
function streamedCalls(portions: Array<Array<Record<string, unknown>>>) {
  const out = streamSnapshot(portions.map(functionCalls =>
    `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: functionCalls.map(functionCall => ({ functionCall })) } }] })}\n\n`));
  return (out.choices[0].message.tool_calls ?? []).map(call => ({
    id: call.id, name: call.function.name, args: JSON.parse(String(call.function.arguments)) as unknown,
  }));
}

test('gemini/stream: dwa zapisy z dwóch porcji zostają dwoma, także gdy nie mają id', t => {
  const a = { name: 'write', args: { path: 'a.md', content: 'A' } };
  const b = { name: 'write', args: { path: 'b.md', content: 'B' } };
  t.deepEqual(streamedCalls([[{ ...a, id: 'fc-1' }], [{ ...b, id: 'fc-2' }]]), [{ id: 'fc-1', ...a }, { id: 'fc-2', ...b }]);
  t.deepEqual(streamedCalls([[a], [b]]).map(({ name, args }) => ({ name, args })), [a, b]);
  t.is(new Set(streamedCalls([[a], [b]]).map(call => call.id)).size, 2, 'każde wywołanie bez id dostaje własne');
});

test('gemini/stream: porcje jednego id składają się w jedno wywołanie, choć między nimi przyszło drugie', t => {
  t.deepEqual(streamedCalls([
    [{ id: 'fc-1', name: 'read', args: { path: 'a' } }],
    [{ id: 'fc-2', name: 'read', args: { path: 'b.md' } }],
    [{ id: 'fc-1', name: 'read', args: { path: '.md' } }],
  ]), [
    { id: 'fc-1', name: 'read', args: { path: 'a.md' } },
    { id: 'fc-2', name: 'read', args: { path: 'b.md' } },
  ]);
});

test('gemini/stream: usageMetadata z porcji trafia do usage w kształcie kanonicznym', t => {
  const out = streamSnapshot([
    '[' + JSON.stringify({
    candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }],
  }),
    ',' + JSON.stringify({
    candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 },
  }) + ']',
  ]);
  t.deepEqual(out.usage as unknown, { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 });
});

test('gemini/koniec streamu: rozpoznaje porcję z "finishReason", ignoruje porcję bez', t => {
  const withReason = '{"candidates":[{"content":{"parts":[{"text":""}]},"finishReason":"STOP"}]}';
  const withoutReason = '{"candidates":[{"content":{"parts":[{"text":"czesc"}]}}]}';

  t.true(endsStream(withReason));
  t.false(endsStream(withoutReason));
});

test('gemini/koniec streamu: model wypowiadający frazę "finishReason" w treści NIE kończy strumienia przedwcześnie', t => {
  // Porcja NIEFINALNA: model tłumaczy działanie API, tekst zawiera literalnie 'finishReason'.
  // Stary substring-check (`event.data.includes('"finishReason"')`) łapał to jako koniec
  // strumienia po samej treści - dziś sprawdzenie idzie po WYPARSOWANYM polu na kandydacie,
  // które tu nie istnieje, więc porcja poprawnie NIE jest końcem.
  const talksAboutIt = JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [
        { text: 'Pole "finishReason" mówi API, dlaczego generacja się zatrzymała.' },
      ] } }],
    });
  t.false(endsStream(talksAboutIt), 'sama treść wspominająca finishReason nie jest sygnałem końca');

  // Ta sama sytuacja, ale porcja JEST finalna (realny kandydat niesie finishReason) - nadal wykryte.
  const genuinelyFinal = JSON.stringify({
      candidates: [{
        content: { role: 'model', parts: [{ text: 'Pole "finishReason" mówi API...' }] },
        finishReason: 'STOP',
      }],
    });
  t.true(endsStream(genuinelyFinal));
});

test('gemini/koniec streamu: porcja niesparsowalna (rozcięty JSON streamu tablicowego) nie rzuca i nie jest końcem', t => {
  // Realny kształt środkowej porcji strumienia Gemini: prefiks `,` + niedomknięty obiekt.
  const partial = ',{"candidates":[{"content":{"parts":[{"text":"urwa';
  t.notThrows(() => endsStream(partial));
  t.false(endsStream(partial));
});

// ─────────────────────────────────────────────────────────────────────────────
// Rozpoznanie końca wymaga, żeby POJEDYNCZA porcja parsowała się jako JSON - porcja niosąca
// sentinel, ale sama zlepiona z drugim obiektem albo owinięta w prefiks `data:` (proxy udające
// SSE), traciłaby koniec strumienia, gdyby dekoder i rozpoznanie końca nie jechały TĄ SAMĄ
// ścieżką parsowania porcji.
// ─────────────────────────────────────────────────────────────────────────────

test('gemini/koniec streamu: dwa obiekty zlepione w jednej porcji (dwie "linie" strumienia w jednym zdarzeniu) — bierze OSTATNI, niesie finishReason', t => {
  const glued = ',' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'kawałek 1' }] } }] })
      + ',' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'kawałek 2' }] }, finishReason: 'STOP' }] });
  t.true(endsStream(glued), 'ostatni obiekt zlepionej porcji niesie finishReason — koniec ma zostać wykryty');

  const gluedNoEnd = ',' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'kawałek 1' }] }, finishReason: 'STOP' }] })
      + ',' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'kawałek 2' }] } }] });
  t.false(endsStream(gluedNoEnd), 'finishReason siedzi w PIERWSZYM obiekcie, ostatni go nie niesie — porcja nie jest końcem');
});

test('gemini/koniec streamu: prefiks `data:` (proxy udające SSE) nie przeszkadza w rozpoznaniu finishReason', t => {
  const withPrefix = 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] }, finishReason: 'STOP' }] });
  t.true(endsStream(withPrefix));

  const withPrefixNoEnd = 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] } }] });
  t.false(endsStream(withPrefixNoEnd));
});

// ─────────────────────────────────────────────────────────────────────────────
// PINY - kod ma je spełniać OD PIERWSZEGO DNIA.
// ─────────────────────────────────────────────────────────────────────────────

test('PIN gemini/response: pusta lista kandydatów (prompt zablokowany) ma dać odpowiedź, nie wyjątek', t => {
  // Realny kształt od Gemini, gdy blokada leci na PROMPCIE, nie na odpowiedzi:
  // `candidates` przychodzi puste, a powód siedzi w `promptFeedback.blockReason`.
  // Pusta lista kandydatów MUSI dać pustą wiadomość asystenta, nie wyjątek.
  const out = respondTo({ candidates: [], promptFeedback: { blockReason: 'SAFETY' } });

  t.truthy(out, 'parseCompletion() nie może rzucić na odpowiedzi, którą serwer realnie zwraca');
  t.deepEqual(out.choices![0].message as unknown, { role: 'assistant', content: '' });
});

test('PIN gemini/response: kandydat bez finishReason ma się przetłumaczyć, nie wywalić', t => {
  // Gemini pomija `finishReason` w częściowych odpowiedziach - brak pola nie może
  // wywrócić tłumaczenia na kształt kanoniczny.
  const out = respondTo({
    candidates: [{ content: { role: 'model', parts: [{ text: 'urwane w pół' }] } }],
  });

  t.is((out.choices![0].message as { content: string }).content, 'urwane w pół');
});

// ─────────────────────────────────────────────────────────────────────────────
// Każdy test niżej pinuje JEDNO obserwowalne zachowanie, którego mutacja nie umie udawać.
// ─────────────────────────────────────────────────────────────────────────────

test('gemini/request: argumenty wywołania z transkryptu — obiekt jedzie wprost, string JSON jest parsowany, śmieć i brak dają pusty obiekt', t => {
  const argsOf = (call: Record<string, unknown>) => {
    const body = geminiBody({
      messages: [
        { role: 'user', content: 'x' },
        { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: call }] },
      ],
    });
    return (body.contents[1].parts[0] as { functionCall: { name: string; args: unknown } }).functionCall;
  };

  // Gotowy OBIEKT z transkryptu przechodzi bez zmian - nie wolno go zgubić po drodze.
  t.deepEqual(argsOf({ name: 'read', arguments: { path: 'a.md', deep: true } }).args, { path: 'a.md', deep: true });
  // String JSON: parsowany do obiektu, bo Gemini wymaga `args` jako obiektu, nie stringa.
  t.deepEqual(argsOf({ name: 'read', arguments: '{"path":"b.md"}' }).args, { path: 'b.md' });
  // String niesparsowalny → pusty obiekt zamiast wyjątku.
  t.deepEqual(argsOf({ name: 'read', arguments: '{urwane' }).args, {});
  // Pusty string → pusty obiekt.
  t.deepEqual(argsOf({ name: 'read', arguments: '' }).args, {});
  // BRAK pola `arguments` → pusty obiekt; ta gałąź nie może próbować `.trim()` na `undefined`.
  t.deepEqual(argsOf({ name: 'read' }).args, {});
  // String JSON niosący wartość skalarną (nie obiekt) → też pusty obiekt.
  t.deepEqual(argsOf({ name: 'read', arguments: '42' }).args, {});
});

test('gemini/request: wynik narzędzia staje się functionResponse TYLKO dla ról tool/function z nazwą', t => {
  const parts = (message: Record<string, unknown>) =>
    geminiBody({ messages: [{ role: 'user', content: 'x' }, message] }).contents[1].parts;

  // Rola `tool` z nazwą - wynik narzędzia w kształcie Gemini.
  t.deepEqual(parts({ role: 'tool', name: 'read', content: 'treść pliku' }), [
    { functionResponse: { name: 'read', response: { result: 'treść pliku' } } },
  ]);
  // Rola `function` z nazwą - ta sama ścieżka.
  t.deepEqual(parts({ role: 'function', name: 'list', content: 'a\nb' }), [
    { functionResponse: { name: 'list', response: { result: 'a\nb' } } },
  ]);
  // Rola `tool` BEZ nazwy - nie ma czym zaadresować wyniku, więc zwykły tekst.
  t.deepEqual(parts({ role: 'tool', content: 'bez nazwy' }), [{ text: 'bez nazwy' }]);
  // Rola `user` z nazwą (imię rozmówcy) - to NIE jest wynik narzędzia.
  t.deepEqual(parts({ role: 'user', name: 'jan', content: 'cześć' }), [{ text: 'cześć' }]);
});

test('gemini/request: blok treści bez tekstu i blok z pustym tekstem nie dokładają części', t => {
  const body = geminiBody({
    messages: [{
      role: 'user',
      content: [
        { type: 'text' },
        { type: 'text', text: '' },
        { type: 'text', text: 'widoczny' },
        { type: 'coś_nieznanego', payload: 7 },
      ],
    }],
  });

  // Do żądania idzie WYŁĄCZNIE część z realnym tekstem - ani `{text: undefined}`, ani `{text: ''}`.
  t.deepEqual(body.contents[0].parts, [{ text: 'widoczny' }]);
});

test('gemini/request: adres bazowy z kontekstu wygrywa z publicznym API, endpoint z samych spacji spada na domyślny', t => {
  const custom = geminiProvider.buildRequest(
    REQ,
    makeCtx({ modelId: 'gemini-2.5-pro', endpoint: 'https://proxy.local/v1beta/' }),
    false,
  );
  // Nadpisanie z ustawień (proxy, harness) MUSI trafić do URL-a; ogonowe ukośniki przycięte.
  t.is(custom.url, 'https://proxy.local/v1beta/models/gemini-2.5-pro:generateContent');

  const blank = geminiProvider.buildRequest(REQ, makeCtx({ modelId: 'gemini-2.5-pro', endpoint: '   ' }), false);
  // Endpoint z samych białych znaków to „nic nie ustawiono", nie „adres bazowy równy spacjom".
  t.is(blank.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent');
});

test('gemini/listModels: odpowiedź 200 mapuje katalog na ModelInfo (prefiks models/ ścięty, limity przepisane)', async t => {
  const http = new CapturingHttpClient({
    status: 200,
    body: {
      models: [{
        name: 'models/gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        supportedGenerationMethods: ['generateContent', 'countTokens'],
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
      }],
    },
  });

  const models = await geminiProvider.listModels(makeCtx({ modelId: 'gemini-2.5-pro' }), http);

  t.deepEqual(models as unknown, [{
    id: 'gemini-2.5-pro',
    multimodal: true,
    name: 'Gemini 2.5 Pro',
    max_input_tokens: 1048576,
    max_output_tokens: 65536,
  }]);
  t.is(http.lastSpec?.url, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
  t.is(http.lastSpec?.headers['x-goog-api-key'], 'test-key', 'klucz jedzie nagłówkiem, nigdy w URL-u');
});

test('gemini/listModels: filtr metod — brak listy metod zostawia model, lista bez generateContent go wycina', async t => {
  const http = new CapturingHttpClient({
    status: 200,
    body: {
      models: [
        { name: 'models/gemini-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        // Wpis BEZ pola `supportedGenerationMethods` - nie wiemy, czego nie umie, więc zostaje.
        { name: 'models/gemini-nieznany' },
        // Wpis bez nazwy jest nie do użycia - wypada niezależnie od metod.
        { supportedGenerationMethods: ['generateContent'] },
      ],
    },
  });

  const models = await geminiProvider.listModels(makeCtx(), http);

  t.deepEqual(models.map(m => m.id), ['gemini-flash', 'gemini-nieznany']);
  // Wpis bez limitów NIE dostaje pól limitów (ani `null`, ani zera) - konsument odróżnia „nie wiem".
  t.deepEqual(models[1] as unknown, { id: 'gemini-nieznany', multimodal: true });
});

test('gemini/listModels: status spoza 2xx oddaje pustą listę, awaria transportu też — nigdy wyjątek ani undefined', async t => {
  const odbite = new CapturingHttpClient({ status: 403, body: { error: { message: 'API key not valid.' } } });
  t.deepEqual(await geminiProvider.listModels(makeCtx(), odbite), [], 'odrzucone żądanie katalogu = pusta lista');

  const padniete = new CapturingHttpClient().throwOn(new Error('network down'));
  const zCatcha = await geminiProvider.listModels(makeCtx(), padniete);
  t.deepEqual(zCatcha as unknown, [], 'gałąź catch ma oddać PUSTĄ TABLICĘ — dropdown Ustawień iteruje po wyniku');
  t.true(Array.isArray(zCatcha), 'undefined z catcha wywróciłoby rysowanie listy modeli');

  const smiec = new CapturingHttpClient({ status: 200, text: 'to nie jest JSON' });
  t.deepEqual(await geminiProvider.listModels(makeCtx(), smiec), []);
});

// Regresja 99f75cb: URL zdejmował models/, ale filtr obrazów badał surowe id.
for (const multimodal of [true, false, undefined]) {
  for (const role of ['user', 'tool'] as const) {
    test(`gemini models/: obraz ${role}, katalog=${multimodal}`, t => {
      const id = 'gemini-2.5-pro';
      const models = multimodal === undefined ? undefined : [{ id, multimodal }];
      const content = [
        { type: 'text', text: 'opisz' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
      ];
      const messages: ChatRequest['messages'] = role === 'user' ? [{ role, content }] : [
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'view_image', arguments: '{}' } }] },
        { role, name: 'view_image', tool_call_id: 'c1', content },
      ];
      for (const stream of [false, true]) {
        const plain = geminiProvider.buildRequest({ messages }, makeCtx({ modelId: id, models }), stream);
        for (const override of [false, true]) {
          const prefixed = geminiProvider.buildRequest(
            { messages, ...(override ? { model: `models/${id}` } : {}) },
            makeCtx({ modelId: override ? 'inny-model' : `models/${id}`, models }), stream,
          );
          t.is(prefixed.url, `https://generativelanguage.googleapis.com/v1beta/models/${id}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`);
          t.deepEqual(JSON.parse(prefixed.body!), JSON.parse(plain.body!), 'prefiks nie zmienia serializacji');
          const body = JSON.parse(prefixed.body!) as { contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> };
          const images = body.contents.flatMap(turn => turn.parts.filter(part => 'inline_data' in part));
          t.deepEqual(images, multimodal === false ? [] : [{ inline_data: { mime_type: 'image/jpeg', data: 'QUJD' } }]);
          t.true(prefixed.body!.includes('opisz'));
          t.is(prefixed.body!.includes('Image skipped - the model does not support vision.'), multimodal === false);
        }
      }
    });
  }
}

// Pełna specyfikacja odtworzona z buildRequest na c4dee57, nie z obecnej implementacji.
for (const stream of [false, true]) {
  for (const multimodal of [true, undefined]) {
    test(`gemini models/: żądanie user identyczne z c4dee57, stream=${stream}, katalog=${multimodal}`, t => {
      const spec = geminiProvider.buildRequest({ messages: [{ role: 'user', content: [
        { type: 'text', text: 'opisz' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
      ] }] }, makeCtx({
        modelId: 'models/gemini-2.5-pro',
        models: multimodal === undefined ? undefined : [{ id: 'gemini-2.5-pro', multimodal }],
      }), stream);
      t.deepEqual(spec, {
        url: `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'test-key' },
        body: '{"contents":[{"role":"user","parts":[{"text":"opisz"},{"inline_data":{"mime_type":"image/jpeg","data":"QUJD"}}]}],"generationConfig":{}}',
      });
    });
  }
}
