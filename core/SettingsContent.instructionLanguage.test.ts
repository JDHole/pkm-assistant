import test from 'ava';
import { Modal, Setting } from 'obsidian';
import type { App, DropdownComponent } from 'obsidian';
import { renderAdvancedSection } from './SettingsContent.js';
import { getInstructionLocale, setInstructionLanguage, setLocale, tm } from './i18n/index.js';
import { en } from './i18n/en.js';
import { pl } from './i18n/pl.js';

interface CapturedDropdown {
    name: string;
    desc: string;
    options: Array<[string, string]>;
    value?: string;
    change?: (value: string) => unknown;
}

function captureAdvancedDropdowns(pkm: Record<string, unknown>, onSave: () => Promise<void>) {
    const dropdowns = new Map<string, CapturedDropdown>();

    class CapturingSetting extends Setting {
        private current: CapturedDropdown = { name: '', desc: '', options: [] };

        override setName(name: string | DocumentFragment): this {
            this.current.name = String(name);
            return this;
        }

        override setDesc(desc: string | DocumentFragment): this {
            this.current.desc = String(desc);
            return this;
        }

        override addDropdown(cb: (component: DropdownComponent) => unknown): this {
            const entry = this.current;
            dropdowns.set(entry.name, entry);
            const fake = {
                addOption(value: string, display: string) {
                    entry.options.push([value, display]);
                    return fake;
                },
                setValue(value: string) {
                    entry.value = value;
                    return fake;
                },
                onChange(callback: (value: string) => unknown) {
                    entry.change = callback;
                    return fake;
                },
            };
            cb(fake as unknown as DropdownComponent);
            return this;
        }
    }

    renderAdvancedSection(new Modal({} as App).contentEl, {
        Setting: CapturingSetting,
        pkm,
        save: onSave,
        setSvgLabel() {},
        openCostTrackingModal() {},
    } as never);

    return dropdowns;
}

test.serial('Ustawienia → Zaawansowane: lista wyboru języka instrukcji (PL/EN) działa bez restartu', async t => {
    t.teardown(() => {
        setInstructionLanguage('en');
        setLocale('en');
    });

    setLocale('pl');
    setInstructionLanguage('en');

    const pkm: Record<string, unknown> = { instructionLanguage: 'nieznana-wartosc' };
    let saves = 0;
    const plDropdowns = captureAdvancedDropdowns(pkm, async () => { saves++; });
    const rowPl = plDropdowns.get('Język instrukcji');

    t.truthy(rowPl);
    t.is(rowPl?.value, 'en', 'nieznana wartość w ustawieniach prezentuje się jako domyślne en');
    t.deepEqual(rowPl?.options, [
        ['en', 'Angielski (zalecany)'],
        ['interface', 'Język interfejsu'],
    ]);
    t.is(getInstructionLocale(), 'en');
    t.is(tm('mcp.read.desc'), en['mcp.read.desc']);

    await rowPl?.change?.('interface');
    t.is(pkm.instructionLanguage, 'interface');
    t.is(saves, 1);
    t.is(getInstructionLocale(), 'pl');
    t.is(tm('mcp.read.desc'), pl['mcp.read.desc']);

    await rowPl?.change?.('en');
    t.is(pkm.instructionLanguage, 'en');
    t.is(saves, 2);
    t.is(getInstructionLocale(), 'en');
    t.is(tm('mcp.read.desc'), en['mcp.read.desc']);

    setLocale('en');
    const enDropdowns = captureAdvancedDropdowns({ instructionLanguage: 'interface' }, async () => {});
    const rowEn = enDropdowns.get('Instruction language');
    t.truthy(rowEn);
    t.is(rowEn?.value, 'interface');
    t.deepEqual(rowEn?.options, [
        ['en', 'English (recommended)'],
        ['interface', 'Interface language'],
    ]);
});
