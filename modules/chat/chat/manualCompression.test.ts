/** Skracanie na prośbę na prawdziwym oknie rozmowy; atrapą jest tylko model streszczający. */
import test from 'ava';
import { Modal } from 'obsidian';
import { setLocale } from '../../../core/i18n/index.js';
import { RollingWindow } from './RollingWindow.js';
import { isCompressing, runManualCompression } from './manualCompression.js';
import type { ChatViewLike } from './chatViewShape.js';

type Answer = string | null;

async function fixture(t: import('ava').ExecutionContext, messages: number, answer: Answer | Promise<Answer>) {
    setLocale('pl');
    const emergencies: boolean[] = [];
    const window = new RollingWindow({ maxTokens: 100000, onSummarized: (_text, _count, _kept, emergency) => { emergencies.push(emergency); } });
    let requests = 0;
    window._ensureSummarizer = () => {
        window.summarizer = { triggerThreshold: 0.9, summarize: async () => { requests++; return answer; } } as never;
        return true;
    };
    for (let i = 0; i < messages; i++) await window.addMessage(i % 2 ? 'assistant' : 'user', `Zdanie numer ${i}. `.repeat(40));
    const typing: string[] = [], opened: Modal[] = [];
    const open = Modal.prototype.open, close = Modal.prototype.close;
    Modal.prototype.open = function () { opened.push(this); this.onOpen(); };
    Modal.prototype.close = function () { this.onClose(); };
    t.teardown(() => { Modal.prototype.open = open; Modal.prototype.close = close; setLocale('en'); });
    const view = { app: {}, rollingWindow: window, chatTabs: [{ agentName: 'Mira', isActive: true, sessionPath: 'sesja.md' }],
        updateTokenCounter() {}, _refreshComposer() {},
        showTypingIndicator(text: string) { typing.push(text); }, hideTypingIndicator() { typing.push(''); },
    } as unknown as ChatViewLike;
    /** Atrapa DOM nie dostarcza zdarzeń, więc potwierdzenie rozstrzygamy tak, jak jego guziki. */
    const confirm = (ok: boolean) => { (opened.at(-1) as unknown as { settle(ok: boolean): void }).settle(ok); };
    return { view, window, emergencies, typing, opened, confirm, requests: () => requests };
}

test.serial('streszcza starsze wiadomości mimo zajętości daleko od progu i nie udaje awarii', async t => {
    const f = await fixture(t, 10, 'Krótkie streszczenie.');
    const before = f.window.getCurrentTokenCount();
    t.true(before < f.window.maxTokens * 0.5);
    const run = runManualCompression(f.view);
    t.is(f.opened.length, 1);
    t.is(f.requests(), 0, 'przed zgodą model nie dostaje nic');
    f.confirm(true);
    t.true(await run);
    t.is(f.requests(), 1);
    t.is(f.window.messages.length, 4);
    t.is(f.window.conversationSummary, 'Krótkie streszczenie.');
    t.true(f.window.getCurrentTokenCount() < before);
    t.deepEqual(f.emergencies, [false]);
    t.deepEqual(f.typing, ['Skracam rozmowę...', ''], 'w trakcie widać, że pracuje');
    t.is(f.window.sessionPath, 'sesja.md');
});

test.serial('odmowa i za krótka rozmowa niczego nie ruszają', async t => {
    const f = await fixture(t, 10, 'x');
    const run = runManualCompression(f.view);
    f.confirm(false);
    t.false(await run);
    t.is(f.requests(), 0);
    t.is(f.window.messages.length, 10);

    const short = await fixture(t, 4, 'x');
    t.false(await runManualCompression(short.view));
    t.is(short.opened.length, 0, 'nie pytamy o zgodę na nic');
    t.is(short.requests(), 0);
});

test.serial('model bez odpowiedzi: rozmowa zostaje cała', async t => {
    const f = await fixture(t, 10, null);
    const run = runManualCompression(f.view);
    f.confirm(true);
    t.true(await run);
    t.is(f.window.messages.length, 10);
    t.is(f.window.conversationSummary, '');
    t.false(isCompressing(f.view));
});

test.serial('drugie wywołanie w trakcie nie rusza drugiego streszczenia', async t => {
    let answer!: (text: string) => void;
    const f = await fixture(t, 10, new Promise<string>(resolve => { answer = resolve; }));
    const run = runManualCompression(f.view);
    f.confirm(true);
    for (let i = 0; i < 20 && !f.requests(); i++) await new Promise(resolve => setImmediate(resolve));
    t.true(isCompressing(f.view));
    t.false(await runManualCompression(f.view));
    answer('Streszczenie.');
    t.true(await run);
    t.is(f.requests(), 1);
    t.false(isCompressing(f.view));
});

test.serial('zgoda udzielona po przejściu na inną rozmowę nie rusza żadnej', async t => {
    const f = await fixture(t, 10, 'x');
    const run = runManualCompression(f.view);
    f.view.rollingWindow = new RollingWindow({ maxTokens: 1000 });
    f.confirm(true);
    t.false(await run);
    t.is(f.window.messages.length, 10);
});
