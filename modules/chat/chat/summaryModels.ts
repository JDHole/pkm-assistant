/**
 * Czym wolno streścić okno rozmowy. Streszczenie wysyła CAŁĄ rozmowę, a robi je osobny model, więc
 * zgoda na model odpowiedzi nic o nim nie mówi: rozmowa prowadzona lokalnie wychodzi do chmury tylko
 * do modelu, na który użytkownik się zgodził, albo który już w niej odpowiadał jako ostatni.
 */
import { isLocalPlatform } from '../../models/index.js';
import type { ChatModel, MessageAuthor, ModelRef } from '../../models/index.js';
import type { ConversationModelChoice } from '../modelChoiceStore.js';

/** Okno w zakresie, jaki rozstrzyga o prywatności streszczenia. */
export interface SummaryWindow {
    lastAuthor?: MessageAuthor;
    localAuthor?: ModelRef;
    modelChoice?: ConversationModelChoice;
}

export interface SummaryModelSource {
    /** Model do streszczeń z ustawień; `null` = nie ma osobnego. */
    summary(): ChatModel | null | undefined;
    /** Domyślny model rozmowy. */
    main(): ChatModel | null | undefined;
    /** Model lokalny, który prowadził tę rozmowę. */
    pinned(model: ModelRef): ChatModel | null | undefined;
}

export interface SummaryPlan {
    /** Dozwolone bez pytania, w kolejności prób. */
    models: ChatModel[];
    /** Model w chmurze, na który trzeba zgody; `null` = nikogo nie pominięto. */
    needsConsent: ModelRef | null;
}

const refOf = (model: ChatModel): ModelRef => ({ platform: model.providerId, model: model.modelId ?? '' });
const same = (a: { platform: string | null; model: string } | undefined, b: ModelRef) => a?.platform === b.platform && a.model === b.model;

export function planSummary(source: SummaryModelSource, window: SummaryWindow | undefined): SummaryPlan {
    const summary = source.summary() ?? null, main = source.main() ?? null;
    const isLocal = (model: ChatModel | null) => !!model?.providerId && isLocalPlatform(model.providerId);
    // Nowa rozmowa nie ma jeszcze autora, a pytanie jest już napisane do modelu lokalnego.
    const ledLocally = !!window?.localAuthor || isLocal(main);
    const allowed = (model: ChatModel) => !ledLocally || isLocal(model) || same(window?.lastAuthor, refOf(model))
        || (window?.modelChoice?.cloudConsent?.some(item => same(item, refOf(model))) ?? false);
    const pinned = window?.localAuthor ? source.pinned(window.localAuthor) ?? null : null;
    const author = window?.lastAuthor?.platform;
    const order = author && !isLocalPlatform(author) ? [summary, main, pinned]
        : [summary, isLocal(main) ? main : null, pinned, main];
    const models: ChatModel[] = [];
    let needsConsent: ModelRef | null = null;
    for (const model of order) {
        if (!model) continue;
        if (!allowed(model)) needsConsent ??= refOf(model);
        else if (!models.some(item => same(refOf(item), refOf(model)))) models.push(model);
    }
    return { models, needsConsent };
}
