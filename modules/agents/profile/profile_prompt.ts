/**
 * Prompt tab - inspector and editor for system prompt composition.
 */
import { Notice } from 'obsidian';
import { HiddenFileEditorModal } from './HiddenFileEditorModal.js';
import { StartPromptGeneratorModal } from './StartPromptGeneratorModal.js';
import { UiIcons, setSvg, setSvgLabel } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { mergeDisabledPromptSections } from '../Agent.js';
import { isSectionDisabled, sectionAliases } from '../../prompts/index.js';
import {
    hasLegacyVersions,
    readFactoryFingerprint,
    renderLegacyVersions,
    renderWorkPromptEditor,
    setFactoryFingerprint,
} from './prompt_rules_ui.js';
import type { PromptRuleBag, WorkPromptKey } from './prompt_rules_ui.js';
import type { ProfileCtx } from './profile_types.js';

/** Matches PromptBuilder.getSections()'s inline object shape (modules/prompts/PromptBuilder.ts). */
type PromptSection = { key: string; label: string; tokens: number; enabled: boolean; required: boolean; category: string; content: string; editable: boolean };
/** TS-boundary: `plugin.env.settings.pkmAssistant` fields this file reads - open user-config bag. */
type PkmPromptSettings = { disabledPromptSections?: string[]; promptDefaults?: Record<string, unknown>; extendedPromptRules?: boolean };
/** TS-boundary: formData.prompt_overrides is an open user-config bag (Record<string, unknown>) -
 * these are the fields this file actually reads/writes on it. */
type PromptOverridesBag = Record<string, unknown> & { disabledSections?: string[] };

/**
 * @param {Object} ctx - shared context
 * @param {HTMLElement} el
 */
export async function renderPromptTab(ctx: ProfileCtx, el: HTMLElement) {
    const subTabBar = el.createDiv({ cls: 'cs-profile-tabs cs-profile-tabs--2col' });

    const inspectorBtn = subTabBar.createEl('button', {
        cls: `cs-profile-tab ${ctx.activePromptSubTab === 'inspector' ? 'cs-profile-tab--active' : ''}`
    });
    setSvg(inspectorBtn.createSpan(), UiIcons.eye(14));
    inspectorBtn.createSpan({ text: t('profile.prompt.inspector') });

    const editorBtn = subTabBar.createEl('button', {
        cls: `cs-profile-tab ${ctx.activePromptSubTab === 'editor' ? 'cs-profile-tab--active' : ''}`
    });
    setSvg(editorBtn.createSpan(), UiIcons.edit(14));
    editorBtn.createSpan({ text: t('profile.prompt.editor') });

    const subContent = el.createDiv();

    async function renderSubContent() {
        subContent.empty();
        if (ctx.activePromptSubTab === 'inspector') {
            await _renderPromptInspector(ctx, subContent);
        } else {
            _renderPromptEditor(ctx, subContent);
        }
    }

    for (const [btn, key] of [[inspectorBtn, 'inspector'], [editorBtn, 'editor']] as Array<[HTMLButtonElement, 'inspector' | 'editor']>) {
        btn.addEventListener('click', () => {
            ctx.activePromptSubTab = key;
            subTabBar.querySelectorAll('.cs-profile-tab').forEach((t: Element) => t.classList.remove('cs-profile-tab--active'));
            btn.classList.add('cs-profile-tab--active');
            void renderSubContent();
        });
    }

    await renderSubContent();
}

