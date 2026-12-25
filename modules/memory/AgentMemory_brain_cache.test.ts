import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import type { MemoryVaultAdapterLike } from './AgentMemory.js';
import { ArchiveWorkflow } from './ArchiveWorkflow.js';
import { MigrationV3 } from './MigrationV3.js';

interface StoredFile {
    content: string;
    mtime: number;
}

interface CountingBrainVaultOptions {
    statMode?: 'full' | 'missing' | 'null';
    fixedMtime?: number;
}

function parentFoldersFor(path: string): string[] {
    const parts = path.split('/');
    const out: string[] = [];
    for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join('/'));
    return out;
}

function makeBrainVault(
    initial: Record<string, StoredFile>,
    options: CountingBrainVaultOptions = {},
) {
    const statMode = options.statMode ?? 'full';
    const files = new Map<string, StoredFile>();
    const folders = new Set<string>();
    for (const [path, entry] of Object.entries(initial)) {
        files.set(path, { ...entry });
        for (const folder of parentFoldersFor(path)) folders.add(folder);
    }

    let nextMtime = 1_700_000_100_000;
    const reads: string[] = [];
    const stats: string[] = [];
    const lists: string[] = [];

    const adapter: MemoryVaultAdapterLike = {
        async exists(path: string) {
            return files.has(path) || folders.has(path);
        },
        async mkdir(path: string) {
            folders.add(path);
        },
        async read(path: string) {
            reads.push(path);
            const entry = files.get(path);
            if (!entry) throw new Error(`missing: ${path}`);
            return entry.content;
        },
        async write(path: string, content: string) {
            for (const folder of parentFoldersFor(path)) folders.add(folder);
            const mtime = options.fixedMtime ?? ++nextMtime;
            files.set(path, { content, mtime });
        },
        async remove(path: string) {
            files.delete(path);
        },
        async trashSystem(path: string) {
            files.delete(path);
            return true;
        },
        async list(folder: string) {
            lists.push(folder);
            const prefix = `${folder}/`;
            return {
                files: [...files.keys()].filter(p => p.startsWith(prefix)),
                folders: [...folders].filter(p => p.startsWith(prefix) && p !== folder),
            };
        },
    };

    if (statMode === 'full') {
        adapter.stat = async (path: string) => {
            stats.push(path);
            const entry = files.get(path);
            if (!entry) return null;
            return { mtime: options.fixedMtime ?? entry.mtime, size: Buffer.byteLength(entry.content, 'utf8') };
        };
    } else if (statMode === 'null') {
        adapter.stat = async (path: string) => {
            stats.push(path);
            return null;
        };
    }

    const resetCounters = () => {
        reads.length = 0;
        stats.length = 0;
        lists.length = 0;
    };

    return {
        vault: { adapter },
        files,
        reads,
        stats,
        lists,
        resetCounters,
        noteReads: (brainDir: string) => reads.filter(p => p.startsWith(`${brainDir}/`)),
        noteStats: (brainDir: string) => stats.filter(p => p.startsWith(`${brainDir}/`)),
        brainLists: (brainDir: string) => lists.filter(p => p === brainDir),
    };
}

function makeNoteContent(opts: {
    name: string;
    description: string;
    type?: string;
    status?: string;
    body?: string;
}): string {
    const statusLine = opts.status ? `\nstatus: ${opts.status}` : '';
    return `---
name: ${JSON.stringify(opts.name)}
description: ${JSON.stringify(opts.description)}
type: ${opts.type ?? 'reference'}
created: 2026-12-10${statusLine}
---

${opts.body ?? `Treść notatki ${opts.name}`}
`;
}

