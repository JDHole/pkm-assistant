import test from 'ava';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import {
    resolveOwnerAgentName,
    resolveOwnerAgent,
    resolveOwnerMemory,
    saveMemoryCandidatesFor,
    buildOwnerWindowOptions,
    freezeTurnOwner,
    ensureTurnSessionEpoch,
    isOwnerTabActive,
} from './turnOwner.js';
import { _switchTab } from './chat_tabs.js';
import { _createRollingWindow } from './chat_session.js';
import { AgentMemory } from '../../memory/index.js';
import { RollingWindow } from './RollingWindow.js';

// TS-any: atrapy runtime'u (AgentManager/AgentMemory/ChatView).
type Runtime = any;

/**
 * Atrapa AgentManagera z dwoma agentami: A (właściciel tury) i B (przełączony pod spodem).
 *
 * @param opts.pendingRescue - opcjonalna atrapa `writePendingRescue` na pamięci.
 *   `'ok'` = poczekalnia działa (kandydat ląduje w `pending`, NIE w `written`). `'throw'` = symuluje
 *   padniętą poczekalnię (fail-soft ma wtedy spaść na `writeBrainNote`). Bez opcji (stare testy)
 *   `writePendingRescue` W OGÓLE nie istnieje na atrapie.
 */
function makeManager(opts: { pendingRescue?: 'ok' | 'throw' } = {}) {
    const brains: Record<string, string> = { A: 'BRAIN-A', B: 'BRAIN-B' };
    const written: Array<{ agent: string; candidate: Runtime }> = [];
    const pending: Array<{ agent: string; candidate: Runtime }> = [];
    const rebuilt: string[] = [];
    const memories: Record<string, Runtime> = {};
    for (const name of ['A', 'B']) {
        const mem: Runtime = {
            agentName: name,
            getBrain: async () => brains[name],
            writeBrainNote: async (candidate: Runtime) => {
                written.push({ agent: name, candidate });
                return { path: `.pkm-assistant/agents/${name.toLowerCase()}/memory/brain/${candidate.name}.md` };
            },
            rebuildBrainIndex: async () => { rebuilt.push(name); },
        };
        if (opts.pendingRescue === 'ok') {
            mem.writePendingRescue = async (candidate: Runtime) => {
                pending.push({ agent: name, candidate });
                return { path: `.pkm-assistant/agents/${name.toLowerCase()}/memory/brain/pending_rescue/${candidate.name}.md` };
            };
        } else if (opts.pendingRescue === 'throw') {
            mem.writePendingRescue = async () => { throw new Error('poczekalnia padła (test)'); };
        }
        memories[name] = mem;
    }
    const agents: Record<string, Runtime> = {
        A: { name: 'A', models: { researcher: 'model-A' } },
        B: { name: 'B', models: { researcher: 'model-B' } },
    };
    const state = { active: 'B' };
    return {
        state, written, pending, rebuilt, agents, memories,
        manager: {
            getAgent: (name: string) => agents[name],
            getActiveAgent: () => agents[state.active],
            getAgentMemory: (name: string) => memories[name] || null,
            getActiveMemory: () => memories[state.active] || null,
        },
    };
}

/**
 * Atrapa ChatView — tylko to, czego dotykają providery okna.
 * @param opts.chatTabs - opcjonalny model zakładek dla `isOwnerTabActive`.
 *   Domyślnie brak — `isOwnerTabActive` wtedy fail-open (maluje, jak dawniej).
 */
function makeView(manager: Runtime, opts: { chatTabs?: Runtime[] } = {}) {
    const seen: Runtime = { minionAgents: [], emergencyOwners: [], savedNotes: [], tokenPanelUpdates: 0 };
    return {
        seen,
        view: {
            plugin: { agentManager: manager },
            env: { settings: {} },
            chatTabs: opts.chatTabs,
            _getMinionModel: (agent: Runtime) => { seen.minionAgents.push(agent?.name ?? null); return { modelKey: `minion-${agent?.name}` }; },
            get_chat_model: () => ({ modelKey: 'GLOBAL-FALLBACK' }),
            _buildEmergencyTaskContext: (owner: string) => { seen.emergencyOwners.push(owner); return ''; },
            _renderMemorySavedNote: (n: number) => { seen.savedNotes.push(n); },
            _updateTokenPanel: () => { seen.tokenPanelUpdates++; },
        },
    };
}

// ── nazwa właściciela ──

