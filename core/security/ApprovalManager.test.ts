import test from 'ava';
import { ApprovalManager, canApprovalRuleMatch, parseApprovalRule } from './ApprovalManager.js';
import type { ApprovalHandlerResult } from './ApprovalManager.js';

function makeManager(handlerResult: ApprovalHandlerResult) {
    const mgr = new ApprovalManager({}, { storage: {} });
    mgr.setApprovalHandler(async () => handlerResult);
    return mgr;
}

// ─── "Zawsze zezwalaj" per KONKRETNE narzędzie external ────────────
// External MCP tools carry a distinct approvalTarget (prefixed tool name) so a single
// "always" does NOT unlock every external tool of every server (external.call::* is too broad).

test('external tools: "always" for one tool does NOT auto-approve sibling tools or another server', async t => {
    const mgr = makeManager({ result: 'always' });

    // User approves-forever the specific external tool (approvalTarget = prefixed name; targetPath empty).
    const first = await mgr.requestApproval({
        agentName: 'Jaskier', type: 'external.call', targetPath: '', approvalTarget: 'srv__toolA',
    });
    t.is(first.result, 'approve');

    // Different tool of the SAME server + same tool of ANOTHER server → must still ask.
    let asked = 0;
    mgr.setApprovalHandler(async () => { asked++; return { result: 'deny' }; });
    await mgr.requestApproval({ agentName: 'Jaskier', type: 'external.call', targetPath: '', approvalTarget: 'srv__toolB' });
    await mgr.requestApproval({ agentName: 'Jaskier', type: 'external.call', targetPath: '', approvalTarget: 'srv2__toolA' });
    t.is(asked, 2, 'neither sibling tool nor same-tool-other-server was auto-approved');

    // The exact tool is auto-approved without hitting the handler again.
    const repeat = await mgr.requestApproval({ agentName: 'Jaskier', type: 'external.call', targetPath: '', approvalTarget: 'srv__toolA' });
    t.is(repeat.result, 'approve');
    t.is(asked, 2, 'exact tool auto-approved silently');
});

test('external tools: always-rule is stored per-tool (no external.call::* wildcard)', async t => {
    const mgr = makeManager({ result: 'always' });
    await mgr.requestApproval({ agentName: 'Jaskier', type: 'external.call', targetPath: '', approvalTarget: 'srv__toolA' });
    const rules = mgr.getAlwaysApprovedRules('Jaskier');
    t.deepEqual(rules, ['external.call::srv__toolA']);
    t.false(rules.includes('external.call::*'), 'must NOT create the broad wildcard');
});

test('external tools: non-external actions keep using targetPath (approvalTarget absent → fallback, unchanged behavior)', async t => {
    const mgr = makeManager({ result: 'always' });
    await mgr.requestApproval({ agentName: 'Jaskier', type: 'vault.write', targetPath: 'Notes/a.md' });
    t.deepEqual(mgr.getAlwaysApprovedRules('Jaskier'), ['vault.write::Notes/a.md']);
});

// ─── cel od WOŁACZA jest dosłowny, nie wieloznaczny ──
// Gdyby DOSŁOWNA gwiazdka z argumentu narzędzia (`delete {path:"*"}`) produkowała klucz
// `akcja::*`, modal pokazywałby kasowanie „*", wywołanie i tak odbijałoby się o walidację
// narzędzia, więc user klikałby „Zawsze zezwalaj" spokojnie — i zapisywałby TRWAŁĄ regułę
// auto-zatwierdzającą każdy przyszły cel tej akcji.

test('literalTarget: „zawsze" dla celu `*` nie zapisuje wieloznacznika i nie otwiera innych celów', async t => {
    const mgr = makeManager({ result: 'always' });

    // Model woła `delete {path:"*"}` — wywołanie odbije się o walidację narzędzia,
    // więc user klika trzeci przycisk bez obaw.
    await mgr.requestApproval({ agentName: 'Igor', type: 'vault.delete', targetPath: '*' });

    const rules = mgr.getAlwaysApprovedRules('Igor');
    t.false(rules.includes('vault.delete::*'), 'wieloznacznik NIE powstaje z argumentu modelu');
    t.false(
        mgr.isAlwaysApproved('Igor', 'vault.delete', 'Notes/wazne.md'),
        'kasowanie prawdziwej notatki dalej wymaga zgody',
    );
    t.true(mgr.isAlwaysApproved('Igor', 'vault.delete', '*'), 'reguła obejmuje dokładnie to, na co user kliknął');
});

