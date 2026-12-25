/**
 * ArchiveWorkflow.test.js — logika WSPÓLNA konsolidacji: dedup `brain/` (propozycja + aplikacja),
 * synteza podsumowań (`_summaryFromFiles`) i zapisywacze (`_writeLevel1/2/3`).
 *
 * Testy STAREGO, blokującego toru (`run()`, `createLevel1/2/3`,
 * `ConsolidationSnapshot.create/restore`) skasowane razem z tym torem. Testy, które używały
 * `createLevelN` tylko jako WEHIKUŁU do sprawdzenia logiki wspólnej (podmiana `{{LEVEL}}`,
 * zdejmowanie ogrodzeń ```, fallback raw-concat), zostały przepisane na bezpośredni strzał
 * w tę logikę — asercje bez zmian. Przebieg end-to-end testuje `ArchiveWorkflowRun.test.js`.
 */
import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import { ArchiveWorkflow } from './ArchiveWorkflow.js';
import { ConsolidationRun, STEP_KIND, STEP_STATUS } from './ConsolidationRun.js';
import { factoryWorkPrompt } from './workPrompts.js';
import { makeMemoryNoteFilename } from './MemoryAccessGuard.js';
import { planAutoConsolidation } from './consolidationStatus.js';
import type { StreamChatModelLike, StreamHandlers, StreamMessage } from './streamHelper.js';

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
                async trashSystem(path: string) {
                    delete files[path];
                    return true;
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

function session(_name: string, body = 'Treść sesji') {
    return `---\ntype: archived_session\n---\n\n## User\n${body}\n`;
}

function summary(level: string, fields: Record<string, string[]> = {}, body = 'Summary') {
    const lines = ['---', `level: ${level}`];
    for (const [key, values] of Object.entries(fields)) {
        lines.push(`${key}:`);
        for (const value of values) lines.push(`  - ${value}`);
    }
    lines.push('---', '', body);
    return lines.join('\n');
}

function brainNoteFile(name: string, type: string, body = 'note body', description = '') {
    return [
        '---',
        `name: ${JSON.stringify(name)}`,
        `description: ${JSON.stringify(description)}`,
        `type: ${type}`,
        'created: 2026-05-15',
        '---',
        body
    ].join('\n');
}

function makeMockModel(responseText: string): StreamChatModelLike {
    return {
        stream(_req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            setTimeout(() => {
                handlers.done({
                    choices: [{ message: { content: responseText } }],
                    usage: { prompt_tokens: 100, completion_tokens: 80 }
                });
            }, 0);
        }
    };
}

// ── Default archive prompt (moved to Agent constructor defaults) ──

test('factory archive prompt is the JSON-output contract for LLM-driven dedup (both languages)', t => {
    for (const locale of ['pl', 'en']) {
        const prompt = factoryWorkPrompt('archive', locale);
        t.true(prompt.includes('OUTPUT'), locale);
        t.true(prompt.includes('merges'), locale);
        t.true(prompt.includes('deletions'), locale);
    }
});

// ── Zapisywacze podsumowań (kaskada L1/L2/L3) — kontrakt bez zmian ──
//
// Wcześniej wchodziło się tu przez `createLevelN` (stary tor). Wybór paczki i zapis to dwa
// osobne kroki: `_listSessionsForL1`/`_listMarkdown` wybierają, `_writeLevelN` zapisuje. Testy
// robią dokładnie to, co robił `createLevelN` - minus modal.

test('ArchiveWorkflow zapisuje L1 z pięciu zarchiwizowanych sesji NIE kasując sesji', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`, `Sesja ${i}`);
    }
    const { vault, files } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const batch = (await workflow._listSessionsForL1()).slice(0, 5);
    const result = await workflow._writeLevel1({
        name: workflow._summaryName('L1'),
        sessions: batch.map(item => item.name),
        body: await workflow._summaryFromFiles(batch.map(item => item.path), 'L1'),
    });
    const l1Files = Object.keys(files).filter(path => path.includes('/summaries/L1/') && path.endsWith('.md'));

    t.is(result.created, 1);
    t.is(l1Files.length, 1);
    for (let i = 1; i <= 5; i++) {
        t.true(Object.prototype.hasOwnProperty.call(files, `${base}/sessions/archive/session_${i}.md`));
    }
});

test('ArchiveWorkflow zapisuje L2 z pięciu L1, kasuje pokryte sesje archiwum i ZOSTAWIA L1', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`, `Sesja ${i}`);
        initial[`${base}/summaries/L1/l1_${i}.md`] = summary('L1', { sessions: [`session_${i}.md`] });
    }
    const { vault, files } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const batch = (await workflow._listMarkdown(memory.paths.l1)).slice(0, 5);
    const result = await workflow._writeLevel2({
        name: workflow._summaryName('L2'),
        l1_files: batch.map(item => item.name),
        sessions: await workflow._collectFrontmatterList(batch, 'sessions'),
        body: await workflow._summaryFromFiles(batch.map(item => item.path), 'L2'),
    });
    const l2Files = Object.keys(files).filter(path => path.includes('/summaries/L2/') && path.endsWith('.md'));

    t.is(result.created, 1);
    t.is(l2Files.length, 1);
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/summaries/L1/l1_1.md`));
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/sessions/archive/session_1.md`));
});

test('ArchiveWorkflow zapisuje L3 z pięciu L2, kasuje pokryte L1 i ZOSTAWIA L2', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/summaries/L1/l1_${i}.md`] = summary('L1');
        initial[`${base}/summaries/L2/l2_${i}.md`] = summary('L2', { l1_files: [`l1_${i}.md`] });
    }
    const { vault, files } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const batch = (await workflow._listMarkdown(memory.paths.l2)).slice(0, 5);
    const result = await workflow._writeLevel3({
        name: workflow._summaryName('L3'),
        l2_files: batch.map(item => item.name),
        l1_files: await workflow._collectFrontmatterList(batch, 'l1_files'),
        body: await workflow._summaryFromFiles(batch.map(item => item.path), 'L3'),
    });
    const l3Files = Object.keys(files).filter(path => path.includes('/summaries/L3/') && path.endsWith('.md'));

    t.is(result.created, 1);
    t.is(l3Files.length, 1);
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/summaries/L1/l1_1.md`));
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/summaries/L2/l2_1.md`));
});

// ── Memory v3 LLM-driven dedup ──

test('ArchiveWorkflow.proposeDedup uses LLM when model + agent.archive_prompt are provided', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain/user_jan_dev.md`]: brainNoteFile('Jan programuje', 'user', 'Jan pisze plugin', 'dev fact'),
        [`${base}/brain/user_jan_writer.md`]: brainNoteFile('Jan pisze', 'user', 'Jan pisze posty', 'writer fact'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');

    const llmResponse = JSON.stringify({
        merges: [{
            sources: ['user_jan_dev.md', 'user_jan_writer.md'],
            target_name: 'jan_profil',
            target_type: 'user',
            target_description: 'Co Jan robi',
            target_why: 'fakty komplementarne',
            target_how_to_apply: 'cytuj gdy o Janie',
            merged_content: 'Jan pisze plugin i posty.',
            why: 'Dwie notatki o tej samej osobie.'
        }],
        deletions: []
    });
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier', archive_prompt: factoryWorkPrompt('archive') },
        model: makeMockModel(llmResponse)
    });

    const result = await workflow.proposeDedup();
    t.true(result.llmDriven);
    t.is(result.merges.length, 1);
    t.is(result.merges[0].target_name, 'jan_profil');
    t.is(result.merges[0].target_type, 'user');
    t.is(result.merges[0].merged_content, 'Jan pisze plugin i posty.');
});

