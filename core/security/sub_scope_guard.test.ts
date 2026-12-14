/**
 * Bariera `scope.folders` sub-agenta.
 *
 * Do tej pory `scope` z SUB_AGENT.yaml był wyłącznie tekstem w prompcie: sub mógł go
 * zignorować i sięgnąć wszędzie tam, gdzie sięgał rodzic. Ten test pilnuje, że foldery
 * są REALNĄ bramką i że jest to KONIUNKCJA — nie zastępuje żadnej reguły rodzica.
 */
import test from 'ava';
import { AccessGuard } from './AccessGuard.js';
import { PermissionSystem } from './PermissionSystem.js';
import { MCPClient } from '../../modules/tools/MCPClient.js';
import type { GuardedAgent, ScopeFolders } from './AccessGuard.js';

/**
 * Trzy typy pomocnicze zamiast dotykania `modules/tools/MCPClient.js` (nie jest jeszcze przepisany na typy):
 * jego JSDoc deklaruje `app` jako `Object` (a te testy świadomie podają `null` — vault nie jest
 * tu w ogóle ruszany), wymaga `toolCall.id` (którego nie podaje ani ten test, ani realni wołacze)
 * i zwraca surowe `Object` (bez pól, których pilnują asercje).
 */
type McpApp = ConstructorParameters<typeof MCPClient>[0];
type ToolCallArg = Parameters<InstanceType<typeof MCPClient>['executeToolCall']>[0];
type ToolCallOutcome = {
    success?: boolean;
    isError?: boolean;
    error?: string;
    results?: Array<{ path: string; excerpt?: string }>;
    count?: number;
};

// Zwykły agent-rodzic z szerokim dostępem do vaulta (guidance = cały zwykły vault).
const parentWide: GuardedAgent = { name: 'Klara', permissions: { guidance_mode: true } };

test('glob treats regex metacharacters in folder names literally', t => {
    t.is(AccessGuard._matchesEntry('ArchiwumX2026/Projekty/a.md', 'Archiwum.2026/Projekty/**'), false);
    t.is(AccessGuard._matchesEntry('Archiwum.2026/Projekty/a.md', 'Archiwum.2026/Projekty/**'), true);
    t.is(AccessGuard._matchesEntry('FolderX/a.md', 'Folder[1]/*'), false);
    t.is(AccessGuard._matchesEntry('Folder[1]/a.md', 'Folder[1]/*'), true);
});

test('scope intersection preserves only provable narrower patterns', t => {
    const cases: Array<[string, string, string[]]> = [
        ['Projekty/**', 'Projekty/Raporty/**', ['Projekty/Raporty/**']],
        ['Projekty/**', 'Projekty/Raporty', ['Projekty/Raporty']],
        ['Projekty/*', 'Projekty/Raport.md', ['Projekty/Raport.md']],
        ['Projekty/*', 'Projekty/**', ['Projekty/*']],
        ['Projekty', 'Projekty/**', ['Projekty/**']],
        ['Projekty', 'Inne/**', []],
        ['Archiwum.2026/Projekty', 'Archiwum.2026/Projekty/**', ['Archiwum.2026/Projekty/**']],
        ['Projekty/**', 'Projekty', ['Projekty/**']],
        ['Projekty/*', 'Projekty/*.md', ['Projekty/*.md']],
        ['Projekty/**/*.md', 'Projekty/Raporty/**/*.md', ['Projekty/Raporty/**/*.md']],
        ['**/*.md', 'Projekty/**/*.md', ['Projekty/**/*.md']],
        ['Projekty/*.md', 'Projekty/*', ['Projekty/*.md']],
        ['Projekty/*.md', 'Projekty/*.txt', []],
        ['Projekty/*.md', 'Projekty/**/*.md', []],
        ['Projekty/*', 'Projekty/*/*', []],
    ];
    const paths = [
        'a.md',
        'Projekty',
        'Projekty/Raporty',
        'Projekty/Raport.md',
        'Projekty/Raport.txt',
        'Projekty/Raporty/a.md',
        'Projekty/Raporty/a.txt',
        'Projekty/Raporty/Q1/a.md',
        'Inne/a.md',
        'Inne/Raporty/a.md',
        'ArchiwumX2026/Projekty/a.md',
        'Archiwum.2026/Projekty/a.md',
    ];
    for (const [parent, child, expected] of cases) {
        const result = AccessGuard.intersectScopeFolders([parent], [child]);
        t.deepEqual(result, expected, `${parent} ∩ ${child}`);
        for (const path of paths) {
            if (result && result.length && AccessGuard._isInSubScope(path, result)) {
                t.is(AccessGuard._isInSubScope(path, [parent]), true, `${parent}: ${path}`);
                t.is(AccessGuard._isInSubScope(path, [child]), true, `${child}: ${path}`);
            }
        }
    }
});