test('literalTarget: to:"*" w agent.message też nie zapada w wieloznacznik', async t => {
    const mgr = makeManager({ result: 'always' });

    await mgr.requestApproval({ agentName: 'Igor', type: 'agent.message', targetPath: '*' });

    t.false(mgr.getAlwaysApprovedRules('Igor').includes('agent.message::*'));
    t.false(mgr.isAlwaysApproved('Igor', 'agent.message', 'Tola'), 'poczta do konkretnego agenta dalej pyta');
});

test('literalTarget: gwiazdka WEWNĄTRZ celu też jest dosłowna (żadnego globa w kluczu)', t => {
    const mgr = new ApprovalManager({}, { storage: {} });

    const klucz = mgr.createPatternKey('vault.write', 'Notes/*.md');
    t.false(klucz.includes('*'), 'w kluczu nie zostaje ani jedna gwiazdka sterująca');
    t.is(klucz, mgr.createPatternKey('vault.write', 'Notes/*.md'), 'ten sam cel daje ten sam klucz');
    t.not(klucz, mgr.createPatternKey('vault.write', 'Notes/a.md'), 'i nie pasuje do prawdziwej notatki');
});

test('loadApprovals: zastana reguła `akcja::*` działa jak dotąd, ale wczytanie ostrzega', t => {
    const warns: string[] = [];
    const oldWarn = console.warn;
    console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(' ')); };
    let mgr: ApprovalManager;
    try {
        mgr = new ApprovalManager({}, {
            storage: { alwaysApprovedRules: { Igor: ['vault.delete::*', 'vault.write::Notes/a.md'] } },
        });
    } finally {
        console.warn = oldWarn;
    }

    // Semantyka reguł ZASTANYCH bez zmian — nie kasujemy po cichu cudzych decyzji.
    t.true(mgr.isAlwaysApproved('Igor', 'vault.delete', 'Notes/wazne.md'));
    // ...ale user ma się o nich dowiedzieć.
    t.true(warns.some(w => w.includes('vault.delete::*')), `brak ostrzeżenia o wieloznaczniku: ${warns.join(' | ')}`);
    t.false(warns.some(w => w.includes('vault.write::Notes/a.md')), 'zwykłe reguły nie hałasują');
});

test('removeFromAlwaysApproved: ekran reguł dalej usuwa zastany wieloznacznik', t => {
    const mgr = new ApprovalManager({}, {
        storage: { alwaysApprovedRules: { Igor: ['vault.delete::*'] } },
    });

    // Dokładnie ta droga, którą idzie guzik „Remove" w Settings → Security
    // (`core/SettingsContent.ts`: rozbicie reguły po `::`).
    const [actionType, ...targetParts] = 'vault.delete::*'.split('::');
    mgr.removeFromAlwaysApproved('Igor', actionType, targetParts.join('::') || '*');

    t.deepEqual(mgr.getAlwaysApprovedRules('Igor'), [], 'reguła zniknęła z listy');
    t.false(mgr.isAlwaysApproved('Igor', 'vault.delete', 'Notes/wazne.md'));
});

test('createPatternKey: reguła dla konkretnego celu — zapis, dopasowanie i kasowanie bez zmian (regresja)', async t => {
    const storage = {};
    const mgr = new ApprovalManager({}, { storage });
    mgr.setApprovalHandler(() => ({ result: 'always' }));

    await mgr.requestApproval({
        agentName: 'Jaskier', type: 'vault.write', toolName: 'write',
        operationMode: 'replace', targetPath: 'Notes/a.md',
    });

    const scope = { toolName: 'write', operationMode: 'replace' };
    t.deepEqual(mgr.getAlwaysApprovedRules('Jaskier'), [
        'vault.write::<zakres:["write","red","replace"]>::Notes/a.md',
    ]);
    t.true(mgr.isAlwaysApproved('Jaskier', 'vault.write', 'Notes/a.md', scope));
    t.false(mgr.isAlwaysApproved('Jaskier', 'vault.write', 'Notes/b.md', scope));

    mgr.removeAlwaysApprovedRule('Jaskier', mgr.getAlwaysApprovedRules('Jaskier')[0]);
    t.deepEqual(mgr.getAlwaysApprovedRules('Jaskier'), []);
});

