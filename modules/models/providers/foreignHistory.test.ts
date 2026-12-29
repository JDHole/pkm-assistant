/** Historia napisana przez jednego dostawcę, wysłana do każdego innego: kształt żądania, bez sieci. */
import test from 'ava';
import { CHAT_PROVIDERS } from '../registry.js';
import { collect, makeCtx } from '../testing/harness.js';
import type { ChatRequest, OpenAiRequestMessage, ProviderId } from '../contracts.js';

type Json = Record<string, any>;

const TARGETS: Record<ProviderId, string> = {
    anthropic: 'claude-sonnet-5-5', openai: 'gpt-5', deepseek: 'deepseek-v4-pro', gemini: 'gemini-3-pro', groq: 'openai/gpt-oss-120b',
    xai: 'grok-4.6', open_router: 'anthropic/claude-sonnet-5-5', ollama: 'qwen3', lm_studio: 'local', chatgpt: 'gpt-6.2-sol',
};
/** Kształty identyfikatorów spotykane u poszczególnych autorów historii. */
const IDS: Record<ProviderId, [string, string]> = {
    anthropic: ['toolu_01A09q90qw90lq917835lq9', 'toolu_01B09q90qw90lq917835lq9'],
    openai: ['call_abc123', 'call_def456'],
    deepseek: ['call_00_x1', 'call_01_x1'],
    gemini: ['call_1766400000000_abcd1234', 'call_1766400000000_abcd1235'],
    groq: ['fc_1', 'fc_2'],
    xai: ['call-5b7ac6ef-5a2c-4bb8-9b1c-000000000000-0', 'call-5b7ac6ef-5a2c-4bb8-9b1c-000000000000-1'],
    open_router: ['tool:0/read', 'tool.0.read'],
    ollama: ['functions.read:0', 'functions.read:1'],
    lm_studio: ['x'.repeat(80), 'x'.repeat(81)],
    chatgpt: ['call_11d099d46d584de0a998ade376bc8f7a', 'call_22d099d46d584de0a998ade376bc8f7b'],
};
const TOOLS: ChatRequest['tools'] = [{ type: 'function', function: { name: 'read', description: 'd', parameters: { type: 'object', properties: {} } } }];

function history(author: ProviderId): OpenAiRequestMessage[] {
    const [a, b] = IDS[author];
    const call = (id: string, path: string) => ({ id, type: 'function' as const, function: { name: 'read', arguments: JSON.stringify({ path }) } });
    return [
        { role: 'system', content: 'S' }, { role: 'user', content: 'U1' },
        { role: 'assistant', content: '', tool_calls: [call(a, 'a'), call(b, 'b')] },
        { role: 'tool', tool_call_id: a, content: 'A' }, { role: 'tool', tool_call_id: b, content: 'B' },
        { role: 'assistant', content: 'odp' }, { role: 'user', content: 'U2' },
    ];
}
const bodyOf = (target: ProviderId, messages: OpenAiRequestMessage[], extra: Partial<ChatRequest> = {}, model = TARGETS[target]): Json =>
    JSON.parse(CHAT_PROVIDERS[target].buildRequest({ messages, tools: TOOLS, ...extra }, makeCtx({ modelId: model }), true).body as string);

/** Pary (wywołanie, wynik) w kolejności, niezależnie od kształtu dostawcy. */
function pairs(target: ProviderId, body: Json): { calls: string[]; results: string[] } {
    if (target === 'anthropic') {
        const blocks = body.messages.flatMap((m: Json) => Array.isArray(m.content) ? m.content : []);
        return { calls: blocks.filter((x: Json) => x.type === 'tool_use').map((x: Json) => x.id), results: blocks.filter((x: Json) => x.type === 'tool_result').map((x: Json) => x.tool_use_id) };
    }
    if (target === 'gemini') {
        const parts = body.contents.flatMap((turn: Json) => turn.parts);
        return { calls: parts.filter((x: Json) => x.functionCall).map((x: Json) => x.functionCall.name), results: parts.filter((x: Json) => x.functionResponse).map((x: Json) => x.functionResponse.name) };
    }
    if (target === 'chatgpt' || target === 'openai') {
        const ids = (type: string) => body.input.filter((x: Json) => x.type === type).map((x: Json) => x.call_id);
        return { calls: ids('function_call'), results: ids('function_call_output') };
    }
    const calls = body.messages.flatMap((m: Json) => m.tool_calls ?? []);
    if (target === 'ollama') return { calls: calls.map((c: Json) => c.function.arguments.path), results: body.messages.filter((m: Json) => m.role === 'tool').map((m: Json) => m.content.toLowerCase()) };
    return { calls: calls.map((c: Json) => c.id), results: body.messages.filter((m: Json) => m.role === 'tool').map((m: Json) => m.tool_call_id) };
}

