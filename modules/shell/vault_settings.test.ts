/**
 * Regression test for POP-UI-03:
 * In Settings -> Vault (`renderVaultSection`), changing a folder's access level (`readwrite` -> `read`)
 * and then editing the folder path in the same row must keep `access: 'read'` both in persisted
 * settings (after save & reload) and in live `AccessGuard`.
 */
import test from 'ava';
import { register } from 'node:module';
import { Setting } from 'obsidian';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));

const { renderVaultSection } = await import('./vault_settings.js');
const { AccessGuard } = await import('../../core/index.js');
const { setLocale } = await import('../../core/i18n/index.js');

type Listener = (event?: unknown) => void;

interface FakeEl {
    tagName: string;
    className: string;
    id: string;
    textContent: string;
    value: string;
    placeholder: string;
    disabled: boolean;
    children: FakeEl[];
    listeners: Record<string, Listener[]>;
    classList: { add: (...names: string[]) => void };
    addClass: (...names: string[]) => FakeEl;
    createDiv: (opts?: { cls?: string; text?: string } | string) => FakeEl;
    createEl: (tag: string, opts?: { cls?: string; text?: string; type?: string; value?: string; attr?: Record<string, unknown> }) => FakeEl;
    createSpan: (opts?: { cls?: string; text?: string }) => FakeEl;
    appendChild: (child: FakeEl) => FakeEl;
    setAttribute: () => void;
    empty: () => void;
    addEventListener: (ev: string, cb: Listener) => void;
    dispatchEvent: (ev: { type: string }) => void;
}

function makeFakeEl(tagName = 'DIV'): FakeEl {
    const el: FakeEl = {
        tagName: tagName.toUpperCase(),
        className: '',
        id: '',
        textContent: '',
        value: '',
        placeholder: '',
        disabled: false,
        children: [],
        listeners: {},
        classList: { add() { /* noop */ } },
        addClass() { return el; },
        createDiv(opts) {
            const d = makeFakeEl('DIV');
            d.className = typeof opts === 'string' ? opts : (opts?.cls || '');
            if (typeof opts === 'object' && opts?.text !== undefined) d.textContent = opts.text;
            el.children.push(d);
            return d;
        },
        createEl(tag, opts) {
            const c = makeFakeEl(tag);
            if (opts?.cls) c.className = opts.cls;
            if (opts?.text !== undefined) c.textContent = opts.text;
            if (opts?.value !== undefined) c.value = opts.value;
            el.children.push(c);
            return c;
        },
        createSpan(opts) {
            return el.createEl('span', opts);
        },
        appendChild(child) {
            el.children.push(child);
            return child;
        },
        setAttribute() { /* noop */ },
        empty() { el.children = []; },
        addEventListener(ev, cb) { (el.listeners[ev] ||= []).push(cb); },
        dispatchEvent(ev) {
            for (const cb of el.listeners[ev.type] || []) cb({ ...ev, target: el });
        },
    };
    return el;
}

function findAll(root: FakeEl, pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl) => {
        if (pred(node)) out.push(node);
        for (const c of node.children) walk(c);
    };
    walk(root);
    return out;
}

async function flushAsync() {
    for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0));
}

