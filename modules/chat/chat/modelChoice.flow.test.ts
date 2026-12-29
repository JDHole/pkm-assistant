/**
 * Model wybrany dla rozmowy na PRAWDZIWEJ drodze wysyłki: `send_message` -> `get_chat_model` ->
 * resolver -> `ChatModel` -> dostawca. Atrapą jest dopiero sieć, więc asercje czytają żądania HTTP.
 */
import test from 'ava';
import { register } from 'node:module';
import { RollingWindow } from './RollingWindow.js';
import * as streaming from './chat_streaming.js';
import { append_message, regenerateLastResponse } from './chat_messages.js';
import { beginMessageEdit } from './messageEdit.js';
import { queuedMessages } from './queuedMessage.js';
import { _restoreActiveSession, appendToActiveSession, handleLoadSession, handleNewSession, handleSaveSession, _saveForArchive, _createRollingWindow } from './chat_session.js';
import { OpenSessionModal } from '../OpenSessionModal.js';
import { SessionCloseModal } from '../SessionCloseModal.js';
import { ConfirmModal } from '../../ui-components/index.js';
import { runSaveSessionFlow } from '../slash-commands/save_session.js';
import { SaveSessionModal } from '../SaveSessionModal.js';
import { _switchTab } from './chat_tabs.js';
import { _getMinionModel, _isCurrentModelVision, get_chat_model } from './chat_model.js';
import { applyModelChoice, describeCurrentModel, getMessageModel, previewModelChoice } from './modelChoice.js';
import type { ModelChoiceView } from './modelChoice.js';
import { getSessionActions } from './sessionActions.js';
import { MODEL_CHOICE_STORAGE_KEY } from '../modelChoiceStore.js';
import streamingManager from './StreamingManager.js';
import { AgentMemory, memoryOpsCenter } from '../../memory/index.js';
import { _setModalClassForTests, startConsolidationRun } from '../consolidationRunner.js';
import { CHAT_PROVIDERS, clearModelCache } from '../../models/index.js';
import { completed, sse, textDelta } from '../../models/chatgpt/testUtils/fakeOpenAi.js';
import { SubTaskRegistry } from '../../sub-agents/index.js';
import { HUMAN_MESSAGE_META, TokenTracker } from '../../../core/index.js';
import { getCalibratedCharsPerToken, resetCalibration } from '../../../core/utils/tokenCounter.js';
import type { HttpRequestSpec } from '../../../core/index.js';
import { setLocale } from '../../../core/i18n/index.js';

type Dynamic = any;

