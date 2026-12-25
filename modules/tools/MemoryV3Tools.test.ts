import test from 'ava';
import { AgentMemory } from '../memory/AgentMemory.js';
import { createMemorySaveTool } from './MemorySaveTool.js';
import { createMemoryDeleteTool } from './MemoryDeleteTool.js';
// ⚠️ `t` to obiekt asercji AVA — i18n importujemy bez niego (tu potrzebny tylko przełącznik locale).
import { setLocale, getLocale } from '../../core/i18n/index.js';
import type { MemorySavePlugin } from './MemorySaveTool.js';
import type { MemoryDeletePlugin } from './MemoryDeleteTool.js';

/** Wynik narzedzia pamieci czytany w asercjach — pola typowane POD UZYCIE w tym pliku. */
type MemRes = {
    success?: boolean;
    code?: string;
    path?: string;
    filename?: string;
    ephemeral?: boolean;
    section?: string;
    error?: string;
    /** Zmiana zatwierdzona, ale indeks brain.md nie odświeżony. */
    index_stale?: boolean;
    warning?: string;
};
// NOTE: memory_read został wchłonięty przez narzędzie `read` (scope=memory).
// Testy odczytu pamięci żyją teraz w ReadTool.test.js.

function makeVault(initialFiles: Record<string, string> = {}, initialFolders: string[] = []) {
    const files: Record<string, string> = { ...initialFiles };
    const folders = new Set(initialFolders);

    const parentFoldersFor = (path: string) => {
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
        folders,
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

function brain(agent: string = 'Jaskier') {
    return `# Brain: ${agent}

## User

## Preferencje

## Ustalenia

## Bieżące
`;
}

function makePlugin(
    agentMemory: AgentMemory,
    activeName: string = agentMemory.agentName,
    memories: Record<string, AgentMemory> = {},
): MemorySavePlugin & MemoryDeletePlugin {
    return {
        agentManager: {
            getActiveMemory: () => agentMemory,
            getActiveAgent: () => ({ name: activeName }),
            getAgentMemory: (name: string) => memories[name] || (name === agentMemory.agentName ? agentMemory : null),
        },
    } as unknown as MemorySavePlugin & MemoryDeletePlugin;
}

function noteArgs(overrides: Record<string, unknown> = {}) {
    return {
        name: 'Jan direct feedback',
        description: 'Jan wants direct, concrete feedback',
        type: 'user',
        content: 'Jan prefers direct feedback without cheerleading.',
        why: 'Past sessions showed cheerleading mode is noisy.',
        how_to_apply: 'Be warm, but concrete and honest.',
        ...overrides,
    };
}

test('memory_save creates a new brain note and refreshes brain.md index', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemorySaveTool().execute(noteArgs(), null, makePlugin(memory)) as MemRes;

    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_jan_direct_feedback.md';
    t.true(result.success);
    t.is(result.path, notePath);
    t.true(Object.prototype.hasOwnProperty.call(files, notePath));
    t.true(files[brainPath].includes('## User'));
    t.true(files[brainPath].includes('[[brain/user_jan_direct_feedback.md]]'));
    t.true(files[brainPath].includes('Jan wants direct, concrete feedback'));
});

test('memory_save ephemeral accepts only shared fields while durable mode validates its required fields', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');
    const tool = createMemorySaveTool();

    t.deepEqual(tool.inputSchema.required, [], 'no schema-required fields are exclusive to durable notes');

    const ephemeral = await tool.execute({ ephemeral: true, content: 'Testing a current task' }, null, makePlugin(memory)) as MemRes;
    t.true(ephemeral.success);
    t.true(ephemeral.ephemeral);
    t.true(files[brainPath].includes('Testing a current task'));

    const durableMissingFields = await tool.execute({ content: 'Incomplete durable note' }, null, makePlugin(memory)) as MemRes;
    t.false(durableMissingFields.success);
    t.is(durableMissingFields.code, 'validation_error');
    t.truthy(durableMissingFields.error);
    t.is(Object.keys(files).filter(path => path.includes('/memory/brain/')).length, 0);

    const durable = await tool.execute(noteArgs(), null, makePlugin(memory)) as MemRes;
    t.true(durable.success);
    t.true(Object.prototype.hasOwnProperty.call(files, durable.path || ''));
});