// ─── reguła BEZ agenta (agentName===null) przeżywa "restart" ──────────
// invocationAgentName (MCPClient) bywa realnym `null`, gdy nie ma aktywnego agenta. Reguła
// "Zawsze zezwalaj" zapisana wtedy musi wciąż obowiązywać po ponownym wczytaniu ustawień —
// czyli po zbudowaniu NOWEJ instancji ApprovalManager nad tym samym `storage` (tak samo jak
// `src/main.ts` robi przy każdym starcie pluginu).

test('reguła "Zawsze zezwalaj" bez agenta (null) przeżywa restart', async t => {
    const storage = {};
    const mgr1 = new ApprovalManager({}, { storage });
    mgr1.setApprovalHandler(() => ({ result: 'always' }));

    const scope = { toolName: 'write', operationMode: 'replace' };
    const first = await mgr1.requestApproval({
        agentName: null, type: 'vault.write', toolName: 'write',
        operationMode: 'replace', targetPath: 'Notes/a.md',
    });
    t.is(first.result, 'approve');
    t.true(mgr1.isAlwaysApproved(null, 'vault.write', 'Notes/a.md', scope), 'ta sama sesja widzi regułę od razu');

    // "Restart": NOWA instancja nad TYM SAMYM storage (`src/main.ts` robi dokładnie to przy
    // każdym starcie pluginu — `new ApprovalManager(app, { storage: pluginSettings... })`).
    const mgr2 = new ApprovalManager({}, { storage });
    t.true(mgr2.isAlwaysApproved(null, 'vault.write', 'Notes/a.md', scope),
        'reguła bez agenta musi przetrwać round-trip przez zapis/odczyt ustawień');

    // Kluczem persystencji jest jawny sentinel, nie string "null" wynikły z koercji.
    t.deepEqual(Object.keys((storage as { alwaysApprovedRules?: Record<string, string[]> }).alwaysApprovedRules || {}),
        ['<brak-agenta>']);

    // getAllAlwaysApprovedRules (ekran Ustawienia → Bezpieczeństwo) oddaje PRAWDZIWY null,
    // nie string "null" — inaczej UI pokazywałby fałszywego agenta o nazwie "null".
    const rows = mgr2.getAllAlwaysApprovedRules();
    t.is(rows.length, 1);
    t.is(rows[0].agentName, null);
    t.is(rows[0].rule, 'vault.write::<zakres:["write","red","replace"]>::Notes/a.md');
});

test('screenshot ignores persistent approval and asks on every invocation', async t => {
    const mgr = new ApprovalManager({}, { storage: {} });
    let asked = 0;
    mgr.setApprovalHandler(async () => { asked++; return { result: 'always' }; });
    const action = { agentName: 'Tola', type: 'app.screenshot', targetPath: 'app:screenshot' };
    mgr.addToAlwaysApproved('Tola', 'app.screenshot', 'app:screenshot');
    t.is((await mgr.requestApproval(action)).result, 'approve');
    t.is((await mgr.requestApproval(action)).result, 'approve');
    t.is(asked, 2);
});

