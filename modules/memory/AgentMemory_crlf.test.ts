/**
 * Frontmatter z końcami linii CRLF i z BOM (Windows, zewnętrzne edytory, synchronizacja):
 * odczyt widzi te same pola co przy LF, a zapis pola nie dubluje nagłówka i nie miesza
 * końców linii (`_setFrontmatterField` przepisuje cały plik na LF).
 */
import test from 'ava';
import { AgentMemory } from './AgentMemory.js';
import { RetrievalEngine } from './RetrievalEngine.js';
import { parseSessionFile } from './sessionParser.js';

function makeMemory() {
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
        list: async (folder: string) => ({
            files: [...files.keys()].filter(p => p.startsWith(`${folder}/`)), folders: [],
        }),
    } } as never, 'Jaskier');
    return { memory, files };
}

const NOTE = '---\nname: "Krótkie odpowiedzi"\ndescription: "Odpowiadaj krótko"\ntype: agent_rule\n---\nTreść\n';
const VARIANTS = {
    LF: NOTE,
    CRLF: NOTE.replace(/\n/g, '\r\n'),
    'BOM+LF': `\uFEFF${NOTE}`,
    'BOM+CRLF': `\uFEFF${NOTE.replace(/\n/g, '\r\n')}`,
};
const fences = (text: string) => (text.match(/^---\r?$/gm) || []).length;

for (const [variant, source] of Object.entries(VARIANTS)) {
    test(`notatka ${variant}: parser i listBrainNotes widzą name, description i type`, async t => {
        const { memory, files } = makeMemory();
        await memory.ensureMemoryStructure();
        files.set(`${memory.paths.brainNotes}/agent_rule_krotko.md`, source);

        t.like(memory._parseFrontmatter(source), { name: 'Krótkie odpowiedzi', description: 'Odpowiadaj krótko', type: 'agent_rule' });
        const [note] = await memory.listBrainNotes();
        t.like(note, { name: 'Krótkie odpowiedzi', description: 'Odpowiadaj krótko', type: 'agent_rule' });
    });
}

test('notatka CRLF i LF dają identyczny brain.md', async t => {
    const indexes: string[] = [];
    for (const source of Object.values(VARIANTS)) {
        const { memory, files } = makeMemory();
        await memory.ensureMemoryStructure();
        files.set(`${memory.paths.brainNotes}/agent_rule_krotko.md`, source);
        indexes.push((await memory.rebuildBrainIndex()).content);
    }
    t.regex(indexes[0]!, /- \[\[brain\/agent_rule_krotko\.md\]\] — Odpowiadaj krótko/);
    t.deepEqual(indexes, indexes.map(() => indexes[0]));
});

test('archiveBrainNote na pliku CRLF: jeden nagłówek, jeden rodzaj końca linii, stare pola zostają', async t => {
    const { memory, files } = makeMemory();
    await memory.ensureMemoryStructure();
    files.set(`${memory.paths.brainNotes}/agent_rule_krotko.md`, VARIANTS['BOM+CRLF']);

    const { targetPath } = await memory.archiveBrainNote('agent_rule_krotko.md', { archivedAt: '2026-12-23T00:00:00Z' });

    const archived = files.get(targetPath)!;
    t.is(fences(archived), 2);
    t.false(archived.includes('\r'));
    t.like(memory._parseFrontmatter(archived), { description: 'Odpowiadaj krótko', status: 'archived' });
});

test('stempel covered_by_l1 na sesji CRLF: jeden nagłówek, ponowienie nic nie zmienia', async t => {
    const { memory, files } = makeMemory();
    await memory.ensureMemoryStructure();
    const path = `${memory.paths.sessionsArchive}/s.md`;
    files.set(path, '---\r\ntype: archived_session\r\n---\r\n\r\n## User\r\nczesc\r\n');

    await memory._cleanupAfterL1(['s.md'], 'l1.md');
    const stamped = files.get(path)!;
    await memory._cleanupAfterL1(['s.md'], 'l1.md');

    t.is(stamped, '---\ntype: archived_session\ncovered_by_l1: l1.md\n---\n\n## User\nczesc\n');
    t.is(files.get(path), stamped);
});

test('kandydat z poczekalni zapisany w CRLF po akceptacji ma jeden nagłówek', async t => {
    const { memory, files } = makeMemory();
    const pending = await memory.writePendingRescue({ name: 'fakt', description: 'opis faktu', type: 'user', content: 'Treść faktu' });
    files.set(pending.path, `\uFEFF${files.get(pending.path)!.replace(/\n/g, '\r\n')}`);

    const [candidate] = await memory.listPendingRescue();
    t.like(candidate, { name: 'fakt', description: 'opis faktu', content: 'Treść faktu' });
    const note = await memory.acceptPendingRescue(candidate!.filename);

    const written = files.get(note.path)!;
    t.is(fences(written), 2);
    t.false(written.includes('\r'));
});

test('wyszukiwarka i parser sesji czytają nagłówek CRLF z BOM', async t => {
    const source = '\uFEFF---\r\ntitle: Ogród\r\n---\r\nTreść notatki\r\n';
    const engine = new RetrievalEngine({ vault: makeMemory().memory.vault as never }) as unknown as {
        _title(content: string, name: string): string;
        _excerptStart(content: string): string;
    };

    t.is(engine._title(source, 'plik.md'), 'Ogród');
    t.is(engine._excerptStart(source), 'Treść notatki');
    t.is(parseSessionFile(source).metadata.title, 'Ogród');
});