function buildTenNotesFixture(baseDir: string): Record<string, StoredFile> {
    const brainDir = `${baseDir}/brain`;
    return {
        [`${baseDir}/brain.md`]: {
            content: '# Jaskier brain\n\n## Bieżące\n\n## User\n\n## Preferencje\n\n## Workflow\n\n## Projekty i referencje\n',
            mtime: 1_700_000_000_000,
        },
        [`${brainDir}/agent_rule_concise.md`]: {
            content: makeNoteContent({ name: 'Concise', description: 'Krótkie odpowiedzi bez lania wody', type: 'agent_rule' }),
            mtime: 1_700_000_001_000,
        },
        [`${brainDir}/project_context_alpha.md`]: {
            content: makeNoteContent({ name: 'Alpha', description: 'Projekt Alpha w realizacji', type: 'project_context' }),
            mtime: 1_700_000_002_000,
        },
        [`${brainDir}/project_context_beta.md`]: {
            content: makeNoteContent({ name: 'Beta', description: 'Projekt Beta w planach', type: 'project_context' }),
            mtime: 1_700_000_003_000,
        },
        [`${brainDir}/project_context_old_1.md`]: {
            content: makeNoteContent({ name: 'Old1', description: 'Stary projekt 1', type: 'project_context', status: 'archived' }),
            mtime: 1_700_000_004_000,
        },
        [`${brainDir}/reference_api.md`]: {
            content: makeNoteContent({ name: 'API', description: 'Mapa endpointów API', type: 'reference' }),
            mtime: 1_700_000_005_000,
        },
        [`${brainDir}/reference_archived.md`]: {
            content: makeNoteContent({ name: 'OldRef', description: 'Stara referencja', type: 'reference', status: 'archived' }),
            mtime: 1_700_000_006_000,
        },
        [`${brainDir}/reference_vault.md`]: {
            content: makeNoteContent({ name: 'Vault', description: 'Struktura katalogów vaulta', type: 'reference' }),
            mtime: 1_700_000_007_000,
        },
        [`${brainDir}/skill_hint_tests.md`]: {
            content: makeNoteContent({ name: 'Tests', description: 'Zawsze najpierw czerwony test', type: 'skill_hint' }),
            mtime: 1_700_000_008_000,
        },
        [`${brainDir}/user_kuba.md`]: {
            content: makeNoteContent({ name: 'Kuba', description: 'Woli język polski i konkrety', type: 'user' }),
            mtime: 1_700_000_009_000,
        },
        [`${brainDir}/user_phone.md`]: {
            content: makeNoteContent({ name: 'Phone', description: 'Używa Obsidiana na Androidzie', type: 'user' }),
            mtime: 1_700_000_010_000,
        },
    };
}

const EXPECTED_INITIAL_CATALOGUE = [
    '**Notatki w brain/ (możesz wczytać przez memory_read):**',
    '- agent_rule_concise.md — Krótkie odpowiedzi bez lania wody',
    '- project_context_alpha.md — Projekt Alpha w realizacji',
    '- project_context_beta.md — Projekt Beta w planach',
    '- reference_api.md — Mapa endpointów API',
    '- reference_vault.md — Struktura katalogów vaulta',
    '- skill_hint_tests.md — Zawsze najpierw czerwony test',
    '- user_kuba.md — Woli język polski i konkrety',
    '- user_phone.md — Używa Obsidiana na Androidzie',
].join('\n');

test('WYD-PAMIEC-01: drugie getMemoryContext() nie wykonuje żadnego read notatki z brain/ (10 notatek w tym 2 archived)', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const env = makeBrainVault(buildTenNotesFixture(baseDir));
    const memory = new AgentMemory(env.vault, 'Jaskier');

    const first = await memory.getMemoryContext();
    t.true(first.includes(EXPECTED_INITIAL_CATALOGUE));
    t.false(first.includes('project_context_old_1.md'));
    t.false(first.includes('reference_archived.md'));
    t.is(env.noteReads(brainDir).length, 10);
    t.is(env.noteStats(brainDir).length, 10);
    t.is(env.brainLists(brainDir).length, 1);

    env.resetCounters();
    const second = await memory.getMemoryContext();

    t.is(second, first);
    t.true(second.includes(EXPECTED_INITIAL_CATALOGUE));
    t.deepEqual(env.noteReads(brainDir), []);
    t.is(env.noteStats(brainDir).length, 10);
    t.is(env.brainLists(brainDir).length, 1);
});

