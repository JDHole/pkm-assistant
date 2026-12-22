import test from 'ava';
import { setLocale } from '../../core/i18n/index.js';
import { CHAT_VIEW_TYPE } from '../../core/index.js';
import { isBlockBoundToNote, parseArtifactBlockId, registerArtifactBlocks } from './artifactBlocks.js';

setLocale('pl');

// Blok ```pkm-artefakt``` bez tej bramki renderowałby guziki dla DOWOLNEGO id wpisanego w jego
// treść - także artefaktu innego agenta, w dowolnej notatce vaulta. User widziałby „✅ Zatwierdź" w
// kontekście SWOJEJ notatki i jednym klikiem przestawiałby status cudzego planu (+ przywoływał
// tamtego agenta). Bramką jest ścieżka: blok żyje wyłącznie w notatce swojego artefaktu.

const OWN = 'PKM Assistant/Artefakty/Jaskier/2026-08-22 Plan.md';
const FOREIGN = 'PKM Assistant/Artefakty/Igor/2026-08-22 Plan Igora.md';

/** Atrapa store'a: `pathById` to jedyne źródło prawdy o właścicielu bloku. */
function makeStore(status = 'do-akceptacji', agent: string | null = null) {
    const calls: string[] = [];
    const store = {
        pathById: (id: string) => (id === 'art-wlasny' ? OWN : id === 'art-obcy' ? FOREIGN : null),
        read: async (id: string) => {
            calls.push(`read:${id}`);
            return { id, typ: 'plan', status, tytul: 'Plan', path: null as string | null, agent, frontmatter: {}, sections: [], buttons: true };
        },
        update: async (id: string) => { calls.push(`update:${id}`); return { applied: 1, errors: [], artifact: null }; },
    };
    return { store, calls };
}

// ── Atrapa elementu Obsidiana (createDiv/createSpan/createEl) ──────────────────
interface FakeEl {
    tag: string;
    cls: string;
    text: string;
    children: FakeEl[];
    disabled: boolean;
    clickListeners: Array<() => unknown>;
    createDiv(o?: { cls?: string; text?: string }): FakeEl;
    createSpan(o?: { cls?: string; text?: string }): FakeEl;
    createEl(tag: string, o?: { cls?: string; text?: string }): FakeEl;
    addEventListener(ev: string, fn: () => unknown): void;
    empty(): void;
    triggerClick(): Promise<void>;
}

function fakeEl(tag = 'div'): FakeEl {
    const el: FakeEl = {
        tag,
        cls: '',
        text: '',
        children: [],
        disabled: false,
        clickListeners: [],
        createDiv(o = {}) { return el.createEl('div', o); },
        createSpan(o = {}) { return el.createEl('span', o); },
        createEl(t2: string, o: { cls?: string; text?: string } = {}) {
            const child = fakeEl(t2);
            child.cls = o.cls || '';
            child.text = o.text || '';
            el.children.push(child);
            return child;
        },
        addEventListener(ev: string, fn: () => unknown) {
            if (ev === 'click') el.clickListeners.push(fn);
        },
        empty() { el.children = []; },
        async triggerClick() {
            for (const fn of el.clickListeners) await fn();
        },
    };
    return el;
}

