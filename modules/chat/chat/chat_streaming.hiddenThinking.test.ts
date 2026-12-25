/**
 * Wyłączone „Pokaż myślenie AI": model i tak przysyła myślenie, bo to jego jedyny znak życia
 * (streszczenie OpenAI idzie zawsze). Na ekranie nie zmienia ono niczego.
 */
import test from 'ava';
import { handle_chunk } from './chat_streaming.js';
import { render_messages } from './chat_messages.js';
import { t as text } from '../../../core/i18n/index.js';

type Dynamic = any;
const thought = { choices: [{ message: { content: '', reasoning_content: 'Myślę' } }] };
const answer = { choices: [{ message: { content: 'Gotowe', reasoning_content: 'Myślę' } }] };

function makeView(showThinking: boolean | undefined, container: Dynamic = null) {
    const seen: string[] = [];
    const view: Dynamic = {
        env: { settings: { pkmAssistant: { showThinking } } },
        _streamCtxMap: new Map(), chatTabs: [], current_message_container: container,
        hideTypingIndicator() { seen.push('koniec wskaźnika'); },
        _ensureAgentMessageContainer() { seen.push('dymek'); this.current_message_container = {}; },
        _streamRenderThrottle: () => ({ request: ({ text, reasoning }: Dynamic) => { seen.push(`klatka ${text}|${reasoning}`); } }),
    };
    return { seen, chunk: (response: Dynamic) => { handle_chunk.call(view, response, ''); } };
}

test('ukryte myślenie zostawia wskaźnik pisania i nie tworzy dymka, dopóki nie ma treści', t => {
    const { seen, chunk } = makeView(false);
    chunk(thought); chunk(thought);
    t.deepEqual(seen, []);
    chunk(answer);
    t.deepEqual(seen, ['koniec wskaźnika', 'dymek', 'klatka Gotowe|']);
});

test('ukryte myślenie po wynikach narzędzi też niczego nie rusza', t => {
    const { seen, chunk } = makeView(false, {});
    chunk(thought);
    t.deepEqual(seen, []);
});

test('włączone myślenie maluje się od pierwszego kawałka, także przy ustawieniu domyślnym', t => {
    for (const setting of [true, undefined]) {
        const { seen, chunk } = makeView(setting);
        chunk(thought);
        t.deepEqual(seen, ['koniec wskaźnika', 'dymek', 'klatka |Myślę']);
    }
});

test('ponowne narysowanie rozmowy pokazuje zapamiętane myślenie tylko przy włączonym ustawieniu', async t => {
    const drawn = async (showThinking?: boolean) => {
        const messages_container: Dynamic = createDiv();
        await render_messages.call({
            messages_container, app: {}, env: { settings: { pkmAssistant: { showThinking } } },
            rollingWindow: { messages: [
                { role: 'assistant', content: '', reasoning_content: 'Samo myślenie' },
                { role: 'assistant', content: 'Odpowiedź.', reasoning_content: 'Myślę' },
            ] },
            plugin: { agentManager: { getActiveAgent: () => ({ name: 'Jaskier', color: '#fff' }) } },
            _drawConnectorLines() {}, scrollToBottom() {}, addMessageActions() {}, _renderMultimodalUserContent() {}, _renderUserText() {}, _renderCacheSavingsBadge() {}, _contentBlocksToText: () => '',
        } as Dynamic);
        const read = (el: Element): string[] => [el.textContent || '', ...Array.from(el.children).flatMap(read)];
        // Zwinięty kafelek trzyma samo myślenie dopiero po rozwinięciu, więc liczymy jego tytuł.
        return { bubbles: messages_container.children.length as number, thinking: read(messages_container).filter(line => line === text('thinking.done')).length };
    };
    t.deepEqual(await drawn(), { bubbles: 2, thinking: 2 });
    t.deepEqual(await drawn(false), { bubbles: 1, thinking: 0 });
});