test('K2-01 scoped admin cannot read another agent configuration', t => {
    t.is(AccessGuard.checkAccess({ name: 'Klara', admin_access: true }, '.pkm-assistant/agents/tola/agent.yaml', 'read', { scopeFolders: ['Projekty'] }).allowed, false);
});

test('scoped admin cannot access mailboxes through file paths', t => {
    const admin = { name: 'Klara', admin_access: true };
    const path = '.pkm-assistant/komunikator/tola/inbox/list.md';
    const options = { scopeFolders: ['Projekty'] };
    t.is(AccessGuard.checkAccess(admin, path, 'read', options).allowed, false);
    t.is(AccessGuard.checkAccess(admin, path, 'write', options).allowed, false);
    t.deepEqual(AccessGuard.filterResults(admin, [{ path }], undefined, options), []);
    t.is(AccessGuard.checkAccess(admin, '.pkm-assistant/agents/klara/memory/brain.md', 'read', options).allowed, true);
});

test('K2-04 recursive child cannot widen single-level parent', t => {
    const scope = AccessGuard.intersectScopeFolders(['Projekty/*'], ['Projekty/**']);
    t.is(AccessGuard._isInSubScope('Projekty/a/b.md', scope), false);
});

test('K2-05 mixed-case internal path does not escape permission check', t => {
    t.is(AccessGuard.checkAccess(parentWide, '.PKM-ASSISTANT/agents/tola/agent.yaml').allowed, false);
});

test('K2-06 non-admin cannot write internal configuration', t => {
    t.is(AccessGuard.checkAccess(parentWide, '.pkm-assistant/sub-agents/example.yaml', 'write').allowed, false);
});

test('ordinary agent writes own area and shared artifacts but not internal configuration', t => {
    for (const path of ['.pkm-assistant/agents/klara/memory/note.md', '.pkm-assistant/artifacts/plan.md']) {
        t.is(AccessGuard.checkAccess(parentWide, path, 'write').allowed, true, path);
    }
    for (const path of ['.pkm-assistant/settings.json', '.pkm-assistant/agents/tola/agent.yaml', '.pkm-assistant/skills/a.md', '.pkm-assistant/config.yaml']) {
        t.is(AccessGuard.checkAccess(parentWide, path, 'write').allowed, false, path);
    }
});

test.before(() => {
    AccessGuard.setNoGoFolders(['_Sekrety']);
    AccessGuard.setVaultGroups([]);
});

// ─── AccessGuard.checkAccess ────────────────────────────────────────────────

test('scope suba przepuszcza ścieżkę wewnątrz folderu (rodzic też pozwala)', t => {
    const res = AccessGuard.checkAccess(parentWide, 'Projekty/x.md', 'read', { scopeFolders: ['Projekty'] });
    t.true(res.allowed);
});

test('scope suba ODRZUCA ścieżkę poza folderem, mimo że rodzic pozwala', t => {
    const bezScope = AccessGuard.checkAccess(parentWide, 'Inne/y.md', 'read');
    t.true(bezScope.allowed, 'rodzic sam z siebie by przepuścił');

    const res = AccessGuard.checkAccess(parentWide, 'Inne/y.md', 'read', { scopeFolders: ['Projekty'] });
    t.false(res.allowed);
    t.true(res.reason.includes('Inne/y.md'));
    t.true(res.reason.includes('Projekty'), 'komunikat mówi, gdzie subowi WOLNO');
});

test('scope suba nie obejmuje .pkm-assistant/** — tam rządzą reguły rodzica', t => {
    // Własny folder agenta: dozwolony przez _checkPkmPath, scope suba tego nie zawęża.
    const own = AccessGuard.checkAccess(parentWide, '.pkm-assistant/agents/klara/memory/brain.md', 'read', { scopeFolders: ['Projekty'] });
    t.true(own.allowed);

    // Cudzy folder: dalej blokowany regułą rodzica, nie barierą suba.
    const alien = AccessGuard.checkAccess(parentWide, '.pkm-assistant/agents/tola/memory/brain.md', 'read', { scopeFolders: ['Projekty'] });
    t.false(alien.allowed);
});

