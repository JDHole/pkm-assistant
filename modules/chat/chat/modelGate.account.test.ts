/** Rozmowa na modelu z konta ChatGPT, gdy konta nie ma albo nie dało zgody: zdanie o logowaniu, nie o kluczu. */
import test from 'ava';
import { getLocale, setLocale } from '../../../core/i18n/index.js';
import { CHAT_PROVIDERS } from '../../models/index.js';
import { listModelChoices } from './modelChoice.js';
import { modelRefusalText } from './modelCommand.js';
import { conversationModelProblem } from './modelGate.js';
import type { ChatViewLike } from './chatViewShape.js';

function viewFor(state: 'available' | 'signed_out' | 'plan_off', platform = 'chatgpt') {
    const models = [{ id: 'model-b', efforts: ['low', 'medium', 'high'] }, { id: 'model-a', efforts: [] }];
    const env = {
        settings: { pkmAssistant: { chat: {}, modelLibrary: { main: [{ platform, model: 'model-b', isDefault: true }, { platform, model: 'model-a' }] } } },
        config: { chat: { providers: CHAT_PROVIDERS, accounts: { chatgpt: { state: () => state, models: () => models, signature: () => state } } } },
    };
    return { env, plugin: { env }, app: {}, get_chat_model: () => null } as unknown as ChatViewLike;
}

test.serial('powód mówi o koncie, a siła myślenia o katalogu', t => {
    const locale = getLocale(); setLocale('en'); t.teardown(() => setLocale(locale));
    const domyslny = (view: ChatViewLike) => conversationModelProblem(view, null, undefined)!.message;
    t.is(domyslny(viewFor('signed_out')), 'This conversation uses ChatGPT / model-b, but you are not signed in to ChatGPT. Sign in under Settings, AI connection, or pick another model with /model.');
    t.true(domyslny(viewFor('plan_off')).includes('not allowed to use your ChatGPT plan'));
    t.true(domyslny(viewFor('signed_out', 'anthropic')).startsWith('Chat model not configured'));
    t.deepEqual(listModelChoices(viewFor('available')).options.map(option => [option.model, option.availability, option.supportsEffort]), [['model-b', 'available', true], ['model-a', 'available', false]]);
    t.is(modelRefusalText('signed_out', 'X'), 'X cannot be selected: sign in to ChatGPT in Settings first.');
});
