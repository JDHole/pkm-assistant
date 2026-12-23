/**
 * Rząd pod polem na telefonie: dotychczasowy układ, do osobnego etapu przebudowy telefonu.
 * Komputer i tablet mają `composerBar.ts`.
 */
import { UiIcons, setSvg } from '../../crystal-soul/index.js';
import { t } from '../../../core/i18n/index.js';
import { TokenViewerWidget } from './TokenViewerWidget.js';
import type { ChatViewLike } from './chatViewShape.js';

export function renderPhoneComposerBar(view: ChatViewLike, panel: HTMLElement): void {
    // Separator
    panel.createDiv({ cls: 'cs-input-separator' });

    // Bottom bar: left controls + right actions
    const bar = panel.createDiv({ cls: 'cs-input-bar' });
    // Phone controls can scroll horizontally; Send/Stop stay outside that scroller.
    const controls = bar.createDiv({ cls: 'cs-input-bar__controls' });
    const barLeft = controls.createDiv({ cls: 'cs-input-bar__left' });
    const barRight = controls.createDiv({ cls: 'cs-input-bar__right' });

    // ── LEFT: Todo, Autonomy, Oczko, Permissions, Tokens ──
    // Chip-przełącznik widoku slotu (textarea ↔ lista todo). Pierwszy w rzędzie, bo dotyczy
    // całego paska; pokazuje się TYLKO gdy lista `todo` żyje (widoczność ustawia _renderTodoPanel).
    view._todoToggleBtn = barLeft.createEl('button', {
        cls: 'cs-input-ctrl cs-todo-toggle is-hidden',
        attr: { 'aria-label': t('chat.todo.toggle_title'), title: t('chat.todo.toggle_title') },
    });
    view._todoToggleBtn.addEventListener('click', (e: MouseEvent) => { e.stopPropagation(); view._toggleBottomBarMode(); });

    // Autonomy selector.
    // Autonomy = whether the agent ASKS before acting (per-chat policy), independent
    // of permissions (what the agent MAY do).
    const autoLabel = t(`autonomy.${view.currentAutonomy}`);
    view._autonomyBtn = barLeft.createEl('button', { cls: 'cs-input-ctrl cs-input-ctrl--anchor', attr: { 'aria-label': t('chat.autonomy', { label: autoLabel }) } });
    setSvg(view._autonomyBtn, view._getAutonomyIcon(view.currentAutonomy, 12));
    view._autonomyBtn.createSpan({ text: autoLabel });
    view._autonomyBtn.addEventListener('click', (e: MouseEvent) => { e.stopPropagation(); view._toggleAutonomyPopover(); });

    // Oczko toggle
    const oczkoBtn = barLeft.createEl('button', { cls: 'cs-input-ctrl', attr: { 'aria-label': t('chat.eye') } });
    setSvg(oczkoBtn, UiIcons.eye(12));
    if (view.env?.settings?.pkmAssistant?.enableOczko !== false) oczkoBtn.classList.add('active');
    oczkoBtn.addEventListener('click', () => {
        const pkm = view.env.settings.pkmAssistant || (view.env.settings.pkmAssistant = {});
        const newValue = pkm.enableOczko === false;
        pkm.enableOczko = newValue;
        oczkoBtn.classList.toggle('active', newValue);
        void view.env.settingsStore?.save();
    });

    // Permissions
    view._permBtn = barLeft.createEl('button', { cls: 'cs-input-ctrl cs-input-ctrl--anchor', attr: { 'aria-label': t('chat.permissions') } });
    setSvg(view._permBtn, UiIcons.shield(12));
    view._permBtn.addEventListener('click', (e: MouseEvent) => { e.stopPropagation(); view._togglePermPopover(); });

    // Context % indicator
    view._tokenDisplay = barLeft.createDiv({ cls: 'cs-input-tokens', text: '0%' });

    // ── RIGHT: Attach, MCP Tools, Send/Stop ──
    // Attachment button (📎)
    const attachBtnWrapper = barRight.createEl('button', { cls: 'cs-input-ctrl', attr: { 'aria-label': t('chat.attachment') } });
    setSvg(attachBtnWrapper, UiIcons.paperclip(12));

    attachBtnWrapper.addEventListener('click', () => {
        (view.attachmentManager!.getAttachButton() as HTMLElement | null)?.click();
    });

    // Microphone button (STT — speech to text)
    view._micBtn = barRight.createEl('button', { cls: 'cs-input-ctrl', attr: { 'aria-label': t('chat.voice_record') } });
    setSvg(view._micBtn, UiIcons.microphone(12));
    view._micBtn.addEventListener('click', () => view._toggleRecording());
    // Hide mic button if STT disabled
    const sttPlatform = view.env?.settings?.pkmAssistant?.stt?.platform;
    if (!sttPlatform || sttPlatform === 'disabled') view._micBtn.addClass('is-hidden');

    // MCP Tools button (quick insert tool name)
    const toolsBtn = barRight.createEl('button', { cls: 'cs-input-ctrl cs-input-ctrl--anchor', attr: { 'aria-label': t('chat.mcp_tools') } });
    setSvg(toolsBtn, UiIcons.tool(12));
    toolsBtn.addEventListener('click', (e: MouseEvent) => {
        e.stopPropagation();
        view._toggleToolsPopover(toolsBtn);
    });

    // Diamond send button
    view.send_button = bar.createEl('button', { cls: 'cs-input-send', attr: { 'aria-label': t('chat.send') } });
    setSvg(view.send_button, UiIcons.send(12));

    // Stop button (hidden by default)
    view.stop_button = bar.createEl('button', { cls: 'cs-input-stop hidden', attr: { 'aria-label': t('chat.stop') } });
    setSvg(view.stop_button, '<svg viewBox="0 0 12 12" width="12" height="12"><rect x="2" y="2" width="8" height="8" rx="1" fill="currentColor"/></svg>');

    view.toolbar = bar;
    // Okienko tokenów otwiera menu „⋯".
    view._tokenViewer?.closePopover();
    view._tokenViewer = new TokenViewerWidget(view);
}