test.serial('POP-UI-03: editing path after changing folder access to read preserves read in saved settings and AccessGuard', async t => {
    setLocale('en');
    const globals = globalThis as Record<string, unknown>;
    const origCreateEl = globals.createEl;
    globals.createEl = (tag: string, opts?: { cls?: string; text?: string; type?: string; value?: string; attr?: Record<string, unknown> }) => {
        const el = makeFakeEl(tag);
        if (opts?.cls) el.className = opts.cls;
        if (opts?.value !== undefined) el.value = opts.value;
        return el;
    };
    t.teardown(() => {
        globals.createEl = origCreateEl;
        AccessGuard.setVaultGroups([]);
    });

    let persistedJson = '';
    const pkm = {
        vaultGroups: [
            { name: 'Research', folders: [{ path: 'Notes', access: 'readwrite' }] },
        ],
    };
    AccessGuard.setVaultGroups(pkm.vaultGroups);

    const save = async () => {
        persistedJson = JSON.stringify(pkm.vaultGroups);
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save,
        Setting,
    });

    const row = findAll(container, el => el.className === 'pkm-vault-folder-row')[0];
    if (!row) throw new Error('Folder row not found');

    const pathInput = findAll(row, el => el.tagName === 'INPUT')[0];
    const accessSel = findAll(row, el => el.tagName === 'SELECT')[0];
    if (!pathInput || !accessSel) throw new Error('Row controls not found');

    // Step 1: User changes access from readwrite to read
    accessSel.value = 'read';
    accessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    // Step 2: User edits folder path in the same row without reloading Settings
    pathInput.value = 'Notes/Sensitive';
    pathInput.dispatchEvent({ type: 'change' });
    await flushAsync();

    // Verify persisted settings (read back from serialized storage)
    const reloadedGroups = JSON.parse(persistedJson) as Array<{ name: string; folders: Array<{ path: string; access: string }> }>;
    t.deepEqual(reloadedGroups, [
        { name: 'Research', folders: [{ path: 'Notes/Sensitive', access: 'read' }] },
    ]);

    // Verify live AccessGuard blocks writes into the read-only group folder
    const agent = {
        name: 'Writer',
        admin_access: false,
        permissions: { memory: true, guidance_mode: false },
        focusFolders: [{ group: 'Research' }],
    };
    const writeCheck = AccessGuard.checkAccess(agent, 'Notes/Sensitive/secret.md', 'write');
    t.is(writeCheck.allowed, false);
    const readCheck = AccessGuard.checkAccess(agent, 'Notes/Sensitive/secret.md', 'read');
    t.is(readCheck.allowed, true);
});

test.serial('POP-UI-03: editing path after changing folder access from read to readwrite preserves readwrite', async t => {
    setLocale('en');
    const globals = globalThis as Record<string, unknown>;
    const origCreateEl = globals.createEl;
    globals.createEl = (tag: string, opts?: { cls?: string; value?: string }) => {
        const el = makeFakeEl(tag);
        if (opts?.cls) el.className = opts.cls;
        if (opts?.value !== undefined) el.value = opts.value;
        return el;
    };
    t.teardown(() => {
        globals.createEl = origCreateEl;
        AccessGuard.setVaultGroups([]);
    });

    let persistedJson = '';
    const pkm = {
        vaultGroups: [
            { name: 'Work', folders: [{ path: 'Drafts', access: 'read' }] },
        ],
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { persistedJson = JSON.stringify(pkm.vaultGroups); },
        Setting,
    });

    const row = findAll(container, el => el.className === 'pkm-vault-folder-row')[0];
    const pathInput = findAll(row, el => el.tagName === 'INPUT')[0];
    const accessSel = findAll(row, el => el.tagName === 'SELECT')[0];

    accessSel.value = 'readwrite';
    accessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    pathInput.value = 'Drafts/Active';
    pathInput.dispatchEvent({ type: 'change' });
    await flushAsync();

    const reloadedGroups = JSON.parse(persistedJson) as Array<{ name: string; folders: Array<{ path: string; access: string }> }>;
    t.deepEqual(reloadedGroups, [
        { name: 'Work', folders: [{ path: 'Drafts/Active', access: 'readwrite' }] },
    ]);
});

