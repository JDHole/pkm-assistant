/**
 * POP-CORE-03: foldery z kropką w nazwie na liście dozwolonych (`focusFolders`, grupy vaulta,
 * `scope.folders` sub-agenta, `filterResults`, `intersectScopeFolders`).
 *
 * Wpisy z jawnym znacznikiem folderu (końcowy `/`, np. `1. Projekty/`) oraz wpisy folderów
 * z kropką w postaci zapisywanej przez UI/użytkownika (np. `1. Projekty`, `v2.0`,
 * `Archiwum.2026/Notatki v1.2`) muszą dopuszczać pliki wewnątrz folderu, nie wpuszczając
 * sąsiadów o wspólnym prefiksie (`1. Projekty2/x.md`, `1. Projektyx.md`) ani nie poszerzając
 * dopasowania pojedynczych plików (`Notatki/lista.md`).
 */
import test from 'ava';
import { AccessGuard } from './AccessGuard.js';
import type { GuardedAgent } from './AccessGuard.js';
import { PermissionSystem } from './PermissionSystem.js';

test.beforeEach(() => {
    AccessGuard.setConfigDir('.obsidian');
    AccessGuard.setNoGoFolders([]);
    AccessGuard.setVaultGroups([]);
});

test.after(() => {
    AccessGuard.setVaultGroups([]);
});

