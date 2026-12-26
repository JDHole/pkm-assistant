/**
 * Shared UI for user-authored prompt rules and background prompts.
 *
 * Used by both Settings -> Prompt (`modules/shell/prompt_settings.ts`) and the agent
 * profile Prompt tab (`profile_prompt.ts`). The storage bags are the open settings bag
 * `pkmAssistant.promptDefaults` (global) and `agent.prompt_overrides` (per agent).
 * Fingerprints of the factory version the user last accepted live under
 * `factoryPromptFingerprints` in the same bag.
 */
import { t } from '../../../core/i18n/index.js';
import {
    collectUserRules,
    factoryPromptFingerprint,
    findDisabledSectionKey,
} from '../../prompts/index.js';
import { defaultCompressionPrompt } from '../../../config/default_prompts.js';
import { factoryWorkPromptRaw } from '../../memory/index.js';
import { defaultSubAgentFramePrompt } from '../../sub-agents/index.js';

export type PromptRuleBag = Record<string, unknown>;
export type PromptRuleScope = 'global' | 'agent';
export type WorkPromptKey =
    | 'compression_prompt'
    | 'save_session_prompt'
    | 'archive_prompt'
    | 'summary_prompt'
    | 'subagent_frame_prompt';

export const FACTORY_FINGERPRINTS_FIELD = 'factoryPromptFingerprints';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

export function readFactoryFingerprint(bag: PromptRuleBag, key: string): string | undefined {
    const map = bag[FACTORY_FINGERPRINTS_FIELD];
    if (!isRecord(map)) return undefined;
    const value = map[key];
    return typeof value === 'string' && value ? value : undefined;
}

export function setFactoryFingerprint(
    bag: PromptRuleBag,
    key: string,
    fingerprint: string | undefined,
): void {
    const raw = bag[FACTORY_FINGERPRINTS_FIELD];
    let map: Record<string, unknown> | null = isRecord(raw) ? raw : null;
    if (fingerprint === undefined) {
        if (!map) return;
        delete map[key];
        if (Object.keys(map).length === 0) delete bag[FACTORY_FINGERPRINTS_FIELD];
        return;
    }
    if (!map) {
        map = {};
        bag[FACTORY_FINGERPRINTS_FIELD] = map;
    }
    map[key] = fingerprint;
}

const LEGACY_SECTION_KEYS = ['environment', 'mobile_environment', 'rules', 'delegate_guide'] as const;

const DT_FIELD: Record<PromptRuleScope, string> = {
    global: 'decisionTreeOverrides',
    agent: 'decisionTreeInstructions',
};

const LEGACY_SECTION_LABEL_KEYS: Record<string, string> = {
    environment: 'settings.prompt_legacy_name_environment',
    mobile_environment: 'settings.prompt_legacy_name_mobile_environment',
    rules: 'settings.prompt_legacy_name_rules',
    delegate_guide: 'settings.prompt_legacy_name_delegate_guide',
};

const LEGACY_DT_LABEL_KEYS: Record<string, string> = {
    deleg_escalation: 'settings.prompt_legacy_name_deleg_escalation',
    deleg_core: 'settings.prompt_legacy_name_deleg_core',
    deleg_question: 'settings.prompt_legacy_name_deleg_question',
    art_todo_default: 'settings.prompt_legacy_name_art_todo_default',
    art_hierarchy: 'settings.prompt_legacy_name_art_hierarchy',
    art_existing: 'settings.prompt_legacy_name_art_existing',
    mem_proactive: 'settings.prompt_legacy_name_mem_proactive',
    mem_dedup: 'settings.prompt_legacy_name_mem_dedup',
    skille: 'settings.prompt_legacy_name_skille',
    kom_inbox: 'settings.prompt_legacy_name_kom_inbox',
    mem_save: 'settings.prompt_legacy_name_mem_save',
    mem_read: 'settings.prompt_legacy_name_mem_read',
    mem_sum: 'settings.prompt_legacy_name_mem_sum',
    mem_delete: 'settings.prompt_legacy_name_mem_delete',
    file_mkdir: 'settings.prompt_legacy_name_file_mkdir',
    comms_delegate: 'settings.prompt_legacy_name_comms_delegate',
    art_plan_todo: 'settings.prompt_legacy_name_art_plan_todo',
    kom_send: 'settings.prompt_legacy_name_kom_send',
};