test('admin_access rodzica NIE zwalnia suba z jego scope (fail-closed)', t => {
    const admin = { name: 'Root', admin_access: true };

    t.true(AccessGuard.checkAccess(admin, 'Inne/y.md', 'write').allowed, 'admin sam z siebie może wszędzie');

    const res = AccessGuard.checkAccess(admin, 'Inne/y.md', 'write', { scopeFolders: ['Projekty'] });
    t.false(res.allowed, 'sub admina nadal siedzi w swoim kącie');
});

test('No-Go rodzica działa dalej, nawet gdy leży wewnątrz scope suba', t => {
    const res = AccessGuard.checkAccess(parentWide, '_Sekrety/haslo.md', 'read', { scopeFolders: ['_Sekrety'] });
    t.false(res.allowed, 'scope suba nie nadaje uprawnień — tylko zabiera');
});

test('pusta / brakująca lista scope = zero nowych ograniczeń', t => {
    t.true(AccessGuard.checkAccess(parentWide, 'Inne/y.md', 'read', { scopeFolders: [] }).allowed);
    t.true(AccessGuard.checkAccess(parentWide, 'Inne/y.md', 'read', {}).allowed);
    t.true(AccessGuard.checkAccess(parentWide, 'Inne/y.md', 'read').allowed, 'stary callsite bez opts');
});

test('scope suba respektuje węższą whitelistę rodzica (przecięcie, nie suma)', t => {
    const parentNarrow = {
        name: 'Tola',
        permissions: { guidance_mode: false },
        focusFolders: [{ path: 'Projekty/A', access: 'readwrite' }],
    };
    // Sub deklaruje szerzej niż rodzic — rodzic i tak wygrywa.
    const res = AccessGuard.checkAccess(parentNarrow, 'Projekty/B/x.md', 'read', { scopeFolders: ['Projekty'] });
    t.false(res.allowed);
});

// ─── AccessGuard.filterResults (wyniki search/list) ───────────────

const VAULT_HITS = () => [
    { path: 'Projekty/plan.md', excerpt: 'plan projektu' },
    { path: 'Inne/tajne.md', excerpt: 'NIE DLA SUBA' },
    { path: '_Sekrety/haslo.md', excerpt: 'hasło' },
];

test('filterResults tnie wyniki spoza scope suba (koniec przecieku przez search/list)', t => {
    const filtered = AccessGuard.filterResults(parentWide, VAULT_HITS(), undefined, { scopeFolders: ['Projekty'] });
    t.deepEqual(filtered.map(r => r.path), ['Projekty/plan.md']);
    t.false(JSON.stringify(filtered).includes('NIE DLA SUBA'), 'excerpt spoza scope nie wycieka');
});

test('filterResults bez scopeFolders zachowuje się dokładnie jak dotąd', t => {
    // Rodzic w guidance_mode widzi cały zwykły vault; wypada tylko No-Go.
    const stare = AccessGuard.filterResults(parentWide, VAULT_HITS());
    t.deepEqual(stare.map(r => r.path), ['Projekty/plan.md', 'Inne/tajne.md']);

    const puste = AccessGuard.filterResults(parentWide, VAULT_HITS(), undefined, { scopeFolders: [] });
    t.deepEqual(puste.map(r => r.path), stare.map(r => r.path));
});

test('filterResults: scope suba obowiązuje nawet admina (fail-closed jak w checkAccess)', t => {
    const admin = { name: 'Root', admin_access: true };
    t.is(AccessGuard.filterResults(admin, VAULT_HITS()).length, 3, 'admin sam z siebie widzi wszystko');

    const filtered = AccessGuard.filterResults(admin, VAULT_HITS(), undefined, { scopeFolders: ['Projekty'] });
    t.deepEqual(filtered.map(r => r.path), ['Projekty/plan.md']);
});

test('filterResults: .pkm-assistant/** nie podlega scope suba', t => {
    const hits = [
        { path: '.pkm-assistant/agents/klara/memory/brain.md' },
        { path: 'Inne/y.md' },
    ];
    const filtered = AccessGuard.filterResults(parentWide, hits, undefined, { scopeFolders: ['Projekty'] });
    t.deepEqual(filtered.map(r => r.path), ['.pkm-assistant/agents/klara/memory/brain.md']);
});

// ─── PermissionSystem.checkPermission (łańcuch uprawnień) ──────────────────

