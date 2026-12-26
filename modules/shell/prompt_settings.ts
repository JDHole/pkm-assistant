import { Platform, Setting } from 'obsidian';
import { t, tm, getInstructionLocale } from '../../core/i18n/index.js';
import { renderMobileEnvironment } from '../prompts/index.js';
import { artifactSection } from '../artifacts/index.js';
import { setSvgLabel } from '../../modules/crystal-soul/index.js';
import {
    readFactoryFingerprint,
    renderLegacyVersions,
    renderWorkPromptEditor,
    setFactoryFingerprint,
} from '../agents/index.js';
import type { PromptRuleBag, WorkPromptKey } from '../agents/index.js';

/**
 * Settings → Prompt.
 *
 * Global user rules (`promptDefaults.user_rules`), legacy user versions shown as extra
 * rules, the background work prompts (compression / save-session / archive / summary /
 * sub-agent frame), and a read-only view of the factory instructions.
 *
 * Everything is stored under `settings.pkmAssistant.promptDefaults[<key>]` - the SAME map
 * the resolver (resolveWorkPrompt) and PromptBuilder read. Empty = factory default at
 * runtime. Per-agent overrides of these live in the agent panel.
 *
 * `promptDefaults.brief_prompt` has zero production readers; old values are silently
 * ignored (no migrator) - the resolver never reads that key.
 */

// key → i18n keys + whether the prompt has a hard parser contract (warning shown).
const WORK_PROMPTS: Array<{ key: WorkPromptKey; labelKey: string; descKey: string; warnKey?: string }> = [
    {
        key: 'compression_prompt',
        labelKey: 'settings.prompt_item.compression_prompt.label',
        descKey: 'settings.prompt_item.compression_prompt.desc',
        warnKey: 'settings.prompt_item.compression_prompt.warn',
    },
    {
        key: 'save_session_prompt',
        labelKey: 'settings.prompt_item.save_session_prompt.label',
        descKey: 'settings.prompt_item.save_session_prompt.desc',
        warnKey: 'settings.prompt_item.save_session_prompt.warn',
    },
    {
        key: 'archive_prompt',
        labelKey: 'settings.prompt_item.archive_prompt.label',
        descKey: 'settings.prompt_item.archive_prompt.desc',
        warnKey: 'settings.prompt_item.archive_prompt.warn',
    },
    {
        key: 'summary_prompt',
        labelKey: 'settings.prompt_item.summary_prompt.label',
        descKey: 'settings.prompt_item.summary_prompt.desc',
        warnKey: 'settings.prompt_item.summary_prompt.warn',
    },
    {
        key: 'subagent_frame_prompt',
        labelKey: 'settings.prompt_item.subagent_frame_prompt.label',
        descKey: 'settings.prompt_item.subagent_frame_prompt.desc',
        warnKey: 'settings.prompt_item.subagent_frame_prompt.warn',
    },
];

type PromptSettingsContext = {
    pkm: { promptDefaults?: Record<string, unknown>; disabledPromptSections?: string[]; extendedPromptRules?: boolean };
    plugin?: { agentManager?: { getAllAgents?: () => Array<{ getActiveDelegates?: () => unknown[] }> } };
    save: () => Promise<unknown> | void;
    icons?: { clipboard?: (size: number) => string; edit?: (size: number) => string };
};

function ensurePromptDefaults(pkm: PromptSettingsContext['pkm']): PromptRuleBag {
    const existing = pkm.promptDefaults;
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) return existing;
    const created: PromptRuleBag = {};
    pkm.promptDefaults = created;
    return created;
}

function disabledSectionList(pkm: PromptSettingsContext['pkm']): string[] {
    return Array.isArray(pkm.disabledPromptSections)
        ? pkm.disabledPromptSections.filter((key): key is string => typeof key === 'string')
        : [];
}

function factoryInstructionItems(): Array<{ label: string; content: string }> {
    const artifactLocale = getInstructionLocale();
    return [
        {
            label: t('prompt.label.core'),
            content: tm('prompt.core', {
                name: t('settings.prompt_factory_agent_name'),
                language_rule: tm('prompt.core.language_auto'),
            }),
        },
        {
            label: t('prompt.label.memory_guide'),
            content: [
                tm('prompt.section.memory.intro'),
                tm('prompt.section.memory.proactive', { right_now: tm('memory.long_term_right_now') }),
                tm('prompt.section.memory.outro') + tm('prompt.section.memory.correct'),
            ].join('\n'),
        },
        {
            label: t('prompt.label.delegates'),
            content: [
                tm('prompt.section.delegation'),
                tm('prompt.delegate.choose_team'),
                tm('prompt.section.delegation_question'),
            ].join('\n'),
        },
        {
            label: t('prompt.label.plans'),
            content: tm('prompt.section.plans', { user_notes: artifactSection('user_notes', artifactLocale) }),
        },
        {
            label: t('prompt.label.skills_guide'),
            content: tm('prompt.section.skills'),
        },
        {
            label: t('prompt.label.mail'),
            content: tm('prompt.section.mail'),
        },
        {
            label: t('prompt.label.mobile_environment'),
            content: renderMobileEnvironment({
                device: Platform.isPhone ? 'phone' : 'tablet',
                semanticUnavailable: true,
                screenshotUnavailable: true,
            }),
        },
    ];
}