// Rejestr komend ciągnie `chat_ui.ts`, a ten arkusz stylów, którego Node nie umie wczytać.
register('data:text/javascript,' + encodeURIComponent(`export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const { createDefaultSlashCommands } = await import('./SlashCommandsRegistry.js');
interface Sent { provider: string; body: Dynamic }
type Reply = { text?: string; reasoning?: string; tool?: string; tools?: string[]; usage?: Dynamic; hang?: boolean };

const GPT = { platform: 'openai', model: 'gpt-5' };
const GROQ = { platform: 'groq', model: 'openai/gpt-oss-120b' };
const DEEPSEEK = { platform: 'deepseek', model: 'deepseek-v4-pro' };

const HOSTS: Record<string, string> = { 'api.openai.com': 'openai', 'api.groq.com': 'groq', 'api.deepseek.com': 'deepseek', 'api.x.ai': 'xai', 'localhost:11434': 'ollama' };

test.beforeEach(() => { setLocale('pl'); document.hasFocus = () => true; });

function deferred() {
    let resolve!: () => void;
    return { promise: new Promise<void>(done => { resolve = done; }), resolve };
}

/** Dysk urządzenia przeżywa „restart", czyli nowy widok zbudowany na tym samym świecie. */
function world() {
    const files = new Map<string, string>();
    const local = new Map<string, unknown>();
    const adapter = {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => { if (!files.has(path)) throw new Error('missing'); return files.get(path)!; },
        write: async (path: string, text: string) => { files.set(path, text); },
        append: async (path: string, text: string) => { files.set(path, (files.get(path) ?? '') + text); },
        remove: async (path: string) => { files.delete(path); }, mkdir: async () => {},
        stat: async (path: string) => files.has(path) ? { mtime: path.endsWith('/A.md') ? 2 : 1, size: files.get(path)!.length, type: 'file' } : null,
        list: async (folder: string) => ({ files: [...files.keys()].filter(path => path.startsWith(`${folder}/`) && !path.slice(folder.length + 1).includes('/')), folders: [] }),
    };
    return { files, local, adapter };
}

async function seedSessions(w: ReturnType<typeof world>) {
    const seed = new AgentMemory({ adapter: w.adapter } as Dynamic, 'Mira');
    await seed.ensureMemoryStructure();
    for (const id of ['A', 'B']) {
        const path = `${seed.paths.sessionsActive}/${id}.md`;
        w.files.set(path, `---\nagent: Mira\nepoch: ${id.toLowerCase().repeat(32)}\n---\n`);
        await seed.saveSession([{ role: 'user', content: `Pytanie ${id}` }, { role: 'assistant', content: `Odpowiedź ${id}` }], {},
            { expectedSession: { path, epoch: id.toLowerCase().repeat(32) } });
    }
    await seed.stateManager.update((state: Dynamic) => ({ ...state, active_sessions: ['A.md', 'B.md'] }));
}

async function open(w: ReturnType<typeof world>, reply: (sent: Sent, index: number) => Reply | Promise<Reply>, extra: Dynamic = {}) {
    clearModelCache(); // nowy proces nie ma instancji poprzedniego
    const sent: Sent[] = [];
    const capture = async (spec: HttpRequestSpec) => {
        const item = { provider: HOSTS[new URL(spec.url).host], body: JSON.parse(spec.body as string) };
        sent.push(item);
        return reply(item, sent.length - 1);
    };
    const toolCalls = (names: string[] = []) => names.length ? { tool_calls: names.map((name, index) => ({ index, id: `call_${name}_${sent.length}_${index}`, type: 'function', function: { name, arguments: '{}' } })) } : {};
    /** OpenAI rozmawia przez Responses, reszta kształtem czatu. */
    const isResponses = (spec: HttpRequestSpec) => spec.url === 'https://api.openai.com/v1/responses';
    const responsesUsage = (usage: Dynamic) => usage ? { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens } : {};
    const settings = { pkmAssistant: {
        enableOczko: false, enableAutoSummarization: false,
        limits: { chat_stream_stall_timeout_ms: 0, ...extra.limits },
        modelLibrary: { main: [{ ...GPT, isDefault: true }, GROQ, DEEPSEEK, { platform: 'xai', model: 'grok-4.6' }] },
        chat: { platform: extra.globalPlatform ?? 'openai', apiKeys: { openai: 'k', groq: 'k', deepseek: 'k', xai: 'k' } as Record<string, string> },
        ...extra.settings,
    } };
    const env = { settings, chatModel: null, config: { chat: { providers: { ...CHAT_PROVIDERS } as Dynamic,
        http: { send: async (spec: HttpRequestSpec) => {
            const r = await capture(spec);
            const json = isResponses(spec)
                ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: r.text ?? '' }] }], usage: responsesUsage(r.usage) }
                : { choices: [{ index: 0, message: { role: 'assistant', content: r.text ?? '' }, finish_reason: 'stop' }], usage: r.usage ?? {} };
            return { status: 200, headers: {}, text: JSON.stringify(json), json: () => json };
        } },
        transport: { open: async (spec: HttpRequestSpec, sink: Dynamic) => {
            const r = await capture(spec);
            if (r.hang) return new Promise(() => {});
            if (spec.url.includes(':11434')) {
                sink.onChunk(`${JSON.stringify({ message: { role: 'assistant', content: r.text ?? '' }, done: true, done_reason: 'stop' })}\n`);
                return { status: 200, headers: {}, body: '' };
            }
            if (isResponses(spec)) {
                const calls = (r.tools ?? (r.tool ? [r.tool] : [])).map((name, index) => ({ type: 'response.output_item.done', output_index: index + 1,
                    item: { type: 'function_call', status: 'completed', call_id: `call_${name}_${sent.length}_${index}`, name, arguments: '{}' } }));
                const thought = r.reasoning ? [{ type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: r.reasoning }] : [];
                sink.onChunk(sse(...thought, textDelta(r.text ?? ''), ...calls, completed([], responsesUsage(r.usage))));
                return { status: 200, headers: {}, body: '' };
            }
            const delta = { content: r.text ?? '', ...(r.reasoning ? { reasoning_content: r.reasoning } : {}), ...toolCalls(r.tools ?? (r.tool ? [r.tool] : [])) };
            sink.onChunk(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: r.tool || r.tools ? 'tool_calls' : 'stop' }], ...(r.usage ? { usage: r.usage } : {}) })}\n\ndata: [DONE]\n\n`);
            return { status: 200, headers: {}, body: '' };
        } } } } };
    const agent = { name: 'Mira', ...extra.agent };
    const memory = new AgentMemory({ adapter: w.adapter } as Dynamic, 'Mira');
    const executed: Dynamic[] = [];
    const registry = createDefaultSlashCommands();
    const ran: string[] = [];
    registry.register({ name: '/clear', handler: (_ctx, raw) => { ran.push(raw); } });
    const input = createEl('textarea');
    const button = () => ({ addClass() {}, removeClass() {} });
    const plugin: Dynamic = {
        env,
        agentManager: { getActiveAgent: () => agent, getAllAgents: () => [agent], getAgent: () => agent, getAgentMemory: () => memory,
            getActiveMemory: () => memory, switchAgent() {}, getActiveSystemPromptWithMemory: async () => 'system' },
        toolRegistry: { filterByAgent: () => [{ name: 'read' }], getTool: () => ({ source: 'built-in' }),
            getToolDefinitions: () => [{ type: 'function', function: { name: 'read', description: '', parameters: { type: 'object', properties: {} } } }] },
        mcpClient: { sessionWriteConsent: { clearSession() {} }, executeToolCall: async (call: Dynamic, _agent: string, opts: Dynamic) => { executed.push({ call, opts }); await extra.onTool?.(); return { success: true, content: extra.toolResult ?? 'wynik' }; } },
        showCrystalNotice() {},
    };
    const view: Dynamic = {
        ...streaming, append_message, regenerateLastResponse, appendToActiveSession, handleSaveSession, _saveForArchive, _createRollingWindow,
        get_chat_model, _getMinionModel, _isCurrentModelVision, _restoreActiveSession, _switchTab,
        app: { workspace: { getActiveFile: () => null }, vault: { adapter: w.adapter },
            loadLocalStorage: (key: string) => structuredClone(w.local.get(key) ?? null),
            saveLocalStorage: (key: string, value: unknown) => { w.local.set(key, structuredClone(value)); } },
        leaf: { id: 'model-choice' }, input_area: input, send_button: button(), stop_button: button(), inputHistory: [], plugin, env,
        rollingWindow: null, tokenTracker: new TokenTracker(), chatTabs: [], currentAutonomy: 'edge',
        _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(), is_generating: false,
        messages_container: createDiv(), async render_messages() {}, updateTokenCounter() {}, _updateTokenPanel() {}, add_welcome_message() {},
        _getDefaultAutonomy: () => 'edge', _getAgentRgb: () => '',
        showTypingIndicator() {}, hideTypingIndicator() {}, resetInputArea() { this.input_area.value = ''; }, handleInputResize() {},
        _resolveMentions: async (text: string) => ({ displayText: text, contextText: '' }),
        _renderUserText() {}, addMessageActions() {}, scrollToBottom() {}, scrollToFinalMessage() {}, _scheduleConnectorRedraw() {}, _renderCacheSavingsBadge() {},
        _buildEmergencyTaskContext: () => '', _renderCompressionBlock() {}, _renderTrimBlock() {}, _renderMemorySavedNote() {}, _cleanupAskUser() {},
        // Kafelki narzędzi malują prawdziwy DOM, którego ta próba nie dotyczy.
        _chatOnToolCallsParsed() {}, handle_chunk() {}, _showQueuedIndicator() {},
        slashCommands: registry,
    };
    view.rollingWindow = view._createRollingWindow('Mira');
    await view._restoreActiveSession();
    const send = (text: string) => { view.input_area.value = text; return view.send_message({ meta: HUMAN_MESSAGE_META }); };
    const choose = (model: Dynamic, effort?: Dynamic) => applyModelChoice(view as ModelChoiceView, { model, ...(effort !== undefined ? { effort } : {}) });
    const tab = (id: string) => view.chatTabs.find((item: Dynamic) => item.sessionPath?.endsWith(`/${id}.md`));
    const show = (id: string) => view._switchTab(tab(id).sessionPath);
    const idle = async () => { for (let i = 0; i < 200 && (view.is_generating || queuedMessages(view.rollingWindow).length || view._queuedDrainTimer); i++) await new Promise(r => setTimeout(r, 10)); };
    return { view, sent, send, choose, tab, show, idle, env, memory, executed, ran, plugin };
}

function texts(el: Element): string {
    return [el.textContent || '', ...Array.from(el.children).map(texts)].join('\n');
}
const models = (sent: Sent[]) => sent.map(item => `${item.provider}/${item.body.model}`);
/** Rozmowa i siła myślenia pod nazwą, której używa dostawca. */
const conversation = (item: Sent): Dynamic[] => item.body.input ?? item.body.messages;
const effortOf = (item: Sent): string | undefined => item.body.reasoning?.effort ?? item.body.reasoning_effort;