type LegacyEntryKind = 'active' | 'retired' | 'inactive_extended' | 'inactive_no_team' | 'disabled' | 'disabled_global';

interface LegacyEntry {
    key: string;
    inDecisionTree: boolean;
    /** The stored object of a user-written rule; its other fields survive an edit. */
    customObject: Record<string, unknown> | null;
    kind: LegacyEntryKind;
    labelKey: string;
    text: string;
    currentFingerprint: string;
    /** Stored disable key that hides this text; only set for `kind === 'disabled'`. */
    disableKey: string | null;
}

function detectLegacyEntries(
    scope: PromptRuleScope,
    bag: PromptRuleBag,
    options: {
        disabledSections?: readonly string[];
        globalDisabledSections?: readonly string[];
        hasTeam?: boolean;
        extendedPromptRules?: boolean;
    } = {},
): {
    entries: LegacyEntry[];
    obsoleteDisabled: boolean;
} {
    // Ask the engine twice: once with all runtime gates on (to tell retired IDs apart from
    // real rules) and once with the actual team / extendedPromptRules state (matching runtime).
    const knownOptions = {
        isMobile: true,
        hasSkills: true,
        hasTeam: true,
        extendedPromptRules: true,
    };
    const liveOptions = {
        isMobile: true,
        hasSkills: true,
        hasTeam: options.hasTeam === true,
        extendedPromptRules: options.extendedPromptRules === true,
    };
    const collect = (opts: typeof knownOptions) => scope === 'global'
        ? collectUserRules({}, bag, opts)
        : collectUserRules(bag, {}, opts);
    const knownKeys = new Set(collect(knownOptions).filter(block => block.key !== 'user_rules').map(block => block.key));
    const liveKeys = new Set(collect(liveOptions).filter(block => block.key !== 'user_rules').map(block => block.key));
    const disabledSections = options.disabledSections ?? [];
    const globalDisabledSections = scope === 'agent' ? (options.globalDisabledSections ?? []) : [];
    const decisionTreeGlobalDisabled = findDisabledSectionKey('decision_tree', globalDisabledSections);
    const decisionTreeDisableKey = findDisabledSectionKey('decision_tree', disabledSections);

    const entries: LegacyEntry[] = [];
    for (const key of LEGACY_SECTION_KEYS) {
        const text = nonEmptyString(bag[key]);
        if (!text) continue;
        const known = knownKeys.has(key);
        const live = liveKeys.has(key);
        const globalDisabled = known && live ? findDisabledSectionKey(key, globalDisabledSections) : null;
        const disableKey = known && live && !globalDisabled ? findDisabledSectionKey(key, disabledSections) : null;
        const kind: LegacyEntryKind = !known
            ? 'retired'
            : !live
                ? (key === 'delegate_guide' ? 'inactive_no_team' : 'retired')
                : globalDisabled ? 'disabled_global' : disableKey ? 'disabled' : 'active';
        entries.push({
            key,
            inDecisionTree: false,
            customObject: null,
            kind,
            labelKey: LEGACY_SECTION_LABEL_KEYS[key],
            text,
            currentFingerprint: factoryPromptFingerprint(key),
            disableKey,
        });
    }

    const dt = bag[DT_FIELD[scope]];
    let obsoleteDisabled = false;
    if (isRecord(dt)) {
        for (const key of Object.keys(dt)) {
            const value = dt[key];
            if (value === false) {
                // `mem_proactive` still drives the "agent saves on its own" switch.
                if (key !== 'mem_proactive') obsoleteDisabled = true;
                continue;
            }
            const customObject = key.startsWith('custom_') && isRecord(value) ? value : null;
            const rawText = typeof value === 'string' ? value : customObject?.text;
            const text = nonEmptyString(rawText);
            if (!text) continue;
            const known = knownKeys.has(key);
            const live = liveKeys.has(key);
            const globalDisabled = known && live ? decisionTreeGlobalDisabled : null;
            const disableKey = known && live && !globalDisabled ? decisionTreeDisableKey : null;
            const kind: LegacyEntryKind = !known
                ? 'retired'
                : !live
                    ? 'inactive_extended'
                    : globalDisabled ? 'disabled_global' : disableKey ? 'disabled' : 'active';
            entries.push({
                key,
                inDecisionTree: true,
                customObject,
                kind,
                labelKey: known
                    ? (key.startsWith('custom_')
                        ? 'settings.prompt_legacy_name_custom'
                        : LEGACY_DT_LABEL_KEYS[key] ?? 'settings.prompt_legacy_name_rule')
                    : 'settings.prompt_legacy_name_retired',
                text,
                currentFingerprint: factoryPromptFingerprint(key),
                disableKey,
            });
        }
    }
    return { entries, obsoleteDisabled };
}

