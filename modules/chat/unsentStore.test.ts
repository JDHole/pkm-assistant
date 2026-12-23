import test from 'ava';
import { isSameConversation, MAX_UNSENT_AGE_MS, MAX_UNSENT_CHARS, MAX_UNSENT_ENTRIES, readUnsent, removeExpiredUnsent, UNSENT_STORAGE_KEY, writeUnsent } from './unsentStore.js';
import type { UnsentEntry } from './unsentStore.js';

function device() {
    const storage = new Map<string, unknown>();
    let saves = 0;
    return {
        storage, saves: () => saves,
        loadLocalStorage: (key: string) => structuredClone(storage.get(key) ?? null),
        saveLocalStorage: (key: string, value: unknown) => { saves++; if (value === null) storage.delete(key); else storage.set(key, structuredClone(value)); },
    };
}
const entry = (id: string, text: string, more: Partial<UnsentEntry> = {}) =>
    ({ id, text, path: `${id}.md`, epoch: null, agent: 'Mira', files: [], mentions: [], ...more });
const none = new Set<string>();

test('wpis wraca w całości, a zapis bez zmiany nie rusza pamięci', t => {
    const app = device();
    const full = entry('a', 'Pierwsza\n\nDruga', { epoch: 'e', files: ['plan.pdf'], mentions: [{ type: 'note', name: 'Kawa', path: 'Kawa.md', icon: '' }] });
    writeUnsent(app, none, [full], 1000);
    writeUnsent(app, new Set(['a']), [full], 2000);
    t.is(app.saves(), 1);
    t.deepEqual(readUnsent(app, 2000), [{ ...full, at: 1000 }]);
});

test('widok zastępuje tylko swoje wpisy, a pusta pamięć nie zostawia klucza', t => {
    const app = device();
    writeUnsent(app, none, [entry('a', 'moje')], 1);
    writeUnsent(app, none, [entry('b', 'cudze')], 2);
    writeUnsent(app, new Set(['a']), [], 3);
    t.deepEqual(readUnsent(app, 3).map(item => item.text), ['cudze']);
    writeUnsent(app, new Set(['b']), [], 4);
    t.false(app.storage.has(UNSENT_STORAGE_KEY));
});

test('limit wyrzuca najstarsze, a najnowszy zostaje nawet za długi', t => {
    const app = device();
    for (let i = 0; i <= MAX_UNSENT_ENTRIES; i++) writeUnsent(app, none, [entry(`n${i}`, `tekst ${i}`)], i);
    const left = readUnsent(app, 200);
    t.is(left.length, MAX_UNSENT_ENTRIES);
    t.is(left[0].text, 'tekst 1');
    writeUnsent(app, none, [entry('długi', 'x'.repeat(MAX_UNSENT_CHARS + 1))], 300);
    t.deepEqual(readUnsent(app, 300).map(item => item.id), ['długi']);
});

test('stare i uszkodzone wpisy znikają, a odmowa pamięci nie przerywa pracy', t => {
    const app = device();
    writeUnsent(app, none, [entry('a', 'dawny')], 0);
    t.deepEqual(readUnsent(app, MAX_UNSENT_AGE_MS), []);
    app.storage.set(UNSENT_STORAGE_KEY, [null, 'x', { id: 1 }, { ...entry('b', 'dobry'), at: 5, mentions: [{}], files: [7] }]);
    t.deepEqual(readUnsent(app, 6), [{ ...entry('b', 'dobry'), at: 5 }]);
    t.notThrows(() => writeUnsent({ ...app, saveLocalStorage() { throw new Error('quota'); } }, none, [entry('c', 'nowy')], 7));
    t.deepEqual(readUnsent({ loadLocalStorage() { throw new Error('blocked'); } }), []);
});

test('rozmowę poznaje epoka, a ścieżka tylko tam, gdzie epoki brak', t => {
    const saved = entry('a', '', { path: 'stara.md', epoch: 'e1' });
    t.true(isSameConversation(saved, { path: 'nowa.md', epoch: 'e1' }));
    t.false(isSameConversation(saved, { path: 'stara.md', epoch: 'e2' }));
    t.true(isSameConversation(saved, { path: 'stara.md', epoch: null }));
    t.false(isSameConversation(entry('b', '', { path: null }), { path: null, epoch: null }));
});

test('przeterminowany tekst znika z pamięci urządzenia, a nie tylko z widoku; świeży zostaje bez zapisu', t => {
    const app = device();
    writeUnsent(app, none, [entry('a', 'stary')], 0);
    writeUnsent(app, none, [entry('b', 'świeży')], 1000);
    removeExpiredUnsent(app, MAX_UNSENT_AGE_MS + 500);
    t.false(JSON.stringify(app.storage.get(UNSENT_STORAGE_KEY)).includes('stary'));
    t.deepEqual(readUnsent(app, MAX_UNSENT_AGE_MS + 500).map(item => item.text), ['świeży']);
    const saves = app.saves();
    removeExpiredUnsent(app, MAX_UNSENT_AGE_MS + 500);
    t.is(app.saves(), saves);
    removeExpiredUnsent(app, MAX_UNSENT_AGE_MS * 2);
    t.false(app.storage.has(UNSENT_STORAGE_KEY));
});