test.serial('dwie zakładki jednego agenta prowadzą naraz dwa modele, a odpowiedzi pamiętają swój', async t => {
    const w = world(); await seedSessions(w);
    const gates = [deferred(), deferred()];
    const f = await open(w, async (sent, i) => { await gates[i].promise; return { text: `od ${sent.provider}` }; });
    await f.show('A'); f.choose(GROQ);
    const runA = f.send('do A');
    await f.show('B');
    t.is(describeCurrentModel(f.view)?.isDefault, true, 'wybór w A nie dotyka B');
    f.choose(DEEPSEEK);
    const runB = f.send('do B');
    for (let i = 0; i < 100 && f.sent.length < 2; i++) await new Promise(r => setTimeout(r, 5));
    t.deepEqual(models(f.sent), ['groq/openai/gpt-oss-120b', 'deepseek/deepseek-v4-pro'], 'oba żądania są w locie');
    gates[1].resolve(); await runB; gates[0].resolve(); await runA;
    const last = (id: string) => (f.tab(id).isActive ? f.view.rollingWindow : f.view._agentStates.get(f.tab(id).sessionPath).rollingWindow).messages.at(-1);
    t.deepEqual([last('A').content, getMessageModel(last('A'))], ['od groq', GROQ]);
    t.deepEqual([last('B').content, getMessageModel(last('B'))], ['od deepseek', DEEPSEEK]);
    await f.show('A');
    t.is(describeCurrentModel(f.view)?.model, GROQ.model);
});

test.serial('zmiana w trakcie tury: kroki narzędzi kończy stary model, następną wiadomość bierze nowy', async t => {
    const w = world(); await seedSessions(w);
    let change = () => {};
    const f = await open(w, (_sent, i) => i === 0 ? { tool: 'read' } : { text: 'ok' }, { onTool: () => { change(); } });
    change = () => { t.true(f.view.is_generating); t.true(f.choose(GROQ, 'high').applied); };
    await f.send('pierwsza');
    t.deepEqual(models(f.sent), ['openai/gpt-5', 'openai/gpt-5']);
    t.true(f.sent.every(item => effortOf(item) === undefined));
    change = () => {};
    await f.send('druga');
    t.is(models(f.sent)[2], 'groq/openai/gpt-oss-120b');
    t.is(f.sent[2].body.reasoning_effort, 'high');
});

test.serial('wiadomość z kolejki po zmianie modelu nie wchodzi w trwającą turę i idzie nowym modelem', async t => {
    const w = world(); await seedSessions(w);
    let onTool = async () => {};
    const f = await open(w, (_sent, i) => i === 0 ? { tool: 'read' } : { text: 'ok' }, { onTool: () => onTool() });
    onTool = async () => { onTool = async () => {}; await f.send('z kolejki'); f.choose(GROQ); };
    await f.send('pierwsza');
    await f.idle();
    t.deepEqual(models(f.sent), ['openai/gpt-5', 'openai/gpt-5', 'groq/openai/gpt-oss-120b']);
    t.false(JSON.stringify(conversation(f.sent[1])).includes('z kolejki'));
    t.true(JSON.stringify(conversation(f.sent[2])).includes('z kolejki'));
});

test.serial('bez zmiany modelu wiadomość z kolejki nadal dołącza do trwającej tury', async t => {
    const w = world(); await seedSessions(w);
    let onTool = async () => {};
    const f = await open(w, (_sent, i) => i === 0 ? { tool: 'read' } : { text: 'ok' }, { onTool: () => onTool() });
    onTool = async () => { onTool = async () => {}; await f.send('z kolejki'); };
    await f.send('pierwsza');
    await f.idle();
    t.is(f.sent.length, 2);
    t.true(JSON.stringify(conversation(f.sent[1])).includes('z kolejki'));
});

test.serial('komenda wpisana w trakcie tury wykonuje się po niej i nigdy nie trafia do modelu', async t => {
    const w = world(); await seedSessions(w);
    let onTool = async () => {};
    const f = await open(w, (_sent, i) => i === 0 ? { tool: 'read' } : { text: 'ok' }, { onTool: () => onTool() });
    onTool = async () => { await f.send('/clear'); t.deepEqual(f.ran, [], 'czeka na koniec tury'); };
    await f.send('pierwsza');
    await f.idle();
    t.deepEqual(f.ran, ['/clear']);
    t.is(f.sent.length, 2);
    t.false(JSON.stringify(f.sent.map(item => item.body)).includes('/clear'));
});

test.serial('nieznane /słowo z kolejki pozostaje zwykłą wiadomością', async t => {
    const w = world(); await seedSessions(w);
    let onTool = async () => {};
    const f = await open(w, (_sent, i) => i === 0 ? { tool: 'read' } : { text: 'ok' }, { onTool: () => onTool() });
    onTool = async () => { await f.send('/nieznane słowo'); };
    await f.send('pierwsza');
    t.true(JSON.stringify(conversation(f.sent[1])).includes('/nieznane słowo'));
});

test.serial('auto-tura z wynikiem suba idzie modelem wybranym po jego zleceniu', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, () => ({ text: 'ok' }));
    await f.show('A');
    const registry = new SubTaskRegistry();
    const owner = { agentName: 'Mira', sessionPath: f.tab('A').sessionPath, sessionEpoch: 'a'.repeat(32), tabKey: f.tab('A').sessionPath };
    const task = registry.create({ id: 'run-1', name: 'sub', agentName: 'Mira', background: true, origin: owner });
    registry.finish(task, { text: 'wynik suba', toolsUsed: [], toolCallDetails: [], usage: null } as Dynamic);
    f.choose(GROQ);
    f.view._deliverSubTaskResult(task);
    for (let i = 0; i < 100 && f.sent.length < 1; i++) await new Promise(r => setTimeout(r, 5));
    await f.idle();
    t.deepEqual(models(f.sent), ['groq/openai/gpt-oss-120b']);
    registry.dispose();
});

test.serial('wybór przeżywa restart tylko w swojej rozmowie, a autor odpowiedzi wraca z pliku', async t => {
    const w = world(); await seedSessions(w);
    const first = await open(w, () => ({ text: 'odpowiedź' }));
    await first.show('A'); first.choose(GROQ, 'low');
    await first.send('pytanie');
    const again = await open(w, () => ({ text: 'dalej' }));
    await again.show('A');
    const { platform, model, effort, isDefault } = describeCurrentModel(again.view)!;
    t.deepEqual({ platform, model, effort, isDefault }, { ...GROQ, effort: 'low', isDefault: false });
    const restored = again.view.rollingWindow.messages;
    t.deepEqual(restored.map((m: Dynamic) => [m.content, getMessageModel(m)]), [
        ['Pytanie A', null], ['Odpowiedź A', null], ['pytanie', null], ['odpowiedź', GROQ],
    ]);
    await again.send('po restarcie');
    t.deepEqual(models(again.sent), ['groq/openai/gpt-oss-120b']);
    t.is(again.sent[0].body.reasoning_effort, 'low');
    await again.show('B');
    t.true(describeCurrentModel(again.view)?.isDefault);
    t.false([...w.files.values()].some(text => /^(model|effort):/m.test(text)), 'nagłówek sesji nic nie wie o wyborze');
});

