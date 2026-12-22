import { askCloudConsent } from './chat/modelGate.js';
import { isLocalConversation, pendingCloudConsent } from './chat/modelChoice.js';
import type { ModelChoiceView } from './chat/modelChoice.js';

/**
 * Czy operacja spoza tury (`/save session`) może wysłać tę rozmowę do modelu. Leży w korzeniu modułu,
 * bo lint czyta specyfikator `../chat/...` jako wejście w cudzy moduł.
 */
export function mayUseConversationModel(view: unknown): true | Promise<boolean> {
    // Wołacze mają węższe typy widoku; w runtime to zawsze złożony `ChatView`.
    const chat = view as ModelChoiceView;
    return pendingCloudConsent(chat) ? askCloudConsent(chat) : true;
}

/** Czy archiwum tej rozmowy ma nosić znak `local_model`, który omija konsolidację w chmurze. */
export function isLedLocally(view: unknown, window: unknown, agent: unknown): boolean {
    return isLocalConversation(view as ModelChoiceView, window as ModelChoiceView['rollingWindow'], agent);
}
