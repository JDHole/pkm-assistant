/**
 * Odpowiedź ucięta przez limit długości, od ramek dostawcy do ekranu: prawdziwe `send_message`,
 * pętla, `ChatModel`, dekodery i `_finalizeTurn`. Tekst zostaje, a komunikat widzi tylko użytkownik.
 */
import test from 'ava';
import { _chatOnToolCallsParsed, _chatOnToolResults, _finalizeTurn, _isTurnActiveTab, _releaseStreamCtx, send_message } from './chat_streaming.js';
import { hasMissedError, showMissedError } from './errorTile.js';
import { RollingWindow } from './RollingWindow.js';
import type { RollingMessage } from './RollingWindow.js';
import type { ActiveSessionEventInput } from '../../memory/index.js';
import type { ChatProvider } from '../../models/index.js';
import { anthropicProvider } from '../../models/providers/anthropic.js';
import { geminiProvider } from '../../models/providers/gemini.js';
import { lmStudioProvider } from '../../models/providers/lm_studio.js';
import { ollamaProvider } from '../../models/providers/ollama.js';
import { openaiProvider } from '../../models/providers/openai.js';
import { xaiProvider } from '../../models/providers/xai.js';
import { textAnswer, textDelta } from '../../models/chatgpt/testUtils/fakeOpenAi.js';
import { makeCtx, makeHttpResponse, makeModel } from '../../models/testing/harness.js';
import { getLocale, setInstructionLanguage, setLocale } from '../../../core/i18n/index.js';

