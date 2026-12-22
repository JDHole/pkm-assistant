import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import { SaveSessionWorkflow } from './SaveSessionWorkflow.js';
import type { SaveAgentMemoryLike } from './SaveSessionWorkflow.js';
import type { StreamChatModelLike, StreamHandlers, StreamMessage } from './streamHelper.js';
// Alias — goły `t` jest wewnątrz każdego testu zajęty przez ExecutionContext AVA.
import { t as tr, setLocale } from '../../core/i18n/index.js';
import { parseFrontmatter } from '../../core/utils/yamlParser.js';

/**
 * `AgentMemory` jest jeszcze w JavaScripcie, a jego JSDoc deklaruje `@param {Object} vault`,
 * więc TS widzi `memory.vault` jako `Object` i nie uznaje instancji za `SaveAgentMemoryLike`.
 * Rzutowanie znika, gdy paczka M2b skonwertuje właściciela.
 */
type MemoryUnderTest = AgentMemory & SaveAgentMemoryLike;
const asMemory = (m: AgentMemory): MemoryUnderTest => m as unknown as MemoryUnderTest;

function makeVault(initialFiles: Record<string, string> = {}, initialFolders: string[] = []) {
    const files: Record<string, string> = { ...initialFiles };
    const folders = new Set<string>(initialFolders);

    const parentFoldersFor = (path: string): string[] => {
        const parts = path.split('/');
        const result: string[] = [];
        for (let i = 1; i < parts.length; i++) {
            result.push(parts.slice(0, i).join('/'));
        }
        return result;
    };

    for (const path of Object.keys(files)) {
        for (const folder of parentFoldersFor(path)) folders.add(folder);
    }

    return {
        files,
        vault: {
            adapter: {
                async exists(path: string) {
                    return Object.prototype.hasOwnProperty.call(files, path) || folders.has(path);
                },
                async mkdir(path: string) {
                    folders.add(path);
                },
                async read(path: string) {
                    if (!Object.prototype.hasOwnProperty.call(files, path)) throw new Error(`missing: ${path}`);
                    return files[path];
                },
                async write(path: string, content: string) {
                    for (const folder of parentFoldersFor(path)) folders.add(folder);
                    files[path] = content;
                },
                async remove(path: string) {
                    delete files[path];
                },
                async list(folder: string) {
                    const prefix = `${folder}/`;
                    return {
                        files: Object.keys(files).filter(path => path.startsWith(prefix)),
                        folders: [...folders].filter(path => path.startsWith(prefix) && path !== folder),
                    };
                },
                async stat(path: string) {
                    return Object.prototype.hasOwnProperty.call(files, path) ? { mtime: 1 } : null;
                },
            },
        },
    };
}

test('SaveSessionWorkflow proposes a brain note from "pamietaj ze" session text', t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    const notes = workflow.proposeNotes([
        { role: 'user', content: 'pamiętaj że Jan lubi krótkie raporty.' }
    ], [], 'pl');

    t.is(notes.length, 1);
    t.like(notes[0], {
        type: 'user',
        section: '## User',
        content: 'Jan lubi krótkie raporty.'
    });
});

test('SaveSessionWorkflow routes agent_rule content to ## Preferencje', t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    const notes = workflow.proposeNotes([
        { role: 'user', content: 'pamiętaj że zawsze mów po polsku bez emoji.' }
    ], [], 'pl');

    t.is(notes.length, 1);
    t.is(notes[0].type, 'agent_rule');
    t.is(notes[0].section, '## Preferencje');
});

test('SaveSessionWorkflow routes project_context content to ## Bieżące', t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    const notes = workflow.proposeNotes([
        { role: 'user', content: 'pamiętaj że ten projekt to PKM Assistant plugin do Obsidiana.' }
    ], [], 'pl');

    t.is(notes.length, 1);
    t.is(notes[0].type, 'project_context');
    t.is(notes[0].section, '## Bieżące');
});

// ─── Nagłówek propozycji idzie za JĘZYKIEM PLIKU brain.md agenta, nie za UI (decyzja 19.09) ───

// UI ustawione na PL, mimo że plik agenta jest EN - inaczej domyślne UI testowe ('en') i
// wykrycie z pliku dawałyby PRZYPADKIEM tę samą odpowiedź, a test nie łapałby regresji, w
// której `prepareProposals` po cichu spadłby na UI zamiast czytać treść pliku (recenzja
// niezależna, item 14).
test.serial('prepareProposals: sekcja notatki to ## Current, gdy istniejący brain.md agenta jest EN (mimo UI "pl")', async t => {
    t.teardown(() => setLocale('en'));
    setLocale('pl');
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain.md`]: '# Jaskier brain\n\n## Current\n\n## User\n\n## Preferences\n\n## Workflow\n\n## Projects and references\n',
    });
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    const prep = await workflow.prepareProposals({
        path: 'x.md',
        messages: [{ role: 'user', content: 'pamiętaj że ten projekt to PKM Assistant plugin do Obsidiana.' }],
    });

    t.is(prep.notes[0].section, '## Current', 'brainLocale wykryty z istniejącej treści (EN), NIE z UI (PL)');
});

test('prepareProposals: sekcja notatki to ## Bieżące, gdy istniejący brain.md agenta jest PL', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain.md`]: '# Jaskier brain\n\n## Bieżące\n\n## User\n\n## Preferencje\n\n## Workflow\n\n## Projekty i referencje\n',
    });
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    const prep = await workflow.prepareProposals({
        path: 'x.md',
        messages: [{ role: 'user', content: 'pamiętaj że ten projekt to PKM Assistant plugin do Obsidiana.' }],
    });

    t.is(prep.notes[0].section, '## Bieżące');
});