test('K1B-05: scoped no-target rules isolate tools and risk levels and ignore ambiguous legacy rules', async t => {
    const mgr = new ApprovalManager({}, {
        storage: {
            alwaysApprovedRules: {
                Mira: ['delegate::<bez-celu>', 'vault.read::<bez-celu>', 'delegate::*', 'vault.read::*'],
            },
        },
    });
    let asked = 0;
    mgr.setApprovalHandler(async (_app, action) => {
        asked++;
        if (action.toolName === 'sub_agent' && action.operationMode === 'list') return { result: 'always' };
        if (action.toolName === 'kom_list') return { result: 'always' };
        return { result: 'deny', reason: 'isolated' };
    });

    // Legacy ambiguous no-target rules must NOT auto-approve delegate, sub_agent(task), or todo.
    const delegateDenied = await mgr.requestApproval({ agentName: 'Mira', type: 'delegate', toolName: 'delegate', targetPath: '' });
    t.is(delegateDenied.result, 'deny');
    const todoDenied = await mgr.requestApproval({ agentName: 'Mira', type: 'vault.read', toolName: 'todo', operationMode: 'create', targetPath: '' });
    t.is(todoDenied.result, 'deny');
    t.is(asked, 2);

    // Grant always on GREEN sub_agent(list) and GREEN kom_list.
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'delegate', toolName: 'sub_agent', operationMode: 'list', targetPath: '' })).result, 'approve');
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'vault.read', toolName: 'kom_list', targetPath: '' })).result, 'approve');
    t.is(asked, 4);

    // Must NOT transfer to YELLOW delegate, YELLOW sub_agent(task), RED sub_agent(unknown), GREEN kom_read, or YELLOW todo.
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'delegate', toolName: 'delegate', targetPath: '' })).result, 'deny');
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'delegate', toolName: 'sub_agent', operationMode: 'task', targetPath: '' })).result, 'deny');
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'delegate', toolName: 'sub_agent', operationMode: 'evil', targetPath: '' })).result, 'deny');
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'vault.read', toolName: 'kom_read', targetPath: '' })).result, 'deny');
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'vault.read', toolName: 'todo', operationMode: 'create', targetPath: '' })).result, 'deny');
    t.is(asked, 9);

    // Repeating the exact same tool/action/risk IS auto-approved.
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'delegate', toolName: 'sub_agent', operationMode: 'list', targetPath: '' })).result, 'approve');
    t.is((await mgr.requestApproval({ agentName: 'Mira', type: 'vault.read', toolName: 'kom_list', targetPath: '' })).result, 'approve');
    t.is(asked, 9);
});

test('K1B-05: unambiguous legacy rule (vault.delete) still works, while ambiguous legacy rules do not', t => {
    const mgr = new ApprovalManager({}, {
        storage: {
            alwaysApprovedRules: {
                Mira: ['vault.delete::Notes/old.md', 'vault.write::Notes/a.md', 'memory.write::brain.md'],
            },
        },
    });
    t.true(mgr.isAlwaysApproved('Mira', 'vault.delete', 'Notes/old.md', { toolName: 'delete' }));
    t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', { toolName: 'write', operationMode: 'create' }));
    t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', { toolName: 'write', operationMode: 'append' }));
    t.false(mgr.isAlwaysApproved('Mira', 'memory.write', 'brain.md', { toolName: 'memory_save' }));
    t.false(mgr.isAlwaysApproved('Mira', 'memory.write', 'brain.md', { toolName: 'memory_delete' }));
});

// ─── tryb operacji w kluczu reguły ───────────────────────────────────

test('write rule is scoped to its operation mode: patch does not approve append/prepend/replace/create', async t => {
    const mgr = makeManager({ result: 'always' });
    await mgr.requestApproval({
        agentName: 'Mira', type: 'vault.write', toolName: 'write',
        operationMode: 'patch', targetPath: 'Notes/a.md',
    });

    t.deepEqual(mgr.getAlwaysApprovedRules('Mira'), [
        'vault.write::<zakres:["write","red","patch"]>::Notes/a.md',
    ]);

    const mode = (operationMode: string) => ({ toolName: 'write', operationMode });
    t.true(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', mode('patch')), 'ten sam tryb ma być zatwierdzony');
    for (const other of ['append', 'prepend', 'replace', 'create']) {
        t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', mode(other)),
            `reguła z patch nie może zatwierdzić ${other}`);
    }
});

test('write rule from create matches create only', async t => {
    const mgr = makeManager({ result: 'always' });
    await mgr.requestApproval({
        agentName: 'Mira', type: 'vault.write', toolName: 'write',
        operationMode: 'create', targetPath: 'Notes/a.md',
    });

    const mode = (operationMode: string) => ({ toolName: 'write', operationMode });
    t.true(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', mode('create')));
    for (const other of ['patch', 'append', 'prepend', 'replace']) {
        t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', mode(other)),
            `reguła z create nie może zatwierdzić ${other}`);
    }
});

