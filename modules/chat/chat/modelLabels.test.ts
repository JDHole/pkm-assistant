import test from 'ava';
import { historyModelChanges, modelChanges, renderModelLabel } from './modelLabels.js';
import type { ChatViewLike } from './chatViewShape.js';

const A = { platform: 'lm_studio', model: 'model-a' }, B = { platform: 'openai', model: 'model-b' };
const user = { role: 'user' as const }, tool = { role: 'tool' as const };
const by = (writtenBy?: typeof A | { platform: null; model: string }) => ({ role: 'assistant' as const, ...(writtenBy ? { writtenBy } : {}) });

test('kreska stoi przed pytaniem, na które odpowiedział już nowy model', t => {
    t.deepEqual([...modelChanges([user, by(A), user, by(B), tool, by(B), user, by(A)])], [[2, B], [6, A]]);
});

test('bez zmiany modelu, bez autorów i przy samym modelu ze starego zapisu nie ma kreski', t => {
    t.is(modelChanges([user, by(A), user, by(A)]).size, 0);
    t.is(modelChanges([user, by(), user, by(B)]).size, 0);
    t.is(modelChanges([user, by({ platform: null, model: 'model-a' }), user, by(A)]).size, 0);
});

test('ponowione pytanie bez odpowiedzi: kreska przy tym, na które odpowiedź przyszła', t => {
    t.deepEqual([...modelChanges([user, by(A), user, user, by(B)])], [[3, B]]);
});

test('nazwa modelu stoi raz na odpowiedź, także gdy ta ma kilka kroków narzędzi', t => {
    const labels: string[] = [];
    const container = { createDiv: ({ text }: { text: string }) => { labels.push(text); } } as unknown as HTMLElement;
    const messages: unknown[] = [user];
    const view = { rollingWindow: { messages } } as unknown as ChatViewLike;
    const step = (author: typeof A) => { renderModelLabel(view, container, messages.length, author); messages.push(by(author), tool); };
    step(A); step(A);
    t.deepEqual(labels, ['model-a']);
    // Odpowiedź bez strumienia maluje się dopiero, gdy leży już w oknie.
    messages.push(user, by(A));
    renderModelLabel(view, container, messages.length, A);
    renderModelLabel(view, container, messages.length, A);
    t.deepEqual(labels, ['model-a', 'model-a']);
    step(B);
    t.deepEqual(labels, ['model-a', 'model-a', 'model-b'], 'inny model w środku tury');
    historyModelChanges(view);
    renderModelLabel(view, container, 1, A);
    t.is(labels.length, 4, 'przerysowanie historii zaczyna od nowa');
});