function createDeferred() {
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function setupCreateEl(t: { teardown: (fn: () => void) => void }) {
    const globals = globalThis as Record<string, unknown>;
    const origCreateEl = globals.createEl;
    globals.createEl = (tag: string, opts?: { cls?: string; value?: string }) => {
        const el = makeFakeEl(tag);
        if (opts?.cls) el.className = opts.cls;
        if (opts?.value !== undefined) el.value = opts.value;
        return el;
    };
    t.teardown(() => {
        globals.createEl = origCreateEl;
        AccessGuard.setVaultGroups([]);
    });
}

test.serial('vault_settings: removing row A then changing row B access to read before save resolves leaves single B read entry', async t => {
    setLocale('en');
    setupCreateEl(t);

    const pkm = {
        vaultGroups: [
            {
                name: 'Docs',
                folders: [
                    { path: 'A', access: 'readwrite' },
                    { path: 'B', access: 'readwrite' },
                ],
            },
        ],
    };

    const pending: Array<ReturnType<typeof createDeferred>> = [];
    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: () => {
            const d = createDeferred();
            pending.push(d);
            return d.promise;
        },
        Setting,
    });

    const rows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(rows.length, 2);
    const removeABtn = findAll(rows[0], el => el.tagName === 'BUTTON' && el.textContent === '✕')[0];
    const accessSelB = findAll(rows[1], el => el.tagName === 'SELECT')[0];

    removeABtn.dispatchEvent({ type: 'click' });
    await flushAsync();
    t.is(pending.length, 1);

    accessSelB.value = 'read';
    accessSelB.dispatchEvent({ type: 'change' });
    await flushAsync();
    t.is(pending.length, 1, 'second save waits in queue until first save settles');

    pending[0].resolve();
    await flushAsync();
    t.is(pending.length, 2);

    pending[1].resolve();
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        { name: 'Docs', folders: [{ path: 'B', access: 'read' }] },
    ]);
    const renderedRows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(renderedRows.length, 1);
    t.is(findAll(renderedRows[0], el => el.tagName === 'INPUT')[0].value, 'B');
    t.is(findAll(renderedRows[0], el => el.tagName === 'SELECT')[0].value, 'read');
});

test.serial('vault_settings: removing row A then changing row B access to read with both saves rejected rolls back both and notifies twice', async t => {
    setLocale('en');
    setupCreateEl(t);

    const pkm = {
        vaultGroups: [
            {
                name: 'Docs',
                folders: [
                    { path: 'A', access: 'readwrite' },
                    { path: 'B', access: 'readwrite' },
                ],
            },
        ],
    };
    AccessGuard.setVaultGroups(pkm.vaultGroups);

    const notices: string[] = [];
    class FakeNotice {
        constructor(message: string) {
            notices.push(message);
        }
    }

    const pending: Array<ReturnType<typeof createDeferred>> = [];
    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: () => {
            const d = createDeferred();
            pending.push(d);
            return d.promise;
        },
        Setting,
        Notice: FakeNotice as unknown as typeof import('obsidian').Notice,
    });

    const rows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    const removeABtn = findAll(rows[0], el => el.tagName === 'BUTTON' && el.textContent === '✕')[0];
    const accessSelB = findAll(rows[1], el => el.tagName === 'SELECT')[0];

    removeABtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    accessSelB.value = 'read';
    accessSelB.dispatchEvent({ type: 'change' });
    await flushAsync();

    pending[0].reject(new Error('save failed 1'));
    await flushAsync();
    t.is(pending.length, 2);

    pending[1].reject(new Error('save failed 2'));
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        {
            name: 'Docs',
            folders: [
                { path: 'A', access: 'readwrite' },
                { path: 'B', access: 'readwrite' },
            ],
        },
    ]);
    t.is(notices.length, 2);
    const renderedRows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(renderedRows.length, 2);
    t.is(findAll(renderedRows[0], el => el.tagName === 'INPUT')[0].value, 'A');
    t.is(findAll(renderedRows[0], el => el.tagName === 'SELECT')[0].value, 'readwrite');
    t.is(findAll(renderedRows[1], el => el.tagName === 'INPUT')[0].value, 'B');
    t.is(findAll(renderedRows[1], el => el.tagName === 'SELECT')[0].value, 'readwrite');
});

