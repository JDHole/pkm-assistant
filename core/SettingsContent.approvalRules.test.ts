/**
 * Lista reguł „Zawsze zezwalaj" w Ustawieniach → Bezpieczeństwo.
 *
 * Sprawdza zachowanie widoczne dla użytkownika: czytelny opis zamiast `<zakres:…>`,
 * osobna grupa martwych reguł ze starszej wersji i usuwanie po PEŁNYM zapisanym kluczu.
 */
import test from 'ava';
import { Modal, Setting } from 'obsidian';
import type { App } from 'obsidian';
import { renderNoGoSection } from './SettingsContent.js';
import { setLocale } from './i18n/index.js';

interface CapturedButton {
    text?: string;
    onClick?: () => unknown;
}

interface CapturedRow {
    name: string;
    desc: string;
    heading: boolean;
    buttons: CapturedButton[];
}

function capturingSetting() {
    const rows: CapturedRow[] = [];
    class CapturingSetting extends Setting {
        private row: CapturedRow;

        constructor(containerEl: HTMLElement) {
            super(containerEl);
            this.row = { name: '', desc: '', heading: false, buttons: [] };
            rows.push(this.row);
        }

        override setName(name: string): this {
            this.row.name = name;
            return this;
        }

        override setDesc(desc: string): this {
            this.row.desc = desc;
            return this;
        }

        override setHeading(): this {
            this.row.heading = true;
            return this;
        }

        override addButton(cb: Parameters<Setting['addButton']>[0]): this {
            return super.addButton(button => {
                const captured: CapturedButton = {};
                this.row.buttons.push(captured);
                const setButtonText = button.setButtonText.bind(button);
                button.setButtonText = text => {
                    captured.text = text;
                    return setButtonText(text);
                };
                const onClick = button.onClick.bind(button);
                button.onClick = handler => {
                    captured.onClick = () => handler(undefined as unknown as MouseEvent);
                    return onClick(handler);
                };
                cb(button);
            });
        }
    }
    return { Setting: CapturingSetting, rows };
}

test('approval rules list shows readable active rules and separates dead legacy rules', async t => {
    setLocale('pl');
    const { Setting: CapturingSetting, rows } = capturingSetting();
    const rules = [
        { agentName: 'Mira', rule: 'vault.write::<zakres:["write","red","patch"]>::Notatki/a.md' },
        { agentName: 'Mira', rule: 'memory.write::<zakres:["memory_delete","red"]>::[".pkm-assistant/agents/Mira/memory/brain.md","fakt"]' },
        { agentName: 'Mira', rule: 'vault.write::a.md' },
        { agentName: 'Mira', rule: 'delegate::<bez-celu>' },
    ];
    const removed: Array<{ agentName: string | null; rule: string }> = [];
    let bulkRemoved: Array<{ agentName: string | null; rule: string }> = [];

    renderNoGoSection(new Modal({} as App).contentEl, {
        Setting: CapturingSetting,
        pkm: { no_go_folders: [] },
        save: async () => undefined,
        owner: { app: {} as App, display: () => undefined, _showKeys: {} },
        plugin: {
            manifest: { version: 'test' },
            approvalManager: {
                getAllAlwaysApprovedRules: () => rules,
                removeAlwaysApprovedRule: (agentName: string | null, rule: string) => removed.push({ agentName, rule }),
                removeAlwaysApprovedRules: (items: Array<{ agentName: string | null; rule: string }>) => { bulkRemoved = items; },
                removeFromAlwaysApproved: () => undefined,
            },
        },
        icons: {},
        setSvg: () => undefined,
        setSvgLabel: () => undefined,
        openCostTrackingModal: () => undefined,
        chat: {},
        env: { settings: {} },
    } as never);

    const descriptions = rows.map(row => row.desc);
    t.true(descriptions.includes('write · tryb: patch · ryzyko: czerwony · Notatki/a.md'));
    t.true(descriptions.includes(
        'memory_delete · ryzyko: czerwony · .pkm-assistant/agents/Mira/memory/brain.md → fakt'));
    t.false(descriptions.some(desc => desc.includes('<zakres:')), 'na ekranie nie ma surowego znacznika zakresu');
    t.false(descriptions.some(desc => desc.includes('["')), 'na ekranie nie ma surowego JSON-u');

    const legacyHeading = rows.find(row => row.name === 'Reguły ze starszej wersji');
    t.truthy(legacyHeading);
    t.true(legacyHeading!.heading);
    t.is(legacyHeading!.desc,
        'Te reguły pochodzą ze starszej wersji pluginu i nie są już stosowane. Plugin zapyta ponownie o te akcje.');
    t.true(descriptions.includes('vault.write · a.md'));
    t.true(descriptions.includes('delegate · bez celu'));

    const patchRow = rows.find(row => row.desc.includes('tryb: patch'));
    t.truthy(patchRow?.buttons[0]?.onClick);
    await patchRow!.buttons[0]!.onClick!();
    t.deepEqual(removed, [{ agentName: 'Mira', rule: 'vault.write::<zakres:["write","red","patch"]>::Notatki/a.md' }]);

    const removeInactive = rows.find(row => row.name === 'Usuń nieaktywne');
    t.truthy(removeInactive?.buttons[0]?.onClick);
    await removeInactive!.buttons[0]!.onClick!();
    t.deepEqual(bulkRemoved.map(item => item.rule), ['vault.write::a.md', 'delegate::<bez-celu>']);
});