// Brak brain.md na dysku - rodzi się w JĘZYKU INTERFEJSU (jak nowy agent); test przypina PL.
test.serial('SaveSessionWorkflow refreshes brain.md as an index instead of appending raw facts', async t => {
    t.teardown(() => setLocale('en'));
    setLocale('pl');
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    await workflow._createBrainNote({
        name: 'polski bez emoji',
        description: 'Jan chce polski styl bez emoji.',
        type: 'agent_rule',
        content: 'Zawsze odpowiadaj po polsku bez emoji.'
    });
    const changed = await workflow._applyBrainUpdates();
    const brain = files['.pkm-assistant/agents/jaskier/memory/brain.md'];

    t.true(changed);
    t.true(brain.includes('## Preferencje'));
    t.true(brain.includes('[[brain/agent_rule_polski_bez_emoji.md]]'));
    t.false(brain.includes('- zawsze mów po polsku bez emoji'));
});

test('SaveSessionWorkflow creates accepted brain note and archives active session', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-05-14T10:00:00.000Z'
    });
    const workflow = new SaveSessionWorkflow(memory, {
        modalFactory: ({ notes, brainUpdates }) => ({
            prompt: async () => ({ action: 'archive', notes, brainUpdates })
        })
    });

    const result = await workflow.run({ path });
    const notePath = result.notesCreated[0].path;
    const state = JSON.parse(files['.pkm-assistant/agents/jaskier/memory/.state.json']);

    t.true(files[notePath].includes('Jan lubi krótkie raporty.'));
    t.true(files['.pkm-assistant/agents/jaskier/memory/brain.md'].includes('[[brain/user_jan_lubi_krotkie_raporty.md]]'));
    t.false(Object.prototype.hasOwnProperty.call(files, path));
    t.true(Object.prototype.hasOwnProperty.call(files, '.pkm-assistant/agents/jaskier/memory/sessions/archive/' + path.split('/').pop()));
    t.is(state.archived_since_last_consolidation, 1);
    t.false(result.cancelled);
});

// ── konsolidacja opcjonalna: `shouldTriggerArchive`/`consolidationInclude` (2.2.9) ──────────

test('applyDecision: domyślne ustawienia (oba wyłączniki OFF) -> shouldTriggerArchive false MIMO przebitego progu sesji', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({ [`${base}/.state.json`]: JSON.stringify({ archived_since_last_consolidation: 9 }) });
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-05-14T10:00:00.000Z'
    });
    // BEZ `settings` — to jest dokładnie to, co dostaje `/save session` na świeżej instalacji.
    const workflow = new SaveSessionWorkflow(memory, {
        modalFactory: ({ notes, brainUpdates }) => ({
            prompt: async () => ({ action: 'archive', notes, brainUpdates })
        })
    });

    const result = await workflow.run({ path });
    const state = JSON.parse(files[`${base}/.state.json`]);

    t.is(state.archived_since_last_consolidation, 10, 'próg sesji (>=10) realnie przebity przez ten zapis');
    t.false(result.shouldTriggerArchive, 'auto-konsolidacja domyślnie WYŁĄCZONA — sam próg nie wystarcza');
    t.deepEqual(result.consolidationInclude, { sessions: false, dedup: false });
});

test('applyDecision: memoryV3AutoConsolidateSessions:true + próg sesji przebity -> shouldTriggerArchive true, include {sessions:true, dedup:false}', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({ [`${base}/.state.json`]: JSON.stringify({ archived_since_last_consolidation: 9 }) });
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-05-14T10:00:00.000Z'
    });
    const workflow = new SaveSessionWorkflow(memory, {
        settings: { memoryV3AutoConsolidateSessions: true },
        modalFactory: ({ notes, brainUpdates }) => ({
            prompt: async () => ({ action: 'archive', notes, brainUpdates })
        })
    });

    const result = await workflow.run({ path });

    t.true(result.shouldTriggerArchive);
    t.deepEqual(result.consolidationInclude, { sessions: true, dedup: false });
});

test('applyDecision: oba wyłączniki OFF i próg NIE przebity -> shouldTriggerArchive false, include oba false', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-05-14T10:00:00.000Z'
    });
    const workflow = new SaveSessionWorkflow(memory, {
        modalFactory: ({ notes, brainUpdates }) => ({
            prompt: async () => ({ action: 'archive', notes, brainUpdates })
        })
    });

    const result = await workflow.run({ path });

    t.false(result.shouldTriggerArchive);
    t.deepEqual(result.consolidationInclude, { sessions: false, dedup: false });
});

test('_createBrainNote dokłada kanoniczną stopkę Why/How (jak memory_save)', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    const created = await workflow._createBrainNote({
        name: 'notatka z why/how',
        description: 'opis',
        type: 'user',
        content: 'Treść notatki.',
        why: 'Bo Jan o to prosił.',
        how_to_apply: 'Użyj przy planowaniu sesji.',
    });

    const body = files[created.path];
    // Stopka Why/How musi trafiać na dysk mimo że LLM w `/save session` generuje
    // `why`/`how_to_apply` (workPrompts.ts) — bez wspólnej ścieżki zapisu
    // (`AgentMemory.writeBrainNote`) łatwo to zgubić.
    t.true(body.includes(`${tr('memory.note.why_label')} Bo Jan o to prosił.`), 'stopka „Dlaczego" niesie treść z pola why');
    t.true(body.includes(`${tr('memory.note.how_label')} Użyj przy planowaniu sesji.`), 'stopka „Jak stosować" niesie treść z pola how_to_apply');
});

test('_createBrainNote escapuje frontmatter przez JSON.stringify — dwukropek w name/description przeżywa zapis', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    const created = await workflow._createBrainNote({
        name: 'spotkanie 14:30',
        description: 'notatka o godzinie 9:00',
        type: 'user',
        content: 'Treść.',
    });

    // Escapowanie frontmattera musi iść przez `JSON.stringify` (kanoniczny pisarz,
    // `AgentMemory._buildBrainNoteContent`), nie przez prostą podmianę dwukropka — inaczej
    // „spotkanie 14:30" wraca na dysku jako „spotkanie 14 -30", bezpowrotnie.
    t.true(files[created.path].includes('"spotkanie 14:30"'), 'dwukropek w name przeżywa zapis 1:1, nie „spotkanie 14 -30"');
    t.true(files[created.path].includes('"notatka o godzinie 9:00"'), 'to samo dla description');

    // Czytnik (listBrainNotes -> _parseFrontmatter -> parseFrontmatterScalar -> JSON.parse)
    // odzyskuje oryginalny tekst, nie tylko surowe bajty pliku.
    const [note] = await memory.listBrainNotes();
    t.is(note.name, 'spotkanie 14:30');
    t.is(note.description, 'notatka o godzinie 9:00');
});