test('ArchiveWorkflow.proposeDedup falls back to prefix grouping without LLM', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain/user_jan_dev.md`]: brainNoteFile('Jan dev', 'user'),
        [`${base}/brain/user_jan_writer.md`]: brainNoteFile('Jan writer', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory); // no model, no agent

    const result = await workflow.proposeDedup();
    t.false(result.llmDriven);
    t.is(result.merges.length, 1);
    t.deepEqual(result.merges[0].sources.sort(), ['user_jan_dev.md', 'user_jan_writer.md']);
});

test('ArchiveWorkflow.proposeDedup strips ```json fences from LLM response', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain/user_a.md`]: brainNoteFile('A', 'user'),
        [`${base}/brain/user_b.md`]: brainNoteFile('B', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const wrapped = '```json\n' + JSON.stringify({
        merges: [{
            sources: ['user_a.md', 'user_b.md'],
            target_name: 'ab',
            target_type: 'user',
            target_description: '',
            merged_content: 'AB merged'
        }],
        deletions: []
    }) + '\n```';
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier', archive_prompt: factoryWorkPrompt('archive') },
        model: makeMockModel(wrapped)
    });

    const result = await workflow.proposeDedup();
    t.true(result.llmDriven);
    t.is(result.merges.length, 1);
});

test('ArchiveWorkflow.proposeDedup rejects invalid merges (single source, bad type, empty content)', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain/user_a.md`]: brainNoteFile('A', 'user'),
        [`${base}/brain/user_b.md`]: brainNoteFile('B', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const llmResponse = JSON.stringify({
        merges: [
            { sources: ['user_a.md'], target_name: 'a', target_type: 'user', merged_content: 'x' }, // single source
            { sources: ['user_a.md', 'user_b.md'], target_name: '', target_type: 'user', merged_content: 'x' }, // empty name
            { sources: ['user_a.md', 'user_b.md'], target_name: 'ab', target_type: 'user', merged_content: '' }, // empty content
            { sources: ['user_a.md', 'user_b.md'], target_name: 'ok', target_type: 'user', merged_content: 'all good' } // valid
        ],
        deletions: []
    });
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier', archive_prompt: factoryWorkPrompt('archive') },
        model: makeMockModel(llmResponse)
    });

    const result = await workflow.proposeDedup();
    t.is(result.merges.length, 1);
    t.is(result.merges[0].target_name, 'ok');
});

test('ArchiveWorkflow.applyDedup uses LLM-provided clean merged_content (no raw concat)', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/user_a.md`]: brainNoteFile('A', 'user', 'A body', 'desc A'),
        [`${base}/brain/user_b.md`]: brainNoteFile('B', 'user', 'B body', 'desc B'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow.applyDedup({
        merges: [{
            sources: ['user_a.md', 'user_b.md'],
            target_name: 'ab_combined',
            target_type: 'user',
            target_description: 'Combined facts',
            merged_content: 'Clean merged content from LLM.',
            target_why: 'fact-merge',
            target_how_to_apply: 'use when talking about A or B',
            accepted: true
        }],
        deletions: []
    });

    t.is(result.merged, 1);
    const expectedFilename = makeMemoryNoteFilename('user', 'ab_combined');
    const targetPath = `${base}/brain/${expectedFilename}`;
    t.true(Object.prototype.hasOwnProperty.call(files, targetPath));
    const content = files[targetPath];
    t.true(content.includes('Clean merged content from LLM.'));
    t.true(content.includes('**Why:** fact-merge'));
    t.true(content.includes('**How to apply:** use when talking about A or B'));
    // Source files removed
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_a.md`));
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_b.md`));
});

test('applyDedup NIE nadpisuje notatki SPOZA sources, gdy target_name koliduje z jej nazwą', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/user_a.md`]: brainNoteFile('A', 'user', 'A body', 'desc A'),
        [`${base}/brain/user_b.md`]: brainNoteFile('B', 'user', 'B body', 'desc B'),
        // Notatka usera SPOZA `sources` — nazwa po slugifikacji koliduje z `target_name`
        // scalenia (np. `target_name` zaproponowany przez LLM zbiegł się z istniejącą notatką,
        // albo dwie różne długie nazwy dały ten sam ucięty do 80 znaków slug).
        [`${base}/brain/user_ab_combined.md`]: brainNoteFile('BEZCENNA TRESC USERA', 'user', 'BEZCENNA TRESC USERA', 'nie ma nic wspólnego ze scaleniem'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow.applyDedup({
        merges: [{
            sources: ['user_a.md', 'user_b.md'],
            target_name: 'ab_combined',
            target_type: 'user',
            target_description: 'Combined facts',
            merged_content: 'Clean merged content from LLM.',
            target_why: 'fact-merge',
            target_how_to_apply: 'use when talking about A or B',
            accepted: true
        }],
        deletions: []
    });

    t.is(result.merged, 1);
    const collidingPath = `${base}/brain/user_ab_combined.md`;
    const suffixedPath = `${base}/brain/user_ab_combined_2.md`;

    // DLACZEGO: applyDedup pisał na ślepo pod `targetPath`: notatka usera SPOZA scalenia
    // znikała bez `.bak` i bez wpisu `delete` w `brain.log` (log dostawał tylko `merge`,
    // jakby nic się nie stało poza scaleniem).
    t.true(files[collidingPath].includes('BEZCENNA TRESC USERA'), 'notatka spoza sources przeżywa scalenie NIETKNIĘTA');
    t.true(Object.prototype.hasOwnProperty.call(files, suffixedPath), 'scalenie dostaje sufiks _2 zamiast nadpisać cudzą notatkę');
    t.true(files[suffixedPath].includes('Clean merged content from LLM.'));
    // Źródła scalenia i tak znikają, jak dotąd.
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_a.md`));
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_b.md`));
});

test('target_name identyczny z JEDNYM ze sources nadal działa bez sufiksu (scalenie legalnie zajmuje jego miejsce)', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/user_a.md`]: brainNoteFile('A', 'user', 'A body', 'desc A'),
        [`${base}/brain/user_b.md`]: brainNoteFile('B', 'user', 'B body', 'desc B'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow.applyDedup({
        merges: [{
            sources: ['user_a.md', 'user_b.md'],
            target_name: 'a', // koliduje z jednym ze SWOICH źródeł — to jest LEGALNE, nie kolizja
            target_type: 'user',
            target_description: '',
            merged_content: 'Merged into A.',
            target_why: '',
            target_how_to_apply: '',
            accepted: true
        }],
        deletions: []
    });

    t.is(result.merged, 1);
    t.true(files[`${base}/brain/user_a.md`].includes('Merged into A.'), 'scalenie zajmuje miejsce jednego ze swoich źródeł, bez sufiksu');
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_a_2.md`), 'zero sufiksu, gdy kolizja jest z WŁASNYM źródłem scalenia');
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_b.md`));
});

