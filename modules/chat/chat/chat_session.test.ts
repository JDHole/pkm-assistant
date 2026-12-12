import { commitMessageEdit } from './messageEdit.js';
import test from 'ava';
import { RollingWindow } from './RollingWindow.js';
import { _restoreActiveSession, handleNewSession, handleLoadSession } from './chat_session.js';
import { SessionWriteConsent } from '../../../core/index.js';
import { SessionCloseModal } from '../SessionCloseModal.js';
import { applyPostArchiveAction } from '../slash-commands/save_session.js';
import { SubTaskRegistry, buildStripModel } from '../../sub-agents/index.js';
import { OpenSessionModal } from '../OpenSessionModal.js';
import { log } from '../../../core/utils/Logger.js';
import { formatSessionEvent, parseActiveSession } from '../../memory/activeSessionFormat.js';

/**
 * BUG C1 — restore po restarcie Obsidiana gubił `tool_call_id`/`tool_calls`.
 *
 * `_restoreActiveSession` czyta `AgentMemory.loadActiveSession()` (format v3,
 * `modules/memory/activeSessionFormat.ts` niesie już `toolCallId`/`toolCalls` na
 * `ActiveSessionMessage`), ale wołał `rollingWindow.addMessage(msg.role, msg.content)`
 * BEZ trzeciego argumentu — odrzucał te pola, mimo że czytnik je odzyskał. Kolejna tura
 * widziała `tool` message bez `tool_call_id` i `sanitizeToolTranscript`
 * (`modules/agent-loop`) kasował go jako sierotę (log
 * `drop orphan tool message (tool_call_id="undefined")`).
 *
 * `chat_session.ts` importuje `obsidian`, ale harness dostarcza atrapę dla AVA (patrz
 * `modules/chat/CLAUDE.md`, "Watchdog vs test bez ChatView" — ten plik pokazuje, że
 * przynajmniej `chat_session.ts` JEST importowalny; dokumentacja aktualizowana w tym samym
 * commicie).
 */

// TS-any: fake `this` (ChatViewLike) — test podaje tylko pola, których realnie dotyka
// `_restoreActiveSession`, nie cały kontrakt widoku.
type TestDynamic = any;

function buildFakeThis(parsedMessages: TestDynamic[], sessions?: TestDynamic[]): TestDynamic {
    const fakeAgent = { name: 'Jaskier' };
    const fakeSession = { path: 'sessions/active/Jaskier_2026-08-09.md', name: 'Jaskier_2026-08-09.md', mtime: 1 };
    const sessionList = sessions || [fakeSession];
    let identity: { path: string | null; epoch: string | null } = { path: null, epoch: null };
    const fakeAgentMemory = {
        listActiveSessions: async () => sessionList,
        loadActiveSession: async (session: TestDynamic) => ({
            messages: parsedMessages,
            metadata: session.epoch ? { epoch: session.epoch } : {},
            summary: null,
        }),
        get activeSessionPath() { return identity.path; },
        get sessionEpoch() { return identity.epoch; },
        setActiveSessionIdentity: (path: string | null, epoch: string | null) => { identity = { path, epoch }; },
        get identity() { return identity; },
        _persistActiveSession: async () => {},
    };
    const fakeAgentManager = {
        getAllAgents: () => [fakeAgent],
        getActiveAgent: () => fakeAgent,
        getAgentMemory: () => fakeAgentMemory,
        getActiveMemory: () => fakeAgentMemory,
        switchAgent: () => {},
    };
    return {
        plugin: { agentManager: fakeAgentManager },
        _createRollingWindow: () => new RollingWindow({ maxTokens: 100000, systemPrompt: 'sys' }),
        chatTabs: [],
        _agentStates: new Map(),
        currentAutonomy: 'edge',
        render_messages: async () => {},
        updateTokenCounter: () => {},
        _updateTokenPanel: () => {},
        _tabBarContainer: null,
    };
}