test('memory_save refuses to overwrite an existing brain note', async t => {
    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_jan_direct_feedback.md';
    const { vault, files } = makeVault({
        '.pkm-assistant/agents/jaskier/memory/brain.md': brain(),
        [notePath]: 'existing',
    });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemorySaveTool().execute(noteArgs(), null, makePlugin(memory)) as MemRes;

    t.false(result.success);
    t.is(result.code, 'note_already_exists');
    t.is(files[notePath], 'existing');
});

test('memory_save rejects invalid note type before writing a brain note', async t => {
    const { vault, files } = makeVault({
        '.pkm-assistant/agents/jaskier/memory/brain.md': brain(),
    });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemorySaveTool().execute(
        noteArgs({ type: 'other_memory' }),
        null,
        makePlugin(memory)
    ) as MemRes;

    t.false(result.success);
    t.is(result.code, 'validation_error');
    t.false(Object.keys(files).some(path => path.includes('/memory/brain/other_memory')));
});

test('memory_save writes only to current agent brain folder', async t => {
    const { vault, files } = makeVault({
        '.pkm-assistant/agents/tola/memory/brain.md': brain('Tola'),
        '.pkm-assistant/agents/jaskier/memory/brain.md': brain('Jaskier'),
    });
    const memory = new AgentMemory(vault, 'Tola');

    const result = await createMemorySaveTool().execute(noteArgs({ name: 'Tola voice' }), null, makePlugin(memory, 'Tola')) as MemRes;

    t.true(result.success);
    t.true(Object.prototype.hasOwnProperty.call(files, '.pkm-assistant/agents/tola/memory/brain/user_tola_voice.md'));
    t.false(Object.prototype.hasOwnProperty.call(files, '.pkm-assistant/agents/jaskier/memory/brain/user_tola_voice.md'));
});

test('memory_save uses invocation agent memory when active agent changes', async t => {
    const { vault, files } = makeVault({
        '.pkm-assistant/agents/tola/memory/brain.md': brain('Tola'),
        '.pkm-assistant/agents/jaskier/memory/brain.md': brain('Jaskier'),
    });
    const activeMemory = new AgentMemory(vault, 'Tola');
    const invocationMemory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemorySaveTool().execute(
        { ...noteArgs({ name: 'Snapshot owner' }), _invocationAgentName: 'Jaskier' },
        null,
        makePlugin(activeMemory, 'Tola', { Jaskier: invocationMemory, Tola: activeMemory })
    ) as MemRes;

    t.true(result.success);
    t.true(Object.prototype.hasOwnProperty.call(files, '.pkm-assistant/agents/jaskier/memory/brain/user_snapshot_owner.md'));
    t.false(Object.prototype.hasOwnProperty.call(files, '.pkm-assistant/agents/tola/memory/brain/user_snapshot_owner.md'));
});

