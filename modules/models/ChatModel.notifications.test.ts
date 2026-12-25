/**
 * `notices` jest OPCJONALNĄ zależnością `ChatModel`, a zwykła tura NIE POKAZUJE żadnej notki -
 * ani przy budowie modelu, ani przy starcie streamu. Jedyna notka modułu mówi o za małym oknie
 * modelu Ollamy: `ChatModel.contextOverflow.test.ts`.
 *
 * Powód decyzji: dawna notka „Loaded model: …" miała ZERO testów, a techniczny komunikat przy
 * każdej zmianie modelu to szum na ekranie usera. Odnotowane jako świadome odstępstwo.
 */
import test from 'ava';
import { createChatModel } from './ChatModel.js';
import { deepseekProvider } from './providers/deepseek.js';
import { acquireSlot } from './requestGate.js';
import { CapturingHttpClient, ScriptedTransport, makeCtx, makeSettings } from './testing/harness.js';
import type { NoticeHandle, NoticeLike } from './contracts.js';

function spyNotices(): NoticeLike & { shown: string[] } {
    const shown: string[] = [];
    return {
        shown,
        show(message: string): NoticeHandle | null {
            shown.push(message);
            return { hide: () => {} };
        },
    };
}

test('ChatModel NIE pokazuje powiadomienia przy budowie ani przy starcie streamu', async t => {
    const notices = spyNotices();
    const transport = new ScriptedTransport();
    const model = createChatModel({
        provider: deepseekProvider,
        ctx: makeCtx({ modelId: 'deepseek-flash', apiKey: 'sk-test' }),
        http: new CapturingHttpClient(),
        transport,
        gate: { acquireSlot },
        notices,
        settings: makeSettings({ chat: { platform: 'deepseek' } }),
    });

    t.deepEqual(notices.shown, [], 'budowa modelu nie pokazuje notki');

    const p = model.stream({ messages: [{ role: 'user', content: 'hej' }] }, {});
    for (let i = 0; i < 5; i++) await new Promise(res => setImmediate(res));
    t.deepEqual(notices.shown, [], 'start streamu też nie pokazuje notki');

    transport.push('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
    transport.push('data: [DONE]\n\n');
    transport.closeOk();
    await p;

    t.deepEqual(notices.shown, [], 'koniec tury również milczy — notka o modelu to szum');
});
