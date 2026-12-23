/**
 * Autonomia rozmowy i blok `ask_user`. Okienka rzędu pod polem składa `composerBar.ts`.
 * Methods mixed into ChatView.prototype.
 */
import { SkinManager, UiIcons, setSvg } from '../../crystal-soul/index.js';
import { normalizeAutonomy } from '../../../core/index.js';
import { log } from '../../../core/utils/Logger.js';
import { t } from '../../../core/i18n/index.js';
// KANONICZNY klucz zakładki - `chat_tabs.ts` ostrzega w JSDoc `_tabKey` że druga kopia tej
// samej formuły = wynik suba (albo tu: zapis autonomii) trafiałby do złej zakładki, gdy
// tożsamość zakładki się kiedyś rozszerzy.
import { _tabKey } from './chat_tabs.js';
// Receiver mixina = ZŁOŻONY widok (`ChatViewLike`: klasa + osiem paczek mixinów).
import type { ChatTab, ChatViewLike } from './chatViewShape.js';
import { conversationAgent } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';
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
    this._refreshComposer?.();
    log.info('Chat', `Autonomy changed → ${normalized}`);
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