const realFragment = `## 2026-10-28T18:49:17.016Z — mcp call

**tool:**

sub_agent

**args:**

{"action": "message", "sub_id": "sub/worker#anon", "question_id": "question-anon", "text": "Kolor ok\\u0142adki to niebieski."}

**result:**

{
  "success": true,
  "message": "Answer delivered to sub-agent sub/worker#anon.",
  "sub_question_view": {
    "name": "worker",
    "question": "Jaki kolor ma mieć okładka?",
    "answer": "Kolor okładki to niebieski."
  }
}

**seq:**

23

## 2026-10-28T18:49:17.018Z — agent message

**model:**

gpt-5.6-terra-medium

**tokens:**

{
  "input": 2409,
  "output": 0
}

**tool_calls:**

[
  {
    "id": "call_anon",
    "type": "function",
    "function": {
      "name": "sub_agent",
      "arguments": "{\\"action\\": \\"message\\", \\"sub_id\\": \\"sub/worker#anon\\", \\"question_id\\": \\"question-anon\\", \\"text\\": \\"Kolor ok\\\\u0142adki to niebieski.\\"}"
    }
  }
]

**seq:**

24

## 2026-10-28T18:49:17.034Z — tool result

**result:**

{"success":true,"message":"Answer delivered to sub-agent sub/worker#anon.","sub_question_view":{"name":"worker","question":"Jaki kolor ma mieć okładka?","answer":"Kolor okładki to niebieski."}}

**tool_call_id:**

call_anon

**seq:**

25
`;

test.serial('rzeczywisty fragment: parser i restore bez audytowej sieroty', async t => {
    const parsed = parseActiveSession(realFragment);
    const warnings: unknown[] = [];
    const original = log.warn;
    log.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
        t.deepEqual(parsed.messages.map(m => m.seq), [24, 25]);
        const view = buildFakeThis(parsed.messages);
        await _restoreActiveSession.call(view);
        const rw: RollingWindow = view.rollingWindow;
        t.deepEqual(rw.messages.map(m => m.role), ['assistant', 'tool']);
        t.is(rw.messages[0].tool_calls?.[0]?.id, 'call_anon');
        t.is(rw.messages[1].tool_call_id, 'call_anon');
        t.is(rw.messages[1].content, '{"success":true,"message":"Answer delivered to sub-agent sub/worker#anon.","sub_question_view":{"name":"worker","question":"Jaki kolor ma mieć okładka?","answer":"Kolor okładki to niebieski."}}');
        for (let i = 0; i < 5; i++) rw.getMessagesForAPI();
        t.is(warnings.length, 0);
    } finally { log.warn = original; }
});

test.serial('restore legacy pomija sierotę i loguje raz', async t => {
    const view = buildFakeThis([{ role: 'user', content: 'pytanie' }, { role: 'assistant', content: 'odpowiedź' }, { role: 'tool', content: 'wynik' }]);
    const infos: string[] = [];
    const warnings: unknown[] = [];
    const info = log.info; const warn = log.warn;
    log.info = (_tag: string, message: string) => { infos.push(message); };
    log.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
        await _restoreActiveSession.call(view);
        const rw: RollingWindow = view.rollingWindow;
        t.deepEqual(rw.messages.map(m => m.role), ['user', 'assistant']);
        t.deepEqual(infos.filter(m => m.includes('incomplete tool entries')), ['Restore omitted 1 incomplete tool entries']);
        for (let i = 0; i < 5; i++) rw.getMessagesForAPI();
        t.is(warnings.length, 0);
    } finally { log.info = info; log.warn = warn; }
});

test.serial('fallback restore pomija niekompletny wynik', async t => {
    const view = buildFakeThis([{ role: 'user', content: 'tekst' }, { role: 'tool', content: 'sierota' }], []);
    view.plugin.agentManager.getActiveMemory().restoreActiveSession = async () => 'active/old.md';
    await _restoreActiveSession.call(view);
    const rw: RollingWindow = view.rollingWindow;
    t.deepEqual(rw.messages.map(m => [m.role, m.content]), [['user', 'tekst']]);
});

test.serial('kontynuowanie archiwum zachowuje tekst i pomija wynik bez id', async t => {
    const view = buildFakeThis([]);
    view.app = {};
    view.rollingWindow = view._createRollingWindow();
    view.chatTabs = [{ agentName: 'Jaskier', sessionId: 'tab', isActive: true }];
    view.handleSaveSession = async () => {};
    view.plugin.agentManager.getActiveMemory().loadSession = async () => ({ metadata: {}, messages: [
        { role: 'user', content: 'pytanie' }, { role: 'assistant', content: 'odpowiedź' }, { role: 'tool', content: 'wynik' },
    ] });
    const prompt = OpenSessionModal.prototype.prompt; const warn = log.warn;
    const warnings: unknown[] = [];
    OpenSessionModal.prototype.prompt = async () => 'continue';
    log.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
        await handleLoadSession.call(view, 'old.md');
        const rw: RollingWindow = view.rollingWindow;
        t.deepEqual(rw.messages.map(m => [m.role, m.content]), [['user', 'pytanie'], ['assistant', 'odpowiedź']]);
        for (let i = 0; i < 5; i++) rw.getMessagesForAPI();
        t.is(warnings.length, 0);
    } finally { OpenSessionModal.prototype.prompt = prompt; log.warn = warn; }
});