const texts = (el: Element): string[] => [el.textContent || '', ...Array.from(el.children).flatMap(texts)];
const sse = (...events: unknown[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');

const WRITE = { type: 'function', function: { name: 'write', parameters: { type: 'object', properties: { path: {} }, required: ['path'] } } };
const LIST = { type: 'function', function: { name: 'list', parameters: { type: 'object', properties: { folder: {} }, required: [] } } };

interface Options { settings?: Record<string, unknown>; background?: boolean; answers: string[] }

async function turn(provider: ChatProvider, { settings = {}, background = false, answers }: Options) {
    const executed: unknown[] = [];
    const requests: string[] = [];
    const model = makeModel(provider, {
        ctx: makeCtx({ modelId: 'model-x', agentName: 'A' }),
        transport: { open: async (spec, sink) => {
            sink.onChunk(answers[requests.length]);
            requests.push(spec.body!);
            return { status: 200, headers: {}, body: '' };
        } },
        http: { send: async spec => { requests.push(spec.body!); return makeHttpResponse({ text: answers[requests.length - 1] }); } },
    });
    const owner = { name: 'A' };
    const events: ActiveSessionEventInput[] = [];
    const memory = { activeSessionPath: 'a.md', sessionEpoch: 'epoch-a',
        async appendSessionEvent(_path: string, event: ActiveSessionEventInput) { events.push(event); return 'id'; },
        async appendSessionEvents(_path: string, batch: ActiveSessionEventInput[]) { events.push(...batch); return batch.map(() => 'id'); } };
    const rw = new RollingWindow();
    const tab = { agentName: 'A', sessionId: 'a', isActive: true };
    const messages = createDiv();
    const view = {
        leaf: { id: `cut-${provider.info.id}` }, container: { ownerDocument: { hasFocus: () => true } }, messages_container: messages, input_area: { value: 'Pytanie' }, inputHistory: [],
        current_message_container: null as HTMLElement | null, current_message_text: null as HTMLElement | null, current_message_bubble: null as HTMLElement | null,
        rollingWindow: rw, tokenTracker: { record() {} }, chatTabs: [tab], _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(),
        plugin: { showCrystalNotice() {}, agentManager: { getActiveAgent: () => owner, getAgentMemory: () => memory, getActiveSystemPromptWithMemory: async () => 'system' } },
        env: { settings: { pkmAssistant: { enableOczko: false, limits: { chat_stream_stall_timeout_ms: 0 }, ...settings } } },
        app: { workspace: { getActiveFile: () => null } },
        attachmentManager: { hasAttachments: () => false, snapshotAttachments: () => [], clear() {}, buildMessageContent: (text: string) => ({ content: text }) },
        _isCurrentModelVision: () => false, get_chat_model: () => model,
        is_generating: false, set_generating(value: boolean) { this.is_generating = value; },
        resetInputArea() {}, showTypingIndicator() {}, hideTypingIndicator() {},
        _resolveMentions: async (text: string) => ({ displayText: text, contextText: '' }),
        async append_message(role: 'user', content: RollingMessage['content'], _display: unknown, meta: Partial<RollingMessage>) { await rw.addMessage(role, content, meta); },
        async appendToActiveSession() {},
        _chatResolveTools: () => [WRITE, LIST],
        _chatExecuteToolCall: async (live: { rawResults: Map<string, unknown> }, call: { id: string; name: string; arguments: unknown }) => {
            executed.push([call.name, call.arguments]);
            live.rawResults.set(call.id, { result: { success: true }, error: null });
            return '{"success":true}';
        },
        _chatOnToolCallsParsed(live: { pendingEntries: Array<{ toolDisplay: HTMLElement }> }, calls: unknown) {
            _chatOnToolCallsParsed.call(this as never, live as never, calls as never);
            // Atrapa DOM nie podmienia elementów, więc gotowy kafelek dokładamy na koniec.
            for (const { toolDisplay } of live.pendingEntries) toolDisplay.replaceWith = (...tiles) => { messages.append(...tiles); };
        },
        _chatOnToolResults,
        _chatOnIterationStart() {}, _chatBeforeContinue() {}, _chatOnUsage(live: { lastApiOutput: number }, usage: { completion_tokens?: number }) { live.lastApiOutput = usage.completion_tokens ?? 0; }, _chatOnBackstop() {},
        _isTurnActiveTab, _releaseStreamCtx, _finalizeTurn, handle_error(error: unknown) { throw error; },
        handle_chunk() { if (background) tab.isActive = false; },
        _ensureAgentMessageContainer() {
            this.current_message_container = messages.createDiv();
            this.current_message_text = this.current_message_container.createDiv();
        },
        addMessageActions() {}, _renderCacheSavingsBadge() {}, _resetPaintTargets() {}, scrollToFinalMessage() {}, scrollToBottom() {},
        _scheduleConnectorRedraw() {}, _updateTokenPanel() {}, updateTokenCounter() {},
    };
    await send_message.call(view as never, { meta: { origin: 'human' } });
    return { rw, view, tab, events, requests, messages, executed, screen: () => texts(messages).join('\n') };
}

const WHERE_16384 = 'Limit wynosi 16384 tokenów. Zmienisz go w Ustawieniach, w sekcji Modele, w polu „Max tokenów odpowiedzi”.';
const PARTIAL = 'Odpowiedź się urywa, bo doszła do limitu długości.';
const EMPTY = 'Model nic nie odpisał, bo cały limit długości zużyło jego myślenie.';
const LM_STUDIO = 'To limit serwera LM Studio, nie wtyczki. Sprawdź tam długość odpowiedzi i rozmiar okna modelu albo wpisz własną liczbę w Ustawieniach, w sekcji Modele, w polu „Max tokenów odpowiedzi”.';

test.beforeEach(t => {
    const locale = getLocale();
    setLocale('pl');
    setInstructionLanguage('interface');
    t.teardown(() => { setLocale(locale); setInstructionLanguage('en'); });
});

const chatShape = (content: string, finish_reason: string) => sse({ choices: [{ delta: { content }, finish_reason }] }) + 'data: [DONE]\n\n';
const limitReached = { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } };
/** Tekst ucięty limitem w zdarzeniach Responses. */
const responsesCut = (content: string) => sse(...(content ? [textDelta(content)] : []), limitReached);
const FRAMES: Array<{ provider: ChatProvider; cut: string; empty: string; where: string }> = [
    { provider: openaiProvider, where: WHERE_16384, cut: responsesCut('Pół zda'), empty: responsesCut('') },
    { provider: lmStudioProvider, where: LM_STUDIO, cut: chatShape('Pół zda', 'length'), empty: chatShape('', 'length') },
    { provider: anthropicProvider, where: WHERE_16384,
        cut: sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Pół zda' } }, { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, { type: 'message_stop' }),
        empty: sse({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'Myślę' } }, { type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, { type: 'message_stop' }) },
    { provider: geminiProvider, where: WHERE_16384,
        cut: JSON.stringify([{ candidates: [{ content: { parts: [{ text: 'Pół zda' }] }, finishReason: 'MAX_TOKENS' }] }]),
        empty: JSON.stringify([{ candidates: [{ content: { parts: [{ text: 'Myślę', thought: true }] }, finishReason: 'MAX_TOKENS' }] }]) },
    { provider: ollamaProvider, where: WHERE_16384.replace('16384', '4096'),
        cut: '{"message":{"role":"assistant","content":"Pół zda"},"done":true,"done_reason":"length","eval_count":4096}\n',
        empty: '{"message":{"role":"assistant","content":"","thinking":"Myślę"},"done":true,"done_reason":"length","eval_count":4096}\n' },
    { provider: xaiProvider, where: WHERE_16384.replace('16384', '8192'),
        cut: JSON.stringify({ choices: [{ message: { content: 'Pół zda' }, finish_reason: 'length' }] }),
        empty: JSON.stringify({ choices: [{ message: { content: '', reasoning_content: 'Myślę' }, finish_reason: 'length' }] }) },
];

for (const { provider, cut, empty, where } of FRAMES) {
    test.serial(`ucięta odpowiedź zostaje i ma komunikat: ${provider.info.id}`, async t => {
        const { rw, events, screen } = await turn(provider, { answers: [cut] });
        t.true(screen().includes('Odpowiedź ucięta'), screen());
        t.true(screen().includes(`${PARTIAL} ${where}`), screen());
        const said = rw.messages.filter(message => message.role === 'assistant').map(message => message.content);
        t.deepEqual(said, ['Pół zda'], 'w rozmowie jest sam tekst modelu');
        t.deepEqual(events.filter(event => event.type === 'agent_message').map(event => event.content), ['Pół zda']);
        t.false(JSON.stringify(events).includes('limitu'), 'plik sesji nie zna komunikatu');
    });

    test.serial(`limit zużyty przez myślenie mówi o myśleniu: ${provider.info.id}`, async t => {
        const { screen } = await turn(provider, { answers: [empty] });
        t.true(screen().includes(`${EMPTY} ${where}`), screen());
    });
}

test.serial('pełna odpowiedź nie ma komunikatu', async t => {
    const { screen, rw } = await turn(openaiProvider, { answers: [textAnswer('Całe zdanie.')] });
    t.false(screen().includes('Odpowiedź ucięta'), screen());
    t.is(rw.messages.at(-1)!.content, 'Całe zdanie.');
});

test.serial('komunikat po angielsku', async t => {
    setLocale('en');
    const { screen } = await turn(openaiProvider, { answers: [responsesCut('Half a sen')] });
    t.true(screen().includes('The response breaks off because it reached the length limit. The limit is 16384 tokens. You can change it in Settings, in the Models section, in the "Max response tokens" field.'), screen());
});

test.serial('komunikat wskazuje pole, które naprawdę decyduje', async t => {
    const own = await turn(openaiProvider, { answers: [responsesCut('Pół')], settings: { maxTokens: { openai: 900 }, chat: { maxTokens: 5000 } } });
    t.true(own.screen().includes('Limit wynosi 900 tokenów. Zmienisz go w Ustawieniach, w sekcji Modele, w polu „Max tokenów odpowiedzi: OpenAI”.'), own.screen());
    const general = await turn(lmStudioProvider, { answers: [chatShape('Pół', 'length')], settings: { chat: { maxTokens: 5000 } } });
    t.true(general.screen().includes('Limit wynosi 5000 tokenów. Zmienisz go'), general.screen());
});

test.serial('model lokalny ucięty przed naszym limitem: skończyło się jego okno, więc nie radzimy podnosić limitu', async t => {
    const { screen } = await turn(ollamaProvider, { answers: ['{"message":{"role":"assistant","content":"Pół"},"done":true,"done_reason":"length","eval_count":700}\n'] });
    t.true(screen().includes('To limit serwera Ollama, nie wtyczki.'), screen());
});

test.serial('odpowiedź ucięta w zakładce w tle czeka z komunikatem na powrót', async t => {
    const { screen, tab, view } = await turn(openaiProvider, { answers: [responsesCut('Pół')], background: true });
    t.false(screen().includes('Odpowiedź ucięta'), screen());
    t.true(hasMissedError(tab as never));
    showMissedError(view as never, tab as never);
    t.true(screen().includes(PARTIAL), screen());
});

const HALF = '{"path":"a.md","content":"Długa';
const halfCall = { type: 'function_call', status: 'incomplete', call_id: 'c1', name: 'write', arguments: HALF };
type SentCall = { output: string | undefined; arguments: string | undefined };
for (const { provider, broken, whole, sentCall } of [
    { provider: lmStudioProvider, broken: sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write', arguments: HALF } }] }, finish_reason: 'length' }] }) + 'data: [DONE]\n\n',
        whole: chatShape('Zapiszę krócej.', 'stop'), sentCall: (body: string): SentCall => {
            const sent = (JSON.parse(body) as { messages: Array<{ role: string; content: string; tool_calls?: Array<{ function: { arguments: string } }> }> }).messages;
            return { arguments: sent.find(message => message.tool_calls)?.tool_calls?.[0].function.arguments, output: sent.find(message => message.role === 'tool')?.content };
        } },
    { provider: openaiProvider, broken: sse({ type: 'response.output_item.done', output_index: 0, item: halfCall }, limitReached),
        whole: textAnswer('Zapiszę krócej.'), sentCall: (body: string): SentCall => {
            const sent = (JSON.parse(body) as { input: Array<{ type?: string; arguments?: string; output?: string }> }).input;
            return { arguments: sent.find(item => item.type === 'function_call')?.arguments, output: sent.find(item => item.type === 'function_call_output')?.output };
        } },
]) test.serial(`wywołanie narzędzia ucięte w połowie nie wykonuje się, a jego kafelek podaje powód: ${provider.info.id}`, async t => {
    const { screen, rw, events, requests, executed } = await turn(provider, { answers: [broken, whole], settings: { compactToolChips: false } });
    const reason = 'Limit długości odpowiedzi urwał argumenty tego wywołania, więc narzędzie nic nie zrobiło. Wyślij mniejszą porcję.';
    t.deepEqual(executed, []);
    t.true(screen().includes(reason), screen());
    t.false(screen().includes('Odpowiedź ucięta'), 'końcowa odpowiedź jest pełna');
    t.is(rw.messages.at(-1)!.content, 'Zapiszę krócej.');
    t.true(String((events.find(event => event.type === 'mcp_error') as { result?: string } | undefined)?.result).startsWith(reason));
    const sent = sentCall(requests[1]);
    t.is(sent.arguments, '{}');
    t.true(sent.output!.includes(reason));
});

const CONTEXT = 'Rozmowa zapełniła całe okno modelu i zabrakło miejsca na pełną odpowiedź. Większy limit odpowiedzi tu nie pomoże. Skróć rozmowę (kliknij kółko kontekstu) albo zacznij nową.';
const claudeEnd = (stop_reason: string) => [{ type: 'message_delta', delta: { stop_reason } }, { type: 'message_stop' }];
const claudeTool = (index: number, name: string) => [
    { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `t${index}`, name, input: {} } }, { type: 'content_block_stop', index }];

