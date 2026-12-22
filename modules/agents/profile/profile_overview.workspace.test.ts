import test from 'ava';
import { register } from 'node:module';
import { AccessGuard } from '../../../core/index.js';
import { setLocale } from '../../../core/i18n/index.js';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export default {}', shortCircuit: true };
    return next(url, context);
}`));
const { workspaceSummary } = await import('./profile_overview.js');

const folder = [{ path: 'Projekty/', access: 'readwrite' as const }];
for (const [name, form, value, sub, everywhere] of [
    ['totalna wolność bez folderów', { admin_access: true, permissions: { guidance_mode: false }, focus_folders: [] }, 'Cały vault', 'przez „Totalną wolność"', true],
    ['cały vault z folderami jako wskazówką', { admin_access: false, permissions: { guidance_mode: true }, focus_folders: folder }, 'Cały vault', null, true],
    ['tylko przypisane', { admin_access: false, permissions: { guidance_mode: false }, focus_folders: folder }, 'Projekty/', null, false],
    ['tylko przypisane, lista pusta', { admin_access: false, permissions: { guidance_mode: false }, focus_folders: [] }, 'Żaden folder', null, false],
] as const) test.serial(`Miejsce pracy w profilu mówi to, co egzekwuje strażnik: ${name}`, t => {
    setLocale('pl');
    t.teardown(() => { setLocale('en'); });
    AccessGuard.setConfigDir('.obsidian');
    const shown = workspaceSummary(form as never);
    t.deepEqual([shown.value, shown.sub], [value, sub]);
    const agent = { ...form, focusFolders: [...form.focus_folders] };
    t.is(AccessGuard.checkAccess(agent, 'Gdzie indziej/notatka.md').allowed, everywhere);
    t.is(AccessGuard.checkAccess(agent, 'Projekty/notatka.md').allowed, everywhere || form.focus_folders.length > 0);
});
