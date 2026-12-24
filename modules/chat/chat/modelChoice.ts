/**
 * Model i siła myślenia wybrane dla JEDNEJ rozmowy: czyste API dla interfejsu, bez DOM-u.
 *
 * Wybór mieszka w oknie rozmowy (`RollingWindow.modelChoice`): okno przechodzi przez przełączanie
 * zakładek i tury w tle, a nowa rozmowa dostaje nowe okno, więc sama zaczyna od domyślnego.
 * Tura zamraża go przy wysłaniu (`FrozenTurnOwner.modelChoice`), dlatego zmiana w trakcie
 * generowania obowiązuje dopiero od następnej wiadomości.
 */
import {
    PROVIDER_INFO, contextBudgetResolver, createModelForRole, getModelAvailability, getModelsForRole, hasReasoningGap,
    getAccountModels, getModelDisplayName, isForeignReasoning, isLocalPlatform, needsReasoningHistory, resolveModelSelection, supportsEffort,
} from '../../models/index.js';
import type {
    MessageAuthor, ModelAvailability, ModelRef, ModelSelection, ReasoningEffort, ResolverAgentLike,
} from '../../models/index.js';
import { EFFORTS, saveStoredChoice, touchStoredChoice } from '../modelChoiceStore.js';
import type { ConversationIdentity, ConversationModelChoice } from '../modelChoiceStore.js';
import type { ChatViewLike } from './chatViewShape.js';
import { conversationAgent } from '../conversationAgent.js';
import type { Agent } from '../../agents/index.js';

export type { ConversationModelChoice } from '../modelChoiceStore.js';

/** Widok w zakresie, jaki czyta to API. */
export type ModelChoiceView = Pick<ChatViewLike, 'app' | 'env' | 'plugin' | 'rollingWindow' | 'chatTabs'>
    & { _modelChoiceChanged?(): void };

/** `key_locked` = klucz jest zapisany, ale sejf kluczy czeka na odblokowanie. */
export type ModelChoiceAvailability = ModelAvailability | 'key_locked';

export interface ModelChoiceOption extends ModelRef {
    /** Nazwa dostawcy do pokazania, np. `OpenRouter`. */
    platformLabel: string;
    /** Krótka nazwa modelu: z katalogu konta, a bez niego identyfikator bez przedrostka producenta. */
    shortName: string;
    /** `OpenRouter / anthropic/claude-sonnet-5-5` */
    fullName: string;
    local: boolean;
    availability: ModelChoiceAvailability;
    supportsEffort: boolean;
}

/** Skąd wziął się model domyślny: model agenta, „Modele tego urządzenia", biblioteka, stare ustawienia. */
export type DefaultModelSource = Extract<ModelSelection['source'], 'agent' | 'device' | 'library' | 'settings'>;

export interface CurrentModel extends ModelChoiceOption {
    /** `true` = rozmowa idzie domyślnym modelem (siła myślenia może być mimo to wybrana). */
    isDefault: boolean;
    /** Wybrana siła; `null` = bez wyboru albo model jej nie obsługuje. */
    effort: ReasoningEffort | null;
    /**
     * Model odpowie teraz bez myślenia, niezależnie od `effort`. `reasoning_history` = żąda myślenia ze
     * wszystkich wcześniejszych odpowiedzi, a w tej rozmowie go brakuje. `null` = nic go nie wyłącza.
     */
    thinkingOff: 'reasoning_history' | null;
}

export interface ModelChoiceList {
    /** `null` = nic nie skonfigurowano. */
    defaultModel: (ModelChoiceOption & { source: DefaultModelSource }) | null;
    /** Modele główne z biblioteki, w kolejności z Ustawień. */
    options: ModelChoiceOption[];
    /** Bieżący model rozmowy, także spoza `options`. `null` = domyślny, a domyślnego nie ma. */
    current: CurrentModel | null;
    /** Czy `current` jest na liście `options`. */
    currentListed: boolean;
    /** Siły do wyboru dla bieżącego modelu; pusta lista = model ich nie obsługuje. */
    efforts: readonly ReasoningEffort[];
}