test('applyDedup pomija merge po wyczerpaniu 50 sufiksów zamiast pisać nad cudzą notatką "_50"', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const targetStem = makeMemoryNoteFilename('user', 'ab_combined').replace(/\.md$/, '');

    const seed: Record<string, string> = {
        [`${base}/brain/user_a.md`]: brainNoteFile('A', 'user', 'A body'),
        [`${base}/brain/user_b.md`]: brainNoteFile('B', 'user', 'B body'),
        // Wieczna kolizja: nazwa bazowa I każdy sufiks do _50 zajęty przez CUDZE notatki
        // (spoza `sources`) — pętla nigdy nie znajdzie wolnej nazwy.
        [`${base}/brain/${targetStem}.md`]: brainNoteFile('cudza notatka', 'user', 'tresc obca'),
    };
    for (let n = 2; n <= 50; n++) {
        seed[`${base}/brain/${targetStem}_${n}.md`] = brainNoteFile(`cudza ${n}`, 'user', `tresc obca ${n}`);
    }

    const { vault, files } = makeVault(seed);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow.applyDedup({
        merges: [{
            sources: ['user_a.md', 'user_b.md'],
            target_name: 'ab_combined',
            target_type: 'user',
            merged_content: 'Clean merged content from LLM.',
            accepted: true
        }],
        deletions: []
    });

    // DLACZEGO: `break` przy suffix>50 zostawiał `targetFilename` na `_50` - nazwie, o której
    // ta sama pętla WŁAŚNIE orzekła że ISTNIEJE - i pisał tam mimo to, nadpisując cudzą
    // notatkę bez `.bak` i bez wpisu `delete` w `brain.log`.
    t.is(result.merged, 0, 'wyczerpanie sufiksów = zero scaleń wykonanych, nie cichy zapis');

    // Zero zapisu: żadna z 50 "cudzych" notatek nie została ruszona.
    t.is(files[`${base}/brain/${targetStem}.md`], seed[`${base}/brain/${targetStem}.md`], 'nazwa bazowa nietknięta');
    for (let n = 2; n <= 50; n++) {
        const path = `${base}/brain/${targetStem}_${n}.md`;
        t.is(files[path], seed[path], `cudza notatka "_${n}" nietknięta`);
    }
    // Żadnej nowej nazwy poza zakresem prób (_51 i dalej) nie powstało.
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/${targetStem}_51.md`), 'zero nowego zapisu poza limitem 50 prób');

    // Źródła scalenia NIETKNIĘTE — skoro merge się nie odbył, nie ma czego kasować.
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_a.md`), 'źródło A przeżywa nieudane scalenie');
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_b.md`), 'źródło B przeżywa nieudane scalenie');
});

test('ArchiveWorkflow.applyDedup handles deletions independently of merges', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/agent_rule_stale.md`]: brainNoteFile('stale rule', 'agent_rule'),
        [`${base}/brain/user_keep.md`]: brainNoteFile('keep me', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow.applyDedup({
        merges: [],
        deletions: [{ filename: 'agent_rule_stale.md', why: 'outdated', accepted: true }]
    });

    t.is(result.merged, 0);
    t.is(result.deleted, 1);
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/agent_rule_stale.md`));
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/user_keep.md`));
});

test('ArchiveWorkflow.applyDedup moves completed project_context notes to brain/archive', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/project_done.md`]: brainNoteFile('done project', 'project_context', 'Projekt zakończony'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow.applyDedup({
        merges: [],
        deletions: [{ filename: 'project_done.md', why: 'done', lessons_extracted: true, accepted: true }]
    });

    t.is(result.deleted, 1);
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/project_done.md`));
    t.true(Object.prototype.hasOwnProperty.call(files, `${base}/brain/archive/project_done.md`));
    t.true(files[`${base}/brain/archive/project_done.md`].includes('status: archived'));
    t.false(files[`${base}/brain.md`].includes('project_done.md'));
});