test('BUG C1: _restoreActiveSession forwards tool_call_id/tool_calls into RollingWindow', async t => {
    const parsedMessages = [
        { role: 'user', content: 'pokaż listę plików', seq: 1 },
        {
            role: 'assistant',
            content: '',
            seq: 2,
            toolCalls: [{ id: 'call_abc123', function: { name: 'list', arguments: '{"path":"."}' } }],
        },
        { role: 'tool', content: 'a.md\nb.md', seq: 3, toolCallId: 'call_abc123' },
    ];
    const fakeThis = buildFakeThis(parsedMessages);

    await _restoreActiveSession.call(fakeThis);

    const rw: RollingWindow = fakeThis.rollingWindow;
    t.truthy(rw, 'restore ustawił rollingWindow na fake this');

    const assistantMsg = rw.messages.find(m => m.role === 'assistant');
    const toolMsg = rw.messages.find(m => m.role === 'tool');
    t.is(assistantMsg?.tool_calls?.[0]?.id, 'call_abc123', 'assistant.tool_calls[0].id odtworzony');
    t.is(toolMsg?.tool_call_id, 'call_abc123', 'tool.tool_call_id odtworzony');

    // Skutek realny: sanitizer (wołany przez getMessagesForAPI) NIE kasuje wyniku narzędzia.
    const api = rw.getMessagesForAPI();
    t.true(
        api.some(m => m.role === 'tool' && m.tool_call_id === 'call_abc123'),
        'wynik narzędzia sprzed restartu przeżył sanityzację transkryptu po restore',
    );
});

test('_restoreActiveSession wiąże epoki zakładek i pamięci z aktywną sesją', async t => {
    const sessions = [
        { path: 'sessions/active/older.md', name: 'older.md', mtime: 1, epoch: '11111111111111111111111111111111' },
        { path: 'sessions/active/newer.md', name: 'newer.md', mtime: 2, epoch: '22222222222222222222222222222222' },
    ];
    const fakeThis = buildFakeThis([{ role: 'user', content: 'cześć', seq: 1 }], sessions);
    await _restoreActiveSession.call(fakeThis);

    t.deepEqual(fakeThis.chatTabs.map((tab: TestDynamic) => tab.sessionEpoch), [
        '22222222222222222222222222222222',
        '11111111111111111111111111111111',
    ]);
    t.deepEqual(fakeThis.plugin.agentManager.getActiveMemory().identity, {
        path: 'sessions/active/newer.md',
        epoch: '22222222222222222222222222222222',
    });
});

test('_restoreActiveSession restauruje wiadomości bez tool_call_id jak dotąd (brak regresji)', async t => {
    const parsedMessages = [
        { role: 'user', content: 'cześć', seq: 1 },
        { role: 'assistant', content: 'hej', seq: 2 },
    ];
    const fakeThis = buildFakeThis(parsedMessages);

    await _restoreActiveSession.call(fakeThis);

    const rw: RollingWindow = fakeThis.rollingWindow;
    t.deepEqual(rw.messages.map(m => ({ role: m.role, content: m.content })), [
        { role: 'user', content: 'cześć' },
        { role: 'assistant', content: 'hej' },
    ]);
    t.is(rw.messages[0].tool_call_id, undefined);
    t.is(rw.messages[1].tool_calls, undefined);
});

// ─── handleNewSession kasuje zgodę sesyjną DLA STAREJ ścieżki (per-recenzja: nazwa pliku sesji
// ma rozdzielczość minutową i po archiwizacji/odrzuceniu wraca do puli - bez czyszczenia stara
// zgoda "wracałaby" razem z reużytą nazwą) ───

function buildFakeThisForNewSession(activeSessionPath: string, sessionWriteConsent: SessionWriteConsent): TestDynamic {
    const fakeAgentMemory: { activeSessionPath: string | null; startNewSession: () => Promise<void> } = {
        activeSessionPath,
        startNewSession: async () => {},
    };
    // Realna `AgentMemory.startNewSession()` resetuje `activeSessionPath` (kolejna sesja
    // dostaje ścieżkę leniwie, przy pierwszym zapisie) - atrapa MUSI to odwzorować, inaczej
    // mutacja produkcyjnego kodu "czytaj ścieżkę PO startNewSession zamiast z wartości
    // złapanej PRZED" przechodziłaby cicho: atrapa zwracałaby tę samą, niezmienioną wartość
    // niezależnie od tego, kiedy kod po nią sięgnie.
    fakeAgentMemory.startNewSession = async () => {
        fakeAgentMemory.activeSessionPath = null;
    };
    return {
        is_generating: false,
        stop_generation: () => {},
        rollingWindow: { messages: [] as unknown[] },
        tokenTracker: { clear: () => {} },
        plugin: {
            agentManager: { getActiveMemory: () => fakeAgentMemory },
            mcpClient: { sessionWriteConsent },
        },
        _createRollingWindow: () => new RollingWindow({ maxTokens: 100000, systemPrompt: 'sys' }),
        render_messages: async () => {},
        add_welcome_message: () => {},
        updateTokenCounter: () => {},
        _updateTokenPanel: () => {},
        _resetTodoPanelState: () => {},
    };
}