test('checkPermission przenosi scopeFolders do AccessGuard', t => {
    const ps = new PermissionSystem(null, {});

    const inside = ps.checkPermission(parentWide, 'vault.read', 'Projekty/x.md', { scopeFolders: ['Projekty'] });
    t.true(inside.allowed);

    const outside = ps.checkPermission(parentWide, 'vault.read', 'Inne/y.md', { scopeFolders: ['Projekty'] });
    t.false(outside.allowed);

    const noScope = ps.checkPermission(parentWide, 'vault.read', 'Inne/y.md', {});
    t.true(noScope.allowed, 'bez scope zachowanie bez zmian');
});

test('K2-01 scoped admin nie obchodzi isProtectedPath ani No-Go w PermissionSystem i AccessGuard', t => {
    const ps = new PermissionSystem(null, {});
    const admin: GuardedAgent = { name: 'Klara', admin_access: true };
    const sessionPath = '.pkm-assistant/agents/klara/memory/sessions/active/s1.md';

    t.true(ps.checkPermission(admin, 'vault.read', sessionPath).allowed, 'sam admin czyta sesję');
    t.false(
        ps.checkPermission(admin, 'vault.read', sessionPath, { scopeFolders: ['Projekty'] }).allowed,
        'scoped admin nie obchodzi isProtectedPath dla sesji rodzica',
    );
    t.false(
        ps.checkPermission(admin, 'vault.read', '.env', { scopeFolders: ['**'] }).allowed,
        'scoped admin nie obchodzi isProtectedPath dla .env',
    );
    t.false(
        ps.checkPermission(admin, 'vault.read', '_Sekrety/haslo.md', { scopeFolders: ['_Sekrety'] }).allowed,
        'scoped admin nie obchodzi No-Go',
    );
    t.false(
        AccessGuard.checkAccess(admin, '_Sekrety/haslo.md', 'read', { scopeFolders: ['_Sekrety'] }).allowed,
        'AccessGuard.checkAccess też blokuje No-Go dla scoped admina',
    );
    t.deepEqual(
        AccessGuard.filterResults(
            admin,
            [{ path: '_Sekrety/haslo.md' }, { path: 'Projekty/a.md' }],
            undefined,
            { scopeFolders: ['**'] },
        ).map(item => item.path),
        ['Projekty/a.md'],
        'AccessGuard.filterResults wycina No-Go dla scoped admina',
    );
    t.true(
        ps.checkPermission(admin, 'vault.read', 'Projekty/a.md', { scopeFolders: ['Projekty'] }).allowed,
        'scoped admin nadal czyta zwykły vault wewnątrz scopeFolders',
    );
});

// ─── MCPClient — cały łańcuch od wywołania narzędzia przez suba ────────────

function makeClient(agent: GuardedAgent, executed: Array<Record<string, unknown>>) {
    return new MCPClient(null as unknown as McpApp, {
        agentManager: { getAgent: () => agent, getActiveAgent: () => agent },
        permissionSystem: new PermissionSystem(null, {}),
        approvalManager: { requestApproval: async () => ({ result: 'approve' }) },
    }, {
        // Rejestr-atrapa ma tylko `getTool` — reszty kontraktu ten test nie dotyka.
        getTool: (name: string) => ({
            name,
            description: name,
            execute: async (args: Record<string, unknown>) => { executed.push(args); return { success: true }; },
        }),
    } as unknown as ConstructorParameters<typeof MCPClient>[2]);
}

test('MCPClient: scoped admin nie czyta ani nie pisze cudzej skrzynki', async t => {
    const executed: Array<Record<string, unknown>> = [];
    const admin: GuardedAgent = { name: 'Root', admin_access: true };
    const client = makeClient(admin, executed);
    const mailbox = '.pkm-assistant/komunikator/tola/inbox/list.md';

    const read = await client.executeToolCall(
        { name: 'read', arguments: { path: mailbox } } as unknown as ToolCallArg,
        'Root', { scopeFolders: ['Projekty'] }) as ToolCallOutcome;
    t.true(read.isError);
    t.is(executed.length, 0, 'odczyt skrzynki nie doszedł do narzędzia');

    const write = await client.executeToolCall(
        { name: 'write', arguments: { path: mailbox, content: 'x' } } as unknown as ToolCallArg,
        'Root', { scopeFolders: ['Projekty'] }) as ToolCallOutcome;
    t.true(write.isError);
    t.is(executed.length, 0, 'zapis skrzynki nie doszedł do narzędzia');

    const own = await client.executeToolCall(
        { name: 'read', arguments: { path: '.pkm-assistant/agents/root/memory/brain.md' } } as unknown as ToolCallArg,
        'Root', { scopeFolders: ['Projekty'] }) as ToolCallOutcome;
    t.true(own.success, 'własna pamięć rodzica zostaje dostępna');
    t.is(executed.length, 1);
});