test('POP-CORE-03: wpis z końcowym "/" (1. Projekty/) dopuszcza pliki w środku i blokuje sąsiadów', t => {
    const agent: GuardedAgent = {
        name: 'Tester',
        permissions: { guidance_mode: false },
        focusFolders: [{ path: '1. Projekty/', access: 'readwrite' }],
    };

    t.is(AccessGuard._matchesEntry('1. Projekty/notatka.md', '1. Projekty/'), true);
    t.is(AccessGuard._matchesEntry('1. Projekty/sub/x.md', '1. Projekty/'), true);
    t.is(AccessGuard._matchesEntry('1. Projekty2/x.md', '1. Projekty/'), false);
    t.is(AccessGuard._matchesEntry('1. Projektyx.md', '1. Projekty/'), false);

    t.is(AccessGuard.checkAccess(agent, '1. Projekty/notatka.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty/sub/x.md', 'write').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty2/x.md', 'read').allowed, false);
    t.is(AccessGuard.checkAccess(agent, '1. Projektyx.md', 'read').allowed, false);
});

test('POP-CORE-03: numeracja typu "1. Projekty" / "01. Inbox" (bez końcowego "/") dopuszcza pliki w folderze z kropką', t => {
    const uiFolders = ['1. Projekty', '01. Inbox', 'Archiwum.2026/1. Notatki'];
    const agent: GuardedAgent = {
        name: 'Tester',
        permissions: { guidance_mode: false },
        focusFolders: uiFolders.map(path => ({ path, access: 'readwrite' })),
    };

    t.is(AccessGuard._matchesEntry('1. Projekty/notatka.md', '1. Projekty'), true);
    t.is(AccessGuard._matchesEntry('1. Projekty/sub/x.md', '1. Projekty'), true);
    t.is(AccessGuard._matchesEntry('01. Inbox/spec.md', '01. Inbox'), true);
    t.is(AccessGuard._matchesEntry('Archiwum.2026/1. Notatki/plan.md', 'Archiwum.2026/1. Notatki'), true);

    t.is(AccessGuard._matchesEntry('1. Projekty2/x.md', '1. Projekty'), false);
    t.is(AccessGuard._matchesEntry('1. Projektyx.md', '1. Projekty'), false);
    t.is(AccessGuard._matchesEntry('01. Inbox2/spec.md', '01. Inbox'), false);

    t.is(AccessGuard.checkAccess(agent, '1. Projekty/notatka.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty/sub/x.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '01. Inbox/spec.md', 'write').allowed, true);
    t.is(AccessGuard.checkAccess(agent, 'Archiwum.2026/1. Notatki/plan.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty2/x.md', 'read').allowed, false);
    t.is(AccessGuard.checkAccess(agent, '1. Projektyx.md', 'read').allowed, false);
});

test.serial('POP-CORE-03: grupa vaulta z folderem z kropką w focusFolders dopuszcza pliki w środku', t => {
    AccessGuard.setVaultGroups([
        {
            name: 'Praca',
            folders: [
                { path: '1. Projekty', access: 'read' },
                { path: 'v2.0/', access: 'readwrite' },
            ],
        },
    ]);
    const agent: GuardedAgent = {
        name: 'Tester',
        permissions: { guidance_mode: false },
        focusFolders: [{ group: 'Praca' }],
    };

    t.is(AccessGuard.checkAccess(agent, '1. Projekty/notatka.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty/notatka.md', 'write').allowed, false);
    t.is(AccessGuard.checkAccess(agent, 'v2.0/doc.md', 'write').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty2/x.md', 'read').allowed, false);
});

test('POP-CORE-03: wpis pojedynczego pliku (Notatki/lista.md) pozostaje dokładny', t => {
    const agent: GuardedAgent = {
        name: 'Tester',
        permissions: { guidance_mode: false },
        focusFolders: ['Notatki/lista.md', '1. Projekty/1. Spotkanie.md'],
    };

    t.is(AccessGuard._matchesEntry('Notatki/lista.md', 'Notatki/lista.md'), true);
    t.is(AccessGuard._matchesEntry('Notatki/lista.mdx', 'Notatki/lista.md'), false);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md.bak', 'Notatki/lista.md'), false);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md/x.md', 'Notatki/lista.md'), false);
    t.is(AccessGuard._matchesEntry('Notatki/inna.md', 'Notatki/lista.md'), false);

    t.is(AccessGuard.checkAccess(agent, 'Notatki/lista.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, 'Notatki/lista.mdx', 'read').allowed, false);
    t.is(AccessGuard.checkAccess(agent, 'Notatki/lista.md.bak', 'read').allowed, false);
    t.is(AccessGuard.checkAccess(agent, 'Notatki/inna.md', 'read').allowed, false);

    t.is(AccessGuard.checkAccess(agent, '1. Projekty/1. Spotkanie.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty/1. Spotkanie.mdx', 'read').allowed, false);
    t.is(AccessGuard.checkAccess(agent, '1. Projekty/1. Spotkanie.md/x.md', 'read').allowed, false);
});

test('POP-CORE-03: zakres pod-agenta (scopeFolders i intersectScopeFolders) dla folderu z kropką', t => {
    const parentWide: GuardedAgent = {
        name: 'Klara',
        permissions: { guidance_mode: true },
    };

    for (const scopeFolders of [['1. Projekty/'], ['1. Projekty'], ['v2.0/'], ['Archiwum.2026/Notatki v1.2/']]) {
        const folder = scopeFolders[0].replace(/\/+$/, '');
        t.is(AccessGuard.checkAccess(parentWide, `${folder}/notatka.md`, 'read', { scopeFolders }).allowed, true, scopeFolders[0]);
        t.is(AccessGuard.checkAccess(parentWide, `${folder}/sub/x.md`, 'read', { scopeFolders }).allowed, true, scopeFolders[0]);
        t.is(AccessGuard.checkAccess(parentWide, `${folder}2/x.md`, 'read', { scopeFolders }).allowed, false, scopeFolders[0]);
        t.is(AccessGuard.checkAccess(parentWide, `${folder}x.md`, 'read', { scopeFolders }).allowed, false, scopeFolders[0]);
    }

    t.deepEqual(
        AccessGuard.intersectScopeFolders(['1. Projekty/'], ['1. Projekty/Sub']),
        ['1. Projekty/Sub'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['1. Projekty'], ['1. Projekty/**']),
        ['1. Projekty/**'],
    );

    const preservedExplicit = AccessGuard.intersectScopeFolders(['Projekt.Alfa/'], null);
    t.is(AccessGuard.checkAccess(parentWide, 'Projekt.Alfa/a.md', 'read', { scopeFolders: preservedExplicit }).allowed, true);
    t.is(AccessGuard.checkAccess(parentWide, 'Projekt.Alfa2/a.md', 'read', { scopeFolders: preservedExplicit }).allowed, false);
});

test('POP-CORE-03: filterResults przepuszcza pliki w folderze z kropką i wycina sąsiadów oraz niepasujące pliki', t => {
    const hits = [
        { path: '1. Projekty/notatka.md' },
        { path: '1. Projekty/sub/x.md' },
        { path: '1. Projekty2/x.md' },
        { path: '1. Projektyx.md' },
        { path: 'v2.0/spec.md' },
        { path: 'Notatki/lista.md' },
        { path: 'Notatki/lista.mdx' },
        { path: 'Notatki/lista.md.bak' },
        { path: 'Notatki/inna.md' },
    ];

    const agentTrailing: GuardedAgent = {
        name: 'Tester',
        permissions: { guidance_mode: false },
        focusFolders: ['1. Projekty/', 'Notatki/lista.md'],
    };
    t.deepEqual(
        AccessGuard.filterResults(agentTrailing, hits).map(r => r.path),
        ['1. Projekty/notatka.md', '1. Projekty/sub/x.md', 'Notatki/lista.md'],
    );

    const agentUi: GuardedAgent = {
        name: 'Tester',
        permissions: { guidance_mode: false },
        focusFolders: ['1. Projekty', 'v2.0/', 'Notatki/lista.md'],
    };
    t.deepEqual(
        AccessGuard.filterResults(agentUi, hits).map(r => r.path),
        ['1. Projekty/notatka.md', '1. Projekty/sub/x.md', 'v2.0/spec.md', 'Notatki/lista.md'],
    );

    const parentWide: GuardedAgent = {
        name: 'Klara',
        permissions: { guidance_mode: true },
    };
    t.deepEqual(
        AccessGuard.filterResults(parentWide, hits, undefined, { scopeFolders: ['1. Projekty'] }).map(r => r.path),
        ['1. Projekty/notatka.md', '1. Projekty/sub/x.md'],
    );
});

test('POP-CORE-03: kontrprzykłady reguły 1-4 (cyfry, wersje, sufiksy, kropka na początku, spacja po kropce)', t => {
    // Reguła 4: cyfry, wersje, sufiksy i puste po kropce są plikami bez końcowego `/`.
    t.is(AccessGuard._matchesEntry('raport.2024/tajne.md', 'raport.2024'), false);
    t.is(AccessGuard._matchesEntry('raport.2024', 'raport.2024'), true);
    t.is(AccessGuard._matchesEntry('a.1/x.md', 'a.1'), false);
    t.is(AccessGuard._matchesEntry('a.1', 'a.1'), true);
    t.is(AccessGuard._matchesEntry('plik.001/x.md', 'plik.001'), false);
    t.is(AccessGuard._matchesEntry('plik.1_bak/x.md', 'plik.1_bak'), false);
    t.is(AccessGuard._matchesEntry('plik.1_md/x.md', 'plik.1_md'), false);
    t.is(AccessGuard._matchesEntry('raport.2024-12-14/x.md', 'raport.2024-12-14'), false);
    t.is(AccessGuard._matchesEntry('x.2-final/x.md', 'x.2-final'), false);
    t.is(AccessGuard._matchesEntry('.env.1/x.md', '.env.1'), false);
    t.is(AccessGuard._matchesEntry('..2024/x.md', '..2024'), false);
    t.is(AccessGuard._matchesEntry('notatka./x.md', 'notatka.'), false);
    t.is(AccessGuard._matchesEntry('notatka.', 'notatka.'), true);
    t.is(AccessGuard._matchesEntry('v2.0/spec.md', 'v2.0'), false);
    t.is(AccessGuard._matchesEntry('v2.0', 'v2.0'), true);
    t.is(AccessGuard._matchesEntry('Archiwum.2026/Notatki v1.2/plan.md', 'Archiwum.2026/Notatki v1.2'), false);
    t.is(AccessGuard._matchesEntry('Projekt.Alfa/x.md', 'Projekt.Alfa'), false);
    t.is(AccessGuard._matchesEntry('plik.7z/x.md', 'plik.7z'), false);
    t.is(AccessGuard._matchesEntry('.env/x.md', '.env'), false);
    t.is(AccessGuard._matchesEntry('.2024/x.md', '.2024'), false);
    t.is(AccessGuard._matchesEntry('.tajne. kopia/x.md', '.tajne. kopia'), false);
    t.is(AccessGuard._matchesEntry('x.2-final.md/x.md', 'x.2-final.md'), false);
    t.is(AccessGuard._matchesEntry('notatka. kopia.md/x.md', 'notatka. kopia.md'), false);

    // Reguła 3: bezpośrednio po ostatniej kropce stoi biały znak i co najmniej jeden znak niebiały,
    // a segment nie zaczyna się od kropki.
    t.is(AccessGuard._matchesEntry('notatka. kopia/x.md', 'notatka. kopia'), true);
    t.is(AccessGuard._matchesEntry('01. Inbox/x.md', '01. Inbox'), true);

    // Reguła 1: jawny końcowy `/` lub `\` jest zawsze folderem.
    t.is(AccessGuard._matchesEntry('v2.0/spec.md', 'v2.0/'), true);
    t.is(AccessGuard._matchesEntry('Projekt.Alfa/x.md', 'Projekt.Alfa/'), true);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md/x.md', 'Notatki/lista.md/'), true);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md/x.md', 'Notatki/lista.md\\'), true);
});

test('POP-CORE-03: białe znaki w _normalizeEntryPattern i rozpoznaniu folderu są spójne', t => {
    t.is(AccessGuard._matchesEntry('Notatki/lista.md   /x.md', 'Notatki/lista.md   '), false);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md', 'Notatki/lista.md   '), true);
    // `Notatki/lista.md/   ` po przycięciu zachowuje się identycznie jak `Notatki/lista.md/`
    t.is(AccessGuard._matchesEntry('Notatki/lista.md/x.md', 'Notatki/lista.md/   '), true);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md/   /x.md', 'Notatki/lista.md/   '), true);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md/   /x.md', 'Notatki/lista.md/'), true);
    t.is(AccessGuard._matchesEntry('Notatki/lista.md2/x.md', 'Notatki/lista.md/   '), false);

    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/   '], ['Projekt.Alfa/a.md']),
        ['Projekt.Alfa/a.md'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/   '], null),
        ['Projekt.Alfa/'],
    );
});

