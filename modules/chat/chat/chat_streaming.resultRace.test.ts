import test from 'ava';
import { SubTaskNotifier, SubTaskRegistry } from '../../sub-agents/index.js';
import { RollingWindow } from './RollingWindow.js';
import streamingManager from './StreamingManager.js';
import { queuedMessages } from './queuedMessage.js';
import { _clearQueuedDrainTimer, _deliverSubTaskResult, _finalizeTurn, _isTurnActiveTab, _releaseStreamCtx, send_message, set_generating } from './chat_streaming.js';
import { _switchTab } from './chat_tabs.js';

const tick = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };

function fixture() {
    const registry = new SubTaskRegistry();
    const notifier = new SubTaskNotifier({ registry });
    const agent = { name: 'A' };
    let releaseSave!: () => void;
    const saving = new Promise<void>(resolve => { releaseSave = resolve; });
    let saveStarted = false;
    const memory = { activeSessionPath: 'old', sessionEpoch: 'e', async appendSessionEvent() { saveStarted = true; await saving; } };
    const tab = { agentName: 'A', sessionPath: 'old', sessionEpoch: 'e', sessionId: 'old', isActive: true };
    const rw = new RollingWindow();
    const callbacks: Array<() => void> = [];
    const running: Promise<void>[] = [];
    const errors: unknown[] = [];
    let active = 0, maxActive = 0, starts = 0;
    const view: any = {
        chatTabs: [tab], rollingWindow: rw, tokenTracker: { record() {} }, input_area: { value: '', focus() {} }, inputHistory: [],
        _preparingTurns: new Map(), _streamCtxMap: new Map(), _agentStates: new Map(), _autoTurnChainCounts: new Map(), is_generating: false,
        env: { settings: { pkmAssistant: { enableOczko: false, limits: { max_consecutive_auto_turns: 2, chat_max_iterations: 1, chat_stream_stall_timeout_ms: 0 } } } },
        plugin: { subTaskRegistry: registry, subTaskNotifier: notifier, agentManager: { getActiveAgent: () => agent, getAgentMemory: () => memory, getActiveSystemPromptWithMemory: async () => '' } },
        set_generating, send_button: { addClass() {}, removeClass() {} }, stop_button: { addClass() {}, removeClass() {} },
        showTypingIndicator() {}, hideTypingIndicator() {}, _clearQueuedDrainTimer, _hideQueuedIndicator() {}, _drainSubTasks() {}, handleInputResize() {},
        _isTurnActiveTab() { return false; }, _showQueuedIndicator() {}, resetInputArea() { this.input_area.value = ''; },
        async _resolveMentions(text: string) { return { displayText: text, contextText: '' }; },
        get_chat_model() { return { modelKey: 'ram', stream(_params: unknown, hooks: any) {
            starts++; active++; maxActive = Math.max(active, maxActive);
            callbacks.push(() => { active--; hooks.done({ choices: [{ message: { role: 'assistant', content: 'DONE' } }] }); });
        } }; },
        _chatResolveTools: () => [], _chatOnIterationStart() {}, _chatOnUsage() {},
        _finalizeTurn() { this._streamCtxMap.clear(); this.set_generating(false); },
        handle_error(error: unknown) { errors.push(error); },
        append_message(role: string, text: string, _display: unknown, meta: unknown) { return this.rollingWindow.addMessage(role as 'user', text, meta as never); },
        appendToActiveSession: async () => {},
        send_message(options?: unknown) { const promise = send_message.call(this, options as never); running.push(promise); return promise; },
    };
    notifier.setDeliverer(task => _deliverSubTaskResult.call(view, task));
    const task = registry.create({ id: 'r1', name: 'worker', agentName: 'A', background: true,
        origin: { agentName: 'A', sessionPath: 'old', sessionEpoch: 'e', tabKey: 'old' } });
    registry.finish(task, { text: 'RESULT', toolsUsed: [], durationMs: 1, usage: null });
    return { registry, notifier, view, rw, tab, callbacks, running, errors, releaseSave,
        get saveStarted() { return saveStarted; }, get starts() { return starts; }, get maxActive() { return maxActive; } };
}

test.serial('wynik w trakcie zapisu i wiadomość w tej samej zakładce nie uruchamiają równoległych tur', async t => {
    const f = fixture();
    t.teardown(() => { f.releaseSave(); f.notifier.dispose(); f.registry.dispose(); streamingManager.reset(); });
    await tick();
    t.true(f.saveStarted);
    f.view.input_area.value = 'WIADOMOŚĆ';
    void f.view.send_message();
    await tick();
    f.releaseSave();
    await tick();
    while (f.callbacks.length) { f.callbacks.shift()!(); await tick(); }
    await new Promise(resolve => setTimeout(resolve, 150));
    await tick();
    while (f.callbacks.length) { f.callbacks.shift()!(); await tick(); }
    t.is(f.maxActive, 1);
    t.is(f.starts, 2);
    t.is(f.rw.messages.filter(message => typeof message.content === 'string' && message.content.includes('RESULT')).length, 1);
    t.is(f.rw.messages.filter(message => message.content === 'WIADOMOŚĆ').length, 1);
    t.deepEqual(f.errors, []);
});