test('MCPClient: sub ze scope czyta w swoim folderze, a poza nim dostaje odmowę', async t => {
    const executed: Array<Record<string, unknown>> = [];
    const client = makeClient(parentWide, executed);

    const ok = await client.executeToolCall(
        { name: 'read', arguments: { path: 'Projekty/x.md' } } as unknown as ToolCallArg,
        'Klara', { scopeFolders: ['Projekty'] }) as ToolCallOutcome;
    t.true(ok.success);
    t.is(executed.length, 1);

    const denied = await client.executeToolCall(
        { name: 'read', arguments: { path: 'Inne/y.md' } } as unknown as ToolCallArg,
        'Klara', { scopeFolders: ['Projekty'] }) as ToolCallOutcome;
    t.true(denied.isError);
    t.true(denied.error!.includes('Inne/y.md'));
    t.is(executed.length, 1, 'narzędzie NIE zostało wykonane');
});

test('MCPClient: post-filtr wyników `search` zna scope suba', async t => {
    const hits = () => [
        { path: 'Projekty/plan.md', excerpt: 'plan' },
        { path: 'Inne/tajne.md', excerpt: 'NIE DLA SUBA' },
    ];
    const client = new MCPClient(null as unknown as McpApp, {
        agentManager: { getAgent: () => parentWide, getActiveAgent: () => parentWide },
        permissionSystem: new PermissionSystem(null, {}),
        approvalManager: { requestApproval: async () => ({ result: 'approve' }) },
    }, {
        getTool: () => ({
            name: 'search',
            description: 'search',
            execute: async () => ({ success: true, scope: 'vault', results: hits(), count: 2 }),
        }),
    } as unknown as ConstructorParameters<typeof MCPClient>[2]);

    const zwezony = await client.executeToolCall(
        { name: 'search', arguments: { query: 'x' } } as unknown as ToolCallArg,
        'Klara', { scopeFolders: ['Projekty'] }) as ToolCallOutcome;
    t.deepEqual(zwezony.results!.map(r => r.path), ['Projekty/plan.md']);
    t.is(zwezony.count, 1, 'licznik idzie za realną listą');
    t.false(JSON.stringify(zwezony).includes('NIE DLA SUBA'));

    const bezScope = await client.executeToolCall(
        { name: 'search', arguments: { query: 'x' } } as unknown as ToolCallArg, 'Klara') as ToolCallOutcome;
    t.is(bezScope.results!.length, 2, 'główny czat widzi tyle co dotąd');
});

test('MCPClient: wstrzykuje _invocationDelegationDepth tylko wewnątrz delegacji', async t => {
    const executed: Array<Record<string, unknown>> = [];
    const client = makeClient(parentWide, executed);

    await client.executeToolCall(
        { name: 'read', arguments: { path: 'A/x.md' } } as unknown as ToolCallArg, 'Klara', { delegationDepth: 2 });
    t.is(executed[0]._invocationDelegationDepth, 2);
    t.is(executed[0]._invocationAgentName, 'Klara', 'tożsamość rodzica bez zmian');

    await client.executeToolCall(
        { name: 'read', arguments: { path: 'A/x.md' } } as unknown as ToolCallArg, 'Klara');
    t.false('_invocationDelegationDepth' in executed[1], 'główny czat bez zbędnego pola');
});

test('MCPClient: model NIE podrobi głębokości — runtime nadpisuje pole w args', async t => {
    const executed: Array<Record<string, unknown>> = [];
    const client = makeClient(parentWide, executed);

    // Model próbuje udawać, że jest na piętrze 0, żeby delegować dalej.
    await client.executeToolCall(
        { name: 'read', arguments: { path: 'A/x.md', _invocationDelegationDepth: 0 } } as unknown as ToolCallArg,
        'Klara',
        { delegationDepth: 1 });

    t.is(executed[0]._invocationDelegationDepth, 1, 'wygrywa wartość od runtime, nie od modelu');
});

// ─── przecięcie zakresów przy delegacji piętro niżej ─────────────