test('resolveOwnerAgentName: jawna nazwa wygrywa z globalnym aktywnym', t => {
    const { manager } = makeManager();
    t.is(resolveOwnerAgentName(manager, 'A'), 'A');
    t.is(resolveOwnerAgentName(manager, '   '), 'B', 'pusta nazwa = zakładanie okna na aktywnym');
    t.is(resolveOwnerAgentName(manager, null), 'B');
});

// ── Rdzeń: brak zjazdu na globalne lustro ──

test('resolveOwnerMemory: znana nazwa NIE spada na getActiveMemory', t => {
    const { manager, state } = makeManager();
    state.active = 'B';
    t.is(resolveOwnerMemory(manager, 'A')?.agentName, 'A');
    // Agent bez wpisu w agentMemories → odmowa, a nie cudzy katalog.
    t.is(resolveOwnerMemory(manager, 'Nieznany'), null);
    t.is(resolveOwnerMemory(manager, null)?.agentName, 'B', 'brak nazwy = stare zachowanie');
});

test('freezeTurnOwner po rzeczywistym przełączeniu zakładki bierze epokę nowej sesji', async t => {
    const memory = new AgentMemory({ adapter: { write: async () => {} } } as never, 'A');
    memory.setActiveSessionIdentity('sessions/old.md', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const agent = { name: 'A' };
    const tabs: Array<{ agentName: string; sessionId: string; sessionPath: string; sessionEpoch: string | null; isActive: boolean }> = [
        { agentName: 'A', sessionId: 'old', sessionPath: 'sessions/old.md', sessionEpoch: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', isActive: true },
        { agentName: 'A', sessionId: 'new', sessionPath: 'sessions/new.md', sessionEpoch: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', isActive: false },
        { agentName: 'A', sessionId: 'legacy', sessionPath: 'sessions/legacy.md', sessionEpoch: null, isActive: false },
    ];
    const view: Runtime = {
        plugin: { agentManager: {
            getActiveAgent: () => agent, getAgentMemory: () => memory, switchAgent: () => {},
        } },
        chatTabs: tabs, _agentStates: new Map(), rollingWindow: new RollingWindow(), tokenTracker: {},
        currentAutonomy: 'edge', is_generating: false,
        _getDefaultAutonomy: () => 'edge', _createRollingWindow: () => new RollingWindow(),
        set_generating: () => {},
        updateTokenCounter: () => {}, _updateTokenPanel: () => {},
        _getAgentRgb: () => '0, 0, 0', render_messages: async () => {}, add_welcome_message: () => {},
    };
    t.is(freezeTurnOwner(view).sessionEpoch, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    await _switchTab.call(view, 'new');
    t.is(freezeTurnOwner(view).sessionPath, 'sessions/new.md');
    t.is(freezeTurnOwner(view).sessionEpoch, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    t.is(memory.sessionEpoch, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');

    await _switchTab.call(view, 'legacy');
    t.is(freezeTurnOwner(view).sessionPath, 'sessions/legacy.md');
    t.is(freezeTurnOwner(view).sessionEpoch, null);
    t.is(memory.sessionEpoch, null);
});

test('resolveOwnerAgent: znana nazwa NIE spada na getActiveAgent', t => {
    const { manager, state } = makeManager();
    state.active = 'B';
    t.is(resolveOwnerAgent(manager, 'A')?.name, 'A');
    t.is(resolveOwnerAgent(manager, 'Nieznany'), null);
});

test('kompresja okna agenta A czyta brain.md agenta A, choć aktywny jest B', async t => {
    const { manager, state } = makeManager();
    const { view } = makeView(manager);
    const opts = buildOwnerWindowOptions(view, 'A');
    state.active = 'B'; // user przełączył zakładkę w trakcie tury
    t.is(await opts.memoryIndexProvider(), 'BRAIN-A');
});

test('kompresja okna agenta A jedzie modelem agenta A, choć aktywny jest B', t => {
    const { manager, state } = makeManager();
    const { view, seen } = makeView(manager);
    const opts = buildOwnerWindowOptions(view, 'A');
    state.active = 'B';
    t.is(opts.modelProvider()?.modelKey, 'minion-A');
    t.deepEqual(seen.minionAgents, ['A']);
});

test('kontekst awaryjny kompresji pyta o sesję WŁAŚCICIELA okna', t => {
    const { manager, state } = makeManager();
    const { view, seen } = makeView(manager);
    const opts = buildOwnerWindowOptions(view, 'A');
    state.active = 'B';
    opts.emergencyContextProvider();
    t.deepEqual(seen.emergencyOwners, ['A']);
});

// ── ratunek pamięci (065) ──

test('trwałe notatki brain/ z kompresji okna A lądują u A, pamięć B nietknięta', async t => {
    const { manager, state, written, rebuilt } = makeManager();
    const { view } = makeView(manager);
    const opts = buildOwnerWindowOptions(view, 'A');
    state.active = 'B';

    await opts.onMemoryCandidates([{ name: 'sekret-projektu', type: 'project_context', content: 'TAJNE-A' }]);

    t.deepEqual(written.map(w => w.agent), ['A']);
    t.deepEqual(rebuilt, ['A']);
});

test('wyłącznik memory_rescue czytany z agenta-WŁAŚCICIELA, nie z aktywnego', async t => {
    const { manager, agents, state, written } = makeManager();
    agents.A.memory_rescue = false;
    state.active = 'B';

    const saved = await saveMemoryCandidatesFor(manager, 'A', [{ name: 'x', content: 'y' }]);

    t.is(saved, 0, 'A ma ratunek pamięci wyłączony — nic nie zapisujemy');
    t.deepEqual(written, []);
});

// ── Callbacki okna malują TYLKO do zakładki WŁAŚCICIELA ────────────────
//
// `messages_container` jest JEDEN na cały widok. Kompresja end-of-turn LECI
// bezwarunkowo także dla zakładki w tle — to zasada o DANYCH (transkrypt, sesja), nie o DOM-ie.
// Bez tej bramki blok „skompresowano"/nota ratunku pamięci agenta A malowałyby się fizycznie
// w rozmowie agenta B, którą user akurat czyta.

test('isOwnerTabActive: true gdy zakładka właściciela jest na wierzchu, false gdy inna', t => {
    const view = { chatTabs: [{ agentName: 'A', isActive: true }, { agentName: 'B', isActive: false }] };
    t.true(isOwnerTabActive(view, 'A'));
    t.false(isOwnerTabActive(view, 'B'));
});

test('isOwnerTabActive: fail-open (true) gdy widok nie zna modelu zakładek', t => {
    t.true(isOwnerTabActive({}, 'A'), 'atrapa bez chatTabs — nic do wygaszenia, maluj jak dawniej');
    t.true(isOwnerTabActive({ chatTabs: [] }, 'A'));
});

test('onMemoryCandidates NIE maluje noty do cudzej zakładki', async t => {
    const { manager } = makeManager();
    const { view, seen } = makeView(manager, {
        chatTabs: [
            { agentName: 'A', isActive: false },
            { agentName: 'B', isActive: true }, // user czyta B, gdy kompresja kończy okno A w tle
        ],
    });
    const opts = buildOwnerWindowOptions(view, 'A');

    await opts.onMemoryCandidates([{ name: 'sekret-projektu', type: 'project_context', content: 'TAJNE-A' }]);

    t.deepEqual(seen.savedNotes, [], 'nota "N kandydatów czeka" nie ma prawa wylądować w rozmowie B');
    t.is(seen.tokenPanelUpdates, 0, 'panel tokenów zakładki B nie jest odświeżany danymi okna A');
});

test('onMemoryCandidates maluje notę, gdy zakładka właściciela jest aktywna', async t => {
    const { manager } = makeManager();
    const { view, seen } = makeView(manager, { chatTabs: [{ agentName: 'A', isActive: true }] });
    const opts = buildOwnerWindowOptions(view, 'A');

    await opts.onMemoryCandidates([{ name: 'x', type: 'project_context', content: 'y' }]);

    t.deepEqual(seen.savedNotes, [1]);
    t.is(seen.tokenPanelUpdates, 1);
});

test('callbacki RollingWindow rozróżniają rozmowy tego samego agenta i przeżywają zmianę klucza', async t => {
    const { manager, written } = makeManager();
    const { view, seen } = makeView(manager, { chatTabs: [
        { agentName: 'A', sessionPath: 'a.md', isActive: false },
        { agentName: 'A', sessionPath: 'b.md', isActive: true },
    ] });
    const receiver: Runtime = view;
    const rendered: string[] = [];
    receiver._renderCompressionBlock = (summary: string) => { rendered.push(`summary:${summary}`); };
    receiver._renderTrimBlock = (info: { trimmed: number }) => { rendered.push(`trim:${info.trimmed}`); };
    const a = _createRollingWindow.call(receiver, 'A');
    const b = _createRollingWindow.call(receiver, 'A');
    receiver.rollingWindow = b;
    const trimInfo = { trimmed: 1, details: [], savedChars: 20, tokensBefore: 30, tokensAfterTrim: 10, totalTrimmed: 1 };

    a.onSummarized!('A w tle', 1, 2, false);
    a.onToolsTrimmed!(trimInfo);
    await a.onMemoryCandidates!([{ name: 'background', type: 'project_context', content: 'fakt A',
        description: 'Fakt z rozmowy A', why: 'Kontekst projektu', how_to_apply: 'Przy dalszej pracy' }]);
    t.deepEqual({ rendered, notes: seen.savedNotes, panels: seen.tokenPanelUpdates },
        { rendered: [], notes: [], panels: 0 });
    t.deepEqual(written.map(entry => entry.agent), ['A'], 'zapis pamięci okna w tle nadal dochodzi');

    receiver.chatTabs[0].isActive = true;
    receiver.chatTabs[0].sessionPath = 'a-now.md';
    receiver.chatTabs[0].sessionId = 'new-key';
    receiver.chatTabs[1].isActive = false;
    receiver.rollingWindow = a;
    a.onSummarized!('A na wierzchu', 2, 2, false);
    a.onToolsTrimmed!(trimInfo);
    await a.onMemoryCandidates!([{ name: 'foreground', type: 'project_context', content: 'drugi fakt A',
        description: 'Drugi fakt z rozmowy A', why: 'Kontekst projektu', how_to_apply: 'Przy dalszej pracy' }]);
    t.deepEqual({ rendered, notes: seen.savedNotes, panels: seen.tokenPanelUpdates },
        { rendered: ['summary:A na wierzchu', 'trim:1'], notes: [1], panels: 3 });
});

test('brak pamięci dla nazwanego właściciela = zero zapisów (fail-closed)', async t => {
    const { manager, written } = makeManager();
    const saved = await saveMemoryCandidatesFor(manager, 'Nieznany', [{ name: 'x', content: 'y' }]);
    t.is(saved, 0);
    t.deepEqual(written, [], 'kandydat NIE MOŻE wylądować w katalogu aktywnego agenta');
});

// ── Poczekalnia zamiast zapisu wprost do brain/ ──

test('kandydat idzie do poczekalni (writePendingRescue), NIE wprost do writeBrainNote', async t => {
    const { manager, written, pending, rebuilt } = makeManager({ pendingRescue: 'ok' });

    const saved = await saveMemoryCandidatesFor(manager, 'A', [
        { name: 'sekret-projektu', type: 'project_context', content: 'TAJNE-A' },
    ]);

    t.is(saved, 1);
    t.deepEqual(written, [], 'writeBrainNote nie jest wołane, gdy poczekalnia istnieje i działa');
    t.deepEqual(pending.map(w => w.agent), ['A'], 'kandydat trafia do poczekalni WŁAŚCICIELA okna');
    t.deepEqual(rebuilt, [], 'poczekalnia nie zmienia brain/, więc indeks zostaje nietknięty');
});

test('fail-soft — padnięta poczekalnia wraca do dawnego zapisu wprost do brain/', async t => {
    const { manager, written, rebuilt } = makeManager({ pendingRescue: 'throw' });

    const saved = await saveMemoryCandidatesFor(manager, 'A', [{ name: 'x', type: 'user', content: 'y' }]);

    t.is(saved, 1, 'lepszy niezreview\'owany zapis niż utrata kandydata');
    t.deepEqual(written.map(w => w.agent), ['A'], 'writeBrainNote wołane jako fallback po padzie poczekalni');
    t.deepEqual(rebuilt, ['A'], 'notatka trafiła do brain/, więc indeks jest odświeżony');
});

test('wiele kandydatów — jeden pada w poczekalni, reszta idzie normalnie (błąd izolowany per kandydat)', async t => {
    const { manager, written, pending } = makeManager({ pendingRescue: 'ok' });
    // Nadpisujemy poczekalnię A: DRUGI kandydat pada, pierwszy i trzeci przechodzą normalnie.
    manager.getAgentMemory('A')!.writePendingRescue = async (candidate: Runtime) => {
        if (candidate.name === 'padnie') throw new Error('symulowany pad');
        pending.push({ agent: 'A', candidate });
        return { path: `brain/pending_rescue/${candidate.name}.md` };
    };

    const saved = await saveMemoryCandidatesFor(manager, 'A', [
        { name: 'ok-1', type: 'user', content: 'a' },
        { name: 'padnie', type: 'user', content: 'b' },
        { name: 'ok-2', type: 'user', content: 'c' },
    ]);

    t.is(saved, 3, 'wszystkie trzy lądują gdzieś (dwa w poczekalni, jeden fail-soft w brain/)');
    t.deepEqual(pending.map(p => p.candidate.name), ['ok-1', 'ok-2']);
    t.deepEqual(written.map(w => w.candidate.name), ['padnie'], 'tylko padnięty kandydat idzie fail-softem wprost do brain/');
});

test('atrapa BEZ poczekalni — padnięty writeBrainNote NIE jest ponawiany drugi raz', async t => {
    // Guard: gałąź "atrapa bez poczekalni" nie może wołać writeBrainNote WEWNĄTRZ try, a potem
    // ZNOWU w catchu jako "fallback" — dwa identyczne wywołania z tymi samymi argumentami po
    // jednym padzie to marnowanie roboty (podwójny I/O) bez żadnej korzyści.
    const { manager } = makeManager(); // bez { pendingRescue }, więc mem.writePendingRescue === undefined
    let calls = 0;
    manager.getAgentMemory('A')!.writeBrainNote = async () => {
        calls++;
        throw new Error('writeBrainNote padł (test)');
    };

    const saved = await saveMemoryCandidatesFor(manager, 'A', [{ name: 'x', type: 'user', content: 'y' }]);

    t.is(saved, 0);
    t.is(calls, 1, 'writeBrainNote wołane DOKŁADNIE raz — bez sensownego retry tego samego wywołania');
});

/** Prawdziwa `AgentMemory` na dysku w pamięci, z ręcznie dopracowanym indeksem `brain.md`. */
async function handTunedMemory() {
    const files = new Map<string, string>();
    const folders = new Set<string>();
    const memory = new AgentMemory({ adapter: {
        exists: async (path: string) => files.has(path) || folders.has(path),
        mkdir: async (path: string) => { folders.add(path); },
        read: async (path: string) => {
            const content = files.get(path);
            if (content === undefined) throw new Error(`missing: ${path}`);
            return content;
        },
        write: async (path: string, content: string) => { files.set(path, content); },
        append: async (path: string, content: string) => { files.set(path, (files.get(path) || '') + content); },
        remove: async (path: string) => { files.delete(path); },
        list: async (folder: string) => ({ files: [...files.keys()].filter(p => p.startsWith(`${folder}/`)), folders: [] }),
    } } as never, 'A');
    await memory.ensureMemoryStructure();
    files.set(`${memory.paths.brainNotes}/user_b.md`, '---\nname: "B"\ndescription: "opis z notatki B"\ntype: user\n---\nb\n');
    files.set(`${memory.paths.brainNotes}/user_a.md`, '---\nname: "A"\ndescription: "opis z notatki A"\ntype: user\n---\na\n');
    const tuned = '# A brain\r\n\r\n## User\r\n- [[brain/user_b.md]] — ręczny opis B\r\n- [[brain/user_a.md]] — ręczny opis A\r\n';
    files.set(memory.paths.brain, tuned);
    return { files, memory, tuned, manager: { getAgent: () => ({ name: 'A' }), getAgentMemory: () => memory } as Runtime };
}

test('kandydat w poczekalni zostawia ręcznie dopracowany brain.md co do bajta', async t => {
    const { files, memory, tuned, manager } = await handTunedMemory();

    const saved = await saveMemoryCandidatesFor(manager, 'A', [{ name: 'nowy', type: 'user', content: 'y' }]);

    t.is(saved, 1);
    t.is((await memory.listPendingRescue()).length, 1);
    t.is(files.get(memory.paths.brain), tuned);
});

test('zapis zapasowy do brain/ po padzie poczekalni nadal dopisuje notatkę do indeksu', async t => {
    const { files, memory, manager } = await handTunedMemory();
    memory.writePendingRescue = async () => { throw new Error('poczekalnia padła (test)'); };

    const saved = await saveMemoryCandidatesFor(manager, 'A', [{ name: 'nowy', type: 'user', description: 'świeży fakt', content: 'y' }]);

    t.is(saved, 1);
    t.regex(files.get(memory.paths.brain)!, /\[\[brain\/user_nowy\.md\]\] — świeży fakt/);
});

// ── Właściciel TURY zamrożony przed awaitami przygotowania ──

/** Atrapa ChatView z dwiema zakładkami — odgrywa `_switchTab` w trakcie budowy promptu. */
function makeTabbedView(manager: Runtime, bundle: Runtime) {
    const windows: Record<string, Runtime> = { A: { id: 'RW-A' }, B: { id: 'RW-B' } };
    const trackers: Record<string, Runtime> = { A: { id: 'TT-A' }, B: { id: 'TT-B' } };
    const view: Runtime = {
        plugin: { agentManager: manager },
        chatTabs: [
            { agentName: 'A', sessionPath: 'sesja-A.md', isActive: true },
            { agentName: 'B', sessionPath: 'sesja-B.md', isActive: false },
        ],
        rollingWindow: windows.A,
        tokenTracker: trackers.A,
        currentAutonomy: 'edge',
        currentArtifactId: 'artefakt-A',
    };
    /** Dokładnie to, co robi `_switchTab`: aktywny agent + okno + tracker + stan zakładki. */
    const switchTab = (to: 'A' | 'B') => {
        bundle.state.active = to;
        view.rollingWindow = windows[to];
        view.tokenTracker = trackers[to];
        view.currentAutonomy = to === 'B' ? 'yolo' : 'edge';
        view.currentArtifactId = `artefakt-${to}`;
        for (const tab of view.chatTabs) tab.isActive = tab.agentName === to;
    };
    return { view, windows, trackers, switchTab };
}

test('freezeTurnOwner: przełączenie zakładki w trakcie tury nie podmienia właściciela', t => {
    const bundle = makeManager();
    bundle.state.active = 'A';
    const { view, windows, trackers, switchTab } = makeTabbedView(bundle.manager, bundle);

    const owner = freezeTurnOwner(view);
    switchTab('B'); // user klika w drugą zakładkę, gdy prompt się jeszcze buduje

    t.is(owner.agentName, 'A');
    t.is(owner.agent?.name, 'A');
    t.is(owner.rollingWindow, windows.A, 'okno rozmowy zostaje przy właścicielu');
    t.is(owner.tokenTracker, trackers.A);
    t.is(owner.memory?.agentName, 'A', 'pamięć po nazwie właściciela, nie po aktywnym');
    t.is(owner.tab?.agentName, 'A', 'adres zwrotny delegacji celuje w zakładkę zlecenia');
    t.is(owner.autonomy, 'edge', 'autonomia B (yolo) NIE przejmuje tury zleconej w edge');
    t.is(owner.artifactId, 'artefakt-A');
    // Kontrola negatywna: widok NAPRAWDĘ się przełączył.
    t.is(bundle.manager.getActiveAgent()?.name, 'B');
    t.is(view.rollingWindow, windows.B);
});

test('freezeTurnOwner: ścieżka sesji to sesja właściciela z chwili startu tury', t => {
    const bundle = makeManager();
    bundle.state.active = 'A';
    bundle.memories.A.activeSessionPath = 'sessions/active/A-teraz.md';
    bundle.memories.B.activeSessionPath = 'sessions/active/B-teraz.md';
    const { view, switchTab } = makeTabbedView(bundle.manager, bundle);
    view.chatTabs[0].sessionPath = 'sessions/active/A-zakladka.md';
    view.chatTabs[0].sessionEpoch = 'epoch-tab';
    bundle.memories.A.sessionEpoch = 'epoch-inny-widok';

    const owner = freezeTurnOwner(view);
    switchTab('B');
    view.chatTabs[0].sessionPath = 'sessions/active/A-nowa.md';
    view.chatTabs[0].sessionEpoch = 'epoch-new';

    t.deepEqual({ path: owner.sessionPath, epoch: owner.sessionEpoch },
        { path: 'sessions/active/A-teraz.md', epoch: 'epoch-inny-widok' });
});

test('freezeTurnOwner: tożsamość sesji pochodzi z pamięci po zapisie', t => {
    const bundle = makeManager();
    bundle.state.active = 'A';
    bundle.memories.A.activeSessionPath = 'sessions/active/other-view.md';
    bundle.memories.A.sessionEpoch = 'epoch-other-view';
    const { view } = makeTabbedView(bundle.manager, bundle);
    const legacy = freezeTurnOwner(view);
    view.chatTabs[0].sessionPath = undefined;
    const fresh = freezeTurnOwner(view);
    view.chatTabs = [];
    const withoutTabs = freezeTurnOwner(view);
    t.deepEqual([legacy, fresh, withoutTabs].map(owner => [owner.sessionPath, owner.sessionEpoch]), [
        ['sessions/active/other-view.md', 'epoch-other-view'], ['sessions/active/other-view.md', 'epoch-other-view'], ['sessions/active/other-view.md', 'epoch-other-view'],
    ]);
});

test('freezeTurnOwner: nieznany agent nie dostaje cudzej pamięci (fail-closed)', t => {
    const bundle = makeManager();
    bundle.agents.Duch = { name: 'Duch' }; // profil jest, wpisu w agentMemories brak
    bundle.state.active = 'Duch';
    const { view } = makeTabbedView(bundle.manager, bundle);
    view.chatTabs[0].agentName = 'Duch';
    view.chatTabs[0].sessionEpoch = 'epoch-cudzej-zakladki';

    const owner = freezeTurnOwner(view);

    t.is(owner.agentName, 'Duch');
    t.is(owner.memory, null, 'brak pamięci = odmowa, a nie katalog sąsiada');
    t.is(owner.sessionPath, '');
    t.is(owner.sessionEpoch, null);
});

test('freezeTurnOwner: właścicielem jest agent zakładki, także gdy globalnie aktywny jest ktoś inny', t => {
    const bundle = makeManager();
    const { view } = makeTabbedView(bundle.manager, bundle);
    const before = freezeTurnOwner(view);
    bundle.state.active = 'B';
    const owner = freezeTurnOwner(view);
    t.is(owner.agentName, 'A');
    t.is(owner.memory, before.memory);
});

test('freezeTurnOwner: pusty widok nie wybucha', t => {
    const owner = freezeTurnOwner({});
    t.is(owner.agentName, '');
    t.is(owner.agent, null);
    t.is(owner.tab, null);
});

// ── Strażnik PO ŹRÓDLE ──
// `send_message` ciągnie `obsidian` (MarkdownRenderer, Notice), więc w AVA nie wstaje.
// Kolejność „zamrożenie PRZED budową promptu" pilnujemy więc na źródle — wzór
// `core/PKMEnv.boot_timing.test.ts`.

const readSource = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('send_message zamraża właściciela PRZED getActiveSystemPromptWithMemory', t => {
    const src = readSource('./chat_streaming.ts');
    const freeze = src.indexOf('const owner = freezeTurnOwner(this)');
    const prompt = src.indexOf('getActiveSystemPromptWithMemory(');
    t.true(freeze > 0, 'brak zamrożenia właściciela w send_message');
    t.true(prompt > 0);
    t.true(freeze < prompt, 'właściciel tury MUSI być zamrożony przed budową promptu z pamięcią');
});

test('prompt tury budowany dla agenta-właściciela, nie dla aktywnego', t => {
    const src = readSource('./chat_streaming.ts');
    t.regex(src, /getActiveSystemPromptWithMemory\([\s\S]{0,400}?\},\s*owner\.agent\b/);
});

test('AgentManager przyjmuje agenta argumentem (brak argumentu = stare zachowanie)', t => {
    const src = readSource('../../agents/AgentManager.ts');
    t.regex(src, /async getActiveSystemPromptWithMemory\(\s*context[^)]*,\s*agent\??:/);
});

/** Kod bez komentarzy — strażnik pilnuje WYWOŁAŃ, a nie opisów w komentarzach. */
function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

test('po zamrożeniu send_message nie czyta już globalnych luster widoku', t => {
    const src = readSource('./chat_streaming.ts');
    const from = src.indexOf('const owner = freezeTurnOwner(this)');
    t.true(from > 0, 'brak zamrożenia właściciela w send_message');
    const body = stripComments(src.slice(from, src.indexOf('export function handle_chunk')));
    t.false(/getActiveAgent\(/.test(body), 'getActiveAgent() po zamrożeniu = odczyt globalnego lustra zamiast zamrożonego właściciela');
    t.false(/this\.rollingWindow/.test(body), 'this.rollingWindow po zamrożeniu = okno cudzej zakładki');
    t.false(/getActiveMemory/.test(body), 'getActiveMemory() po zamrożeniu = sesja cudzego agenta');
});

test('F1 tab guard prevents legacy epoch publication after switching tabs during readback', async t => {
    const path = '.pkm-assistant/agents/a/memory/sessions/active/legacy.md';
    const content = '---\ntype: active_session\nagent: A\n---\n\n## User\n\nHistoria\n';
    const files = new Map([[path, content]]);
    const tab = { agentName: 'A', sessionPath: path, sessionEpoch: null, isActive: true };
    const otherTab = { agentName: 'A', sessionPath: 'other.md', sessionEpoch: 'b'.repeat(32), isActive: false };
    let appended = false, switched = false;
    const memory = new AgentMemory({ adapter: { exists: async p => files.has(p), mkdir: async () => {}, list: async () => ({ files: [] }),
        read: async p => {
            if (!files.has(p)) throw new Error('ENOENT');
            if (p === path && appended) { tab.isActive = false; otherTab.isActive = true; switched = true; }
            return files.get(p)!;
        },
        rename: async (p, target) => { files.set(target, files.get(p)!); files.delete(p); },
        append: async (p, value) => { files.set(p, (files.get(p) ?? '') + value); if (p === path) appended = true; },
        remove: async p => { files.delete(p); },
        write: async (p, value) => { files.set(p, value); } } }, 'A');
    memory.setActiveSessionIdentity(path, null);
    const agent = { name: 'A' };
    const view: Runtime = { chatTabs: [tab, otherTab], rollingWindow: new RollingWindow(), plugin: { agentManager: {
        getActiveAgent: () => agent, getAgentMemory: () => memory } } };
    await t.throwsAsync(ensureTurnSessionEpoch(view), { message: 'Session epoch: owner changed' });
    t.is(memory.sessionEpoch, null);
    t.is(tab.sessionEpoch, null);
    t.true(switched);
    t.deepEqual(otherTab, { agentName: 'A', sessionPath: 'other.md', sessionEpoch: 'b'.repeat(32), isActive: true });
    t.true(files.get(path)!.includes(content.slice(content.indexOf('\n---\n') + 5)));
    const parsed = await new AgentMemory(memory.vault, 'A').loadActiveSession(path);
    t.is(typeof parsed.metadata.epoch, 'string');
    t.regex(String(parsed.metadata.epoch), /^[0-9a-f]{32}$/);
    t.deepEqual(parsed.messages, [{ role: 'user', content: 'Historia', seq: null }]);
});

// ── Model na koncie (ChatGPT) nie ma cichego zastępcy ──

function accountView(state: string, library: Runtime, build: (platform: string) => Runtime = platform => ({ providerId: platform, modelId: `m-${platform}`, stream() {} })) {
    const { manager, agents } = makeManager();
    delete agents.A.models;
    const { view } = makeView(manager);
    const usable = (platform: string) => platform !== 'chatgpt' || state === 'available';
    const notices: string[] = [];
    const pick = (role: string) => { const platform = library[role]?.[0]?.platform; return platform && usable(platform) ? build(platform) : null; };
    Object.assign(view.plugin, {
        env: { settings: { pkmAssistant: { chat: { apiKeys: { anthropic: 'k' } }, modelLibrary: library } }, config: { chat: { providers: { chatgpt: {}, anthropic: {}, ollama: {} }, accounts: { chatgpt: { state: () => state } } } } },
        showCrystalNotice: (text: string) => { notices.push(text); },
    });
    Object.assign(view, {
        _getMinionModel: () => pick('minion'),
        get_chat_model: ({ choice }: Runtime) => choice?.model ? build(choice.model.platform) : pick('main'),
    });
    return { view: view as Runtime, notices };
}
const entry = (platform: string) => [{ platform, model: `m-${platform}`, isDefault: true }];
const providerOf = (model: Runtime) => model?.providerId ?? null;

test('streszczanie rozmowy: ChatGPT bez logowania nie oddaje treści modelowi głównemu na kluczu', t => {
    const library = { minion: entry('chatgpt'), main: entry('anthropic') };
    const out = accountView('signed_out', library);
    const options = buildOwnerWindowOptions(out.view, 'A');
    t.is(options.modelProvider(), null);
    t.is(options.fallbackModelProvider(), null);
    t.true(out.notices[0].includes('You are not signed in to ChatGPT'));
    options.modelProvider();
    t.is(out.notices.length, 1, 'kompresja pyta o model wiele razy, a użytkownik czyta to raz');

    const signedIn = buildOwnerWindowOptions(accountView('available', library).view, 'A');
    t.is(providerOf(signedIn.modelProvider()), 'chatgpt');
    t.is(signedIn.fallbackModelProvider(), null, 'limit albo awaria ChatGPT też nie przenosi treści na klucz');
});

test('streszczanie rozmowy: model lokalny nie zastępuje ChatGPT z ustawień, a inni dostawcy zachowują zapas', t => {
    const localAuthor = { platform: 'ollama', model: 'm-ollama' };
    const led = { localAuthor, lastAuthor: { platform: 'chatgpt', model: 'm-chatgpt' } } as Runtime;
    const main = buildOwnerWindowOptions(accountView('signed_out', { main: entry('chatgpt') }).view, 'A', undefined, undefined, () => led);
    t.is(main.modelProvider(), null);

    const plain = accountView('signed_out', { minion: entry('ollama'), main: entry('anthropic') });
    const options = buildOwnerWindowOptions(plain.view, 'A');
    t.is(providerOf(options.modelProvider()), 'ollama');
    t.is(providerOf(options.fallbackModelProvider()), 'anthropic');
    t.deepEqual(plain.notices, []);
});