export function hasLegacyVersions(scope: PromptRuleScope, bag: PromptRuleBag): boolean {
    const { entries, obsoleteDisabled } = detectLegacyEntries(scope, bag);
    return entries.length > 0 || obsoleteDisabled;
}

/**
 * Saves the edited text. An emptied field means "delete": an empty stored text would still
 * hide the rule with the same key set for all agents, with no card left to undo it.
 */
function writeLegacyText(bag: PromptRuleBag, scope: PromptRuleScope, entry: LegacyEntry, value: string): void {
    const target = entry.inDecisionTree ? bag[DT_FIELD[scope]] : bag;
    if (!isRecord(target)) return;
    if (!value) {
        delete target[entry.key];
        return;
    }
    target[entry.key] = entry.customObject ? { ...entry.customObject, text: value } : value;
}

function removeLegacyKey(bag: PromptRuleBag, scope: PromptRuleScope, entry: LegacyEntry): void {
    if (!entry.inDecisionTree) {
        delete bag[entry.key];
    } else {
        const dt = bag[DT_FIELD[scope]];
        if (isRecord(dt)) delete dt[entry.key];
    }
    setFactoryFingerprint(bag, entry.key, undefined);
}

export interface LegacyVersionsOptions {
    scope: PromptRuleScope;
    bag: PromptRuleBag;
    /** Stored disabled sections editable in this scope (global on Settings, per-agent in profile). */
    disabledSections?: readonly string[];
    /** Global disabled sections shown as read-only in profile scope (no Enable button, points to Settings). */
    globalDisabledSections?: readonly string[];
    /** True when the agent (profile) or at least one agent (global settings) has an active helper team. */
    hasTeam?: boolean;
    /** Real `pkmAssistant.extendedPromptRules === true` value used by the engine. */
    extendedPromptRules?: boolean;
    /** Removes one stored disable key (enabling that legacy text). */
    clearDisabledKey?: (key: string) => void | Promise<void>;
    persist: () => void | Promise<void>;
    rerender: () => void | Promise<void>;
}

function inactiveReasonKey(kind: 'retired' | 'inactive_extended' | 'inactive_no_team', scope: PromptRuleScope): string {
    if (kind === 'inactive_extended') return 'settings.prompt_legacy_inactive_extended_desc';
    if (kind === 'inactive_no_team') {
        return scope === 'agent'
            ? 'settings.prompt_legacy_inactive_no_team_agent_desc'
            : 'settings.prompt_legacy_inactive_no_team_global_desc';
    }
    return 'settings.prompt_legacy_inactive_desc';
}

