/** Model wybrany w rozmowie a suby: worker bez własnego modelu idzie nim, reszta po swojemu. */
import test from 'ava';
import { createDelegateTool, createSubAgentTool, prepareDelegateExecution, __test__ } from './DelegateTool.js';
import { MCPClient } from './MCPClient.js';
import { SubAgentRunner, SubTaskRegistry } from '../sub-agents/index.js';
import { CHAT_PROVIDERS, clearModelCache } from '../models/index.js';
import type { ModelRef, ProviderAccountState } from '../models/index.js';
import { getLocale, setLocale } from '../../core/i18n/index.js';
import type { HttpRequestSpec } from '../../core/index.js';

type Dynamic = any;
/** Konto ChatGPT w stanie, który ustawia test; rozmowa idzie tym samym transportem co reszta. */
const account: Dynamic = {
    now: 'available' as ProviderAccountState, network: null as Dynamic,
    state: () => account.now, signature: () => 'konto', models: () => undefined, connect: () => account.network,
};
const CHOICE = { platform: 'groq', model: 'openai/gpt-oss-120b' };
const configs: Record<string, Dynamic> = {
    pisarz: { name: 'pisarz', description: '', tools: ['read', 'delegate'], role: 'worker' },
    uparty: { name: 'uparty', description: '', tools: ['read'], role: 'worker', model: 'openai/gpt-4o' },
    zwiadowca: { name: 'zwiadowca', description: '', tools: ['read'], role: 'researcher' },
};

