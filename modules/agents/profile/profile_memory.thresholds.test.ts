import test from 'ava';
import { register } from 'node:module';
import { setLocale } from '../../../core/i18n/index.js';
import { buildConsolidationPlan, resolveConsolidationThresholds } from '../../memory/index.js';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const { renderMemoryTab } = await import('./profile_memory.js');

/** Ile streszczeń niższego poziomu silnik potrzebuje, żeby zaplanować wyższe. */
function needed(kind: 'l2' | 'l3', settings: Record<string, unknown>): number {
    const { batchSize } = resolveConsolidationThresholds(null, settings);
    for (let count = 1; count < 50; count++) {
        const plan = buildConsolidationPlan(kind === 'l2' ? { l1Count: count, batchSize } : { l2Count: count, batchSize });
        if (plan.some(step => step.kind.toLowerCase().includes(kind))) return count;
    }
    return 0;
}

const textsOf = (el: Element): string[] => [el.textContent ?? '', ...Array.from(el.children).flatMap(textsOf)];

for (const [name, settings, sessions, size] of [
    ['domyślnie', {}, 'Co 5 sesji', 5],
    ['po zmianie w Ustawieniach', { memoryV3ArchiveBatchSize: 3 }, 'Co 3 sesje', 3],
] as const) test.serial(`progi podsumowań w obu miejscach profilu są progami silnika: ${name}`, async t => {
    setLocale('pl');
    // Treść zakładki powstaje poza drzewem i wchodzi przez `replaceWith`, którego atrapa DOM nie zna.
    const create = globalThis.createDiv, built: HTMLElement[] = [];
    globalThis.createDiv = ((...args: Parameters<typeof createDiv>) => { const el = create(...args); built.push(el); return el; }) as typeof createDiv;
    t.teardown(() => { setLocale('en'); globalThis.createDiv = create; });
    t.deepEqual([needed('l2', settings), needed('l3', settings)], [size, size]);
    const shown = async (tab: 'sessions' | 'summaries') => {
        built.length = 0;
        await renderMemoryTab({
            agent: { name: 'Mira' }, activeMemorySubTab: tab, agentManager: { getAgentMemory: () => ({ listArchiveSessions: async () => [] }) },
            plugin: { settings: { pkmAssistant: settings }, app: { vault: { adapter: { list: async () => ({ files: [], folders: [] }) } } } },
        } as never, document.createElement('div'));
        return built.flatMap(textsOf).join('\n');
    };
    const summaries = await shown('summaries');
    for (const text of [sessions, `Co ${size}×L1`, `Co ${size}×L2`]) t.true(summaries.includes(text), `${text} w: ${summaries}`);
    t.true((await shown('sessions')).includes(`(${size}×L1 → L2, ${size}×L2 → L3)`));
});