test.serial('vault_settings: removing row A then row B before re-render leaves exactly row C', async t => {
    setLocale('en');
    setupCreateEl(t);

    const pkm = {
        vaultGroups: [
            {
                name: 'Docs',
                folders: [
                    { path: 'A', access: 'readwrite' },
                    { path: 'B', access: 'readwrite' },
                    { path: 'C', access: 'read' },
                ],
            },
        ],
    };

    const pending: Array<ReturnType<typeof createDeferred>> = [];
    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: () => {
            const d = createDeferred();
            pending.push(d);
            return d.promise;
        },
        Setting,
    });

    const rows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(rows.length, 3);
    const removeA = findAll(rows[0], el => el.tagName === 'BUTTON' && el.textContent === '✕')[0];
    const removeB = findAll(rows[1], el => el.tagName === 'BUTTON' && el.textContent === '✕')[0];

    removeA.dispatchEvent({ type: 'click' });
    await flushAsync();
    removeB.dispatchEvent({ type: 'click' });
    await flushAsync();

    pending[0].resolve();
    await flushAsync();
    pending[1].resolve();
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        { name: 'Docs', folders: [{ path: 'C', access: 'read' }] },
    ]);
    const renderedRows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(renderedRows.length, 1);
    t.is(findAll(renderedRows[0], el => el.tagName === 'INPUT')[0].value, 'C');
});

test.serial('vault_settings: deleting first group then editing row in second group updates second group and leaves first removed', async t => {
    setLocale('en');
    setupCreateEl(t);

    const pkm = {
        vaultGroups: [
            { name: 'First', folders: [{ path: 'F1', access: 'readwrite' }] },
            { name: 'Second', folders: [{ path: 'S1', access: 'readwrite' }] },
        ],
    };

    const pending: Array<ReturnType<typeof createDeferred>> = [];
    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: () => {
            const d = createDeferred();
            pending.push(d);
            return d.promise;
        },
        Setting,
    });

    const cards = findAll(container, el => el.className === 'pkm-vault-group-card');
    t.is(cards.length, 2);
    const delFirstBtn = findAll(cards[0], el => el.tagName === 'BUTTON' && el.textContent === '🗑')[0];
    const secondAccessSel = findAll(cards[1], el => el.tagName === 'SELECT')[0];
    const secondPathInput = findAll(cards[1], el => el.tagName === 'INPUT' && el.className === 'pkm-vault-folder-input')[0];
    const firstAccessSel = findAll(cards[0], el => el.tagName === 'SELECT')[0];

    delFirstBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    // Editing a row of the already-deleted first group must not save
    firstAccessSel.value = 'read';
    firstAccessSel.dispatchEvent({ type: 'change' });
    await flushAsync();
    t.is(pending.length, 1);

    // Editing row in the second group updates the second group
    secondAccessSel.value = 'read';
    secondAccessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    secondPathInput.value = 'S1/Updated';
    secondPathInput.dispatchEvent({ type: 'change' });
    await flushAsync();

    pending[0].resolve();
    await flushAsync();
    t.is(pending.length, 2);

    pending[1].resolve();
    await flushAsync();
    t.is(pending.length, 3);

    pending[2].resolve();
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        { name: 'Second', folders: [{ path: 'S1/Updated', access: 'read' }] },
    ]);
});

test.serial('vault_settings: clearing folder path saves empty path and AccessGuard fails closed', async t => {
    setLocale('en');
    setupCreateEl(t);

    let persistedJson = '';
    const pkm = {
        vaultGroups: [
            { name: 'Scoped', folders: [{ path: 'Notes', access: 'readwrite' }] },
        ],
    };
    AccessGuard.setVaultGroups(pkm.vaultGroups);

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { persistedJson = JSON.stringify(pkm.vaultGroups); },
        Setting,
    });

    const row = findAll(container, el => el.className === 'pkm-vault-folder-row')[0];
    const pathInput = findAll(row, el => el.tagName === 'INPUT')[0];
    const accessSel = findAll(row, el => el.tagName === 'SELECT')[0];

    accessSel.value = 'read';
    accessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    pathInput.value = '   ';
    pathInput.dispatchEvent({ type: 'change' });
    await flushAsync();

    const reloaded = JSON.parse(persistedJson) as Array<{ name: string; folders: Array<{ path: string; access: string }> }>;
    t.deepEqual(reloaded, [
        { name: 'Scoped', folders: [{ path: '', access: 'read' }] },
    ]);

    const agent = {
        name: 'Reader',
        admin_access: false,
        permissions: { memory: true, guidance_mode: false },
        focusFolders: [{ group: 'Scoped' }],
    };
    t.is(AccessGuard.checkAccess(agent, 'Notes/secret.md', 'read').allowed, false);
    t.is(AccessGuard.checkAccess(agent, 'Notes/secret.md', 'write').allowed, false);
});