/** Wyrenderuj blok i oddaj drzewko + ślad wywołań store'a. */
async function render(
    source: string,
    sourcePath: string | undefined,
    status = 'do-akceptacji',
    opts: {
        agent?: unknown;
        activeAgent?: string | null;
        knownAgents?: string[] | null;
        getAgent?: (name: string) => { name?: string } | undefined | null;
        omitAgentManager?: boolean;
    } = {},
) {
    const initialNote = `---\npkm-artefakt: art-wlasny\ntyp: plan\n${opts.agent !== undefined && opts.agent !== null ? `agent: ${JSON.stringify(opts.agent)}\n` : ''}status: ${status}\n---\n\n## Cel\nPlan\n`;
    let noteContent = initialNote;
    let currentStatus = status;
    const { store, calls } = makeStore(status, (opts.agent ?? null) as string | null);
    store.read = async (id: string) => {
        calls.push(`read:${id}`);
        return {
            id,
            typ: 'plan',
            status: currentStatus,
            tytul: 'Plan',
            path: OWN,
            agent: (opts.agent ?? null) as string | null,
            frontmatter: opts.agent !== undefined && opts.agent !== null
                ? { 'pkm-artefakt': id, typ: 'plan', agent: opts.agent as string, status: currentStatus }
                : { 'pkm-artefakt': id, typ: 'plan', status: currentStatus },
            sections: [],
            buttons: true,
        };
    };
    store.update = async (id: string, ops: Array<{ op: string; key?: string; value?: unknown }> = []) => {
        calls.push(`update:${id}`);
        for (const op of ops) {
            if (op.op === 'set_field' && op.key === 'status' && typeof op.value === 'string') {
                noteContent = noteContent.replace(`status: ${currentStatus}`, `status: ${op.value}`);
                currentStatus = op.value;
            }
        }
        return { applied: 1, errors: [], artifact: null };
    };

    const known = opts.knownAgents === undefined ? ['jaskier', 'ezra'] : opts.knownAgents;
    const notices: Array<{ message: string; type?: string }> = [];
    const switchedTo: string[] = [];
    const sentCalls: Array<{ meta: unknown; value: string }> = [];
    const view = {
        currentArtifactId: null as string | null,
        input_area: { value: '' },
        _renderArtifactChip() {},
        handleAgentChange(agent: string) { switchedTo.push(agent); },
        send_message(callOpts: { meta: unknown }) { sentCalls.push({ meta: callOpts.meta, value: this.input_area.value }); },
    };

    let handler: ((src: string, el: FakeEl, ctx: { sourcePath?: string }) => Promise<void>) | null = null;
    const plugin = {
        artifactStore: store,
        agentManager: opts.omitAgentManager ? null : {
            artifactTypeLoader: { getType: () => ({ statusy: ['do-akceptacji', 'uwagi', 'zaakceptowany', 'zamkniety'] }) },
            ...(known !== null ? {
                getAgent: opts.getAgent ?? ((name: string) => (known.includes(name) ? { name } : undefined)),
                getAllAgents: () => known.map(name => ({ name })),
            } : {}),
            ...(opts.activeAgent !== undefined ? { getActiveAgent: () => (opts.activeAgent ? { name: opts.activeAgent } : null) } : {}),
        },
        openedChat: 0,
        openChatView() { this.openedChat++; },
        showCrystalNotice(message: string, noticeOpts?: { type?: string }) { notices.push({ message, type: noticeOpts?.type }); },
        app: { workspace: { getLeavesOfType: (vt: string) => (vt === CHAT_VIEW_TYPE ? [{ view }] : []) } },
        registerMarkdownCodeBlockProcessor: (_name: string, fn: typeof handler) => { handler = fn; },
    };
    registerArtifactBlocks(plugin);
    const el = fakeEl();
    await handler!(source, el, { sourcePath });
    const root = el.children[0]!;
    const flat: FakeEl[] = [];
    const walk = (n: FakeEl) => { flat.push(n); n.children.forEach(walk); };
    walk(root);
    return {
        root,
        flat,
        calls,
        notices,
        switchedTo,
        sentCalls,
        plugin,
        initialNote,
        getNoteContent: () => noteContent,
    };
}