test('write without mode is stored as replace and keeps covering only replace', async t => {
    const mgr = makeManager({ result: 'always' });
    await mgr.requestApproval({
        agentName: 'Mira', type: 'vault.write', toolName: 'write', targetPath: 'Notes/a.md',
    });
    t.deepEqual(mgr.getAlwaysApprovedRules('Mira'), [
        'vault.write::<zakres:["write","red","replace"]>::Notes/a.md',
    ]);
    t.true(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', { toolName: 'write', operationMode: 'replace' }));
    t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', { toolName: 'write', operationMode: 'append' }));
});

test('todo rule is scoped to action: create does not approve finish/add/check/uncheck', async t => {
    const mgr = makeManager({ result: 'always' });
    await mgr.requestApproval({
        agentName: 'Mira', type: 'vault.read', toolName: 'todo', operationMode: 'create', targetPath: '',
    });

    const action = (operationMode: string) => ({ toolName: 'todo', operationMode });
    t.true(mgr.isAlwaysApproved('Mira', 'vault.read', '', action('create')));
    for (const other of ['finish', 'add', 'check', 'uncheck']) {
        t.false(mgr.isAlwaysApproved('Mira', 'vault.read', '', action(other)),
            `reguła z todo(create) nie może zatwierdzić todo(${other})`);
    }
});

test('parseApprovalRule splits scoped, JSON-target and legacy keys', t => {
    t.deepEqual(parseApprovalRule('vault.write::<zakres:["write","red","patch"]>::Notes/a.md'), {
        actionType: 'vault.write', toolName: 'write', risk: 'red', mode: 'patch',
        target: 'Notes/a.md', legacy: false,
    });
    t.deepEqual(parseApprovalRule('memory.write::<zakres:["memory_delete","red"]>::[".../brain.md","fakt"]'), {
        actionType: 'memory.write', toolName: 'memory_delete', risk: 'red', mode: null,
        target: '.../brain.md → fakt', legacy: false,
    });
    t.deepEqual(parseApprovalRule('delegate::<zakres:["sub_agent","yellow"]>::["task","sub/w#1-1"]'), {
        actionType: 'delegate', toolName: 'sub_agent', risk: 'yellow', mode: null,
        target: 'task → sub/w#1-1', legacy: false,
    });
    t.deepEqual(parseApprovalRule('vault.write::Notes/a.md'), {
        actionType: 'vault.write', toolName: null, risk: null, mode: null,
        target: 'Notes/a.md', legacy: true,
    });
    t.deepEqual(parseApprovalRule('vault.delete::a<gwiazdka>b.md'), {
        actionType: 'vault.delete', toolName: null, risk: 'red', mode: null,
        target: 'a*b.md', legacy: true,
    });
    t.deepEqual(parseApprovalRule('external.call::srv__tool'), {
        actionType: 'external.call', toolName: null, risk: 'red', mode: null,
        target: 'srv__tool', legacy: true,
    });
    t.is(parseApprovalRule('not-a-rule'), null);
});

test('canApprovalRuleMatch identifies old rules that can no longer match anything', t => {
    t.false(canApprovalRuleMatch('vault.write::a.md'));
    t.false(canApprovalRuleMatch('delegate::<bez-celu>'));
    t.false(canApprovalRuleMatch('memory.write::brain.md'));
    t.false(canApprovalRuleMatch('vault.read::x'));
    t.false(canApprovalRuleMatch('external.call::*'));

    t.true(canApprovalRuleMatch('vault.delete::a.md'));
    t.true(canApprovalRuleMatch('vault.delete::*'), 'stara reguła wieloznaczna nadal może dopasować');
    t.true(canApprovalRuleMatch('web.search::foo'));
    t.true(canApprovalRuleMatch('external.call::srv__tool'));
    t.true(canApprovalRuleMatch('vault.move::["rename","a.md","b.md"]'));
    t.true(canApprovalRuleMatch('vault.write::<zakres:["write","red","patch"]>::a.md'));
});

test('dead legacy rule never matches, even when the caller omits scope', t => {
    const mgr = new ApprovalManager({}, {
        storage: { alwaysApprovedRules: { Mira: ['vault.write::Notes/a.md', 'vault.read::x'] } },
    });
    t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md'));
    t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', { toolName: 'write', operationMode: 'patch' }));
});

test('removeAlwaysApprovedRule deletes the exact stored scoped key', async t => {
    const mgr = makeManager({ result: 'always' });
    await mgr.requestApproval({
        agentName: 'Mira', type: 'vault.write', toolName: 'write',
        operationMode: 'patch', targetPath: 'Notes/a.md',
    });
    const [rule] = mgr.getAlwaysApprovedRules('Mira');
    t.truthy(rule);

    mgr.removeAlwaysApprovedRule('Mira', rule);
    t.deepEqual(mgr.getAlwaysApprovedRules('Mira'), []);
    t.false(mgr.isAlwaysApproved('Mira', 'vault.write', 'Notes/a.md', { toolName: 'write', operationMode: 'patch' }));
});