test.serial('vault_settings: renaming a group persists new name and keeps folder row edits targeting that group', async t => {
    setLocale('en');
    setupCreateEl(t);

    let persistedJson = '';
    const pkm = {
        vaultGroups: [
            { name: 'OldName', folders: [{ path: 'Projects', access: 'readwrite' }] },
        ],
    };
    AccessGuard.setVaultGroups(pkm.vaultGroups);

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { persistedJson = JSON.stringify(pkm.vaultGroups); },
        Setting,
    });

    const nameInput = findAll(container, el => el.className === 'pkm-vault-group-name')[0];
    const row = findAll(container, el => el.className === 'pkm-vault-folder-row')[0];
    const accessSel = findAll(row, el => el.tagName === 'SELECT')[0];

    nameInput.value = '  RenamedGroup  ';
    nameInput.dispatchEvent({ type: 'change' });
    await flushAsync();

    accessSel.value = 'read';
    accessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    const reloaded = JSON.parse(persistedJson) as Array<{ name: string; folders: Array<{ path: string; access: string }> }>;
    t.deepEqual(reloaded, [
        { name: 'RenamedGroup', folders: [{ path: 'Projects', access: 'read' }] },
    ]);

    const agent = {
        name: 'Member',
        admin_access: false,
        permissions: { memory: true, guidance_mode: false },
        focusFolders: [{ group: 'RenamedGroup' }],
    };
    t.is(AccessGuard.checkAccess(agent, 'Projects/plan.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, 'Projects/plan.md', 'write').allowed, false);
});

test.serial('vault_settings: failed save rolls back pkm.vaultGroups, AccessGuard, DOM and shows one settings.save_failed Notice', async t => {
    setLocale('en');
    setupCreateEl(t);

    const pkm = {
        vaultGroups: [
            { name: 'Research', folders: [{ path: 'Secret', access: 'readwrite' }] },
        ],
    };
    AccessGuard.setVaultGroups(pkm.vaultGroups);

    const notices: string[] = [];
    class FakeNotice {
        constructor(message: string) {
            notices.push(message);
        }
    }

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { throw new Error('EACCES'); },
        Setting,
        Notice: FakeNotice as unknown as typeof import('obsidian').Notice,
    });

    const row = findAll(container, el => el.className === 'pkm-vault-folder-row')[0];
    const accessSel = findAll(row, el => el.tagName === 'SELECT')[0];
    accessSel.value = 'read';
    accessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        { name: 'Research', folders: [{ path: 'Secret', access: 'readwrite' }] },
    ]);

    const agent = {
        name: 'Writer',
        admin_access: false,
        permissions: { memory: true, guidance_mode: false },
        focusFolders: [{ group: 'Research' }],
    };
    t.is(AccessGuard.checkAccess(agent, 'Secret/note.md', 'write').allowed, true);
    t.is(notices.length, 1);
    t.is(
        notices[0],
        'Could not save settings to disk - the change was rolled back. Check that the vault is writable and try again.',
    );

    const rerenderedRow = findAll(container, el => el.className === 'pkm-vault-folder-row')[0];
    t.is(findAll(rerenderedRow, el => el.tagName === 'SELECT')[0].value, 'readwrite');
});