async function _renderPromptInspector(ctx: ProfileCtx, el: HTMLElement) {
    const { agent, formData, plugin, agentManager } = ctx;
    if (!agent) {
        el.createEl('p', { text: t('profile.prompt.save_to_inspect'), cls: 'setting-item-description' });
        return;
    }

    const getExtraContext = () => {
        const pkm = (plugin.env?.settings?.pkmAssistant || {}) as PkmPromptSettings;
        return {
            disabledPromptSections: mergeDisabledPromptSections(
                pkm.disabledPromptSections,
                formData.prompt_overrides?.disabledSections,
            ),
        };
    };

    _renderStartPromptBanner(ctx, el);

    const budgetEl = el.createDiv({ cls: 'cs-prompt-budget' });
    const totalTokensEl = budgetEl.createEl('strong', { text: '...' });
    const totalCountEl = budgetEl.createSpan({ text: '...', cls: 'setting-item-description' });
    const budgetBarEl = budgetEl.createDiv({ cls: 'cs-prompt-budget__bar' });

    const categories = {
        core:     { label: t('profile.prompt.core'),              dot: UiIcons.diamond?.(10) || '◆' },
        behavior: { label: t('profile.prompt.behavior'),          dot: UiIcons.compass?.(10) || '◈' },
        rules:    { label: t('profile.prompt.rules'),              dot: UiIcons.shield?.(10) || '◇' },
        context:  { label: t('profile.prompt.dynamic_context'), dot: UiIcons.layers?.(10) || '◎' },
    };

    let allSections: PromptSection[] = [];
    const catTokenEls = new Map<string, HTMLSpanElement>();

    const updateTokenDisplays = () => {
        let total = 0, enabledCount = 0;
        for (const s of allSections) {
            if (s.enabled) { total += s.tokens; enabledCount++; }
        }
        totalTokensEl.textContent = `${total.toLocaleString()} tok`;
        totalCountEl.textContent = t('profile.prompt.sections_count', { enabled: enabledCount, total: allSections.length });
        const pct = Math.min(100, (total / 8000) * 100);
        budgetBarEl.style.setProperty('--budget-pct', `${pct}%`);
        budgetBarEl.className = `cs-prompt-budget__bar${pct > 80 ? ' cs-prompt-budget__bar--warn' : ''}`;
        for (const [catKey, catTokEl] of catTokenEls) {
            const catTotal = allSections.filter(s => s.category === catKey && s.enabled)
                .reduce((sum, s) => sum + s.tokens, 0);
            catTokEl.textContent = `${catTotal.toLocaleString()} tok`;
        }
    };

    const bodyEl = el.createDiv();

    try {
        const data = await agentManager.getPromptInspectorDataForAgent(formData.name, getExtraContext());
        allSections = data.sections || [];

        if (!allSections.length) {
            bodyEl.createEl('p', { text: t('profile.prompt.no_sections'), cls: 'setting-item-description' });
            updateTokenDisplays();
            return;
        }

        for (const [catKey, catDef] of Object.entries(categories)) {
            const catSections = allSections.filter(s => s.category === catKey);
            if (!catSections.length) continue;

            const groupEl = bodyEl.createDiv({ cls: 'cs-prompt-category' });
            const catHeader = groupEl.createDiv({ cls: 'cs-prompt-category__header' });
            setSvgLabel(catHeader.createSpan(), catDef.dot, catDef.label);
            // Bez tekstu startowego - `updateTokenDisplays()` (linia niżej, ta sama tura wykonania,
            // przed jakimkolwiek repaintem) i tak zaraz wpisze `${n.toLocaleString()} tok` (ten sam
            // wzorzec co reszta pliku); placeholder "0 tok" nigdy nie był widoczny na ekranie.
            const catTokenEl = catHeader.createSpan({ cls: 'setting-item-description' });
            catTokenEls.set(catKey, catTokenEl);

            for (const section of catSections) {
                _renderInspectorRow(ctx, groupEl, section, updateTokenDisplays);
            }
        }

        updateTokenDisplays();
    } catch (e: unknown) {
        bodyEl.createEl('p', { text: t('profile.prompt.error', { error: (e as Error).message }), cls: 'setting-item-description' });
    }

    // Footer
    const footerEl = el.createDiv({ cls: 'cs-prompt-footer' });

    const previewBtn = footerEl.createEl('button', { cls: 'clickable-icon' });
    setSvg(previewBtn, UiIcons.eye(12));
    previewBtn.appendText(t('profile.prompt.preview_prompt'));
    previewBtn.addEventListener('click', () => {
        void (async () => {
            try {
                const data = await agentManager.getPromptInspectorDataForAgent(formData.name, getExtraContext());
                const fullText = (data.sections || []).filter((s) => s.enabled).map((s) => s.content).join('\n\n');
                // TS-boundary: plugin.app is AppLike (core's minimal node-safe contract);
                // HiddenFileEditorModal wants the real obsidian App, whose workspace/vault
                // members carry concrete class types AppLike's open shape doesn't structurally
                // match in either direction.
                new HiddenFileEditorModal(plugin.app as unknown as ConstructorParameters<typeof HiddenFileEditorModal>[0], '', `System Prompt - ${formData.name}`, fullText, { readOnly: true }).open();
            } catch (e: unknown) { new Notice(t('profile.prompt.error', { error: (e as Error).message })); }
        })();
    });

    const copyBtn = footerEl.createEl('button', { cls: 'clickable-icon' });
    setSvg(copyBtn, UiIcons.copy(12));
    copyBtn.appendText(t('profile.prompt.copy'));
    copyBtn.addEventListener('click', () => {
        void (async () => {
            try {
                const data = await agentManager.getPromptInspectorDataForAgent(formData.name, getExtraContext());
                const fullText = (data.sections || []).filter((s) => s.enabled).map((s) => s.content).join('\n\n');
                await navigator.clipboard.writeText(fullText);
                setSvg(copyBtn, UiIcons.check(12));
                copyBtn.appendText(t('profile.prompt.copied'));
                window.setTimeout(() => { setSvg(copyBtn, UiIcons.copy(12)); copyBtn.appendText(t('profile.prompt.copy')); }, 2000);
            } catch (e: unknown) { new Notice(t('profile.prompt.copy_error') + (e as Error).message); }
        })();
    });
}

