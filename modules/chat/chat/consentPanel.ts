/** Okienko zgód: „Kiedy pyta" i „Co wolno". Wybór nie zamyka okienka, stan widać od razu. */
import { setSvg } from '../../crystal-soul/index.js';
import { AUTONOMY_MODES } from '../../../core/index.js';
import { t } from '../../../core/i18n/index.js';
import { activeConsentAgent, applyPreset, autonomyIcon, matchingPreset, permissionPresets, permissionSwitches } from './consentOptions.js';
import { popoverChoice, popoverHeading, popoverLine, popoverNote, popoverRow } from './popoverRows.js';
import type { ChatPopover } from './popover.js';
import type { ChatViewLike } from './chatViewShape.js';

export function consentPanel(view: ChatViewLike): (body: HTMLElement, popover: ChatPopover) => void {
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
        popoverHeading(body, t('chat.consent.what'));
        const active = matchingPreset(agent);
        const refresh = () => { view._refreshComposer(); };
        popoverChoice(body, t('chat.consent.presets'), permissionPresets(13).map(preset => ({
            key: `preset:${preset.id}`, label: preset.label, selected: preset.id === active,
            onSelect: () => { applyPreset(view, agent, preset.id); refresh(); },
        })));
        for (const option of permissionSwitches(view, agent, 14)) {
            const row = body.createEl('button', {
                cls: 'cs-pop__row cs-pop__switch', attr: { type: 'button', role: 'switch', 'aria-checked': String(option.on), 'data-key': `switch:${option.key}` },
            });
            row.dataset.key = `switch:${option.key}`;
            setSvg(row.createSpan({ cls: 'cs-pop__icon' }), option.icon);
            row.createSpan({ cls: 'cs-pop__text' }).createSpan({ cls: 'cs-pop__title', text: option.key === 'guidance_mode' ? t('chat.consent.whole_vault') : option.label });
            row.createSpan({ cls: `cs-pop__toggle${option.on ? ' is-on' : ''}`, attr: { 'aria-hidden': 'true' } });
            row.addEventListener('click', () => { option.set(!option.on); refresh(); });
        }
        popoverNote(body, t('chat.consent.note'));
    };
}
