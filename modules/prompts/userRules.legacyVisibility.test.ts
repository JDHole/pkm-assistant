/**
 * Legacy 2.7.1 text overrides must not come back when they never reached the prompt in 2.7.1:
 * a user-disabled section, the old delegate_guide gate and the extendedPromptRules switch.
 * The table states the old visibility rule and the expected result literally; the engine
 * has to agree with it for the same settings.
 */
import test from 'ava';
import { PromptBuilder } from './PromptBuilder.js';
import { collectUserRules } from './userRules.js';
import type { CollectUserRulesOptions } from './userRules.js';

type SectionRow = {
    kind: 'section';
    name: string;
    key: 'environment' | 'mobile_environment' | 'rules' | 'delegate_guide';
    disabledSections: string[];
    isMobile?: boolean;
    hasTeam?: boolean;
    availableToolNames?: string[];
    expected: boolean;
};

type TreeRow = {
    kind: 'tree';
    name: string;
    id: string;
    customTool?: string;
    disabledSections: string[];
    availableToolNames?: string[];
    hasSkills?: boolean;
    extendedPromptRules?: boolean;
    expected: boolean;
};

type ProfileRow = {
    kind: 'profile';
    name: string;
    disabledSections: string[];
    expected: boolean;
};

type Row = SectionRow | TreeRow | ProfileRow;

const EXTENDED_IDS = new Set(['mem_save', 'mem_read', 'mem_sum', 'mem_delete', 'file_mkdir', 'comms_delegate', 'art_plan_todo', 'kom_send']);

/** Literal 2.7.1 visibility rule for the same settings. */
function oldVisibility(row: Row): boolean {
    if (row.kind === 'profile') return !row.disabledSections.includes('permissions');
    if (row.kind === 'section') {
        if (row.disabledSections.includes(row.key)) return false;
        if (row.key === 'mobile_environment') return row.isMobile === true;
        if (row.key === 'delegate_guide') {
            const toolOn = row.availableToolNames === undefined || row.availableToolNames.includes('delegate');
            return row.hasTeam === true && toolOn;
        }
        return true;
    }
    if (row.disabledSections.includes('decision_tree')) return false;
    if (EXTENDED_IDS.has(row.id) && row.extendedPromptRules !== true) return false;
    if (row.id === 'skille' && row.hasSkills !== true) return false;
    return true;
}

function newVisibility(row: Row): boolean {
    if (row.kind === 'profile') {
        const builder = new PromptBuilder();
        builder.build({ name: 'Ada', agentRules: 'MARKER' }, { disabledPromptSections: row.disabledSections });
        return builder.getPrompt().includes('MARKER');
    }
    if (row.kind === 'section') {
        const options: CollectUserRulesOptions = {
            disabledSections: row.disabledSections,
            isMobile: row.isMobile === true,
            hasTeam: row.hasTeam === true,
            availableToolNames: row.availableToolNames,
        };
        const blocks = collectUserRules({ [row.key]: 'MARKER' }, {}, options);
        return blocks.some(block => block.key === row.key && block.text === 'MARKER');
    }
    const overrides = {
        decisionTreeInstructions: row.id.startsWith('custom_')
            ? { [row.id]: { text: 'MARKER', tool: row.customTool } }
            : { [row.id]: 'MARKER' },
    };
    const options: CollectUserRulesOptions = {
        disabledSections: row.disabledSections,
        availableToolNames: row.availableToolNames,
        hasSkills: row.hasSkills === true,
        extendedPromptRules: row.extendedPromptRules === true,
    };
    const blocks = collectUserRules(overrides, {}, options);
    return blocks.some(block => block.key === row.id && block.text === 'MARKER');
}

