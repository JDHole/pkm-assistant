/** Czy rozmowa może teraz wyjść do swojego modelu. Wspólne dla wysyłki, ponowienia i edycji. */
import { t } from '../../../core/i18n/index.js';
import { confirmModal } from '../../ui-components/index.js';
import { ConversationModelUnavailableError, getChoiceAvailability, grantCloudConsent, modelFullName, pendingCloudConsent } from './modelChoice.js';
import { modelWarningText } from './modelCommand.js';
import type { ModelChoiceView } from './modelChoice.js';
import type { ModelRef } from '../../models/index.js';
import type { Agent } from '../../agents/index.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';
import type { ChatViewLike } from './chatViewShape.js';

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

/**
 * Dlaczego ta rozmowa nie ma teraz czym odpowiedzieć; `null` = ma. Do sprawdzenia PRZED usunięciem
 * czegokolwiek z rozmowy: ponowienie i edycja nie mogą skasować pytania, którego potem nie wyślą.
 */
export function conversationModelProblem(view: ChatViewLike, agent: Agent | null | undefined, choice: ConversationModelChoice | undefined): Error | null {
    if (view.get_chat_model({ skipCache: true, agent, choice: choice ?? null })?.stream) return null;
    return choice?.model ? chosenModelUnavailable(view, choice.model) : new Error(NOT_CONFIGURED);
}

/**
 * Jedno pytanie, zanim rozmowa prowadzona lokalnie wyjdzie do chmury bez świadomego wyboru modelu.
 * `false` = odmowa albo wybór zmienił się pod otwartym pytaniem; wołacz nic wtedy nie wysyła.
 */
export async function askCloudConsent(view: ModelChoiceView, window = view.rollingWindow): Promise<boolean> {
    const pending = pendingCloudConsent(view, window);
    if (!pending) return true;
    const before = window.modelChoice;
    const agreed = await confirmModal(view.app, {
        title: t('chat.model_choice.cloud_title'), message: modelWarningText(pending.warning), confirmText: t('chat.model_choice.cloud_send'),
    });
    if (!agreed || window.modelChoice !== before || view.rollingWindow !== window) return false;
    grantCloudConsent(view, window, pending.model);
    return true;
}

/** Ręczna kompresja też wysyła rozmowę. Pytamy tylko wtedy, gdy streszczałby ją model w chmurze. */
export function compressionNeedsConsent(view: ModelChoiceView): boolean {
    return view.rollingWindow.isCompressionBlocked?.() ?? false;
}

/** Tekst rozpoznaje `addDeviceModelHint`. */
export const NOT_CONFIGURED = 'Chat model not configured. Please configure API key in Settings → PKM Assistant.';
