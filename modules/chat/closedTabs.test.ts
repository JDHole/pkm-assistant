import test from 'ava';
import { forgetClosedTab, isClosedTab, rememberClosedTab } from './closedTabs.js';

function device() {
    const store = new Map<string, unknown>();
    return { store, loadLocalStorage: (key: string) => store.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => { store.set(key, value); } };
}

test('zamkniętą rozmowę poznajemy po epoce, także po zmianie ścieżki, a bez epoki po ścieżce', t => {
    const app = device();
    rememberClosedTab(app, { path: 'a.md', epoch: 'e1' });
    rememberClosedTab(app, { path: 'stara.md', epoch: null });
    t.true(isClosedTab(app, { path: 'inna-nazwa/a.md', epoch: 'e1' }));
    t.true(isClosedTab(app, { path: 'stara.md', epoch: null }));
    t.false(isClosedTab(app, { path: 'b.md', epoch: 'e2' }));
});

test('nowa rozmowa pod zwolnioną nazwą pliku nie jest zamknięta', t => {
    const app = device();
    rememberClosedTab(app, { path: 'a.md', epoch: 'e1' });
    t.false(isClosedTab(app, { path: 'a.md', epoch: 'e2' }));
});

test('ponowne otwarcie i archiwizacja zdejmują znak', t => {
    const app = device();
    rememberClosedTab(app, { path: 'a.md', epoch: 'e1' });
    rememberClosedTab(app, { path: 'b.md', epoch: 'e2' });
    forgetClosedTab(app, { path: 'a.md', epoch: 'e1' });
    t.deepEqual([isClosedTab(app, { path: 'a.md', epoch: 'e1' }), isClosedTab(app, { path: 'b.md', epoch: 'e2' })], [false, true]);
});

test('brak pamięci lokalnej albo zepsuta wartość znaczy: nic nie zamknięto', t => {
    const app = device();
    app.store.set('pkm-assistant.closed-tabs', { path: 'a.md' });
    t.false(isClosedTab(app, { path: 'a.md' }));
    t.false(isClosedTab({}, { path: 'a.md' }));
    t.notThrows(() => rememberClosedTab({ saveLocalStorage() { throw new Error('quota'); } }, { path: 'a.md' }));
});