test('ArchiveWorkflow.applyDedup keeps project_context notes when lessons were not extracted', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const source = `${base}/brain/project_done.md`;
    const { vault, files } = makeVault({
        [source]: brainNoteFile('done project', 'project_context', 'Projekt zakończony'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow.applyDedup({
        merges: [],
        deletions: [{ filename: 'project_done.md', why: 'done', accepted: true }]
    });

    t.is(result.deleted, 0);
    t.true(Object.prototype.hasOwnProperty.call(files, source));
    t.false(Object.prototype.hasOwnProperty.call(files, `${base}/brain/archive/project_done.md`));
});

test('ArchiveWorkflow._parseDedupResponse keeps lessons_extracted for project cleanup', t => {
    const { vault } = makeVault();
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = workflow._parseDedupResponse(JSON.stringify({
        merges: [],
        deletions: [{ filename: 'project_done.md', why: 'done', lessons_extracted: true }]
    }), new Set(['project_done.md']));

    t.is(result.deletions.length, 1);
    t.true(result.deletions[0].lessons_extracted);
});

test('ArchiveWorkflow._parseDedupResponse defaults missing lessons_extracted to false', t => {
    const { vault } = makeVault();
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = workflow._parseDedupResponse(JSON.stringify({
        merges: [],
        deletions: [{ filename: 'project_done.md', why: 'done' }]
    }), new Set(['project_done.md']));

    t.is(result.deletions.length, 1);
    t.false(result.deletions[0].lessons_extracted);
});

// Ten gest żyje w `_applyStep`: user odznaczył WSZYSTKIE scalenia → podnosimy próg, żeby nie
// zaczepiać go o to samo przy każdym zapisie sesji. Wejście przez `applyStepDecision` (jedyne
// miejsce, gdzie się zapisuje).
test('ArchiveWorkflow podnosi próg notatek brain/ o +10, gdy user odrzuci wszystkie scalenia', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/user_jan_dev.md`]: brainNoteFile('Jan dev', 'user'),
        [`${base}/brain/user_jan_writer.md`]: brainNoteFile('Jan writer', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory); // bez LLM → heurystyka prefiksów proponuje scalenie
    const run = new ConsolidationRun({ counts: { brainNotesCount: 2 } });

    await workflow.runWithRun(run);
    const dedup = run.getStep(STEP_KIND.DEDUP)!;
    const proposed = (dedup.result!.merges || []) as Array<Record<string, unknown>>;
    t.is(proposed.length, 1, 'jest co odrzucać');

    // Krok przyjęty, ale KAŻDE scalenie odznaczone — to nie to samo co odrzucenie całego kroku.
    const outcome = await workflow.applyStepDecision(run, dedup.id, {
        accepted: true,
        merges: proposed.map(p => ({ ...p, accepted: false })),
        deletions: [],
    });
    const state = JSON.parse(files[`${base}/.state.json`]);

    t.true(outcome.applied);
    t.is(outcome.result!.merged, 0, 'nic nie scalone');
    t.true(Boolean(outcome.result!.autoBumpedBrainNoteLimit));
    t.is(state.brain_notes_limit, 30); // 20 default + 10 bump
});

// Strona PRZECIWNA testu wyżej. Ten sam warunek `_applyStep`
// (`proposal.merges.length > 0 && applied.merged === 0 && applied.deleted === 0`) miał pokrytą
// TYLKO gałąź „wszystko odrzucone -> bump". Gdyby ktoś przy przyszłym refaktorze poluzował
// warunek tak, że KAŻDE zaakceptowane scalenie też podbija próg, `brain_notes_limit` rósłby
// bez końca przy każdym udanym dedupie — próg wyzwalający kolejną konsolidację nigdy nie
// zostałby osiągnięty. Zero testu w repo to dziś łapie.
test('ArchiveWorkflow NIE podnosi progu notatek brain/, gdy user zaakceptuje scalenie i zostaje ono wykonane', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/user_jan_dev.md`]: brainNoteFile('Jan dev', 'user'),
        [`${base}/brain/user_jan_writer.md`]: brainNoteFile('Jan writer', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory); // bez LLM → heurystyka prefiksów proponuje scalenie
    const run = new ConsolidationRun({ counts: { brainNotesCount: 2 } });

    await workflow.runWithRun(run);
    const dedup = run.getStep(STEP_KIND.DEDUP)!;
    const proposed = (dedup.result!.merges || []) as Array<Record<string, unknown>>;
    t.is(proposed.length, 1, 'jest co scalać');

    // Przeciwieństwo testu wyżej: scalenie ZAAKCEPTOWANE i realnie wykonane (applied.merged > 0).
    const outcome = await workflow.applyStepDecision(run, dedup.id, {
        accepted: true,
        merges: proposed.map(p => ({ ...p, accepted: true })),
        deletions: [],
    });

    t.true(outcome.applied);
    t.is(outcome.result!.merged, 1, 'scalenie faktycznie wykonane - to jest warunek graniczny testu');
    t.false(
        Boolean(outcome.result!.autoBumpedBrainNoteLimit),
        'auto-bump jest TYLKO dla „user odrzucił wszystko" - wykonane scalenie nie ma go wyzwalać'
    );

    // Jeśli `.state.json` w ogóle powstał, próg na pewno nie skoczył do wartości po bumpie
    // (20 default + 10 = 30) - regresja opisana w audycie dawałaby dokładnie tę liczbę.
    const stateRaw = files[`${base}/.state.json`];
    if (stateRaw) {
        const state = JSON.parse(stateRaw);
        t.not(state.brain_notes_limit, 30, 'próg NIE mógł skoczyć na wartość po bumpie po wykonanym scaleniu');
    }
});

// ── Wyciszenie po odrzuceniu CAŁEGO kroku (`onStepRejected`, konsolidacja opcjonalna) ──────