test('pad zapisu JEDNEJ notatki nie blokuje pozostałych, przebudowy indeksu ani archiwizacji sesji', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-08-30T10:00:00.000Z',
    });
    const workflow = new SaveSessionWorkflow(memory);

    // „druga notatka" pada na zapisie (symulacja awarii IO na dysku sieciowym) — „pierwsza
    // notatka" i cała reszta metody (rebuildBrainIndex, archiveActiveSession) mają przeżyć.
    const realWrite = vault.adapter.write.bind(vault.adapter);
    vault.adapter.write = async (p: string, content: string) => {
        if (p.includes('/brain/') && p.includes('druga')) {
            throw new Error('symulacja: dysk sieciowy padł');
        }
        return realWrite(p, content);
    };

    const result = await workflow.applyDecision({ path }, { sessionPath: path }, {
        action: 'archive',
        notes: [
            { name: 'pierwsza notatka', type: 'user', content: 'tresc 1', accepted: true },
            { name: 'druga notatka', type: 'user', content: 'tresc 2', accepted: true },
        ],
        brainUpdates: [],
    });

    t.is(result.notesCreated.length, 1, 'notatka, która się udała, jest w wyniku');
    t.is(result.notesCreated[0].name, 'pierwsza notatka');
    t.is(result.noteFailures?.length, 1, 'padnięta notatka wraca w noteFailures, nie znika bez śladu');
    t.is(result.noteFailures?.[0].name, 'druga notatka');
    t.true(result.brainChanged, 'rebuildBrainIndex WYKONAŁ SIĘ mimo pada jednej notatki');
    t.truthy(result.archivedPath, 'archiveActiveSession WYKONAŁO SIĘ mimo pada jednej notatki');
    t.false(Object.prototype.hasOwnProperty.call(files, path), 'aktywna sesja została zarchiwizowana mimo pada jednej notatki');
    t.false(result.cancelled);
});

test('N-08: po przeniesieniu pliku nic nie rzuca, a przed nim nic nie powstaje', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({ type: 'user_message', content: 'treść', timestamp: '2026-08-30T10:00:00.000Z' });
    const workflow = new SaveSessionWorkflow(memory);
    const decision = { action: 'archive', notes: [{ name: 'kawa', type: 'user', content: 'czarna', accepted: true }], brainUpdates: [] };
    const archive = memory.archiveActiveSession.bind(memory);

    memory.archiveActiveSession = async () => { throw new Error('dysk padł'); };
    await t.throwsAsync(workflow.applyDecision({ path }, { sessionPath: path }, decision), { message: 'dysk padł' });
    t.deepEqual(await memory.listBrainNotes(), []);

    memory.archiveActiveSession = archive;
    memory.rebuildBrainIndex = async () => { throw new Error('brain.md zajęty'); };
    memory.stateManager.read = async () => { throw new Error('stan nieczytelny'); };
    const result = await workflow.applyDecision({ path }, { sessionPath: path }, decision);
    t.truthy(result.archivedPath);
    t.true(result.memoryIncomplete);
    t.false(result.shouldTriggerArchive);
    t.deepEqual((await memory.listBrainNotes()).map(note => note.filename), ['user_kawa.md']);
    t.false(Object.prototype.hasOwnProperty.call(files, path));
});

// ─── Memory v3 LLM-driven proposal ─────────────────────────────────────────

function makeMockModel(responseText: string): StreamChatModelLike {
    return {
        stream(_req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            // Mimic the ChatModel done() callback shape (OpenAI/Anthropic shaped)
            setTimeout(() => {
                handlers.done({
                    choices: [{ message: { content: responseText } }],
                    usage: { prompt_tokens: 50, completion_tokens: 20 }
                });
            }, 0);
        }
    };
}

const FAKE_PROMPT = 'You are an agent. Output JSON.';

test('SaveSessionWorkflow LLM proposal — parses ADD/UPDATE/DELETE + new_notes', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const llmResponse = JSON.stringify({
        brain_updates: [
            { action: 'ADD', section: '## Bieżące', content: 'deadline na artykuł', why: 'user deadline' },
            { action: 'UPDATE', section: '## Bieżące', oldContent: 'stare', content: 'nowe' },
            { action: 'DELETE', section: '## Bieżące', content: 'do usunięcia' }
        ],
        new_notes: [
            { name: 'cytat_dnia', description: 'cytat o spontaniczności', type: 'reference', content: 'Świat jest pełen rzeczy...', why: 'user prosił', how_to_apply: 'cytuj kiedy o pięknie' }
        ]
    });
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: makeMockModel(llmResponse)
    });

    const proposal = await workflow.proposeBrainUpdatesViaAgent([
        { role: 'user', content: 'dziś deadline na artykuł' }
    ]);

    t.is(proposal.brain_updates.length, 0);
    t.is(proposal.new_notes.length, 1);
    t.is(proposal.new_notes[0].name, 'cytat_dnia');
    t.is(proposal.new_notes[0].type, 'reference');
});

test('SaveSessionWorkflow LLM proposal — strips ```json fences', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const wrapped = '```json\n' + JSON.stringify({ brain_updates: [{ action: 'ADD', section: '## User', content: 'fakt' }], new_notes: [] }) + '\n```';
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: makeMockModel(wrapped)
    });

    const proposal = await workflow.proposeBrainUpdatesViaAgent([{ role: 'user', content: 'cokolwiek' }]);
    t.is(proposal.brain_updates.length, 0);
});

