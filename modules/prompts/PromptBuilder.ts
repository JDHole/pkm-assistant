/**
 * PromptBuilder v2.8 - modularny, stały (cache-friendly) system prompt agenta.
 *
 * Skład promptu (w tej kolejności):
 * 1. Rdzeń (`core`, `required: true`, `prompt.core` z `{{name}}` i `{{language_rule}}`)
 * 2. Sekcje narzędzi (gatowane `availableToolNames`; `undefined` = podgląd):
 *    `memory_guide` (`memory_save`), `delegation` (`delegate`), `plans` (`artifact_create`),
 *    `skills_guide` (gdy agent ma skille), `mail` (`kom_send` i `kom_list`)
 * 3. `behavior_inject` podpiętych pomocników (`delegate_behavior_<name>`)
 * 4. Persona (`personality`, pod `# Persona`, gdy niepusta)
 * 5. Reguły użytkownika (`user_rules`, pod `# The user's rules`: `agentRules`, globalne
 *    `promptDefaults.user_rules` i dawne nadpisania przez `collectUserRules`)
 * 6. Obszar roboczy (`workspace` - lista folderów ZAWSZE obecna, także przy nadpisaniu
 *    `environment`) i środowisko telefonu (`mobile_environment`)
 * 7. Dane na końcu, każde w ogrodzeniu `fenceUntrusted`: `skills`, `artifacts`, `team`,
 *    `mail_agents`, `memory`, `previous_conversation`
 *
 * Treść dla modelu idzie przez `tm()`; etykiety podglądu (`getSections`/`getTokenBreakdown`)
 * idą w języku interfejsu przez `t()`.
 */

import { AccessGuard, getTokenCount, expandFocusEntries, fenceUntrusted } from '../../core/index.js';
import { t, tm, getLocale, getInstructionLocale } from '../../core/i18n/index.js';
import { artifactSection } from '../artifacts/index.js';
import { buildSkillIndex } from './skillIndex.js';
import { buildArtifactIndex, getArtifactTemplateLocale } from './artifactIndex.js';
import type { ArtifactIndexType } from './artifactIndex.js';
import {
    collectUserRules,
    currentSectionKey,
    fillSectionNames,
    isProactiveMemoryDisabled,
    isSectionDisabled,
} from './userRules.js';
import type { CollectUserRulesOptions } from './userRules.js';
import type { PromptSkill } from './skillIndex.js';
import type { DecisionTreeOverrides } from './userRules.js';

interface PromptOverrides {
    decisionTreeInstructions?: DecisionTreeOverrides;
    disabledSections?: string[];
    [key: string]: unknown;
}

interface PromptGlobalDefaults {
    decisionTreeOverrides?: DecisionTreeOverrides;
    user_rules?: string;
    [key: string]: unknown;
}

interface PromptAgent {
    name: string;
    personality?: string;
    focusFolders?: Parameters<typeof expandFocusEntries>[0];
    language?: string;
    admin_access?: boolean;
    permissions?: { guidance_mode?: boolean; memory?: boolean };
    agentRules?: string;
    promptOverrides?: PromptOverrides;
}

interface PromptSection {
    key: string;
    label: string;
    content: string;
    tokens: number;
    _tokens: number | null;
    enabled: boolean;
    required: boolean;
    category: string;
}

interface DelegateAssignment {
    name: string;
    overrides?: { behavior_inject?: string };
}

interface DelegateListItem {
    name: string;
    type?: string;
    description?: string;
}

export interface MobileEnvironment {
    device: 'phone' | 'tablet';
    semanticUnavailable: boolean;
    screenshotUnavailable: boolean;
}

export function renderMobileEnvironment(mobile: MobileEnvironment): string {
    const lines = [tm(`prompt.mobile.${mobile.device}`)];
    if (mobile.semanticUnavailable) lines.push(tm('prompt.mobile.semantic'));
    lines.push(tm('prompt.mobile.local_mcp'));
    if (mobile.screenshotUnavailable) lines.push(tm('prompt.mobile.screenshot'));
    lines.push(tm('prompt.mobile.no_promises'));
    return lines.join('\n');
}