function makePlugin(t: Dynamic, extra: Dynamic = {}, reply: (body: Dynamic) => Dynamic = () => ({ content: 'gotowe' })) {
    clearModelCache();
    const used: string[] = [];
    const agent = { name: 'Mira', models: { main: 'openai/gpt-agent' }, activeSubAgents: Object.keys(configs).map(name => ({ name })) };
    const registry = new SubTaskRegistry();
    t.teardown(async () => { await __test__._settleBackground(true); registry.dispose(); });
    const plugin: Dynamic = {
        subTaskRegistry: registry,
        agentManager: { getActiveAgent: () => agent, getAgent: () => agent, resolveSubAgentConfig: (name: string) => configs[name] },
        permissionSystem: { checkPermission: () => ({ allowed: true, requiresApproval: false }), requiresApproval: () => false },
        env: {
            settings: { pkmAssistant: {
                chat: { apiKeys: { openai: 'k', groq: 'k' } as Record<string, string> },
                modelLibrary: { main: [{ platform: 'openai', model: 'gpt-lib', isDefault: true }], minion: [{ platform: 'openai', model: 'gpt-mini', isDefault: true }] },
                limits: { subagent_stall_timeout_ms: 0, max_delegation_depth: 2 }, ...extra,
            } },
            config: { chat: { accounts: { chatgpt: account }, providers: CHAT_PROVIDERS, http: { send: async () => ({ status: 200, headers: {}, text: '', json: () => ({ data: [] }) }) },
                transport: { open: async (spec: HttpRequestSpec, sink: Dynamic) => {
                    const body = JSON.parse(spec.body as string);
                    used.push(`${new URL(spec.url).host}|${body.model}`);
                    sink.onChunk(`data: ${JSON.stringify({ choices: [{ delta: reply(body), finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
                    return { status: 200, headers: {}, body: '' };
                } } } },
        },
    };
    const delegate = createDelegateTool({}, { makeRunner: (runtime: Dynamic) => new SubAgentRunner({ app: {} as never, plugin: runtime, toolRegistry: plugin.toolRegistry }) as never });
    const tools = [{ ...delegate, source: 'built-in' }, { name: 'read', source: 'built-in', description: '', inputSchema: {}, execute: async () => 'x' }];
    plugin.toolRegistry = { filterByAgent: () => tools, getTool: (name: string) => tools.find(tool => tool.name === name) ?? null };
    plugin.mcpClient = new MCPClient(null as never, plugin, plugin.toolRegistry);
    return { plugin, agent, used };
}
function prepared(t: Dynamic, name: string, conversationModel?: ModelRef, extra?: Dynamic) {
    const { plugin, agent } = makePlugin(t, extra);
    const result = prepareDelegateExecution({ task: 'x' }, name === 'worker' ? { builtin: 'worker' } as Dynamic : { delegate: { name } } as Dynamic,
        agent as Dynamic, plugin.agentManager, plugin, { conversationModel });
    return result.success ? `${result.finalModel.providerId}/${result.finalModel.modelId}` : result.error;
}

for (const [name, withChoice, withoutChoice] of [
    ['pisarz', 'groq/openai/gpt-oss-120b', 'openai/gpt-agent'],
    ['worker', 'groq/openai/gpt-oss-120b', 'openai/gpt-agent'],
    ['uparty', 'openai/gpt-4o', 'openai/gpt-4o'],
    ['zwiadowca', 'openai/gpt-mini', 'openai/gpt-mini'],
] as const) {
    test.serial(`sub „${name}" z wyborem w rozmowie i bez niego`, t => {
        t.is(prepared(t, name, CHOICE), withChoice);
        t.is(prepared(t, name), withoutChoice);
    });
}

const NO_SUB_LIBRARY = { modelLibrary: { main: [{ platform: 'openai', model: 'gpt-lib', isDefault: true }] } };

test.serial('M-10: zwiadowca bez modelu dla swojej roli idzie modelem rozmowy, a bez wyboru jak dotąd głównym', t => {
    t.is(prepared(t, 'zwiadowca', CHOICE, NO_SUB_LIBRARY), 'groq/openai/gpt-oss-120b');
    t.is(prepared(t, 'zwiadowca', CHOICE, { ...NO_SUB_LIBRARY, useDeviceModels: true }), 'groq/openai/gpt-oss-120b');
    t.is(prepared(t, 'zwiadowca', undefined, NO_SUB_LIBRARY), 'openai/gpt-agent');
    t.regex(prepared(t, 'zwiadowca', { platform: 'xai', model: 'grok-4.6' }, NO_SUB_LIBRARY), /xai\/grok-4\.6/, 'niedostępny odmawia, nie spada na główny');
});

test.serial('M-10: własny model zwiadowcy i wybór agenta dla tej roli wygrywają z modelem rozmowy', t => {
    configs.zwiadowca.model = 'openai/gpt-4o';
    t.teardown(() => { delete configs.zwiadowca.model; });
    t.is(prepared(t, 'zwiadowca', CHOICE, NO_SUB_LIBRARY), 'openai/gpt-4o');
    delete configs.zwiadowca.model;
    const { plugin, agent } = makePlugin(t, NO_SUB_LIBRARY);
    Object.assign(agent.models, { minion: 'openai/gpt-zwiad' });
    const result = prepareDelegateExecution({ task: 'x' }, { delegate: { name: 'zwiadowca' } } as Dynamic, agent as Dynamic, plugin.agentManager, plugin, { conversationModel: CHOICE });
    t.is(result.success && result.finalModel.modelId, 'gpt-zwiad');
});

test.serial('M-10: model roli bez klucza też nie zrzuca zlecenia na model główny agenta', t => {
    const library = { modelLibrary: { main: [], minion: [{ platform: 'xai', model: 'grok-4.6', isDefault: true }] } };
    t.is(prepared(t, 'zwiadowca', CHOICE, library), 'groq/openai/gpt-oss-120b');
    t.is(prepared(t, 'zwiadowca', undefined, library), 'openai/gpt-agent');
});

test.serial('„Modele tego urządzenia" pomijają model z YAML, więc wtedy wygrywa wybór rozmowy', t => {
    t.is(prepared(t, 'uparty', CHOICE, { useDeviceModels: true }), 'groq/openai/gpt-oss-120b');
    t.is(prepared(t, 'uparty', undefined, { useDeviceModels: true }), 'openai/gpt-lib');
});

test.serial('niedostępny model rozmowy odmawia, zamiast wziąć model agenta', t => {
    t.regex(prepared(t, 'pisarz', { platform: 'xai', model: 'grok-4.6' }), /xai\/grok-4\.6/);
});

test.serial('przez MCP: pojedyncze zadanie, lista i worker zlecony przez workera idą modelem rozmowy', async t => {
    const { plugin, used } = makePlugin(t, {}, body => {
        const text = JSON.stringify(body.messages);
        return text.includes('zleć dalej') && !text.includes('tool_call_id')
            ? { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'delegate', arguments: JSON.stringify({ task: 'wnuk', aspect: 'worker' }) } }] }
            : { content: 'gotowe' };
    });
    const origin = { agentName: 'Mira', sessionPath: 'a.md', sessionEpoch: 'e', tabKey: 't' };
    const call = (args: Dynamic) => plugin.mcpClient.executeToolCall({ name: 'delegate', arguments: args }, 'Mira', { origin, conversationModel: CHOICE });
    await call({ task: 'zleć dalej', aspect: 'pisarz' });
    await __test__._settleBackground(true);
    t.is(plugin.subTaskRegistry.list().filter((task: Dynamic) => task.level === 2).length, 1, 'wnuk naprawdę wystartował');
    const first = used.splice(0);
    await call({ tasks: [{ task: 'raz', aspect: 'worker' }, { task: 'dwa', aspect: 'zwiadowca' }] });
    await __test__._settleBackground(true);
    t.deepEqual([...new Set(first)], ['api.groq.com|openai/gpt-oss-120b']);
    t.deepEqual(used.sort(), ['api.groq.com|openai/gpt-oss-120b', 'api.openai.com|gpt-mini']);
});

test.serial('kontynuacja wątku zostaje przy modelu rozmowy, choć nie ma go w bibliotece', async t => {
    const { plugin, used } = makePlugin(t);
    const origin = { agentName: 'Mira', sessionPath: 'a.md', sessionEpoch: 'e', tabKey: 't' };
    const started = await plugin.mcpClient.executeToolCall({ name: 'delegate', arguments: { task: 'raz', aspect: 'worker' } }, 'Mira', { origin, conversationModel: CHOICE });
    await __test__._settleBackground(true);
    const control = createSubAgentTool({}, { makeRunner: (runtime: Dynamic) => new SubAgentRunner({ app: {} as never, plugin: runtime, toolRegistry: plugin.toolRegistry }) as never });
    const result = await control.execute({ action: 'task', sub_id: started.sub_id, task: 'dalej', _invocationOrigin: origin, _invocationTurnKind: 'user' },
        {}, plugin, { conversationModel: CHOICE } as never) as Dynamic;
    await __test__._settleBackground(true);
    t.true(result.success, result.error);
    t.deepEqual(used, Array(2).fill('api.groq.com|openai/gpt-oss-120b'));
});

test.serial('model nie może podać wyboru w argumentach', async t => {
    const { plugin, used } = makePlugin(t);
    await plugin.mcpClient.executeToolCall({ name: 'delegate', arguments: { task: 'x', aspect: 'worker', conversationModel: CHOICE } }, 'Mira',
        { origin: { agentName: 'Mira', sessionPath: 'a.md', sessionEpoch: 'e' } });
    await __test__._settleBackground(true);
    t.false(used.some(item => item.includes('groq')));
});

const GPT = { platform: 'chatgpt', model: 'gpt-6.2-sol' };
const GPT_SUB = { modelLibrary: { main: [{ platform: 'openai', model: 'gpt-lib', isDefault: true }], minion: [{ ...GPT, isDefault: true }] } };
const SIGN_IN = 'You are not signed in to ChatGPT. Sign in under Settings, API Keys, ChatGPT.';
const NO_PLAN = 'You are signed in to ChatGPT, but you did not allow the plugin to use your plan. Allow it under Settings, API Keys, ChatGPT.';

function english(t: Dynamic) {
    const locale = getLocale();
    setLocale('en');
    account.network = { http: { send: async () => { throw new Error('test nie ma sieci'); } }, transport: { open: async () => { throw new Error('test nie ma sieci'); } } };
    t.teardown(() => { setLocale(locale); account.now = 'available'; });
}

test.serial('sub na ChatGPT bez logowania kończy się zdaniem o logowaniu, a nie płatnym modelem głównym', t => {
    english(t);
    t.is(prepared(t, 'zwiadowca', undefined, GPT_SUB), 'chatgpt/gpt-6.2-sol');
    account.now = 'signed_out';
    t.is(prepared(t, 'zwiadowca', undefined, GPT_SUB), SIGN_IN);
    t.is(prepared(t, 'zwiadowca', CHOICE, GPT_SUB), SIGN_IN, 'model rozmowy też nie zastępuje konta');
    t.is(prepared(t, 'zwiadowca', undefined, { ...GPT_SUB, useDeviceModels: true }), SIGN_IN);
    account.now = 'plan_off';
    t.is(prepared(t, 'zwiadowca', undefined, GPT_SUB), NO_PLAN);
});

test.serial('to samo, gdy ChatGPT wskazuje YAML suba, agent, rozmowa albo dopiero model główny', t => {
    english(t);
    account.now = 'signed_out';
    configs.uparty.model = 'chatgpt/gpt-6.2-sol';
    t.teardown(() => { configs.uparty.model = 'openai/gpt-4o'; });
    t.is(prepared(t, 'uparty', CHOICE), SIGN_IN);
    t.is(prepared(t, 'pisarz', GPT), SIGN_IN);
    t.is(prepared(t, 'zwiadowca', GPT, NO_SUB_LIBRARY), SIGN_IN);

    const { plugin, agent } = makePlugin(t, { modelLibrary: { main: [], minion: [{ platform: 'xai', model: 'grok-4.6', isDefault: true }] } });
    agent.models.main = 'chatgpt/gpt-6.2-sol';
    for (const target of [{ builtin: 'worker' }, { delegate: { name: 'zwiadowca' } }] as Dynamic[]) {
        const result = prepareDelegateExecution({ task: 'x' }, target, agent as Dynamic, plugin.agentManager, plugin, {});
        t.is(result.success ? 'wystartował' : result.error, SIGN_IN);
    }
});

test.serial('przez MCP: po wygaśnięciu logowania nie wychodzi ani jedno żądanie na klucz API', async t => {
    english(t);
    account.now = 'signed_out';
    const { plugin, used } = makePlugin(t, GPT_SUB);
    const origin = { agentName: 'Mira', sessionPath: 'a.md', sessionEpoch: 'e', tabKey: 't' };
    const result = await plugin.mcpClient.executeToolCall({ name: 'delegate', arguments: { task: 'raz', aspect: 'zwiadowca', background: false } }, 'Mira', { origin });
    await __test__._settleBackground(true);
    t.deepEqual(used, []);
    t.true(JSON.stringify([result, plugin.subTaskRegistry.list().map((task: Dynamic) => task.error)]).includes(SIGN_IN));
});

test.serial('wątek suba na ChatGPT bez logowania mówi o logowaniu, zamiast kazać założyć nowego', t => {
    english(t);
    const { plugin, agent } = makePlugin(t, GPT_SUB);
    account.now = 'signed_out';
    let closed = 0;
    plugin.subTaskRegistry = { getThread: () => ({ threadId: 'w', phase: 'idle', config: { subConfig: configs.zwiadowca, providerId: 'chatgpt', modelId: 'gpt-6.2-sol' } }), closeThread: () => { closed++; } };
    const run = () => prepareDelegateExecution({ task: 'x' }, { delegate: { name: 'zwiadowca' } } as Dynamic, agent as Dynamic, plugin.agentManager, plugin, { threadId: 'w' });
    const refused = run();
    t.is(refused.success ? 'wystartował' : refused.error, SIGN_IN);
    t.is(closed, 0);
    account.now = 'available';
    const resumed = run();
    t.is(resumed.success && resumed.finalModel.modelId, 'gpt-6.2-sol');
});