/** Brak pola = bez zmiany, `null` = powrót do domyślnego. */
export interface ModelChoiceChange {
    model?: ModelRef | null;
    effort?: ReasoningEffort | null;
}

export type ModelChoiceWarning =
    | { kind: 'provider_changed'; from: string; to: string }
    /** Treść dotąd nie wychodziła z komputera. Interfejs MUSI zapytać o zgodę przed zastosowaniem. */
    | { kind: 'local_to_cloud'; from: string; to: string }
    /** To samo co `CurrentModel.thinkingOff` po zmianie. */
    | { kind: 'thinking_off' }
    | { kind: 'context_too_small'; tokens: number; limit: number };

export interface ModelChoiceResult {
    /** `false` w podglądzie i po odmowie. */
    applied: boolean;
    /** Powód odmowy: wskazanego modelu nie da się teraz użyć. */
    refused?: Exclude<ModelChoiceAvailability, 'available'>;
    before: CurrentModel | null;
    after: CurrentModel | null;
    modelChanged: boolean;
    effortChanged: boolean;
    /** Siła odpadła, bo model jej nie obsługuje. */
    effortDropped: boolean;
    warnings: ModelChoiceWarning[];
}

function platformLabel(platform: string): string {
    return Object.prototype.hasOwnProperty.call(PROVIDER_INFO, platform)
        ? PROVIDER_INFO[platform as keyof typeof PROVIDER_INFO].label : platform;
}

/** Nazwa z katalogu konta (`GPT-6.2-Sol`) albo identyfikator bez przedrostka producenta: `anthropic/claude-x` daje `claude-x`. */
export function shortModelName(view: Pick<ModelChoiceView, 'plugin'>, { platform, model }: MessageAuthor): string {
    const name = platform ? getModelDisplayName(view.plugin, { platform, model }) : model;
    return name === model ? model.slice(model.lastIndexOf('/') + 1) || model : name;
}

/** `Dostawca / model` do komunikatów i dymków. */
export function modelFullName(view: Pick<ModelChoiceView, 'plugin'>, ref: ModelRef): string {
    return `${platformLabel(ref.platform)} / ${getModelDisplayName(view.plugin, ref)}`;
}

/** Czy z tym dostawcą da się teraz rozmawiać, a jeśli nie, to dlaczego. Bez pytania sieci. */
export function getChoiceAvailability(view: ModelChoiceView, platform: string): ModelChoiceAvailability {
    const state = getModelAvailability(view.plugin, platform);
    if (state !== 'no_key') return state;
    const refs = view.env?.settings?.pkmAssistant?.secureStorage?.refs as Record<string, unknown> | undefined;
    const storage = (view.plugin as { secretsStorage?: { passwordKey?: unknown } } | undefined)?.secretsStorage;
    return storage?.passwordKey === null && refs?.[`pkmAssistant.chat.apiKeys.${platform}`] ? 'key_locked' : 'no_key';
}

function toOption(view: ModelChoiceView, { platform, model }: ModelRef): ModelChoiceOption {
    return {
        platform, model,
        platformLabel: platformLabel(platform),
        shortName: shortModelName(view, { platform, model }),
        fullName: modelFullName(view, { platform, model }),
        local: isLocalPlatform(platform),
        availability: getChoiceAvailability(view, platform),
        supportsEffort: modelTakesEffort(view, { platform, model }),
    };
}

/** Model z konta opisuje katalog tego konta, nie nazwa. */
function modelTakesEffort(view: ModelChoiceView, { platform, model }: ModelRef): boolean {
    return supportsEffort(platform, model, getAccountModels(view.plugin, platform));
}