interface PromptContext {
    mobileEnvironment?: MobileEnvironment;
    promptDefaults?: PromptGlobalDefaults;
    /** Effective union of global and per-agent disabled prompt sections. */
    disabledPromptSections?: string[];
    /** Legacy 2.7.1 switch: old extended decision-tree texts only apply when true. */
    extendedPromptRules?: boolean;
    availableToolNames?: string[];
    skills?: PromptSkill[];
    vaultGroups?: Parameters<typeof expandFocusEntries>[1];
    vaultMapDescriptions?: Record<string, string>;
    artifactTypes?: ArtifactIndexType[];
    artifactList?: unknown[];
    delegateAssignments?: DelegateAssignment[];
    delegateList?: DelegateListItem[];
    agentList?: Array<string | { name: string; description?: string }>;
    memoryContext?: string;
    memoryEnabled?: boolean;
    previousHandoff?: { text: string; archivedAt: string } | null;
}

/** Match the index headings before falling back to the locale used for a new brain.md. */
function resolveRightNowSectionName(memoryContext?: string): string {
    const headings = memoryContext?.match(/^## .*$/gm) ?? [];
    const polish = headings.some(line =>
        /^##\s+na teraz\b/i.test(line)
        || /^## (Bieżące|Preferencje|Projekty i referencje|Ustalenia)\s*$/.test(line));
    const english = headings.some(line =>
        /^##\s+right now\b/i.test(line)
        || /^## (Current|Preferences|Projects and references)\s*$/.test(line));
    return t('memory.long_term_right_now', undefined, polish ? 'pl' : english ? 'en' : getLocale());
}

export class PromptBuilder {
    declare sections: Map<string, PromptSection>;

    constructor() {
        this.sections = new Map();
    }

    /**
     * Build the full system prompt for an agent.
     * Deterministic: depends only on agent config, memory, settings, tools, and device capabilities.
     */
    build(agent: PromptAgent, context: PromptContext = {}): PromptBuilder {
        this.sections.clear();

        const overrides = agent.promptOverrides || {};
        const globalDefaults = context.promptDefaults || {};
        const available = Array.isArray(context.availableToolNames)
            ? new Set(context.availableToolNames)
            : null;
        const toolOn = (name: string) => !available || available.has(name);
        const hasSkills = (context.skills?.length || 0) > 0;
        const hasTeam = Boolean(context.delegateList?.length);
        const artifactLocale = getArtifactTemplateLocale(context.artifactTypes ?? []);

        // ══ 1. RDZEŃ (nie da się wyłączyć) ══
        this._add('core', t('prompt.label.core'), this._buildCore(agent), {
            category: 'core',
            required: true,
        });

        // ══ 2. SEKCJE NARZĘDZI ══
        const memoryEnabled = context.memoryEnabled !== false && agent.permissions?.memory !== false;
        if (toolOn('memory_save')) {
            this._add('memory_guide', t('prompt.label.memory_guide'),
                this._buildMemorySection(overrides, globalDefaults, context),
                { category: 'behavior' });
        }

        if (toolOn('delegate')) {
            this._add('delegation', t('prompt.label.delegates'),
                this._buildDelegationSection(hasTeam, toolOn('sub_agent')),
                { category: 'behavior' });
        }

        if (toolOn('artifact_create')) {
            this._add('plans', t('prompt.label.plans'),
                tm('prompt.section.plans', { user_notes: artifactSection('user_notes', artifactLocale) }),
                { category: 'behavior' });
        }

        if (hasSkills) {
            this._add('skills_guide', t('prompt.label.skills_guide'),
                tm('prompt.section.skills'),
                { category: 'behavior' });
        }

        if (toolOn('kom_send') && toolOn('kom_list')) {
            this._add('mail', t('prompt.label.mail'),
                tm('prompt.section.mail'),
                { category: 'behavior' });
        }

        // ══ 3. BEHAVIOR_INJECT PODPIĘTYCH POMOCNIKÓW ══
        const delegates = context.delegateAssignments || [];
        for (const d of delegates) {
            if (d.overrides?.behavior_inject) {
                this._add(
                    `delegate_behavior_${d.name}`,
                    t('prompt.label.behavior', { name: d.name }),
                    d.overrides.behavior_inject,
                    { category: 'behavior' },
                );
            }
        }

        // ══ 4. PERSONA ══
        const personality = typeof agent.personality === 'string' ? agent.personality.trim() : '';
        if (personality) {
            this._add('personality', t('prompt.label.personality'),
                `${tm('prompt.heading.persona')}\n${personality}`,
                { category: 'core' });
        }

        // ══ 5. REGUŁY UŻYTKOWNIKA (profil + globalne + dawne nadpisania) ══
        const userRulesText = this._buildUserRules(agent, context, artifactLocale, {
            availableToolNames: context.availableToolNames,
            hasSkills,
            isMobile: !!context.mobileEnvironment,
            hasTeam,
            disabledSections: context.disabledPromptSections,
            extendedPromptRules: context.extendedPromptRules === true,
        });
        if (userRulesText) {
            this._add('user_rules', t('prompt.label.user_rules'), userRulesText, {
                category: 'rules',
            });
        }

        // ══ 6. OBSZAR ROBOCZY + ŚRODOWISKO TELEFONU ══
        // Lista folderów jest ZAWSZE obecna, nawet przy dawnym nadpisaniu `environment`.
        this._add('workspace', t('prompt.label.workspace'),
            this._buildWorkspace(agent, context),
            { category: 'core', required: true });

        if (context.mobileEnvironment) {
            this._add('mobile_environment', t('prompt.label.mobile_environment'),
                renderMobileEnvironment(context.mobileEnvironment),
                { category: 'core' });
        }

        // ══ 7. DANE NA KOŃCU (każde w ogrodzeniu fenceUntrusted) ══
        if (hasSkills) {
            const skillIndex = buildSkillIndex(context.skills || []);
            if (skillIndex) {
                this.addDynamicSection('skills', t('prompt.label.skills_data'), skillIndex);
            }
        }

        if (toolOn('artifact_create')) {
            const artifactIndex = buildArtifactIndex(context.artifactTypes || [], context.artifactList || []);
            this.addDynamicSection('artifacts', t('prompt.label.artifacts'), artifactIndex);
        }
        if (toolOn('delegate')) {
            this.addDynamicSection('team', t('prompt.label.team'), this._buildTeamData(context));
        }

        if (toolOn('kom_send')) {
            const mailAgentsText = this._buildMailAgentsData(agent, context);
            if (mailAgentsText) {
                this.addDynamicSection('mail_agents', t('prompt.label.mail_agents'), mailAgentsText);
            }
        }

        if (memoryEnabled && context.memoryContext) {
            this.addDynamicSection('memory', t('agent.section.memory'), context.memoryContext);
        }
        if (memoryEnabled && context.previousHandoff) {
            this.addPreviousConversation(context.previousHandoff);
        }

        return this;
    }

    // ═══════════════════════════════════════════
    // PUBLIC API
    // ═══════════════════════════════════════════

    /**
     * Add a dynamic data section wrapped in `fenceUntrusted` (`<vault_content source="...">`).
     */
    addDynamicSection(key: string, label: string, content: string, category: string = 'context'): void {
        if (!content || !content.trim()) return;
        const wrapped = fenceUntrusted(content, key);
        if (!wrapped) return;
        this._add(key, label, wrapped, { category, required: false });
    }

    /**
     * Co zostało otwarte w poprzedniej rozmowie tego agenta. Opis i data stoją PRZED ogrodzeniem,
     * bo to słowa wtyczki; sam tekst pochodzi z rozmowy i stoi w ogrodzeniu.
     */
    addPreviousConversation(handoff: { text: string; archivedAt: string }): void {
        const fenced = fenceUntrusted(handoff.text, 'previous_conversation');
        if (!fenced) return;
        const dateLocale = getInstructionLocale() === 'pl' ? 'pl-PL' : 'en-US';
        const date = new Date(handoff.archivedAt).toLocaleString(dateLocale,
            { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        this._add('previous_conversation', t('prompt.label.previous_conversation'),
            `${tm('prompt.previous_conversation', { date })}\n${fenced}`, { category: 'context' });
    }

    /**
     * Get full assembled prompt text (enabled sections only).
     */
    getPrompt(): string {
        return [...this.sections.values()]
            .filter(s => s.enabled)
            .map(s => s.content)
            .join('\n\n');
    }

    /**
     * Get section metadata for Prompt Inspector UI (labels in UI language, content in instruction language).
     */
    getSections() {
        return [...this.sections.entries()].map(([key, data]) => ({
            key,
            label: data.label,
            tokens: data.tokens,
            enabled: data.enabled,
            required: data.required,
            category: data.category,
            content: data.content,
            editable: key === 'user_rules' || key === 'mobile_environment',
        }));
    }

    /**
     * Get token breakdown of enabled sections.
     */
    getTokenBreakdown() {
        const sections = this.getSections().filter(s => s.enabled);
        return {
            total: sections.reduce((sum, s) => sum + s.tokens, 0),
            sections: sections.map(s => ({ key: s.key, label: s.label, tokens: s.tokens })),
        };
    }

    /**
     * Toggle a section on/off. Cannot toggle required sections off.
     * Supports legacy section keys that have a v2.8 equivalent (e.g. `delegate_guide` -> `delegation`).
     */
    toggleSection(key: string, enabled: boolean): boolean {
        const resolvedKey = currentSectionKey(key);
        const section = this.sections.get(resolvedKey);
        if (!section) return false;
        if (section.required && !enabled) return false;
        section.enabled = enabled;
        return true;
    }

    /**
     * Apply disabled sections from user settings. Unknown/retired keys are ignored.
     */
    applyDisabledSections(disabledKeys: string[] = []): void {
        for (const key of disabledKeys) {
            this.toggleSection(key, false);
        }
    }

    // ═══════════════════════════════════════════
    // INTERNAL: Section builders
    // ═══════════════════════════════════════════

    _add(key: string, label: string, content: string, opts: { required?: boolean; category?: string } = {}): void {
        if (!content || !content.trim()) return;
        const trimmed = content.trim();
        this.sections.set(key, {
            key,
            label,
            content: trimmed,
            _tokens: null,
            get tokens(): number {
                if (this._tokens === null) this._tokens = getTokenCount(trimmed);
                return this._tokens;
            },
            enabled: true,
            required: opts.required || false,
            category: opts.category || 'core',
        });
    }

    _buildCore(agent: PromptAgent): string {
        const langKey = agent.language === 'pl'
            ? 'prompt.core.language_pl'
            : agent.language === 'en'
                ? 'prompt.core.language_en'
                : 'prompt.core.language_auto';
        return tm('prompt.core', {
            name: agent.name,
            language_rule: tm(langKey),
        });
    }

    _buildMemorySection(
        overrides: PromptOverrides,
        globalDefaults: PromptGlobalDefaults,
        ctx: PromptContext,
    ): string {
        const proactiveOff = isProactiveMemoryDisabled(overrides, globalDefaults);
        const middle = proactiveOff
            ? tm('prompt.section.memory.on_request_only')
            : tm('prompt.section.memory.proactive', { right_now: resolveRightNowSectionName(ctx.memoryContext) });
        return [
            tm('prompt.section.memory.intro'),
            middle,
            tm('prompt.section.memory.outro') + (proactiveOff ? '' : tm('prompt.section.memory.correct')),
        ].join('\n');
    }

    _buildDelegationSection(hasTeam: boolean, canAnswer: boolean): string {
        const lines = [tm('prompt.section.delegation')];
        if (hasTeam) lines.push(tm('prompt.delegate.choose_team'));
        if (canAnswer) lines.push(tm('prompt.section.delegation_question'));
        return lines.join('\n');
    }

    _buildUserRules(
        agent: PromptAgent,
        ctx: PromptContext,
        artifactLocale: string,
        opts: CollectUserRulesOptions,
    ): string {
        const parts: string[] = [];
        const profileRules = typeof agent.agentRules === 'string' ? agent.agentRules.trim() : '';
        if (profileRules && !isSectionDisabled('permissions', opts.disabledSections)) {
            parts.push(fillSectionNames(profileRules, artifactLocale));
        }

        const collected = collectUserRules(agent.promptOverrides, ctx.promptDefaults, opts);
        for (const block of collected) {
            parts.push(fillSectionNames(block.text, artifactLocale));
        }

        if (parts.length === 0) return '';
        return `${tm('prompt.heading.user_rules')}\n${parts.join('\n\n')}`;
    }

    _buildWorkspace(agent: PromptAgent, ctx: PromptContext): string {
        const lines: string[] = [tm('prompt.heading.workspace')];
        const focusEntries = expandFocusEntries(agent.focusFolders, ctx.vaultGroups);
        const seesWholeVault = AccessGuard.seesWholeVault(agent);
        if (focusEntries.length > 0) {
            if (seesWholeVault) {
                lines.push(tm('prompt.env.priority_header'));
                lines.push(tm('prompt.env.priority_desc'));
            } else {
                lines.push(tm('prompt.env.whitelist_header'));
                lines.push(tm('prompt.env.whitelist_desc'));
            }

            lines.push('');
            for (const folder of focusEntries) {
                const path = folder.path;
                const access = folder.access || 'readwrite';
                const icon = access === 'read' ? '👁️' : '📝';
                const label = access === 'read' ? tm('prompt.env.access_read') : tm('prompt.env.access_readwrite');
                const normalizedKey = path.replace(/[/\\]+$/, '');
                const desc = ctx.vaultMapDescriptions?.[path]
                    || ctx.vaultMapDescriptions?.[normalizedKey]
                    || ctx.vaultMapDescriptions?.[`${normalizedKey}/`];
                const descPart = desc ? ` - ${desc}` : '';
                lines.push(`- ${icon} **${path}** [${label}]${descPart}`);
            }
        } else {
            lines.push(tm(seesWholeVault ? 'prompt.env.full_access' : 'prompt.env.no_access'));
        }

        return lines.join('\n');
    }

    _buildTeamData(ctx: PromptContext): string {
        if (!ctx.delegateList?.length) return '';
        const entries = ctx.delegateList.map(member => {
            const type = member.type === 'strategist' ? ` [${tm('prompt.dt.expert')}]` : '';
            return `- ${member.name}${type}${member.description ? ': ' + member.description : ''}`;
        });
        return [tm('prompt.dt.your_subagents') + ':', ...entries].join('\n');
    }

    _buildMailAgentsData(agent: PromptAgent, ctx: PromptContext): string {
        if (!ctx.agentList || ctx.agentList.length === 0) return '';
        const others = ctx.agentList.filter(a => (typeof a === 'string' ? a : a.name) !== agent.name);
        if (others.length === 0) return '';
        const desc = others.map(a => {
            if (typeof a === 'string') return a;
            return a.description ? `${a.name} (${a.description})` : a.name;
        }).join(', ');
        return `- ${tm('prompt.dt.agents')}: ${desc}`;
    }
}
