/**
 * Integracyjne testy bloku kontekstu (etap A) przez prawdziwe `send_message`,
 * `RollingWindow`, `AgentMemory`, `buildActiveNoteContext`, `render_messages`, `tabTitle`
 * i `regenerateLastResponse`.
 */
import test from 'ava';
import { send_message, _releaseStreamCtx } from './chat_streaming.js';
import { _buildActiveNoteContext, _isCurrentModelVision, _contentBlocksToText } from './chat_model.js';
import { append_message, render_messages, regenerateLastResponse, startEditMessage, addMessageActions, isLastAssistantMessage, _renderUserText, _renderCompressionBlock } from './chat_messages.js';
import { appendToActiveSession, _restoreActiveSession } from './chat_session.js';
import { sendPluginMessage } from './chat_artifacts.js';
import { RollingWindow } from './RollingWindow.js';
import type { ContentBlock, RollingMessage } from './RollingWindow.js';
import { tabTitle } from './tabTitle.js';
import { AccessGuard } from '../../../core/index.js';
import type { HttpRequestSpec } from '../../../core/index.js';
import { getLocale, setInstructionLanguage, setLocale } from '../../../core/i18n/index.js';
import { AgentMemory, type MemoryVaultAdapterLike } from '../../memory/AgentMemory.js';
import { parseActiveSession } from '../../memory/activeSessionFormat.js';
import { lmStudioProvider } from '../../models/providers/lm_studio.js';
import { makeCtx, makeModel } from '../../models/testing/harness.js';
import { Summarizer } from './Summarizer.js';

AccessGuard.setConfigDir('.obsidian');
AccessGuard.setNoGoFolders(['Prywatne']);

const savedLocale = getLocale();
test.afterEach.always(() => {
    setLocale(savedLocale);
    setInstructionLanguage('en');
});

function makeDate(year: number, month: number, day: number, hours: number, minutes: number, tzOffset = 0): Date {
    const date = new Date(year, month - 1, day, hours, minutes);
    date.getFullYear = () => year;
    date.getMonth = () => month - 1;
    date.getDate = () => day;
    date.getHours = () => hours;
    date.getMinutes = () => minutes;
    date.getTimezoneOffset = () => tzOffset;
    return date;
}

function allText(root: HTMLElement): string {
    const parts: string[] = [];
    const walk = (node: HTMLElement) => {
        if (node.textContent) parts.push(node.textContent);
        for (const child of Array.from(node.children ?? [])) walk(child as HTMLElement);
    };
    walk(root);
    return parts.join('\n');
}

function imageUrlsOf(content: RollingMessage['content']): string[] {
    if (!Array.isArray(content)) return [];
    return content
        .filter((block): block is ContentBlock & { image_url: { url: string } } => block.type === 'image_url' && typeof block.image_url?.url === 'string')
        .map(block => block.image_url.url);
}