test('SaveSessionWorkflow LLM proposal — rejects invalid sections and actions', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const llmResponse = JSON.stringify({
        brain_updates: [
            { action: 'ADD', section: '## Foo', content: 'bad section' },
            { action: 'EXPLODE', section: '## Bieżące', content: 'bad action' },
            { action: 'ADD', section: '## Bieżące', content: '   ' },
            { action: 'ADD', section: '## Bieżące', content: 'good entry' }
        ],
        new_notes: [
            { name: '', content: 'no name', type: 'reference' },
            { name: 'ok', content: 'ok content', type: 'reference' }
        ]
    });
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: makeMockModel(llmResponse)
    });

    const proposal = await workflow.proposeBrainUpdatesViaAgent([{ role: 'user', content: 'x' }]);
    t.is(proposal.brain_updates.length, 0);
    t.is(proposal.new_notes.length, 1);
    t.is(proposal.new_notes[0].name, 'ok');
});

test('SaveSessionWorkflow prepareProposals falls back to regex when LLM is missing', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-05-15T10:00:00.000Z'
    });

    const workflow = new SaveSessionWorkflow(memory, {
        // no agent, no model → must fall back
    });

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });
    t.false(prep.llmDriven);
    t.true(prep.notes.length >= 1);
    t.is(prep.notes[0].type, 'user');
});

test('SaveSessionWorkflow prepareProposals uses LLM when model + agent provided', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.appendToActiveSession({
        type: 'user_message',
        content: 'zapisz mi proszę cytat ulubiony',
        timestamp: '2026-05-15T10:00:00.000Z'
    });
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: makeMockModel(JSON.stringify({
            brain_updates: [{ action: 'ADD', section: '## Bieżące', content: 'cytat zapisany' }],
            new_notes: []
        }))
    });

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });
    t.true(prep.llmDriven);
    t.is(prep.brainUpdates.length, 0);
});

// ─── Usage strzalu propozycji wychodzi z prepareProposals (zeby ktos mogl zaksiegowac koszt) ───

test('prepareProposals oddaje usage ze strzalu LLM', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.appendToActiveSession({
        type: 'user_message',
        content: 'zapisz cytat',
        timestamp: '2026-05-15T10:00:00.000Z'
    });
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: makeMockModel(JSON.stringify({ brain_updates: [], new_notes: [] })),
    });

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });

    t.true(prep.llmDriven);
    const usage = prep.usage as { prompt_tokens?: number; completion_tokens?: number };
    t.is(usage.prompt_tokens, 50);
    t.is(usage.completion_tokens, 20);
});

test('sciezka regexowa (bez modelu) nie obiecuje usage', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że X',
        timestamp: '2026-05-15T10:00:00.000Z'
    });
    const workflow = new SaveSessionWorkflow(memory, {});

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });

    t.false(prep.llmDriven);
    t.is(prep.usage, null);
});

test('SaveSessionWorkflow uses LLM via factory save prompt when agent has none', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.appendToActiveSession({
        type: 'user_message',
        content: 'zapisz cytat',
        timestamp: '2026-05-15T10:00:00.000Z'
    });
    let capturedSystemPrompt: string | null = null;
    const captureModel: StreamChatModelLike = {
        stream(req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            capturedSystemPrompt = (req.messages?.find(m => m.role === 'system')?.content as string) || null;
            setTimeout(() => handlers.done({ choices: [{ message: { content: JSON.stringify({ brain_updates: [], new_notes: [] }) } }] }), 0);
        }
    };
    // model present, agent WITHOUT save_session_prompt → resolver falls back to factory (LLM path).
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier' },
        model: captureModel,
    });

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });
    t.true(prep.llmDriven, 'factory save_session prompt drives the LLM path');
    t.true(capturedSystemPrompt!.includes('brain.md'), 'factory save-session prompt reached the model');
});

// ─── Recenzja niezależna, item 4: dwa zachowania, które DZIAŁAJĄ, ale nic ich nie pilnowało ───

test.serial('proposeBrainUpdatesViaAgent: UI "en" + istniejący brain.md agenta PL -> prompt systemowy niesie "## Bieżące", NIE "## Current"', async t => {
    t.teardown(() => setLocale('en'));
    setLocale('en');
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain.md`]: '# Jaskier brain\n\n## Bieżące\n\n## User\n\n## Preferencje\n\n## Workflow\n\n## Projekty i referencje\n',
    });
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    let capturedSystemPrompt: string | null = null;
    const captureModel: StreamChatModelLike = {
        stream(req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            capturedSystemPrompt = (req.messages?.find(m => m.role === 'system')?.content as string) || null;
            setTimeout(() => handlers.done({ choices: [{ message: { content: JSON.stringify({ brain_updates: [], new_notes: [] }) } }] }), 0);
        }
    };
    const workflow = new SaveSessionWorkflow(memory, { agent: { name: 'Jaskier' }, model: captureModel });

    await workflow.proposeBrainUpdatesViaAgent([{ role: 'user', content: 'x' }]);

    t.truthy(capturedSystemPrompt);
    t.true(capturedSystemPrompt!.includes('## Bieżące'), 'nagłówek JĘZYKA PLIKU (PL), nie UI (EN)');
    t.false(capturedSystemPrompt!.includes('## Current'), 'zero angielskich nagłówków wstrzykniętych do promptu tego agenta');
});

test.serial('nadpisanie promptu usera z {{sec_current}} dostaje podstawienie w języku PLIKU brain.md, nie UI', async t => {
    t.teardown(() => setLocale('en'));
    setLocale('en');
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain.md`]: '# Jaskier brain\n\n## Bieżące\n\n## User\n\n## Preferencje\n\n## Workflow\n\n## Projekty i referencje\n',
    });
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    let capturedSystemPrompt: string | null = null;
    const captureModel: StreamChatModelLike = {
        stream(req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            capturedSystemPrompt = (req.messages?.find(m => m.role === 'system')?.content as string) || null;
            setTimeout(() => handlers.done({ choices: [{ message: { content: JSON.stringify({ brain_updates: [], new_notes: [] }) } }] }), 0);
        }
    };
    // Nadpisanie usera (Ustawienia -> Prompt) - tekst WŁASNY, z placeholderem, jak wstawiony
    // przez "Wstaw fabryczny" (modules/shell/prompt_settings.ts).
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: 'MÓJ WŁASNY PROMPT - notatki lądują w {{sec_current}}.' },
        model: captureModel,
    });

    await workflow.proposeBrainUpdatesViaAgent([{ role: 'user', content: 'x' }]);

    t.is(capturedSystemPrompt as string | null, 'MÓJ WŁASNY PROMPT - notatki lądują w ## Bieżące.', 'placeholder w nadpisaniu usera podstawiony w języku PLIKU (PL), nie UI (EN)');
});

