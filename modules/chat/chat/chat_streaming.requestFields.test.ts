/**
 * Co naprawdę wychodzi do dostawcy z tury czatu: prawdziwe `send_message`, prawdziwa pętla,
 * prawdziwy `ChatModel` i prawdziwe budowanie żądania. OpenAI i Groq odrzucają nieznane pola
 * błędem 400, więc każde pole ciała musi stać na liście dozwolonych tego dostawcy.
 */
import test from 'ava';
import { send_message, _releaseStreamCtx } from './chat_streaming.js';
import { RollingWindow } from './RollingWindow.js';
import type { RollingMessage } from './RollingWindow.js';
import type { HttpRequestSpec } from '../../../core/index.js';
import type { ChatProvider } from '../../models/index.js';
import { deepseekProvider } from '../../models/providers/deepseek.js';
import { groqProvider } from '../../models/providers/groq.js';
import { lmStudioProvider } from '../../models/providers/lm_studio.js';
import { openRouterProvider } from '../../models/providers/open_router.js';
import { openaiProvider } from '../../models/providers/openai.js';
import { xaiProvider } from '../../models/providers/xai.js';
import { makeCtx, makeHttpResponse, makeModel } from '../../models/testing/harness.js';

const AGENT = 'Klara Test';
const READ = { type: 'function', function: { name: 'read', description: 'Read', parameters: { type: 'object' } } };

const ANSWERS = [
    { message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"path":"a.md"}' } }] }, finish_reason: 'tool_calls' },
    { message: { role: 'assistant', content: 'Gotowe' }, finish_reason: 'stop' },
];

/** Tura z jednym narzędziem i siłą myślenia; zwraca opisy obu żądań. */
async function turnRequests(provider: ChatProvider, modelId: string): Promise<HttpRequestSpec[]> {
    const sent: HttpRequestSpec[] = [];
    const model = makeModel(provider, {
        ctx: makeCtx({ modelId, agentName: AGENT, temperature: 0.7, maxOutputTokens: 1000 }),
        transport: { open: async (spec, sink) => {
            const { message, finish_reason } = ANSWERS[sent.length];
            sent.push(spec);
            const delta = { ...message, ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) } : {}) };
            sink.onChunk(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\ndata: [DONE]\n\n`);
            return { status: 200, headers: {}, body: '' };
        } },
        http: { send: async spec => {
            const choice = ANSWERS[sent.length];
            sent.push(spec);
            return makeHttpResponse({ body: { choices: [{ index: 0, ...choice }] } });
        } },
    });
    const owner = { name: AGENT };
    const memory = { activeSessionPath: 'a.md', sessionEpoch: 'epoch-a' };
    const rw = new RollingWindow();
    const view = {
        leaf: { id: `fields-${provider.info.id}` }, input_area: { value: 'Przeczytaj notatkę' }, inputHistory: [],
        rollingWindow: Object.assign(rw, { modelChoice: { model: { platform: provider.info.id, model: modelId }, effort: 'high' } }),
        tokenTracker: { record() {} }, chatTabs: [{ agentName: AGENT, sessionId: 'a', isActive: true }],
        _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(),
        plugin: { agentManager: { getActiveAgent: () => owner, getAgentMemory: () => memory,
            getActiveSystemPromptWithMemory: async () => 'system' } },
        env: { settings: { pkmAssistant: { enableOczko: false, limits: { chat_stream_stall_timeout_ms: 0 } } } },
        app: { workspace: { getActiveFile: () => null } },
        attachmentManager: { hasAttachments: () => false, snapshotAttachments: () => [], clear() {},
            buildMessageContent: (text: string) => ({ content: text }) },
        _isCurrentModelVision: () => false, get_chat_model: () => model,
        is_generating: false, set_generating(value: boolean) { this.is_generating = value; },
        resetInputArea() { this.input_area.value = ''; }, showTypingIndicator() {}, hideTypingIndicator() {},
        _resolveMentions: async (text: string) => ({ displayText: text, contextText: '' }),
        async append_message(role: 'user', content: RollingMessage['content'], _display: unknown, meta: Partial<RollingMessage>) {
            await rw.addMessage(role, content, meta);
        },
        async appendToActiveSession() {}, _chatResolveTools: () => [READ], _chatExecuteToolCall: async () => '{"content":"tekst"}',
        _chatOnIterationStart() {}, _chatOnToolCallsParsed() {}, _chatOnToolResults() {},
        _chatBeforeContinue() {}, _chatOnUsage() {}, _chatOnBackstop() {},
        _isTurnActiveTab: () => false, _releaseStreamCtx,
        _finalizeTurn() { this.is_generating = false; }, handle_error(error: unknown) { throw error; },
    };
    await send_message.call(view as never, { meta: { origin: 'human' } });
    return sent;
}

const COMMON = ['model', 'messages', 'stream', 'max_tokens', 'temperature', 'tools', 'tool_choice', 'reasoning_effort'];
const CASES: Array<{ provider: ChatProvider; modelId: string; extra: string[] }> = [
    { provider: openaiProvider, modelId: 'gpt-4o', extra: ['stream_options', 'prompt_cache_key'] },
    { provider: groqProvider, modelId: 'openai/gpt-oss-120b', extra: [] },
    { provider: deepseekProvider, modelId: 'deepseek-flash', extra: ['stream_options', 'thinking'] },
    { provider: openRouterProvider, modelId: 'openai/gpt-5', extra: ['reasoning'] },
    { provider: xaiProvider, modelId: 'grok-4.7', extra: [] },
    { provider: lmStudioProvider, modelId: 'qwen3', extra: [] },
];

for (const { provider, modelId, extra } of CASES) {
    test.serial(`tura czatu wysyła tylko pola znane dostawcy: ${provider.info.id}`, async t => {
        const sent = await turnRequests(provider, modelId);
        t.is(sent.length, 2, 'tura ma dwa żądania: przed narzędziem i po nim');
        for (const spec of sent) {
            const body = JSON.parse(spec.body!) as { model: string; messages: Array<Record<string, unknown>>; tools: unknown[] };
            t.deepEqual(Object.keys(body).filter(key => !COMMON.includes(key) && !extra.includes(key)), []);
            t.is(body.model, modelId);
            t.deepEqual(body.tools, [READ]);
            const known = ['role', 'content', 'tool_calls', 'tool_call_id'];
            t.deepEqual(body.messages.flatMap(Object.keys).filter(key => !known.includes(key)), []);
        }
    });
}

test.serial('nazwa agenta dochodzi do OpenAI jako klucz pamięci podręcznej, w każdym żądaniu tury', async t => {
    const bodies = (await turnRequests(openaiProvider, 'gpt-4o')).map(spec => JSON.parse(spec.body!) as { prompt_cache_key?: string });
    t.deepEqual(bodies.map(body => body.prompt_cache_key), ['pkm-agent-Klara-Test', 'pkm-agent-Klara-Test']);
});

test.serial('nazwa agenta dochodzi do xAI w nagłówku rozmowy, tym samym w obu żądaniach', async t => {
    const headers = (await turnRequests(xaiProvider, 'grok-4.7')).map(spec => spec.headers['x-grok-conv-id']);
    t.regex(headers[0], /^pkm-Klara-Test-\d{4}-\d{2}-\d{2}-[a-z0-9]{6}$/);
    t.is(headers[1], headers[0]);
});