test.serial('M-03: zmiana nazwy agenta przenosi plik rozmowy, a wybór idzie za nią', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, () => ({ text: 'ok' }));
    await f.show('A'); f.choose(GROQ);
    const stored = w.local.get(MODEL_CHOICE_STORAGE_KEY) as Dynamic[];
    w.local.set(MODEL_CHOICE_STORAGE_KEY, stored.map(item => ({ ...item, path: item.path.replace('/mira/', '/dawna-nazwa/') })));
    const again = await open(w, () => ({ text: 'ok' }));
    await again.show('A');
    await again.send('dalej');
    t.deepEqual(models(again.sent), ['groq/openai/gpt-oss-120b']);
    t.deepEqual((w.local.get(MODEL_CHOICE_STORAGE_KEY) as Dynamic[]).map(item => item.path), [again.tab('A').sessionPath]);
});

test.serial('wpis po starej rozmowie nie przechodzi na nową o tej samej nazwie pliku', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, () => ({ text: 'ok' }));
    await f.show('A'); f.choose(GROQ);
    const path = f.tab('A').sessionPath;
    w.files.set(path, w.files.get(path)!.replace('a'.repeat(32), 'c'.repeat(32)));
    const again = await open(w, () => ({ text: 'ok' }));
    await again.show('A');
    t.true(describeCurrentModel(again.view)?.isDefault);
});

test.serial('M-07: drugi widok tej samej rozmowy, otwarty przed wyborem, nie kasuje go wysłaniem', async t => {
    const w = world(); await seedSessions(w);
    const one = await open(w, () => ({ text: 'ok' }));
    const two = await open(w, () => ({ text: 'ok' }));
    await one.show('A'); await two.show('A');
    one.choose(GROQ);
    await two.send('z drugiego widoku');
    const again = await open(w, () => ({ text: 'ok' }));
    await again.show('A');
    t.is(describeCurrentModel(again.view)?.model, GROQ.model);
});

test.serial('nowa rozmowa startuje domyślnym modelem, a wybór sprzed pierwszej wiadomości trafia do pamięci', async t => {
    const w = world();
    const f = await open(w, () => ({ text: 'ok' }));
    f.view.chatTabs = [{ agentName: 'Mira', sessionId: 'Mira', isActive: true }];
    f.choose(GROQ);
    t.is(w.local.get(MODEL_CHOICE_STORAGE_KEY), undefined, 'rozmowa nie ma jeszcze pliku');
    await f.send('start');
    const stored = w.local.get(MODEL_CHOICE_STORAGE_KEY) as Dynamic[];
    t.deepEqual(stored.map(item => [item.path, item.model]), [[f.view.chatTabs[0].sessionPath, GROQ]]);
    await f.view._startFreshSession?.();
    f.view.rollingWindow = f.view._createRollingWindow('Mira');
    t.true(describeCurrentModel(f.view)?.isDefault);
});

for (const [reason, hint] of [
    ['brak klucza', 'sprawdź klucz API'], ['zamknięty sejf', 'sejf kluczy jest zamknięty'], ['usunięty dostawca', 'nie obsługuje już tego dostawcy'],
] as const) {
    test.serial(`${reason}: tura staje z komunikatem, pytanie wraca do pola, żaden inny model nie dostaje treści`, async t => {
        const w = world(); await seedSessions(w);
        // Model agenta jest ten sam co wybrany: dawna podpowiedź o modelu agenta właśnie wtedy by się pojawiła.
        const f = await open(w, () => ({ text: 'ok' }), { agent: { models: { main: 'groq/openai/gpt-oss-120b' } } });
        await f.show('A'); f.choose(GROQ);
        const before = f.view.rollingWindow.messages.length;
        if (reason !== 'usunięty dostawca') delete f.env.settings.pkmAssistant.chat.apiKeys.groq;
        if (reason === 'zamknięty sejf') {
            Object.assign(f.env.settings.pkmAssistant, { secureStorage: { refs: { 'pkmAssistant.chat.apiKeys.groq': 'x' } } });
            f.plugin.secretsStorage = { passwordKey: null };
        }
        if (reason === 'usunięty dostawca') delete f.env.config.chat.providers.groq;
        await f.send('ważne pytanie');
        t.deepEqual(f.sent, []);
        t.is(f.view.input_area.value, 'ważne pytanie');
        t.is(f.view.rollingWindow.messages.length, before);
        t.false(f.view.is_generating);
        const shown = texts(f.view.messages_container);
        t.true(shown.includes('Model wybrany w tej rozmowie jest niedostępny: Groq / openai/gpt-oss-120b.'), shown);
        t.true(shown.includes(hint), shown);
        t.false(shown.includes('Modele tego urządzenia'));
        f.choose(null);
        f.env.settings.pkmAssistant.chat.apiKeys.groq = 'k';
        f.env.config.chat.providers.groq = CHAT_PROVIDERS.groq;
        await f.send(f.view.input_area.value);
        t.is(f.sent.length, 1);
    });
}

for (const [name, choice] of [['wybrany', GROQ], ['domyślny', null]] as const) for (const action of ['ponowienie', 'edycja'] as const) {
    test.serial(`M-02: ${action} przy niedostępnym modelu (${name}) niczego nie usuwa z okna ani z pliku`, async t => {
        const w = world(); await seedSessions(w);
        const f = await open(w, () => ({ text: 'nowa odpowiedź' }));
        await f.show('A'); if (choice) f.choose(choice);
        const path = f.tab('A').sessionPath;
        const rw: RollingWindow = f.view.rollingWindow;
        const contents = () => rw.messages.map(m => m.content);
        const act = async () => {
            if (action === 'ponowienie') return f.view.regenerateLastResponse();
            beginMessageEdit(rw, rw.messages[0]);
            await f.send('Pytanie A po poprawce');
        };
        const key = choice ? 'groq' : 'openai';
        delete f.env.settings.pkmAssistant.chat.apiKeys[key];
        const file = w.files.get(path);
        await act();
        await f.view.handleSaveSession();
        t.deepEqual(contents(), ['Pytanie A', 'Odpowiedź A']);
        t.is(w.files.get(path)!.replace(/^(updated|messageCount):.*$/gm, ''), file!.replace(/^(updated|messageCount):.*$/gm, ''));
        t.is(f.view.input_area.value, action === 'edycja' ? 'Pytanie A po poprawce' : '');
        t.deepEqual(f.sent, []);
        t.false(f.view.is_generating);

        f.env.settings.pkmAssistant.chat.apiKeys[key] = 'k';
        await act();
        t.deepEqual(contents(), [action === 'edycja' ? 'Pytanie A po poprawce' : 'Pytanie A', 'nowa odpowiedź']);
    });
}

test.serial('niedostępny model przy wstrzykniętej turze daje jeden błąd, bez pętli doręczeń', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, () => ({ text: 'ok' }));
    await f.show('A'); f.choose(GROQ);
    delete f.env.settings.pkmAssistant.chat.apiKeys.groq;
    let accepted = 0;
    await f.view.send_message({ injectedText: 'wynik suba', meta: { origin: 'machine' }, onAccepted: () => { accepted++; } });
    t.is(accepted, 1, 'wynik jest w rozmowie, nie wraca do kolejki');
    t.deepEqual(f.sent, []);
    t.is(Array.from(f.view.messages_container.children as HTMLCollection).filter(el => texts(el).includes('jest niedostępny')).length, 1);
});