test('SaveSessionWorkflow falls back to regex when LLM throws', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.appendToActiveSession({
        type: 'user_message',
        content: 'pamiętaj że X',
        timestamp: '2026-05-15T10:00:00.000Z'
    });
    const explodingModel: StreamChatModelLike = {
        stream(_req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            setTimeout(() => handlers.error(new Error('boom')), 0);
        }
    };
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: explodingModel
    });

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });
    t.false(prep.llmDriven);
    t.true(prep.notes.length >= 1);
});

test('SaveSessionWorkflow applyDecision ignores legacy brainUpdates and rebuilds index', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({
        type: 'user_message',
        content: 'session start',
        timestamp: '2026-05-15T10:00:00.000Z'
    });
    const workflow = new SaveSessionWorkflow(memory);
    const decision = {
        action: 'archive',
        notes: [{
            name: 'refaktor pamięci',
            description: 'Nowy indeks brain.md dla Memory v3.',
            type: 'project_context',
            content: 'Przebudowa indeksu brain.md.',
            accepted: true
        }],
        brainUpdates: [
            { action: 'ADD', section: '## Bieżące', content: 'nowy ważny artykuł refaktor' },
            { action: 'DELETE', section: '## Bieżące', content: 'stary deadline na sobotę' }
        ]
    };
    const prep = { sessionPath: path, messages: [], notes: [], brainUpdates: decision.brainUpdates };
    await workflow.applyDecision({ path }, prep, decision);

    const brain = files['.pkm-assistant/agents/jaskier/memory/brain.md'];
    t.true(brain.includes('[[brain/project_context_refaktor_pamieci.md]]'));
    t.false(brain.includes('nowy ważny artykuł refaktor'));
    t.false(brain.includes('stary deadline na sobotę'));
});

// ─── „Na teraz" short-term updates from the LLM proposal ───

test('LLM na_teraz block parses into ADD/DELETE updates', t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);
    const parsed = workflow._parseAgentJsonResponse(JSON.stringify({
        new_notes: [],
        na_teraz: {
            user: { add: ['Jan testuje panel'], remove: ['Stary stan usera'] },
            environment: { add: [], remove: [] }
        }
    }));
    t.is(parsed.na_teraz_updates.length, 2);
    t.like(parsed.na_teraz_updates.find(u => u.action === 'ADD'), { section: 'user', content: 'Jan testuje panel' });
    t.like(parsed.na_teraz_updates.find(u => u.action === 'DELETE'), { section: 'user', oldContent: 'Stary stan usera' });
});

test('applyDecision applies accepted „Na teraz" updates via the writer', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const path = await memory.appendToActiveSession({ type: 'user_message', content: 'x', timestamp: '2026-07-23T10:00:00.000Z' });
    await memory.writeNaTeraz([{ section: 'user', add: 'Stary stan usera' }]);
    const workflow = new SaveSessionWorkflow(memory);
    const decision = {
        action: 'archive',
        notes: [],
        brainUpdates: [
            { action: 'ADD', section: 'user', content: 'Jan testuje panel', accepted: true },
            { action: 'DELETE', section: 'user', oldContent: 'Stary stan usera', accepted: true },
            { action: 'ADD', section: 'environment', content: 'Odrzucone', accepted: false }
        ]
    };
    const prep = { sessionPath: path, messages: [], notes: [], brainUpdates: decision.brainUpdates };
    await workflow.applyDecision({ path }, prep, decision);

    const brain = files['.pkm-assistant/agents/jaskier/memory/brain.md'];
    t.true(brain.includes('- Jan testuje panel'));
    t.false(brain.includes('- Stary stan usera'), 'outdated entry removed');
    t.false(brain.includes('Odrzucone'), 'rejected update not applied');
});

// ─── prepareProposals przekazuje opcje streamu (onChunk / signal / watchdog) ───

/** Atrapa modelu, która najpierw kapie chunkami, potem kończy. Zapamiętuje, czy ją zatrzymano. */
interface ChunkSink { started?: boolean; stopped?: boolean }

function makeChunkingModel(responseText: string, sink: ChunkSink = {}, delayMs = 0): StreamChatModelLike {
    return {
        stopStream() { sink.stopped = true; },
        stream(_req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            sink.started = true;
            setTimeout(() => {
                if (sink.stopped) return;
                // Chunk niesie CAŁOŚĆ skumulowaną (kontrakt streamHelper) — deltę liczy helper.
                handlers.chunk({ choices: [{ message: { content: '{"new_' } }] });
                handlers.chunk({ choices: [{ message: { content: responseText } }] });
                handlers.done({ choices: [{ message: { content: responseText } }], usage: {} });
            }, delayMs);
        }
    };
}

test('prepareProposals karmi onChunk deltami ze streamu (znak życia dla modalu)', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const response = JSON.stringify({ new_notes: [{ name: 'x', description: 'd', type: 'user', content: 'c' }] });
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: makeChunkingModel(response),
    });

    const deltas: string[] = [];
    const prep = await workflow.prepareProposals(
        { path: 'x.md', messages: [{ role: 'user', content: 'hej' }] },
        { onChunk: (delta) => deltas.push(delta) }
    );

    t.true(prep.llmDriven, 'ścieżka LLM, nie regexy');
    t.is(deltas.length, 2, 'każdy chunk zgłasza znak życia');
    t.is(deltas[0], '{"new_');
    t.true(deltas[1].startsWith('notes'), 'druga delta to PRZYROST, nie cała treść od nowa');
});