test('handleNewSession: kasuje zgodę sesyjną DLA STAREJ ścieżki, inna sesja zostaje', async t => {
    const consent = new SessionWriteConsent();
    consent.grant('sessions/active/Jaskier_2026-09-22_10-00.md', 'Notatki/a.md');
    consent.grant('sessions/active/Inna_sesja.md', 'Notatki/b.md');

    const fakeThis = buildFakeThisForNewSession('sessions/active/Jaskier_2026-09-22_10-00.md', consent);
    await handleNewSession.call(fakeThis);

    t.false(
        consent.has('sessions/active/Jaskier_2026-09-22_10-00.md', 'Notatki/a.md'),
        'zgoda dla sesji, która WŁAŚNIE się kończy, ma zniknąć - inaczej wróci razem z reużytą nazwą pliku (rozdzielczość minutowa)',
    );
    t.true(
        consent.has('sessions/active/Inna_sesja.md', 'Notatki/b.md'),
        'zgoda dla INNEJ sesji (inny plik) ma zostać nietknięta',
    );
});

test('handleNewSession: brak aktywnej ścieżki sesji (świeża zakładka) - nic nie wybucha, konsola bez zgód nietknięta', async t => {
    const consent = new SessionWriteConsent();
    consent.grant('sessions/active/Inna_sesja.md', 'Notatki/b.md');

    const fakeThis = buildFakeThisForNewSession('', consent);
    await handleNewSession.call(fakeThis);

    t.true(consent.has('sessions/active/Inna_sesja.md', 'Notatki/b.md'));
});

// ─── handleNewSession: gałęzie ANULOWANIA i ARCHIWIZACJI (per-recenzja - dotychczasowe testy
// sprawdzały tylko `msgCount===0`, więc nigdy nie dotykały `SessionCloseModal`) ───
//
// `SessionCloseModal` jest tworzony i otwierany WEWNĄTRZ `handleNewSession` (import statyczny,
// nie wstrzykiwany przez `this`), więc jedyny sposób sterowania jego wyborem z zewnątrz to
// CHWILOWE podmienienie `prototype.prompt` - przywracane w `finally`. Oba testy `test.serial`,
// bo współdzielą TEN SAM prototyp klasy - równoległe uruchomienie nadpisałoby sobie nawzajem
// podmienioną metodę.

function buildFakeThisForModalBranch(activeSessionPath: string, sessionWriteConsent: SessionWriteConsent): TestDynamic {
    const fakeAgentMemory: { agentName: string; activeSessionPath: string | null; startNewSession: () => Promise<void> } = {
        agentName: 'Jaskier',
        activeSessionPath,
        startNewSession: async () => {},
    };
    fakeAgentMemory.startNewSession = async () => {
        fakeAgentMemory.activeSessionPath = null;
    };
    return {
        is_generating: false,
        stop_generation: () => {},
        // Niepuste okno - `msgCount > 0` otwiera SessionCloseModal (gałąź, której dotychczasowe
        // testy w ogóle nie dotykały).
        rollingWindow: { messages: [{ role: 'user', content: 'cześć' }] as unknown[] },
        tokenTracker: { clear: () => {} },
        app: {},
        handleSaveSession: async () => {},
        // The archive branch now delegates completion to the save flow. Keep these
        // focused consent/thread assertions, but execute its real completion helper.
        async consolidateSession(this: TestDynamic) {
            await applyPostArchiveAction(this, this.plugin, fakeAgentMemory as never,
                { cancelled: false, action: 'archive' } as never, fakeAgentMemory.activeSessionPath, true);
        },
        plugin: {
            agentManager: {
                getActiveAgent: () => ({ name: 'Jaskier', color: '' }),
                getActiveMemory: () => fakeAgentMemory,
            },
            mcpClient: { sessionWriteConsent },
        },
        _createRollingWindow: () => new RollingWindow({ maxTokens: 100000, systemPrompt: 'sys' }),
        render_messages: async () => {},
        add_welcome_message: () => {},
        updateTokenCounter: () => {},
        _updateTokenPanel: () => {},
        _resetTodoPanelState: () => {},
    };
}