test.serial('wybór wygrywa z „Modelami tego urządzenia" i z modelem agenta, a sama siła działa przy domyślnym', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, () => ({ text: 'ok' }), { settings: { useDeviceModels: true }, agent: { models: { main: 'xai/grok-4.6' } } });
    f.choose(GROQ);
    await f.send('raz');
    applyModelChoice(f.view, { model: null, effort: 'medium' });
    await f.send('dwa');
    t.deepEqual(f.sent.map(item => [item.provider, effortOf(item)]), [['groq', undefined], ['openai', 'medium']]);
});

test.serial('strażnik ciszy i kalibracja pytają o dostawcę tury, nie o ustawienie globalne', async t => {
    resetCalibration();
    t.teardown(() => resetCalibration());
    const w = world(); await seedSessions(w);
    const slow = await open(w, async () => { await new Promise(r => setTimeout(r, 120)); return { text: 'powoli', usage: { prompt_tokens: 7, completion_tokens: 1 } }; },
        { limits: { chat_stream_stall_timeout_ms: 30 } });
    const before = getCalibratedCharsPerToken('openai');
    slow.choose({ platform: 'xai', model: 'grok-4.6' });
    await slow.send('pytanie do modelu bez strumienia');
    t.is(slow.view.rollingWindow.messages.at(-1).content, 'powoli', 'xAI nie strumieniuje, cisza jest normalna');
    t.is(getCalibratedCharsPerToken('openai'), before);
    t.not(getCalibratedCharsPerToken('xai'), before);

    const dead = await open(world(), () => ({ hang: true }), { globalPlatform: 'xai', limits: { chat_stream_stall_timeout_ms: 1000 } });
    void dead.send('pytanie do martwego strumienia');
    for (let i = 0; i < 300 && !texts(dead.view.messages_container).includes('milczy') && (dead.view.is_generating || i < 20); i++) await new Promise(r => setTimeout(r, 10));
    t.false(dead.view.is_generating, 'globalne xai nie wyłącza strażnika turze na OpenAI');
});

test.serial('kompresja i streszczenie idą modelem rozmowy, a zmiana modelu zeruje streszczacz', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, sent => ({ text: `streszczenie od ${sent.provider}` }),
        { settings: { modelLibrary: { main: [{ ...GPT, isDefault: true }, GROQ, DEEPSEEK], minion: [{ platform: 'xai', model: 'grok-4.6' }] } } });
    const rw: RollingWindow = f.view.rollingWindow;
    const compress = async () => { t.true(await (rw._ensureSummarizer(), rw.performSummarization())); };
    await compress();
    f.choose(GROQ); await compress();
    f.choose(DEEPSEEK); await compress();
    f.choose(null); await compress();
    t.deepEqual(f.sent.map(item => item.provider), ['xai', 'groq', 'deepseek', 'xai']);
    f.choose(GROQ);
    delete f.env.settings.pkmAssistant.chat.apiKeys.groq;
    t.false(rw._ensureSummarizer(), 'niedostępny wybór nie oddaje rozmowy innemu dostawcy');
});

test.serial('milczący model do streszczania ustępuje modelowi rozmowy', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, sent => { if (sent.provider === 'xai') throw new Error('offline'); return { text: 'streszczenie' }; },
        { settings: { modelLibrary: { main: [{ ...GPT, isDefault: true }], minion: [{ platform: 'xai', model: 'grok-4.6' }] } } });
    const rw: RollingWindow = f.view.rollingWindow;
    rw._ensureSummarizer();
    t.true(await rw.performSummarization());
    t.is(rw.conversationSummary, 'streszczenie');
    t.deepEqual(f.sent.map(item => item.provider), ['xai', 'openai']);
});

const TINY_WINDOW = { maxContextTokens: 900, modelLibrary: { main: [{ ...GPT, isDefault: true }, GROQ, DEEPSEEK], minion: [{ platform: 'xai', model: 'grok-4.6' }] } };

test.serial('M-01: kilka dużych wyników narzędzi naraz nie wysyła rozmowy do modelu głównego poza turą', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, async (sent, i) => {
        if (sent.provider === 'xai') { await new Promise(r => setTimeout(r, 20)); return { text: `S${i}` }; }
        return i === 0 ? { tools: ['read', 'read', 'read'] } : { text: 'koniec' };
    }, { settings: TINY_WINDOW, toolResult: 'treść '.repeat(300) });
    await f.send('przeczytaj');
    t.deepEqual(f.sent.map(item => item.provider), ['openai', 'xai', 'openai']);
    t.is(f.view.rollingWindow.conversationSummary, 'S1');
    t.is(f.view.rollingWindow.messages.at(-1).content, 'koniec');
});

test.serial('M-01: Stop w trakcie kompresji nie wysyła już niczego', async t => {
    const w = world(); await seedSessions(w);
    const gate = deferred();
    const f = await open(w, async (sent, i) => {
        if (sent.provider === 'xai') { await gate.promise; return { text: 'spóźnione' }; }
        return i === 0 ? { tools: ['read', 'read'] } : { text: 'koniec' };
    }, { settings: TINY_WINDOW, toolResult: 'treść '.repeat(300) });
    const run = f.send('przeczytaj');
    for (let i = 0; i < 100 && f.sent.length < 2; i++) await new Promise(r => setTimeout(r, 5));
    const rw: RollingWindow = f.view.rollingWindow;
    const before = rw.messages.length;
    f.view.stop_generation();
    gate.resolve();
    await run;
    await new Promise(r => setTimeout(r, 20));
    t.deepEqual(f.sent.map(item => item.provider), ['openai', 'xai']);
    t.is(rw.conversationSummary, '');
    t.true(rw.messages.length >= before, 'Stop nie wycina wiadomości');
});

test.serial('N-07: Stop działa od razu, gdy kompresja ruszyła przy samej wysyłce, a model streszczeń milczy', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, sent => sent.provider === 'xai' ? new Promise<Reply>(() => {}) : { text: 'odpowiedź' }, { settings: TINY_WINDOW });
    const rw: RollingWindow = f.view.rollingWindow;
    const before = rw.messages.length;
    let finished = false;
    const run = f.send(`Pytanie ${'słowo '.repeat(1200)}`).then(() => { finished = true; });
    for (let i = 0; i < 100 && f.sent.length < 1; i++) await new Promise(r => setTimeout(r, 5));
    t.deepEqual(models(f.sent), ['xai/grok-4.6'], 'streszczenie jest w locie, a wiadomość dopiero się przyjmuje');
    f.view.stop_generation();
    await Promise.race([run, new Promise(r => setTimeout(r, 1000))]);
    t.true(finished, 'Stop nie czeka na model streszczeń');
    t.false(f.view.is_generating);
    t.is(f.sent.length, 1, 'model odpowiedzi nie dostał pytania');
    t.is(rw.messages.length, before + 1, 'przyjęta wiadomość zostaje');
    t.is(rw.conversationSummary, '');
    await f.view.handleSaveSession();
    t.true(w.files.get(f.view.chatTabs.find((tab: Dynamic) => tab.isActive).sessionPath)!.includes('słowo słowo'));
});