test('applyStepDecision: odrzucenie CAŁEGO kroku L1 zeruje licznik sesji; sesje zostają niepokryte', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const statePath = `${base}/.state.json`;
    const initial: Record<string, string> = {
        [statePath]: JSON.stringify({ archived_since_last_consolidation: 7 }),
    };
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`, `Sesja ${i}`);
    }
    const { vault, files } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory, { batchSize: 5 });
    const run = new ConsolidationRun({ counts: { archiveCount: 5, batchSize: 5 } });

    await workflow.runWithRun(run);
    const l1 = run.getStep('l1_batch_1')!;
    t.is(l1.status, STEP_STATUS.AWAITING_REVIEW, 'jest propozycja do odrzucenia');

    const outcome = await workflow.applyStepDecision(run, l1.id, { accepted: false });

    t.true(outcome.skipped);
    t.is(run.getStep('l1_batch_1')!.status, STEP_STATUS.SKIPPED);
    const state = JSON.parse(files[statePath]);
    t.is(state.archived_since_last_consolidation, 0, 'licznik zerowany jak po zaakceptowanej paczce');
    for (let i = 1; i <= 5; i++) {
        t.false(
            files[`${base}/sessions/archive/session_${i}.md`].includes('covered_by_l1'),
            `session_${i}.md nie ma prawa dostać stempla - żadna paczka nie została zapisana`
        );
    }
});

test('applyStepDecision: odrzucenie CAŁEGO kroku DEDUP podbija limit notatek brain/ (20 -> 30)', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault({
        [`${base}/brain/user_jan_dev.md`]: brainNoteFile('Jan dev', 'user'),
        [`${base}/brain/user_jan_writer.md`]: brainNoteFile('Jan writer', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory); // bez LLM → heurystyka prefiksów proponuje scalenie
    const run = new ConsolidationRun({ counts: { brainNotesCount: 2 } });

    await workflow.runWithRun(run);
    const dedup = run.getStep(STEP_KIND.DEDUP)!;
    t.is((dedup.result!.merges || []).length, 1, 'jest co odrzucać');

    // Odrzucenie CAŁEGO kroku (nie: każde scalenie odznaczone z osobna - to inny test wyżej).
    const outcome = await workflow.applyStepDecision(run, dedup.id, { accepted: false });

    t.true(outcome.skipped);
    t.is(run.getStep(STEP_KIND.DEDUP)!.status, STEP_STATUS.SKIPPED);
    const state = JSON.parse(files[`${base}/.state.json`]);
    t.is(state.brain_notes_limit, 30, '20 default + 10 bump, ta sama ścieżka co przy zerze scaleń');
});

// ── bug recenzji #1: bump musi liczyć się PO PROGU EFEKTYWNYM, nie po gołym state ──────────

test('_autoBumpBrainNoteLimit: globalne ustawienie 50 (state puste) -> bump do 60, planAutoConsolidation przestaje triggerować na 55 notatkach', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault();
    const memory = new AgentMemory(vault, 'Jaskier');
    const settings = { memoryV3BrainNotesThreshold: 50, memoryV3AutoConsolidateBrain: true };
    const workflow = new ArchiveWorkflow(memory, { settings });

    // Przed naprawą: bump liczył `state.brain_notes_limit || 20` = 20, więc dawał 30 - dalej
    // PONIŻEJ efektywnego progu 50 (podłoga state × ustawienie), więc próg 55 notatek nadal by
    // triggerował. Po naprawie: baza = próg EFEKTYWNY (50, z ustawienia - state jest pusty),
    // bump daje 60.
    const bumped = await workflow._autoBumpBrainNoteLimit();
    t.true(bumped);
    const state = JSON.parse(files[`${base}/.state.json`]);
    t.is(state.brain_notes_limit, 60, '50 (efektywny próg z ustawienia) + 10, NIE 20 (default) + 10');

    const plan = planAutoConsolidation(state, 55, settings);
    t.false(plan.trigger, 'limit efektywny po bumpie to 60 - 55 notatek już NIE przebija progu');
});

test('_autoBumpBrainNoteLimit: globalne ustawienie 150 -> bump do 160 (ponad stary sztywny cap 100)', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault, files } = makeVault();
    const memory = new AgentMemory(vault, 'Jaskier');
    const settings = { memoryV3BrainNotesThreshold: 150 };
    const workflow = new ArchiveWorkflow(memory, { settings });

    // Przed naprawą: `Math.min(100, 20 + 10)` = 30, i przy state.brain_notes_limit >= 100 bump
    // w ogóle by się nie odpalał (`if (current >= 100) return;`) - ale `current` liczony z gołego
    // state (0/brak) NIGDY nie osiągał 100 mimo globalnego progu 150, więc bump zamrażał się na
    // 30, dalece PONIŻEJ efektywnego progu. Po naprawie (N6 recenzji rundy 3) limit rośnie BEZ
    // GÓRNEJ GRANICY - stary sztywny cap 100 jest skasowany, nie tylko podniesiony.
    const bumped = await workflow._autoBumpBrainNoteLimit();
    t.true(bumped);
    const state = JSON.parse(files[`${base}/.state.json`]);
    t.is(state.brain_notes_limit, 160, '150 (efektywny próg z ustawienia) + 10, bez górnej granicy');
});

// N3(a) recenzji rundy 3: wersja tego testu na kroku L2 była pusta z definicji - `_failGeneration`
// nigdy nie woła `onStepRejected` dla ŻADNEGO rodzaju kroku, a L2 i tak nie ma gestu wyciszenia
// (patrz `onStepRejected`), więc asercje "licznik/limit bez zmian" były prawdziwe niezależnie od
// tego, czy implementacja była poprawna - mutacja `_failGeneration` (np. dopisanie warunkowego
// wywołania `onStepRejected`) i tak by tu nie wyszła na jaw. L1 JEST rodzajem kroku z realnym
// gestem wyciszenia (`_resetArchiveCounter` + `consolidationSilenced`), więc odpalenie
// `_failGeneration` bezpośrednio na kroku L1 realnie sprawdza, że BŁĄD GENEROWANIA (nie decyzja
// usera) nigdy nie ściąga tej ścieżki - dokładnie ta gałąź, którą stary test obiecywał pokryć.
test('_failGeneration na kroku L1 (nie tylko L2/L3) NIE woła wyciszenia - licznik, limit notatek i flaga silenced bez zmian', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const statePath = `${base}/.state.json`;
    const { vault, files } = makeVault({
        [statePath]: JSON.stringify({ archived_since_last_consolidation: 7, brain_notes_limit: 20 }),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory, { batchSize: 5 });
    const run = new ConsolidationRun({ counts: { archiveCount: 5, batchSize: 5 } });
    const l1 = run.getStep('l1_batch_1')!;
    run.startStep(l1.id); // `failStep` (wołane przez `_failGeneration`) wymaga running/applying/awaiting_review

    const outcome = { generated: [] as string[], skipped: [] as string[], failed: [] as string[] };
    // `_failGeneration` jest `private` - bezpośrednie odpalenie generycznego helpera z rodzajem
    // kroku L1 (zamiast L2/L3, jedynych produkcyjnych wołaczy) jest jedynym sposobem sprawdzenia,
    // że sama funkcja nigdy nie woła `onStepRejected`, niezależnie od `step.kind`.
    (workflow as unknown as {
        _failGeneration(run: ConsolidationRun, step: unknown, error: unknown, outcome: unknown): void;
    })._failGeneration(run, l1, new Error('dysk sieciowy padł'), outcome);

    t.is(run.getStep('l1_batch_1')!.status, STEP_STATUS.FAILED, '_failGeneration domyka krok jako failed, jak dla L2/L3');
    t.deepEqual(outcome.failed, ['l1_batch_1']);
    const state = JSON.parse(files[statePath]);
    t.is(state.archived_since_last_consolidation, 7, 'błąd generowania NIE jest decyzją usera - licznik nietknięty');
    t.is(state.brain_notes_limit, 20, 'limit notatek bez zmian - _failGeneration nie woła onStepRejected, niezależnie od kind');
    t.falsy(run.meta.consolidationSilenced, 'brak flagi wyciszenia - błąd generowania nie jest ścieżką "decyzja usera"');
});

test('onStepRejected: rodzaj kroku spoza L1/DEDUP jest no-opem (L2/L3 nie mają wyciszenia, zero I/O)', async t => {
    const { vault, files } = makeVault();
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);
    const run = new ConsolidationRun({ steps: [] });

    await workflow.onStepRejected(STEP_KIND.L2, run);
    await workflow.onStepRejected(STEP_KIND.L3, run);

    t.false(Object.keys(files).some(p => p.endsWith('.state.json')), 'żaden .state.json nie powstał - brak I/O dla L2/L3');
    t.falsy(run.meta.consolidationSilenced, 'L2/L3 NIE ustawiają znacznika wyciszenia przebiegu - to wyłącznie gest L1');
});

// ── N2 recenzji rundy 3: podwójne wyciszenie w TYM SAMYM przebiegu nie zeruje licznika dwa razy ──

test('onStepRejected(L1): drugie wyciszenie w TYM SAMYM przebiegu (np. dwa kolejne zamknięcia okna) NIE zeruje licznika drugi raz', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const statePath = `${base}/.state.json`;
    const { vault, files } = makeVault({
        [statePath]: JSON.stringify({ archived_since_last_consolidation: 7 }),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);
    const run = new ConsolidationRun({ steps: [] });

    // Pierwsze wyciszenie (np. pierwsze zamknięcie okna przebiegu z L1 wciąż awaiting_review) -
    // zeruje licznik i znaczy przebieg jako wyciszony.
    await workflow.onStepRejected(STEP_KIND.L1, run);
    t.is(JSON.parse(files[statePath]).archived_since_last_consolidation, 0, 'pierwsze wyciszenie zeruje licznik');
    t.true(run.meta.consolidationSilenced === true);

    // +3 sesje zarchiwizowane W MIĘDZYCZASIE (spoza tej paczki) - symulacja realnego przyrostu
    // licznika (`markArchived` z czatu) między pierwszym a drugim wyciszeniem tego przebiegu.
    await memory.stateManager.update((state) => {
        state.archived_since_last_consolidation = (state.archived_since_last_consolidation || 0) + 3;
    });
    t.is(JSON.parse(files[statePath]).archived_since_last_consolidation, 3);

    // Drugie wyciszenie TEGO SAMEGO przebiegu (np. user otwiera przebieg z paska statusu i
    // zamyka okno drugi raz) - bez bramki `consolidationSilenced` zerowałoby licznik DRUGI RAZ i
    // skasowałoby te 3 sesje zarchiwizowane w międzyczasie.
    await workflow.onStepRejected(STEP_KIND.L1, run);
    t.is(
        JSON.parse(files[statePath]).archived_since_last_consolidation, 3,
        'drugie wyciszenie NIE zeruje licznika drugi raz - 3 sesje zostają',
    );
});

test('applyStepDecision: odrzucenie DRUGIEJ paczki L1 (b2) w TYM SAMYM przebiegu, po +3 sesjach od odrzucenia pierwszej (b1), NIE zeruje licznika drugi raz', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const statePath = `${base}/.state.json`;
    const initial: Record<string, string> = {
        [statePath]: JSON.stringify({ archived_since_last_consolidation: 10 }),
    };
    for (let i = 1; i <= 10; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`, `Sesja ${i}`);
    }
    const { vault, files } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory, { batchSize: 5 });
    const run = new ConsolidationRun({ counts: { archiveCount: 10, batchSize: 5 } });

    await workflow.runWithRun(run);
    const b1 = run.getStep('l1_batch_1')!;
    const b2 = run.getStep('l1_batch_2')!;
    t.is(b1.status, STEP_STATUS.AWAITING_REVIEW, 'obie paczki mają propozycję do odrzucenia');
    t.is(b2.status, STEP_STATUS.AWAITING_REVIEW);

    // Odrzucenie b1 - pierwsze wyciszenie tego przebiegu, zeruje licznik.
    await workflow.applyStepDecision(run, b1.id, { accepted: false });
    t.is(JSON.parse(files[statePath]).archived_since_last_consolidation, 0, 'odrzucenie b1 zeruje licznik');

    // +3 sesje zarchiwizowane W MIĘDZYCZASIE (spoza obu paczek tego przebiegu).
    await memory.stateManager.update((state) => {
        state.archived_since_last_consolidation = (state.archived_since_last_consolidation || 0) + 3;
    });

    // Odrzucenie b2 - drugie wyciszenie TEGO SAMEGO przebiegu; bez bramki `consolidationSilenced`
    // zerowałoby licznik drugi raz i skasowałoby te 3 sesje.
    await workflow.applyStepDecision(run, b2.id, { accepted: false });
    t.is(run.getStep('l1_batch_2')!.status, STEP_STATUS.SKIPPED, 'b2 jest mimo to rozstrzygnięty jako skipped');
    t.is(
        JSON.parse(files[statePath]).archived_since_last_consolidation, 3,
        'odrzucenie b2 NIE zeruje licznika drugi raz - 3 sesje zostają',
    );
});