test.serial('notatka otwarta przy starcie dostaje guziki sama, gdy wtyczka wstanie', async t => {
    setLocale('pl');
    const waiting: Array<() => void> = [];
    let handler: ((src: string, el: FakeEl, ctx: { sourcePath?: string }) => Promise<void>) | null = null;
    const plugin: Parameters<typeof registerArtifactBlocks>[0] = {
        onReady: callback => { waiting.push(callback); },
        artifactStore: null,
        agentManager: null,
        registerMarkdownCodeBlockProcessor: (_name, fn) => { handler = fn as unknown as typeof handler; },
    };
    registerArtifactBlocks(plugin);
    const el = fakeEl();
    // Rysowanie notatki nie czeka na wtyczkę.
    await handler!('id: art-wlasny', el, { sourcePath: OWN });
    const texts = () => el.children[0]!.children.map(child => child.text);
    t.deepEqual(texts(), ['Wtyczka się uruchamia. Guziki pojawią się tu same.']);

    plugin.artifactStore = makeStore().store;
    plugin.agentManager = { artifactTypeLoader: { getType: () => ({ statusy: ['do-akceptacji', 'uwagi', 'zaakceptowany', 'zamkniety'] }) } };
    waiting.forEach(callback => callback());
    await new Promise<void>(resolve => setImmediate(resolve));
    t.deepEqual(texts(), ['✅ Zatwierdź plan', '💬 Odeślij z uwagami']);
});

test('isBlockBoundToNote — własna notatka TAK, cudza NIE', t => {
    const { store } = makeStore();
    t.true(isBlockBoundToNote('art-wlasny', OWN, store));
    t.false(isBlockBoundToNote('art-obcy', OWN, store), 'cudze id w mojej notatce = nie związane');
    t.false(isBlockBoundToNote('art-wlasny', FOREIGN, store), 'moje id w cudzej notatce = nie związane');
});

test('isBlockBoundToNote — nieznane id / brak ścieżki / brak store = fail-closed', t => {
    const { store } = makeStore();
    t.false(isBlockBoundToNote('art-nieznany', OWN, store));
    t.false(isBlockBoundToNote('art-wlasny', undefined, store));
    t.false(isBlockBoundToNote('art-wlasny', OWN, null));
    t.false(isBlockBoundToNote('', OWN, store));
});

