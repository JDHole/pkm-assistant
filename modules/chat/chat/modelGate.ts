/** Czy rozmowa może teraz wyjść do swojego modelu. Wspólne dla wysyłki, ponowienia i edycji. */
import { t } from '../../../core/i18n/index.js';
import { confirmModal } from '../../ui-components/index.js';
import { ConversationModelUnavailableError, getChoiceAvailability, grantCloudConsent, modelFullName, pendingCloudConsent } from './modelChoice.js';
import { modelWarningText } from './modelCommand.js';
import type { ModelChoiceView } from './modelChoice.js';
import { hasAccountSessionEnded, isLocalPlatform, resolveModelSelection } from '../../models/index.js';
import type { ModelRef, ResolverAgentLike } from '../../models/index.js';
import type { Agent } from '../../agents/index.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';
import type { ChatViewLike } from './chatViewShape.js';

/** Wybrany model zniknął: co się stało i co użytkownik może zrobić. */
export function chosenModelUnavailable(view: ModelChoiceView, model: ModelRef): ConversationModelUnavailableError {
    const params = { model: modelFullName(view, model) };
    const availability = getChoiceAvailability(view, model.platform);
    switch (availability) {
        case 'key_locked': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable_locked', params));
        case 'no_provider': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable_provider', params));
        case 'signed_out': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable_signed_out', params),
            hasAccountSessionEnded(view.plugin, model.platform) ? 'chatgpt_session_ended' : 'chatgpt_signed_out');
        case 'plan_off': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable_plan_off', params), 'chatgpt_plan_off');
        case 'no_key':
        case 'available': return new ConversationModelUnavailableError(t('chat.model_choice.unavailable', params));
        default: { const unknown: never = availability; return unknown; }
    }
}

/**
 * Domyślnego modelu nie ma czym uruchomić. Konto bez logowania dostaje swoje zdanie, bo klucza tam nie ma;
 * brak wyboru na dostawcy bez klucza (Ollama, świeża instalacja) to prośba o model, nie o klucz.
 */
export function noModelError(view: ModelChoiceView, agent: Agent | null | undefined): Error {
    const model = resolveModelSelection(view.plugin, 'main', (agent ?? null) as ResolverAgentLike);
    if (!model) {
        const platform = view.plugin.env?.settings?.pkmAssistant?.chat?.platform;
        return new Error(!platform || isLocalPlatform(platform) ? t('chat.model_choice.not_selected') : NOT_CONFIGURED);
    }
    const availability = getChoiceAvailability(view, model.platform);
    return availability === 'signed_out' || availability === 'plan_off' ? chosenModelUnavailable(view, model) : new Error(NOT_CONFIGURED);
}

/**
 * Dlaczego ta rozmowa nie ma teraz czym odpowiedzieć; `null` = ma. Do sprawdzenia PRZED usunięciem
 * czegokolwiek z rozmowy: ponowienie i edycja nie mogą skasować pytania, którego potem nie wyślą.
 */
export function conversationModelProblem(view: ChatViewLike, agent: Agent | null | undefined, choice: ConversationModelChoice | undefined): Error | null {
    if (view.get_chat_model({ skipCache: true, agent, choice: choice ?? null })?.stream) return null;
    return choice?.model ? chosenModelUnavailable(view, choice.model) : noModelError(view, agent);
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

/** Zgoda na TEN model, który streści rozmowę. Nie zależy od tego, czy model odpowiedzi jest dostępny. */
async function askSummaryConsent(view: ModelChoiceView, window: ModelChoiceView['rollingWindow']): Promise<boolean> {
    const model = window.summaryConsentModel();
    if (!model) return true;
    const before = window.modelChoice;
    const agreed = await confirmModal(view.app, {
        title: t('chat.model_choice.cloud_title'), confirmText: t('chat.model_choice.cloud_send'),
        message: t('chat.model_choice.summary_cloud', { model: modelFullName(view, model) }),
    });
    if (!agreed || window.modelChoice !== before || view.rollingWindow !== window) return false;
    grantCloudConsent(view, window, model);
    return true;
}

/**
 * Ręczna kompresja: najpierw to, co wolno bez pytania, a o chmurę pytamy dopiero, gdy nic innego
 * rozmowy nie streści. `null` = użytkownik odmówił.
 */
export async function compressWithConsent<T extends { needsConsent?: boolean }>(view: ModelChoiceView, compress: () => Promise<T>): Promise<T | null> {
    const window = view.rollingWindow;
    if (window.isCompressionBlocked() && !await askSummaryConsent(view, window)) return null;
    const result = await compress();
    if (!result.needsConsent) return result;
    return await askSummaryConsent(view, window) ? compress() : null;
}

/** Tekst rozpoznaje `addDeviceModelHint`. */
export const NOT_CONFIGURED = 'Chat model not configured. Please configure API key in Settings → PKM Assistant.';