test('intersectScopeFolders: brak zakresu po jednej stronie = zakres drugiej', t => {
    t.deepEqual(AccessGuard.intersectScopeFolders(null, ['Projekty']), ['Projekty']);
    t.deepEqual(AccessGuard.intersectScopeFolders(['Projekty'], null), ['Projekty']);
    t.is(AccessGuard.intersectScopeFolders(null, null), null, 'nikt nie zawęża = zero ograniczeń');
    t.is(AccessGuard.intersectScopeFolders([], []), null);
});

test('intersectScopeFolders: wygrywa WĘŻSZY wpis, niezależnie od strony', t => {
    t.deepEqual(AccessGuard.intersectScopeFolders(['Projekty'], ['Projekty/Alfa']), ['Projekty/Alfa']);
    t.deepEqual(AccessGuard.intersectScopeFolders(['Projekty/Alfa'], ['Projekty']), ['Projekty/Alfa']);
    t.deepEqual(AccessGuard.intersectScopeFolders(['Projekty'], ['Projekty']), ['Projekty']);
});

test('intersectScopeFolders: zakresy rozłączne = pusta lista (wołacz ma odmówić)', t => {
    t.deepEqual(AccessGuard.intersectScopeFolders(['Projekty'], ['Sekrety']), []);
});

test('intersectScopeFolders: wiele wpisów — zostają tylko części wspólne', t => {
    const out = AccessGuard.intersectScopeFolders(
        ['Projekty', 'Notatki'],
        ['Projekty/Alfa', 'Sekrety'],
    );
    t.deepEqual(out, ['Projekty/Alfa']);
});

test('intersectScopeFolders: wpisy obiektowe {path} i końcowy ukośnik znoszone', t => {
    t.deepEqual(
        AccessGuard.intersectScopeFolders([{ path: 'Projekty/' }], ['Projekty/Alfa']),
        ['Projekty/Alfa'],
    );
});

test('intersectScopeFolders: zbija powtórzone i wszystkie końcowe ukośniki', t => {
    const out = AccessGuard.intersectScopeFolders(['Projekty/**'], ['Projekty//']);
    t.deepEqual(out, ['Projekty/**']);
    t.false(AccessGuard._isInSubScope('Projekty', out));
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekty//Raporty///'], ['Projekty/Raporty/**']),
        ['Projekty/Raporty/**'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekty//Raporty/**'], ['Projekty/Raporty///plik.md']),
        ['Projekty/Raporty/plik.md'],
    );
});

test('intersectScopeFolders: wynik jest realną bramką dla _isInSubScope', t => {
    const scope = AccessGuard.intersectScopeFolders(['Publiczne'], null)!;
    t.true(AccessGuard._isInSubScope('Publiczne/plik.md', scope));
    t.false(AccessGuard._isInSubScope('Prywatne/plik.md', scope), 'wnuk nie wychodzi poza kąt dziadka');
});

test('intersectScopeFolders: zdegenerowany wpis zakresu zamyka ([]), brak zakresu zachowuje brak zawężenia', t => {
    const cases: Array<[ScopeFolders | null | undefined, ScopeFolders | null | undefined, ScopeFolders | null]> = [
        [['/'], ['Sekrety'], []],
        [['/'], null, []],
        [['   '], ['Sekrety'], []],
        [['Sekrety'], ['///'], []],
        [null, ['Sekrety'], ['Sekrety']],
        [['Projekty'], null, ['Projekty']],
        [[], [], null],
        [null, null, null],
        [['/'], undefined, []],
        [null, ['   '], []],
        [[{ path: '/' }], ['Sekrety'], []],
        [[' / '], ['Sekrety'], []],
    ];
    for (const [caller, child, expected] of cases) {
        t.deepEqual(
            AccessGuard.intersectScopeFolders(caller, child),
            expected,
            `${JSON.stringify(caller)} ∩ ${JSON.stringify(child)}`,
        );
    }
});

test('_isInSubScope i _matchesEntry: zdegenerowany wpis ("/", "///", "   ") odmawia każdej ścieżki', t => {
    const degeneratePatterns = ['/', '///', '   ', ' / '];
    const paths = ['Sekrety/a.md', 'a.md', '/', '/a.md', '   ', '   /a.md'];
    for (const pattern of degeneratePatterns) {
        for (const path of paths) {
            t.false(
                AccessGuard._matchesEntry(path, pattern),
                `_matchesEntry(${JSON.stringify(path)}, ${JSON.stringify(pattern)})`,
            );
            t.false(
                AccessGuard._isInSubScope(path, [pattern]),
                `_isInSubScope(${JSON.stringify(path)}, [${JSON.stringify(pattern)}])`,
            );
        }
    }
});