test('WYD-PAMIEC-01: zmiana jednej notatki (inny mtime lub rozmiar) odświeża tylko ją', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const env = makeBrainVault(buildTenNotesFixture(baseDir));
    const memory = new AgentMemory(env.vault, 'Jaskier');

    await memory.getMemoryContext();

    // Przypadek A: zmiana mtime (ten sam rozmiar bajtowy)
    const apiPath = `${brainDir}/reference_api.md`;
    const oldApi = env.files.get(apiPath)!;
    const sameSizeContent = makeNoteContent({ name: 'API', description: 'Mapa endpointow API!', type: 'reference' });
    t.is(Buffer.byteLength(sameSizeContent, 'utf8'), Buffer.byteLength(oldApi.content, 'utf8'));
    env.files.set(apiPath, { content: sameSizeContent, mtime: oldApi.mtime + 5000 });

    env.resetCounters();
    const afterMtimeChange = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), [apiPath]);
    t.true(afterMtimeChange.includes('- reference_api.md — Mapa endpointow API!'));
    t.false(afterMtimeChange.includes('- reference_api.md — Mapa endpointów API'));

    // Przypadek B: zmiana rozmiaru przy niezmienionym mtime
    const kubaPath = `${brainDir}/user_kuba.md`;
    const oldKuba = env.files.get(kubaPath)!;
    env.files.set(kubaPath, {
        content: makeNoteContent({ name: 'Kuba', description: 'Woli język polski, konkrety i szybki telefon', type: 'user' }),
        mtime: oldKuba.mtime,
    });

    env.resetCounters();
    const afterSizeChange = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), [kubaPath]);
    t.true(afterSizeChange.includes('- user_kuba.md — Woli język polski, konkrety i szybki telefon'));
    t.true(afterSizeChange.includes('- reference_api.md — Mapa endpointow API!'));
});

test('WYD-PAMIEC-01: notatka dodana przez writeBrainNote pojawia się w następnym kontekście i czyta tylko siebie', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const env = makeBrainVault(buildTenNotesFixture(baseDir));
    const memory = new AgentMemory(env.vault, 'Jaskier');

    await memory.getMemoryContext();

    const created = await memory.writeBrainNote({
        name: 'Mobile speed',
        description: 'Ogranicz odczyty plików na telefonie',
        type: 'agent_rule',
        content: 'Cache metadanych notatek w brain/.',
    });

    env.resetCounters();
    const context = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), [created.path]);
    t.true(context.includes(`- ${created.filename} — Ogranicz odczyty plików na telefonie`));
    t.true(context.includes('- user_kuba.md — Woli język polski i konkrety'));
});

test('WYD-PAMIEC-01: notatka usunięta lub zarchiwizowana znika z następnego kontekstu bez odczytu pozostałych', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const env = makeBrainVault(buildTenNotesFixture(baseDir));
    const memory = new AgentMemory(env.vault, 'Jaskier');

    await memory.getMemoryContext();

    // Usunięcie jednej notatki przez adapter
    await env.vault.adapter.remove!(`${brainDir}/user_phone.md`);
    env.resetCounters();
    const afterRemove = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), []);
    t.false(afterRemove.includes('user_phone.md'));
    t.true(afterRemove.includes('- user_kuba.md — Woli język polski i konkrety'));

    // Archiwizacja projektu przez publiczną metodę archiveBrainNote
    await memory.archiveBrainNote('project_context_alpha.md', { lessonsReviewed: true, reason: 'Zakończony' });
    env.resetCounters();
    const afterArchive = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), []);
    t.false(afterArchive.includes('project_context_alpha.md'));
    t.true(afterArchive.includes('- project_context_beta.md — Projekt Beta w planach'));

    // Zmiana statusu istniejącej notatki na archived poza pluginem
    const betaPath = `${brainDir}/project_context_beta.md`;
    const oldBeta = env.files.get(betaPath)!;
    env.files.set(betaPath, {
        content: makeNoteContent({ name: 'Beta', description: 'Projekt Beta w planach', type: 'project_context', status: 'archived' }),
        mtime: oldBeta.mtime + 2000,
    });
    env.resetCounters();
    const afterStatusArchived = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), [betaPath]);
    const catalogue = afterStatusArchived.slice(afterStatusArchived.indexOf('**Notatki w brain/'));
    t.false(catalogue.includes('project_context_beta.md'));
    t.true(catalogue.includes('- reference_api.md — Mapa endpointów API'));
});

test('WYD-PAMIEC-01: notatka zmieniona poza pluginem (sam adapter, inny mtime) jest odczytana ponownie', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const env = makeBrainVault(buildTenNotesFixture(baseDir));
    const memory = new AgentMemory(env.vault, 'Jaskier');

    await memory.getMemoryContext();

    const targetPath = `${brainDir}/skill_hint_tests.md`;
    await env.vault.adapter.write(
        targetPath,
        makeNoteContent({ name: 'Tests', description: 'Red-green-refactor obowiązkowy', type: 'skill_hint' }),
    );

    env.resetCounters();
    const context = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), [targetPath]);
    t.true(context.includes('- skill_hint_tests.md — Red-green-refactor obowiązkowy'));
    t.false(context.includes('- skill_hint_tests.md — Zawsze najpierw czerwony test'));
});