function renderLegacyEntry(section: HTMLElement, entry: LegacyEntry, options: LegacyVersionsOptions): void {
    const { bag, scope, persist, rerender } = options;
    const remove = async (): Promise<void> => {
        removeLegacyKey(bag, scope, entry);
        await persist();
        await rerender();
    };
    const isInactive = entry.kind === 'retired' || entry.kind === 'inactive_extended' || entry.kind === 'inactive_no_team';
    const isDisabled = entry.kind === 'disabled' || entry.kind === 'disabled_global';
    const card = section.createDiv({
        cls: `cs-prompt-legacy-card${isInactive ? ' cs-prompt-legacy-card--retired' : ''}${isDisabled ? ' cs-prompt-legacy-card--disabled' : ''}`,
    });
    const head = card.createDiv({ cls: 'cs-prompt-legacy-head' });
    head.createEl('strong', { text: t(entry.labelKey) });
    if (isInactive) {
        head.createSpan({
            text: t('settings.prompt_legacy_inactive'),
            cls: 'cs-prompt-badge cs-prompt-badge--default',
        });
    } else if (isDisabled) {
        head.createSpan({
            text: t('settings.prompt_legacy_disabled_by_you'),
            cls: 'cs-prompt-badge cs-prompt-badge--default',
        });
    }
    // Editable texts show only the field below; a read-only copy next to it would repeat the text.
    if (isInactive || isDisabled) {
        card.createEl('pre', { cls: 'cs-prompt-preview cs-prompt-legacy-preview', text: entry.text });
    }

    if (entry.kind === 'retired' || entry.kind === 'inactive_extended' || entry.kind === 'inactive_no_team') {
        card.createEl('p', {
            text: t(inactiveReasonKey(entry.kind, scope)),
            cls: 'setting-item-description',
        });
        const actions = card.createDiv({ cls: 'cs-prompt-legacy-actions' });
        const deleteBtn = actions.createEl('button', {
            text: t('settings.prompt_legacy_delete'),
            cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--danger',
        });
        confirmRemoval(card, deleteBtn, () => entry.text, 'settings.prompt_legacy_delete', remove);
        return;
    }

    if (entry.kind === 'disabled_global') {
        card.createEl('p', {
            text: t('settings.prompt_legacy_disabled_globally_desc'),
            cls: 'setting-item-description',
        });
        const actions = card.createDiv({ cls: 'cs-prompt-legacy-actions' });
        const deleteBtn = actions.createEl('button', {
            text: t('settings.prompt_legacy_delete'),
            cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--danger',
        });
        confirmRemoval(card, deleteBtn, () => entry.text, 'settings.prompt_legacy_delete', remove);
        return;
    }

    if (entry.kind === 'disabled') {
        card.createEl('p', {
            text: t('settings.prompt_legacy_disabled_by_you_desc'),
            cls: 'setting-item-description',
        });
        const actions = card.createDiv({ cls: 'cs-prompt-legacy-actions' });
        const enableBtn = actions.createEl('button', {
            text: t('settings.prompt_legacy_enable'),
            cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--primary',
        });
        enableBtn.addEventListener('click', () => {
            void (async () => {
                if (entry.disableKey && options.clearDisabledKey) {
                    await options.clearDisabledKey(entry.disableKey);
                    await persist();
                    await rerender();
                }
            })();
        });
        const deleteBtn = actions.createEl('button', {
            text: t('settings.prompt_legacy_delete'),
            cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--danger',
        });
        confirmRemoval(card, deleteBtn, () => entry.text, 'settings.prompt_legacy_delete', remove);
        return;
    }

    const textarea = card.createEl('textarea', {
        cls: 'cs-prompt-textarea cs-prompt-legacy-textarea',
        placeholder: t('settings.prompt_legacy_edit_hint'),
    });
    textarea.value = entry.text;
    textarea.rows = Math.min(16, Math.max(4, entry.text.split('\n').length + 1));
    const syncText = () => writeLegacyText(bag, scope, entry, textarea.value.trim());
    textarea.addEventListener('input', syncText);
    textarea.addEventListener('change', () => {
        syncText();
        void persist();
    });

    // Once the user accepted this factory version ("Keep mine"), the question stays hidden
    // until the factory English text changes again (new fingerprint).
    // A rule the user wrote has no factory version: it can only be edited or deleted.
    const isCustomRule = entry.inDecisionTree && entry.key.startsWith('custom_');
    if (!isCustomRule && readFactoryFingerprint(bag, entry.key) === entry.currentFingerprint) return;

    const question = card.createDiv(isCustomRule ? {} : { cls: 'cs-prompt-legacy-question' });
    if (!isCustomRule) {
        question.createEl('p', {
            text: t('settings.prompt_factory_changed'),
            cls: 'cs-prompt-legacy-question__text',
        });
    }
    const actions = question.createDiv({ cls: 'cs-prompt-legacy-actions' });

    if (!isCustomRule) {
        const keepBtn = actions.createEl('button', {
            text: t('settings.prompt_legacy_keep'),
            cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--primary',
        });
        keepBtn.addEventListener('click', () => {
            void (async () => {
                setFactoryFingerprint(bag, entry.key, entry.currentFingerprint);
                await persist();
                await rerender();
            })();
        });
    }

    const switchBtn = actions.createEl('button', {
        text: t(isCustomRule ? 'settings.prompt_legacy_delete' : 'settings.prompt_legacy_switch'),
        cls: 'cs-prompt-legacy-btn',
    });

    confirmRemoval(card, switchBtn, () => textarea.value.trim(),
        isCustomRule ? 'settings.prompt_legacy_delete' : 'settings.prompt_legacy_confirm_switch', remove);
}

