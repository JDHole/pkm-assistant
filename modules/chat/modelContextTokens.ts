import { contextBudgetResolver } from '../models/index.js';
import type { ContextBudgetModel } from '../models/index.js';

function isBudgetModel(model: unknown): model is ContextBudgetModel {
    return typeof model === 'object' && model !== null
        && 'providerId' in model && typeof model.providerId === 'string'
        && 'modelId' in model && typeof model.modelId === 'string';
}

/**
 * Okno kontekstu modelu, który streści rozmowę, albo `undefined`, gdy wtyczka go NIE ZNA.
 *
 * Źródło limitów jest jedno: `contextBudgetResolver` (nadpisanie `model_context_limits`, potem
 * katalog dostawcy). Jego wartość zapasową odrzucamy: zgadnięte 32 tys. tokenów zmieniałoby
 * budżet streszczeń każdemu, czyj dostawca nie podaje limitu.
 */
export async function knownModelContextTokens(
    model: unknown, overrides?: Record<string, Record<string, number>>,
): Promise<number | undefined> {
    if (!isBudgetModel(model)) return undefined;
    const window = await contextBudgetResolver.resolve(model, { overrides });
    return window.source === 'fallback' ? undefined : window.tokens;
}
