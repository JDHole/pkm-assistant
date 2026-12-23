/**
 * Czym wolno streścić okno rozmowy. Streszczenie wysyła CAŁĄ rozmowę, a robi je osobny model, więc
 * zgoda na model odpowiedzi nic o nim nie mówi: rozmowa prowadzona lokalnie wychodzi do chmury tylko
 * do modelu, na który użytkownik się zgodził, albo który już w niej odpowiadał jako ostatni.
 */
import { isLocalPlatform, usesAccount } from '../../models/index.js';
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
    /** Model z ustawień, który działa na koncie, a konto jest teraz niedostępne. */
    signedOut?(slot: 'summary' | 'main'): ModelRef | null;
}

export interface SummaryPlan {
    /** Dozwolone bez pytania, w kolejności prób. */
    models: ChatModel[];
    /** Model w chmurze, na który trzeba zgody; `null` = nikogo nie pominięto. */
    needsConsent: ModelRef | null;
}

const refOf = (model: ChatModel): ModelRef => ({ platform: model.providerId, model: model.modelId ?? '' });
const same = (a: { platform: string | null; model: string } | undefined, b: ModelRef) => a?.platform === b.platform && a.model === b.model;

interface Candidate {
    ref: ModelRef;
    /** `null` = wskazany w ustawieniach, ale konto dostawcy jest niedostępne. */
    model: ChatModel | null;
}

/**
 * Model na koncie (ChatGPT) kończy listę prób, także wtedy, gdy nie ma na nim logowania: treść nie może
 * po cichu przejść z niego na inny model ani na klucz API.
 *
 * Wyjątek: rozmowa prowadzona lokalnie bez zgody na ten model w chmurze. Zostaje wtedy pominięty jak każdy
 * inny i zgłoszony w `needsConsent`, a streścić może następny dozwolony: lokalny, ostatni autor rozmowy albo
 * model, na który jest zgoda. Treść nie trafia więc do nikogo nowego.
 */
export function planSummary(source: SummaryModelSource, window: SummaryWindow | undefined): SummaryPlan {
    const candidate = (model: ChatModel | null | undefined, slot?: 'summary' | 'main'): Candidate | null => {
        if (model) return { ref: refOf(model), model };
        const ref = slot && source.signedOut?.(slot);
        return ref ? { ref, model: null } : null;
    };
    const summary = candidate(source.summary(), 'summary'), main = candidate(source.main(), 'main');
    const isLocal = (item: Candidate | null) => !!item?.ref.platform && isLocalPlatform(item.ref.platform);
    // Nowa rozmowa nie ma jeszcze autora, a pytanie jest już napisane do modelu lokalnego.
    const ledLocally = !!window?.localAuthor || isLocal(main);
    const allowed = (item: Candidate) => !ledLocally || isLocal(item) || same(window?.lastAuthor, item.ref)
        || (window?.modelChoice?.cloudConsent?.some(ref => same(ref, item.ref)) ?? false);
    const pinned = window?.localAuthor ? candidate(source.pinned(window.localAuthor)) : null;
    const author = window?.lastAuthor?.platform;
    const order = author && !isLocalPlatform(author) ? [summary, main, pinned]
        : [summary, isLocal(main) ? main : null, pinned, main];
    const models: ChatModel[] = [];
    let needsConsent: ModelRef | null = null;
    for (const item of order) {
        if (!item) continue;
        if (!allowed(item)) { needsConsent ??= item.ref; continue; }
        const { model } = item;
        if (model && !models.some(known => same(refOf(known), item.ref))) models.push(model);
        if (usesAccount(item.ref.platform)) break;
    }
    return { models, needsConsent };
}
