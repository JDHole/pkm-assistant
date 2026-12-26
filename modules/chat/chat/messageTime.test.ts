import test from 'ava';
import { buildContextBlock } from '../../../core/index.js';
import { getLocale, setInstructionLanguage, setLocale } from '../../../core/i18n/index.js';
import { RollingWindow } from './RollingWindow.js';

const savedLocale = getLocale();
test.afterEach.always(() => {
    setLocale(savedLocale);
    setInstructionLanguage('en');
});

test('context blocks are frozen in the API prefix while stored and summarized text stays clean', async t => {
    setLocale('pl');
    setInstructionLanguage('interface');
    let summaryInput: string | null = null;
    const rw = new RollingWindow({
        systemPrompt: 'stały prompt',
        summarizer: { triggerThreshold: 0.9, summarize: async messages => { summaryInput = JSON.stringify(messages); return 'summary'; } },
    });
    const localTime = (minutes: number) => { const date = new Date(2026, 10, 16, 0, minutes); date.getTimezoneOffset = () => 0; return date; };
    const first = buildContextBlock({ date: localTime(0) });
    await rw.addMessage('user', 'Pierwsza', { contextBlock: first });
    const request1 = rw.getMessagesForAPI();
    await rw.addMessage('assistant', 'Odpowiedź');
    await rw.addMessage('user', [{ type: 'text', text: 'Druga' }, { type: 'image_url', image_url: { url: 'image' } }], { contextBlock: buildContextBlock({ date: localTime(7) }) });
    const request2 = rw.getMessagesForAPI();
    const tools = [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }];
    const firstAdapterInput = JSON.stringify({ tools, system: request1[0], messages: request1.slice(1) });
    const secondAdapterPrefix = JSON.stringify({ tools, system: request2[0], messages: request2.slice(1, 2) });
    t.is(firstAdapterInput, secondAdapterPrefix);
    t.deepEqual(request1, [
        { role: 'system', content: 'stały prompt' },
        { role: 'user', content: '<kontekst>\nTeraz: poniedziałek, 2026-11-16 00:00\n</kontekst>\n\nPierwsza' },
    ]);
    t.deepEqual(request2[3]?.content, [
        { type: 'text', text: '<kontekst>\nTeraz: poniedziałek, 2026-11-16 00:07\n</kontekst>\n\nDruga' },
        { type: 'image_url', image_url: { url: 'image' } },
    ]);
    t.is(rw.messages[0]?.content, 'Pierwsza');
    await rw.performSummarization(true);
    t.true((summaryInput ?? '').includes('Pierwsza'));
    t.false((summaryInput ?? '').includes('<kontekst>'));
});

test('legacy user messages without contextBlock are unchanged', async t => {
    const rw = new RollingWindow();
    await rw.addMessage('user', 'Stara wiadomość');
    t.deepEqual(rw.getMessagesForAPI(), [{ role: 'user', content: 'Stara wiadomość' }]);
});

test.serial('window counts the actual context block and invalidates cached statistics', async t => {
    const rw = new RollingWindow();
    const shortBlock = '<context>\nNow: Monday, 2026-11-16 00:00\n</context>';
    const longBlock = '<context>\nNow: Monday, 2026-11-16 00:00\nOpen note: Projekty/Długa nazwa notatki.md\n</context>';
    await rw.addMessage('user', 'Hi', { contextBlock: shortBlock });
    const before = rw.getCurrentTokenCount();
    t.true(before > 10);
    t.deepEqual(rw.getMessagesForAPI(), [{ role: 'user', content: `${shortBlock}\n\nHi` }]);
    rw.messages[0].contextBlock = longBlock;
    t.true(rw.getCurrentTokenCount() > before);
});

test.serial('language changes do not alter already rendered context blocks', async t => {
    setLocale('pl');
    setInstructionLanguage('interface');
    const rw = new RollingWindow();
    const d = new Date(2026, 10, 16, 0, 0);
    d.getTimezoneOffset = () => 0;
    await rw.addMessage('user', 'Cześć', { contextBlock: buildContextBlock({ date: d }) });
    setLocale('en');
    setInstructionLanguage('en');
    const content = rw.getMessagesForAPI()[0].content;
    t.is(content, '<kontekst>\nTeraz: poniedziałek, 2026-11-16 00:00\n</kontekst>\n\nCześć');
});
