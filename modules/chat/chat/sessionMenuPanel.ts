/** Menu „⋯" rozmowy na komputerze i tablecie. Telefon składa swoje z tych samych akcji (`phoneSessionMenu.ts`). */
import { t } from '../../../core/i18n/index.js';
import { popoverLine, popoverRow } from './popoverRows.js';
import type { ChatPopover } from './popover.js';
import { sessionAction } from './sessionActions.js';
import type { ChatViewLike } from './chatViewShape.js';

export function sessionMenuPanel(view: ChatViewLike): (body: HTMLElement, popover: ChatPopover) => void {
    return (body, popover) => {
        for (const id of ['consolidate', 'discard', 'line', 'profile', 'settings'] as const) {
            if (id === 'line') { popoverLine(body); continue; }
            const action = sessionAction(view, id);
            popoverRow(body, {
                key: id, icon: action.svg(15), title: t(action.label), desc: action.busy ? t('chat.menu.busy') : action.desc && t(action.desc),
                onSelect: () => { popover.close(); void action.run(); },
            });
        }
    };
}
