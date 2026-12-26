/** Otwarty plik ze strefy No-Go nie trafia do modelu. Prawdziwe: wysyłka, Oczko i strefa No-Go. */
import test from 'ava';
import { send_message, _releaseStreamCtx } from './chat_streaming.js';
import { _buildActiveNoteContext, _isCurrentModelVision } from './chat_model.js';
import { RollingWindow } from './RollingWindow.js';
import type { RollingMessage } from './RollingWindow.js';
import { AccessGuard } from '../../../core/index.js';
import type { HttpRequestSpec } from '../../../core/index.js';
import { lmStudioProvider } from '../../models/providers/lm_studio.js';
import { makeCtx, makeModel } from '../../models/testing/harness.js';

AccessGuard.setConfigDir('.obsidian');
AccessGuard.setNoGoFolders(['Prywatne']);

/** Jedna wysłana wiadomość przy otwartym pliku `path`; zwraca to, co poszło do dostawcy. */
async function sendWithOpenFile(path: string, agent: Record<string, unknown> = {}): Promise<string> {
    const sent: HttpRequestSpec[] = [];
    const model = makeModel(lmStudioProvider, {
        ctx: makeCtx({ modelId: 'moj-lokalny-model', models: [{ id: 'moj-lokalny-model', multimodal: true }] }),
        transport: { open: async (spec, sink) => {
            sent.push(spec);
            sink.onChunk('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
            return { status: 200, headers: {}, body: '' };
        } },
    });
    const name = path.split('/').pop()!;
    const file = { path, name, basename: name.replace(/\.[^.]+$/, ''), extension: name.split('.').pop()!, stat: { size: 3 } };
    const owner = { name: 'A', ...agent };
    const memory = { activeSessionPath: 'a.md', sessionEpoch: 'epoch-a' };
    const rw = new RollingWindow();
    const view = {
        leaf: { id: 'nogo' }, input_area: { value: 'Czesc' }, inputHistory: [], rollingWindow: rw,
        tokenTracker: { record() {} }, chatTabs: [{ agentName: 'A', sessionId: 'a', isActive: true }],
        _streamCtxMap: new Map(), _preparingTurns: new Map(), _agentStates: new Map(),
        plugin: { agentManager: { getActiveAgent: () => owner,
            getAgentMemory: () => memory, getActiveSystemPromptWithMemory: async () => 'system' } },
        env: { settings: { pkmAssistant: { enableOczko: true, limits: { chat_max_iterations: 1, chat_stream_stall_timeout_ms: 0 } } } },
        app: {
            workspace: { getActiveFile: () => file },
            metadataCache: { getFileCache: () => ({ frontmatter: { haslo: 'tajne-wlasciwosci' } }), getFirstLinkpathDest: () => null },
            vault: { cachedRead: async () => 'tajna-tresc', readBinary: async () => new Uint8Array([65, 66, 67]).buffer },
        },
        _buildActiveNoteContext, _isCurrentModelVision,
        get_chat_model: () => model,
        is_generating: false, set_generating(value: boolean) { this.is_generating = value; },
        resetInputArea() { this.input_area.value = ''; }, showTypingIndicator() {}, hideTypingIndicator() {},
        _resolveMentions: async (text: string) => ({ displayText: text, contextText: '' }),
        async append_message(role: 'user', content: RollingMessage['content'], _display: unknown, meta: Partial<RollingMessage>) {
            await rw.addMessage(role, content, meta);
        },
        async appendToActiveSession() {}, _chatResolveTools: () => [],
        _chatOnIterationStart() {}, _chatOnToolCallsParsed() {}, _chatOnToolResults() {},
        _chatBeforeContinue() {}, _chatOnUsage() {}, _chatOnBackstop() {},
        _isTurnActiveTab: () => false, _releaseStreamCtx,
        _finalizeTurn() { this.is_generating = false; }, handle_error(error: unknown) { throw error; },
    };
    try {
        const fixedClock = () => { const d = new Date(2026, 11, 25, 6, 0); d.getTimezoneOffset = () => 0; return d; };
        await send_message.call(view as never, { clock: fixedClock, meta: { origin: 'human' } });
    } finally {
        model.stopStream();
    }
    if (sent.length !== 1) throw new Error(`zapytań: ${sent.length}`);
    return sent[0].body!;
}

const messages = (body: string) => JSON.parse(body).messages as RollingMessage[];
const bare = [
    { role: 'system', content: 'system' },
    { role: 'user', content: '<context>\nNow: Friday, 2026-12-25 06:00\n</context>\n\nCzesc' },
];

for (const path of ['Prywatne/sekret.md', 'prywatne/Gleboko/sekret.md', 'Prywatne/sekret.png', 'Prywatne/sekret.pdf']) {
    test.serial(`No-Go: ${path} nie zostawia w zapytaniu niczego`, async t => {
        const body = await sendWithOpenFile(path);
        t.deepEqual(messages(body), bare);
        for (const leak of ['sekret', 'Prywatne', 'tajna-tresc', 'tajne-wlasciwosci', 'QUJD', 'active_note']) {
            t.false(body.includes(leak), leak);
        }
    });
}

const noteUserMessage = (path: string) => [
    '<context>',
    'Now: Friday, 2026-12-25 06:00',
    `Open note: ${path}`,
    '<vault_content source="active_note">',
    '## Open note: plan',
    `Path: ${path}`,
    'Frontmatter:',
    '  haslo: tajne-wlasciwosci',
    'Content (beginning):',
    'tajna-tresc',
    '</vault_content>',
    '</context>',
    '',
    'Czesc',
].join('\n');

test.serial('zwykła notatka idzie w bloku kontekstu wiadomości, system prompt zostaje stały', async t => {
    const msgs = messages(await sendWithOpenFile('Notatki/plan.md'));
    t.is(msgs[0].content, 'system');
    t.is(msgs[1].content, noteUserMessage('Notatki/plan.md'));
});

test.serial('whitelista agenta nie odcina notatki, którą użytkownik sam otworzył', async t => {
    const msgs = messages(await sendWithOpenFile('Notatki/plan.md', { focusFolders: ['Projekty'] }));
    t.is(msgs[0].content, 'system');
    t.is(msgs[1].content, noteUserMessage('Notatki/plan.md'));
});

test.serial('agent z admin_access dostaje notatkę z No-Go, tak jak przez read', async t => {
    const msgs = messages(await sendWithOpenFile('Prywatne/plan.md', { admin_access: true }));
    t.is(msgs[0].content, 'system');
    t.is(msgs[1].content, noteUserMessage('Prywatne/plan.md'));
});

test.serial('plik chroniony spoza No-Go idzie jak w 2.7.0', async t => {
    const msgs = messages(await sendWithOpenFile('.pkm-assistant/.env'));
    t.is(msgs[0].content, 'system');
    const content = msgs[1].content as string;
    t.true(content.includes('Open note: .pkm-assistant/.env'), content);
    t.true(content.includes('## Open file: .env\nPath: .pkm-assistant/.env'), content);
});

test.serial('agent z wyłączonym czytaniem dostaje otwartą notatkę jak w 2.7.0', async t => {
    const msgs = messages(await sendWithOpenFile('Notatki/plan.md', { permissions: { read_notes: false } }));
    t.is(msgs[0].content, 'system');
    t.is(msgs[1].content, noteUserMessage('Notatki/plan.md'));
});

// Nazwy, których `sanitizePath` nie przepuszcza, a które są zwykłymi notatkami w Obsidianie.
for (const path of ['Notatki/współczynnik α.md', 'Rozmowa z Олег.md', '👨‍👩‍👧 Rodzina.md', 'Con.md']) {
    for (const agent of [{}, { admin_access: true }]) {
        test.serial(`nietypowa nazwa idzie do modelu: ${path} ${JSON.stringify(agent)}`, async t => {
            const msgs = messages(await sendWithOpenFile(path, agent));
            t.is(msgs[0].content, 'system');
            const content = msgs[1].content as string;
            t.true(content.includes(`Open note: ${path}\n`), content);
            t.true(content.includes(`Path: ${path}\n`), content);
            t.true(content.includes('tajna-tresc'));
        });
    }
    test.serial(`nietypowa nazwa w No-Go nie idzie: Prywatne/${path}`, async t => {
        t.deepEqual(messages(await sendWithOpenFile(`Prywatne/${path}`)), bare);
    });
}

for (const [zone, form] of [['NFC', 'NFD'], ['NFD', 'NFC']] as const) {
    test.serial(`folder No-Go zapisany w ${zone} łapie plik zapisany w ${form}`, async t => {
        AccessGuard.setNoGoFolders(['Żółć łąka'.normalize(zone)]);
        try {
            t.deepEqual(messages(await sendWithOpenFile('Żółć łąka/sekret.md'.normalize(form))), bare);
        } finally {
            AccessGuard.setNoGoFolders(['Prywatne']);
        }
    });
}
