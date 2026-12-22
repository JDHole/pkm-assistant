/** Streszczenie skróconej rozmowy na prawdziwej drodze: dwa urządzenia, `git merge-file`, naprawa i odczyt. */
import test from 'ava';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentMemory } from './AgentMemory.js';

function gitMerge(base: string, ours: string, theirs: string): string {
    const dir = mkdtempSync(join(process.cwd(), '.k05-git-'));
    try {
        for (const [name, text] of [['base', base], ['a', ours], ['b', theirs]]) writeFileSync(join(dir, name), text);
        return spawnSync('git', ['merge-file', '-p', join(dir, 'a'), join(dir, 'base'), join(dir, 'b')], { encoding: 'utf8' }).stdout;
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function device(source?: string) {
    const files = new Map<string, string>(), dirs = new Set<string>();
    const memory = new AgentMemory({ adapter: {
        read: async path => { const text = files.get(path); if (text === undefined) throw new Error('missing'); return text; },
        write: async (path, text) => { files.set(path, text); },
        append: async (path, text) => { files.set(path, (files.get(path) ?? '') + text); },
        exists: async path => files.has(path) || dirs.has(path),
        mkdir: async path => { dirs.add(path); },
        list: async () => ({ files: [], folders: [] }),
    } }, 'Mira');
    const path = `${memory.paths.sessionsActive}/mira_2026-12-22_10-00.md`;
    if (source !== undefined) files.set(path, source);
    const at = (second: number) => `2026-12-22T10:00:${String(second).padStart(2, '0')}.000Z`;
    return {
        path, memory, files, text: () => files.get(path)!,
        say: (id: string, second: number) => memory.appendSessionEvent(path, { type: second % 2 ? 'user_message' : 'agent_message', message_id: id, content: `Treść ${id}`, timestamp: at(second) }),
        shorten: (...replaced: string[]) => memory.appendContextSummary(path, { text: 'Streszczenie', count: 1, emergency: false, kept: 2, replaced: new Set(replaced) }, null),
        read: async () => {
            const { messages, contextSummary } = await memory.loadActiveSession(path);
            return { all: messages.map(message => message.content.slice(6)), visible: messages.slice(contextSummary?.covered ?? 0).map(message => message.content.slice(6)) };
        },
    };
}

test('K-05: streszczenie nie zasłania wiadomości, które drugie urządzenie dopisało przed skróceniem', async t => {
    const start = await device('---\nagent: Mira\n---\n\n');
    for (const [id, second] of [['q1', 1], ['a1', 2]] as const) await start.say(id, second);
    const base = start.text();

    const other = await device(base);
    await other.say('b1', 3);
    await other.say('b2', 4);
    // Skrócenie w środku rundy: zachowane wiadomości wchodzą do pliku dopiero po streszczeniu.
    const here = await device(base);
    await here.shorten('q1', 'a1');
    await here.say('a3', 5);
    await here.say('a4', 6);
    t.deepEqual(await here.read(), { all: ['q1', 'a1', 'a3', 'a4'], visible: ['a3', 'a4'] }, 'przed scaleniem rozmowa jest skrócona');

    const merged = await device(gitMerge(base, here.text(), other.text()));
    t.deepEqual(await merged.read(), { all: ['q1', 'a1', 'b1', 'b2', 'a3', 'a4'], visible: ['b1', 'b2', 'a3', 'a4'] });

    // Numery w scalonym pliku nie rosną, a następne skrócenie i tak zostaje uznane.
    await merged.say('a5', 7);
    await merged.shorten('q1', 'a1', 'b1', 'b2', 'a3');
    t.deepEqual((await merged.read()).visible, ['a4', 'a5']);
});

test('K-05: wiadomość drugiego urządzenia wstawiona między zastąpione przywraca całą rozmowę', async t => {
    const start = await device('---\nagent: Mira\n---\n\n');
    await start.say('q1', 1);
    const base = start.text();
    const other = await device(base);
    await other.say('b1', 3);
    const here = await device(base);
    for (const [id, second] of [['a1', 2], ['q2', 5], ['a2', 6]] as const) await here.say(id, second);
    await here.shorten('q1', 'a1', 'q2');
    t.deepEqual((await here.read()).visible, ['a2']);
    const merged = await device(gitMerge(base, here.text(), other.text()));
    t.deepEqual(await merged.read(), { all: ['q1', 'a1', 'b1', 'q2', 'a2'], visible: ['q1', 'a1', 'b1', 'q2', 'a2'] });
});
