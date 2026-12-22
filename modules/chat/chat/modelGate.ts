/** Czy rozmowa może teraz wyjść do swojego modelu. Wspólne dla wysyłki, ponowienia i edycji. */
import { t } from '../../../core/i18n/index.js';
import { ConversationModelUnavailableError, getChoiceAvailability, modelFullName } from './modelChoice.js';
import type { ModelChoiceView } from './modelChoice.js';
import type { ModelRef } from '../../models/index.js';

/** Wybrany model zniknął: co się stało i co użytkownik może zrobić. */
export function chosenModelUnavailable(view: ModelChoiceView, model: ModelRef): ConversationModelUnavailableError {
    const params = { model: modelFullName(model) };
    const availability = getChoiceAvailability(view, model.platform);
    switch (availability) {
        case 'key_locked': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable_locked', params));
        case 'no_provider': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable_provider', params));
        case 'no_key':
        case 'available': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable', params));
        default: { const unknown: never = availability; return unknown; }
    }
}