test('WYD-PAMIEC-01: konsolidacja (ArchiveWorkflow.applyDedup) aktualizuje wynik getMemoryContext() przy zmianie rozmiaru i usuwaniu źródeł (stały mtime)', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const fixedMtime = 1_700_000_005_000;
    const env = makeBrainVault(buildTenNotesFixture(baseDir), { fixedMtime });
    const memory = new AgentMemory(env.vault, 'Jaskier');
    await memory.ensureMemoryStructure();

    await memory.getMemoryContext();

    const workflow = new ArchiveWorkflow(memory, {});
    const res = await workflow.applyDedup({
        merges: [{
            sources: ['reference_api.md', 'reference_vault.md'],
            target_name: 'api',
            target_type: 'reference',
            target_description: 'Scalona mapa API i vaulta',
            merged_content: 'Jedna wspólna referencja.',
            accepted: true,
        }],
        deletions: [{
            filename: 'user_phone.md',
            why: 'Nieaktualne',
            accepted: true,
        }],
    });
    t.deepEqual(res, { merged: 1, deleted: 1 });

    env.resetCounters();
    const context = await memory.getMemoryContext();

    t.deepEqual(env.noteReads(brainDir), []);
    t.true(context.includes('- reference_api.md — Scalona mapa API i vaulta'));
    t.false(context.includes('reference_vault.md'));
    t.false(context.includes('user_phone.md'));
});

test('WYD-PAMIEC-01: jawne unieważnienie w writeBrainNote odświeża opis przy tym samym mtime i tym samym rozmiarze', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const fixedMtime = 1_700_000_050_000;
    const env = makeBrainVault(buildTenNotesFixture(baseDir), { fixedMtime });
    const memory = new AgentMemory(env.vault, 'Jaskier');
    await memory.ensureMemoryStructure();

    const firstCreated = await memory.writeBrainNote({
        name: 'Same Size',
        description: 'Stary opis notatki A',
        type: 'reference',
        content: 'Tresc stala dla testu.',
    });
    const oldSize = Buffer.byteLength(env.files.get(firstCreated.path)!.content, 'utf8');
    const firstContext = await memory.getMemoryContext();
    t.true(firstContext.includes('- reference_same_size.md — Stary opis notatki A'));

    // Symulacja usunięcia z dysku między turami bez wywołania listBrainNotes (wpis w cache zostaje)
    env.files.delete(firstCreated.path);

    const secondCreated = await memory.writeBrainNote({
        name: 'Same Size',
        description: 'Drugi opis notatki B',
        type: 'reference',
        content: 'Tresc stala dla testu.',
    });
    t.is(secondCreated.path, firstCreated.path);
    const updated = env.files.get(secondCreated.path)!;
    t.is(updated.mtime, fixedMtime);
    t.is(Buffer.byteLength(updated.content, 'utf8'), oldSize);

    env.resetCounters();
    const secondContext = await memory.getMemoryContext();
    t.true(secondContext.includes('- reference_same_size.md — Drugi opis notatki B'));
    t.false(secondContext.includes('- reference_same_size.md — Stary opis notatki A'));
    t.deepEqual(env.noteReads(brainDir), [secondCreated.path]);
});

test('WYD-PAMIEC-01: jawne unieważnienie w ArchiveWorkflow.applyDedup (scalanie) odświeża opis przy tym samym mtime i tym samym rozmiarze', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const fixedMtime = 1_700_000_060_000;
    const today = new Date().toISOString().slice(0, 10);
    const apiPath = `${brainDir}/reference_api.md`;
    const initialApiContent = [
        '---',
        'name: "api"',
        'description: "Stara mapa API X"',
        'type: reference',
        `created: ${today}`,
        'source: archive_workflow_merge',
        '---',
        'Jedna wspolna referencja.',
        '',
        '**Why:** Merged from multiple notes via ArchiveWorkflow.',
        '',
        '**How to apply:** Use this when the topic comes up in conversation.',
        '',
    ].join('\n');
    const fixture = buildTenNotesFixture(baseDir);
    fixture[apiPath] = { content: initialApiContent, mtime: fixedMtime };

    const env = makeBrainVault(fixture, { fixedMtime });
    const memory = new AgentMemory(env.vault, 'Jaskier');
    await memory.ensureMemoryStructure();

    const oldSize = Buffer.byteLength(initialApiContent, 'utf8');
    const firstContext = await memory.getMemoryContext();
    t.true(firstContext.includes('- reference_api.md — Stara mapa API X'));

    const workflow = new ArchiveWorkflow(memory, {});
    const res = await workflow.applyDedup({
        merges: [{
            sources: ['reference_api.md', 'reference_vault.md'],
            target_name: 'api',
            target_type: 'reference',
            target_description: 'Druga mapa API Y',
            merged_content: 'Jedna wspolna referencja.',
            accepted: true,
        }],
        deletions: [],
    });
    t.deepEqual(res, { merged: 1, deleted: 0 });
    const mergedEntry = env.files.get(apiPath)!;
    t.is(mergedEntry.mtime, fixedMtime);
    t.is(Buffer.byteLength(mergedEntry.content, 'utf8'), oldSize);

    const secondContext = await memory.getMemoryContext();
    t.true(secondContext.includes('- reference_api.md — Druga mapa API Y'));
    t.false(secondContext.includes('- reference_api.md — Stara mapa API X'));
});

