/** Okienko zgód: „Kiedy pyta" i „Co wolno". Wybór nie zamyka okienka, stan widać od razu. */
import { AUTONOMY_MODES } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { activeConsentAgent, applyPreset, autonomyIcon, matchingPreset, permissionPresets, permissionSwitches } from './consentOptions.js';
import { popoverChoice, popoverHeading, popoverLine, popoverNote, popoverRow, popoverSwitch } from './popoverRows.js';
import type { ChatPanel } from './chatPanel.js';
import type { ChatViewLike } from './chatViewShape.js';

export function consentPanel(view: ChatViewLike): (body: HTMLElement, popover: ChatPanel) => void {
    return (body, popover) => {
        popoverHeading(body, t('chat.consent.when'));
        for (const mode of AUTONOMY_MODES) popoverRow(body, {
            key: `mode:${mode}`, icon: autonomyIcon(mode, 15), current: mode === view.currentAutonomy,
            title: t(`chat.consent.mode.${mode}`), desc: t(`chat.consent.mode.${mode}_desc`),
            onSelect: () => { view._applyAutonomyChange(mode); popover.refresh(); },
        });
        const agent = activeConsentAgent(view);
        if (!agent) return;
        popoverLine(body);
        const what = popoverHeading(body, t('chat.consent.what'));
        const active = matchingPreset(agent);
        const refresh = () => { view._refreshComposer(); };
        popoverChoice(body, what, permissionPresets(13).map(preset => ({
            key: `preset:${preset.id}`, label: preset.label, selected: preset.id === active,
            onSelect: () => { applyPreset(view, agent, preset.id); refresh(); },
        })));
        for (const option of permissionSwitches(view, agent, 14)) {
            popoverSwitch(body, {
                key: `switch:${option.key}`, icon: option.icon, title: option.label, desc: option.locked, on: option.on, disabled: !!option.locked,
                onToggle: () => { option.set(!option.on); refresh(); },
            });
        }
        popoverNote(body, t('chat.consent.note'));
    };
}