function addIdleThread(registry: SubTaskRegistry, threadId: string, agentName: string, sessionPath: string) {
    const owner = { agentName, sessionPath, sessionEpoch: `${threadId}-epoch` };
    const thread = registry.createThread({ threadId, name: 'worker', owner, origin: owner, config: {} });
    registry.create({ id: `${threadId}-run`, name: 'worker', agentName, threadId });
    registry.endRun(threadId, { successful: true, transcript: [{ role: 'assistant', content: 'done' }] });
    return thread;
}

test.serial('handleNewSession archive/discard zamyka tylko wątki tej sesji', async t => {
    for (const choice of ['archive', 'discard'] as const) {
        const registry = new SubTaskRegistry();
        const closing = addIdleThread(registry, `closing-${choice}`, 'Jaskier', 'active/closing.md');
        const otherSession = addIdleThread(registry, `other-${choice}`, 'Jaskier', 'active/other.md');
        const otherAgent = addIdleThread(registry, `agent-${choice}`, 'Borys', 'active/closing.md');
        const consent = new SessionWriteConsent();
        const fakeThis = buildFakeThisForModalBranch('active/closing.md', consent);
        const tab = { agentName: 'Jaskier', isActive: true, sessionPath: 'active/closing.md' };
        fakeThis.chatTabs = [tab];
        fakeThis.plugin.agentManager.getActiveAgent = () => ({ name: tab.agentName });
        fakeThis.handleSaveSession = async () => { tab.agentName = 'Borys'; };
        fakeThis.plugin.subTaskRegistry = registry;
        const originalPrompt = SessionCloseModal.prototype.prompt;
        SessionCloseModal.prototype.prompt = async function () { return { choice }; };
        try {
            await handleNewSession.call(fakeThis);
        } finally {
            SessionCloseModal.prototype.prompt = originalPrompt;
        }
        t.is(closing.phase, 'closed', `${choice}: wątek kończonej sesji zamknięty`);
        t.is(otherSession.phase, 'idle', `${choice}: wątek innej sesji tego agenta pozostaje idle`);
        t.is(otherAgent.phase, 'idle', `${choice}: wątek innego agenta pozostaje idle`);
    }
});

test('handleNewSession zamyka biegnący wątek po endRun', async t => {
    const registry = new SubTaskRegistry();
    const owner = { agentName: 'Jaskier', sessionPath: 'active/running.md', sessionEpoch: 'run-epoch' };
    const running = registry.createThread({ threadId: 'running-session', name: 'worker', owner, origin: owner, config: {} });
    registry.create({ id: 'running-session-task', name: 'worker', agentName: owner.agentName, threadId: running.threadId });
    const fakeThis = buildFakeThisForNewSession(owner.sessionPath, new SessionWriteConsent());
    fakeThis.chatTabs = [{ agentName: owner.agentName, isActive: true, sessionPath: owner.sessionPath }];
    fakeThis.plugin.subTaskRegistry = registry;

    await handleNewSession.call(fakeThis);
    t.is(running.phase, 'running');
    t.true(running.closeAfterRun);
    registry.endRun(running.threadId, { successful: true });
    t.is(running.phase, 'closed');
});

test.serial('handleNewSession: ANULOWANIE w SessionCloseModal - zgoda dla BIEŻĄCEJ ścieżki ZOSTAJE', async t => {
    const consent = new SessionWriteConsent();
    consent.grant('sessions/active/Jaskier_biezaca.md', 'Notatki/a.md');

    const originalPrompt = SessionCloseModal.prototype.prompt;
    SessionCloseModal.prototype.prompt = async function () { return { choice: 'cancel' }; };
    try {
        const fakeThis = buildFakeThisForModalBranch('sessions/active/Jaskier_biezaca.md', consent);
        const thread = addIdleThread(
            fakeThis.plugin.subTaskRegistry = new SubTaskRegistry(),
            'cancelled-session-thread',
            'Jaskier',
            'sessions/active/Jaskier_biezaca.md',
        );
        await handleNewSession.call(fakeThis);
        t.is(thread.phase, 'idle', 'anulowanie zostawia wątek aktywnej sesji otwarty');
    } finally {
        SessionCloseModal.prototype.prompt = originalPrompt;
    }

    t.true(
        consent.has('sessions/active/Jaskier_biezaca.md', 'Notatki/a.md'),
        'Anulowanie w modalu ma zostawić bieżącą sesję (i jej zgodę) nietkniętą — handleNewSession kończy się WCZEŚNIEJ, przed czyszczeniem zgody i przed startNewSession',
    );
});

