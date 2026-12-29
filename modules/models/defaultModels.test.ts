import test from 'ava';
import { clearModelCache, resolveModelSelection } from './modelResolver.js';
import { CHAT_PROVIDERS, PROVIDER_INFO } from './registry.js';
import { isVisionModel } from './capabilities.js';
import { needsReasoningHistory } from './reasoningHistory.js';
import { OnboardingModal } from '../onboarding/OnboardingModal.js';
import type { ChatSettingsSlice, ProviderId, ResolverPluginLike } from './contracts.js';

/**
 * Modele, których nie wolno podać jako domyślnych: wyłączone, z ogłoszoną datą wyłączenia
 * albo bez narzędzi. Jedno miejsce; dopisuj z datą i adresem źródła.
 */
const RETIRED_MODELS: ReadonlyMap<string, { since: string; source: string }> = new Map([
    ['claude-sonnet-4-20250514', { since: '2026-06-15', source: 'https://platform.claude.com/docs/en/about-claude/model-deprecations' }],
    ['anthropic/claude-sonnet-4-20250514', { since: '2026-12-25 (brak w katalogu)', source: 'https://openrouter.ai/api/v1/models' }],
    ['gemini-1.5-pro', { since: '2025-09-29', source: 'https://ai.google.dev/gemini-api/docs/changelog' }],
    ['gemini-2.0-flash', { since: '2026-06-01', source: 'https://ai.google.dev/gemini-api/docs/deprecations' }],
    ['llama-3.3-70b-versatile', { since: '2026-08-16', source: 'https://console.groq.com/docs/deprecations' }],
    ['deepseek-chat', { since: '2026-07-24', source: 'https://api-docs.deepseek.com/updates' }],
    ['deepseek-reasoner', { since: '2026-07-24', source: 'https://api-docs.deepseek.com/updates' }],
    ['grok-3-mini', { since: '2026-12-25 (brak na liście modeli)', source: 'https://docs.x.ai/docs/models' }],
    ['grok-3-mini-beta', { since: '2026-12-25 (brak na liście modeli)', source: 'https://docs.x.ai/docs/models' }],
    ['gpt-4o', { since: '2027-01-14', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['gpt-4o-mini', { since: '2027-01-14', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['gpt-4.1', { since: '2027-01-14', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['gpt-4.1-mini', { since: '2027-01-14', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['gpt-5', { since: '2026-12-11', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['gpt-5-mini', { since: '2026-12-11', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['gpt-5-nano', { since: '2026-12-11', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['gpt-5.1', { since: '2027-04-01', source: 'https://developers.openai.com/api/docs/deprecations' }],
    ['llama3', { since: '2026-12-25 (bez narzędzi)', source: 'https://ollama.com/library/llama3' }],
]);

const PROVIDERS = Object.keys(CHAT_PROVIDERS) as ProviderId[];

/** Wtyczka, w której user wkleił klucz i nie dodał żadnego modelu. */
const freshPlugin = (chat: ChatSettingsSlice): ResolverPluginLike => ({
    env: { settings: { pkmAssistant: { chat } }, config: { chat: { providers: CHAT_PROVIDERS } } },
} as unknown as ResolverPluginLike);

const fromResolver = (platform: ProviderId) =>
    resolveModelSelection(freshPlugin({ platform, apiKeys: { [platform]: 'k' } }), 'main')?.model;

test.beforeEach(() => clearModelCache());

test('żaden dostawca nie dostaje domyślnie modelu z listy wycofanych', t => {
    const hits = PROVIDERS.flatMap(platform => [
        ['resolver', fromResolver(platform)],
        ['registry', PROVIDER_INFO[platform].defaultModel],
        ['provider', CHAT_PROVIDERS[platform].info.defaultModel],
    ].filter(([, model]) => RETIRED_MODELS.has(model ?? '')).map(([where, model]) => `${platform}/${where}: ${model}`));
    t.deepEqual(hits, []);
});

test('resolver, registry i dostawca podają ten sam model domyślny', t => {
    for (const platform of PROVIDERS) {
        if (platform === 'chatgpt') continue; // konto, nie klucz - resolver wymaga logowania
        const expected = PROVIDER_INFO[platform].defaultModel || undefined;
        t.is(fromResolver(platform), expected, platform);
        t.is(CHAT_PROVIDERS[platform].info.defaultModel, PROVIDER_INFO[platform].defaultModel, platform);
    }
});

test('Ollama bez wybranego modelu nie dostaje zgadniętej nazwy', t => {
    t.is(resolveModelSelection(freshPlugin({ platform: 'ollama' }), 'main'), null);
    t.is(resolveModelSelection(freshPlugin({}), 'main'), null, 'świeża instalacja bez kluczy');
});

test('zapisany przez usera model zostaje, także wycofany', t => {
    for (const [platform, model] of [['ollama', 'llama3'], ['deepseek', 'deepseek-chat'], ['gemini', 'gemini-1.5-pro']]) {
        const plugin = freshPlugin({ platform, apiKeys: { [platform]: 'k' }, models: { [platform]: model } });
        t.is(resolveModelSelection(plugin, 'main')?.model, model);
    }
    t.false(needsReasoningHistory('deepseek', 'deepseek-chat'), 'stara nazwa nie myśli');
});

test('modele domyślne mają właściwie rozpoznane widzenie obrazów', t => {
    const vision = Object.fromEntries((['anthropic', 'openai', 'gemini', 'deepseek', 'groq', 'xai', 'open_router'] as const)
        .map(providerId => [providerId, isVisionModel({ providerId, modelId: fromResolver(providerId) })]));
    t.deepEqual(vision, { anthropic: true, openai: true, gemini: true, deepseek: true, groq: false, xai: true, open_router: true });
});

test('domyślny DeepSeek myśli, więc wymaga odsyłania myślenia', t => {
    t.true(needsReasoningHistory('deepseek', fromResolver('deepseek') ?? ''));
});

/** Element, który pamięta obsługę kliknięcia - atrapa DOM z harnessu ją gubi. */
type FakeEl = {
    click?: (event: { preventDefault(): void }) => void;
    cls: string;
    children: FakeEl[];
    [method: string]: unknown;
};
function fakeEl(cls = ''): FakeEl {
    const el: FakeEl = { cls, children: [] };
    const child = (options?: string | { cls?: string }) => {
        const made = fakeEl(typeof options === 'string' ? options : options?.cls ?? '');
        el.children.push(made);
        return made;
    };
    Object.assign(el, {
        createDiv: child,
        createSpan: child,
        createEl: (_tag: string, options?: { cls?: string }) => child(options),
        addEventListener: (_name: string, handler: FakeEl['click']) => { el.click = handler; },
        querySelector: () => null,
        empty: () => { el.children = []; },
    });
    return el;
}
const all = (el: FakeEl): FakeEl[] => [el, ...el.children.flatMap(all)];

/** Klika każdą kartę dostawcy chmurowego i zapisuje, co kreator wpisał do ustawień. */
async function savedByWizard(): Promise<Record<string, string>> {
    const settings: { pkmAssistant?: { modelLibrary?: { main?: Array<{ platform: string; model: string; isDefault: boolean }> } } } = {};
    const modal = new OnboardingModal({} as never, { env: { settings }, openChatView() {} });
    const el = fakeEl();
    modal._renderStep2Cloud(el as unknown as HTMLElement);
    modal._render = () => {};
    all(el).find(node => node.cls === 'pkm-onboarding-other-toggle')!.children[0].click!({ preventDefault() {} });
    const saved: Record<string, string> = {};
    for (const card of all(el).filter(node => node.cls === 'pkm-onboarding-provider-card')) {
        card.click!({ preventDefault() {} });
        modal._apiKey = 'k';
        await modal._saveCloudAndFinish();
        const { platform, model } = settings.pkmAssistant!.modelLibrary!.main![0];
        saved[platform] = model;
    }
    return saved;
}

test('kreator zapisuje żywe modele, te same co reszta wtyczki', async t => {
    const saved = await savedByWizard();
    t.deepEqual(Object.keys(saved).sort(), ['anthropic', 'deepseek', 'gemini', 'groq', 'open_router', 'openai', 'xai']);
    t.deepEqual(Object.entries(saved).filter(([, model]) => RETIRED_MODELS.has(model)), []);
    for (const [platform, model] of Object.entries(saved)) t.is(model, PROVIDER_INFO[platform as ProviderId].defaultModel, platform);
});