/**
 * Baner „Generator promptu startowego" na górze Inspektora.
 *
 * Dlaczego TU, a nie w Personie: Inspektor to miejsce, gdzie user pierwszy raz widzi, z czego
 * składa się prompt - i od razu, że sekcja „KIM JESTEM" jest pusta. Generator wypełnia
 * `formData.personality` (bufor panelu), więc zmiana ląduje w YAML-u dopiero po „Zapisz profil".
 */
function _renderStartPromptBanner(ctx: ProfileCtx, el: HTMLElement) {
    const { formData, plugin, agent } = ctx;
    const card = el.createDiv({ cls: 'cs-prompt-override' });
    const header = card.createDiv({ cls: 'cs-prompt-override__header' });
    setSvg(header.createSpan(), UiIcons.zap(12));
    header.createSpan({ text: ` ${t('profile.start_prompt.title')}` });
    if (!String(formData.personality || '').trim()) {
        header.createSpan({ text: t('profile.start_prompt.badge_empty'), cls: 'cs-prompt-badge cs-prompt-badge--default' });
    }
    card.createEl('p', { text: t('profile.start_prompt.desc'), cls: 'setting-item-description' });

    const btn = card.createEl('button', { cls: 'clickable-icon cs-prompt-override__btn' });
    setSvg(btn, UiIcons.edit(11));
    btn.appendText(t('profile.start_prompt.open'));
    btn.addEventListener('click', () => {
        // TS-boundary: plugin.app is AppLike (core's minimal node-safe contract);
        // StartPromptGeneratorModal wants the real obsidian App, whose workspace/vault members
        // carry concrete class types AppLike's open shape doesn't structurally match in either
        // direction.
        new StartPromptGeneratorModal(plugin.app as unknown as ConstructorParameters<typeof StartPromptGeneratorModal>[0], {
            agentName: agent?.name || formData.name || '',
            currentPersonality: formData.personality,
            onInsert: (text) => {
                formData.personality = text;
                new Notice(t('profile.start_prompt.inserted'));
                void ctx.renderActiveTab();
            }
        }).open();
    });
}