/** The button first shows the text that will disappear, with a way to copy it or step back. */
function confirmRemoval(
    card: HTMLElement,
    button: HTMLElement,
    readText: () => string,
    confirmLabelKey: string,
    remove: () => Promise<void>,
): void {
    let confirmEl: HTMLElement | null = null;
    let preview: HTMLElement | null = null;
    button.addEventListener('click', () => {
        if (!confirmEl) {
            const panel = card.createDiv({ cls: 'cs-prompt-legacy-confirm' });
            panel.createEl('p', { text: t('settings.prompt_legacy_confirm_title') });
            preview = panel.createEl('pre', { cls: 'cs-prompt-preview cs-prompt-legacy-preview' });
            const actions = panel.createDiv({ cls: 'cs-prompt-legacy-actions' });
            const copyBtn = actions.createEl('button', {
                text: t('settings.prompt_legacy_copy'),
                cls: 'cs-prompt-legacy-btn',
            });
            copyBtn.addEventListener('click', () => {
                void (async () => {
                    try {
                        await navigator.clipboard.writeText(readText());
                        copyBtn.textContent = t('settings.prompt_legacy_copied');
                    } catch {
                        copyBtn.textContent = t('settings.prompt_legacy_copy_error');
                    }
                })();
            });
            const confirmBtn = actions.createEl('button', {
                text: t(confirmLabelKey),
                cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--danger',
            });
            confirmBtn.addEventListener('click', () => { void remove(); });
            const cancelBtn = actions.createEl('button', {
                text: t('settings.prompt_legacy_cancel'),
                cls: 'cs-prompt-legacy-btn',
            });
            cancelBtn.addEventListener('click', () => { panel.classList.add('cs-prompt-hidden'); });
            confirmEl = panel;
        }
        if (preview) preview.textContent = readText();
        confirmEl.classList.remove('cs-prompt-hidden');
    });
}

/**
 * Render the "Your older versions" block. Returns false (and renders nothing) when the
 * bag has no legacy texts and no obsolete disabled flags.
 */
export function renderLegacyVersions(container: HTMLElement, options: LegacyVersionsOptions): boolean {
    const { entries, obsoleteDisabled } = detectLegacyEntries(options.scope, options.bag, {
        disabledSections: options.disabledSections,
        globalDisabledSections: options.globalDisabledSections,
        hasTeam: options.hasTeam,
        extendedPromptRules: options.extendedPromptRules,
    });
    if (entries.length === 0 && !obsoleteDisabled) return false;

    const section = container.createDiv({ cls: 'cs-prompt-legacy' });
    section.createEl('h4', { text: t('settings.prompt_legacy_title'), cls: 'cs-prompt-legacy__title' });
    section.createEl('p', { text: t('settings.prompt_legacy_desc'), cls: 'setting-item-description' });
    for (const entry of entries) renderLegacyEntry(section, entry, options);
    if (obsoleteDisabled) {
        section.createEl('p', {
            text: t('settings.prompt_legacy_obsolete_disabled'),
            cls: 'setting-item-description',
        });
    }
    return true;
}

export function factoryWorkPromptText(key: WorkPromptKey, locale?: string): string {
    switch (key) {
        case 'compression_prompt':
            return defaultCompressionPrompt(locale);
        case 'save_session_prompt':
            return factoryWorkPromptRaw('save_session', locale);
        case 'archive_prompt':
            return factoryWorkPromptRaw('archive', locale);
        case 'summary_prompt':
            return factoryWorkPromptRaw('summary', locale);
        case 'subagent_frame_prompt':
            return defaultSubAgentFramePrompt(locale);
    }
}

export function workPromptFingerprint(key: WorkPromptKey): string {
    return factoryPromptFingerprint(key, factoryWorkPromptText(key, 'en'));
}

export interface WorkPromptEditorOptions {
    key: WorkPromptKey;
    label: string;
    description?: string;
    warn?: string;
    cardClass?: string;
    value: string;
    storedFingerprint?: string;
    onValue: (value: string) => void;
    onFingerprint: (fingerprint: string | undefined) => void;
    persist: () => void | Promise<void>;
}