function makeAttachmentManager(initial: readonly { type: 'image' | 'pdf' | 'text'; name: string; content: string; mimeType: string; size: number }[]) {
    let items = initial.map(item => ({ ...item }));
    return {
        hasAttachments: () => items.length > 0,
        snapshotAttachments: () => items.map(item => ({ ...item })),
        clear() { items = []; },
        buildMessageContent(text: string, attachments = items) {
            const images = attachments.filter(item => item.type === 'image');
            if (images.length === 0) return { content: text, displayText: text };
            return {
                content: [
                    { type: 'text', text },
                    ...images.map(image => ({ type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.content}` } })),
                ],
                displayText: text,
            };
        },
    };
}

interface FakeNote {
    path: string;
    body: string;
    frontmatter?: Record<string, unknown>;
}

function createFixture(opts: {
    note?: FakeNote | null;
    inboxPing?: { count: number; senders: string[] } | null;
    inboxError?: boolean;
    artifact?: Record<string, unknown> | null;
    artifactError?: boolean;
    enableOczko?: boolean;
} = {}) {
    let currentNote: FakeNote | null = opts.note ?? null;
    let currentInbox = opts.inboxPing ?? null;
    let currentArtifact = opts.artifact ?? null;
    const files = new Map<string, string>();
    const sentRequests: Array<{ system: string; messages: RollingMessage[]; raw: string }> = [];
    const promptContextCalls: Array<Record<string, unknown>> = [];

    const adapter: MemoryVaultAdapterLike = {
        async exists(path) { return files.has(path); },
        async read(path) {
            if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
            return files.get(path)!;
        },
        async write(path, data) { files.set(path, data); },
        async append(path, data) { files.set(path, (files.get(path) ?? '') + data); },
        async mkdir() {},
        async list(prefix) {
            const p = prefix.endsWith('/') ? prefix : `${prefix}/`;
            const matched = [...files.keys()].filter(k => k.startsWith(p));
            return { files: matched, folders: [] };
        },
    };
    const memory = new AgentMemory({ adapter }, 'Mira');
    memory._structureEnsured = true;

    const model = makeModel(lmStudioProvider, {
        ctx: makeCtx({ modelId: 'local-vision', models: [{ id: 'local-vision', multimodal: true }] }),
        transport: {
            open: async (spec: HttpRequestSpec, sink) => {
                const parsed = JSON.parse(spec.body!) as { messages: RollingMessage[] };
                const system = String(parsed.messages.find(m => m.role === 'system')?.content ?? '');
                sentRequests.push({ system, messages: parsed.messages, raw: spec.body! });
                sink.onChunk('data: {"choices":[{"delta":{"content":"Odpowiedz"},"finish_reason":"stop"}]}\n\n');
                return { status: 200, headers: {}, body: '' };
            },
        },
    });

    const owner = { name: 'Mira' };
    const rw = new RollingWindow();
    const container = document.createElement('div');
    const tab = { agentName: 'Mira', sessionId: 'mira', isActive: true, sessionPath: undefined as string | undefined, sessionEpoch: null as string | null };

    const view: Record<string, unknown> = {
        leaf: { id: 'ctx-flow' },
        container,
        messages_container: container,
        input_area: { value: '', focus() {} },
        inputHistory: [] as string[],
        rollingWindow: rw,
        tokenTracker: { record() {} },
        currentArtifactId: currentArtifact ? String(currentArtifact.id ?? 'art-1') : null,
        chatTabs: [tab],
        _streamCtxMap: new Map(),
        _preparingTurns: new Map(),
        _agentStates: new Map(),
        plugin: {
            agentManager: {
                getActiveAgent: () => owner,
                getAgent: () => owner,
                getAllAgents: () => [owner],
                getAgentMemory: () => memory,
                getActiveMemory: () => memory,
                getMemoryForAgent: () => memory,
                async getInboxPing() {
                    if (opts.inboxError) throw new Error('mail down');
                    return currentInbox;
                },
                async getActiveSystemPromptWithMemory(ctx: Record<string, unknown>) {
                    promptContextCalls.push({ ...ctx });
                    return 'STALY-PROMPT-SYSTEMOWY';
                },
            },
            artifactStore: {
                async read() {
                    if (opts.artifactError) throw new Error('artifact down');
                    return currentArtifact;
                },
            },
        },
        env: {
            settings: {
                pkmAssistant: {
                    enableOczko: opts.enableOczko ?? true,
                    enableAutoSummarization: false,
                    limits: { chat_max_iterations: 1, chat_stream_stall_timeout_ms: 0 },
                },
            },
        },
        app: {
            workspace: {
                getActiveFile: () => {
                    if (!currentNote) return null;
                    const name = currentNote.path.split('/').pop()!;
                    return {
                        path: currentNote.path,
                        name,
                        basename: name.replace(/\.[^.]+$/, ''),
                        extension: name.split('.').pop() || 'md',
                        stat: { size: currentNote.body.length },
                    };
                },
            },
            metadataCache: {
                getFileCache: () => ({ frontmatter: currentNote?.frontmatter }),
                getFirstLinkpathDest: () => null,
            },
            vault: {
                cachedRead: async () => currentNote?.body ?? '',
                readBinary: async () => Uint8Array.from(currentNote?.body ?? '', ch => ch.charCodeAt(0) & 0xff).buffer,
            },
        },
        _buildActiveNoteContext,
        _isCurrentModelVision,
        _contentBlocksToText,
        append_message,
        _renderMultimodalUserContent() {},
        render_messages,
        regenerateLastResponse,
        startEditMessage,
        addMessageActions,
        isLastAssistantMessage,
        _renderUserText,
        _renderCompressionBlock,
        _drawConnectorLines() {},
        scrollToBottom() {},
        updateTokenCounter() {},
        _updateTokenPanel() {},
        _showQueuedIndicator() {},
        _hideQueuedIndicator() {},
        appendToActiveSession,
        _createRollingWindow: () => new RollingWindow(),
        _restoreActiveSession,
        sendPluginMessage,
        send_message,
        get_chat_model: () => model,
        is_generating: false,
        set_generating(value: boolean) { this.is_generating = value; },
        resetInputArea() { (this.input_area as { value: string }).value = ''; },
        showTypingIndicator() {},
        hideTypingIndicator() {},
        _resolveMentions: async (text: string) => ({ displayText: text, contextText: '' }),
        _chatResolveTools: () => [],
        _chatOnIterationStart() {},
        _chatOnToolCallsParsed() {},
        _chatOnToolResults() {},
        _chatBeforeContinue() {},
        _chatOnUsage() {},
        _chatOnBackstop() {},
        _isTurnActiveTab: () => true,
        _releaseStreamCtx,
        async _finalizeTurn(turn: { rw: RollingWindow; origin: { sessionPath?: string | null; sessionEpoch?: string | null; tabKey?: string }; turnId: number }, result: { finalText?: string }) {
            const text = result.finalText || 'Odpowiedz';
            await turn.rw.addMessage('assistant', text);
            if (turn.origin.sessionPath) {
                await memory.appendSessionEvent(turn.origin.sessionPath, { type: 'agent_message', content: text, timestamp: new Date().toISOString() }, turn.origin.sessionEpoch);
            }
            _releaseStreamCtx.call(view as never, turn.origin.tabKey ?? '', turn.turnId);
            this.is_generating = false;
        },
        handle_error(error: unknown) { throw error; },
    };

    const send = async (text: string, date: Date, extra: Record<string, unknown> = {}) => {
        (view.input_area as { value: string }).value = text;
        await send_message.call(view as never, { clock: () => date, meta: { origin: 'human' }, ...extra });
    };

    return {
        view,
        rw,
        tab,
        memory,
        files,
        model,
        sentRequests,
        promptContextCalls,
        send,
        setNote(note: FakeNote | null) { currentNote = note; },
        setInbox(ping: { count: number; senders: string[] } | null) { currentInbox = ping; },
        setArtifact(art: Record<string, unknown> | null) {
            currentArtifact = art;
            view.currentArtifactId = art ? String(art.id ?? 'art-1') : null;
        },
    };
}

test.serial('1. dwa pytania przy różnych notatkach: identyczny system prompt i pierwsza wiadomość 1:1', async t => {
    const f = createFixture({
        note: { path: 'Projekty/A.md', body: 'Treść A', frontmatter: { tag: 'a' } },
        artifact: { id: 'art-1', typ: 'plan', status: 'szkic', frontmatter: {}, sections: [] },
    });
    t.teardown(() => f.model.stopStream());

    await f.send('Pierwsze pytanie', makeDate(2026, 12, 24, 9, 12));
    f.setNote({ path: 'Projekty/B.md', body: 'Treść B' });
    await f.send('Drugie pytanie', makeDate(2026, 12, 24, 9, 15));

    t.is(f.sentRequests.length, 2);
    t.is(f.sentRequests[0].system, 'STALY-PROMPT-SYSTEMOWY');
    t.is(f.sentRequests[1].system, f.sentRequests[0].system, 'prompt systemowy musi być identyczny między notatkami');
    t.deepEqual(f.sentRequests[1].messages[1], f.sentRequests[0].messages[1], 'pierwsza wiadomość w drugim żądaniu musi być bajt w bajt taka sama');
    t.false('activeArtifactId' in f.promptContextCalls[0], 'activeArtifactId nie idzie już do promptu systemowego');
    t.is(f.promptContextCalls[0].inboxPing, null);
    t.true(String(f.sentRequests[0].messages[1].content).includes('Open note: Projekty/A.md'));
    t.true(String(f.sentRequests[0].messages[1].content).includes('Treść A'));
    t.true(String(f.sentRequests[1].messages[3].content).includes('Open note: Projekty/B.md'));
    t.true(String(f.sentRequests[1].messages[3].content).includes('Treść B'));
});

test.serial('2. trzy pytania przy tej samej notatce: treść raz, ścieżka trzy razy; zmiana treści lub streszczenie wysyła ją ponownie', async t => {
    const f = createFixture({
        note: { path: 'Projekty/Remont.md', body: 'Wersja 1' },
        inboxPing: { count: 2, senders: ['Jaskier', 'Ola'] },
        artifact: { id: 'art-1', typ: 'plan', status: 'szkic', frontmatter: {}, sections: [{ heading: 'Kroki', items: [] }] },
    });
    t.teardown(() => f.model.stopStream());

    await f.send('Pytanie 1', makeDate(2026, 12, 24, 9, 10));
    f.setInbox(null);
    await f.send('Pytanie 2', makeDate(2026, 12, 24, 9, 11));
    await f.send('Pytanie 3', makeDate(2026, 12, 24, 9, 12));

    const req3 = f.sentRequests[2].messages.filter(m => m.role === 'user').map(m => String(m.content));
    t.is(req3.length, 3);
    t.is(req3.filter(c => c.includes('Open note: Projekty/Remont.md')).length, 3, 'ścieżka w każdej z trzech wiadomości');
    t.is(req3.filter(c => c.includes('<vault_content source="active_note">')).length, 1, 'treść notatki tylko raz');
    t.is(req3.filter(c => c.includes('<vault_content source="active_artifact">')).length, 1, 'artefakt tylko raz gdy niezmieniony');
    t.is(req3.filter(c => c.includes('Unread mail: 2 (Jaskier, Ola)')).length, 1, 'poczta tylko gdy są nieprzeczytane');

    // Zmiana treści notatki między pytaniami -> treść idzie drugi raz
    f.setNote({ path: 'Projekty/Remont.md', body: 'Wersja 2' });
    await f.send('Pytanie 4', makeDate(2026, 12, 24, 9, 13));
    const last4 = String(f.sentRequests[3].messages.at(-1)!.content);
    t.true(last4.includes('<vault_content source="active_note">'));
    t.true(last4.includes('Wersja 2'));
    t.false(last4.includes('<vault_content source="active_artifact">'), 'niezmieniony artefakt dalej pominięty');

    // Po streszczeniu wypadają wiadomości niosące wycinki, a zwykłe pytania zostają.
    await f.send('Pytanie 5', makeDate(2026, 12, 24, 9, 14));
    await f.send('Pytanie 6', makeDate(2026, 12, 24, 9, 15));
    f.rw.summarizer = { triggerThreshold: 0.9, summarize: async () => 'Podsumowanie próbnej rozmowy.' };
    t.is(await f.rw._summarizeOnce(false), 'applied');
    await f.send('Pytanie po streszczeniu', makeDate(2026, 12, 24, 9, 20));
    const afterSummary = String(f.sentRequests.at(-1)?.messages.at(-1)?.content);
    t.true(afterSummary.includes('<vault_content source="active_note">'));
    t.true(afterSummary.includes('<vault_content source="active_artifact">'));
});

test.serial('3. po zapisaniu i wczytaniu rozmowy żądanie ma te same bloki, a dymki i tytuł ich nie pokazują', async t => {
    const f = createFixture({
        note: { path: 'Notatki/Plan.md', body: '## Sekcja\nTreść planu' },
    });
    t.teardown(() => f.model.stopStream());

    await f.send('Pokaż plan', makeDate(2026, 12, 24, 9, 12, -60));
    const originalApiUser = String(f.sentRequests[0].messages[1].content);
    const sessionPath = f.tab.sessionPath!;
    t.truthy(sessionPath);

    // Dymek na żywo i tytuł zakładki nie pokazują bloku
    const liveRendered = allText(f.view.messages_container as HTMLElement);
    t.true(liveRendered.includes('Pokaż plan'));
    t.false(liveRendered.includes('<context>'));
    t.false(tabTitle(f.tab, [f.tab], f.rw, makeDate(2026, 12, 24, 9, 12)).full.includes('<context>'));

    // Wczytanie z pliku aktywnej sesji do nowego okna (jak po restarcie Obsidiana)
    const rawOnDisk = f.files.get(sessionPath)!;
    const parsed = parseActiveSession(rawOnDisk);
    t.is(parsed.messages[0].content, 'Pokaż plan');
    t.truthy(parsed.messages[0].contextBlock);

    // A restart creates new turn registries, independently of the captured transport.
    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    t.not(f.view.rollingWindow, f.rw);
    await f.send('Co dalej?', makeDate(2026, 12, 24, 9, 30, 0));
    const restoredUsers = f.sentRequests[1].messages.filter(message => message.role === 'user');
    t.is(restoredUsers[0].content, originalApiUser);
    t.is(restoredUsers[1].content, '<context>\nNow: Thursday, 2026-12-24 09:30, UTC+00:00\nOpen note: Notatki/Plan.md\n</context>\n\nCo dalej?');

    // Render po wczytaniu nie pokazuje bloku w dymku
    await render_messages.call(f.view as never);
    const renderedText = allText(f.view.messages_container as HTMLElement);
    t.true(renderedText.includes('Pokaż plan'));
    t.false(renderedText.includes('<context>'));
    t.false(renderedText.includes('Now:'));
    t.false(renderedText.includes('active_note'));
});

test.serial('4. notatka w No-Go: w żądaniu nie ma jej nazwy ani treści', async t => {
    const f = createFixture({ note: { path: 'Prywatne/Hasla.md', body: 'tajne-haslo' } });
    t.teardown(() => f.model.stopStream());

    await f.send('Cześć', makeDate(2026, 12, 24, 9, 12));
    const raw = f.sentRequests[0].raw;
    t.false(raw.includes('Hasla'));
    t.false(raw.includes('Prywatne'));
    t.false(raw.includes('tajne-haslo'));
    t.is(f.sentRequests[0].messages[1].content, '<context>\nNow: Thursday, 2026-12-24 09:12\n</context>\n\nCześć');
});

test.serial('wyłączone Oczko pomija ścieżkę i treść otwartego pliku', async t => {
    const f = createFixture({ enableOczko: false, note: { path: 'Notatki/Raport.md', body: 'Treść raportu' } });
    t.teardown(() => f.model.stopStream());

    await f.send('Cześć', makeDate(2026, 12, 24, 9, 12));
    t.is(f.sentRequests[0].messages[1].content, '<context>\nNow: Thursday, 2026-12-24 09:12\n</context>\n\nCześć');
});

test.serial('wiadomość maszyny dostaje samo Now i ścieżkę notatki (bez treści, poczty i artefaktu); awaria poczty/artefaktu nie blokuje wysyłki', async t => {
    const f = createFixture({
        note: { path: 'Notatki/Robocza.md', body: 'Tajna treść roboczej' },
        inboxPing: { count: 3, senders: ['Ola'] },
        artifact: { id: 'art-1', typ: 'plan', status: 'szkic', frontmatter: {}, sections: [] },
    });
    t.teardown(() => f.model.stopStream());

    await send_message.call(f.view as never, {
        injectedText: 'Wynik pomocnika',
        clock: () => makeDate(2026, 12, 24, 9, 12),
        meta: { origin: 'machine' },
    });
    const machineMsg = String(f.sentRequests[0].messages[1].content);
    t.is(machineMsg, '<context>\nNow: Thursday, 2026-12-24 09:12\nOpen note: Notatki/Robocza.md\n</context>\n\nWynik pomocnika');

    const failing = createFixture({
        note: { path: 'Notatki/Ok.md', body: 'ok' },
        artifact: { id: 'art-1', typ: 'plan' },
        inboxError: true,
        artifactError: true,
    });
    t.teardown(() => failing.model.stopStream());
    await failing.send('Mimo błędów', makeDate(2026, 12, 24, 9, 14));
    t.is(failing.sentRequests.length, 1);
    t.true(String(failing.sentRequests[0].messages[1].content).includes('Mimo błędów'));
});

test.serial('strefa czasowa pojawia się tylko po zmianie; ponowienie zachowuje blok, a tryb polski używa <kontekst>', async t => {
    setLocale('pl');
    setInstructionLanguage('interface');
    const f = createFixture({ note: { path: 'Notatki/Dzien.md', body: 'Start' } });
    t.teardown(() => f.model.stopStream());

    await f.send('Rano', makeDate(2026, 12, 24, 9, 0, -60));
    const firstBlock = f.rw.messages[0].contextBlock!;
    t.true(firstBlock.startsWith('<kontekst>\nTeraz: czwartek, 2026-12-24 09:00\nOtwarta notatka: Notatki/Dzien.md\n'));
    t.false(firstBlock.includes('UTC'));

    // Ponowienie zachowuje ten sam blok nawet po zmianie czasu i notatki
    f.setNote({ path: 'Notatki/Inna.md', body: 'Zmieniona' });
    await regenerateLastResponse.call(f.view as never);
    t.is(f.rw.messages[0].contextBlock, firstBlock, 'ponowienie zachowuje pierwotny blok');

    // Edycja wiadomości dostaje nowy blok (z aktualną notatką i godziną) i nie pokazuje starego bloku w polu
    startEditMessage.call(f.view as never, 0, 'Rano');
    t.is((f.view.input_area as { value: string }).value, 'Rano', 'pole edycji nie zawiera bloku kontekstu');
    await f.send('Rano poprawione', makeDate(2026, 12, 24, 9, 30, -60));
    const editedBlock = f.rw.messages[0].contextBlock!;
    t.not(editedBlock, firstBlock, 'edycja dostaje nowy blok');
    t.true(editedBlock.includes('Teraz: czwartek, 2026-12-24 09:30'), editedBlock);
    t.true(editedBlock.includes('Otwarta notatka: Notatki/Inna.md'), editedBlock);
    t.true(editedBlock.includes('Zmieniona'), editedBlock);

    // Zmiana strefy czasowej w kolejnej wiadomości -> UTC pojawia się raz
    await f.send('Po locie', makeDate(2026, 12, 24, 15, 0, 300));
    const afterFlight = f.rw.messages[2].contextBlock!;
    t.true(afterFlight.includes('Teraz: czwartek, 2026-12-24 15:00, UTC-05:00'), afterFlight);

    await f.send('Ta sama strefa', makeDate(2026, 12, 24, 15, 5, 300));
    const sameZone = f.rw.messages[4].contextBlock!;
    t.false(sameZone.includes('UTC'), sameZone);
});

test.serial('6. po edycji, zapisie i wczytaniu rozmowy wiadomości mają te same bloki', async t => {
    const f = createFixture({ note: { path: 'Projekty/A.md', body: 'Treść A' } });
    t.teardown(() => f.model.stopStream());

    await f.send('Pierwsze', makeDate(2026, 12, 24, 9, 0, -60));
    f.setNote({ path: 'Projekty/B.md', body: 'Treść B' });
    await f.send('Drugie', makeDate(2026, 12, 24, 9, 5, -60));
    startEditMessage.call(f.view as never, 2, 'Drugie');
    await f.send('Drugie poprawione', makeDate(2026, 12, 24, 9, 10, -60));

    const expected = f.rw.messages
        .filter(message => message.role === 'user')
        .map(message => ({ contextBlock: message.contextBlock, timezoneOffset: message.timezoneOffset }));
    t.is(expected.length, 2);
    t.truthy(expected[1].contextBlock);
    t.true(expected[1].contextBlock!.includes('Projekty/B.md'));

    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    const restored = (f.view.rollingWindow as RollingWindow).messages
        .filter(message => message.role === 'user')
        .map(message => ({ contextBlock: message.contextBlock, timezoneOffset: message.timezoneOffset }));
    t.deepEqual(restored, expected);
});

test.serial('7. ponowienie pytania o otwarty obraz wysyła ten sam obraz bez dublowania załącznika', async t => {
    const f = createFixture({ note: { path: 'Obrazy/Plan.png', body: 'A' } });
    t.teardown(() => f.model.stopStream());
    const attachment = { type: 'image' as const, name: 'foto.jpg', content: 'QVRU', mimeType: 'image/jpeg', size: 3 };
    f.view.attachmentManager = makeAttachmentManager([attachment]);

    await f.send('Co na obrazie?', makeDate(2026, 12, 24, 9, 12));
    const firstContent = f.sentRequests[0].messages.find(message => message.role === 'user')!.content as ContentBlock[];
    t.deepEqual(imageUrlsOf(firstContent), [
        'data:image/jpeg;base64,QVRU',
        'data:image/png;base64,QQ==',
    ]);
    const firstBlock = f.rw.messages[0].contextBlock!;

    f.setNote({ path: 'Obrazy/Inna.png', body: 'B' });
    await regenerateLastResponse.call(f.view as never);

    const retried = f.sentRequests[1].messages.filter(message => message.role === 'user').at(-1)!;
    t.deepEqual(imageUrlsOf(retried.content), [
        'data:image/jpeg;base64,QVRU',
        'data:image/png;base64,QQ==',
    ]);
    t.is(f.rw.messages[0].contextBlock, firstBlock);
});

test.serial('8. po wczytaniu rozmowy obraz otwartej notatki znowu idzie do modelu', async t => {
    const f = createFixture({ note: { path: 'Obrazy/Plan.png', body: 'A' } });
    t.teardown(() => f.model.stopStream());

    await f.send('Co widzisz?', makeDate(2026, 12, 24, 9, 12));
    t.deepEqual(imageUrlsOf(f.rw.messages[0].content), ['data:image/png;base64,QQ==']);

    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    await f.send('A teraz?', makeDate(2026, 12, 24, 9, 20));

    const lastUser = f.sentRequests[1].messages.filter(message => message.role === 'user').at(-1)!;
    t.deepEqual(imageUrlsOf(lastUser.content), ['data:image/png;base64,QQ==']);
    const text = (lastUser.content as ContentBlock[]).filter(block => block.type === 'text').map(block => block.text ?? '').join('\n');
    t.true(text.includes('<vault_content source="active_note">'));
    t.true(text.includes('A teraz?'));
});

test.serial('znacznik maszyny z context_block wraca po restarcie, a streszczanie widzi PLUGIN i USER', async t => {
    const f = createFixture({ enableOczko: false });
    t.teardown(() => f.model.stopStream());
    await f.send('Pytanie człowieka', makeDate(2026, 12, 24, 9, 12));
    await send_message.call(f.view as never, {
        injectedText: 'Wynik pomocnika',
        clock: () => makeDate(2026, 12, 24, 9, 13),
        meta: { origin: 'machine' },
    });
    const sessionPath = f.tab.sessionPath!;
    const parsed = parseActiveSession(f.files.get(sessionPath)!);
    t.is(parsed.messages.find(message => message.content === 'Pytanie człowieka')?.origin, undefined);
    t.is(parsed.messages.find(message => message.content.endsWith('Wynik pomocnika'))?.origin, 'machine');

    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    const restored = (f.view.rollingWindow as RollingWindow).messages;
    t.is(restored.find(message => typeof message.content === 'string' && message.content.endsWith('Wynik pomocnika'))?.origin, 'machine');
    t.is(restored.find(message => message.content === 'Pytanie człowieka')?.origin, undefined);

    const prompt = new Summarizer({}).getSummaryPrompt(restored as never, '');
    t.true(prompt.includes('\nPLUGIN: Wynik pomocnika'));
    t.true(prompt.includes('\nUSER: Pytanie człowieka'));
});

test.serial('ogon saveSession zapisuje origin maszyny w context_block, a człowiek nie dostaje znacznika', async t => {
    const f = createFixture({ enableOczko: false });
    t.teardown(() => f.model.stopStream());
    await f.memory.saveSession([
        { role: 'user', content: 'Raport pomocnika', contextBlock: '<context>\nNow: 10:00\n</context>', timezoneOffset: 0, origin: 'machine' },
        { role: 'user', content: 'Pytanie człowieka', contextBlock: '<context>\nNow: 10:01\n</context>', timezoneOffset: 0, origin: 'human' },
    ], { created: '2026-12-24T09:00:00Z' });
    const path = f.memory.activeSessionPath!;
    const parsed = parseActiveSession(f.files.get(path)!);
    t.deepEqual(parsed.messages.map(message => [message.content, message.origin]), [
        ['Raport pomocnika', 'machine'],
        ['Pytanie człowieka', undefined],
    ]);
});

test.serial('zmiana samego hasła w otwartej notatce dochodzi do modelu; po restarcie z sekretem dołącza się raz, bez sekretu nie', async t => {
    const f = createFixture({ note: { path: 'Notatki/Haslo.md', body: 'password: TajneAAAA1111' } });
    t.teardown(() => f.model.stopStream());

    await f.send('Pierwsze', makeDate(2026, 12, 24, 9, 0));
    t.true(f.rw.messages[0].contextBlock!.includes('TajneAAAA1111'));

    // Sama zmiana hasła o tym samym prefiksie i sufiksie (maska byłaby identyczna)
    f.setNote({ path: 'Notatki/Haslo.md', body: 'password: TajneBBBB1111' });
    await f.send('Drugie', makeDate(2026, 12, 24, 9, 5));
    const secondUser = f.sentRequests[1].messages.filter(m => m.role === 'user').at(-1)!;
    t.true(String(secondUser.content).includes('TajneBBBB1111'), 'zmienione hasło musi trafić do modelu');

    // Po wczytaniu rozmowy z dysku notatka z sekretem różni się od zamaskowanego zapisu, więc dołącza się raz ponownie
    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    await f.send('Po restarcie 1', makeDate(2026, 12, 24, 9, 10));
    const afterRestore1 = f.sentRequests[2].messages.filter(m => m.role === 'user').at(-1)!;
    t.true(String(afterRestore1.content).includes('TajneBBBB1111'), 'po restarcie notatka z sekretem dołącza się raz');

    // Kolejne pytanie bez zmiany notatki już jej nie powtarza
    await f.send('Po restarcie 2', makeDate(2026, 12, 24, 9, 15));
    const afterRestore2 = f.sentRequests[3].messages.filter(m => m.role === 'user').at(-1)!;
    t.false(String(afterRestore2.content).includes('<vault_content source="active_note">'), 'drugie pytanie po restarcie nie dubluje notatki');

    // Notatka bez sekretu po restarcie nie dołącza się ponownie
    f.setNote({ path: 'Notatki/Zwykla.md', body: 'Zwykła treść bez haseł' });
    await f.send('Zwykła 1', makeDate(2026, 12, 24, 9, 20));
    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    await f.send('Zwykła 2', makeDate(2026, 12, 24, 9, 25));
    const plainAfterRestore = f.sentRequests[5].messages.filter(m => m.role === 'user').at(-1)!;
    t.false(String(plainAfterRestore.content).includes('<vault_content source="active_note">'), 'notatka bez sekretu po restarcie nie dołącza się ponownie');
});

test.serial('ponowienie po wczytaniu zostawia nieznane pochodzenie pytania człowieka (USER w streszczaniu, bez origin:machine w pliku)', async t => {
    const f = createFixture({ enableOczko: false });
    t.teardown(() => f.model.stopStream());

    await f.send('Skasuj tylko stare szkice', makeDate(2026, 12, 24, 9, 0));

    // Restart: pochodzenie pytania człowieka staje się nieznane (undefined)
    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    const beforeRetry = (f.view.rollingWindow as RollingWindow).messages.find(m => m.role === 'user')!;
    t.is(beforeRetry.origin, undefined);

    // Ponów po wczytaniu
    await regenerateLastResponse.call(f.view as never);

    const afterRetry = (f.view.rollingWindow as RollingWindow).messages.find(m => m.role === 'user')!;
    t.is(afterRetry.origin, undefined, 'nieznane pochodzenie nie staje się jawnie machine ani human');

    const sessionPath = f.tab.sessionPath!;
    const parsed = parseActiveSession(f.files.get(sessionPath)!);
    const savedUser = parsed.messages.find(m => m.role === 'user' && m.content === 'Skasuj tylko stare szkice')!;
    t.is(savedUser.origin, undefined, 'plik sesji nie zapisuje origin:machine dla ponowionego pytania człowieka');

    const prompt = new Summarizer({}).getSummaryPrompt((f.view.rollingWindow as RollingWindow).messages as never, '');
    t.true(prompt.includes('\nUSER: Skasuj tylko stare szkice'));
    t.false(prompt.includes('\nPLUGIN: Skasuj tylko stare szkice'));

    // Kolejny restart potwierdza trwałość
    Object.assign(f.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(f.view as never, message => t.fail(message));
    const restoredAfterRetry = (f.view.rollingWindow as RollingWindow).messages;
    const promptAfterSecondRestore = new Summarizer({}).getSummaryPrompt(restoredAfterRetry as never, '');
    t.true(promptAfterSecondRestore.includes('\nUSER: Skasuj tylko stare szkice'));
    t.false(promptAfterSecondRestore.includes('\nPLUGIN: Skasuj tylko stare szkice'));

    // Odwrotnie: wczytana bez znacznika stara wiadomość z nagłówkiem maszynowym po Ponów zapisuje origin: 'machine'
    const fLegacy = createFixture({ enableOczko: false });
    t.teardown(() => fLegacy.model.stopStream());
    const legacyNotif = '[SYSTEM NOTIFICATION] Sub-agent "badacz" (task_id: t9) completed its task.\n\nStatus: done';
    await fLegacy.memory.saveSession([
        { role: 'user', content: legacyNotif, contextBlock: '<context>\nNow: 10:00\n</context>', timezoneOffset: 0 },
        { role: 'assistant', content: 'Przyjęto' },
    ], { created: '2026-12-24T09:00:00Z' });
    fLegacy.tab.sessionPath = fLegacy.memory.activeSessionPath!;
    Object.assign(fLegacy.view, { _streamCtxMap: new Map(), _preparingTurns: new Map() });
    await _restoreActiveSession.call(fLegacy.view as never, message => t.fail(message));
    await regenerateLastResponse.call(fLegacy.view as never);
    const parsedLegacy = parseActiveSession(fLegacy.files.get(fLegacy.tab.sessionPath!)!);
    t.is(parsedLegacy.messages.find(m => m.role === 'user')?.origin, 'machine', 'rozpoznane po treści powiadomienie dostaje origin:machine przy ponowieniu');
});