for (const [name, start, change, expected] of [
    ['z wyborem', GROQ, DEEPSEEK, 'groq'], ['bez wyboru', null, DEEPSEEK, 'xai'], ['powrót do domyślnego', GROQ, null, 'groq'],
] as const) test.serial(`M-05: kompresja w trakcie tury idzie modelem tej tury (${name})`, async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, (_sent, i) => i === 0 ? { tools: ['read', 'read'] } : { text: `odp ${i}` },
        { settings: TINY_WINDOW, toolResult: 'treść '.repeat(300), onTool: () => { f.choose(change); } });
    if (start) f.choose(start);
    await f.send('przeczytaj');
    const turn = start ? 'groq' : 'openai';
    t.deepEqual(f.sent.map(item => item.provider), [turn, expected, turn]);
    t.is(f.sent[1].body.tools, undefined, 'środkowe zapytanie to kompresja');
    f.view.rollingWindow._ensureSummarizer();
    t.true(await f.view.rollingWindow.performSummarization());
    t.is(f.sent.at(-1)!.provider, change ? 'deepseek' : 'xai', 'po turze obowiązuje nowy wybór');
});

const offlineOllama = (sent: Sent) => { if (sent.provider === 'ollama') throw new Error('offline'); return { text: 'ok' }; };
const LLAMA = { platform: 'ollama', model: 'llama3' };

/** Rozmowa, którą na innym urządzeniu prowadził model lokalny, i odpowiedzi na kolejne pytania o zgodę. */
async function localTalk(t: Dynamic, answers: boolean[], extra: Dynamic = {}) {
    const w = world(); await seedSessions(w);
    const path = [...w.files.keys()].find(item => item.endsWith('/A.md'))!;
    await new AgentMemory({ adapter: w.adapter } as Dynamic, 'Mira').appendSessionEvent(path,
        { type: 'agent_message', agentName: 'Mira', content: 'odpowiedź lokalna', model: LLAMA, timestamp: '2026-01-01T00:00:00.000Z' } as Dynamic, 'a'.repeat(32));
    const asked: string[] = [];
    const original = ConfirmModal.prototype.open;
    ConfirmModal.prototype.open = function (this: Dynamic) { asked.push(this.opts.message); this.resolve(answers.shift() ?? false); };
    t.teardown(() => { ConfirmModal.prototype.open = original; });
    const start = async () => { const f = await open(w, extra.reply ?? (() => ({ text: 'ok' })), extra); await f.show('A'); return f; };
    return { w, asked, start };
}

test.serial('M-03: lokalna rozmowa pyta raz przed chmurą, a zgoda przeżywa restart', async t => {
    const { asked, start } = await localTalk(t, [false, true]);
    const f = await start();
    const before = f.view.rollingWindow.messages.length;
    await f.send('tajne pytanie');
    t.deepEqual(f.sent, []);
    t.is(f.view.input_area.value, 'tajne pytanie', 'odmowa zostawia tekst w polu');
    t.is(f.view.rollingWindow.messages.length, before);
    t.false(f.view.is_generating);
    t.true(asked[0].includes('Ollama') && asked[0].includes('OpenAI'), asked[0]);

    await f.send('tajne pytanie');
    t.deepEqual(models(f.sent), ['openai/gpt-5']);
    f.view.rollingWindow.lastAuthor = LLAMA;
    await f.send('jeszcze raz');
    const again = await start();
    again.view.rollingWindow.lastAuthor = LLAMA;
    await again.send('po restarcie');
    t.is(again.sent.length, 1);
    t.is(asked.length, 2, 'zgoda obowiązuje do końca rozmowy');
    again.env.settings.pkmAssistant.modelLibrary.main = [{ ...DEEPSEEK, isDefault: true }];
    again.view.rollingWindow.lastAuthor = LLAMA;
    await again.send('inny model');
    t.is(asked.length, 3, 'ale tylko dla tego modelu');
    t.is(again.sent.length, 1);
});

test.serial('M-03: świadomy wybór chmury i rozmowa prowadzona w chmurze nie pytają', async t => {
    const { asked, start } = await localTalk(t, []);
    const f = await start();
    const preview = previewModelChoice(f.view, { model: GROQ });
    t.true(preview.warnings.some(warning => warning.kind === 'local_to_cloud' && warning.from === 'Ollama'), 'interfejs ma o tym wiedzieć mimo domyślnego w chmurze');
    f.choose(GROQ);
    await f.send('wybrałem sam');
    f.choose(null);
    await f.send('już po chmurze');
    await f.show('B');
    await f.send('nieznany autor');
    t.deepEqual(f.sent.map(item => item.provider), ['groq', 'openai', 'openai']);
    t.deepEqual(asked, []);
});

test.serial('M-03: wynik suba nie wynosi lokalnej rozmowy do chmury, czeka na człowieka', async t => {
    const { asked, start } = await localTalk(t, [true]);
    const f = await start();
    const registry = new SubTaskRegistry();
    t.teardown(() => registry.dispose());
    const owner = { agentName: 'Mira', sessionPath: f.tab('A').sessionPath, sessionEpoch: 'a'.repeat(32), tabKey: f.tab('A').sessionPath };
    const task = registry.create({ id: 'run-1', name: 'sub', agentName: 'Mira', background: true, origin: owner });
    registry.finish(task, { text: 'wynik suba', toolsUsed: [], toolCallDetails: [], usage: null } as Dynamic);
    t.false(f.view._deliverSubTaskResult(task));
    await f.view.send_message({ injectedText: 'wynik suba', meta: { origin: 'machine' } });
    await f.idle();
    t.deepEqual([f.sent.length, asked.length, f.view.is_generating], [0, 0, false]);
    await f.send('dalej');
    f.view._deliverSubTaskResult(task);
    for (let i = 0; i < 100 && f.sent.length < 2; i++) await new Promise(r => setTimeout(r, 5));
    await f.idle();
    t.is(f.sent.length, 2, 'po zgodzie człowieka auto-tura znów działa');
    t.is(asked.length, 1);
});

test.serial('M-03: ponowienie pyta przed usunięciem, a bez lokalnego modelu kompresja nie wychodzi do chmury bez zgody', async t => {
    const { asked, start } = await localTalk(t, [false, true, false, true, true], { settings: TINY_WINDOW, reply: offlineOllama });
    const f = await start();
    const rw: RollingWindow = f.view.rollingWindow;
    const before = rw.messages.length;
    await f.view.regenerateLastResponse();
    t.is(rw.messages.length, before);
    t.is(asked.length, 1);
    for (let i = 0; i < 6; i++) await rw.addMessage('user', `U${i} ${'słowo '.repeat(200)}`);
    t.like(await rw.performTwoPhaseCompression(true), { summarized: false });
    const clouds = () => f.sent.filter(item => item.provider !== 'ollama').map(item => item.provider);
    t.deepEqual(clouds(), []);
    t.is(rw.messages.length, before + 6, 'bez zgody nic nie znika, automat czeka');
    t.is(asked.length, 1, 'automat o nic nie pyta');
    const button = getSessionActions(f.view).find(action => action.id === 'summarize')!;
    await button.run();
    // asked[1] i asked[3] to samo potwierdzenie skracania; o chmurę pyta dopiero następne okno.
    t.deepEqual([asked.length, clouds()], [3, []], 'guzik kompresji pyta, a odmowa niczego nie wysyła');
    t.true(asked[2].includes('grok-4.6'), asked[2]);
    await button.run();
    t.deepEqual([asked.length, clouds()], [5, ['xai']], 'zgoda dotyczy modelu, który streszcza');
    t.true(asked[4].includes('grok-4.6'), asked[4]);
    t.is(rw.conversationSummary, 'ok');
    t.true(await rw.performSummarization());
    t.is(asked.length, 5, 'i drugi raz nie pyta');
});

