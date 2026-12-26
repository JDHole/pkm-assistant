/**
 * userRules.ts - engine for collecting user-authored prompt rules and legacy overrides,
 * plus deterministic English factory-prompt fingerprinting for change detection.
 *
 * Pure module (dependencies: i18n + artifact section registry, zero `obsidian`) so it is
 * directly node-testable.
 */
import { t } from '../../core/i18n/index.js';
import { ARTIFACT_SECTION_NAMES, artifactSection } from '../artifacts/index.js';
import type { ArtifactSectionKey } from '../artifacts/index.js';

export type DecisionTreeOverride =
    | false
    | string
    | { text?: string; group?: string; tool?: string }
    | undefined;

export type DecisionTreeOverrides = Record<string, DecisionTreeOverride>;

export interface UserRuleBlock {
    source: 'agent' | 'global';
    key: string;
    text: string;
}

export interface CollectUserRulesOptions {
    availableToolNames?: string[];
    hasSkills?: boolean;
    isMobile?: boolean;
    hasTeam?: boolean;
    disabledSections?: readonly string[];
    extendedPromptRules?: boolean;
}

/** Legacy section keys that users could override before v2.8. */
const LEGACY_SECTION_KEYS = ['environment', 'mobile_environment', 'delegate_guide', 'rules'] as const;

/**
 * Old 2.7.1 section key -> the section that now occupies its place. Shared by the engine
 * (`collectUserRules`, `PromptBuilder.toggleSection`) and the settings/profile screens, so a
 * section disabled under its old name behaves exactly like the current section.
 */
export const LEGACY_SECTION_NAMES: Readonly<Record<string, string>> = {
    delegate_guide: 'delegation',
};

/** Current section key for a stored key (old names resolve to today's section). */
export function currentSectionKey(key: string): string {
    return LEGACY_SECTION_NAMES[key] ?? key;
}

/** Every stored key naming the same section: current key first, then old names. */
export function sectionAliases(key: string): string[] {
    const canonical = currentSectionKey(key);
    const aliases = [canonical];
    for (const [legacy, current] of Object.entries(LEGACY_SECTION_NAMES)) {
        if (current === canonical && !aliases.includes(legacy)) aliases.push(legacy);
    }
    return aliases;
}

/** First stored key in `disabledSections` that disables the section; `key` itself wins for old keys. */
export function findDisabledSectionKey(key: string, disabledSections?: readonly string[]): string | null {
    if (!disabledSections || disabledSections.length === 0) return null;
    const disabled = new Set(disabledSections);
    const candidates = key === currentSectionKey(key)
        ? sectionAliases(key)
        : [key, ...sectionAliases(key).filter(alias => alias !== key)];
    return candidates.find(candidate => disabled.has(candidate)) ?? null;
}

export function isSectionDisabled(key: string, disabledSections?: readonly string[]): boolean {
    return findDisabledSectionKey(key, disabledSections) !== null;
}

/** Tool / skill / gate metadata for the 18 legacy decision-tree rule IDs. */
const LEGACY_DT_RULE_META: Readonly<Record<string, { tool: string | null; requiresSkills?: boolean; extended?: true }>> = {
    deleg_escalation: { tool: null },
    deleg_core:       { tool: 'delegate' },
    deleg_question:   { tool: 'sub_agent' },
    art_todo_default: { tool: 'todo' },
    art_hierarchy:    { tool: 'artifact_create' },
    art_existing:     { tool: 'artifact_update' },
    mem_proactive:    { tool: 'memory_save' },
    mem_dedup:        { tool: 'memory_save' },
    skille:           { tool: null, requiresSkills: true },
    kom_inbox:        { tool: 'kom_read' },
    mem_save:         { tool: 'memory_save', extended: true },
    mem_read:         { tool: 'read', extended: true },
    mem_sum:          { tool: 'read', extended: true },
    mem_delete:       { tool: 'memory_delete', extended: true },
    file_mkdir:       { tool: 'create_folder', extended: true },
    comms_delegate:   { tool: 'agent_delegate', extended: true },
    art_plan_todo:    { tool: 'artifact_create', extended: true },
    kom_send:         { tool: 'kom_send', extended: true },
};

