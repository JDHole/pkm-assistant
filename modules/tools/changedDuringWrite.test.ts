/** Plik zmienia się w chwili zapisu narzędzia: zostaje cudza zmiana, a agent dostaje prawdę o wyniku. */
import test from 'ava';
import { changingDisk } from '../../core/testUtils/changingDisk.js';
import { AgentMemory } from '../memory/index.js';
import { createMemorySaveTool } from './MemorySaveTool.js';
import { createWriteTool } from './WriteTool.js';
import { TodoFileStore } from './built-in-servers/artifacts/TodoTool.js';

test('todo: odhaczone zadanie i zadanie dopisane w trakcie zostają na jednej liście', async t => {
    const disk = changingDisk(), store = new TodoFileStore({ adapter: disk.adapter as never });
    const { state } = await store.create('Mira', 's1', ['Kupić bilety']);
    disk.intrude(store.path('Mira', 's1'), text => `${text!.trimEnd()}\n- [ ] Spakować plecak\n`);
    const result = await store.patch('Mira', 's1', [{ op: 'check_item', blockId: state.items[0].blockId }]);
    t.deepEqual(result.state.items.map(item => [item.text, item.checked]), [['Kupić bilety', true], ['Spakować plecak', false]]);
});

test('memory_save: notatka o tej samej nazwie, która właśnie przyszła, zostaje, a agent wie, że już istnieje', async t => {
    const disk = changingDisk(), memory = new AgentMemory({ adapter: disk.adapter }, 'Mira');
    disk.intrude(path => path.includes('/brain/'), () => 'cudza notatka');
    const result = await createMemorySaveTool().execute({ name: 'Góry', description: 'Wyjazd', type: 'user', content: 'Zakopane' } as never, {} as never,
        { agentManager: { getActiveAgent: () => ({ name: 'Mira' }), getAgentMemory: () => memory, getActiveMemory: () => memory } } as never) as { success: boolean; code?: string };
    t.is(result.success, false);
    t.is(result.code, 'note_already_exists');
    t.deepEqual([...disk.files].filter(([path]) => path.includes('/brain/')).map(([, text]) => text), ['cudza notatka']);
});

test('write na ukrytym pliku: podmiana zamiast zerowania, patch i dopisek wchodzą na nowszą wersję, a replace odmawia', async t => {
    const path = '.pkm-assistant/artifacts/plan.md';
    const run = async (args: Record<string, unknown>) => {
        const disk = changingDisk(new Map([[path, 'A\nB\n']]));
        disk.intrude(path, text => `${text}Z telefonu\n`);
        const result = await createWriteTool().execute({ path, _invocationAgentName: 'Nika', ...args } as never,
            { vault: { adapter: disk.adapter, getAbstractFileByPath: () => null } } as never,
            { agentManager: { getAgent: () => ({ name: 'Nika', admin_access: true }), getActiveAgent: () => ({ name: 'Nika', admin_access: true }) } } as never) as { success: boolean; error?: string };
        t.deepEqual(disk.inPlace, []);
        return { ...result, text: disk.files.get(path) };
    };
    t.is((await run({ mode: 'patch', old_text: 'B', new_text: 'b' })).text, 'A\nb\nZ telefonu\n');
    t.is((await run({ mode: 'append', content: 'C\n' })).text, 'A\nB\nZ telefonu\nC\n');
    const replaced = await run({ mode: 'replace', content: 'nowa całość' });
    t.is(replaced.success, false);
    t.regex(replaced.error!, /changed outside the plugin|zmienił się w tym czasie/);
    t.is(replaced.text, 'A\nB\nZ telefonu\n');
});
