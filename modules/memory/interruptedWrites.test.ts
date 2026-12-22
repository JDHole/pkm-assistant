/** Proces ginie w środku zapisu pamięci: po starcie każdy plik ma całą poprzednią albo całą nową treść. */
import test from 'ava';
import { finishPendingWrites, installFileReplacement } from '../../core/index.js';
import { AgentMemory } from './AgentMemory.js';

function disk() {
    const files = new Map<string, string>(), dirs = new Set<string>(), writes: string[] = [];
    const direct = (path: string) => (item: string) => item.startsWith(`${path}/`) && !item.slice(path.length + 1).includes('/');
    let killAt = 0, step = 0, die!: () => void;
    const adapter = {
        exists: async (path: string) => files.has(path) || dirs.has(path),
        read: async (path: string) => { const text = files.get(path); if (text === undefined) throw new Error('ENOENT'); return text; },
        write: async (path: string, text: string) => {
            if (killAt && ++step >= killAt) {
                if (step === killAt) { files.set(path, ''); die(); }
                await new Promise(() => {});
            }
            writes.push(path);
            files.set(path, text);
        },
        append: async (path: string, text: string) => { files.set(path, (files.get(path) ?? '') + text); },
        remove: async (path: string) => { files.delete(path); },
        mkdir: async (path: string) => { dirs.add(path); },
        list: async (path: string) => ({ files: [...files.keys()].filter(direct(path)), folders: [] }),
    };
    return {
        files, writes, adapter, kill: (at: number) => { killAt = at; step = 0; return new Promise<void>(resolve => { die = resolve; }); },
        revive: () => { killAt = 0; },
    };
}

const ACTIONS: Record<string, (memory: AgentMemory) => Promise<unknown>> = {
    'pełny zapis rozmowy': memory => memory.saveSession([
        { role: 'user', content: 'Pytanie' }, { role: 'assistant', content: 'Odpowiedź' }, { role: 'user', content: 'Ogon' }]),
    'stan agenta': memory => memory.stateManager.update(state => { state.last_used = 'inna.md'; }),
    'indeks pamięci': memory => memory.writeNaTeraz({ section: 'user', add: ['Jedzie w góry'] } as never),
    'nowa notatka': memory => memory.writeBrainNote({ name: 'Góry', description: 'Wyjazd', type: 'user', content: 'Zakopane' } as never),
    'archiwizacja': memory => memory.archiveActiveSession(),
};

for (const [name, action] of Object.entries(ACTIONS)) test(`zabity zapis: ${name}`, async t => {
    let whole = 0;
    for (let at = 1; at < 40; at++) {
        const d = disk();
        installFileReplacement(d.adapter, { mobile: true });
        const memory = new AgentMemory({ adapter: d.adapter }, 'Mira');
        await memory.appendToActiveSession({ type: 'user_message', content: 'Pytanie' });
        await memory.appendToActiveSession({ type: 'agent_message', content: 'Odpowiedź' });
        const before = new Map(d.files);
        const death = d.kill(at);
        const result = await Promise.race([death.then(() => 'zabity'), action(memory).then(() => 'cały')]);
        d.revive();
        await finishPendingWrites(d.adapter);
        for (const [path, text] of d.files) t.true(text.trim().length > 0, `${name}, zapis ${at}: pusty ${path}`);
        for (const path of before.keys()) if (!path.includes('/sessions/active/')) t.true(d.files.has(path), path);
        const fresh = new AgentMemory({ adapter: d.adapter }, 'Mira');
        const sessions = [...d.files.keys()].filter(path => /\/sessions\/(active|archive)\//.test(path));
        t.true(sessions.length > 0, 'rozmowa jest w aktywnych albo w archiwum');
        for (const path of sessions) t.deepEqual((await fresh.loadActiveSession(path)).messages.slice(0, 2).map(m => m.content), ['Pytanie', 'Odpowiedź']);
        t.true(Array.isArray((await fresh.stateManager.read()).active_sessions));
        t.deepEqual([...d.files.keys()].filter(path => path.includes('pending-writes')), []);
        if (result === 'cały') { whole = at; break; }
    }
    t.true(whole > 2, 'przerwano co najmniej dziennik i sam zapis');
});

test('zapis rozmowy, w której nic się nie zmieniło, nie rusza pliku', async t => {
    const d = disk();
    const memory = new AgentMemory({ adapter: d.adapter }, 'Mira');
    const path = await memory.appendToActiveSession({ type: 'user_message', content: 'Pytanie' });
    const messages = [{ role: 'user', content: 'Pytanie' }];
    await memory.saveSession(messages);
    const saved = d.files.get(path);
    d.writes.length = 0;
    await memory.saveSession(messages);
    await new AgentMemory({ adapter: d.adapter }, 'Mira').saveSession(messages, {}, { expectedSession: { path, epoch: memory.sessionEpoch } });
    t.deepEqual(d.writes, []);
    t.is(d.files.get(path), saved);

    await memory.saveSession([...messages, { role: 'assistant', content: 'Odpowiedź' }]);
    t.deepEqual(d.writes, [path]);
});

test('wiadomość, której dysk nie przyjął, wchodzi przy następnym zapisie', async t => {
    const d = disk();
    const memory = new AgentMemory({ adapter: d.adapter }, 'Mira');
    const path = await memory.appendToActiveSession({ type: 'user_message', content: 'Pytanie' });
    const messages = [{ role: 'user', content: 'Pytanie' }, { role: 'assistant', content: 'Tylko w oknie' }];
    const { write } = d.adapter;
    d.adapter.write = async () => { throw new Error('ENOSPC'); };
    await t.throwsAsync(memory.saveSession(messages), { message: 'ENOSPC' });
    d.adapter.write = write;
    await memory.saveSession(messages);
    t.deepEqual((await memory.loadActiveSession(path)).messages.map(m => m.content), ['Pytanie', 'Tylko w oknie']);
});

test('pusty plik wraca z najnowszej niepustej kopii tej rozmowy, a bez kopii zostaje pusty', async t => {
    const d = disk();
    const memory = new AgentMemory({ adapter: d.adapter }, 'Mira');
    const path = await memory.appendToActiveSession({ type: 'user_message', content: 'Pytanie' });
    const name = path.split('/').pop()!.replace(/\.md$/, ''), copy = d.files.get(path)!;
    d.files.set(path, '\0\0\0');
    t.true((await memory.loadActiveSession(path)).empty);
    t.is(await memory.recoverEmptySession(path), null);
    t.is(d.files.get(path), '\0\0\0');
    t.is(await memory.restoreActiveSession(), null, 'pusty plik nie zostaje bieżącą rozmową');

    d.files.set(`.pkm-assistant/backups/session-mira-${name}-1000.md.bak`, copy);
    d.files.set(`.pkm-assistant/backups/session-mira-${name}-2000.md.bak`, copy.replace('Pytanie', 'Nowsze pytanie'));
    d.files.set(`.pkm-assistant/backups/session-mira-${name}-3000.md.bak`, '');
    d.files.set(`.pkm-assistant/backups/session-mira-${name}_2-9000.md.bak`, copy.replace('Pytanie', 'Inna rozmowa'));
    t.is(await memory.recoverEmptySession(path), 2000);
    t.deepEqual((await memory.loadActiveSession(path)).messages.map(m => m.content), ['Nowsze pytanie']);
    t.is(await memory.recoverEmptySession(path), null, 'cały plik zostaje w spokoju');
});