function _renderInspectorRow(ctx: ProfileCtx, parentEl: HTMLElement, section: PromptSection, updateTokenDisplays: () => void) {
    const { formData, plugin } = ctx;
    const po = formData.prompt_overrides as PromptOverridesBag;
    const pkm = (plugin.env?.settings?.pkmAssistant || {}) as PkmPromptSettings;
    const globalDefaults = (pkm.promptDefaults || {}) as PromptRuleBag;

    const rowEl = parentEl.createDiv({ cls: `cs-prompt-row${section.enabled ? '' : ' cs-prompt-row--disabled'}` });

    const cb = rowEl.createEl('input', { type: 'checkbox' });
    cb.checked = section.enabled;
    cb.disabled = section.required;
    if (section.required) cb.title = t('profile.prompt.required_section');

    const isExpanded = ctx.promptExpandedSet.has(section.key);
    const arrow = rowEl.createSpan({ text: isExpanded ? '▾' : '▸', cls: 'cs-prompt-row__arrow' });
    const labelEl = rowEl.createSpan({ text: section.label, cls: 'cs-prompt-row__label' });

    const hasAgentRules = section.editable && section.key === 'user_rules'
        && (formData.agent_rules || '').trim().length > 0;
    const hasAgentLegacy = section.editable && section.key === 'user_rules'
        && hasLegacyVersions('agent', po);
    const hasAgentMobile = section.editable && section.key === 'mobile_environment'
        && typeof po.mobile_environment === 'string' && po.mobile_environment.trim().length > 0;
    const hasGlobalRules = section.editable && section.key === 'user_rules'
        && ((typeof globalDefaults.user_rules === 'string' && globalDefaults.user_rules.trim().length > 0)
            || hasLegacyVersions('global', globalDefaults));
    const hasGlobalMobile = section.editable && section.key === 'mobile_environment'
        && typeof globalDefaults.mobile_environment === 'string' && globalDefaults.mobile_environment.trim().length > 0;

    if (hasAgentRules || hasAgentLegacy || hasAgentMobile) {
        rowEl.createSpan({ text: t('profile.prompt.agent_badge'), cls: 'cs-prompt-badge cs-prompt-badge--agent' });
    } else if (hasGlobalRules || hasGlobalMobile) {
        rowEl.createSpan({ text: t('profile.prompt.global_badge'), cls: 'cs-prompt-badge cs-prompt-badge--global' });
    }

    const tokEl = rowEl.createSpan({
        text: section.enabled ? `${section.tokens.toLocaleString()} tok` : '-',
        cls: 'cs-prompt-row__tokens'
    });

    const expandEl = parentEl.createDiv({ cls: 'cs-prompt-expand' });
    expandEl.classList.toggle('cs-collapsed', !isExpanded);

    cb.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!Array.isArray(po.disabledSections)) po.disabledSections = [];
        // Toggling a section also clears old stored names of the same section (e.g. the dried
        // `delegate_guide` next to today's `delegation`), so re-enabling really re-enables it.
        const aliases = sectionAliases(section.key);
        if (section.enabled) {
            po.disabledSections = po.disabledSections.filter((k: unknown) => typeof k === 'string' && !aliases.includes(k));
            if (!po.disabledSections.includes(section.key)) po.disabledSections.push(section.key);
            section.enabled = false;
            rowEl.classList.add('cs-prompt-row--disabled');
            tokEl.textContent = '-';
        } else {
            po.disabledSections = po.disabledSections.filter((k: unknown) => typeof k === 'string' && !aliases.includes(k));
            section.enabled = true;
            rowEl.classList.remove('cs-prompt-row--disabled');
            tokEl.textContent = `${section.tokens.toLocaleString()} tok`;
        }
        updateTokenDisplays();
    });

    const toggleExpand = () => {
        if (expandEl.classList.contains('cs-collapsed')) {
            ctx.promptExpandedSet.add(section.key);
            expandEl.classList.remove('cs-collapsed');
            arrow.textContent = '▾';
            if (!expandEl.dataset.rendered) {
                const pre = expandEl.createEl('pre', { cls: 'cs-prompt-preview' });
                pre.textContent = section.content || t('profile.prompt.no_content');
                if (section.editable && section.key === 'user_rules') {
                    const hint = expandEl.createEl('p', { text: t('profile.prompt.edit_in_editor'), cls: 'cs-prompt-expand__hint' });
                    hint.addEventListener('click', () => {
                        ctx.activePromptSubTab = 'editor';
                        void ctx.renderActiveTab();
                    });
                }
                expandEl.dataset.rendered = 'true';
            }
        } else {
            ctx.promptExpandedSet.delete(section.key);
            expandEl.classList.add('cs-collapsed');
            arrow.textContent = '▸';
        }
    };
    arrow.addEventListener('click', toggleExpand);
    labelEl.addEventListener('click', toggleExpand);
}