test('memory_delete removes one matching brain note and refreshes brain.md index', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const notePath = `${base}/brain/user_jan_direct.md`;
    const { vault, files } = makeVault({
        [`${base}/brain.md`]: brain(),
        [notePath]: `---
name: Jan direct
description: direct feedback preference
type: user
created: 2026-05-24
---
Jan prefers direct feedback.
`,
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    await memory.rebuildBrainIndex();
    t.true(files[`${base}/brain.md`].includes('user_jan_direct.md'));

    const result = await createMemoryDeleteTool().execute(
        { fact: 'direct feedback preference' },
        null,
        makePlugin(memory)
    ) as MemRes;

    t.true(result.success, JSON.stringify(result));
    t.is(result.filename, 'user_jan_direct.md');
    t.false(Object.prototype.hasOwnProperty.call(files, notePath));
    t.false(files[`${base}/brain.md`].includes('user_jan_direct.md'));
});

test('memory_delete matches note identity only, not the full body', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const notePath = `${base}/brain/user_jan.md`;
    const { vault, files } = makeVault({
        [`${base}/brain.md`]: brain(),
        [notePath]: `---
name: Jan
description: podstawowe fakty o userze
type: user
created: 2026-05-24
---
Jan mieszka w Warszawie i pracuje nad pluginem.
`,
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    await memory.rebuildBrainIndex();

    // The phrase only appears inside the note body — identity-only matching must NOT delete it.
    const result = await createMemoryDeleteTool().execute(
        { fact: 'mieszka w Warszawie' },
        null,
        makePlugin(memory)
    ) as MemRes;

    t.false(result.success);
    t.is(result.code, 'note_not_found');
    t.true(Object.prototype.hasOwnProperty.call(files, notePath));
});

test('memory_delete refuses ambiguous matches instead of deleting multiple notes', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain.md`]: brain(),
        [`${base}/brain/user_first.md`]: `---
name: First
description: duplicate topic
type: user
created: 2026-05-24
---
One duplicate topic.
`,
        [`${base}/brain/user_second.md`]: `---
name: Second
description: duplicate topic
type: user
created: 2026-05-24
---
Another duplicate topic.
`,
    });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemoryDeleteTool().execute(
        { fact: 'duplicate topic' },
        null,
        makePlugin(memory)
    ) as MemRes;

    t.false(result.success);
    t.is(result.code, 'ambiguous_match');
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_first.md`));
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_second.md`));
});

test('memory_delete refuses project_context notes so completed projects go through archive review', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const notePath = `${base}/brain/project_done.md`;
    const { vault, files } = makeVault({
        [`${base}/brain.md`]: brain(),
        [notePath]: `---
name: Done
description: completed project
type: project_context
created: 2026-05-24
---
Projekt jest zakończony.
`,
    });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemoryDeleteTool().execute(
        { fact: 'completed project' },
        null,
        makePlugin(memory)
    ) as MemRes;

    t.false(result.success);
    t.is(result.code, 'project_archive_required');
    t.true(Object.prototype.hasOwnProperty.call(files, notePath));
});

// ─── parallel memory_save through the per-path write queue ───

test('two parallel memory_save (different names) both land + index lists both', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    // Widen the read→write window so a missing lock would drop one note from the index.
    const origWrite = vault.adapter.write;
    vault.adapter.write = async (p, c) => {
        await new Promise(r => setTimeout(r, 1));
        return origWrite(p, c);
    };
    const memory = new AgentMemory(vault, 'Jaskier');
    const tool = createMemorySaveTool();

    const [r1, r2] = await Promise.all([
        tool.execute(noteArgs({ name: 'Alpha fact', content: 'Alpha content' }), null, makePlugin(memory)),
        tool.execute(noteArgs({ name: 'Beta fact', content: 'Beta content' }), null, makePlugin(memory)),
    ]);

    t.true(r1.success);
    t.true(r2.success);
    const alphaPath = '.pkm-assistant/agents/jaskier/memory/brain/user_alpha_fact.md';
    const betaPath = '.pkm-assistant/agents/jaskier/memory/brain/user_beta_fact.md';
    t.true(Object.prototype.hasOwnProperty.call(files, alphaPath));
    t.true(Object.prototype.hasOwnProperty.call(files, betaPath));
    // The index (brain.md) must list BOTH notes — the serialized rebuild cannot lose one.
    t.true(files[brainPath].includes('[[brain/user_alpha_fact.md]]'));
    t.true(files[brainPath].includes('[[brain/user_beta_fact.md]]'));
});

test('two parallel memory_save (same name) → exactly one file, other gets note_already_exists', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const origWrite = vault.adapter.write;
    vault.adapter.write = async (p, c) => {
        await new Promise(r => setTimeout(r, 1));
        return origWrite(p, c);
    };
    const memory = new AgentMemory(vault, 'Jaskier');
    const tool = createMemorySaveTool();

    const results = await Promise.all([
        tool.execute(noteArgs({ name: 'Same fact', content: 'first' }), null, makePlugin(memory)),
        tool.execute(noteArgs({ name: 'Same fact', content: 'second' }), null, makePlugin(memory)),
    ]);

    const succeeded = results.filter(r => r.success);
    const refused = results.filter(r => !r.success && r.code === 'note_already_exists');
    t.is(succeeded.length, 1);
    t.is(refused.length, 1);
    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_same_fact.md';
    t.true(Object.prototype.hasOwnProperty.call(files, notePath));
});

// ─── memory_save {ephemeral} → „Na teraz" section (the create-only exception) ───

test('memory_save ephemeral writes to „Na teraz" instead of a brain/ note', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemorySaveTool().execute(
        { ephemeral: true, section: 'user', content: 'User testuje dziś panel' },
        null,
        makePlugin(memory)
    ) as MemRes;

    t.true(result.success);
    t.true(result.ephemeral);
    t.is(result.section, 'user');
    t.true(files[brainPath].includes('## Na teraz: User'));
    t.true(files[brainPath].includes('- User testuje dziś panel'));
    // No brain/ note was created — this is NOT the create-only path.
    const brainDir = '.pkm-assistant/agents/jaskier/memory/brain/';
    t.false(Object.keys(files).some(p => p.startsWith(brainDir)), 'no brain/ note created');
});

test('memory_save ephemeral remove purges an outdated „Na teraz" entry', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');
    const tool = createMemorySaveTool();

    await tool.execute({ ephemeral: true, section: 'environment', content: 'Stary stan projektu' }, null, makePlugin(memory));
    // update in one call: remove outdated + add fresh
    const result = await tool.execute(
        { ephemeral: true, section: 'environment', remove: 'Stary stan projektu', content: 'Nowy stan projektu' },
        null,
        makePlugin(memory)
    ) as MemRes;

    t.true(result.success);
    t.false(files[brainPath].includes('- Stary stan projektu'));
    t.true(files[brainPath].includes('- Nowy stan projektu'));
});

test('memory_save ephemeral rejects an empty op and a bad section', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');
    const tool = createMemorySaveTool();

    const empty = await tool.execute({ ephemeral: true, section: 'user' }, null, makePlugin(memory)) as MemRes;
    t.false(empty.success);
    t.is(empty.code, 'validation_error');

    const badSection = await tool.execute({ ephemeral: true, section: 'nonsense', content: 'x' }, null, makePlugin(memory)) as MemRes;
    t.false(badSection.success);
    t.is(badSection.code, 'validation_error');
});

// ── stopka notatki (Dlaczego / Jak stosować) idzie z i18n ──────────
// Wcześniej `**Why:** Not specified yet.` / `**How to apply:** …` były wpisane na sztywno
// w DWÓCH miejscach (MemorySaveTool + AgentMemory._buildBrainNoteContent) i lądowały
// po angielsku w vaulcie usera niezależnie od języka UI.
// ⚠️ test.serial + przywrócenie locale — `setLocale` to globalny stan modułu i18n.

test.serial('stopka notatki brain/ jest w języku UI (pl vs en) — obie ścieżki zapisu', async t => {
    const przedLocale = getLocale();
    try {
        const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
        const { vault, files } = makeVault({ [brainPath]: brain() });
        const memory = new AgentMemory(vault, 'Jaskier');

        // ── PL ──
        setLocale('pl');
        // Ścieżka 1: narzędzie agenta (bez why/how → domyślne zdania).
        await createMemorySaveTool().execute(
            noteArgs({ name: 'Notka PL', why: '', how_to_apply: '' }), null, makePlugin(memory),
        );
        const pathPl = '.pkm-assistant/agents/jaskier/memory/brain/user_notka_pl.md';
        t.true(files[pathPl].includes('**Dlaczego:** Jeszcze nieokreślone.'));
        t.true(files[pathPl].includes('**Jak stosować:** Użyj, gdy pasuje do bieżącej rozmowy.'));
        t.false(files[pathPl].includes('**Why:**'), 'przy locale pl nie może zostać angielska etykieta');

        // Ścieżka 2: ratunek pamięci przy kompresji okna (AgentMemory.writeBrainNote).
        const ratunekPl = await memory.writeBrainNote({
            name: 'Ratunek PL', description: 'opis', type: 'reference', content: 'treść',
        });
        t.true(files[ratunekPl.path].includes('**Dlaczego:**'));
        t.true(files[ratunekPl.path].includes('**Jak stosować:**'));

        // ── EN ──
        setLocale('en');
        await createMemorySaveTool().execute(
            noteArgs({ name: 'Note EN', why: '', how_to_apply: '' }), null, makePlugin(memory),
        );
        const pathEn = '.pkm-assistant/agents/jaskier/memory/brain/user_note_en.md';
        t.true(files[pathEn].includes('**Why:** Not specified yet.'));
        t.true(files[pathEn].includes('**How to apply:** Use this when it is relevant to the current conversation.'));

        const ratunekEn = await memory.writeBrainNote({
            name: 'Rescue EN', description: 'desc', type: 'reference', content: 'body',
        });
        t.true(files[ratunekEn.path].includes('**Why:**'));
        t.true(files[ratunekEn.path].includes('**How to apply:**'));

        // Jawne why/how od modelu przechodzą verbatim w obu językach.
        setLocale('pl');
        await createMemorySaveTool().execute(
            noteArgs({ name: 'Notka wlasna', why: 'bo tak', how_to_apply: 'wtedy i wtedy' }), null, makePlugin(memory),
        );
        const wlasna = files['.pkm-assistant/agents/jaskier/memory/brain/user_notka_wlasna.md'];
        t.true(wlasna.includes('**Dlaczego:** bo tak'));
        t.true(wlasna.includes('**Jak stosować:** wtedy i wtedy'));
    } finally {
        setLocale(przedLocale);
    }
});

// ── rozwiązywanie pamięci jest FAIL-CLOSED ──
// Tożsamość z runtime (`_invocationAgentName`) bez wpisu w `agentMemories` — dzieje się przy
// biegu suba w tle po przełączeniu agenta i po skasowaniu agenta w trakcie biegu. Fallback na
// `getActiveMemory()` w tej sytuacji pisałby do CUDZEGO katalogu `brain/`.

test('memory_save z nieznaną tożsamością odmawia zamiast pisać do cudzej pamięci', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');
    const before = Object.keys(files).length;

    const result = await createMemorySaveTool().execute(
        noteArgs({ _invocationAgentName: 'Skasowany' }), null, makePlugin(memory),
    ) as MemRes;

    t.false(result.success);
    t.is(Object.keys(files).length, before, 'żaden plik nie mógł powstać w pamięci Jaskra');
});

test('memory_delete z nieznaną tożsamością odmawia zamiast kasować u kogoś innego', async t => {
    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_jan.md';
    const { vault, files } = makeVault({
        '.pkm-assistant/agents/jaskier/memory/brain.md': brain(),
        [notePath]: '---\nname: Jan\ntype: user\n---\ntreść',
    });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemoryDeleteTool().execute(
        { fact: 'Jan', _invocationAgentName: 'Skasowany' }, null, makePlugin(memory),
    ) as MemRes;

    t.false(result.success);
    t.true(Object.prototype.hasOwnProperty.call(files, notePath), 'notatka Jaskra musi przeżyć');
});

// ── zmiana zatwierdzona ≠ indeks odświeżony ──
// `rebuildBrainIndex` (gotcha 9 w `modules/memory/CLAUDE.md`) jest FAIL-CLOSED: odczyt
// `'unknown'` rzuca zamiast nadpisać brain.md. Gdyby rebuild siedział w tym samym `try` co
// zapis/kasacja, jego pad zamieniałby UDANĄ operację w `{success:false}` — model ponawiałby
// zapis (i odbijał się o create-only) albo słyszałby „nie skasowałem" o pliku, którego już nie ma.

test('memory_save z padniętym rebuildem melduje sukces + index_stale (notatka JEST na dysku)', async t => {
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');
    // Atrapa: przebudowa indeksu pada (fail-closed przy `probeFile → 'unknown'`).
    memory.rebuildBrainIndex = async () => { throw new Error('brain.md: odczyt niepewny'); };

    const result = await createMemorySaveTool().execute(noteArgs(), null, makePlugin(memory)) as MemRes;

    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_jan_direct_feedback.md';
    t.true(Object.prototype.hasOwnProperty.call(files, notePath), 'notatka realnie powstała');
    t.true(result.success, 'zapis się udał, więc meldunek to sukces');
    t.true(result.index_stale, 'ale indeks brain.md nie został odświeżony');
    t.is(typeof result.warning, 'string');
    t.not(result.warning, '');
});

test('memory_delete z padniętym rebuildem melduje sukces + index_stale (plik JUŻ skasowany)', async t => {
    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_jan.md';
    const { vault, files } = makeVault({
        '.pkm-assistant/agents/jaskier/memory/brain.md': brain(),
        [notePath]: '---\nname: Jan\ntype: user\n---\ntreść',
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    memory.rebuildBrainIndex = async () => { throw new Error('brain.md: odczyt niepewny'); };

    const result = await createMemoryDeleteTool().execute(
        { fact: 'Jan' }, null, makePlugin(memory),
    ) as MemRes;

    t.false(Object.prototype.hasOwnProperty.call(files, notePath), 'plik realnie zniknął');
    t.true(result.success, 'kasacja się udała, więc meldunek to sukces');
    t.true(result.index_stale);
    t.is(typeof result.warning, 'string');
    t.not(result.warning, '');
});


for (const ephemeral of [true, 'true', false]) test(`memory_save approval target matches the file written: ${String(ephemeral)} (${typeof ephemeral})`, async t => {
    const { MCPClient } = await import('./MCPClient.js');
    const { describeToolEffect } = await import('./toolEffects.js');
        const brainPath = '.pkm-assistant/agents/custom/memory/brain.md';
        const notePath = '.pkm-assistant/agents/custom/memory/brain/user_jan_direct_feedback.md';
        const { vault, files } = makeVault({ [brainPath]: brain() });
        const memory = new AgentMemory(vault, 'Jaskier');
        memory.paths.brain = brainPath;
        memory.paths.brainNotes = '.pkm-assistant/agents/custom/memory/brain';
        const base = makePlugin(memory);
        const agent = { name: 'Jaskier' };
        let approved: unknown;
        const manager = { ...base.agentManager, getAgent: () => agent, getActiveAgent: () => agent };
        const plugin = { agentManager: manager, permissionSystem: { requiresApproval: () => true },
            approvalManager: { requestApproval: async (request: { targetPath: unknown }) => { approved = request.targetPath; return { result: 'approve' }; } } };
        const tool = createMemorySaveTool();
        const client = new MCPClient(null as never, plugin as never, { getTool: () => tool } as never);
        const args = noteArgs({ ephemeral });
        const result = await client.executeToolCall({ name: 'memory_save', arguments: args }, 'Jaskier') as MemRes;
        const expected = ephemeral ? brainPath : notePath;
        t.true(result.success);
        t.is(approved, expected);
        t.is(result.path, expected);
        t.true(files[expected].includes(ephemeral ? args.content : 'Jan wants direct'));
        t.is(describeToolEffect('memory_save', args, result)?.targets[0]?.path, expected);
});


test('memory_save refuses a changed memory target after approval', async t => {
    const { MCPClient } = await import('./MCPClient.js');
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const otherPath = '.pkm-assistant/agents/inna/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain(), [otherPath]: brain('Inna') });
    const original = new AgentMemory(vault, 'Jaskier');
    const other = new AgentMemory(vault, 'Inna');
    let current = original;
    let approved: unknown;
    const agent = { name: 'Jaskier' };
    const plugin = { agentManager: { getAgent: () => agent, getActiveAgent: () => agent, getAgentMemory: () => current },
        permissionSystem: { requiresApproval: () => true },
        approvalManager: { requestApproval: async (request: { targetPath: unknown }) => { approved = request.targetPath; current = other; return { result: 'approve' }; } } };
    const client = new MCPClient(null as never, plugin as never, { getTool: () => createMemorySaveTool() } as never);
    const result = await client.executeToolCall({ name: 'memory_save', arguments: { ephemeral: true, content: 'test zmiany' } }, 'Jaskier') as MemRes;
    t.is(approved, brainPath);
    t.false(result.success);
    t.is(files[otherPath], brain('Inna'));
});


test('memory_save ledger tracks the saved target for string true', async t => {
    const { describeToolEffect } = await import('./toolEffects.js');
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const { vault, files } = makeVault({ [brainPath]: brain() });
    const memory = new AgentMemory(vault, 'Jaskier');
    const args = { ephemeral: 'true', content: 'Ledger test' };
    const result = await createMemorySaveTool().execute(args, null, makePlugin(memory));
    t.true(result.success);
    t.true(files[brainPath].includes('Ledger test'));
    t.deepEqual(describeToolEffect('memory_save', args, result)?.targets, [{ kind: 'memory-file', path: brainPath }]);
});

test('K1B-01: always-approve on ephemeral memory_save does NOT auto-approve RED memory_delete', async t => {
    const { MCPClient } = await import('./MCPClient.js');
    const { ApprovalManager, PermissionSystem } = await import('../../core/index.js');
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_jan.md';
    const { vault, files } = makeVault({
        [brainPath]: brain(),
        [notePath]: '---\nname: Jan\ntype: user\n---\nTajne',
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const saveTool = createMemorySaveTool();
    const deleteTool = createMemoryDeleteTool();
    const agent = { name: 'Jaskier' };
    const approvalManager = new ApprovalManager({}, { storage: {} });
    const asked: string[] = [];
    approvalManager.setApprovalHandler((_app, action) => {
        asked.push(String(action.toolName));
        return action.toolName === 'memory_save' ? { result: 'always' } : { result: 'deny', reason: 'no delete' };
    });
    const plugin = {
        agentManager: {
            getAgent: () => agent,
            getActiveAgent: () => agent,
            getAgentMemory: () => memory,
            getActiveMemory: () => memory,
        },
        permissionSystem: new PermissionSystem(vault, {}),
        approvalManager,
    };
    const tools: Record<string, unknown> = { memory_save: saveTool, memory_delete: deleteTool };
    const client = new MCPClient(null as never, plugin as never, { getTool: (n: string) => tools[n] ?? null } as never);

    const saved = await client.executeToolCall(
        { name: 'memory_save', arguments: { ephemeral: true, content: 'Lubi kawę' } },
        'Jaskier',
    ) as MemRes;
    t.true(saved.success);
    t.deepEqual(asked, ['memory_save']);

    const deleted = await client.executeToolCall(
        { name: 'memory_delete', arguments: { fact: 'Jan' } },
        'Jaskier',
    ) as MemRes & { isError?: boolean };
    t.true(deleted.isError);
    t.deepEqual(asked, ['memory_save', 'memory_delete']);
    t.true(Object.prototype.hasOwnProperty.call(files, notePath), 'notatka nie może zostać usunięta bez pytania');
});

test('K1B-01: always-approve on memory_delete(fact A) does NOT auto-approve memory_delete(fact B)', async t => {
    const { MCPClient } = await import('./MCPClient.js');
    const { ApprovalManager, PermissionSystem } = await import('../../core/index.js');
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const noteA = '.pkm-assistant/agents/jaskier/memory/brain/user_jan.md';
    const noteB = '.pkm-assistant/agents/jaskier/memory/brain/user_tola.md';
    const { vault, files } = makeVault({
        [brainPath]: brain(),
        [noteA]: '---\nname: Jan\ntype: user\n---\nA',
        [noteB]: '---\nname: Tola\ntype: user\n---\nB',
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const deleteTool = createMemoryDeleteTool();
    const agent = { name: 'Jaskier' };
    const approvalManager = new ApprovalManager({}, { storage: {} });
    const askedFacts: string[] = [];
    approvalManager.setApprovalHandler((_app, action) => {
        const fact = String(action.memoryContent ?? '');
        askedFacts.push(fact);
        return fact === 'Jan' ? { result: 'always' } : { result: 'deny', reason: 'keep B' };
    });
    const plugin = {
        agentManager: {
            getAgent: () => agent,
            getActiveAgent: () => agent,
            getAgentMemory: () => memory,
            getActiveMemory: () => memory,
        },
        permissionSystem: new PermissionSystem(vault, {}),
        approvalManager,
    };
    const client = new MCPClient(null as never, plugin as never, { getTool: (n: string) => (n === 'memory_delete' ? deleteTool : null) } as never);

    const delA = await client.executeToolCall({ name: 'memory_delete', arguments: { fact: 'Jan' } }, 'Jaskier') as MemRes;
    t.true(delA.success);
    t.false(Object.prototype.hasOwnProperty.call(files, noteA));

    const delB = await client.executeToolCall({ name: 'memory_delete', arguments: { fact: 'Tola' } }, 'Jaskier') as MemRes & { isError?: boolean };
    t.true(delB.isError);
    t.true(Object.prototype.hasOwnProperty.call(files, noteB), 'inna notatka nie może zostać skasowana po zgodzie na Jan');
    t.deepEqual(askedFacts, ['Jan', 'Tola']);
});

test('K1B-01: ambiguous legacy rule memory.write::.../brain.md does NOT auto-approve memory_delete or memory_save', async t => {
    const { MCPClient } = await import('./MCPClient.js');
    const { ApprovalManager, PermissionSystem } = await import('../../core/index.js');
    const brainPath = '.pkm-assistant/agents/jaskier/memory/brain.md';
    const notePath = '.pkm-assistant/agents/jaskier/memory/brain/user_jan.md';
    const { vault, files } = makeVault({
        [brainPath]: brain(),
        [notePath]: '---\nname: Jan\ntype: user\n---\nTajne',
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const saveTool = createMemorySaveTool();
    const deleteTool = createMemoryDeleteTool();
    const agent = { name: 'Jaskier' };
    const approvalManager = new ApprovalManager({}, {
        storage: { alwaysApprovedRules: { Jaskier: [`memory.write::${brainPath}`] } },
    });
    const asked: string[] = [];
    approvalManager.setApprovalHandler((_app, action) => {
        asked.push(String(action.toolName));
        return { result: 'deny', reason: 'legacy ambiguous' };
    });
    const plugin = {
        agentManager: {
            getAgent: () => agent,
            getActiveAgent: () => agent,
            getAgentMemory: () => memory,
            getActiveMemory: () => memory,
        },
        permissionSystem: new PermissionSystem(vault, {}),
        approvalManager,
    };
    const tools: Record<string, unknown> = { memory_save: saveTool, memory_delete: deleteTool };
    const client = new MCPClient(null as never, plugin as never, { getTool: (n: string) => tools[n] ?? null } as never);

    const del = await client.executeToolCall({ name: 'memory_delete', arguments: { fact: 'Jan' } }, 'Jaskier') as MemRes & { isError?: boolean };
    t.true(del.isError);
    t.true(Object.prototype.hasOwnProperty.call(files, notePath));

    const sav = await client.executeToolCall({ name: 'memory_save', arguments: { ephemeral: true, content: 'X' } }, 'Jaskier') as MemRes & { isError?: boolean };
    t.true(sav.isError);
    t.deepEqual(asked, ['memory_delete', 'memory_save']);
});

test('memory_delete przyjmuje ścieżkę ze spisu ("brain/plik.md") i kasuje dokładnie tę notatkę', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const note = (name: string) => `---\nname: ${name}\ndescription: ${name}\ntype: user\ncreated: 2026-05-24\n---\n${name}\n`;
    const { vault, files } = makeVault({
        [`${base}/brain.md`]: brain(),
        [`${base}/brain/jan.md`]: note('Jan'),
        [`${base}/brain/user_jan.md`]: note('Drugi'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');

    const result = await createMemoryDeleteTool().execute(
        { fact: 'brain\\jan.md' }, null, makePlugin(memory),
    ) as MemRes;

    t.is(result.filename, 'jan.md', JSON.stringify(result));
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/jan.md`));
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_jan.md`));
});

test('memory_delete: "brain/" z wyjściem w górę albo sam katalog niczego nie kasuje', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain.md`]: brain(),
        [`${base}/brain/jan.md`]: '---\nname: Jan\ndescription: Jan\ntype: user\ncreated: 2026-05-24\n---\nJan\n',
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    for (const fact of ['brain/', 'brain/../brain/jan.md', 'brain/../jan.md']) {
        const result = await createMemoryDeleteTool().execute({ fact }, null, makePlugin(memory)) as MemRes;
        t.is(result.code, 'note_not_found', fact);
    }
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/jan.md`));
});