for (const [name, settings, prepare] of [
    ['domyślny model jest lokalny', { modelLibrary: { main: [{ ...LLAMA, isDefault: true }], minion: TINY_WINDOW.modelLibrary.minion } }, () => {}],
    ['zgoda padła na inny model w chmurze', {}, (f: Dynamic) => { applyModelChoice(f.view, { model: null }); }],
    ['klucz modelu domyślnego jest niedostępny', {}, (f: Dynamic) => { delete f.env.settings.pkmAssistant.chat.apiKeys.openai; }],
] as const) test.serial(`N-04: ${name}: lokalną rozmowę streszcza model lokalny, bez pytania`, async t => {
    const { asked, start } = await localTalk(t, [], { settings: { ...TINY_WINDOW, ...settings } });
    const f = await start();
    prepare(f);
    const rw: RollingWindow = f.view.rollingWindow;
    for (let i = 0; i < 4; i++) await rw.addMessage('user', `U${i} ${'słowo '.repeat(200)}`);
    await getSessionActions(f.view).find(action => action.id === 'summarize')!.run();
    t.true(f.sent.length > 0);
    t.deepEqual([...new Set(models(f.sent))], ['ollama/llama3']);
    t.is(rw.conversationSummary, 'ok');
    t.deepEqual(asked, []);
});

test.serial('N-04: nowa rozmowa na modelu lokalnym też nie streszcza się w chmurze', async t => {
    const f = await open(world(), () => ({ text: 'ok' }), { settings: { ...TINY_WINDOW, modelLibrary: { main: [{ ...LLAMA, isDefault: true }], minion: TINY_WINDOW.modelLibrary.minion } } });
    await f.send(`tajne ${'słowo '.repeat(1200)}`);
    t.deepEqual([...new Set(models(f.sent))], ['ollama/llama3']);
});

test.serial('N-04: po przejściu za zgodą do chmury streszcza model, który tam odpowiada', async t => {
    const { asked, start } = await localTalk(t, [true], { settings: TINY_WINDOW });
    const f = await start();
    await f.send('dalej w chmurze');
    f.sent.length = 0;
    for (let i = 0; i < 4; i++) await f.view.rollingWindow.addMessage('user', `U${i} ${'słowo '.repeat(200)}`);
    t.deepEqual([...new Set(models(f.sent))], ['openai/gpt-5'], 'nie xAI, na które nikt się nie zgodził');
    t.is(asked.length, 1);
});

for (const lead of ['model lokalny', 'model w chmurze'] as const) test.serial(`N-05: archiwizacja rozmowy, którą prowadził ${lead}, i automatyczna konsolidacja w chmurze`, async t => {
    const settings = { modelLibrary: { main: [{ ...GPT, isDefault: true }] }, memoryV3AutoConsolidateSessions: true, memoryV3SessionThreshold: 1, memoryV3ArchiveBatchSize: 1 };
    let w: ReturnType<typeof world>, f: Awaited<ReturnType<typeof open>>;
    if (lead === 'model lokalny') {
        const talk = await localTalk(t, [], { settings });
        w = talk.w; f = await talk.start();
        f.choose(LLAMA);
    } else {
        w = world(); await seedSessions(w);
        f = await open(w, () => ({ text: 'ok' }), { settings });
        await f.show('A');
    }
    const prompt = SaveSessionModal.prototype.prompt, proposals = SaveSessionModal.prototype.setProposals, retry = SaveSessionModal.prototype.awaitRetry;
    // Atrapa modelu odpowiada zwykłym tekstem, a nie notatkami.
    SaveSessionModal.prototype.awaitRetry = async () => 'skip';
    let accept!: (decision: Dynamic) => void;
    SaveSessionModal.prototype.prompt = () => new Promise(resolve => { accept = resolve; });
    SaveSessionModal.prototype.setProposals = () => { accept({ action: 'archive', notes: [], brainUpdates: [] }); };
    _setModalClassForTests(class { open() {} close() {} } as Dynamic);
    t.teardown(() => {
        Object.assign(SaveSessionModal.prototype, { prompt, setProposals: proposals, awaitRetry: retry });
        _setModalClassForTests(null);
        if (memoryOpsCenter.getActiveRun()) memoryOpsCenter.finishRun();
    });
    f.sent.length = 0;
    await runSaveSessionFlow({ view: f.view, plugin: f.plugin } as Dynamic);
    const cloud = () => f.sent.filter(item => item.provider !== 'ollama' && JSON.stringify(item.body).includes('L1'));
    for (let i = 0; i < 40 && !cloud().length; i++) await new Promise(r => setTimeout(r, 5));
    const archive = [...w.files].find(([path]) => path.includes('/sessions/archive/'))![1];
    t.is(/^local_model: true$/m.test(archive), lead === 'model lokalny');
    t.is(cloud().length, lead === 'model lokalny' ? 0 : 1);
    if (lead !== 'model lokalny') return;
    t.false(/local_model/.test([...w.files].filter(([path]) => path.includes('/active/')).map(([, text]) => text).join()), 'aktywne pliki nie znają znaku');
    // Następny przebieg, już bez związku z tą rozmową.
    t.is(await startConsolidationRun({ plugin: f.plugin, app: f.view.app, agentMemory: f.memory, agent: { name: 'Mira' }, source: 'auto',
        settings: f.env.settings.pkmAssistant, model: f.view.get_chat_model({ skipCache: true, choice: null }) } as Dynamic), null);
    t.is(cloud().length, 0);
});

test.serial('M-03: odmowa przy /save session daje propozycje bez modelu', async t => {
    const { asked, start } = await localTalk(t, [false]);
    const f = await start();
    const prompt = SaveSessionModal.prototype.prompt;
    SaveSessionModal.prototype.prompt = async () => { await new Promise(r => setTimeout(r, 30)); return { action: 'cancel', notes: [], brainUpdates: [] } as Dynamic; };
    t.teardown(() => { SaveSessionModal.prototype.prompt = prompt; });
    await runSaveSessionFlow({ view: f.view, plugin: f.plugin } as Dynamic);
    t.is(asked.length, 1);
    t.deepEqual(f.sent, []);
});

