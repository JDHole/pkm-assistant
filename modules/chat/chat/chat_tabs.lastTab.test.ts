import test from 'ava';
import { appendToActiveSession, handleSaveSession, _startFreshSession } from './chat_session.js';
import { _closeActiveTab, _switchTab } from './chat_tabs.js';
import { send_message, stop_generation, _isTurnActiveTab, _releaseStreamCtx, _finalizeTurn } from './chat_streaming.js';
import { AgentMemory } from '../../memory/index.js';
import { RollingWindow } from './RollingWindow.js';
import { SessionCloseModal } from '../SessionCloseModal.js';
type Dynamic = any;

async function fixture() {
    (document as Dynamic).hasFocus = () => true;
    const events: Dynamic[] = [];
    const handlers: Dynamic[] = [];
    const stops = [0, 0];
    const agent = { name: 'Owner', emoji: 'O' };
    const memory: Dynamic = {
        activeSessionPath: 'a.md', sessionEpoch: null,
        listActiveSessions: async () => [{ path: 'a.md', name: 'a', mtime: 2 }, { path: 'b.md', name: 'b', mtime: 1 }],
        loadActiveSession: async (session: Dynamic) => ({ metadata: {}, messages: [{ role: 'user', content: `old ${session.name}` }] }),
        setActiveSessionIdentity(path: string) { this.activeSessionPath = path; },
        async _persistActiveSession() {},
        async appendSessionEvent(path: string, event: Dynamic) { events.push({ path, event }); },
    };
    const models = [0, 1].map(i => ({ modelKey: 'fake', stream(_payload: unknown, h: Dynamic) { handlers[i] = h; }, stopStream() { stops[i]++; } }));
    const modelOptions: Dynamic[] = [];
    const ctx: Dynamic = {
        leaf: { id: 'same-agent-test' }, input_area: { value: '' }, inputHistory: [], chatTabs: [],
        _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(),
        plugin: { agentManager: { getAllAgents: () => [agent], getActiveAgent: () => agent, getAgentMemory: () => memory, switchAgent() {}, getActiveSystemPromptWithMemory: async () => 'system' }, showCrystalNotice() {} },
        env: { settings: { pkmAssistant: { enableOczko: false, enableAutoSummarization: false, limits: { chat_stream_stall_timeout_ms: 0 } } } },
        messages_container: { scrollTop: 0 }, is_generating: false,
        _createRollingWindow: () => new RollingWindow(), set_generating(v: boolean) { this.is_generating = v; },
        _getDefaultAutonomy: () => 'ask', _getAgentRgb: () => '', _updateAutonomyButton() {}, updatePermissionsBadge() {}, renderSkillButtons() {},
        updateTokenCounter() {}, _updateTokenPanel() {}, render_messages() {}, add_welcome_message() {},
        resetInputArea() { this.input_area.value = ''; },
        async _resolveMentions(text: string) { return { displayText: text, contextText: '' }; },
        async append_message(role: 'user', content: string) { await this.rollingWindow.addMessage(role, content); },
        async appendToActiveSession() {}, showTypingIndicator() {}, hideTypingIndicator() {},
        get_chat_model: (options: Dynamic) => { modelOptions.push(options.skipCache); return options.skipCache ? models[1] : models[0]; }, _chatResolveTools: () => [],
        _chatOnIterationStart() {}, _chatOnToolCallsParsed() {}, _chatOnToolResults() {}, _chatBeforeContinue() {}, _chatOnUsage() {}, _chatOnBackstop() {},
        handle_chunk(resp: Dynamic) { this.painted.push(resp.choices[0].delta.content); }, painted: [],
        handle_error(error: unknown) { throw error; }, _clearQueuedDrainTimer() {}, _hideQueuedIndicator() {}, _resetPaintTargets() {}, _scheduleConnectorRedraw() {}, scrollToFinalMessage() {},
    };
    ctx._isTurnActiveTab = _isTurnActiveTab.bind(ctx);
    ctx._releaseStreamCtx = _releaseStreamCtx.bind(ctx);
    ctx._finalizeTurn = _finalizeTurn.bind(ctx);
    ctx._switchTab = _switchTab.bind(ctx);
    ctx.stop_generation = stop_generation.bind(ctx);
    ctx.handleSaveSession = async () => {};
    ctx._startFreshSession = _startFreshSession.bind(ctx);
    return { ctx, events, handlers, modelOptions, stops, memory };
}

async function waitFor(predicate: () => boolean) {
    for (let i = 0; i < 200 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    if (!predicate()) throw new Error('Model did not start');
}

for (const running of [false, true]) {
    test.serial(`ostatnia zakładka zaczyna nową sesję, tura w toku: ${running}`, async t => {
        const f = await fixture();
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
        f.ctx.plugin.agentManager.getActiveMemory = () => memory;
        f.ctx.plugin.agentManager.getAgentMemory = () => memory;
        f.ctx.chatTabs = [{ agentName: 'Owner', sessionId: oldPath, sessionPath: oldPath, sessionEpoch: memory.sessionEpoch, isActive: true }];
        f.ctx.rollingWindow = new RollingWindow();
        await f.ctx.rollingWindow.addMessage('user', 'Stara rozmowa');
        f.ctx.tokenTracker = { clear() {}, record() {} };
        f.ctx.appendToActiveSession = appendToActiveSession.bind(f.ctx);
        f.ctx.handleSaveSession = handleSaveSession.bind(f.ctx);
        let oldRun: Promise<void> | undefined;
        if (running) {
            f.ctx.input_area.value = 'Stare pytanie';
            oldRun = send_message.call(f.ctx);
            await waitFor(() => !!f.handlers[0]);
        }
        const oldTurn = running ? f.ctx._streamCtxMap.get(oldPath) : undefined;
        const oldTurnHandler = f.handlers[0];
        const originalPrompt = SessionCloseModal.prototype.prompt;
        let modalCount = 0;
        SessionCloseModal.prototype.prompt = async () => { modalCount++; return { choice: 'cancel' }; };
        try {
            await _closeActiveTab.call(f.ctx);
            if (running) {
                t.is(oldTurn.abort.signal.aborted, true);
                f.handlers[0].done({ choices: [{ message: { content: 'Spóźniony wynik' } }] });
                await oldRun;
            }
            f.ctx.input_area.value = 'Nowa wiadomość';
            const newRun = send_message.call(f.ctx);
            await waitFor(() => !!f.handlers[0] && (!running || f.handlers[0] !== oldTurnHandler));
            f.ctx._lastPaintedContent = 'Nowa odpowiedź';
            f.handlers[0].done({ choices: [{ message: { content: 'Nowa odpowiedź' } }] });
            await newRun;
            const newPath = memory.activeSessionPath!;
            t.not(newPath, oldPath);
            t.is((await adapter.read(newPath)).includes('Nowa wiadomość'), true);
            t.is((await adapter.read(oldPath)).includes('Stara rozmowa'), true);
            t.is((await adapter.read(newPath)).includes('Spóźniony wynik'), false);
            t.is(modalCount, 0);
        } finally {
            SessionCloseModal.prototype.prompt = originalPrompt;
        }
    });
}

