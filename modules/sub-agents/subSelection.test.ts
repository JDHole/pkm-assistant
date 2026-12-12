import test from 'ava';
import { subSelectionFromArgs, SubTaskRegistry, buildStripModel } from './index.js';

test('wybór z argumentów delegacji jest normalizowany', t => {
    t.deepEqual(subSelectionFromArgs({ aspect: 'Lena', reason: '  zna rynek  ' }), { kind: 'model', reason: 'zna rynek' });
    t.deepEqual(subSelectionFromArgs({ aspect: 'Lena', aspect_explicit: true, reason: 'x' }), { kind: 'user' });
    t.deepEqual(subSelectionFromArgs({}), { kind: 'default' });
    t.deepEqual(subSelectionFromArgs({ aspect: 'explorer' }), { kind: 'model', reason: null });
    t.deepEqual(subSelectionFromArgs({ aspect: 'Lena', reason: 'a'.repeat(201) }), { kind: 'model', reason: 'a'.repeat(200) });
    t.deepEqual(subSelectionFromArgs(null), { kind: 'default' });
    t.deepEqual(subSelectionFromArgs(42), { kind: 'default' });
});

test('rejestr i model paska udostępniają wybór', t => {
    const registry = new SubTaskRegistry();
    const task = registry.create({ id: '1', agentName: 'A', selection: { kind: 'model', reason: 'zna rynek' } });
    t.deepEqual(task.selection, { kind: 'model', reason: 'zna rynek' });
    t.deepEqual(buildStripModel({ agentName: 'A', tasks: [task] })[0].runs[0].selection, { kind: 'model', reason: 'zna rynek' });
    t.deepEqual(registry.create({ id: '2' }).selection, { kind: 'default' });
});
