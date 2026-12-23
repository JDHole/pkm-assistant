/**
 * Autonomia rozmowy, okienka rzędu na TELEFONIE (autonomia, narzędzia, uprawnienia) i blok `ask_user`.
 * Komputer i tablet mają okienka z `popover.ts`; tryby, zestawy i przełączniki są wspólne (`consentOptions.ts`).
 * Methods mixed into ChatView.prototype.
 */
import { Notice } from 'obsidian';
import { SkinManager, UiIcons, setSvg } from '../../crystal-soul/index.js';
import { AUTONOMY_MODES, normalizeAutonomy, docOf } from '../../../core/index.js';
import { TOOL_INFO } from '../../ui-components/index.js';
import { log } from '../../../core/utils/Logger.js';
import { t } from '../../../core/i18n/index.js';
import { buildToolPopoverEntries } from './toolPopoverEntries.js';
import { activeConsentAgent, applyPreset, autonomyIcon, permissionPresets, permissionSwitches } from './consentOptions.js';
// KANONICZNY klucz zakładki - `chat_tabs.ts` ostrzega w JSDoc `_tabKey` że druga kopia tej
// samej formuły = wynik suba (albo tu: zapis autonomii) trafiałby do złej zakładki, gdy
// tożsamość zakładki się kiedyś rozszerzy.
import { _tabKey } from './chat_tabs.js';
// Receiver mixina = ZŁOŻONY widok (`ChatViewLike`: klasa + osiem paczek mixinów).
import type { ChatTab, ChatViewLike } from './chatViewShape.js';
import { conversationAgent } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';
import type { AutonomyMode } from '../../../core/index.js';
import { findOpenSubQuestion } from './subQuestionView.js';

interface AskUserToolCall {
    /** Argumenty wywołania: string JSON albo już sparsowany obiekt — zależnie od dostawcy. */
    arguments?: unknown;
}

interface AskUserArguments {
    question?: string;
    options?: string[];
    context?: string;
    question_id?: string;
}

// ══════════════════════════════════════════════════════════════════════════
// AUTONOMIA - per-czat: czy agent PYTA zanim zrobi to, co mu wolno.
// Niezależna oś od uprawnień. Zmiana NIE wstrzykuje wiadomości do rozmowy (polityka UI,
// model o niej nie wie).
// ══════════════════════════════════════════════════════════════════════════

export function _getAutonomyIcon(autonomyId: AutonomyMode, size = 16): string {
    return autonomyIcon(autonomyId, size);
}

/** Refresh the autonomy button label + icon from this.currentAutonomy. */
export function _updateAutonomyButton(this: ChatViewLike): void {
    if (!this._autonomyBtn) return;
    const label = t(`autonomy.${this.currentAutonomy}`);
    setSvg(this._autonomyBtn, this._getAutonomyIcon(this.currentAutonomy, 12));
    this._autonomyBtn.createSpan({ text: label });
    this._autonomyBtn.setAttribute('aria-label', t('chat.autonomy', { label }));
}

/**
 * Apply an autonomy change. Unlike the old mode change, this does NOT inject any system
 * message into the conversation — autonomy is a UI-only policy the model never sees.
 */
export function _applyAutonomyChange(this: ChatViewLike, newAutonomy: unknown): void {
    const normalized = normalizeAutonomy(newAutonomy);
    this.currentAutonomy = normalized;
    if (this.plugin) this.plugin.currentAutonomy = normalized;
    // Persist onto the active tab's stored state so tab switches restore it.
    const activeTab = this.chatTabs?.find((t: ChatTab) => t.isActive);
    const activeKey = _tabKey(activeTab) || null;
    const state = activeKey
        ? this._agentStates?.get(activeKey)
        : null;
    if (state) state.autonomy = normalized;
    this._updateAutonomyButton();
    this._refreshComposer?.();
    log.info('Chat', `Autonomy changed → ${normalized}`);
}

/** Toggle the autonomy selector popover (3 states with one-line descriptions). */
export function _toggleAutonomyPopover(this: ChatViewLike): void {
    if (this._autonomyPopover) {
        this._autonomyPopover.remove();
        this._autonomyPopover = null;
        return;
    }

    const popover = createDiv();
    popover.className = 'cs-mode-popover cs-autonomy-popover';

    for (const id of AUTONOMY_MODES) {
        const item = createDiv();
        item.className = 'cs-mode-popover-item';
        if (id === this.currentAutonomy) item.classList.add('active');

        const head = createDiv();
        head.className = 'cs-autonomy-popover__head';
        setSvg(head.createSpan(), this._getAutonomyIcon(id, 14));
        head.createSpan({ text: t(`autonomy.${id}`) });

        const desc = createDiv();
        desc.className = 'cs-autonomy-popover__desc';
        desc.textContent = t(`autonomy.${id}.desc`);

        item.appendChild(head);
        item.appendChild(desc);
        item.addEventListener('click', () => {
            this._applyAutonomyChange(id);
            // Telefon chowa napis trybu, więc o zmianie mówi powiadomienie.
            new Notice(t('chat.popover.autonomy', { label: t(`autonomy.${id}`) }));
            popover.remove();
            this._autonomyPopover = null;
        });
        popover.appendChild(item);
    }

    this._autonomyBtn.appendChild(popover);
    this._autonomyPopover = popover;

    // Dokument okna popovera (popout ma własny); ten sam do zdjęcia nasłuchu.
    const doc = docOf(popover);
    const closeHandler = (e: MouseEvent) => {
        if (!popover.contains(e.target as Node | null) && !this._autonomyBtn.contains(e.target as Node | null)) {
            popover.remove();
            this._autonomyPopover = null;
            doc.removeEventListener('click', closeHandler);
        }
    };
    window.setTimeout(() => doc.addEventListener('click', closeHandler), 0);
}