function _renderPromptEditor(ctx: ProfileCtx, el: HTMLElement) {
    const { formData, plugin } = ctx;
    const po = formData.prompt_overrides as PromptRuleBag;
    const pkm = (plugin.env?.settings?.pkmAssistant || {}) as PkmPromptSettings;
    const globalDisabled = Array.isArray(pkm.disabledPromptSections)
        ? pkm.disabledPromptSections.filter((item): item is string => typeof item === 'string')
        : [];
    const agentDisabled = Array.isArray(po.disabledSections)
        ? po.disabledSections.filter((item): item is string => typeof item === 'string')
        : [];
    const clearAgentDisabledKey = (key: string) => {
        if (Array.isArray(po.disabledSections) && po.disabledSections.includes(key)) {
            po.disabledSections = po.disabledSections.filter(item => item !== key);
        }
    };

    // Your rules for this agent
    const rulesHead = el.createDiv({ cls: 'cs-section-head' });
    setSvg(rulesHead, UiIcons.shield(14));
    rulesHead.createSpan({ text: t('profile.prompt.agent_special_rules') });
    el.createEl('p', { text: t('profile.prompt.rules_desc'), cls: 'setting-item-description' });

    const rulesTextarea = el.createEl('textarea', {
        placeholder: t('profile.prompt.rules_placeholder'),
        cls: 'cs-prompt-textarea'
    });
    rulesTextarea.value = formData.agent_rules;
    rulesTextarea.addEventListener('change', () => { formData.agent_rules = rulesTextarea.value.trim(); });

    if ((formData.agent_rules || '').trim()) {
        if (isSectionDisabled('permissions', globalDisabled)) {
            el.createEl('p', {
                text: t('profile.prompt.agent_rules_disabled_globally'),
                cls: 'setting-item-description',
            });
        } else if (isSectionDisabled('permissions', agentDisabled)) {
            const disabledNote = el.createEl('p', {
                text: t('profile.prompt.agent_rules_disabled'),
                cls: 'setting-item-description',
            });
            const enableBtn = el.createEl('button', {
                text: t('settings.prompt_legacy_enable'),
                cls: 'cs-prompt-legacy-btn cs-prompt-legacy-btn--primary',
            });
            enableBtn.addEventListener('click', () => {
                clearAgentDisabledKey('permissions');
                disabledNote.remove();
                enableBtn.remove();
            });
        }
    }

    // Older versions of this agent (saved with the profile)
    const hasTeam = (formData.sub_agents || []).some(s => s.active !== false);
    renderLegacyVersions(el, {
        scope: 'agent',
        bag: po,
        disabledSections: agentDisabled,
        globalDisabledSections: globalDisabled,
        hasTeam,
        extendedPromptRules: pkm.extendedPromptRules === true,
        clearDisabledKey: clearAgentDisabledKey,
        persist: () => { /* saved with the profile */ },
        rerender: () => ctx.renderActiveTab(),
    });

    // ── Prompty robocze per agent ──
    _renderWorkPrompts(ctx, el);
}

/**
 * Prompty robocze agenta: kompresja / zapis / dedup / streszczenia / rama suba.
 * Puste = resolver bierze global (Settings→Prompt) lub factory. Reset = wyczyść override.
 * Ostrzeżenie o kontrakcie przy compression/save/archive (parsery: MEMORY_CANDIDATES fence,
 * JSON new_notes, {{LEVEL}}). Sloty promptów artefaktów jeszcze nie budujemy.
 */
function _renderWorkPrompts(ctx: ProfileCtx, el: HTMLElement) {
    const { formData } = ctx;

    const head = el.createDiv({ cls: 'cs-section-head' });
    setSvg(head, UiIcons.edit(14));
    head.createSpan({ text: t('profile.prompt.work_prompts') });
    el.createEl('p', { text: t('profile.prompt.work_prompts_desc'), cls: 'setting-item-description' });

    const defs: Array<{ key: WorkPromptKey; label: string; warn?: string }> = [
        { key: 'compression_prompt', label: `🗜️ ${t('profile.prompt.wp_compression')}`, warn: t('profile.prompt.contract_warning') },
        { key: 'save_session_prompt', label: `💾 ${t('profile.prompt.wp_save')}`, warn: t('profile.prompt.contract_warning') },
        { key: 'archive_prompt', label: `🔀 ${t('profile.prompt.wp_archive')}`, warn: t('profile.prompt.contract_warning') },
        { key: 'summary_prompt', label: `📚 ${t('profile.prompt.wp_summary')}` },
        { key: 'subagent_frame_prompt', label: `🖼️ ${t('profile.prompt.wp_subframe')}` },
    ];

    for (const def of defs) {
        renderWorkPromptEditor(el, {
            key: def.key,
            label: def.label,
            warn: def.warn,
            cardClass: 'cs-prompt-override--profile',
            value: formData[def.key] || '',
            storedFingerprint: readFactoryFingerprint(formData.prompt_overrides, def.key),
            onValue: (value) => { formData[def.key] = value; },
            onFingerprint: (fingerprint) => {
                setFactoryFingerprint(formData.prompt_overrides, def.key, fingerprint);
            },
            persist: () => { /* saved with the profile */ },
        });
    }
}
