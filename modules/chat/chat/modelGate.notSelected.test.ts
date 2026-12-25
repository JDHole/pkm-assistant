/** Bez wybranego modelu komunikat prosi o wybór modelu; o klucz API tylko dostawcę, który go bierze. */
import test from 'ava';
import { getLocale, setLocale } from '../../../core/i18n/index.js';
import { CHAT_PROVIDERS, createModelForRole } from '../../models/index.js';
import { conversationModelProblem } from './modelGate.js';
import { safeErrorText } from './safeErrorText.js';
import type { ChatViewLike } from './chatViewShape.js';

/** Widok z prawdziwym resolverem pod spodem. */
function viewFor(chat: Record<string, unknown>) {
    const env = { settings: { pkmAssistant: { chat } }, config: { chat: { providers: CHAT_PROVIDERS } } };
    const plugin = { env };
    return { env, plugin, app: {}, get_chat_model: () => createModelForRole(plugin as never, 'main') } as unknown as ChatViewLike;
}
const shown = (chat: Record<string, unknown>) => safeErrorText(conversationModelProblem(viewFor(chat), null, undefined));

test.serial('Ollama i świeża instalacja: prośba o wybór modelu, po polsku i po angielsku', t => {
    const locale = getLocale();
    t.teardown(() => setLocale(locale));
    for (const chat of [{ platform: 'ollama' }, {}]) {
        setLocale('pl');
        t.is(shown(chat), 'Nie wybrano modelu. Wybierz go w Ustawieniach > PKM Assistant > Modele.');
        setLocale('en');
        t.is(shown(chat), 'No model selected. Choose one in Settings > PKM Assistant > Models.');
    }
});

test('dostawca z kluczem, którego brak, dostaje dawny komunikat', t => {
    t.is(shown({ platform: 'anthropic' }), 'Chat model not configured. Please configure API key in Settings → PKM Assistant.');
});