// ── Memory v3 LLM-driven L1/L2/L3 synthesis ──

/** Ścieżki 5 sesji archiwum — materiał wejściowy dla `_summaryFromFiles`. */
function archivePaths(base: string, count = 5) {
    return Array.from({ length: count }, (_, i) => `${base}/sessions/archive/session_${i + 1}.md`);
}

test('ArchiveWorkflow._summaryFromFiles uses LLM when summary_prompt + model are provided', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`, `Treść sesji ${i}`);
    }
    const { vault } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');

    const llmResponse = '# Tydzień testów\n\n## Kluczowe tematy\nMigracja Memory v3.\n\n## Decyzje\nThreshold 25.';
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier', summary_prompt: 'Stwórz {{LEVEL}} podsumowanie' },
        model: makeMockModel(llmResponse)
    });

    const body = await workflow._summaryFromFiles(archivePaths(base), 'L1');
    t.true(body.includes('Tydzień testów'));
    t.true(body.includes('## Kluczowe tematy'));
    t.false(body.includes('raw concat'), 'should NOT use fallback when LLM works');
});

test('ArchiveWorkflow._summaryFromFiles substitutes {{LEVEL}} token in summary_prompt', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`);
    }
    const { vault } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');

    // Capture the system prompt that reached the model
    let capturedSystemPrompt: string | null = null;
    const captureModel: StreamChatModelLike = {
        stream(req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            capturedSystemPrompt = (req.messages?.find(m => m.role === 'system')?.content as string) || null;
            setTimeout(() => handlers.done({ choices: [{ message: { content: 'OK summary' } }] }), 0);
        }
    };
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier', summary_prompt: 'Robisz {{LEVEL}} z {{LEVEL}} dokumentów' },
        model: captureModel
    });

    await workflow._summaryFromFiles(archivePaths(base), 'L1');
    t.true(capturedSystemPrompt!.includes('Robisz L1 z L1 dokumentów'));
    t.false(capturedSystemPrompt!.includes('{{LEVEL}}'));
});