test.serial('DeepSeek: własna rozmowa myśli dalej, historia innego modelu wyłącza myślenie', async t => {
    const w = world();
    const f = await open(w, (_sent, i) => ({ text: `odp ${i}`, reasoning: `myśl ${i}` }));
    f.choose(DEEPSEEK, 'high');
    await f.send('jeden'); await f.send('dwa');
    const assistant = (i: number) => conversation(f.sent[i]).filter((m: Dynamic) => m.role === 'assistant');
    t.deepEqual(assistant(1), [{ role: 'assistant', content: 'odp 0', reasoning_content: 'myśl 0' }]);
    t.is(f.sent[1].body.thinking, undefined);
    t.is(f.sent[1].body.reasoning_effort, 'high');
    f.choose(GPT);
    await f.send('trzy');
    t.deepEqual(assistant(2), [{ role: 'assistant', content: 'odp 0' }, { role: 'assistant', content: 'odp 1' }], 'cudze myślenie nie wychodzi');
    t.is(f.view.rollingWindow.messages[1].reasoning_content, 'myśl 0', 'z okna nic nie znika');
    f.choose(DEEPSEEK);
    await f.send('cztery');
    t.deepEqual(f.sent[3].body.thinking, { type: 'disabled' });
    t.is(f.sent[3].body.reasoning_effort, undefined);
});

test.serial('M-06: opis modelu mówi o wyłączonym myśleniu dokładnie wtedy, gdy żądanie idzie bez niego', async t => {
    const w = world(); await seedSessions(w);
    let reasoning: string | undefined = 'myśl';
    const reply = (_sent: Sent, i: number) => ({ text: `odp ${i}`, reasoning });
    const fresh = await open(world(), reply);
    fresh.choose(DEEPSEEK, 'high');
    const off = () => describeCurrentModel(fresh.view)?.thinkingOff;
    t.is(off(), null);
    await fresh.send('jeden');
    t.is(off(), null, 'własna rozmowa myśli dalej');
    reasoning = undefined;
    await fresh.send('dwa');
    t.is(fresh.sent[1].body.thinking, undefined);
    t.is(off(), 'reasoning_history', 'odpowiedź bez myślenia też zostawia lukę');
    await fresh.send('trzy');
    t.deepEqual(fresh.sent[2].body.thinking, { type: 'disabled' });
    fresh.plugin.toolRegistry.filterByAgent = () => [];
    t.is(off(), null, 'bez narzędzi DeepSeek nie żąda historii myślenia');

    reasoning = 'myśl';
    const before = await open(w, reply);
    await before.show('B'); before.choose(DEEPSEEK, 'high');
    const again = await open(w, reply);
    await again.show('B');
    t.like(describeCurrentModel(again.view), { effort: 'high', thinkingOff: 'reasoning_history' });
    await again.send('po restarcie');
    t.deepEqual(again.sent[0].body.thinking, { type: 'disabled' });
});

test.serial('narzędzia tury dostają zamrożony wybór, żeby worker poszedł tym samym modelem', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, (_sent, i) => i === 0 ? { tool: 'read' } : { text: 'ok' }, { onTool: () => { f.choose(DEEPSEEK); } });
    f.choose(GROQ);
    await f.send('zleć');
    t.deepEqual(f.executed[0].opts.conversationModel, GROQ);
});

test.serial('wyrzucona rozmowa zabiera swój wybór, a jej następczyni zaczyna od domyślnego', async t => {
    const w = world(); await seedSessions(w);
    Object.assign(w.adapter, { trashSystem: async (path: string) => w.files.delete(path) });
    const f = await open(w, () => ({ text: 'ok' }));
    await f.show('A'); f.choose(GROQ);
    await f.show('B'); f.choose(DEEPSEEK);
    await f.show('A');
    const prompt = SessionCloseModal.prototype.prompt;
    SessionCloseModal.prototype.prompt = async () => ({ choice: 'discard' });
    t.teardown(() => { SessionCloseModal.prototype.prompt = prompt; });
    await handleNewSession.call(f.view);
    t.true(describeCurrentModel(f.view)?.isDefault);
    t.deepEqual((w.local.get(MODEL_CHOICE_STORAGE_KEY) as Dynamic[]).map(item => item.model), [DEEPSEEK]);
});

test.serial('streszczenie wczytywanej rozmowy robi model wybrany w zakładce i zostaje w niej', async t => {
    const w = world(); await seedSessions(w);
    const f = await open(w, () => ({ text: 'streszczenie' }));
    await f.show('A'); f.choose(GROQ);
    const archived = f.tab('A').sessionPath.replace('/active/A.md', '/archive/stara.md');
    w.files.set(archived, '---\nagent: Mira\n---\n\n## User\n\ndawne pytanie\n\n## Assistant\n\ndawna odpowiedź\n');
    const prompt = OpenSessionModal.prototype.prompt;
    OpenSessionModal.prototype.prompt = async () => 'compress';
    t.teardown(() => { OpenSessionModal.prototype.prompt = prompt; });
    await handleLoadSession.call(f.view, archived);
    t.deepEqual(models(f.sent), ['groq/openai/gpt-oss-120b']);
    t.true(f.view.rollingWindow.messages[0].content.includes('streszczenie'));
    t.is(describeCurrentModel(f.view)?.model, GROQ.model);
});

test.serial('/model: fragment ustawia od razu także w trakcie tury, reszta przypadków tylko mówi, co jest nie tak', async t => {
    const w = world(); await seedSessions(w);
    let onTool = async () => {};
    const f = await open(w, (_sent, i) => i === 0 ? { tool: 'read' } : { text: 'ok' }, { onTool: () => onTool() });
    onTool = async () => {
        await f.send('/model oss-120');
        t.is(describeCurrentModel(f.view)?.model, GROQ.model);
        t.is(queuedMessages(f.view.rollingWindow).length, 0, 'nie zajmuje miejsca w kolejce');
        t.is(f.view.input_area.value, '');
    };
    await f.send('pierwsza');
    t.deepEqual(models(f.sent), ['openai/gpt-5', 'openai/gpt-5']);
    t.false(JSON.stringify(f.sent.map(item => item.body)).includes('/model'));
    onTool = async () => {};
    for (const [text, expected] of [['/model p', GROQ.model], ['/model nie-ma', GROQ.model], ['/model GPT-5', 'gpt-5'], ['/model domyślny', 'gpt-5']]) {
        await f.send(text);
        t.is(describeCurrentModel(f.view)?.model, expected, text);
    }
    t.true(describeCurrentModel(f.view)?.isDefault);
    delete f.env.settings.pkmAssistant.chat.apiKeys.groq;
    await f.send('/model oss');
    t.is(describeCurrentModel(f.view)?.model, 'gpt-5', 'modelu bez klucza nie da się wybrać');
    let opened = 0;
    f.view._openModelChoice = () => { opened++; };
    await f.send('/model');
    t.is(opened, 1);
    t.is(f.sent.length, 2, 'żadna komenda nie poszła do modelu');
});

test.after.always(() => { for (const stream of streamingManager.getActiveStreams()) streamingManager.stopStream((stream as Dynamic).id); });
