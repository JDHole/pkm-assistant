import test from 'ava';
import { setTimeout as sleep } from 'node:timers/promises';
import { FLUSH_DELAY_MS } from './flushDeviceStorage.js';
import { readUnsent, writeUnsent } from './unsentStore.js';

/** Pamięć lokalna hosta: `disk` to stan po nagłym zabiciu, a trafia tam tylko to, co ktoś wypchnął. */
function host(desktop: boolean) {
    let memory: unknown = null, disk: unknown = null, flushes = 0;
    const session = { flushStorageData() { if (this !== session) throw new Error('lost receiver'); flushes++; disk = structuredClone(memory); } };
    const page = window as unknown as { require?: unknown };
    const previous = page.require;
    page.require = desktop ? (id: string) => id === 'electron' ? { remote: { getCurrentWebContents: () => ({ session }) } } : undefined : undefined;
    return {
        app: { loadLocalStorage: () => structuredClone(memory), saveLocalStorage: (_key: string, value: unknown) => { memory = structuredClone(value); } },
        afterKill: () => readUnsent({ loadLocalStorage: () => disk }).map(entry => entry.text),
        flushes: () => flushes, restore: () => { page.require = previous; },
    };
}
const entry = (text: string) => ({ id: 'a', text, path: 'a.md', epoch: null, agent: 'Mira', files: [], mentions: [] });

test.serial('tekst jest na dysku chwilę po napisaniu, a ciągłe pisanie nie wypycha go przy każdej zmianie', async t => {
    const device = host(true);
    t.teardown(device.restore);
    for (let i = 1; i <= 20; i++) {
        writeUnsent(device.app, new Set(['a']), [entry(`Szkic ${i}`)]);
        await sleep(FLUSH_DELAY_MS / 10);
    }
    await sleep(FLUSH_DELAY_MS + 100);
    t.deepEqual(device.afterKill(), ['Szkic 20']);
    t.true(device.flushes() >= 2 && device.flushes() <= 3, `wypchnięć: ${device.flushes()}`);

    writeUnsent(device.app, new Set(['a']), []);
    await sleep(FLUSH_DELAY_MS + 100);
    t.deepEqual(device.afterKill(), [], 'wysłany tekst też znika z dysku, więc po zabiciu nie wraca drugi raz');
});

test.serial('telefon bez Electrona zapisuje jak dotąd', async t => {
    const device = host(false);
    t.teardown(device.restore);
    writeUnsent(device.app, new Set(['a']), [entry('Szkic')]);
    await sleep(FLUSH_DELAY_MS + 50);
    t.deepEqual(readUnsent(device.app).map(item => item.text), ['Szkic']);
});