test.serial('vault_settings: overlapping edits when first save rejects rolls back first without silently dropping second', async t => {
    setLocale('en');
    setupCreateEl(t);

    const pkm = {
        vaultGroups: [
            {
                name: 'Docs',
                folders: [
                    { path: 'A', access: 'readwrite' },
                    { path: 'B', access: 'readwrite' },
                ],
            },
        ],
    };
    AccessGuard.setVaultGroups(pkm.vaultGroups);

    const notices: string[] = [];
    class FakeNotice {
        constructor(message: string) {
            notices.push(message);
        }
    }

    const pending: Array<ReturnType<typeof createDeferred>> = [];
    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: () => {
            const d = createDeferred();
            pending.push(d);
            return d.promise;
        },
        Setting,
        Notice: FakeNotice as unknown as typeof import('obsidian').Notice,
    });

    const rows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    const removeABtn = findAll(rows[0], el => el.tagName === 'BUTTON' && el.textContent === '✕')[0];
    const accessSelB = findAll(rows[1], el => el.tagName === 'SELECT')[0];

    removeABtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    accessSelB.value = 'read';
    accessSelB.dispatchEvent({ type: 'change' });
    await flushAsync();

    pending[0].reject(new Error('save failed 1'));
    await flushAsync();
    t.is(pending.length, 2);

    pending[1].resolve();
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        {
            name: 'Docs',
            folders: [
                { path: 'A', access: 'readwrite' },
                { path: 'B', access: 'read' },
            ],
        },
    ]);
    t.is(notices.length, 1);

    const agent = {
        name: 'Writer',
        admin_access: false,
        permissions: { memory: true, guidance_mode: false },
        focusFolders: [{ group: 'Docs' }],
    };
    t.is(AccessGuard.checkAccess(agent, 'A/file.md', 'write').allowed, true);
    t.is(AccessGuard.checkAccess(agent, 'B/file.md', 'write').allowed, false);

    const renderedRows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(renderedRows.length, 2);
    t.is(findAll(renderedRows[0], el => el.tagName === 'SELECT')[0].value, 'readwrite');
    t.is(findAll(renderedRows[1], el => el.tagName === 'SELECT')[0].value, 'read');
});

test.serial('vault_settings: double-clicking add folder button without awaiting adds only one row', async t => {
    setLocale('en');
    setupCreateEl(t);

    const pkm = {
        vaultGroups: [
            { name: 'Docs', folders: [] as Array<{ path: string; access: string }> },
        ],
    };

    const pending: Array<ReturnType<typeof createDeferred>> = [];
    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: () => {
            const d = createDeferred();
            pending.push(d);
            return d.promise;
        },
        Setting,
    });

    const addRow = findAll(container, el => el.className === 'pkm-vault-folder-add-row')[0];
    const newPath = findAll(addRow, el => el.tagName === 'INPUT')[0];
    const addFolderBtn = findAll(addRow, el => el.tagName === 'BUTTON')[0];

    newPath.value = 'NewDir';
    addFolderBtn.dispatchEvent({ type: 'click' });
    addFolderBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.is(pending.length, 1);
    pending[0].resolve();
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        { name: 'Docs', folders: [{ path: 'NewDir', access: 'readwrite' }] },
    ]);
    t.is(findAll(container, el => el.className === 'pkm-vault-folder-row').length, 1);
});

test.serial('vault_settings: adding folder matching existing entry after trim and trailing-slash normalization is ignored', async t => {
    setLocale('en');
    setupCreateEl(t);

    let saveCalls = 0;
    const pkm = {
        vaultGroups: [
            { name: 'Docs', folders: [{ path: 'Notes', access: 'read' }] },
        ],
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { saveCalls++; },
        Setting,
    });

    const addRow = findAll(container, el => el.className === 'pkm-vault-folder-add-row')[0];
    const newPath = findAll(addRow, el => el.tagName === 'INPUT')[0];
    const addFolderBtn = findAll(addRow, el => el.tagName === 'BUTTON')[0];

    newPath.value = '  Notes///  ';
    addFolderBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.is(saveCalls, 0);
    t.deepEqual(pkm.vaultGroups, [
        { name: 'Docs', folders: [{ path: 'Notes', access: 'read' }] },
    ]);
});

