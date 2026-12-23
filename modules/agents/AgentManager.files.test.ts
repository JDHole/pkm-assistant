/** Agent, którego plik zniknął poza wtyczką, a także stany pośrednie zmiany nazwy i ponownego wczytania. */
import test from 'ava';
import type { ExecutionContext } from 'ava';
import { register } from 'node:module';
import { changingDisk } from '../../core/testUtils/changingDisk.js';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const { AgentManager } = await import('./AgentManager.js');

const FOLDER = '.pkm-assistant/agents';
const yaml = (name: string) => `name: ${name}\naccess_policy_version: 2\ndisabled_tools: []\n`;

async function setup(t: ExecutionContext) {
    const disk = changingDisk();
    await disk.adapter.mkdir(FOLDER);
    for (const name of ['Mira', 'Borys']) disk.files.set(`${FOLDER}/${name.toLowerCase()}.yaml`, yaml(name));
    const manager = new AgentManager({ adapter: disk.adapter } as never, {} as never);
    await manager.initialize();
    manager.switchAgent('Mira');
    const events: string[] = [];
    manager.on((event, data) => { events.push([event, data.agent ?? data.to ?? ''].filter(Boolean).join(' ')); });
    const timer = window.setTimeout;
    window.setTimeout = ((run: () => void) => timer(run, 0)) as typeof window.setTimeout;
    t.teardown(() => { window.setTimeout = timer; });
    return { ...disk, manager, events, names: () => manager.getAllAgents().map(agent => agent.name) };
}

test.serial('agent, którego plik usunięto na innym urządzeniu, znika, a jego pamięć nie jest już niczyją pamięcią', async t => {
    const d = await setup(t);
    await d.manager.checkAgentFiles();
    t.deepEqual(d.names(), ['Jaskier', 'Mira', 'Borys']);
    d.files.delete(`${FOLDER}/mira.yaml`);
    await d.manager.checkAgentFiles();
    t.deepEqual(d.names(), ['Jaskier', 'Borys']);
    t.is(d.manager.getAgentMemory('Mira'), null);
    t.deepEqual([d.manager.isAgentGone('Mira'), d.manager.isAgentGone('Borys')], [true, false]);
    t.deepEqual(d.events, ['agent:switched', 'agent:deleted Mira']);
    t.is(d.manager.getActiveAgent()?.name, 'Jaskier');
});

test.serial('plik, który wraca przed drugim pytaniem, i nieosiągalny folder nie usuwają agenta', async t => {
    const d = await setup(t), wait = window.setTimeout;
    const text = d.files.get(`${FOLDER}/mira.yaml`)!;
    d.files.delete(`${FOLDER}/mira.yaml`);
    window.setTimeout = ((run: () => void) => { d.files.set(`${FOLDER}/mira.yaml`, text); return wait(run, 0); }) as typeof window.setTimeout;
    await d.manager.checkAgentFiles();
    t.true(d.files.has(`${FOLDER}/mira.yaml`));
    t.deepEqual(d.names(), ['Jaskier', 'Mira', 'Borys']);

    d.files.clear();
    d.adapter.list = async () => ({ files: [], folders: [] });
    await d.manager.checkAgentFiles();
    t.deepEqual(d.names(), ['Jaskier', 'Mira', 'Borys']);
    t.deepEqual(d.events, []);
});

test.serial('zagubiony plik, który wrócił, i nowa nazwa z innego urządzenia dają agenta bez restartu', async t => {
    const d = await setup(t);
    d.files.delete(`${FOLDER}/mira.yaml`);
    d.files.set(`${FOLDER}/marta.yaml`, yaml('Marta'));
    await d.manager.checkAgentFiles();
    t.deepEqual(d.names(), ['Jaskier', 'Borys', 'Marta']);
    t.deepEqual(d.events, ['agent:created Marta', 'agent:switched', 'agent:deleted Mira'], 'nowy jest, zanim znika stary');
    d.files.set(`${FOLDER}/mira.yaml`, yaml('Mira'));
    await d.manager.checkAgentFiles();
    t.deepEqual(d.names(), ['Jaskier', 'Borys', 'Marta', 'Mira']);
    t.truthy(d.manager.getAgentMemory('Mira'));
});

test.serial('zmiana nazwy i usunięcie we wtyczce nie wyglądają w połowie jak zniknięcie agenta', async t => {
    const d = await setup(t), init = d.manager._initializeMemoryForAgent.bind(d.manager);
    const during: unknown[] = [];
    d.manager._initializeMemoryForAgent = async agent => {
        await d.manager.checkAgentFiles();
        during.push([d.manager.isAgentGone('Mira'), d.manager.getAgent('Mira') === agent]);
        return init(agent);
    };
    t.true(await d.manager.renameAgent('Mira', 'Marta'));
    t.deepEqual(during, [[false, true]]);
    t.deepEqual(d.events, ['agent:renamed Marta']);
    t.is(d.manager.getAgentMemory('Marta')?.agentName, 'Marta');
});

test.serial('ponowne wczytanie nie zostawia ani chwili bez agenta i nie zmienia aktywnego', async t => {
    const d = await setup(t), read = d.adapter.read;
    const seen = new Set<unknown>();
    d.adapter.read = async (path: string) => { seen.add([d.manager.isAgentGone('Mira'), d.manager.getActiveAgent()?.name].join()); return read(path); };
    d.files.delete(`${FOLDER}/borys.yaml`);
    await d.manager.reload();
    t.deepEqual([...seen], ['false,Mira']);
    t.deepEqual(d.names(), ['Jaskier', 'Mira']);
    t.is(d.manager.getAgentMemory('Borys'), null);
});

test.serial('agent utworzony guzikiem zna swój plik, więc zmiana nazwy i usunięcie w tej samej sesji nie zostawiają starego', async t => {
    const d = await setup(t);
    await d.manager.createAgent({ name: 'Nowy' } as never);
    t.is(d.manager.getAgent('Nowy')?.filePath, `${FOLDER}/nowy.yaml`);
    t.true(await d.manager.renameAgent('Nowy', 'Atlas'));
    t.deepEqual([d.files.has(`${FOLDER}/nowy.yaml`), d.files.has(`${FOLDER}/atlas.yaml`)], [false, true]);
    t.true(await d.manager.deleteAgent('Atlas'));
    t.false(d.files.has(`${FOLDER}/atlas.yaml`));
});