test('ArchiveWorkflow._summaryFromFiles uses factory summary prompt (with {{LEVEL}}) when agent has none', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`);
    }
    const { vault } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');

    let capturedSystemPrompt: string | null = null;
    const captureModel: StreamChatModelLike = {
        stream(req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            capturedSystemPrompt = (req.messages?.find(m => m.role === 'system')?.content as string) || null;
            setTimeout(() => handlers.done({ choices: [{ message: { content: 'OK summary' } }] }), 0);
        }
    };
    // model present, agent with NO summary_prompt → resolver falls back to factory (LLM path runs).
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier' },
        model: captureModel,
    });

    await workflow._summaryFromFiles(archivePaths(base), 'L1');
    t.true(capturedSystemPrompt!.includes('L1'), 'factory {{LEVEL}} substituted to L1');
    t.false(capturedSystemPrompt!.includes('{{LEVEL}}'));
    t.true(capturedSystemPrompt!.includes('## Key topics'), 'factory summary prompt reached the model in the interface language (default en)');
});

test('ArchiveWorkflow.proposeDedup uses LLM via factory archive prompt when agent has none', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/brain/user_a.md`]: brainNoteFile('A', 'user'),
        [`${base}/brain/user_b.md`]: brainNoteFile('B', 'user'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const llmResponse = JSON.stringify({
        merges: [{ sources: ['user_a.md', 'user_b.md'], target_name: 'ab', target_type: 'user', merged_content: 'AB merged' }],
        deletions: []
    });
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier' }, // no archive_prompt → factory via resolver
        model: makeMockModel(llmResponse),
    });

    const result = await workflow.proposeDedup();
    t.true(result.llmDriven, 'factory archive prompt drives the LLM path');
    t.is(result.merges.length, 1);
});

test('ArchiveWorkflow._summaryFromFiles strips ```markdown fences from LLM output', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`);
    }
    const { vault } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');

    const wrapped = '```markdown\n# Clean title\n\nClean body\n```';
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier', summary_prompt: 'go' },
        model: makeMockModel(wrapped)
    });

    const content = await workflow._summaryFromFiles(archivePaths(base), 'L1');
    t.true(content.includes('# Clean title'));
    t.true(content.includes('Clean body'));
    t.false(content.includes('```'));
});

