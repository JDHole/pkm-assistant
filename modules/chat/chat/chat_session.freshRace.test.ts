import test from 'ava';
import { AgentMemory } from '../../memory/index.js';
import { TokenTracker } from '../../../core/index.js';
import { RollingWindow } from './RollingWindow.js';
import { _startFreshSession } from './chat_session.js';
import { _closeActiveTab, _switchTab, _tabKey } from './chat_tabs.js';
import type { ChatTab } from './chatViewShape.js';

type Dynamic = any;

test('reset zachowuje właściciela przy przełączeniu podczas zapisu metadanych', async t => {
    const files: Record<string, string> = {};
    const folders = new Set<string>();
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    let suspend = false;
    const adapter = {
        async exists(path: string) { return path in files || folders.has(path); },
        async mkdir(path: string) { folders.add(path); },
        async read(path: string) { if (!(path in files)) throw new Error(`missing: ${path}`); return files[path]; },
        async write(path: string, content: string) {
            if (suspend && path === memoryA.paths.activeSessionMeta) { suspend = false; entered(); await resume; }
            files[path] = content;
        },
        async remove(path: string) { delete files[path]; },
        async list(path: string) { return { files: Object.keys(files).filter(p => p.startsWith(`${path}/`)), folders: [...folders].filter(p => p.startsWith(`${path}/`)) }; },
        async stat(path: string) { return path in files ? { mtime: 1 } : null; },
    };
    const memoryA = new AgentMemory({ adapter } as never, 'A');
    const memoryB = new AgentMemory({ adapter } as never, 'B');
    await memoryA.appendToActiveSession({ type: 'user_message', content: 'OLD A USER' });
    await memoryB.appendToActiveSession({ type: 'user_message', content: 'B USER' });
    const pathA = memoryA.activeSessionPath!;
    const pathB = memoryB.activeSessionPath!;
    const tabA: ChatTab = { agentName: 'A', sessionId: pathA, sessionPath: pathA, sessionEpoch: memoryA.sessionEpoch, isActive: true };
    const tabB: ChatTab = { agentName: 'B', sessionId: pathB, sessionPath: pathB, sessionEpoch: memoryB.sessionEpoch, isActive: false };
    const windowA = new RollingWindow();
    const windowB = new RollingWindow();
    await windowA.addMessage('user', 'OLD A USER');
    await windowB.addMessage('user', 'B USER');
    let active = 'A';
    const memories: Record<string, AgentMemory> = { A: memoryA, B: memoryB };
    const ctx: Dynamic = {
        chatTabs: [tabA], rollingWindow: windowA, tokenTracker: new TokenTracker(),
        _agentStates: new Map(), messages_container: { scrollTop: 0, children: [], addEventListener() {}, removeEventListener() {} }, is_generating: false,
        _streamCtxMap: new Map(), _preparingTurns: new Map(),
        plugin: { agentManager: { getActiveAgent: () => ({ name: active }), getActiveMemory: () => memories[active], getAgentMemory: (name: string) => memories[name], switchAgent: (name: string) => { active = name; } } },
        _createRollingWindow: () => new RollingWindow(), _getDefaultAutonomy: () => 'ask',
        set_generating() {}, _updateAutonomyButton() {}, updatePermissionsBadge() {}, renderSkillButtons() {},
        updateTokenCounter() {}, _updateTokenPanel() {}, render_messages() {}, add_welcome_message() {}, _getAgentRgb: () => '',
        async handleSaveSession() {},
    };
    ctx._startFreshSession = _startFreshSession.bind(ctx);
    ctx._agentStates.set(pathB, { rollingWindow: windowB, tokenTracker: new TokenTracker(), scrollTop: 0 });
    suspend = true;
    const resetting = _closeActiveTab.call(ctx);
    await blocked;
    ctx.chatTabs.push(tabB);
    await _switchTab.call(ctx, pathB);
    release();
    await resetting;
    t.is(ctx.rollingWindow, windowB);
    t.deepEqual(ctx.rollingWindow.messages.map((m: Dynamic) => m.content), ['B USER']);
    t.is(tabB.sessionPath, pathB);
    t.is(memoryB.activeSessionPath, pathB);
    t.is(tabA.sessionPath, undefined);
    await _switchTab.call(ctx, _tabKey(tabA));
    t.deepEqual(ctx.rollingWindow.messages.map((m: Dynamic) => m.content), []);
    t.is(memoryA.activeSessionPath, null);
});