const ROWS: Row[] = [
    { kind: 'section', name: 'environment enabled', key: 'environment', disabledSections: [], expected: true },
    { kind: 'section', name: 'environment disabled', key: 'environment', disabledSections: ['environment'], expected: false },
    { kind: 'section', name: 'mobile_environment on phone', key: 'mobile_environment', disabledSections: [], isMobile: true, expected: true },
    { kind: 'section', name: 'mobile_environment on desktop', key: 'mobile_environment', disabledSections: [], isMobile: false, expected: false },
    { kind: 'section', name: 'mobile_environment disabled', key: 'mobile_environment', disabledSections: ['mobile_environment'], isMobile: true, expected: false },
    { kind: 'section', name: 'rules enabled', key: 'rules', disabledSections: [], expected: true },
    { kind: 'section', name: 'rules disabled', key: 'rules', disabledSections: ['rules'], expected: false },
    { kind: 'section', name: 'delegate_guide with team and tool', key: 'delegate_guide', disabledSections: [], hasTeam: true, expected: true },
    { kind: 'section', name: 'delegate_guide without team', key: 'delegate_guide', disabledSections: [], hasTeam: false, expected: false },
    { kind: 'section', name: 'delegate_guide without delegate tool', key: 'delegate_guide', disabledSections: [], hasTeam: true, availableToolNames: ['read'], expected: false },
    { kind: 'section', name: 'delegate_guide disabled by old key', key: 'delegate_guide', disabledSections: ['delegate_guide'], hasTeam: true, expected: false },
    { kind: 'tree', name: 'core tree rule enabled', id: 'deleg_core', disabledSections: [], availableToolNames: ['delegate'], expected: true },
    { kind: 'tree', name: 'tree rule disabled with decision_tree', id: 'deleg_core', disabledSections: ['decision_tree'], availableToolNames: ['delegate'], expected: false },
    { kind: 'tree', name: 'custom rule enabled', id: 'custom_agent', customTool: 'read', disabledSections: [], availableToolNames: ['read'], expected: true },
    { kind: 'tree', name: 'custom rule disabled with decision_tree', id: 'custom_agent', customTool: 'read', disabledSections: ['decision_tree'], availableToolNames: ['read'], expected: false },
    { kind: 'tree', name: 'extended rule needs extendedPromptRules', id: 'mem_save', disabledSections: [], availableToolNames: ['memory_save'], extendedPromptRules: false, expected: false },
    { kind: 'tree', name: 'extended rule with extendedPromptRules', id: 'mem_save', disabledSections: [], availableToolNames: ['memory_save'], extendedPromptRules: true, expected: true },
    { kind: 'tree', name: 'extended rule disabled with decision_tree', id: 'mem_save', disabledSections: ['decision_tree'], availableToolNames: ['memory_save'], extendedPromptRules: true, expected: false },
    { kind: 'tree', name: 'core rule ignores extendedPromptRules', id: 'mem_proactive', disabledSections: [], availableToolNames: ['memory_save'], extendedPromptRules: false, expected: true },
    { kind: 'tree', name: 'skills rule needs skills', id: 'skille', disabledSections: [], hasSkills: false, expected: false },
    { kind: 'profile', name: 'profile rules enabled', disabledSections: [], expected: true },
    { kind: 'profile', name: 'profile rules disabled by permissions', disabledSections: ['permissions'], expected: false },
    { kind: 'profile', name: 'profile rules unaffected by other sections', disabledSections: ['personality'], expected: true },
];

test('legacy text visibility: old 2.7.1 rule and new engine agree with the literal table', t => {
    for (const row of ROWS) {
        t.is(oldVisibility(row), row.expected, `${row.name}: literal old visibility`);
        t.is(newVisibility(row), row.expected, `${row.name}: new engine visibility`);
    }
});

test('disabling the current delegation section also hides the legacy delegate_guide text', t => {
    const blocks = collectUserRules(
        { delegate_guide: 'MARKER' },
        {},
        { disabledSections: ['delegation'], hasTeam: true },
    );
    t.deepEqual(blocks, []);
});