test.serial('handleNewSession: gałąź ARCHIVE - zgoda dla ZAKOŃCZONEJ sesji znika, inna zostaje', async t => {
    const consent = new SessionWriteConsent();
    consent.grant('sessions/active/Jaskier_archiwalna.md', 'Notatki/a.md');
    consent.grant('sessions/active/Inna_sesja.md', 'Notatki/b.md');

    const originalPrompt = SessionCloseModal.prototype.prompt;
    SessionCloseModal.prototype.prompt = async function () { return { choice: 'archive' }; };
    try {
        const fakeThis = buildFakeThisForModalBranch('sessions/active/Jaskier_archiwalna.md', consent);
        await handleNewSession.call(fakeThis);
    } finally {
        SessionCloseModal.prototype.prompt = originalPrompt;
    }

    t.false(
        consent.has('sessions/active/Jaskier_archiwalna.md', 'Notatki/a.md'),
        'gałąź archive - zgoda dla sesji, która WŁAŚNIE się zarchiwizowała, ma zniknąć (nie tylko msgCount===0 czyści zgodę)',
    );
    t.true(
        consent.has('sessions/active/Inna_sesja.md', 'Notatki/b.md'),
        'zgoda dla INNEJ sesji ma zostać nietknięta',
    );
});


test('_restoreActiveSession zachowuje terminalne pytanie i treść bez rejestru zadań', async t => {
    const file = formatSessionEvent('user_message', {
        content: 'Dorobek: dwa pliki', seq: 1,
        question: { text: 'Jaki zakres?', resolution: { kind: 'no-answer' } },
    }, '2026-10-28T12:00:00.000Z') + formatSessionEvent('user_message', {
        content: 'Inny wynik', seq: 2,
    }, '2026-10-28T12:00:01.000Z');
    const fakeThis = buildFakeThis(parseActiveSession(file).messages);
    fakeThis.plugin.subTaskRegistry = new SubTaskRegistry();
    await _restoreActiveSession.call(fakeThis);
    t.deepEqual(fakeThis.rollingWindow.messages.map((m: TestDynamic) => ({ content: m.content, question: m._subTaskResult?.question })), [
        { content: 'Dorobek: dwa pliki', question: { text: 'Jaki zakres?', resolution: { kind: 'no-answer' } } },
        { content: 'Inny wynik', question: undefined },
    ]);
    t.deepEqual(fakeThis.plugin.subTaskRegistry.list(), []);
});