/**
 * Fill artifact section placeholders (`{{user_notes}}`, `{{steps}}`, `{{goal}}`, ...)
 * with the actual section headings from `modules/artifacts` in the vault/UI language.
 * Unknown placeholders pass through untouched.
 */
export function fillSectionNames(text: string, locale: string): string {
    if (!text.includes('{{')) return text;
    return text.replace(/\{\{([a-z_]+)\}\}/g, (whole, key: string) =>
        Object.hasOwn(ARTIFACT_SECTION_NAMES.pl, key) ? artifactSection(key as ArtifactSectionKey, locale) : whole);
}

function nonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function extractDtEntry(id: string, value: unknown): { text: string; tool?: string } | null {
    if (typeof value === 'string') {
        const text = nonEmptyString(value);
        return text ? { text } : null;
    }
    if (!id.startsWith('custom_') || !value || typeof value !== 'object' || !('text' in value)) return null;
    const text = nonEmptyString(value.text);
    if (!text) return null;
    const tool = 'tool' in value ? nonEmptyString(value.tool) : null;
    return { text, tool: tool ?? undefined };
}

function readDtMap(bag: Record<string, unknown> | undefined, field: string): Record<string, unknown> {
    const raw = bag?.[field];
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

/**
 * Check whether the "agent remembers proactively" switch (`mem_proactive = false`) is turned off
 * either on the agent or globally (with agent override taking precedence over global).
 */
export function isProactiveMemoryDisabled(
    agentOverrides?: Record<string, unknown>,
    globalDefaults?: Record<string, unknown>,
): boolean {
    const agentDT = readDtMap(agentOverrides, 'decisionTreeInstructions');
    const globalDT = readDtMap(globalDefaults, 'decisionTreeOverrides');
    if (agentDT.mem_proactive === false) return true;
    if (agentDT.mem_proactive === undefined && globalDT.mem_proactive === false) return true;
    return false;
}

/**
 * Collect user-authored rules from global defaults (`promptDefaults`) and per-agent overrides
 * (`promptOverrides`) without migrating or deleting stored data.
 *
 * Order:
 * 1. Global `promptDefaults.user_rules`
 * 2. Non-empty legacy section overrides (`environment`, `mobile_environment` on mobile only,
 *    `delegate_guide`, `rules`) - agent shadows global per key
 * 3. Legacy decision-tree rule text overrides, and `custom_*` entries (texts under
 *    IDs that 2.7 no longer rendered stay inactive) - agent shadows global per key; `false` suppresses without emitting text; rules
 *    bound to an unavailable tool (or skills when agent has none) are omitted.
 */
export function collectUserRules(
    agentOverrides: Record<string, unknown> = {},
    globalDefaults: Record<string, unknown> = {},
    options: CollectUserRulesOptions = {},
): UserRuleBlock[] {
    const blocks: UserRuleBlock[] = [];
    const available = Array.isArray(options.availableToolNames) ? new Set(options.availableToolNames) : null;
    const hasSkills = options.hasSkills === true;
    const isMobile = options.isMobile === true;
    const hasTeam = options.hasTeam === true;
    const disabledSections = options.disabledSections ?? [];
    const extendedPromptRules = options.extendedPromptRules === true;
    const delegateAvailable = !available || available.has('delegate');

    // 1. Global `user_rules` first.
    const globalUserRules = nonEmptyString(globalDefaults.user_rules);
    if (globalUserRules) {
        blocks.push({ source: 'global', key: 'user_rules', text: globalUserRules });
    }

    // 2. Legacy section overrides (agent > global). A text whose section the user had
    // disabled in 2.7.1 (or whose old gate no longer passes) does not come back.
    for (const key of LEGACY_SECTION_KEYS) {
        if (key === 'mobile_environment' && !isMobile) continue;
        if (isSectionDisabled(key, disabledSections)) continue;
        if (key === 'delegate_guide' && (!hasTeam || !delegateAvailable)) continue;
        const agentText = nonEmptyString(agentOverrides[key]);
        if (agentText) {
            blocks.push({ source: 'agent', key, text: agentText });
            continue;
        }
        const globalText = nonEmptyString(globalDefaults[key]);
        if (globalText) {
            blocks.push({ source: 'global', key, text: globalText });
        }
    }

    // 3. Legacy decision-tree overrides & custom_* rules (agent > global).
    const agentDT = readDtMap(agentOverrides, 'decisionTreeInstructions');
    const globalDT = readDtMap(globalDefaults, 'decisionTreeOverrides');
    const allIds = new Set([...Object.keys(globalDT), ...Object.keys(agentDT)]);

    for (const id of allIds) {
        // Tekst pod ID, którego żadna wersja sprzed 2.8 już nie renderowała, zostaje martwy.
        if (!Object.hasOwn(LEGACY_DT_RULE_META, id) && !id.startsWith('custom_')) continue;
        if (isSectionDisabled('decision_tree', disabledSections)) continue;
        if (LEGACY_DT_RULE_META[id]?.extended === true && !extendedPromptRules) continue;
        const agentVal = agentDT[id];
        const globalVal = globalDT[id];
        const source = agentVal === undefined ? 'global' : 'agent';
        const entry = extractDtEntry(id, source === 'agent' ? agentVal : globalVal);
        if (!entry) continue;

        const meta = LEGACY_DT_RULE_META[id];
        const tool = meta?.tool ?? entry.tool;
        const requiresSkills = meta?.requiresSkills === true;

        if (requiresSkills && !hasSkills) continue;
        if (tool && available && !available.has(tool)) continue;

        blocks.push({ source, key: id, text: entry.text });
    }

    return blocks;
}

function shortHash(text: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function englishCoreText(): string {
    return t('prompt.core', { language_rule: t('prompt.core.language_auto', undefined, 'en') }, 'en');
}

function englishMemorySectionText(): string {
    return [
        t('prompt.section.memory.intro', undefined, 'en'),
        t('prompt.section.memory.proactive', { right_now: 'Right now' }, 'en'),
        t('prompt.section.memory.outro', undefined, 'en') + t('prompt.section.memory.correct', undefined, 'en'),
    ].join('\n');
}

function resolveFactoryEnglishText(key: string): string {
    switch (key) {
        case 'delegation':
        case 'deleg_core':
        case 'deleg_question':
            return [
                t('prompt.section.delegation', undefined, 'en'),
                t('prompt.delegate.choose_team', undefined, 'en'),
                t('prompt.section.delegation_question', undefined, 'en'),
            ].join('\n');
        case 'memory_guide':
        case 'mem_proactive':
        case 'mem_dedup':
        case 'mem_save':
        case 'mem_read':
        case 'mem_sum':
        case 'mem_delete':
            return englishMemorySectionText();
        case 'plans':
        case 'art_hierarchy':
        case 'art_existing':
        case 'art_plan_todo':
            return t('prompt.section.plans', undefined, 'en');
        case 'skills_guide':
        case 'skille':
            return t('prompt.section.skills', undefined, 'en');
        case 'mail':
        case 'kom_inbox':
        case 'kom_send':
            return t('prompt.section.mail', undefined, 'en');
        default:
            return englishCoreText();
    }
}

/**
 * Compute a short, stable fingerprint of the current English factory prompt that replaces `key`
 * (legacy section keys all use the core). Background prompts supply their factory text.
 */
export function factoryPromptFingerprint(key: string, factoryText?: string): string {
    return shortHash(factoryText ?? resolveFactoryEnglishText(key));
}