/**
 * Toggle the tools popover.
 */
export function _toggleToolsPopover(this: ChatViewLike, btn: HTMLElement): void {
    if (this._toolsPopover) {
        this._toolsPopover.remove();
        this._toolsPopover = null;
        return;
    }

    const agent = activeConsentAgent(this);
    // Lista = ŻYWY rejestr (co da się TERAZ wywołać), nie klucze TOOL_INFO (mapa ikon/etykiet
    // dla renderu historii - celowo trzyma wpisy dla narzędzi, których już nie ma w rejestrze).
    // `TOOL_INFO` tu tylko dostarcza ikonę/etykietę per nazwa; nazwa bez wpisu (nowe narzędzie,
    // tool z zewnętrznego serwera MCP) dostaje fallback.
    const registryNames: string[] = this.plugin?.toolRegistry?.getAllToolNames?.() ?? [];
    const entries = buildToolPopoverEntries(
        registryNames,
        agent?.disabled_tools,
        TOOL_INFO,
    );

    const popover = createDiv();
    popover.className = 'cs-tools-popover';

    for (const entry of entries) {
        const toolName = entry.name;
        const item = createEl('button');
        item.className = 'cs-tools-popover__item';
        // toolName can come from an external MCP server — text node, never markup.
        setSvg(item, entry.icon ? entry.icon() : UiIcons.tool(14));
        item.createSpan({ text: entry.label });
        item.createSpan({ cls: 'cs-tools-popover__item-name', text: toolName });
        item.addEventListener('click', () => {
            this._showInputField();
            const ta = this.input_area;
            const pos = ta.selectionStart;
            const val = ta.value;
            ta.value = val.slice(0, pos) + toolName + val.slice(pos);
            ta.selectionStart = ta.selectionEnd = pos + toolName.length;
            ta.focus();
            popover.remove();
            this._toolsPopover = null;
        });
        popover.appendChild(item);
    }

    btn.appendChild(popover);
    this._toolsPopover = popover;

    // Dokument okna popovera (popout ma własny); ten sam do zdjęcia nasłuchu.
    const doc = docOf(popover);
    const closeHandler = (e: MouseEvent) => {
        if (!popover.contains(e.target as Node | null) && !btn.contains(e.target as Node | null)) {
            popover.remove();
            this._toolsPopover = null;
            doc.removeEventListener('click', closeHandler);
        }
    };
    window.setTimeout(() => doc.addEventListener('click', closeHandler), 0);
}

/**
 * Toggle the permissions popover.
 */
export function _togglePermPopover(this: ChatViewLike): void {
    if (this._permPopover) {
        this._permPopover.remove();
        this._permPopover = null;
        return;
    }

    const agent = activeConsentAgent(this);
    if (!agent) return;

    const popover = createDiv();
    popover.className = 'cs-perm-popover';

    // Header
    const header = createDiv();
    header.className = 'cs-perm-popover__head';
    setSvg(header, UiIcons.shield(12));
    header.createSpan({ text: t('chat.popover.permissions') });
    popover.appendChild(header);

    // Presets
    const presets = createDiv();
    presets.className = 'cs-perm-popover__presets';
    for (const preset of permissionPresets(11)) {
        const btn = createEl('button');
        btn.className = `cs-perm-popover__preset cs-perm-popover__preset--${preset.id}`;
        setSvg(btn, preset.icon);
        btn.createSpan({ text: preset.label });
        btn.addEventListener('click', () => {
            applyPreset(this, agent, preset.id);
            this._permPopover?.remove();
            this._permPopover = null;
            this._togglePermPopover();
        });
        presets.appendChild(btn);
    }
    popover.appendChild(presets);

    // Separator
    const sep = createDiv();
    sep.className = 'cs-perm-popover__sep';
    popover.appendChild(sep);

    for (const option of permissionSwitches(this, agent, 11)) {
        const rowEl = createDiv();
        rowEl.className = 'cs-perm-popover__row';

        const labelEl = createDiv();
        labelEl.className = 'cs-perm-popover__label';
        setSvg(labelEl, option.icon);
        labelEl.createSpan({ text: option.label });

        let on = option.on;
        const toggle = createDiv();
        toggle.className = 'cs-perm-toggle' + (on ? ' cs-perm-toggle--on' : '');
        const thumb = createDiv();
        thumb.className = 'cs-perm-toggle__thumb';
        toggle.appendChild(thumb);

        toggle.addEventListener('click', () => {
            if (option.locked) {
                new Notice(option.locked);
                return;
            }
            on = !on;
            option.set(on);
            toggle.classList.toggle('cs-perm-toggle--on', on);
        });

        rowEl.appendChild(labelEl);
        rowEl.appendChild(toggle);
        popover.appendChild(rowEl);
    }

    this._permBtn.appendChild(popover);
    this._permPopover = popover;

    // Dokument okna popovera (popout ma własny); ten sam do zdjęcia nasłuchu.
    const doc = docOf(popover);
    const closeHandler = (e: MouseEvent) => {
        if (!popover.contains(e.target as Node | null) && !this._permBtn.contains(e.target as Node | null)) {
            popover.remove();
            this._permPopover = null;
            doc.removeEventListener('click', closeHandler);
        }
    };
    window.setTimeout(() => doc.addEventListener('click', closeHandler), 0);
}