for (const fallback of [false, true]) test(`P6 restore imports a history-only session silently (fallback=${fallback})`, async t => {
    const owner = { agentName: 'Jaskier', sessionPath: 'sessions/active/tree.md', sessionEpoch: 'a'.repeat(32) };
    const file = `---\nepoch: ${owner.sessionEpoch}\n---\n` + formatSessionEvent('sub_task_history', { sub_task_history: {
        version: 1, runId: 'parent', threadId: 'parent', name: 'Parent', owner, level: 1, state: 'running', createdAt: 10,
    } }, '2026-11-05T12:00:00Z') + formatSessionEvent('sub_task_history', { sub_task_history: {
        version: 1, runId: 'child', threadId: 'child', name: 'Child', owner, parentId: 'parent', level: 2, state: 'queued', createdAt: 11,
    } }, '2026-11-05T12:00:01Z');
    const view = buildFakeThis([], [{ path: owner.sessionPath, epoch: owner.sessionEpoch }]);
    const memory = view.plugin.agentManager.getActiveMemory();
    memory.loadActiveSession = async () => parseActiveSession(file);
    if (fallback) { memory.listActiveSessions = async () => []; memory.restoreActiveSession = async () => owner.sessionPath; }
    const registry = new SubTaskRegistry();
    view.plugin.subTaskRegistry = registry;
    let visible: Array<[string, string | undefined, number | undefined]> = [];
    view._renderSubTaskStrip = () => { visible = buildStripModel({ tasks: registry.list(), threads: registry.listThreads(owner), ...owner })
        .map(row => [row.id, row.parentId, row.level]); };
    const events: string[] = [];
    registry.events.on('task:created', () => events.push('created'));
    registry.events.on('task:finished', () => events.push('finished'));
    await _restoreActiveSession.call(view);
    await _restoreActiveSession.call(view);
    t.deepEqual(registry.list().map(task => [task.id, task.parentId, task.status, task.interruptedByRestart]), [
        ['parent', undefined, 'aborted', true], ['child', 'parent', 'aborted', true],
    ]);
    t.deepEqual([view.chatTabs.length, view.rollingWindow.messages.length, events], [1, 0, []]);
    t.deepEqual(visible, [['parent', undefined, 1], ['child', 'parent', 2]]);
    t.deepEqual(memory.identity, { path: 'sessions/active/tree.md', epoch: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    registry.dispose();
});

test('P1: zapis i restore przenosi tylko jawne źródło tekstu użytkownika do projekcji', async t => {
    const disk = [
        formatSessionEvent('user_message', { content: 'Pytanie + PDF', parent_conversation_text: { text: '  Pytanie\n**content:**\nMoje  ' } }, '2026-11-05T00:00:00Z'),
        formatSessionEvent('user_message', { content: 'Sam załącznik', parent_conversation_text: { text: '' } }, '2026-11-05T00:00:01Z'),
        formatSessionEvent('user_message', { content: 'Legacy PDF' }, '2026-11-05T00:00:02Z'),
        formatSessionEvent('user_message', { content: 'Zepsute źródło', parent_conversation_text: { text: 42 } }, '2026-11-05T00:00:03Z'),
        formatSessionEvent('agent_message', { content: 'Odpowiedź' }, '2026-11-05T00:00:04Z'),
    ].join('\n');
    const view = buildFakeThis(parseActiveSession(disk).messages);
    await _restoreActiveSession.call(view);
    t.deepEqual(view.rollingWindow.parentConversation.snapshot(), { messages: [
        { sequence: 1, role: 'user', text: '  Pytanie\n**content:**\nMoje  ' },
        { sequence: 2, role: 'assistant', text: 'Odpowiedź' },
    ], summary: '', keptMessages: 2, summarizedMessages: 0, omittedMessages: 2, truncated: true });
    t.deepEqual(view.rollingWindow.getMessagesForAPI(), [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Pytanie + PDF' },
        { role: 'user', content: 'Sam załącznik' },
        { role: 'user', content: 'Legacy PDF' },
        { role: 'user', content: 'Zepsute źródło' },
        { role: 'assistant', content: 'Odpowiedź' },
    ]);
});


// Full storage round-trip: the append-only log must not resurrect a removed branch.
import { handleSaveSession } from './chat_session.js';
import { _chatExecuteToolCall } from './chat_streaming.js';
import type { ExecuteToolCallOptions } from '../../tools/index.js';
import { AgentMemory } from '../../memory/index.js';
import { startEditMessage, addMessageActions } from './chat_messages.js';

for (const operation of ['edit', 'delete'] as const) for (const storage of ['current', 'legacy', 'fallback', 'compressed'] as const) {
    test.serial(`F5-1: ${operation} → pytanie → zapis → restore → delegacja (${storage})`, async t => {
        const files = new Map<string, string>();
        const memory = new AgentMemory({ adapter: {
            exists: async path => files.has(path), read: async path => { if (!files.has(path)) throw new Error('missing'); return files.get(path)!; },
            write: async (path, text) => { files.set(path, text); }, mkdir: async () => {}, list: async () => ({ files: [] }),
        } }, 'Mira');
        const path = memory.paths.sessionsActive + '/branch.md';
        files.set(path, '---\nepoch: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n---\n');
        memory.setActiveSessionIdentity(path, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
        let rw = new RollingWindow({ summarizer: { triggerThreshold: 0.9, summarize: async () => 'Skrót modelu' } });
        await rw.addMessage('user', 'Zostaje', { parentConversationText: 'Zostaje' });
        await rw.addMessage('user', 'USUNIĘTY SEKRET', { parentConversationText: 'USUNIĘTY SEKRET' });
        for (let i = 0; i < 9; i++) await rw.addMessage('assistant', 'Dalsza odpowiedź');
        await memory.saveSession(rw.messages);
        const view = buildFakeThis([], [{ path, epoch: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }]);
        view.plugin.agentManager.getActiveAgent = () => ({ name: 'Mira' });
        view.plugin.agentManager.getAllAgents = () => [{ name: 'Mira' }];
        view.plugin.agentManager.getActiveMemory = () => memory;
        view.plugin.agentManager.getAgentMemory = () => memory;
        memory.listActiveSessions = async () => [{ path, name: 'branch.md', agent: 'Mira', created: '', mtime: 1, size: 0, label: 'Mira' }];
        if (storage === 'legacy') {
            files.set(path, '---\nepoch: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n---\n' + formatSessionEvent('user_message', { content: 'Zostaje', parent_conversation_text: { text: 'Zostaje' } }, '2026-11-05T00:00:00Z')
                + formatSessionEvent('user_message', { content: 'USUNIĘTY SEKRET', parent_conversation_text: { text: 'USUNIĘTY SEKRET' } }, '2026-11-05T00:00:01Z')
                + Array<string>(9).fill('\n## Assistant\n\nDalsza odpowiedź\n').join('').trimEnd());
            await _restoreActiveSession.call(view);
            rw = view.rollingWindow;
        }
        if (storage === 'fallback') {
            memory.listActiveSessions = async () => [];
            memory.restoreActiveSession = async () => path;
        }
        view.rollingWindow = rw;
        view.input_area = { value: '', focus() {} };
        if (operation === 'edit') startEditMessage.call(view, 1, 'USUNIĘTY SEKRET');
        else {
            const buttons = createDiv();
            addMessageActions.call(view, buttons, 'USUNIĘTY SEKRET', 'user', 1);
            (buttons.children[1] as HTMLButtonElement).onclick!({ stopPropagation() {} } as MouseEvent);
        }
        if (operation === 'edit') commitMessageEdit(rw);
        await rw.addMessage('user', 'Bezpieczne pytanie', { parentConversationText: 'Bezpieczne pytanie' });
        if (storage === 'compressed') await rw.performSummarization(true);
        await handleSaveSession.call(view);
        await _restoreActiveSession.call(view);
        let delegated: ExecuteToolCallOptions | undefined;
        view.plugin.mcpClient = { executeToolCall: async (_call: unknown, _agent: string, options: ExecuteToolCallOptions) => { delegated = options; return { success: true }; } };
        await _chatExecuteToolCall.call(view, { parentConversation: view.rollingWindow.parentConversation,
            origin: { agentName: 'Mira', sessionPath: path, sessionEpoch: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, turnId: 1,
            chatModel: { providerId: 'openai' }, agentName: 'Mira', rawResults: new Map(),
        } as never, { id: 'd', name: 'delegate', arguments: '{}' }, { resultBudgetChars: 0, shouldAbort: () => false, assistantText: 'Deleguję' });
        const snapshot = delegated!.parentConversation!.snapshot;
        t.deepEqual(snapshot.messages.map((m: { text: string }) => m.text), operation === 'edit'
            ? ['Zostaje', 'Bezpieczne pytanie', 'Deleguję']
            : [...Array<string>(6).fill('Dalsza odpowiedź'), 'Bezpieczne pytanie', 'Deleguję']);
        t.is(snapshot.summary, operation === 'edit' ? '' : '[1 user] Zostaje\n[2 assistant] Dalsza odpowiedź\n[3 assistant] Dalsza odpowiedź\n[4 assistant] Dalsza odpowiedź');
        t.false(JSON.stringify(snapshot).includes('USUNIĘTY SEKRET'));
        await handleSaveSession.call(view);
        await _restoreActiveSession.call(view);
        t.false(JSON.stringify(view.rollingWindow.parentConversation.snapshot()).includes('USUNIĘTY SEKRET'));
    });
}

for (const fallback of [false, true]) test(`epoch survives a fresh reader and restore (fallback=${fallback})`, async t => {
    const files = new Map<string, string>();
    const adapter = {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => { if (!files.has(path)) throw new Error('ENOENT'); return files.get(path)!; },
        write: async (path: string, text: string) => { files.set(path, text); },
        append: async (path: string, text: string) => { files.set(path, files.get(path)! + text); },
        mkdir: async () => {}, list: async () => ({ files: [] }), stat: async () => ({ mtime: 1 }),
    };
    const memory = new AgentMemory({ adapter }, 'Jaskier');
    const path = memory.paths.sessionsActive + '/legacy.md';
    files.set(path, '---\nagent: Jaskier\n---\n\n## User\n\nHistoria\n\n## Assistant\n\nOdpowiedź\n');
    memory.setActiveSessionIdentity(path, null);
    memory._newSessionEpoch = () => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    await memory.stateManager.addActiveSession('legacy.md');
    await memory.ensureActiveSessionEpoch(path, () => true);
    const fresh = new AgentMemory({ adapter: { ...adapter } }, 'Jaskier');
    if (fallback) fresh.listActiveSessions = async () => [];
    const view = buildFakeThis([]);
    view.plugin.agentManager.getAgentMemory = () => fresh;
    view.plugin.agentManager.getActiveMemory = () => fresh;
    await _restoreActiveSession.call(view);
    t.deepEqual([fresh.activeSessionPath, fresh.sessionEpoch, view.chatTabs[0].sessionEpoch],
        [path, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
    t.deepEqual(view.rollingWindow.messages.map((m: { role: string; content: unknown }) => ({ role: m.role, content: m.content })),
        [{ role: 'user', content: 'Historia' }, { role: 'assistant', content: 'Odpowiedź' }]);
});
