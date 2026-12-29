/** `isNoGoFor`: sama strefa No-Go z wyjątkiem `admin_access`, bez pozostałych bramek. */
import test from 'ava';
import { AccessGuard } from './AccessGuard.js';

AccessGuard.setConfigDir('.obsidian');
const FOLDERS = ['Prywatne', 'Żółć'.normalize('NFD'), 'Łąka'.normalize('NFC')];
AccessGuard.setNoGoFolders(FOLDERS);

test('strefa obowiązuje zwykłego i nieznanego agenta, admina nie', t => {
    t.true(AccessGuard.isNoGoFor({}, 'Prywatne/x.md'));
    t.true(AccessGuard.isNoGoFor(null, 'Prywatne/x.md'));
    t.false(AccessGuard.isNoGoFor({ admin_access: true }, 'Prywatne/x.md'));
    t.true(AccessGuard.isNoGoFor({ admin_access: true }, 'Prywatne/x.md', true), 'zakres suba znosi wyjątek');
});

test('poza strefą nic nie jest No-Go, także plik chroniony i nietypowa nazwa', t => {
    for (const path of ['Notatki/x.md', '.pkm-assistant/.env', 'Con.md', 'Rozmowa z Олег.md']) {
        t.false(AccessGuard.isNoGoFor({}, path), path);
    }
});

test('polskie znaki w obu postaciach Unicode, w obie strony', t => {
    for (const form of ['NFC', 'NFD'] as const) {
        t.true(AccessGuard.isNoGoFor({}, 'żółć/x.md'.normalize(form)), form);
        t.true(AccessGuard.isNoGoFor({}, 'ŁĄKA/x.md'.normalize(form)), form);
    }
});

test.serial('treść z nieznanej ścieżki: zatrzymuje ją tylko strefa usera, a przed wczytaniem ustawień każda', t => {
    t.teardown(() => { AccessGuard.setNoGoFolders(FOLDERS); });
    AccessGuard._hasUserNoGo = null;
    t.true(AccessGuard.mayBeNoGoFor({}));
    for (const folders of [[], ['/'], null]) {
        AccessGuard.setNoGoFolders(folders);
        t.false(AccessGuard.mayBeNoGoFor({}), JSON.stringify(folders));
    }
    AccessGuard.setNoGoFolders(['Prywatne']);
    t.true(AccessGuard.mayBeNoGoFor({}));
    t.true(AccessGuard.mayBeNoGoFor(null));
    t.false(AccessGuard.mayBeNoGoFor({ admin_access: true }));
});