test.serial('zapis wyniku A nie blokuje wiadomości w innej zakładce B', async t => {
    const f = fixture();
    t.teardown(() => { f.releaseSave(); f.notifier.dispose(); f.registry.dispose(); streamingManager.reset(); });
    await tick();
    t.true(f.saveStarted);
    const windowB = new RollingWindow();
    const tabB = { agentName: 'B', sessionPath: 'b', sessionEpoch: 'b-e', sessionId: 'b', isActive: true };
    f.tab.isActive = false;
    f.view.chatTabs.push(tabB);
    f.view.rollingWindow = windowB;
    f.view.plugin.agentManager.getActiveAgent = () => ({ name: 'B' });
    // Zakładka B ma własną pamięć i sesję (tożsamość tury jest sprawdzana po zapisie wiadomości).
    const memoryB = { activeSessionPath: 'b', sessionEpoch: 'b-e', async appendSessionEvent() {} };
    const memoryA = f.view.plugin.agentManager.getAgentMemory;
    f.view.plugin.agentManager.getAgentMemory = (name: string) => name === 'B' ? memoryB : memoryA();
    // Przełączenie zakładki przywraca stan generowania zakładki B (jak `_switchTab`).
    f.view.set_generating(false);
    f.view.input_area.value = 'WIADOMOŚĆ B';
    void f.view.send_message();
    await tick();
    t.is(f.starts, 1);
    f.callbacks.shift()!();
    await tick();
    tabB.isActive = false;
    f.tab.isActive = true;
    f.view.rollingWindow = f.rw;
    f.view.plugin.agentManager.getActiveAgent = () => ({ name: 'A' });
    f.view.plugin.agentManager.getAgentMemory = memoryA;
    f.releaseSave();
    await tick();
    while (f.callbacks.length) { f.callbacks.shift()!(); await tick(); }
    t.is(f.starts, 2);
    t.is(f.maxActive, 1);
    t.is(windowB.messages.filter(message => message.content === 'WIADOMOŚĆ B').length, 1);
    t.is(f.rw.messages.filter(message => typeof message.content === 'string' && message.content.includes('RESULT')).length, 1);
    t.deepEqual(f.errors, []);
});

test.serial('powroty podczas rezerwacji wyniku zachowują kolejkę i szkic', async t => {
    const f = fixture();
    const previousHasFocus = document.hasFocus;
    document.hasFocus = () => true;
    t.teardown(async () => {
        f.releaseSave();
        await tick();
        while (f.callbacks.length) { f.callbacks.shift()!(); await tick(); }
        f.view._clearQueuedDrainTimer();
        document.hasFocus = previousHasFocus;
        f.notifier.dispose(); f.registry.dispose(); streamingManager.reset();
    });
    const b = { agentName: 'B', sessionPath: 'b', sessionEpoch: 'b-e', sessionId: 'b', isActive: false };
    f.view.chatTabs.push(b);
    let activeAgent = 'A';
    f.view.plugin.agentManager.switchAgent = (name: string) => { activeAgent = name; };
    f.view.plugin.agentManager.getActiveAgent = () => ({ name: activeAgent });
    Object.assign(f.view, {
        _switchTab, _finalizeTurn, _isTurnActiveTab, _releaseStreamCtx,
        _createRollingWindow: () => new RollingWindow(), _getDefaultAutonomy: () => 'ask',
        _updateAutonomyButton() {}, updatePermissionsBadge() {}, renderSkillButtons() {}, updateTokenCounter() {},
        _updateTokenPanel() {}, _getAgentRgb: () => '', render_messages() {}, add_welcome_message() {},
        _resetPaintTargets() {}, scrollToFinalMessage() {}, _scheduleConnectorRedraw() {},
        _ensureAgentMessageContainer() { f.view.current_message_text = { empty() {} }; },
    });
    f.view.plugin.showCrystalNotice = () => {};
    await tick();
    t.true(f.saveStarted);
    f.view.input_area.value = 'Q';
    await f.view.send_message();
    f.view.input_area.value = 'SZKIC_1';
    await f.view._switchTab('b');
    await f.view._switchTab('old');
    await new Promise(resolve => setTimeout(resolve, 150));
    t.is(f.view.input_area.value, 'SZKIC_1');
    t.is(queuedMessages(f.rw)[0]?.text, 'Q');
    f.view.input_area.value = 'SZKIC_1 SZKIC_2';
    await f.view._switchTab('b');
    await f.view._switchTab('old');
    await new Promise(resolve => setTimeout(resolve, 150));
    t.is(f.view.input_area.value, 'SZKIC_1 SZKIC_2');
    t.is(queuedMessages(f.rw)[0]?.text, 'Q');
    f.releaseSave();
    await tick();
    t.is(f.starts, 1);
    f.callbacks.shift()!();
    await tick();
    await new Promise(resolve => setTimeout(resolve, 150));
    await tick();
    t.is(f.starts, 2);
    f.callbacks.shift()!();
    await tick();
    t.is(f.rw.messages.filter(message => message.content === 'Q').length, 1);
    t.is(f.rw.messages.filter(message => typeof message.content === 'string' && message.content.includes('RESULT')).length, 1);
    t.is(f.view.input_area.value, 'SZKIC_1 SZKIC_2');
    t.deepEqual(f.errors, []);
});