function sameModel(a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean {
    return a?.platform === b?.platform && a?.model === b?.model;
}

function defaultSelection(view: ModelChoiceView): (ModelSelection & { source: DefaultModelSource }) | null {
    const agent = conversationAgent<Agent>(view) as ResolverAgentLike;
    return resolveModelSelection(view.plugin, 'main', agent) as (ModelSelection & { source: DefaultModelSource }) | null;
}

function currentFor(view: ModelChoiceView, choice: ConversationModelChoice | undefined): CurrentModel | null {
    const ref = choice?.model ?? defaultSelection(view);
    if (!ref) return null;
    const option = toOption(view, ref);
    return {
        ...option,
        isDefault: !choice?.model,
        effort: option.supportsEffort ? choice?.effort ?? null : null,
        thinkingOff: lacksReasoningHistory(view, ref) ? 'reasoning_history' : null,
    };
}

/** Ta sama reguła, którą dostawca stosuje przy budowie żądania (`providers/deepseek.ts`). */
function lacksReasoningHistory(view: ModelChoiceView, model: ModelRef): boolean {
    if (!needsReasoningHistory(model.platform, model.model)) return false;
    const tools = view.plugin?.toolRegistry?.filterByAgent?.(conversationAgent<Agent>(view));
    if (tools && tools.length === 0) return false;
    return hasReasoningGap((view.rollingWindow?.messages ?? []).map(message => ({
        role: message.role,
        reasoning_content: message.writtenBy && isForeignReasoning(message.writtenBy, model) ? undefined : message.reasoning_content,
    })));
}

/** Co pokazać na guziku. `null` = nie ma żadnego skonfigurowanego modelu. */
export function describeCurrentModel(view: ModelChoiceView): CurrentModel | null {
    return currentFor(view, view.rollingWindow?.modelChoice);
}

export function listModelChoices(view: ModelChoiceView): ModelChoiceList {
    const options: ModelChoiceOption[] = [];
    for (const entry of getModelsForRole(view.env?.settings?.pkmAssistant, 'main')) {
        if (!entry?.platform || !entry.model || options.some(option => sameModel(option, entry))) continue;
        options.push(toOption(view, entry));
    }
    const fallback = defaultSelection(view);
    const current = describeCurrentModel(view);
    return {
        defaultModel: fallback && { ...toOption(view, fallback), source: fallback.source },
        options,
        current,
        currentListed: options.some(option => sameModel(option, current)),
        efforts: current?.supportsEffort ? EFFORTS : [],
    };
}

function hasConversation(view: ModelChoiceView): boolean {
    const window = view.rollingWindow;
    return !!window && (window.messages.length > 0 || !!window.conversationSummary);
}

/** Dostawca lokalny, który napisał ostatnią odpowiedź; `null` = chmura albo nieznany autor. */
function lastLocalPlatform(window: ModelChoiceView['rollingWindow'] | null | undefined): string | null {
    const platform = window?.lastAuthor?.platform;
    return platform && isLocalPlatform(platform) ? platform : null;
}

function hasConsent(choice: ConversationModelChoice | undefined, model: ModelRef): boolean {
    return choice?.cloudConsent?.some(item => sameModel(item, model)) ?? false;
}

function withConsent(choice: ConversationModelChoice | undefined, { platform, model }: ModelRef): ConversationModelChoice {
    return { ...choice, cloudConsent: [...(choice?.cloudConsent ?? []), { platform, model }] };
}

/** Odpowiadał tu model lokalny albo to on odpowie na następną wiadomość. Przeżywa przejście do chmury. */
export function isLocalConversation(view: ModelChoiceView, window: ModelChoiceView['rollingWindow'], agent: unknown): boolean {
    const next = window.modelChoice?.model ?? resolveModelSelection(view.plugin, 'main', agent as ResolverAgentLike);
    return !!window.localAuthor || !!next && isLocalPlatform(next.platform);
}

export interface PendingCloudConsent {
    model: ModelRef;
    warning: Extract<ModelChoiceWarning, { kind: 'local_to_cloud' }>;
}

/**
 * Czy następna wiadomość wyniosłaby rozmowę z urządzenia do chmury bez świadomej decyzji: ostatnią
 * odpowiedź napisał model lokalny, a wyjdzie domyślny w chmurze (zgubiony wybór, rozmowa z innego
 * urządzenia, zmieniony model agenta). `null` = wolno wysłać bez pytania. Bez zapisu i bez sieci.
 */
export function pendingCloudConsent(
    view: ModelChoiceView,
    window: ModelChoiceView['rollingWindow'] | null | undefined = view.rollingWindow,
    agent: unknown = conversationAgent<Agent>(view),
): PendingCloudConsent | null {
    const from = lastLocalPlatform(window);
    if (!from || window?.modelChoice?.model) return null;
    const next = resolveModelSelection(view.plugin, 'main', agent as ResolverAgentLike);
    if (!next || isLocalPlatform(next.platform) || hasConsent(window?.modelChoice, next)
        || getChoiceAvailability(view, next.platform) !== 'available') return null;
    return {
        model: { platform: next.platform, model: next.model },
        warning: { kind: 'local_to_cloud', from: platformLabel(from), to: platformLabel(next.platform) },
    };
}

/** Zapamiętaj zgodę do końca tej rozmowy, tylko dla tego modelu. */
export function grantCloudConsent(view: ModelChoiceView, window: ModelChoiceView['rollingWindow'], model: ModelRef): void {
    changeWindowChoice(view, window, withConsent(window.modelChoice, model));
}

function changeWindowChoice(view: ModelChoiceView, window: ModelChoiceView['rollingWindow'], choice: ConversationModelChoice | undefined): void {
    window.setModelChoice(choice);
    window.modelChoiceUnsaved = true;
    const tab = view.chatTabs?.find(item => item.isActive);
    // Rozmowa bez pliku dostanie wpis przy pierwszej wysłanej wiadomości (`send_message`).
    storeWindowChoice(view, window, { path: tab?.sessionPath, epoch: tab?.sessionEpoch });
}

function transitionWarnings(view: ModelChoiceView, before: CurrentModel | null, after: CurrentModel | null): ModelChoiceWarning[] {
    if (!before || !after || !hasConversation(view)) return [];
    const previous = view.rollingWindow.modelChoice;
    const unchanged = sameModel(before, after);
    const warnings: ModelChoiceWarning[] = [];
    if (before.platform !== after.platform) warnings.push({ kind: 'provider_changed', from: before.platformLabel, to: after.platformLabel });
    // Rozmowa jest lokalna także wtedy, gdy wybór zdążył się zgubić, a prowadził ją model lokalny.
    const localSource = before.local ? before.platform : lastLocalPlatform(view.rollingWindow);
    if (localSource && !after.local && !hasConsent(previous, after) && !(unchanged && previous?.model)) {
        warnings.push({ kind: 'local_to_cloud', from: platformLabel(localSource), to: after.platformLabel });
    }
    if (unchanged) return warnings;
    if (after.thinkingOff) warnings.push({ kind: 'thinking_off' });
    return warnings;
}

function plan(view: ModelChoiceView, change: ModelChoiceChange): { result: ModelChoiceResult; choice: ConversationModelChoice | undefined } {
    const previous = view.rollingWindow?.modelChoice;
    const before = currentFor(view, previous);
    const model = change.model === undefined ? previous?.model
        : change.model === null ? undefined : { platform: change.model.platform, model: change.model.model.trim() };
    const wanted = change.effort === undefined ? previous?.effort : change.effort ?? undefined;
    const target = model ?? defaultSelection(view);
    const effort = wanted && target && modelTakesEffort(view, target) ? wanted : undefined;
    const cloudConsent = previous?.cloudConsent;
    let choice: ConversationModelChoice | undefined = model || effort || cloudConsent
        ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(cloudConsent ? { cloudConsent } : {}) } : undefined;
    const after = currentFor(view, choice);
    const warnings = change.model === undefined ? [] : transitionWarnings(view, before, after);
    if (after && warnings.some(warning => warning.kind === 'local_to_cloud')) choice = withConsent(choice, after);
    const refused = change.model && after && after.availability !== 'available' ? after.availability : undefined;
    return {
        choice,
        result: {
            applied: false,
            ...(refused ? { refused } : {}),
            before, after,
            modelChanged: !sameModel(previous?.model, model),
            effortChanged: previous?.effort !== effort,
            effortDropped: !!wanted && !effort,
            warnings,
        },
    };
}

