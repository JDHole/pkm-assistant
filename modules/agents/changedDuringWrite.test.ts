/** Plik agenta zmienia się w chwili zapisu: zostaje cudza zmiana i decyzja usera, a agent nie znika przy starcie. */
import test from 'ava';
import { register } from 'node:module';
import { changingDisk } from '../../core/testUtils/changingDisk.js';
import { FileChangedError, parseYaml, stringifyYaml } from '../../core/index.js';
import { Agent } from './Agent.js';
import { AgentLoader } from './AgentLoader.js';
import { VaultMap, VAULT_MAP_PATH } from './VaultMap.js';
import { SkillTemplateStore } from '../skills/index.js';
import { SubAgentTemplateStore } from '../sub-agents/index.js';
import { PlaybookManager } from '../onboarding/index.js';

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

// ── Szablony, mapy vaulta i kopia folderu agenta: przerwany zapis nie zostawia pustego pliku ──

const stores = {
    'szablon skilla': { file: '.pkm-assistant/templates/skills/plan/SKILL.md', open: (vault: never) => new SkillTemplateStore(vault) },
    'szablon suba': { file: '.pkm-assistant/templates/sub-agents/plan/SUB_AGENT.yaml', open: (vault: never) => new SubAgentTemplateStore(vault) },
};
for (const [name, { file, open }] of Object.entries(stores)) test(`${name}: zapis podmienia cały plik, a cudza zmiana w jego trakcie zostaje i trafia do formularza`, async t => {
    const d = changingDisk(), store = open({ adapter: d.adapter } as never);
    await store.createFromData({ name: 'plan', description: 'Opis', prompt: 'Przepis' } as never);
    await store.save('plan', { name: 'plan', description: 'Nowy opis', prompt: 'Przepis 2' } as never);
    t.true(d.files.get(file)!.includes('Nowy opis'));
    t.deepEqual(d.inPlace, []);

    d.intrude(file, text => text!.replace('Nowy opis', 'Opis z telefonu'));
    await t.throwsAsync(store.save('plan', { name: 'plan', description: 'Z formularza', prompt: 'Przepis 3' } as never), { instanceOf: FileChangedError });
    t.true(d.files.get(file)!.includes('Opis z telefonu'));
    t.is(store.get('plan')?.description, 'Opis z telefonu');
});

test('mapa vaulta: zapis podmienia plik, a startowa nie zastępuje mapy, która właśnie przyszła', async t => {
    const d = changingDisk(), map = new VaultMap({ adapter: d.adapter } as never);
    d.intrude(VAULT_MAP_PATH, () => '# Mapa z telefonu\n');
    await map.initialize();
    t.is(await map.readVaultMap(), '# Mapa z telefonu\n');
    await map.writeVaultMap('# Moja mapa\n');
    t.is(await map.readVaultMap(), '# Moja mapa\n');

    const playbook = new PlaybookManager({ adapter: d.adapter } as never), own = '.pkm-assistant/agents/mira/vault_map.md';
    const compile = () => playbook.compileVaultMap({ name: 'Mira', focusFolders: [{ path: 'Projekty/', access: 'readwrite' }] } as never,
        { agentManager: { getVaultMapDescriptions: async () => ({}), vaultMap: map } } as never);
    d.intrude(own, () => '# Skompilowana gdzie indziej\n');
    t.is(await compile(), d.files.get(own)!);
    t.deepEqual(d.inPlace, []);
});

test('archiwum agenta i jego folder kopiują się w całości', async t => {
    const d = setup();
    const base = '.pkm-assistant/agents/mira', files = { 'memory/brain.md': '# Pamięć', 'memory/brain/user_a.md': 'Notatka' };
    for (const dir of [`${base}/memory`, `${base}/memory/brain`]) await d.adapter.mkdir(dir);
    for (const [path, text] of Object.entries(files)) d.files.set(`${base}/${path}`, text);
    d.files.set(`${base}/vault_map.md`, '# Mapa');
    Object.assign(d.manager, { agentMemories: new Map([['Mira', {}]]) });
    t.true(await d.manager.archiveAgentMemory('Mira'));
    const copied = [...d.files].filter(([path]) => path.startsWith('.pkm-assistant/archive/')).map(([path, text]) => [path.replace(/^.*?mira_\d+\//, ''), text]);
    t.deepEqual(copied.sort(), [...Object.entries(files), ['vault_map.md', '# Mapa']].sort());
    t.deepEqual(d.inPlace, []);
});

test('nieudana kopia pamięci mówi, że agenta nie wolno usunąć, a brak folderu nie blokuje', async t => {
    const d = setup(), base = '.pkm-assistant/agents/mira';
    t.true(await d.manager.archiveAgentMemory('Mira'), 'nie ma czego kopiować');
    t.false([...d.files.keys()].some(path => path.startsWith('.pkm-assistant/archive/')));
    for (const dir of [base, `${base}/memory`]) await d.adapter.mkdir(dir);
    d.files.set(`${base}/memory/brain.md`, '# Pamięć');
    const read = d.adapter.read;
    d.adapter.read = async () => { throw new Error('ENOSPC'); };
    t.false(await d.manager.archiveAgentMemory('Mira'));
    d.adapter.read = read;
    t.true(await d.manager.archiveAgentMemory('Mira'), 'także bez wczytanej pamięci agenta');
});

test('nieudana kopia pamięci nie zostawia niepełnego folderu w archive/, a pamięć agenta i wcześniejsze archiwum zostają', async t => {
    const d = setup(), base = '.pkm-assistant/agents/mira', older = '.pkm-assistant/archive/mira_1';
    for (const dir of [base, `${base}/memory`, `${base}/memory/brain`, older]) await d.adapter.mkdir(dir);
    const kept = { [`${base}/memory/brain.md`]: '# Pamięć', [`${base}/memory/brain/user_a.md`]: 'Notatka', [`${older}/vault_map.md`]: '# Mapa' };
    for (const [path, text] of Object.entries(kept)) d.files.set(path, text);
    const read = d.adapter.read;
    d.adapter.read = async (path: string) => { if (path.endsWith('user_a.md')) throw new Error('EACCES'); return read(path); };

    t.false(await d.manager.archiveAgentMemory('Mira'));

    t.deepEqual((await d.adapter.list('.pkm-assistant/archive')).folders, [older]);
    t.deepEqual(Object.fromEntries(d.files), kept);
});