test('ArchiveWorkflow._summaryFromFiles falls back to raw concat when LLM throws', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`, `Sesja ${i}`);
    }
    const { vault } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');

    const explodingModel: StreamChatModelLike = {
        stream(_req: { messages: StreamMessage[] }, handlers: StreamHandlers) {
            setTimeout(() => handlers.error(new Error('LLM down')), 0);
        }
    };
    const workflow = new ArchiveWorkflow(memory, {
        agent: { name: 'Jaskier', summary_prompt: 'go' },
        model: explodingModel
    });

    const content = await workflow._summaryFromFiles(archivePaths(base), 'L1');
    t.true(content.includes('raw concat'));
    t.true(content.includes('Sesja 1'));
});

test('ArchiveWorkflow._summaryFromFiles falls back to raw concat without agent/model', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) {
        initial[`${base}/sessions/archive/session_${i}.md`] = session(`session_${i}.md`, `Sesja ${i}`);
    }
    const { vault } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory); // no LLM at all

    const content = await workflow._summaryFromFiles(archivePaths(base), 'L1');
    t.true(content.includes('raw concat'));
});

test('makeMemoryNoteFilename strips duplicate type prefix in name', t => {
    // Bug pre-fix: makeMemoryNoteFilename('agent_rule', 'agent_rule_polski') → 'agent_rule_agent_rule_polski.md'
    t.is(makeMemoryNoteFilename('agent_rule', 'agent_rule_polski'), 'agent_rule_polski.md');
    t.is(makeMemoryNoteFilename('user', 'user_jan_dev'), 'user_jan_dev.md');
    t.is(makeMemoryNoteFilename('reference', 'reference_cytat'), 'reference_cytat.md');
    // No prefix to strip — passes through
    t.is(makeMemoryNoteFilename('user', 'jan_dev'), 'user_jan_dev.md');
    // Trailing .md gets stripped before normalization
    t.is(makeMemoryNoteFilename('user', 'jan.md'), 'user_jan.md');
});

// ── Liczniki .state.json przez kolejkę RMW ──
//
// `_resetArchiveCounter` i `_autoBumpBrainNoteLimit` robiły `read()` → mutacja → `write()`.
// Odczyt leciał POZA kolejką, a `write()` nadpisuje CAŁY plik, więc równoległy zapis z czatu
// (`markArchived` / `addActiveSession` przy autozapisie) był po cichu cofany. Konsolidacja woła
// `_resetArchiveCounter` raz na KAŻDĄ zaakceptowaną paczkę L1 - 12 paczek = 12 okien wyścigu.

test('równoległy _autoBumpBrainNoteLimit i addActiveSession nie kasują się nawzajem', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const statePath = `${base}/.state.json`;
    const { vault, files } = makeVault({
        [statePath]: JSON.stringify({ active_sessions: [], brain_notes_limit: 20 }),
    });
    // Szerokie okno read→write: bez kolejki jeden zapis zjada drugi.
    const origWrite = vault.adapter.write;
    vault.adapter.write = async (p: string, c: string) => {
        await new Promise(r => setTimeout(r, 1));
        return origWrite(p, c);
    };
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const [bumped] = await Promise.all([
        workflow._autoBumpBrainNoteLimit(),
        memory.stateManager.addActiveSession('zywa_sesja.md'),
    ]);

    const state = JSON.parse(files[statePath]);
    t.true(bumped);
    t.is(state.brain_notes_limit, 30, 'podbicie progu przeżyło');
    t.deepEqual(state.active_sessions, ['zywa_sesja.md'], 'sesja z czatu też przeżyła');
});

test('równoległy _resetArchiveCounter i markArchived nie gubią wpisu z czatu', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const statePath = `${base}/.state.json`;
    const { vault, files } = makeVault({
        [statePath]: JSON.stringify({ active_sessions: ['sesja_a.md'], archived_since_last_consolidation: 7 }),
    });
    const origWrite = vault.adapter.write;
    vault.adapter.write = async (p: string, c: string) => {
        await new Promise(r => setTimeout(r, 1));
        return origWrite(p, c);
    };
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    await Promise.all([
        workflow._resetArchiveCounter(),
        memory.stateManager.addActiveSession('sesja_b.md'),
    ]);

    const state = JSON.parse(files[statePath]);
    t.deepEqual((state.active_sessions || []).sort(), ['sesja_a.md', 'sesja_b.md']);
});

// ─── Krok L1 melduje ZE STANU stempli, nie z faktu zapisania paczki ───

test('pad stempla → wynik kroku L1 WYMIENIA nieostemplowane sesje', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const initial: Record<string, string> = {
        [`${base}/sessions/archive/session_1.md`]: session('session_1.md', 'Sesja 1'),
        [`${base}/sessions/archive/session_2.md`]: session('session_2.md', 'Sesja 2'),
    };
    const { vault, files } = makeVault(initial);
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);
    // Pada WYŁĄCZNIE zapis plików sesji (blokada synchronizatora na `sessions/archive/`) —
    // sama paczka L1 zapisuje się normalnie, więc to jest „zapisane, nie ostemplowane".
    const realWrite = vault.adapter.write;
    vault.adapter.write = async (path: string, content: string) => {
        if (path.includes('/sessions/archive/')) throw new Error('EACCES');
        return realWrite(path, content);
    };

    const result = await workflow._writeLevel1({
        name: 'test_l1.md',
        sessions: ['session_1.md', 'session_2.md'],
        body: 'streszczenie',
    });

    t.is(result.created, 1, 'paczka L1 JEST zapisana - to nie jest porażka całości');
    t.true(Object.keys(files).some(path => path.includes('/summaries/L1/')), 'plik L1 na dysku');
    t.deepEqual(
        result.unstamped?.map(entry => entry.session),
        ['session_1.md', 'session_2.md'],
        'krok niesie listę sesji, które wrócą do NASTĘPNEJ paczki L1',
    );
});

test('komplet stempli → wynik kroku bez pola `unstamped`', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const { vault } = makeVault({
        [`${base}/sessions/archive/session_1.md`]: session('session_1.md', 'Sesja 1'),
    });
    const memory = new AgentMemory(vault, 'Jaskier');
    const workflow = new ArchiveWorkflow(memory);

    const result = await workflow._writeLevel1({ name: 'test_l1.md', sessions: ['session_1.md'], body: 'streszczenie' });

    t.is(result.created, 1);
    t.is(result.unstamped, undefined, 'czysty przebieg nie zaśmieca zwrotki pustą listą');
});

for (const withModel of [false, true])
for (const bom of ['', '\uFEFF'])
for (const newline of ['\n', '\r\n']) {
    test(`F1: headerless epoch is hidden from L1 (model=${withModel}, BOM=${!!bom}, CRLF=${newline === '\r\n'})`, async t => {
        const { vault, files } = makeVault();
        const memory = new AgentMemory(vault, 'Lead');
        const path = `${memory.paths.sessionsActive}/legacy.md`;
        const source = bom + [
            '## 2026-11-07T12:00:00Z — session epoch', '', '**epoch:**', '',
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '', '**seq:**', '', '1', '',
            '## unknown block', 'Opaque', '',
        ].join(newline);
        files[path] = source;
        const archived = await memory.archiveActiveSession(path);
        const archiveContent = await vault.adapter.read(archived!);
        t.is(archiveContent, ['---', 'epoch: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '---', ''].join(newline) + source);
        let payload: unknown;
        const model: StreamChatModelLike = { stream(request, handlers) {
            payload = JSON.parse(String(request.messages[1].content));
            handlers.done({ choices: [{ message: { content: 'Synteza' } }] });
        } };
        const workflow = new ArchiveWorkflow(memory, { model: withModel ? model : null });
        const result = await workflow._summaryFromFiles([archived!], 'L1');
        if (withModel) {
            t.deepEqual(payload, { level: 'L1', count: 1,
                documents: [{ filename: 'legacy.md', content: '## unknown block\nOpaque' }] });
            t.is(result, 'Synteza');
        } else t.is(result, '# L1 raw concat (no LLM available)\n\n## legacy.md\n## unknown block\nOpaque');
        t.is(await vault.adapter.read(archived!), archiveContent, 'projekcja L1 nie zmienia bajtów archiwum');
    });
}

for (const withModel of [false, true]) test(`raw archive retains unknown body and hides epoch from L1 (model=${withModel})`, async t => {
    const { vault, files } = makeVault(), memory = new AgentMemory(vault, 'Lead');
    const path = `${memory.paths.sessionsActive}/legacy.md`;
    const unknown = 'Preamble\n## unknown block\nOpaque\n## session epoch\nUser heading\n';
    files[path] = '---\nagent: Lead\n---\n' + unknown
        + '## 2026-11-07T12:00:00Z — session epoch\n\n**epoch:**\n\naaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n\n**seq:**\n\n1\n\n'
        + '## 2026-11-07T12:00:01Z — session epoch\n\n**content:**\n\nBroken control record\n'
        + '## another unknown\nRetained\n';
    const archived = await memory.archiveActiveSession(path);
    const expected = unknown + '## another unknown\nRetained';
    let payload: unknown;
    const model: StreamChatModelLike = { stream(request, handlers) {
        payload = JSON.parse(String(request.messages[1].content));
        handlers.done({ choices: [{ message: { content: 'Synteza' } }] });
    } };
    const workflow = new ArchiveWorkflow(memory, { model: withModel ? model : null });
    const result = await workflow._summaryFromFiles([archived!], 'L1');
    if (withModel) {
        t.deepEqual(payload, { level: 'L1', count: 1, documents: [{ filename: 'legacy.md', content: expected }] });
        t.is(result, 'Synteza');
    } else t.is(result, '# L1 raw concat (no LLM available)\n\n## legacy.md\n' + expected);
    t.is(memory._parseFrontmatter(files[archived!]).epoch, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
});

test('porządki bez modelu: scalona notatka ma jeden nagłówek, a treść, nazwa i opis każdej zostają', async t => {
    const base = '.pkm-assistant/agents/jaskier/memory';
    const rule = '---\nTo nie są pola, tylko tekst między kreskami\n---\nTrzecia treść';
    const { vault, files } = makeVault({
        [`${base}/brain/user_ogrod_a.md`]: brainNoteFile('Ogród', 'user', 'Rzodkiewki w marcu', 'co sadzić'),
        [`${base}/brain/user_ogrod_b.md`]: brainNoteFile('Ogród jesienią', 'user', 'Czosnek --- w październiku', 'a---b').replace(/\n/g, '\r\n'),
        [`${base}/brain/user_ogrod_c.md`]: rule,
    });
    const workflow = new ArchiveWorkflow(new AgentMemory(vault, 'Jaskier'));
    const proposal = await workflow.proposeDedup();
    t.false(proposal.llmDriven);
    t.is((await workflow.applyDedup(proposal)).merged, 1);

    const notes = Object.keys(files).filter(path => path.startsWith(`${base}/brain/`));
    t.is(notes.length, 1);
    t.is(files[notes[0]], [
        brainNoteFile('Ogród', 'user', 'Rzodkiewki w marcu', 'co sadzić'),
        '---',
        '## Ogród jesienią\n\na---b\n\nCzosnek --- w październiku',
        '---',
        rule,
    ].join('\n\n'));
});
