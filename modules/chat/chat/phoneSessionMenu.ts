import { Menu } from 'obsidian';
import { artifactStatusLabel } from '../../artifacts/index.js';
import { t } from '../../../core/i18n/index.js';
import { agentArtifacts } from './insertPanel.js';
import { sessionAction } from './sessionActions.js';
import type { ChatViewLike } from './chatViewShape.js';
import { conversationAgent } from '../conversationAgent.js';

/** Phone entry point until the phone stage of the redesign: the native Obsidian sheet with its former names. */
export function showPhoneSessionMenu(view: ChatViewLike, event: MouseEvent, isCurrent: () => boolean): Menu {
    const menu = new Menu();
    for (const id of ['new', 'save', 'close', 'summarize', 'consolidate'] as const) {
        if (id === 'summarize') menu.addSeparator();
        const action = sessionAction(view, id);
        menu.addItem(item => item.setTitle(t(action.phoneLabel ?? action.label)).setIcon(action.busy ? 'loader' : action.icon)
            .onClick(() => { if (isCurrent()) return action.run(); }));
    }
    menu.addSeparator();
    if (conversationAgent(view)) {
        menu.addItem(item => item.setTitle(t('chat.artifacts')).setIcon('clipboard')
            .setDisabled(view.is_generating).onClick(() => {
                if (isCurrent() && !view.is_generating) showArtifactPicker(view);
            }));
    }
    menu.addItem(item => item.setTitle(t('chat.token_viewer.title')).setIcon('chart-pie')
        .onClick(() => { if (isCurrent()) view._tokenViewer?.togglePopover(); }));
    menu.showAtMouseEvent(event);
    return menu;
}

/** Lista artefaktów agenta nad polem. Klik przypina artefakt i otwiera jego notatkę. */
function showArtifactPicker(view: ChatViewLike): void {
    view._chatBody?.querySelector('.pkm-trigger-picker')?.remove();
    const overlay = createDiv();
    overlay.className = 'pkm-trigger-picker';
    overlay.createDiv({ cls: 'pkm-trigger-picker__title', text: t('chat.artifacts') });

    const items = agentArtifacts(view);
    if (!items.length) overlay.createDiv({ cls: 'pkm-trigger-picker__empty', text: t('chat.artifacts.empty') });
    for (const item of items) {
        const row = overlay.createEl('button', { cls: `pkm-artifact-pick-row${item.active ? ' is-active' : ''}`, attr: { type: 'button' } });
        row.createSpan({ cls: 'pkm-artifact-pick-title', text: `${item.active ? '✓ ' : ''}📄 ${item.tytul}` });
        // Status w pliku to identyfikator silnika (polski w każdym języku UI) - userowi etykieta.
        const meta = [item.typ, item.status ? artifactStatusLabel(item.status) : ''].filter(Boolean).join(' · ');
        if (meta) row.createSpan({ cls: 'pkm-artifact-pick-status', text: meta });
        row.addEventListener('click', () => { overlay.remove(); void view._openArtifact(item.id); });
    }
    if (items.length && view.currentArtifactId) {
        const unpin = overlay.createEl('button', { cls: 'pkm-artifact-pick-row pkm-artifact-pick-unpin', text: `✕ ${t('artifact.chip.unpin')}`, attr: { type: 'button' } });
        unpin.addEventListener('click', () => { view._unpinArtifact(); overlay.remove(); });
    }

    const panel = view.input_area?.closest('.cs-input-panel');
    if (!panel || !view._chatBody) return;
    overlay.style.bottom = `${view._chatBody.getBoundingClientRect().bottom - panel.getBoundingClientRect().top + 8}px`;
    view._chatBody.appendChild(overlay);
}