test.serial('vault_settings: duplicate legacy string entries are normalized in memory without saving and editing second row updates second entry', async t => {
    setLocale('en');
    setupCreateEl(t);

    let saveCalls = 0;
    const pkm = {
        vaultGroups: [
            { name: 'Legacy', folders: ['Notes', 'Notes'] as Array<string | { path: string; access: string }> },
        ],
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { saveCalls++; },
        Setting,
    });

    t.is(saveCalls, 0);
    t.deepEqual(pkm.vaultGroups, [
        {
            name: 'Legacy',
            folders: [
                { path: 'Notes', access: 'readwrite' },
                { path: 'Notes', access: 'readwrite' },
            ],
        },
    ]);

    const rows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(rows.length, 2);
    const secondAccessSel = findAll(rows[1], el => el.tagName === 'SELECT')[0];
    secondAccessSel.value = 'read';
    secondAccessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    t.is(saveCalls, 1);
    t.deepEqual(pkm.vaultGroups, [
        {
            name: 'Legacy',
            folders: [
                { path: 'Notes', access: 'readwrite' },
                { path: 'Notes', access: 'read' },
            ],
        },
    ]);
});

test.serial('vault_settings: POP-CORE-03 appends trailing "/" for known vault folders with dot in last segment', async t => {
    setLocale('en');
    setupCreateEl(t);
    AccessGuard.setVaultGroups([]);

    const pkm = {
        vaultGroups: [
            { name: 'Dots', folders: [] as Array<{ path: string; access: string }> },
        ],
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => {},
        Setting,
        plugin: {
            app: {
                vault: {
                    getAllLoadedFiles: () => [
                        { path: '1. Projekty', children: [] },
                        { path: 'Projekt.Alfa', children: [] },
                        { path: 'Notatki/lista.md' },
                    ],
                },
            },
        },
    });

    const addRow = findAll(container, el => el.className === 'pkm-vault-folder-add-row')[0];
    const newPath = findAll(addRow, el => el.tagName === 'INPUT')[0];
    const addFolderBtn = findAll(addRow, el => el.tagName === 'BUTTON')[0];

    newPath.value = 'Projekt.Alfa';
    addFolderBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    newPath.value = 'Notatki/lista.md';
    addFolderBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.deepEqual(pkm.vaultGroups, [
        {
            name: 'Dots',
            folders: [
                { path: 'Projekt.Alfa/', access: 'readwrite' },
                { path: 'Notatki/lista.md', access: 'readwrite' },
            ],
        },
    ]);

    const agent = {
        name: 'Writer',
        admin_access: false,
        permissions: { memory: true, guidance_mode: false },
        focusFolders: [{ group: 'Dots' }],
    };
    t.is(AccessGuard.checkAccess(agent, 'Projekt.Alfa/note.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, 'Notatki/lista.md', 'read').allowed, true);
    t.is(AccessGuard.checkAccess(agent, 'Notatki/lista.mdx', 'read').allowed, false);
});

test.serial('vault_settings: POP-CORE-03 leaves "1. Projekty" and "1. Projekty/Sub" without trailing "/"', async t => {
    setLocale('en');
    setupCreateEl(t);
    AccessGuard.setVaultGroups([]);

    const pkm = {
        vaultGroups: [
            { name: 'Dots', folders: [] as Array<{ path: string; access: string }> },
        ],
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => {},
        Setting,
        plugin: {
            app: {
                vault: {
                    getAllLoadedFiles: () => [
                        { path: '1. Projekty', children: [] },
                        { path: '1. Projekty/Sub', children: [] },
                        { path: 'v2.0', children: [] },
                    ],
                },
            },
        },
    });

    const addRow = findAll(container, el => el.className === 'pkm-vault-folder-add-row')[0];
    const newPath = findAll(addRow, el => el.tagName === 'INPUT')[0];
    const addFolderBtn = findAll(addRow, el => el.tagName === 'BUTTON')[0];

    for (const folder of ['1. Projekty', '1. Projekty/Sub', 'v2.0']) {
        newPath.value = folder;
        addFolderBtn.dispatchEvent({ type: 'click' });
        await flushAsync();
    }

    t.deepEqual(pkm.vaultGroups, [
        {
            name: 'Dots',
            folders: [
                { path: '1. Projekty', access: 'readwrite' },
                { path: '1. Projekty/Sub', access: 'readwrite' },
                { path: 'v2.0/', access: 'readwrite' },
            ],
        },
    ]);
});

