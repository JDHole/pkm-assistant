import test from 'ava';
import { RollingWindow } from './RollingWindow.js';
import { regenerateLastResponse } from './chat_messages.js';

/**
 * BUG C2 — "ponów ostatnią odpowiedź" dla wiadomości usera Z ZAŁĄCZNIKIEM wysyłało `[object Object]`.
 *
 * `RollingMessage.content` bywa `ContentBlock[]` (załącznik/wzmianka dokłada blok `{type:'image_url', ...}` obok
 * `{type:'text', text}` — patrz `RollingWindow.ts`), więc tekst pytania trzeba złożyć z bloków `text`.
 *
 * Ponowienie idzie z pominięciem pola: szkic w nim ma zostać. Pełną drogę sprawdza `chatButtons.flow.test.ts`.
 */
type TestDynamic = any;

function buildFakeThis(rw: RollingWindow) {
    const fakeThis: TestDynamic = {
        rollingWindow: rw,
        input_area: { value: 'szkic' },
        get_chat_model: () => ({ stream() {} }),
        _showQueuedIndicator() {},
        _sent: null as unknown,
    };
    fakeThis.send_message = async (opts: TestDynamic) => { fakeThis._sent = opts.queued.text; };
    return fakeThis;
}

test('BUG C2: ponowienie wiadomości z tablicą bloków wysyła połączony TEKST, nie [object Object]', async t => {
    const rw = new RollingWindow({ maxTokens: 1000, systemPrompt: 'sys' });
    await rw.addMessage('user', [
        { type: 'text', text: 'Podsumuj ten plik: ' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        { type: 'text', text: 'dzięki' },
    ] as TestDynamic);
    await rw.addMessage('assistant', 'Oto podsumowanie.');

    const fakeThis = buildFakeThis(rw);
    await regenerateLastResponse.call(fakeThis);

    t.is(fakeThis._sent, 'Podsumuj ten plik: \ndzięki');
    t.is(fakeThis.input_area.value, 'szkic');
});

test('przypomnienie dopisane przez pętlę nie jest pytaniem do ponowienia', async t => {
    const rw = new RollingWindow({ maxTokens: 1000, systemPrompt: 'sys' });
    await rw.addMessage('user', 'zwykłe pytanie');
    await rw.addMessage('assistant', 'szukam');
    await rw.addMessage('user', 'Deleguj to zadanie.', { _nudge: true });
    await rw.addMessage('assistant', 'zwykła odpowiedź');

    const fakeThis = buildFakeThis(rw);
    await regenerateLastResponse.call(fakeThis);

    t.is(fakeThis._sent, 'zwykłe pytanie');
});
