import test from 'ava';
import { estimateContextWindow, formatTokenCount, getContextLevel } from './TokenViewerUtils.js';
import { TokenViewerWidget } from './TokenViewerWidget.js';
import type { ChatViewLike } from './chatViewShape.js';

test('formatTokenCount keeps slim UI labels short', t => {
    t.is(formatTokenCount(950), '950');
    t.is(formatTokenCount(12500), '12.5k');
    t.is(formatTokenCount(273500), '273.5k');
    t.is(formatTokenCount(1000000), '1.0M');
});

test('getContextLevel follows 50/70/90 thresholds', t => {
    t.is(getContextLevel(49), 'calm');
    t.is(getContextLevel(50), 'warm');
    t.is(getContextLevel(70), 'hot');
    t.is(getContextLevel(90), 'critical');
});

test('estimateContextWindow maps known model families', t => {
    t.is(estimateContextWindow({ platform: 'xai', model: 'grok-4-fast' }), 2000000);
    t.is(estimateContextWindow({ platform: 'gemini', model: 'gemini-2.5-pro' }), 1048576);
    t.is(estimateContextWindow({ platform: 'openai', model: 'gpt-5.2' }), 400000);
    t.is(estimateContextWindow({ platform: 'anthropic', model: 'claude-sonnet-4-5-20250929' }), 200000);
});

// ── rozbicie okna liczone RAZ na odświeżenie ─────────────
// `update()` leci po każdym zdarzeniu usage, czyli kilkanaście razy na turę.

test('update(): zamknięte okienko nic nie liczy, otwarte liczy rozbicie dokładnie raz', t => {
    let counted = 0;
    const breakdown = { total: 1200, max: 100000, layer1: { messages: 200, system_prompt: 1000 }, layer2: {}, buffer: {}, cache: null, items: { messages: [] } };
    const view = { ...makeFakeView(), _chatBody: createDiv(), rollingWindow: { getBreakdown: () => { counted++; return breakdown; } } } as unknown as ChatViewLike;
    const widget = new TokenViewerWidget(view);
    widget.update(true);
    t.is(counted, 0);
    widget.togglePopover();
    t.teardown(() => widget.closePopover());
    Object.defineProperty(widget.popover!, 'isConnected', { configurable: true, value: true });
    counted = 0;
    widget.update();
    t.is(counted, 1);
});

// ── resolveRoleMax na agencie BEZ modelu (bug B2) ─────────────
//
// `configured` bywa `null` (agent bez modelu dla tej roli I pusty `modelLibrary` w
// ustawieniach) - `typeof null === 'object'` wysyłał `null` w gałąź obiektową i
// `null.platform` rzucało `TypeError`. Wołacz (`getRoleData`) nie łapie tego wyjątku,
// więc Token Viewer całego czatu padał przy pierwszym odświeżeniu dla takiej roli.
//
// Instancja jest realna (nie atrapa) - `obsidian` (Modal/Notice) i DOM (`createDiv`/`createEl`)
// dostaje z atrapy `pkm-assistant-harness`, `getRoleData`/`resolveRoleMax` woła się dokładnie
// tak, jak robi to `update()`.

function makeFakeView(overrides: { agent?: unknown; modelLibrary?: Record<string, unknown> } = {}): ChatViewLike {
    return {
        plugin: {
            agentManager: {
                getActiveAgent: () => overrides.agent ?? null,
            },
        },
        env: {
            settings: {
                pkmAssistant: {
                    modelLibrary: overrides.modelLibrary ?? {},
                },
            },
        },
        tokenTracker: {
            getSessionTotal: () => ({ byRole: {} }),
            hasEstimates: () => false,
        },
        rollingWindow: null,
    } as unknown as ChatViewLike;
}

test('resolveRoleMax: agent bez modelu i pusty modelLibrary -> fallback okna, nie TypeError', t => {
    const view = makeFakeView({ agent: { name: 'sin-modelo', models: {} } });
    const widget = new TokenViewerWidget(view);
    t.notThrows(() => widget.resolveRoleMax('researcher'));
    // Ten sam fallback, którego `estimateContextWindow` używa dla KAŻDEGO nierozpoznanego
    // modelu (platform/model puste -> żaden klucz się nie łapie) - "brak modelu" dostaje
    // dokładnie tę samą, już istniejącą, sensowną wartość domyślną, a nie 0 ani wyjątek.
    t.is(widget.resolveRoleMax('researcher'), 200000);
});

test('getRoleData (caller resolveRoleMax): agent bez modelu -> max=200000, used liczone normalnie', t => {
    const view = makeFakeView({ agent: { name: 'sin-modelo', models: {} } });
    const widget = new TokenViewerWidget(view);
    const data = widget.getRoleData('researcher');
    t.deepEqual(data, { used: 0, max: 200000, breakdown: null, session: { input: 0, output: 0 } });
});

test('resolveRoleMax: agent null (brak agenta aktywnego) też dostaje fallback, nie TypeError', t => {
    const view = makeFakeView({ agent: null });
    const widget = new TokenViewerWidget(view);
    t.is(widget.resolveRoleMax('researcher'), 200000);
});


test('device models: token viewer uses the device sub-agent library', t => {
    const view = makeFakeView({ agent: { models: { researcher: { platform: 'anthropic', model: 'claude-sonnet-4-5' } } },
        modelLibrary: { minion: [{ platform: 'gemini', model: 'gemini-2.5-pro', isDefault: true }] } });
    const widget = new TokenViewerWidget(view);
    t.is(widget.resolveRoleMax('researcher'), 200000);
    view.env.settings.pkmAssistant!.useDeviceModels = true;
    t.is(widget.resolveRoleMax('researcher'), 1048576);
});