test('prepareProposals honoruje AbortSignal — „Anuluj" nie udaje propozycji z regexów', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const sink: ChunkSink = {};
    const workflow = new SaveSessionWorkflow(memory, {
        // Model, który długo milczy — dokładnie ta sytuacja, w której user klika „Anuluj".
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: makeChunkingModel('{}', sink, 5000),
    });

    const controller = new AbortController();
    const pending = workflow.prepareProposals(
        { path: 'x.md', messages: [{ role: 'user', content: 'pamiętaj że Jan lubi krótkie raporty.' }] },
        { signal: controller.signal }
    );
    while (!sink.started) await new Promise(resolve => setTimeout(resolve, 1)); // czekamy aż strzał ruszy
    controller.abort();

    const error = await t.throwsAsync(pending);
    t.is((error as Error & { code?: string })?.code, 'aborted');
    t.true(sink.stopped, 'stream zatrzymany tą samą drogą co Stop w czacie');
});

test('zwykła awaria modelu daje notatki z regexów i mówi o błędzie, a pominięcie modelu już go nie pyta', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory, {
        agent: { name: 'Jaskier', save_session_prompt: FAKE_PROMPT },
        model: {
            stream(_req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
                setTimeout(() => handlers.error(new Error('HTTP 500')), 0);
            },
        },
    });

    const prep = await workflow.prepareProposals({
        path: 'x.md',
        messages: [{ role: 'user', content: 'pamiętaj że Jan lubi krótkie raporty.' }],
    });

    t.false(prep.llmDriven);
    t.is(prep.notes.length, 1, 'fallback regexowy zadziałał jak dotąd');
    t.is(prep.modelError?.message, 'HTTP 500');

    const skipped = await workflow.prepareProposals({ path: 'x.md', messages: [{ role: 'user', content: 'zwykłe zdanie' }] }, { skipModel: true });
    t.deepEqual([skipped.llmDriven, skipped.modelError, skipped.notes, skipped.handoff], [false, undefined, [], '']);
});

// ─── Poczekalnia rescue dołączona do propozycji /save session ───
//
// Kandydaci z brain/pending_rescue/ dołączają do TEJ SAMEJ listy `notes`, którą już renderuje
// SaveSessionModal, zamiast trafiać do brain/ bez review — accept tworzy notatkę (przez
// AgentMemory.acceptPendingRescue), reject i anulowanie modala mają swoje własne, odrębne
// zachowanie (patrz testy niżej).

test('prepareProposals dokłada kandydatów z poczekalni do listy notes', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.writePendingRescue({
        name: 'Jan lubi ciemny motyw', type: 'user', content: 'Jan lubi ciemny motyw w Obsidianie.',
        description: 'opis oryginalny',
    });
    const workflow = new SaveSessionWorkflow(memory);

    const prep = await workflow.prepareProposals({ path: 'x.md', messages: [] });

    t.is(prep.notes.length, 1);
    t.is(prep.notes[0].pendingFilename, 'user_jan_lubi_ciemny_motyw.md');
    t.is(prep.notes[0].content, 'Jan lubi ciemny motyw w Obsidianie.');
    const today = new Date().toISOString().slice(0, 10);
    t.true(prep.notes[0].description!.startsWith('['), 'pochodzenie widoczne jako prefiks w nawiasach');
    t.true(prep.notes[0].description!.includes(today), 'prefiks niesie datę kandydata');
    t.true(prep.notes[0].description!.endsWith('] opis oryginalny'));
    t.is(prep.notes[0].pendingOriginalDescription, 'opis oryginalny');
    t.true(prep.notes[0].accepted, 'domyślnie zaznaczony do akceptacji, jak zwykłe propozycje');
});

test('pending i zwykłe propozycje regexowe współistnieją na jednej liście', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.writePendingRescue({ name: 'z rescue', type: 'reference', content: 'kandydat z kompresji' });
    await memory.appendToActiveSession({
        type: 'user_message', content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-08-27T10:00:00.000Z',
    });
    const workflow = new SaveSessionWorkflow(memory);

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });

    t.is(prep.notes.length, 2);
    t.true(prep.notes.some(n => n.pendingFilename && n.content === 'kandydat z kompresji'));
    t.true(prep.notes.some(n => !n.pendingFilename && n.content === 'Jan lubi krótkie raporty.'));
});

test('padnięte listPendingRescue nie wywala prepareProposals — po prostu brak kandydatów w tej rundzie', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    (memory as unknown as { listPendingRescue: () => Promise<never> }).listPendingRescue =
        async () => { throw new Error('dysk niedostępny'); };
    const workflow = new SaveSessionWorkflow(memory);

    const prep = await workflow.prepareProposals({ path: 'x.md', messages: [] });
    t.deepEqual(prep.notes, []);
});

// Recenzja niezależna, item 9: `getBrain()` w `prepareProposals` (dodany wyłącznie po detekcję
// `brainLocale`) NIE istniał na ścieżce regexowej przed tą funkcją - bez try/catch pad odczytu
// (dysk sieciowy) przerywałby CAŁE `/save session` PRZED oknem review.
test.serial('padnięty getBrain() (detekcja brainLocale) NIE wywala prepareProposals — spada na język interfejsu', async t => {
    t.teardown(() => setLocale('en'));
    setLocale('pl');
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    (memory as unknown as { getBrain: () => Promise<never> }).getBrain =
        async () => { throw new Error('dysk sieciowy: odczyt niepewny'); };
    const workflow = new SaveSessionWorkflow(memory);

    const prep = await workflow.prepareProposals({
        path: 'x.md',
        messages: [{ role: 'user', content: 'pamiętaj że ten projekt to PKM Assistant plugin do Obsidiana.' }],
    });

    t.is(prep.notes.length, 1, 'regexowa propozycja mimo padniętego getBrain()');
    t.is(prep.notes[0].section, '## Bieżące', 'fallback na język interfejsu (PL) - nie wybuch');
});