test.serial('vault_settings: POP-CORE-03 saveRow updates DOM input value with trailing "/"', async t => {
    setLocale('en');
    setupCreateEl(t);
    AccessGuard.setVaultGroups([]);

    let saveCalls = 0;
    const pkm = {
        vaultGroups: [
            { name: 'Dots', folders: [{ path: 'Projekt.Alfa', access: 'readwrite' }] },
        ],
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { saveCalls++; },
        Setting,
        plugin: {
            app: {
                vault: {
                    getAllLoadedFiles: () => [
                        { path: 'Projekt.Alfa', children: [] },
                        { path: 'v2.0', children: [] },
                    ],
                },
            },
        },
    });

    const row = findAll(container, el => el.className === 'pkm-vault-folder-row')[0];
    const pathInput = findAll(row, el => el.tagName === 'INPUT')[0];
    const accessSel = findAll(row, el => el.tagName === 'SELECT')[0];

    // Zmiana samego poziomu dostępu na zastanym `Projekt.Alfa` dopisuje `/` i aktualizuje DOM.
    accessSel.value = 'read';
    accessSel.dispatchEvent({ type: 'change' });
    await flushAsync();

    t.is(saveCalls, 1);
    t.is(pathInput.value, 'Projekt.Alfa/');
    t.deepEqual(pkm.vaultGroups, [
        { name: 'Dots', folders: [{ path: 'Projekt.Alfa/', access: 'read' }] },
    ]);

    // Edycja ścieżki wiersza na `v2.0` zapisuje `v2.0/` i aktualizuje DOM.
    pathInput.value = 'v2.0';
    pathInput.dispatchEvent({ type: 'change' });
    await flushAsync();

    t.is(saveCalls, 2);
    t.is(pathInput.value, 'v2.0/');
    t.deepEqual(pkm.vaultGroups, [
        { name: 'Dots', folders: [{ path: 'v2.0/', access: 'read' }] },
    ]);
});

test.serial('vault_settings: POP-CORE-03 adding Projekt.Alfa/ replaces legacy Projekt.Alfa while preserving access', async t => {
    setLocale('en');
    setupCreateEl(t);
    AccessGuard.setVaultGroups([]);

    let saveCalls = 0;
    const pkm = {
        vaultGroups: [
            { name: 'Dots', folders: [{ path: 'Projekt.Alfa', access: 'read' }] },
        ],
    };

    const container = makeFakeEl();
    renderVaultSection(container as unknown as HTMLElement, {
        pkm,
        save: async () => { saveCalls++; },
        Setting,
    });

    const addRow = findAll(container, el => el.className === 'pkm-vault-folder-add-row')[0];
    const newPath = findAll(addRow, el => el.tagName === 'INPUT')[0];
    const addFolderBtn = findAll(addRow, el => el.tagName === 'BUTTON')[0];

    newPath.value = 'Projekt.Alfa/';
    addFolderBtn.dispatchEvent({ type: 'click' });
    await flushAsync();

    t.is(saveCalls, 1);
    t.deepEqual(pkm.vaultGroups, [
        { name: 'Dots', folders: [{ path: 'Projekt.Alfa/', access: 'read' }] },
    ]);

    const rows = findAll(container, el => el.className === 'pkm-vault-folder-row');
    t.is(rows.length, 1);
    t.is(findAll(rows[0], el => el.tagName === 'INPUT')[0].value, 'Projekt.Alfa/');
});