function renderFactoryInstructions(container: HTMLElement): void {
    container.createEl('h4', { text: t('settings.prompt_factory_title') });
    container.createEl('p', { text: t('settings.prompt_factory_desc'), cls: 'setting-item-description' });
    for (const item of factoryInstructionItems()) {
        const card = container.createDiv({ cls: 'cs-prompt-factory-card' });
        const toggle = card.createEl('button', {
            text: item.label,
            cls: 'cs-prompt-factory-toggle',
        });
        const body = card.createDiv({ cls: 'cs-prompt-factory-body cs-prompt-hidden' });
        body.createEl('pre', { cls: 'cs-prompt-preview', text: item.content });
        toggle.addEventListener('click', () => {
            const hidden = body.classList.toggle('cs-prompt-hidden');
            toggle.classList.toggle('cs-prompt-factory-toggle--open', !hidden);
        });
    }
}

export function renderPromptSection(container: HTMLElement, ctx: PromptSettingsContext): void {
    const { pkm, save, icons } = ctx;
    container.classList.add('cs-root');
    const pd = ensurePromptDefaults(pkm);

    const h2 = new Setting(container).setHeading();
    h2.settingEl.addClass('cs-settings-section');
    setSvgLabel(h2.nameEl, icons?.clipboard?.(18) || icons?.edit?.(18) || '', t('settings.prompt_title'));
    container.createEl('p', { text: t('settings.prompt_desc'), cls: 'setting-item-description' });

    // ── Your rules for every agent ──
    container.createEl('h4', { text: t('settings.prompt_user_rules_title') });
    container.createEl('p', { text: t('settings.prompt_user_rules_desc'), cls: 'setting-item-description' });
    const rulesArea = container.createEl('textarea', {
        cls: 'cs-prompt-textarea cs-prompt-textarea--settings',
        placeholder: t('settings.prompt_user_rules_placeholder'),
    });
    rulesArea.value = typeof pd.user_rules === 'string' ? pd.user_rules : '';
    rulesArea.addEventListener('change', () => {
        void (async () => {
            const value = rulesArea.value.trim();
            if (value) pd.user_rules = value;
            else delete pd.user_rules;
            await save();
        })();
    });

    // ── Your older versions (only when the user has legacy non-empty entries) ──
    const rerender = () => {
        container.empty();
        renderPromptSection(container, ctx);
    };
    const agents = ctx.plugin?.agentManager?.getAllAgents?.();
    const hasTeam = Array.isArray(agents) && agents.some(agent => (agent.getActiveDelegates?.().length ?? 0) > 0);
    renderLegacyVersions(container, {
        scope: 'global',
        bag: pd,
        disabledSections: disabledSectionList(pkm),
        hasTeam,
        extendedPromptRules: pkm.extendedPromptRules === true,
        clearDisabledKey: (key) => {
            if (Array.isArray(pkm.disabledPromptSections)) {
                pkm.disabledPromptSections = pkm.disabledPromptSections.filter(item => item !== key);
            }
        },
        persist: async () => { await save(); },
        rerender,
    });

    // ── Background prompts ──
    container.createEl('h4', { text: t('settings.prompt_work_title') });
    container.createEl('p', { text: t('settings.prompt_work_desc'), cls: 'setting-item-description' });
    for (const item of WORK_PROMPTS) {
        renderWorkPromptEditor(container, {
            key: item.key,
            label: t(item.labelKey),
            description: t(item.descKey),
            warn: item.warnKey ? t(item.warnKey) : undefined,
            cardClass: 'cs-prompt-override--settings',
            value: typeof pd[item.key] === 'string' ? pd[item.key] as string : '',
            storedFingerprint: readFactoryFingerprint(pd, item.key),
            onValue: (value) => {
                if (value) pd[item.key] = value;
                else delete pd[item.key];
            },
            onFingerprint: (fingerprint) => {
                setFactoryFingerprint(pd, item.key, fingerprint);
            },
            persist: async () => { await save(); },
        });
    }

    // ── Read-only factory instructions ──
    renderFactoryInstructions(container);
}