test('WYD-PAMIEC-01: jawne unieważnienie w MigrationV3.applyPlan odświeża opis przy tym samym mtime i tym samym rozmiarze', async t => {
    const baseDir = '.pkm-assistant/agents/jaskier/memory';
    const brainDir = `${baseDir}/brain`;
    const fixedMtime = 1_700_000_070_000;
    const fixedIso = '2026-12-14T10:00:00.000Z';
    const notePath = `${brainDir}/reference_legacy_fact.md`;
    const initialContent = [
        '---',
        'name: Legacy fact',
        'description: Stary opis migracji A',
        'type: reference',
        `created: ${fixedIso}`,
        'source: memory_v2_migration',
        '---',
        '',
        'Tresc stala migracji.',
        '',
    ].join('\n');
    const fixture = buildTenNotesFixture(baseDir);
    fixture[notePath] = { content: initialContent, mtime: fixedMtime };

    const env = makeBrainVault(fixture, { fixedMtime });
    const memory = new AgentMemory(env.vault, 'Jaskier');
    await memory.ensureMemoryStructure();

    const oldSize = Buffer.byteLength(initialContent, 'utf8');
    const firstContext = await memory.getMemoryContext();
    t.true(firstContext.includes('- reference_legacy_fact.md — Stary opis migracji A'));

    // Usuń plik bez odświeżania listBrainNotes, aby cache zachował stary wpis
    env.files.delete(notePath);

    const migration = new MigrationV3(memory, { now: () => fixedIso });
    const applied = await migration.applyPlan({
        version: 3,
        created: fixedIso,
        notes: [{
            type: 'reference',
            name: 'Legacy fact',
            description: 'Drugi opis migracji B',
            content: 'Tresc stala migracji.',
            filename: 'reference_legacy_fact.md',
        }],
        keepInBrain: [],
        deletedSections: [],
    });
    t.deepEqual(applied.notesCreated, [notePath]);
    const migratedEntry = env.files.get(notePath)!;
    t.is(migratedEntry.mtime, fixedMtime);
    t.is(Buffer.byteLength(migratedEntry.content, 'utf8'), oldSize);

    env.resetCounters();
    const secondContext = await memory.getMemoryContext();
    t.true(secondContext.includes('- reference_legacy_fact.md — Drugi opis migracji B'));
    t.false(secondContext.includes('- reference_legacy_fact.md — Stary opis migracji A'));
    t.deepEqual(env.noteReads(brainDir), [notePath]);
});

for (const statMode of ['missing', 'null'] as const) {
    test(`WYD-PAMIEC-01: adapter ze stat=${statMode} zachowuje pełny odczyt bez pamięci podręcznej`, async t => {
        const baseDir = '.pkm-assistant/agents/jaskier/memory';
        const brainDir = `${baseDir}/brain`;
        const env = makeBrainVault(buildTenNotesFixture(baseDir), { statMode });
        const memory = new AgentMemory(env.vault, 'Jaskier');

        const first = await memory.getMemoryContext();
        t.true(first.includes(EXPECTED_INITIAL_CATALOGUE));
        t.is(env.noteReads(brainDir).length, 10);

        env.resetCounters();
        const second = await memory.getMemoryContext();

        t.is(second, first);
        t.true(second.includes(EXPECTED_INITIAL_CATALOGUE));
        t.is(env.noteReads(brainDir).length, 10);
    });
}
