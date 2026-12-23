import { Platform } from 'obsidian';
import { t } from '../../../core/i18n/index.js';
import type { MentionAutocomplete } from '../../ui-components/index.js';

export function replaceMentionAutocomplete<T extends Pick<MentionAutocomplete, 'destroy'>>(
    host: { mentionAutocomplete: T | null },
    create: () => T,
): void {
    host.mentionAutocomplete?.destroy();
    host.mentionAutocomplete = create();
}

/** Podpowiedź w pustym polu, gdy agent nie odpowiada. Telefon do swojej przebudowy zostaje bez niej. */
export function idlePlaceholder(): string {
    return Platform.isPhone ? '' : t('chat.composer.placeholder');
}
