import test from 'ava';
import { normalizeRestoredTranscript } from './restoredTranscript.js';

test('zachowuje tylko kompletne pary i tekst częściowo niekompletnego wywołania', t => {
    const messages = [
        { role: 'user', content: 'pytanie' },
        { role: 'assistant', content: 'tekst', toolCalls: [{ id: 'one' }, { id: 'two' }] },
        { role: 'tool', content: 'wynik', toolCallId: 'one' },
        { role: 'tool', content: 'sierota', toolCallId: 'missing' },
        { role: 'tool', content: 'bez id' },
    ];
    t.deepEqual(normalizeRestoredTranscript(messages), {
        messages: [
            { role: 'user', content: 'pytanie' },
            { role: 'assistant', content: 'tekst', toolCalls: [{ id: 'one' }] },
            { role: 'tool', content: 'wynik', toolCallId: 'one' },
        ],
        omitted: 3,
    });
    t.is(messages[1].toolCalls?.length, 2);
});