/**
 * Render an inline ask_user question block with clickable options.
 */
export function _renderAskUserBlock(
    this: ChatViewLike,
    toolCall: AskUserToolCall,
    _container: HTMLElement,
    channel: import('../../tools/index.js').AskUserChannel,
): HTMLDivElement {
    // TS-boundary: argumenty wywołania narzędzia pochodzą od modelu — string JSON albo obiekt;
    // render czyta z nich wyłącznie trzy pola opisane w `AskUserArguments`.
    let args: AskUserArguments = toolCall.arguments as AskUserArguments;
    if (typeof args === 'string') {
        try { args = JSON.parse(args) as AskUserArguments; } catch { args = {}; }
    }
    const question = args.question || 'Agent pyta...';
    const options = args.options || [];
    const context = args.context || '';
    const subQuestion = findOpenSubQuestion(this.plugin?.subTaskRegistry, args.question_id, channel.state.owner);

    const block = createDiv();
    block.addClass('cs-ask-user');

    // Header
    const head = block.createDiv({ cls: 'cs-ask-user__head' });
    const iconEl = head.createSpan({ cls: 'cs-ask-user__icon' });
    setSvg(iconEl, UiIcons.question(14));
    head.createSpan({ text: subQuestion ? t('chat.sub_question.from', { name: subQuestion.question.name }) : t('chat.popover.question'), cls: 'cs-ask-user__label' });
    if (subQuestion) {
        block.addClass('cs-ask-user--sub-question');
        if (subQuestion.task) head.createSpan({ text: t('chat.sub_question.task', { task: subQuestion.task }), cls: 'cs-ask-user__task' });
        block.createDiv({ text: subQuestion.question.text, cls: 'cs-ask-user__sub-question' });
    }

    if (context) {
        block.createDiv({ text: context, cls: 'cs-ask-user__context' });
    }

    block.createDiv({ text: question, cls: subQuestion ? 'cs-ask-user__context' : 'cs-ask-user__question' });

    // Options
    const optionsWrap = block.createDiv({ cls: 'cs-ask-user__options' });
    let selectedOption: string | null = null;

    for (const opt of options) {
        const optBtn = optionsWrap.createEl('button', { text: opt, cls: 'cs-ask-user__opt' });
        optBtn.addEventListener('click', () => {
            optionsWrap.querySelectorAll<HTMLButtonElement>('.cs-ask-user__opt').forEach(b => b.removeClass('selected'));
            optBtn.addClass('selected');
            selectedOption = opt;
            customInput.value = '';
        });
    }

    // Custom input
    const customRow = block.createDiv({ cls: 'cs-ask-user__custom' });
    const customInput = customRow.createEl('input', {
        type: 'text',
        placeholder: t('chat.custom_answer'),
        cls: 'cs-ask-user__input'
    });
    customInput.addEventListener('input', () => {
        if (customInput.value.trim()) {
            optionsWrap.querySelectorAll<HTMLButtonElement>('.cs-ask-user__opt').forEach(b => b.removeClass('selected'));
            selectedOption = null;
        }
    });

    // Submit
    const submitBtn = (subQuestion ? customRow : block).createEl('button', { text: t('chat.popover.answer'), cls: 'cs-ask-user__submit' });

    // Notify user
    {
        const activeAgent = conversationAgent<Agent>(this);
        const agentColor = SkinManager.getAgentColor(activeAgent || 'default');
        this.plugin.showCrystalNotice(
            t('chat.popover.waiting', { emoji: activeAgent?.emoji || '◆', name: activeAgent?.name || 'Agent' }),
            { type: 'agent', timeout: 6000, agentColor }
        );
    }

    submitBtn.addEventListener('click', () => {
        const answer = customInput.value.trim() || selectedOption || (options.length > 0 ? options[0] : 'OK');
        submitBtn.disabled = true;
        submitBtn.textContent = t('chat.popover.sent');
        customInput.disabled = true;
        optionsWrap.querySelectorAll<HTMLButtonElement>('.cs-ask-user__opt').forEach(b => { b.disabled = true; });
        block.createDiv({ text: t('chat.popover.answer_response', { answer }), cls: 'cs-ask-user__answer' });
        channel.answer(answer);
    });

    return block;
}