/** Zapisz na urządzeniu wybór zmieniony w tym oknie; niezmieniony tylko oznacza rozmowę jako używaną. */
export function storeWindowChoice(view: Pick<ModelChoiceView, 'app'>, window: ModelChoiceView['rollingWindow'], identity: ConversationIdentity): void {
    if (!identity.path) return;
    if (window.modelChoiceUnsaved) saveStoredChoice(view.app, identity, window.modelChoice);
    else touchStoredChoice(view.app, identity, window.modelChoice);
    window.modelChoiceUnsaved = false;
}

/** Co się stanie po {@link applyModelChoice}, bez żadnego zapisu. */
export function previewModelChoice(view: ModelChoiceView, change: ModelChoiceChange): ModelChoiceResult {
    return plan(view, change).result;
}

/**
 * Ustaw model, siłę albo powrót do domyślnego dla widocznej rozmowy. Działa od następnej
 * wiadomości, także wywołane w trakcie generowania. Nie pyta o zgodę: `local_to_cloud` ma sprawdzić
 * wołacz przez {@link previewModelChoice}, a zastosowanie takiej zmiany JEST zgodą i drugi raz o nią
 * nie pytamy.
 */
export function applyModelChoice(view: ModelChoiceView, change: ModelChoiceChange): ModelChoiceResult {
    const { result, choice } = plan(view, change);
    if (result.refused || !view.rollingWindow) return result;
    const consentGiven = choice?.cloudConsent !== view.rollingWindow.modelChoice?.cloudConsent;
    if (result.modelChanged || result.effortChanged || consentGiven) {
        changeWindowChoice(view, view.rollingWindow, choice);
        view._modelChoiceChanged?.();
    }
    return { ...result, applied: true };
}