export function renderWorkPromptEditor(parent: HTMLElement, options: WorkPromptEditorOptions): void {
    const factoryFingerprint = workPromptFingerprint(options.key);
    let storedFingerprint = options.storedFingerprint;
    let currentValue = options.value.trim();

    const block = parent.createDiv({
        cls: `cs-prompt-override cs-prompt-work${options.cardClass ? ` ${options.cardClass}` : ''}`,
    });
    const head = block.createDiv({ cls: 'cs-prompt-settings-head' });
    head.createEl('strong', { text: options.label });
    const badge = head.createSpan({ cls: 'cs-prompt-badge cs-prompt-badge--push' });
    if (options.description) {
        block.createEl('p', { text: options.description, cls: 'setting-item-description' });
    }
    if (options.warn) {
        block.createEl('p', { text: options.warn, cls: 'cs-prompt-settings-warn' });
    }

    const changeEl = block.createDiv({ cls: 'cs-prompt-work-change' });
    changeEl.createEl('strong', { text: t('settings.prompt_factory_changed') });
    changeEl.createEl('p', { text: t('settings.prompt_factory_preview'), cls: 'setting-item-description' });
    changeEl.createEl('pre', {
        cls: 'cs-prompt-preview cs-prompt-preview--capped',
        text: factoryWorkPromptText(options.key),
    });
    const changeActions = changeEl.createDiv({ cls: 'cs-prompt-legacy-actions' });
    const keepBtn = changeActions.createEl('button', {
        text: t('settings.prompt_legacy_keep'),
        cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--primary',
    });
    const insertBannerBtn = changeActions.createEl('button', {
        text: t('settings.prompt_insert_factory'),
        cls: 'cs-prompt-legacy-btn',
    });

    const textarea = block.createEl('textarea', {
        cls: 'cs-prompt-textarea cs-prompt-textarea--settings',
        placeholder: t('settings.prompt_empty_hint'),
    });
    textarea.value = options.value;

    const syncBadge = () => {
        const overridden = currentValue.length > 0;
        badge.textContent = overridden ? t('settings.prompt_overridden') : t('settings.prompt_default_badge');
        badge.className = `cs-prompt-badge cs-prompt-badge--push ${overridden
            ? 'cs-prompt-badge--global'
            : 'cs-prompt-badge--default'}`;
    };
    const syncChange = () => {
        const changed = currentValue.length > 0 && storedFingerprint !== factoryFingerprint;
        changeEl.classList.toggle('cs-prompt-hidden', !changed);
    };
    const applyValue = (value: string) => {
        textarea.value = value;
        currentValue = value.trim();
        options.onValue(currentValue);
        syncBadge();
        syncChange();
    };
    const applyFingerprint = (fingerprint: string | undefined) => {
        storedFingerprint = fingerprint;
        options.onFingerprint(fingerprint);
        syncChange();
    };
    const insertFactory = () => {
        const text = factoryWorkPromptText(options.key);
        applyValue(text);
        applyFingerprint(factoryFingerprint);
        void options.persist();
    };

    keepBtn.addEventListener('click', () => {
        applyFingerprint(factoryFingerprint);
        void options.persist();
    });
    insertBannerBtn.addEventListener('click', insertFactory);

    textarea.addEventListener('change', () => {
        const previous = currentValue;
        const value = textarea.value.trim();
        currentValue = value;
        options.onValue(value);
        if (value && !previous && storedFingerprint === undefined) {
            storedFingerprint = factoryFingerprint;
            options.onFingerprint(factoryFingerprint);
        } else if (!value) {
            storedFingerprint = undefined;
            options.onFingerprint(undefined);
        }
        syncBadge();
        syncChange();
        void options.persist();
    });

    const controls = block.createDiv({ cls: 'cs-prompt-settings-controls' });
    const insertBtn = controls.createEl('button', {
        text: t('settings.prompt_insert_factory'),
        cls: 'cs-prompt-work-insert',
    });
    insertBtn.addEventListener('click', insertFactory);
    const resetBtn = controls.createEl('button', {
        text: t('settings.prompt_restore_default'),
        cls: 'cs-prompt-work-reset',
    });
    resetBtn.addEventListener('click', () => {
        applyValue('');
        applyFingerprint(undefined);
        void options.persist();
    });

    syncBadge();
    syncChange();
}
