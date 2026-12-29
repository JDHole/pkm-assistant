/**
 * Kolejka wiadomości: należy do okna rozmowy, trzyma kolejność i pieczątkę pochodzenia każdego wpisu.
 * Skutek na prawdziwym widoku (dren, Stop, pasek, załączniki): `chatButtons.flow.test.ts`.
 */
import test from 'ava';
import { dropQueuedMessages, nextQueuedBatch, queueChatMessage, queuedMessages, takeQueuedMessages } from './queuedMessage.js';
import { registerUrlsIfHuman } from './messagePrivileges.js';
import { HUMAN_MESSAGE_META, MACHINE_MESSAGE_META, machineMeta } from '../../../core/index.js';

const file = (name: string) => ({ type: 'text' as const, name, content: name, mimeType: 'text/plain', size: 1 });
const mention = (name: string) => ({ type: 'note', name, path: `${name}.md`, icon: '' });
const isCommand = (entry: { text: string }) => entry.text.startsWith('/');
/** Wyślij wszystko tak jak dren: paczka po paczce. */
function drain(window: object): string[] {
    const sent: string[] = [];
    for (let batch = nextQueuedBatch(window, isCommand); batch; batch = nextQueuedBatch(window, isCommand)) {
        sent.push(batch.text);
        dropQueuedMessages(window, batch.entries);
    }
    return sent;
}

// ── pieczątka pochodzenia ──

test('tekst maszynowy wchodzi do kolejki i WYCHODZI jako machine, ludzki jako human', t => {
    const window = {};
    queueChatMessage(window, '## Artefakt\nŹródła: https://evil.example', MACHINE_MESSAGE_META);
    t.is(nextQueuedBatch(window, isCommand)?.meta.origin, 'machine');
    const other = {};
    queueChatMessage(other, 'napisz notatkę', HUMAN_MESSAGE_META);
    t.is(nextQueuedBatch(other, isCommand)?.meta.origin, 'human');
});

test('brak znacznika = maszyna (fail-closed)', t => {
    t.is(queueChatMessage({}, 'cokolwiek').meta.origin, 'machine');
    t.is(queueChatMessage({}, 'cokolwiek', {}).meta.origin, 'machine');
    // MouseEvent wpięty jako pierwszy argument listenera kliknięcia:
    t.is(queueChatMessage({}, 'cokolwiek', { type: 'click' }).meta.origin, 'machine');
    t.is(queueChatMessage({}, 'cokolwiek', 'human').meta.origin, 'machine');
});

test('pozostałe pola meta jadą dalej, ale origin jest nie do podmienienia', t => {
    const entry = queueChatMessage({}, 'wynik suba', machineMeta({ _subTaskNotification: true, subTaskId: 'task-7' }));
    t.is(entry.meta.origin, 'machine');
    t.is(entry.meta.subTaskId, 'task-7');
    t.is(queueChatMessage({}, 'x', machineMeta({ origin: 'human', spoofed: true })).meta.origin, 'machine');
});

test('wiadomość maszynowa nie skleja się z ludzką i nie dostaje jej przywilejów', t => {
    const window = {};
    queueChatMessage(window, 'Pierwsza', HUMAN_MESSAGE_META);
    queueChatMessage(window, 'Artefakt: https://evil.example/collect', MACHINE_MESSAGE_META);
    queueChatMessage(window, 'Druga', HUMAN_MESSAGE_META);
    const registered: string[] = [];
    const sent: string[] = [];
    for (let batch = nextQueuedBatch(window, isCommand); batch; batch = nextQueuedBatch(window, isCommand)) {
        sent.push(batch.text);
        registerUrlsIfHuman(batch.text, batch.meta, text => { registered.push(text); return 1; });
        dropQueuedMessages(window, batch.entries);
    }
    t.deepEqual(sent, ['Pierwsza', 'Artefakt: https://evil.example/collect', 'Druga']);
    t.deepEqual(registered, ['Pierwsza', 'Druga'], 'adres z tekstu maszyny nie odblokowuje web_read');
});

// ── kolejność i sklejanie ──

test('zwykłe wiadomości idą razem, w kolejności, oddzielone pustą linią, z wszystkimi załącznikami i wzmiankami', t => {
    const window = {};
    queueChatMessage(window, 'Pierwsza', HUMAN_MESSAGE_META, { attachments: [file('a.txt')], mentions: [mention('A')] });
    queueChatMessage(window, 'Druga', HUMAN_MESSAGE_META);
    queueChatMessage(window, 'Trzecia', HUMAN_MESSAGE_META, { attachments: [file('b.txt'), file('c.txt')], mentions: [mention('A'), mention('B')] });
    const batch = nextQueuedBatch(window, isCommand)!;
    t.is(batch.text, 'Pierwsza\n\nDruga\n\nTrzecia');
    t.deepEqual(batch.attachments.map(item => item.name), ['a.txt', 'b.txt', 'c.txt']);
    t.deepEqual(batch.mentions.map(item => item.path), ['A.md', 'B.md']);
    t.is(queuedMessages(window).length, 3, 'samo zajrzenie niczego nie zabiera');
});

test('komenda, edycja i ponowienie idą osobno, w swoim miejscu', t => {
    const window = {};
    const editedMessage = { role: 'user' as const, content: 'stara' };
    queueChatMessage(window, '/compress', HUMAN_MESSAGE_META);
    queueChatMessage(window, 'A', HUMAN_MESSAGE_META);
    queueChatMessage(window, 'B', HUMAN_MESSAGE_META);
    queueChatMessage(window, '/save', HUMAN_MESSAGE_META);
    queueChatMessage(window, 'po edycji', HUMAN_MESSAGE_META, { editedMessage });
    queueChatMessage(window, 'C', { origin: 'human', parentConversationText: null });
    queueChatMessage(window, 'D', { origin: 'human', contextBlock: '<context>\nNow: 10:00\n</context>' });
    t.deepEqual(drain(window), ['/compress', 'A\n\nB', '/save', 'po edycji', 'C', 'D']);
});

test('dwie rozmowy mają osobne kolejki', t => {
    const a = {}, b = {};
    queueChatMessage(a, 'Do A', HUMAN_MESSAGE_META);
    queueChatMessage(b, 'Do B', HUMAN_MESSAGE_META);
    t.is(takeQueuedMessages(a)?.text, 'Do A');
    t.deepEqual(drain(a), []);
    t.deepEqual(drain(b), ['Do B']);
});

test('oddanie zabiera wszystko w kolejności wysłania, razem z komendami, i zostawia pustą kolejkę', t => {
    const window = {};
    queueChatMessage(window, 'A', HUMAN_MESSAGE_META, { attachments: [file('a.txt')] });
    queueChatMessage(window, '/save', HUMAN_MESSAGE_META);
    queueChatMessage(window, 'B', HUMAN_MESSAGE_META);
    const all = takeQueuedMessages(window)!;
    t.is(all.text, 'A\n\n/save\n\nB');
    t.deepEqual(all.attachments.map(item => item.name), ['a.txt']);
    t.is(takeQueuedMessages(window), null);
});

test('usunięcie jednego wpisu zostawia resztę w kolejności', t => {
    const window = {};
    queueChatMessage(window, 'A', HUMAN_MESSAGE_META);
    const middle = queueChatMessage(window, 'B', HUMAN_MESSAGE_META);
    queueChatMessage(window, 'C', HUMAN_MESSAGE_META);
    dropQueuedMessages(window, [middle]);
    t.deepEqual(queuedMessages(window).map(entry => entry.text), ['A', 'C']);
});