test.serial('Claude z pełnym oknem: tekst zostaje, a komunikat mówi o oknie, nie o limicie', async t => {
    const { screen, rw } = await turn(anthropicProvider, { answers: [
        sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Pół zda' } }, ...claudeEnd('model_context_window_exceeded'))] });
    t.true(screen().includes(CONTEXT), screen());
    t.false(screen().includes('Limit wynosi'), screen());
    t.is(rw.messages.at(-1)!.content, 'Pół zda');
});

test.serial('komunikat o pełnym oknie po angielsku', async t => {
    setLocale('en');
    const { screen } = await turn(anthropicProvider, { answers: [sse(...claudeEnd('model_context_window_exceeded'))] });
    t.true(screen().includes('The conversation filled the whole model window, so there was no room for a full response. A higher response limit will not help here. Shorten the conversation (click the context ring) or start a new one.'), screen());
});

test.serial('Ollama: kompletne wywołanie bez argumentów wykonuje się raz, choć model pisał dalej aż do limitu', async t => {
    const { executed, requests, rw } = await turn(ollamaProvider, { answers: [
        '{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"index":0,"name":"list","arguments":{}}}]},"done":false}\n'
            + '{"message":{"role":"assistant","content":"I jeszcze dłu"},"done":true,"done_reason":"length","eval_count":4096}\n',
        '{"message":{"role":"assistant","content":"Masz 3 notatki."},"done":true,"done_reason":"stop"}\n'] });
    t.deepEqual(executed, [['list', '{}']]);
    t.is(requests.length, 2);
    t.is(rw.messages.at(-1)!.content, 'Masz 3 notatki.');
});

for (const name of ['write', 'list']) {
    test.serial(`Claude ucięty, zanim podał argumenty, niczego nie wykonuje: ${name}`, async t => {
        const { executed } = await turn(anthropicProvider, { answers: [sse(...claudeTool(0, name), ...claudeEnd('max_tokens')), sse(...claudeEnd('end_turn'))] });
        t.deepEqual(executed, []);
    });
}

test.serial('Claude: wywołanie bez argumentów, po którym pisał dalej do limitu, jest kompletne', async t => {
    const { executed } = await turn(anthropicProvider, { answers: [
        sse(...claudeTool(0, 'list'), { type: 'content_block_start', index: 1, content_block: { type: 'text', text: 'I jeszcze' } }, ...claudeEnd('max_tokens')),
        sse(...claudeEnd('end_turn'))] });
    t.deepEqual(executed, [['list', '{}']]);
});