test('applyDecision accept notatki-pending tworzy notatkę w brain/ i kasuje kandydata', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const pending = await memory.writePendingRescue({ name: 'do zaakceptowania', type: 'reference', content: 'tresc rescue' });
    const workflow = new SaveSessionWorkflow(memory);
    // Bez sesji aktywnej (agentMemory.activeSessionPath jest null) — applyDecision pomija
    // archiveActiveSession (sessionPath falsy). Test dotyczy WYŁĄCZNIE notatek z poczekalni.
    const prep = await workflow.prepareProposals({});

    const result = await workflow.applyDecision({}, prep, {
        action: 'archive', notes: prep.notes, brainUpdates: [],
    });

    t.is(result.notesCreated.length, 1);
    t.true(files[result.notesCreated[0].path].includes('tresc rescue'));
    t.deepEqual(await memory.listPendingRescue(), [], 'kandydat zniknął z poczekalni po accept');
    t.is((await memory.listBrainNotes()).length, 1);
    t.false(Object.prototype.hasOwnProperty.call(files, pending.path));
});

test('applyDecision reject notatki-pending (accepted:false) kasuje kandydata, brain/ bez zmian', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const pending = await memory.writePendingRescue({ name: 'do odrzucenia', type: 'reference', content: 'tresc rescue' });
    const workflow = new SaveSessionWorkflow(memory);
    const prep = await workflow.prepareProposals({});
    const decisionNotes = prep.notes.map(n => ({ ...n, accepted: false }));

    const result = await workflow.applyDecision({}, prep, {
        action: 'archive', notes: decisionNotes, brainUpdates: [],
    });

    t.is(result.notesCreated.length, 0);
    t.deepEqual(await memory.listPendingRescue(), [], 'odrzucony kandydat zniknął z poczekalni');
    t.deepEqual(await memory.listBrainNotes(), [], 'reject NIE tworzy notatki w brain/');
    t.false(Object.prototype.hasOwnProperty.call(files, pending.path));
});

test('anulowanie CAŁEGO modala zostawia poczekalnię nietkniętą', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const pending = await memory.writePendingRescue({ name: 'czeka dalej', type: 'reference', content: 'x' });
    const workflow = new SaveSessionWorkflow(memory);
    const prep = await workflow.prepareProposals({ path: 'x.md', messages: [] });

    const result = await workflow.applyDecision({ path: 'x.md', messages: [] }, prep, {
        action: 'cancel', notes: prep.notes, brainUpdates: [],
    });

    t.true(result.cancelled);
    t.is(result.notesCreated.length, 0);
    const stillPending = await memory.listPendingRescue();
    t.is(stillPending.length, 1, 'kandydat CZEKA na następną okazję — anulowanie nic nie rusza');
    t.is(stillPending[0].filename, pending.filename);
    t.deepEqual(await memory.listBrainNotes(), [], 'nic nie powstało w brain/');
});

test('user edytował opis w modalu — accept zapisuje wersję usera, nie prefiks pochodzenia', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.writePendingRescue({ name: 'x', type: 'reference', content: 'c', description: 'opis oryginalny' });
    const workflow = new SaveSessionWorkflow(memory);
    const prep = await workflow.prepareProposals({});
    // Symulacja edycji pola opisu w SaveSessionModal (`desc.addEventListener('input', ...)`).
    const editedNotes = prep.notes.map(n => ({ ...n, description: 'opis wpisany przez usera' }));

    const result = await workflow.applyDecision({}, prep, {
        action: 'archive', notes: editedNotes, brainUpdates: [],
    });

    t.true(files[result.notesCreated[0].path].includes('opis wpisany przez usera'));
    t.false(files[result.notesCreated[0].path].includes('z kompresji okna'), 'prefiks pochodzenia nie ląduje w finalnej notatce, gdy user nadpisał opis');
});

// ─── Pola pending przeżywają DOKŁADNIE spread SaveSessionModal ───

test('propozycja pending przeżywa dokładnie ten spread, którego używa SaveSessionModal.setProposals', async t => {
    // SaveSessionModal.ts: `this.notes = (payload.notes || []).map(note => ({ ...note,
    // accepted: note.accepted !== false }))` — TA SAMA transformacja, powtórzona tu 1:1.
    // Gdyby ktoś kiedyś zamienił ten spread na jawną rekonstrukcję pól (jak `_normalizeUpdate`
    // robi dziś dla `BrainUpdate` w tym samym pliku), a zapomniał o `pendingFilename`/
    // `pendingOriginalDescription`/`pendingPrefixedDescription` — ten test złapałby regresję
    // przez OBSERWOWALNY skutek: kandydat nie zniknąłby z poczekalni mimo accept.
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const pending = await memory.writePendingRescue({ name: 'x', type: 'reference', content: 'treść' });
    const workflow = new SaveSessionWorkflow(memory);
    const prep = await workflow.prepareProposals({});

    const throughModal = prep.notes.map(note => ({ ...note, accepted: note.accepted !== false }));
    t.is(throughModal[0].pendingFilename, pending.filename, 'spread modala zachowuje pole (kontrola pozytywna)');

    const result = await workflow.applyDecision({}, prep, {
        action: 'archive', notes: throughModal, brainUpdates: [],
    });

    t.is(result.notesCreated.length, 1);
    t.deepEqual(await memory.listPendingRescue(), [], 'accept po przejściu przez spread modala nadal kasuje kandydata z poczekalni');
    t.false(Object.prototype.hasOwnProperty.call(files, pending.path), 'brak ducha w poczekalni');
});

