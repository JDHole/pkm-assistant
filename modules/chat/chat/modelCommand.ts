import { Notice } from 'obsidian';
import { confirmModal } from '../../ui-components/index.js';
import { t } from '../../../core/i18n/index.js';
import { applyModelChoice, findModelChoices, listModelChoices, previewModelChoice } from './modelChoice.js';
import type { CurrentModel, ModelChoiceChange, ModelChoiceResult, ModelChoiceWarning } from './modelChoice.js';
import type { ChatViewLike, SlashCommandContext } from './chatViewShape.js';

const NAME = '/model';
const RESET_WORDS = new Set(['default', 'domyślny', 'domyslny']);
const NOTICE_MS = 8000;

/** Zdanie dla użytkownika o skutku zmiany; interfejs okienka pokazuje te same. */
export function modelWarningText(warning: ModelChoiceWarning): string {
    switch (warning.kind) {
        case 'provider_changed': return t('chat.model_choice.warn_provider', { from: warning.from, to: warning.to });
        case 'local_to_cloud': return t('chat.model_choice.warn_cloud', { from: warning.from, to: warning.to });
        case 'thinking_off': return t('chat.model_choice.warn_thinking');
        case 'context_too_small': return t('chat.model_choice.warn_context', { tokens: warning.tokens, limit: warning.limit });
        default: { const unknown: never = warning; return unknown; }
    }
}

/** Dlaczego wskazanego modelu nie da się użyć. */
export function modelRefusalText(refused: NonNullable<ModelChoiceResult['refused']>, model: string): string {
    switch (refused) {
        case 'no_key': return t('chat.model_choice.no_key', { model });
        case 'key_locked': return t('chat.model_choice.key_locked', { model });
        case 'no_provider': return t('chat.model_choice.no_provider', { model });
        case 'signed_out': return t('chat.model_choice.signed_out', { model });
        case 'plan_off': return t('chat.model_choice.plan_off', { model });
        default: { const unknown: never = refused; return unknown; }
    }
}

/**
 * Zmień model albo siłę widocznej rozmowy. Wyjście z komputera do chmury pyta najpierw o zgodę.
 * `null` = user odmówił albo w czasie pytania zmieniła się rozmowa.
 */
export async function changeConversationModel(view: ChatViewLike, change: ModelChoiceChange): Promise<ModelChoiceResult | null> {
    const window = view.rollingWindow;
    const preview = previewModelChoice(view, change);
    // Bez klucza zmiany i tak nie będzie, więc nie ma o co pytać.
    if (preview.refused) return preview;
    const cloud = preview.warnings.find(warning => warning.kind === 'local_to_cloud');
    if (cloud && !await confirmModal(view.app, {
        title: t('chat.model_choice.cloud_title'), message: modelWarningText(cloud), confirmText: t('chat.model_choice.cloud_confirm'),
    })) return null;
    // Zgoda dotyczyła tamtej rozmowy, a okno potwierdzenia nie blokuje zakładek.
    return view.rollingWindow === window ? applyModelChoice(view, change) : null;
}

function lines(models: readonly { fullName: string }[]): string {
    return models.map(model => `• ${model.fullName}`).join('\n');
}

function currentLine(current: CurrentModel | null): string {
    if (!current) return t('chat.model_choice.none');
    return t(current.isDefault ? 'chat.model_choice.current_default' : 'chat.model_choice.current', { model: current.fullName });
}

/** Dlaczego model odpowie bez myślenia; `null` = nic go nie wyłącza. */
export function thinkingOffText(current: CurrentModel | null): string | null {
    return current?.thinkingOff ? t('chat.model_choice.warn_thinking') : null;
}

/** `/model fragment` ustawia model rozmowy, samo `/model` otwiera okienko albo wypisuje listę. */
export function createModelCommand(inputReset: (view: SlashCommandContext['view'], raw: string) => () => void) {
    return {
        name: NAME,
        get description() { return t('chat.model_choice.command_desc'); },
        duringTurn: true,
        takesArgument: true,
        handler: async ({ view }: SlashCommandContext, raw: string): Promise<void> => {
            inputReset(view, raw)();
            const fragment = raw.trim().slice(NAME.length).trim();
            const list = listModelChoices(view);
            if (!fragment) {
                if (view._openModelChoice()) return;
                new Notice([currentLine(list.current), thinkingOffText(list.current), lines(list.options), t('chat.model_choice.usage')]
                    .filter(Boolean).join('\n'), NOTICE_MS);
                return;
            }

            let change: ModelChoiceChange = { model: null };
            if (!RESET_WORDS.has(fragment.toLowerCase())) {
                const found = findModelChoices(list, fragment);
                if (found.length !== 1) {
                    new Notice(found.length === 0
                        ? `${t('chat.model_choice.no_match', { text: fragment })}\n${lines(list.options)}`
                        : `${t('chat.model_choice.many_matches', { text: fragment })}\n${lines(found)}`, NOTICE_MS);
                    return;
                }
                change = { model: { platform: found[0].platform, model: found[0].model } };
            }

            const result = await changeConversationModel(view, change);
            if (!result) return;
            if (result.refused) {
                new Notice(modelRefusalText(result.refused, result.after?.fullName ?? fragment), NOTICE_MS);
                return;
            }
            const notes = result.warnings.filter(warning => warning.kind !== 'local_to_cloud').map(modelWarningText);
            if (result.effortDropped) notes.push(t('chat.model_choice.effort_dropped'));
            new Notice([`${currentLine(result.after)} ${t('chat.model_choice.next_message')}`, ...notes].join('\n'), NOTICE_MS);
        },
    };
}
