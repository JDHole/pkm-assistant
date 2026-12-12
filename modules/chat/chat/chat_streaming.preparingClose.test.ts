import test from 'ava';
import { AgentMemory } from '../../memory/index.js';
import { SubTaskNotifier, SubTaskRegistry } from '../../sub-agents/index.js';
import { RollingWindow } from './RollingWindow.js';
import { append_message } from './chat_messages.js';
import { appendToActiveSession, handleSaveSession, _startFreshSession } from './chat_session.js';
import { _closeActiveTab } from './chat_tabs.js';
import { _deliverSubTaskResult, send_message, stop_generation } from './chat_streaming.js';

type Dynamic = any;

test('wynik suba podczas sumaryzacji nie uruchamia tury w nowej sesji', async t => {
    let resume!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(resolve => { resume = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const files: Record<string, string> = {};
    const folders = new Set<string>();
    const adapter = {
        async exists(path: string) { return path in files || folders.has(path); },
        async mkdir(path: string) { folders.add(path); },
        async read(path: string) { if (!(path in files)) throw new Error(`missing: ${path}`); return files[path]; },
        async write(path: string, content: string) { files[path] = content; },
        async remove(path: string) { delete files[path]; },
        async list(path: string) { return { files: Object.keys(files).filter(p => p.startsWith(`${path}/`)), folders: [...folders].filter(p => p.startsWith(`${path}/`)) }; },
        async stat(path: string) { return path in files ? { mtime: 1 } : null; },
    };
    const memory = new AgentMemory({ adapter } as never, 'Owner');
    await memory.appendToActiveSession({ type: 'user_message', content: 'Stara rozmowa' });
    const oldPath = memory.activeSessionPath!;
    const oldWindow = new RollingWindow({ maxTokens: 10, summarizer: { async summarize() { entered(); await blocked; return null; } } as never });
    oldWindow.messages.push({ role: 'user', content: 'Stara rozmowa' });
    const agent = { name: 'Owner', emoji: 'O' };
    const registry = new SubTaskRegistry();
    const notifier = new SubTaskNotifier({ registry });
    const tab = { agentName: 'Owner', sessionId: oldPath, sessionPath: oldPath, sessionEpoch: memory.sessionEpoch, isActive: true };
    let modelStarts = 0;
    let running: Promise<void> | undefined;
    const view: Dynamic = {
        input_area: { value: '' }, chatTabs: [tab], rollingWindow: oldWindow, tokenTracker: { clear() {}, record() {} },
        _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(), _autoTurnChainCounts: new Map(),
        is_generating: false, env: { settings: { pkmAssistant: { enableOczko: false, enableAutoSummarization: false, limits: {} } } },
        plugin: { subTaskRegistry: registry, subTaskNotifier: notifier, agentManager: { getActiveAgent: () => agent, getActiveMemory: () => memory, getAgentMemory: () => memory, getActiveSystemPromptWithMemory: async () => 'system' } },
        messages_container: document.createElement('div'), append_message, appendToActiveSession, handleSaveSession, _startFreshSession,
        _createRollingWindow: () => new RollingWindow(), stop_generation, _clearQueuedDrainTimer() {}, _hideQueuedIndicator() {}, _releaseStreamCtx() {},
        _resetPaintTargets() {}, hideTypingIndicator() {}, set_generating(value: boolean) { this.is_generating = value; }, showTypingIndicator() {},
        updateTokenCounter() {}, _updateTokenPanel() {}, render_messages() {}, add_welcome_message() {},
        get_chat_model() { modelStarts++; throw new Error('model must not start'); }, handle_error() {},
        send_message(options: Dynamic) { running = send_message.call(this, options); return running; },
    };
    notifier.setDeliverer(task => _deliverSubTaskResult.call(view, task));
    const task = registry.create({ id: 'run-1', name: 'worker', agentName: 'Owner', background: true,
        origin: { agentName: 'Owner', tabKey: oldPath, sessionPath: oldPath, sessionEpoch: memory.sessionEpoch! } });
    registry.finish(task, { text: 'STARY WYNIK', toolsUsed: [], durationMs: 1, usage: null });
    await started;
    // Summarization runs inside the non-interruptible send admission: closing waits for its receipt,
    // and the deferred Stop then keeps the model from starting.
    const closing = _closeActiveTab.call(view);
    resume();
    await running;
    await closing;
    await Promise.resolve();
    t.is(modelStarts, 0);
    t.is(memory.activeSessionPath, null);
    t.true((await adapter.read(oldPath)).includes('STARY WYNIK'));
    t.false(Object.entries(files).some(([path, content]) => path !== oldPath && content.includes('STARY WYNIK')));
    t.deepEqual(notifier.pending().map(item => item.id), []);
    notifier.dispose();
});

test('wynik przychodzący podczas resetu ostatniej zakładki czeka w notifierze', async t => {
    let resume!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(resolve => { resume = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const registry = new SubTaskRegistry();
    const notifier = new SubTaskNotifier({ registry });
    const tab = { agentName: 'Owner', sessionId: 'old', sessionPath: 'old', isActive: true };
    const agent = { name: 'Owner' };
    const memory = { activeSessionPath: null, sessionEpoch: null };
    let sent = 0;
    const view: Dynamic = { chatTabs: [tab], rollingWindow: new RollingWindow(), tokenTracker: {},
        _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(), _autoTurnChainCounts: new Map(),
        is_generating: false, env: { settings: { pkmAssistant: { limits: {} } } },
        plugin: { subTaskRegistry: registry, subTaskNotifier: notifier, agentManager: { getActiveAgent: () => agent, getAgentMemory: () => memory } },
        async _startFreshSession() { entered(); await blocked; }, async send_message() { sent++; },
    };
    notifier.setDeliverer(task => _deliverSubTaskResult.call(view, task));
    const closing = _closeActiveTab.call(view);
    await started;
    const task = registry.create({ id: 'during-close', name: 'worker', agentName: 'Owner', background: true,
        origin: { agentName: 'Owner', tabKey: 'old' } });
    registry.finish(task, { text: 'wynik', toolsUsed: [], durationMs: 1, usage: null });
    await Promise.resolve();
    t.is(sent, 0);
    t.deepEqual(notifier.pending().map(item => item.id), ['during-close']);
    resume();
    await closing;
    notifier.dispose();
});

test('zamknięcie przed dopisaniem zwraca wynik do kolejki bez zużycia limitu', async t => {
    let resume!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(resolve => { resume = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const registry = new SubTaskRegistry();
    const notifier = new SubTaskNotifier({ registry });
    const tab = { agentName: 'Owner', sessionId: 'old', sessionPath: 'old', isActive: true };
    const agent = { name: 'Owner' };
    const memory = { activeSessionPath: 'old', sessionEpoch: null };
    const window = new RollingWindow();
    window.messages.push({ role: 'user', content: 'Stara rozmowa' });
    let saveCalls = 0;
    let running: Promise<void> | undefined;
    const view: Dynamic = { input_area: { value: '' }, chatTabs: [tab], rollingWindow: window, tokenTracker: {},
        _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(), _autoTurnChainCounts: new Map(),
        lastMessageTimestamp: 1, is_generating: false, env: { settings: { pkmAssistant: { limits: {} } } },
        plugin: { subTaskRegistry: registry, subTaskNotifier: notifier, agentManager: { getActiveAgent: () => agent, getAgentMemory: () => memory } },
        async handleSaveSession() { saveCalls++; },
        // Preparation read that precedes the durable write: the result is not appended yet.
        async _buildActiveNoteContext() { entered(); await blocked; return null; },
        async _startFreshSession() { this.rollingWindow = new RollingWindow(); },
        stop_generation, _clearQueuedDrainTimer() {}, _hideQueuedIndicator() {}, _releaseStreamCtx() {},
        _resetPaintTargets() {}, hideTypingIndicator() {}, set_generating(value: boolean) { this.is_generating = value; },
        send_message(options: Dynamic) { running = send_message.call(this, options); return running; },
    };
    notifier.setDeliverer(task => _deliverSubTaskResult.call(view, task));
    const task = registry.create({ id: 'before-push', name: 'worker', agentName: 'Owner', background: true,
        origin: { agentName: 'Owner', tabKey: 'old' } });
    registry.finish(task, { text: 'wynik', toolsUsed: [], durationMs: 1, usage: null });
    await started;
    await _closeActiveTab.call(view);
    resume();
    await running;
    await Promise.resolve();
    t.deepEqual(notifier.pending().map(item => item.id), ['before-push']);
    t.deepEqual(window.messages.map(message => message.content), ['Stara rozmowa']);
    t.is(view._autoTurnChainCounts.get('Owner'), undefined);
    notifier.dispose();
});