test('propozycja BEZ pendingFilename (rekonstrukcja pól a la _normalizeUpdate) tworzy DUPLIKAT i osiera kandydata — dokumentuje ryzyko z komentarza w SessionNote', async t => {
    // Kontrola negatywna: symuluje DOKŁADNIE tę przyszłą regresję, przed którą ostrzega
    // komentarz w `SaveSessionModal.SessionNote`. Test NIE sprawdza obrony (jej nie ma na
    // tym poziomie — to typ, nie runtime guard) — dokumentuje SKUTEK, żeby ktokolwiek
    // wprowadzający taką rekonstrukcję zobaczył w diffie testów, co realnie się psuje.
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const pending = await memory.writePendingRescue({ name: 'x', type: 'reference', content: 'treść' });
    const workflow = new SaveSessionWorkflow(memory);
    const prep = await workflow.prepareProposals({});

    // Rekonstrukcja NAZWANYCH pól, bez pendingFilename/pendingOriginalDescription/pendingPrefixedDescription.
    const rebuilt = prep.notes.map(n => ({
        name: n.name, section: n.section, description: n.description, content: n.content, accepted: n.accepted,
    }));

    const result = await workflow.applyDecision({}, prep, {
        action: 'archive', notes: rebuilt, brainUpdates: [],
    });

    t.is(result.notesCreated.length, 1, 'notatka POWSTAJE — ale przez zwykłą ścieżkę _createBrainNote, nie accept poczekalni');
    const stillPending = await memory.listPendingRescue();
    t.is(stillPending.length, 1, 'DUCH: kandydat zostaje w poczekalni na zawsze — dokładnie ryzyko z komentarza w SessionNote');
    t.is(stillPending[0].filename, pending.filename);
});

// ─── Kandydat bez name/filename nie wywala całego /save session ───

test('kandydat bez pól (obca implementacja listPendingRescue) nie wywala prepareProposals', async t => {
    const { vault } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    await memory.appendToActiveSession({
        type: 'user_message', content: 'pamiętaj że Jan lubi krótkie raporty.',
        timestamp: '2026-08-27T10:00:00.000Z',
    });
    // Obca implementacja `listPendingRescue` (albo plik uszkodzony na dysku) — kandydat BEZ
    // name i BEZ filename. `p.name || p.filename.replace(...)` rzuciłby TypeError bez tego
    // zabezpieczenia.
    (memory as unknown as { listPendingRescue: () => Promise<Array<Record<string, unknown>>> }).listPendingRescue =
        async () => [{}];
    const workflow = new SaveSessionWorkflow(memory);

    const prep = await workflow.prepareProposals({ path: memory.activeSessionPath });

    t.is(prep.notes.length, 1, 'malformed kandydat pending pominięty — zwykła propozycja sesji PRZEŻYWA');
    t.is(prep.notes[0].content, 'Jan lubi krótkie raporty.');
});

test('SaveSessionWorkflow does not rewrite brain.md when index is already current', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    await memory.rebuildBrainIndex();
    const changed = await workflow._applyBrainUpdates();
    const firstBrain = files['.pkm-assistant/agents/jaskier/memory/brain.md'];
    const changedAgain = await workflow._applyBrainUpdates();
    const secondBrain = files['.pkm-assistant/agents/jaskier/memory/brain.md'];

    t.false(changed);
    t.false(changedAgain);
    t.is(secondBrain, firstBrain);
});

// ── Frontmatter notatki musi przeżyć YAML parser pluginu ──────────
//
// Na 248 notatek pamięci załogi 9 miało frontmatter, którego YAML nie
// parsuje — Obsidian odrzuca wtedy CAŁY nagłówek i notatka znika dla wszystkiego,
// co filtruje po `type`/`created`.
//
// W tym module żyją CZTERY pisarze nagłówka notatki i dwie różne szkoły:
//   • `AgentMemory.ts:1207` (`quote`) i `ArchiveWorkflow.ts:981` (`safe`) —
//     `JSON.stringify`, czyli poprawny cytowany skalar YAML;
//   • `SaveSessionWorkflow.ts:648` (`_frontmatterValue`) i `MigrationV3.ts:330`
//     (`escapeFrontmatter`) — wartość NIECYTOWANA, a jedyna obrona to okaleczenie
//     dwukropka (`':' → ' -'`).
//
// Rodzina druga przepuszcza wszystkie pozostałe znaki-wskaźniki YAML. Zmierzone
// parserem, nie wydedukowane: opis zaczynający się od backticka albo `*` wywala
// parsowanie, a opis od `#` cicho wychodzi jako `null` (reszta linii to komentarz).
// Dwukropek w środku zdania jest przy okazji trwale przepisywany na ` -`, więc
// treść usera nie wraca taka, jaka weszła.
//
// `SaveSessionWorkflow` pisze nagłówek notatki z save_session przez `JSON.stringify`
// (ta sama szkoła co `AgentMemory`), więc ten test pilnuje regresji.
test('nagłówek notatki z save_session przeżywa własny parser pluginu (round-trip)', async t => {
    const { vault, files } = makeVault();
    const memory = asMemory(new AgentMemory(vault, 'Jaskier'));
    const workflow = new SaveSessionWorkflow(memory);

    // Opisy pisze model przy zamykaniu sesji — backtick i gwiazdka to jego codzienność.
    const opis = '`memory_save` zapisuje od razu: bez pytania';

    const { path } = await workflow._createBrainNote({
        name: 'zapis pamieci',
        description: opis,
        type: 'agent_rule',
        content: 'tresc',
    });

    const { frontmatter } = parseFrontmatter(files[path]);
    const fm = frontmatter as { description?: unknown; type?: unknown } | null;

    t.truthy(fm, 'nagłówek w ogóle się parsuje');
    t.is(fm?.type, 'agent_rule', 'pola za opisem nie giną');
    t.is(fm?.description, opis, 'opis wraca dokładnie taki, jaki wszedł');
});

test('kontrola: pisarz z AgentMemory (JSON.stringify) ten sam opis przenosi bez szwanku', t => {
    const opis = '`memory_save` zapisuje od razu: bez pytania';
    // 1:1 helper `quote` z AgentMemory.ts:1207 — druga szkoła w tym samym module.
    const quote = (v: unknown) => JSON.stringify(String(v || '').slice(0, 1000));
    const { frontmatter } = parseFrontmatter(
        `---\nname: "test"\ndescription: ${quote(opis)}\ntype: agent_rule\n---\n\ntresc\n`,
    );
    const fm = frontmatter as { description?: unknown; type?: unknown } | null;

    t.is(fm?.description, opis, 'to jest wzorzec, do którego pin wyżej równa');
    t.is(fm?.type, 'agent_rule');
});
