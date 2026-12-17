import test from 'ava';
import { createDeleteTool } from './DeleteTool.js';
import type { DeleteToolArgs } from './DeleteTool.js';

/**
 * Strażnik „nie kasuj folderów" (`isFolderLike`, zdefiniowany w `vault_binary_io.ts` jako
 * `!!abstractFile && Array.isArray(abstractFile.children)`) chroni ZWYKŁĄ ścieżkę Vault API —
 * `DeleteTool.ts:88-94`, PO gałęzi adapterowej admina (linie 72-86, wchodzi tylko gdy
 * `adminAccess && (isHiddenVaultPath(path) || !file)`).
 *
 * `AdminVaultTools.test.ts` ćwiczy tę samą funkcję atrapą, w której `getAbstractFileByPath: () =>
 * null` BEZWARUNKOWO — `file` jest tam ZAWSZE `null`, więc `isFolderLike(file)` nigdy nie
 * dostaje realnego obiektu i kod za nim jest martwy w tamtym teście. Usunięcie CAŁEGO bloku
 * `if (isFolderLike(file)) { throw ... }` przechodziłoby więc cały pakiet
 * `modules/tools/*.test.ts` bez czerwieni, gdyby nie testy niżej.
 *
 * Testy niżej karmią `getAbstractFileByPath` obiektami, które REALNIE różnią się kształtem —
 * plik: brak `children`; folder: `children` to tablica, dokładnie kontrakt `isFolderLike` —
 * i pilnują strony ODMOWY przez SPY na `fileManager.trashFile`/`vault.delete`, nie tylko `success:false`:
 * usunięcie guard-a wywołałoby te metody NA FOLDERZE, a to właśnie ma złapać test.
 */

type DeleteApp = Parameters<ReturnType<typeof createDeleteTool>['execute']>[1];
type DeleteRes = { success?: boolean; error?: string; path?: string; trashedToSystem?: boolean; disposition?: string; note?: string };

/** Atrapa Vault API: `entries` mapuje ścieżkę → kształt zwracany przez `getAbstractFileByPath`. */
function makeApp(entries: Record<string, { children?: unknown[] }>) {
    const trashCalls: Array<{ path: string }> = [];
    const deleteCalls: string[] = [];
    const app: DeleteApp = {
        vault: {
            adapter: {
                trashSystem: async () => true,
                trashLocal: async () => {},
                remove: async () => {},
            },
            getAbstractFileByPath: (path: string) => {
                const entry = entries[path];
                return entry ? { path, name: path.split('/').pop() as string, ...entry } : null;
            },
            delete: async (file) => { deleteCalls.push(file.path); },
        },
        // Ustawienie Obsidiana "Usunięte pliki" respektuje wyłącznie FileManager.trashFile;
        // Vault.trash nie istnieje w atrapie, więc jego użycie wywali test.
        fileManager: {
            trashFile: async (file) => { trashCalls.push({ path: file.path }); },
        },
    };
    return { app, trashCalls, deleteCalls };
}

const run = (app: DeleteApp, args: DeleteToolArgs) =>
    createDeleteTool().execute(args, app, {}) as Promise<DeleteRes>;

test('delete: plik zwykły na normalnej ścieżce Vault API — usuwa (trash domyślnie true)', async t => {
    const { app, trashCalls } = makeApp({ 'Notatki/a.md': {} }); // plik: BEZ `children`
    const res = await run(app, { path: 'Notatki/a.md' });

    t.true(res.success);
    t.is(res.path, 'Notatki/a.md');
    t.is(trashCalls.length, 1, 'app.fileManager.trashFile MUSI zostać wywołane dla zwykłego pliku');
    t.deepEqual(trashCalls[0], { path: 'Notatki/a.md' });
});

test('delete: wynik dla agenta nie twierdzi, że plik trafił do kosza systemowego - zależy od ustawienia Obsidiana', async t => {
    const { app, deleteCalls } = makeApp({ 'Notatki/a.md': {} });
    const res = await run(app, { path: 'Notatki/a.md' });

    t.true(res.success);
    t.is(res.disposition, 'obsidian_setting');
    t.is(res.trashedToSystem, undefined, 'trashedToSystem było fałszem przy ustawieniu "trwale" albo ".trash"');
    t.regex(res.note ?? '', /Deleted files|Usunięte pliki/);
    t.is(deleteCalls.length, 0, 'domyślne usunięcie nie może iść przez Vault.delete (trwałe)');
});

test('delete: trash:false usuwa trwale przez vault.delete i nie dotyka FileManager.trashFile', async t => {
    const { app, trashCalls, deleteCalls } = makeApp({ 'Notatki/a.md': {} });
    const res = await run(app, { path: 'Notatki/a.md', trash: false });

    t.true(res.success);
    t.is(res.disposition, 'permanent');
    t.deepEqual(deleteCalls, ['Notatki/a.md']);
    t.is(trashCalls.length, 0);
});

test('delete: folder (isFolderLike przez children[]) na zwykłej ścieżce Vault API — ODMOWA, trash/delete NIGDY wołane', async t => {
    const { app, trashCalls, deleteCalls } = makeApp({ 'Projekty/Sub': { children: [] } }); // folder: MA `children`
    const res = await run(app, { path: 'Projekty/Sub' });

    t.false(res.success, 'strażnik ma odmówić kasowania folderu przez zwykłe Vault API');
    t.truthy(res.error);
    t.is(trashCalls.length, 0, 'MUTACJA (wycięcie guard-a) wołałaby to — kasowałaby folder');
    t.is(deleteCalls.length, 0);
});

test('delete: folder-like bez rozszerzenia (realny folder, np. "Projekty") — trash:false idzie przez app.vault.delete, guard i tak odmawia', async t => {
    // Realny folder Obsidiana: brak "." w nazwie/ścieżce, brak pola `extension` — dokładnie
    // kształt TFolder. Guard NIE ma prawa polegać na obecności/braku rozszerzenia, tylko na
    // `children` — trash:false ćwiczy DRUGĄ gałąź wykonania (app.vault.delete zamiast trashFile).
    const { app, trashCalls, deleteCalls } = makeApp({ Projekty: { children: [] } });
    const res = await run(app, { path: 'Projekty', trash: false });

    t.false(res.success);
    t.truthy(res.error);
    t.is(trashCalls.length, 0);
    t.is(deleteCalls.length, 0, 'app.vault.delete też nie może dostać folderu — guard blokuje PRZED rozgałęzieniem trash/delete');
});

test('delete: ukryty plik admina (adapter) zachowuje prawdziwe trashedToSystem i nie woła FileManager.trashFile', async t => {
    const { app, trashCalls } = makeApp({});
    const adapterCalls: string[] = [];
    app.vault.adapter.stat = async () => ({ type: 'file' });
    app.vault.adapter.trashSystem = async () => { adapterCalls.push('trashSystem'); return false; };
    app.vault.adapter.trashLocal = async () => { adapterCalls.push('trashLocal'); };
    const agent = { name: 'Nika', admin_access: true };
    const plugin = { agentManager: { getAgent: () => agent, getActiveAgent: () => agent } };
    const res = await createDeleteTool().execute({ path: '.pkm-assistant/x.md', _invocationAgentName: 'Nika' }, app, plugin) as DeleteRes;

    t.true(res.success);
    t.is(res.trashedToSystem, false);
    t.is(res.disposition, 'local_trash');
    t.deepEqual(adapterCalls, ['trashSystem', 'trashLocal']);
    t.is(trashCalls.length, 0);
});
