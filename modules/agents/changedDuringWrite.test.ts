/** Plik agenta zmienia się w chwili zapisu: zostaje cudza zmiana i decyzja usera, a agent nie znika przy starcie. */
import test from 'ava';
import { register } from 'node:module';
import { changingDisk } from '../../core/testUtils/changingDisk.js';
import { FileChangedError, parseYaml, stringifyYaml } from '../../core/index.js';
import { Agent } from './Agent.js';
import { AgentLoader } from './AgentLoader.js';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const { AgentManager } = await import('./AgentManager.js');

const FILE = '.pkm-assistant/agents/mira.yaml';

function setup() {
    const disk = changingDisk(), vault = { adapter: disk.adapter } as never;
    const loader = new AgentLoader(vault);
    const agent = new Agent({ name: 'Mira', description: 'Opis', personality: 'Spokojna', disabled_tools: [] } as never);
    const manager = Object.create(AgentManager.prototype) as InstanceType<typeof AgentManager>;
    Object.assign(manager, { vault, loader, agents: new Map([['Mira', agent]]), _emit: () => {} });
    const yaml = () => parseYaml(disk.files.get(FILE)!) as Record<string, unknown>;
    return { ...disk, loader, agent, manager, yaml };
}
const describe = (text: string | undefined, description: string) => stringifyYaml({ ...parseYaml(text!) as object, description });

test('zmiana agenta wchodzi na wersję, która przyszła w trakcie zapisu', async t => {
    const d = setup();
    await d.loader.saveAgent(d.agent);
    d.intrude(FILE, text => describe(text, 'Opis z telefonu'));
    t.true(await d.manager.updateAgent('Mira', { personality: 'Rzeczowa' }));
    t.is(d.yaml().description, 'Opis z telefonu');
    t.is(d.yaml().personality, 'Rzeczowa');
    t.is(d.agent.description, 'Opis z telefonu');
});

test('agent usunięty w trakcie zapisu nie wraca, a błąd mówi o zmianie pliku', async t => {
    const d = setup();
    await d.loader.saveAgent(d.agent);
    const { read } = d.adapter;
    d.intrude(FILE, text => `${text}#`);
    d.adapter.read = async path => { if (path === FILE) d.files.delete(FILE); return read(path); };
    await t.throwsAsync(d.manager.updateAgent('Mira', { personality: 'Rzeczowa' }), { instanceOf: FileChangedError });
    t.false(d.files.has(FILE));
});

test('nowy agent nie nadpisuje pliku, który w tej chwili powstał pod jego nazwą', async t => {
    const d = setup();
    d.intrude(FILE, () => 'name: Mira\ndescription: Cudza\n');
    await t.throwsAsync(d.loader.saveAgent(d.agent), { instanceOf: FileChangedError });
    t.is(d.yaml().description, 'Cudza');
});

test('start z migracją: agent wczytuje się także wtedy, gdy jego plik zmienia się bez końca', async t => {
    for (const count of [1, Infinity]) {
        const d = setup();
        d.files.set(FILE, 'name: Mira\ndescription: Stary opis\nminion: szperacz\n');
        let version = 0;
        d.intrude(FILE, text => describe(text, `Wersja ${++version}`), count);
        const agent = await d.loader.loadAgentFromFile(FILE);
        t.is(agent?.name, 'Mira');
        t.is(d.yaml().description, `Wersja ${version}`);
        t.true(version <= 4);
    }
});

test('agent usunięty zaraz po zmianie ustawienia nie wraca z niedokończonego zapisu', async t => {
    const d = setup();
    d.agent.filePath = await d.loader.saveAgent(d.agent);
    const saving = d.loader.saveAgent(d.agent);
    t.true(await d.loader.deleteAgent(d.agent));
    await saving;
    t.false(d.files.has(FILE));
});