test('POP-CORE-03: intersectScopeFolders dla wpisów z kropką, z "/" i bez, oraz z globami', t => {
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Raporty/*'], ['Raporty/raport.2024']),
        ['Raporty/raport.2024'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Raporty/*'], ['Raporty/a.1']),
        ['Raporty/a.1'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/'], ['Projekt.Alfa']),
        ['Projekt.Alfa'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa'], ['Projekt.Alfa/']),
        ['Projekt.Alfa'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Notatki/lista.md/'], ['Notatki/lista.md']),
        ['Notatki/lista.md'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/'], ['Projekt.Alfa/Sub.Beta/']),
        ['Projekt.Alfa/Sub.Beta/'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/'], ['Projekt.Alfa/**']),
        ['Projekt.Alfa/**'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/**'], ['Projekt.Alfa/']),
        ['Projekt.Alfa/**'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/'], ['Projekt.Alfa/*']),
        ['Projekt.Alfa/*'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/*'], ['Projekt.Alfa/Sub.Alfa/']),
        [],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa/'], ['**']),
        ['Projekt.Alfa/'],
    );
    t.deepEqual(
        AccessGuard.intersectScopeFolders(['Projekt.Alfa\\'], ['Projekt.Alfa/a.md']),
        ['Projekt.Alfa/a.md'],
    );
});

test('POP-CORE-03: macierz niezmiennika zawierania intersectScopeFolders (gotcha 10)', t => {
    const patterns = [
        '1. Projekty',
        '1. Projekty/',
        '1. Projekty/*',
        '1. Projekty/**',
        '1. Projekty/Sub.Alfa',
        '1. Projekty/Sub.Alfa/',
        '1. Projekty/1. Spotkanie.md',
        'Projekt.Alfa',
        'Projekt.Alfa/',
        'Projekt.Alfa\\',
        'Projekt.Alfa/*',
        'Projekt.Alfa/**',
        'Projekt.Alfa/a.md',
        'Projekt.Alfa/Sub.Beta/',
        'Projekt.Alfa/   ',
        'Raporty/*',
        'Raporty/raport.2024',
        'Raporty/a.1',
        'Notatki/lista.md',
        'Notatki/lista.md/',
        'Notatki/lista.md   ',
        'v2.0',
        'v2.0/',
        '.env',
        '.env.1',
        'notatka. kopia',
        '**',
    ];
    const probes = [
        '1. Projekty',
        '1. Projekty/a.md',
        '1. Projekty/Sub.Alfa',
        '1. Projekty/Sub.Alfa/a.md',
        '1. Projekty/1. Spotkanie.md',
        '1. Projekty2/a.md',
        'Projekt.Alfa',
        'Projekt.Alfa/a.md',
        'Projekt.Alfa/Sub.Beta/x.md',
        'Projekt.Alfa2/a.md',
        'Raporty/raport.2024',
        'Raporty/raport.2024/x.md',
        'Raporty/a.1',
        'Raporty/a.1/x.md',
        'Notatki/lista.md',
        'Notatki/lista.md/x.md',
        'Notatki/lista.mdx',
        'v2.0',
        'v2.0/spec.md',
        '.env',
        '.env/x',
        '.env.1',
        '.env.1/x.md',
        'notatka. kopia',
        'notatka. kopia/x.md',
        'inne/plik.md',
    ];

    let verifiedPairs = 0;
    let verifiedAllowedHits = 0;
    for (const parent of patterns) {
        for (const child of patterns) {
            const intersected = AccessGuard.intersectScopeFolders([parent], [child]);
            verifiedPairs++;
            for (const probe of probes) {
                const allowedByIntersection = intersected === null
                    ? true
                    : intersected.length > 0 && AccessGuard._isInSubScope(probe, intersected);
                if (allowedByIntersection) {
                    verifiedAllowedHits++;
                    t.is(
                        AccessGuard._isInSubScope(probe, [parent]),
                        true,
                        `naruszenie rodzica: ${parent} ∩ ${child} => ${JSON.stringify(intersected)} przepuściło ${probe}`,
                    );
                    t.is(
                        AccessGuard._isInSubScope(probe, [child]),
                        true,
                        `naruszenie dziecka: ${parent} ∩ ${child} => ${JSON.stringify(intersected)} przepuściło ${probe}`,
                    );
                }
            }
        }
    }
    t.is(verifiedPairs, patterns.length * patterns.length);
    t.is(verifiedAllowedHits > 0, true);
});

test.serial('POP-CORE-03: No-Go, pliki chronione i .pkm-assistant blokują mimo wpisu folderu z kropką', t => {
    AccessGuard.setConfigDir('.obsidian');
    AccessGuard.setNoGoFolders(['1. Tajne', 'Tajne.2024/', 'Sekret.Alfa/']);
    const ps = new PermissionSystem(null as never, {} as never);

    const agent: GuardedAgent = {
        name: 'Tester',
        permissions: { guidance_mode: false },
        focusFolders: [
            '1. Tajne/',
            'Tajne.2024/',
            'Sekret.Alfa/',
            '.env/',
            '.obsidian/',
            '.trash/',
            '.pkm-assistant/',
        ],
    };
    const adminWithScope: GuardedAgent = {
        name: 'Tester',
        admin_access: true,
        permissions: { guidance_mode: true },
    };
    const scopeFolders = [
        '1. Tajne/',
        'Tajne.2024/',
        'Sekret.Alfa/',
        '.env/',
        '.obsidian/',
        '.trash/',
        '.pkm-assistant/',
    ];

    for (const deniedPath of [
        '1. Tajne/a.md',
        'Tajne.2024/a.md',
        'Sekret.Alfa/a.md',
        '.obsidian/workspace.json',
        '.trash/x.md',
        '.pkm-assistant/settings.json',
        '.pkm-assistant/agents/tola/agent.yaml',
    ]) {
        t.is(AccessGuard.checkAccess(agent, deniedPath, 'read').allowed, false, `AccessGuard ${deniedPath}`);
        t.is(
            AccessGuard.checkAccess(adminWithScope, deniedPath, 'read', { scopeFolders }).allowed,
            false,
            `AccessGuard scoped admin ${deniedPath}`,
        );
        t.is(ps.checkPermission(agent, 'vault.read', deniedPath).allowed, false, `PS ${deniedPath}`);
        t.is(
            ps.checkPermission(adminWithScope, 'vault.read', deniedPath, { scopeFolders }).allowed,
            false,
            `PS scoped admin ${deniedPath}`,
        );
    }

    // isProtectedPath w PermissionSystem blokuje .env i .env/x mimo wpisu .env/ w focusFolders i scopeFolders
    for (const envPath of ['.env', '.env/x']) {
        t.is(ps.checkPermission(agent, 'vault.read', envPath).allowed, false, `PS env ${envPath}`);
        t.is(
            ps.checkPermission(adminWithScope, 'vault.read', envPath, { scopeFolders }).allowed,
            false,
            `PS scoped admin env ${envPath}`,
        );
    }

    // filterResults wycina zablokowane ścieżki mimo wpisu na liście
    const filtered = AccessGuard.filterResults(
        agent,
        [
            { path: '1. Tajne/a.md' },
            { path: 'Tajne.2024/a.md' },
            { path: 'Sekret.Alfa/a.md' },
            { path: '.obsidian/workspace.json' },
            { path: '.trash/x.md' },
            { path: '.pkm-assistant/settings.json' },
            { path: '.pkm-assistant/agents/tola/agent.yaml' },
        ],
        undefined,
        { scopeFolders },
    );
    t.deepEqual(filtered, []);
});