for (const author of Object.keys(TARGETS) as ProviderId[]) for (const target of Object.keys(TARGETS) as ProviderId[]) {
    test(`historia ${author} -> ${target}: para wywołanie i wynik przetrwała, bez obcego myślenia`, t => {
        const body = bodyOf(target, history(author));
        const { calls, results } = pairs(target, body);
        t.is(calls.length, 2);
        t.deepEqual(results, calls);
        if (target !== 'gemini') t.is(new Set(calls).size, 2);
        if (target === 'anthropic') t.true(calls.every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id)), calls.join());
        if (target === 'chatgpt' || target === 'openai') t.true(calls.every(id => /^[a-zA-Z0-9_-]{1,40}$/.test(id)), calls.join());
        if (['deepseek', 'groq', 'xai', 'lm_studio'].includes(target)) t.deepEqual(calls, IDS[author], 'bez znanego limitu nic nie zamieniamy');
        t.false(JSON.stringify(body).includes('reasoning_content'));
        t.deepEqual(body.thinking, target === 'deepseek' ? { type: 'disabled' } : undefined);
    });
}

test('Anthropic: poprawny identyfikator bez zmian, zamieniony stały między turami i bez kolizji z istniejącym', t => {
    const ids = (messages: OpenAiRequestMessage[]) => pairs('anthropic', bodyOf('anthropic', messages));
    t.deepEqual(ids(history('openai')).calls, ['call_abc123', 'call_def456']);
    const first = ids(history('open_router')).calls;
    const later = ids([...history('open_router'), { role: 'assistant', content: 'x' }, ...history('ollama').slice(1)]).calls;
    t.deepEqual(later.slice(0, 2), first);
    const clash = history('open_router');
    clash.push({ role: 'assistant', content: '', tool_calls: [{ id: first[0], type: 'function', function: { name: 'read', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: first[0], content: 'C' });
    const clashed = ids(clash);
    t.is(new Set(clashed.calls).size, 3);
    t.deepEqual(clashed.results, clashed.calls);
    t.is(clashed.calls[2], first[0], 'cudzy poprawny identyfikator zostaje swój');
});

test('M-04 OpenAI: zamienia tylko identyfikatory dłuższe niż 40 znaków albo z innym znakiem, tak samo w każdej turze', t => {
    const ids = (messages: OpenAiRequestMessage[]) => pairs('openai', bodyOf('openai', messages)).calls;
    t.deepEqual(ids(history('openai')), IDS.openai);
    t.true(ids(history('open_router')).every((id, index) => id !== IDS.open_router[index]), 'ukośnik, dwukropek i kropka idą zamienione');
    const first = ids(history('lm_studio'));
    t.is(new Set(first).size, 2, 'różnią się dopiero końcówką');
    t.deepEqual(ids([...history('lm_studio'), { role: 'assistant', content: 'x' }, ...history('xai').slice(1)]).slice(0, 2), first);
    t.deepEqual(history('lm_studio')[2].tool_calls!.map(call => call.id), IDS.lm_studio, 'okno rozmowy zostaje nietknięte');
});

test('M-04 OpenAI pod własnym adresem: krótki identyfikator z dwukropkiem jest dobry, zamienia się tylko długi', t => {
    const ctx = makeCtx({ modelId: TARGETS.openai, endpoint: 'https://most.example/v1/chat/completions' });
    const ids = (author: ProviderId) => pairs('open_router', JSON.parse(CHAT_PROVIDERS.openai.forContext!(ctx).buildRequest({ messages: history(author), tools: TOOLS }, ctx, true).body!) as Json).calls;
    t.deepEqual(ids('open_router'), IDS.open_router);
    t.true(ids('lm_studio').every(id => id.length <= 40));
    t.is(new Set(ids('lm_studio')).size, 2);
});

test('M-04 OpenRouter: ograniczenie dostawcy, do którego trafia model', t => {
    const ids = (model: string) => { const { calls, results } = pairs('open_router', bodyOf('open_router', history('lm_studio'), {}, model)); t.deepEqual(results, calls, model); return calls; };
    t.true(ids('openai/gpt-5').every(id => id.length <= 40));
    t.true(ids('anthropic/claude-sonnet-5-5').every(id => /^[a-zA-Z0-9_-]{1,64}$/.test(id)));
    const mistral = ids('mistralai/mistral-large');
    t.true(mistral.every(id => /^[a-zA-Z0-9]{9}$/.test(id)), mistral.join());
    t.is(new Set(mistral).size, 2);
    t.deepEqual(ids('moonshotai/kimi-k2'), IDS.lm_studio);
});

test('DeepSeek: pełne myślenie zostaje, luka wyłącza je razem z siłą, bez narzędzi nic się nie zmienia', t => {
    const full = history('deepseek').map(m => m.role === 'assistant' ? { ...m, reasoning_content: 'R' } : m);
    const kept = bodyOf('deepseek', full, { effort: 'high' });
    t.is(kept.thinking, undefined);
    t.is(kept.reasoning_effort, 'high');
    t.is(kept.messages.filter((m: Json) => m.reasoning_content === 'R').length, 2);
    const gap = bodyOf('deepseek', history('openai'), { effort: 'high' });
    t.deepEqual(gap.thinking, { type: 'disabled' });
    t.is(gap.reasoning_effort, undefined);
    t.is(bodyOf('deepseek', history('openai'), { tools: undefined }).thinking, undefined);
    t.is(bodyOf('deepseek', history('openai'), {}, 'deepseek-chat').thinking, undefined);
});

function geminiReply(callId: string, streamed: boolean, model = TARGETS.gemini): string {
    const payload = { candidates: [{ content: { role: 'model', parts: [
        { functionCall: { id: callId, name: 'read', args: {} }, thoughtSignature: `podpis-${callId}` }, { functionCall: { id: `${callId}-2`, name: 'read', args: {} } },
    ] }, finishReason: 'STOP' }] };
    const provider = CHAT_PROVIDERS.gemini, ctx = makeCtx({ modelId: model }), req = { messages: [] };
    const result = streamed ? collect(provider.createStreamDecoder(req, ctx), [`[${JSON.stringify(payload)}]`]) : provider.parseCompletion(payload, req, ctx);
    return result.choices[0].message.tool_calls![0].id!;
}
const step = (id: string): OpenAiRequestMessage[] => [
    { role: 'assistant', content: '', tool_calls: [id, `${id}-2`].map(call => ({ id: call, type: 'function' as const, function: { name: 'read', arguments: '{}' } })) },
    { role: 'tool', tool_call_id: id, content: '1' }, { role: 'tool', tool_call_id: `${id}-2`, content: '2' },
];
const signatures = (body: Json) => body.contents.flatMap((turn: Json) => turn.parts).filter((p: Json) => p.functionCall).map((p: Json) => p.thoughtSignature ?? null);

for (const streamed of [true, false]) test(`Gemini 3: podpis wraca przy pierwszym wywołaniu każdego kroku (strumień: ${streamed})`, t => {
    const [one, two] = [`g1-${streamed}`, `g2-${streamed}`].map(id => geminiReply(id, streamed));
    const body = bodyOf('gemini', [{ role: 'user', content: 'U' }, ...step(one), ...step(two)]);
    t.deepEqual(signatures(body), [`podpis-${one}`, null, `podpis-${two}`, null]);
});

test('M-09 alias Gemini: znany podpis wraca, a wartości zastępczej nie ma, bo alias nie zdradza wersji', t => {
    const alias = 'gemini-flash-latest';
    const own = geminiReply('alias-1', true, alias);
    const messages: OpenAiRequestMessage[] = [{ role: 'user', content: 'U' }, ...step(own), ...step('obce-3')];
    t.deepEqual(signatures(bodyOf('gemini', messages, {}, alias)), ['podpis-alias-1', null, null, null]);
});

test('Gemini 3: wywołanie bez podpisu dostaje udokumentowaną wartość tylko w bieżącej turze', t => {
    const old = geminiReply('old-model', true, 'gemini-3-flash');
    const messages: OpenAiRequestMessage[] = [{ role: 'user', content: 'U1' }, ...step('obce-1'), { role: 'user', content: 'U2' }, ...step('obce-2'), ...step(old)];
    const dummy = 'skip_thought_signature_validator';
    t.deepEqual(signatures(bodyOf('gemini', messages)), [null, null, dummy, null, dummy, null]);
    t.deepEqual(signatures(bodyOf('gemini', messages, {}, 'gemini-2.5-pro')), [null, null, null, null, null, null], 'starszym modelom nic nie dokładamy');
});