/**
 * Czy rozmowa mieści się w oknie bieżącego modelu. Osobno, bo limit trzeba czasem doczytać
 * z katalogu dostawcy (najwyżej 1,5 s). `null` = mieści się albo wtyczka nie zna limitu.
 */
export async function checkContextFit(view: ModelChoiceView): Promise<ModelChoiceWarning | null> {
    const current = describeCurrentModel(view);
    if (!current || !hasConversation(view)) return null;
    const tokens = view.rollingWindow.getCurrentTokenCount();
    const agent = conversationAgent<Agent>(view) as ResolverAgentLike;
    const model = createModelForRole(view.plugin, 'main', agent, null, true, { platform: current.platform, model: current.model });
    if (!model) return null;
    const window = await contextBudgetResolver.resolve(model,
        { overrides: view.env?.settings?.pkmAssistant?.model_context_limits });
    return window.source !== 'fallback' && tokens > window.tokens
        ? { kind: 'context_too_small', tokens, limit: window.tokens } : null;
}

/** Kto napisał odpowiedź. `null` = stary zapis bez modelu albo wiadomość nie od agenta. */
export function getMessageModel(message: { role?: string; writtenBy?: MessageAuthor } | null | undefined): MessageAuthor | null {
    return message?.role === 'assistant' && message.writtenBy ? message.writtenBy : null;
}

/** Modele pasujące do fragmentu nazwy; pełna nazwa wygrywa z fragmentem dłuższej. */
export function findModelChoices(list: ModelChoiceList, fragment: string): ModelChoiceOption[] {
    const needle = fragment.trim().toLowerCase();
    if (!needle) return [];
    const names = (option: ModelChoiceOption) => [option.model, option.shortName, `${option.platform}/${option.model}`, option.fullName]
        .map(name => name.toLowerCase());
    const exact = list.options.filter(option => names(option).includes(needle));
    return exact.length > 0 ? exact : list.options.filter(option => names(option).some(name => name.includes(needle)));
}

/** Wybrany model rozmowy zniknął: tura ma się zatrzymać, a nie pojechać innym. */
export class ConversationModelUnavailableError extends Error {
    override readonly name = 'ConversationModelUnavailableError';
    /** Ten sam kod, którym odmawia konto ChatGPT; czyta go `accountTile.ts`. */
    readonly code?: string;

    constructor(message: string, code?: string) {
        super(message);
        if (code) this.code = code;
    }
}
