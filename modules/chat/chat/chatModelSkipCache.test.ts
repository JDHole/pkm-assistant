/**
 * `get_chat_model({ skipCache })` musi doprowadzić flagę do resolvera na KAŻDEJ gałęzi: dwie tury
 * na jednej instancji `ChatModel` przerywają się nawzajem (gotcha 2 w `modules/models/CLAUDE.md`).
 */
import test from 'ava';
import { get_chat_model } from './chat_model.js';
import { CHAT_PROVIDERS, clearModelCache } from '../../models/index.js';
import type { ChatModel } from '../../models/index.js';

const CHOICE = { model: { platform: 'groq', model: 'openai/gpt-oss-120b' } };
const cases = [
    { name: 'biblioteka', agent: { name: 'Mira' }, device: false, choice: null, expected: 'gpt-5' },
    { name: 'własny model agenta', agent: { name: 'Mira', models: { main: 'openai/gpt-4o' } }, device: false, choice: null, expected: 'gpt-4o' },
    { name: 'modele urządzenia', agent: { name: 'Mira', models: { main: 'openai/gpt-4o' } }, device: true, choice: null, expected: 'gpt-5' },
    { name: 'model rozmowy', agent: { name: 'Mira', models: { main: 'openai/gpt-4o' } }, device: true, choice: CHOICE, expected: CHOICE.model.model },
];

for (const { name, agent, device, choice, expected } of cases) {
    test.serial(`${name}: skipCache daje świeżą instancję i nie rusza wspólnej`, t => {
        clearModelCache();
        const env = {
            settings: { pkmAssistant: { useDeviceModels: device, modelLibrary: { main: [{ platform: 'openai', model: 'gpt-5', isDefault: true }] },
                chat: { apiKeys: { openai: 'k', groq: 'k' } } } },
            config: { chat: { providers: CHAT_PROVIDERS, http: { send: async () => { throw new Error('x'); } }, transport: { open: async () => { throw new Error('x'); } } } },
            chatModel: null as ChatModel | null,
        };
        const view = { env, plugin: { env, agentManager: { getActiveAgent: () => agent } } };
        const get = (skipCache: boolean) => get_chat_model.call(view as never, { skipCache, agent: agent as never, choice });
        const shared = get(false);
        t.is(shared?.modelId, expected);
        t.is(get(false), shared);
        const fresh = get(true);
        t.is(fresh?.modelId, expected);
        t.not(fresh, shared);
        t.is(env.chatModel, shared);
    });
}