test('isBlockBoundToNote — porównanie po ścieżce KANONICZNEJ (backslashe, ./ , wiodący /)', t => {
    const { store } = makeStore();
    t.true(isBlockBoundToNote('art-wlasny', OWN.replace(/\//g, '\\'), store));
    t.true(isBlockBoundToNote('art-wlasny', `./${OWN}`, store));
    t.true(isBlockBoundToNote('art-wlasny', `/${OWN}`, store));
});

test('blok z CUDZYM id renderuje się nieaktywnie — zero guzików, zero wywołań store', async t => {
    const { root, flat, calls } = await render('id: art-obcy', OWN);
    t.is(flat.filter(n => n.tag === 'button').length, 0, 'żadnej akcji do kliknięcia');
    t.deepEqual(calls, [], 'store nie jest nawet pytany o cudzy artefakt');
    t.true(root.children.some(n => n.cls.includes('pkm-artefakt-block__note') && n.text.length > 0), 'komunikat i18n dla usera');
});

test('blok we WŁASNEJ notatce dalej rysuje guziki', async t => {
    const { flat, calls } = await render('id: art-wlasny', OWN);
    t.true(flat.filter(n => n.tag === 'button').length >= 1);
    t.deepEqual(calls, ['read:art-wlasny']);
});

test('brak ctx.sourcePath (stary host) = blok nieaktywny, nie otwarte guziki', async t => {
    const { flat } = await render('id: art-wlasny', undefined);
    t.is(flat.filter(n => n.tag === 'button').length, 0);
});

test('parseArtifactBlockId: `id: x` oraz goły token', t => {
    t.is(parseArtifactBlockId('id: art-1'), 'art-1');
    t.is(parseArtifactBlockId('art-2'), 'art-2');
    t.is(parseArtifactBlockId(''), '');
});

// Status jest identyfikatorem silnika (frontmatter, czytany dosłownie przez computeArtifactButtons
// / ArtifactStore.archive / basesView) - anglojęzyczny user nie ma widzieć w notatce polskiego
// tokenu. Etykieta idzie za językiem interfejsu, logika guzików dalej dostaje SUROWY status.
test.serial('pod angielskim interfejsem: guziki dla "do-akceptacji" nadal dwa - logika dostaje surowy status, nie etykietę', async t => {
    t.teardown(() => setLocale('pl'));
    setLocale('en');
    const { flat } = await render('id: art-wlasny', OWN, 'do-akceptacji');
    t.is(flat.filter(n => n.tag === 'button').length, 2, 'computeArtifactButtons musi dostać surowy identyfikator "do-akceptacji"');
});

test.serial('pod angielskim interfejsem: zamknięty artefakt pokazuje etykietę statusu w języku UI', async t => {
    t.teardown(() => setLocale('pl'));
    setLocale('en');
    const { root, flat } = await render('id: art-wlasny', OWN, 'zamkniety');
    t.is(flat.filter(n => n.tag === 'button').length, 0, 'status domknięty = bez akcji');
    const statusNode = root.children.find(n => n.cls.includes('pkm-artefakt-block__status'));
    t.is(statusNode?.text, 'Status: Closed');
});

test('przyciski bloku pokazują nazwę agenta docelowego gdy inny niż aktywny, i ukrywają gdy ten sam', async t => {
    const different = await render('id: art-wlasny', OWN, 'do-akceptacji', { agent: 'ezra', activeAgent: 'jaskier' });
    t.deepEqual(
        different.flat.filter(n => n.tag === 'button').map(n => n.text),
        ['✅ Zatwierdź plan (ezra)', '💬 Odeślij z uwagami (ezra)'],
    );

    const same = await render('id: art-wlasny', OWN, 'do-akceptacji', { agent: 'jaskier', activeAgent: 'jaskier' });
    t.deepEqual(
        same.flat.filter(n => n.tag === 'button').map(n => n.text),
        ['✅ Zatwierdź plan', '💬 Odeślij z uwagami'],
    );
});

const settleBlock = () => new Promise(resolve => setTimeout(resolve, 400));

test.serial('klik przycisku zmiany statusu przy nieznanym agencie NIE zmienia pliku artefaktu ani nie wysyła wiadomości', async t => {
    t.teardown(() => setLocale('pl'));
    setLocale('pl');
    for (const btnIndex of [0, 1]) {
        const res = await render('id: art-wlasny', OWN, 'do-akceptacji', {
            agent: 'nieznany-agent',
            activeAgent: 'jaskier',
            knownAgents: ['jaskier', 'ezra'],
        });
        const buttons = res.flat.filter(n => n.tag === 'button');
        const btn = buttons[btnIndex]!;

        await btn.triggerClick();
        await settleBlock();

        t.is(res.getNoteContent(), res.initialNote, 'plik artefaktu musi pozostać bajt w bajt bez zmian');
        t.false(res.calls.some(c => c.startsWith('update:')), 'store.update nie może zostać wywołane przed walidacją agenta');
        t.false(btn.disabled);
        t.is(res.plugin.openedChat, 0);
        t.deepEqual(res.switchedTo, []);
        t.deepEqual(res.sentCalls, []);
        t.deepEqual(res.notices, [{
            message: 'Nie można przywołać agenta "nieznany-agent" - nie ma go na liście agentów.',
            type: 'error',
        }]);
    }
});

test.serial('klik przycisku przy białoznakowym/nietekstowym agencie lub braku listy agentów zostawia plik bajt w bajt bez zmian', async t => {
    t.teardown(() => setLocale('pl'));
    setLocale('pl');

    const badWhitespace = await render('id: art-wlasny', OWN, 'do-akceptacji', {
        agent: '   ',
        activeAgent: 'jaskier',
    });
    const btnWs = badWhitespace.flat.find(n => n.tag === 'button')!;
    await btnWs.triggerClick();
    t.is(badWhitespace.getNoteContent(), badWhitespace.initialNote);
    t.false(btnWs.disabled);
    t.deepEqual(badWhitespace.notices, [{
        message: 'Nie można przywołać agenta - nieprawidłowa wartość pola agent w artefakcie.',
        type: 'error',
    }]);

    const noManagerList = await render('id: art-wlasny', OWN, 'do-akceptacji', {
        agent: 'ezra',
        activeAgent: 'jaskier',
        knownAgents: null,
    });
    const btnNoMgr = noManagerList.flat.find(n => n.tag === 'button')!;
    await btnNoMgr.triggerClick();
    t.is(noManagerList.getNoteContent(), noManagerList.initialNote);
    t.false(btnNoMgr.disabled);
    t.deepEqual(noManagerList.notices, [{
        message: 'Nie można zweryfikować agenta "ezra" - lista agentów jest niedostępna.',
        type: 'error',
    }]);
});

test.serial('klik przycisku przy znanym agencie i przy braku pola agent aktualizuje status i wysyła powiadomienie', async t => {
    t.teardown(() => setLocale('pl'));
    setLocale('pl');

    const known = await render('id: art-wlasny', OWN, 'do-akceptacji', {
        agent: 'ezra',
        activeAgent: 'jaskier',
        knownAgents: ['jaskier', 'ezra'],
    });
    const approveBtn = known.flat.find(n => n.tag === 'button')!;
    await approveBtn.triggerClick();
    await settleBlock();

    t.true(known.getNoteContent().includes('status: zaakceptowany'));
    t.deepEqual(known.switchedTo, ['ezra']);
    t.is(known.sentCalls.length, 1);
    t.deepEqual(known.notices, [{ message: 'Przekazuję artefakt do agenta: ezra', type: 'info' }]);

    const absent = await render('id: art-wlasny', OWN, 'do-akceptacji', {
        agent: null,
        activeAgent: 'jaskier',
        omitAgentManager: true,
    });
    const absentBtn = absent.flat.find(n => n.tag === 'button')!;
    await absentBtn.triggerClick();
    await settleBlock();

    t.true(absent.getNoteContent().includes('status: zaakceptowany'));
    t.deepEqual(absent.switchedTo, []);
    t.is(absent.sentCalls.length, 1);
});

test.serial('etykieta przycisku używa kanonicznej nazwy z menedżera, a dla długiej/wieloliniowej/bidi nazwy oczyszcza i przycina tekst', async t => {
    t.teardown(() => setLocale('pl'));
    setLocale('pl');

    const canonical = await render('id: art-wlasny', OWN, 'do-akceptacji', {
        agent: 'ezra',
        activeAgent: 'jaskier',
        getAgent: (name: string) => (name === 'ezra' ? { name: 'EzraKanoniczny' } : undefined),
    });
    t.deepEqual(
        canonical.flat.filter(n => n.tag === 'button').map(n => n.text),
        ['✅ Zatwierdź plan (EzraKanoniczny)', '💬 Odeślij z uwagami (EzraKanoniczny)'],
    );

    const maliciousAgent = `<img src=x onerror=alert(1)>\n\r\t\u0007\u2028\u202E${'A'.repeat(250)}`;
    const malicious = await render('id: art-wlasny', OWN, 'do-akceptacji', {
        agent: maliciousAgent,
        activeAgent: 'jaskier',
        knownAgents: ['jaskier'],
    });
    const buttons = malicious.flat.filter(n => n.tag === 'button');
    t.deepEqual(
        buttons.map(n => n.text),
        [
            '✅ Zatwierdź plan (<img src=x onerror=alert(1)> AAAAAAA…)',
            '💬 Odeślij z uwagami (<img src=x onerror=alert(1)> AAAAAAA…)',
        ],
    );
    await buttons[0]!.triggerClick();
    t.is(malicious.getNoteContent(), malicious.initialNote);
    t.deepEqual(malicious.notices, [{
        message: 'Nie można przywołać agenta "<img src=x onerror=alert(1)> AAAAAAA…" - nie ma go na liście agentów.',
        type: 'error',
    }]);
});
