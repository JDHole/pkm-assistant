import test from 'ava';
import { openRouterProvider } from './open_router.js';
import { makeCtx } from '../testing/harness.js';
import type { ChatRequest } from '../contracts.js';

/** Identyfikator narzędzia z cudzej historii, którego nie przyjmie żadna z trzech rodzin. */
const FOREIGN = 'call:gemini.read/1-bardzo-dlugi-identyfikator-z-innego-modelu-0123456789-0123456789';
const request: ChatRequest = {
    messages: [
        { role: 'assistant', content: '', tool_calls: [{ id: FOREIGN, type: 'function', function: { name: 'read', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: FOREIGN, content: 'ok' },
    ],
};

function sentId(model: string): string {
    const spec = openRouterProvider.buildRequest(request, makeCtx({ modelId: model, apiKey: 'k' }), false);
    const body = JSON.parse(spec.body as string) as { messages: Array<{ tool_call_id?: string }> };
    return body.messages.find(message => message.tool_call_id)!.tool_call_id!;
}

test('alias "~rodzina" dostaje te same reguły identyfikatorów co pełna nazwa', t => {
    t.regex(sentId('~anthropic/claude-sonnet-latest'), /^[a-zA-Z0-9_-]{1,64}$/);
    t.regex(sentId('~openai/gpt-latest'), /^[\s\S]{1,40}$/);
    t.regex(sentId('~mistralai/mistral-medium-latest'), /^[a-zA-Z0-9]{9}$/);
});

test('model spoza trzech rodzin zachowuje identyfikator', t => {
    t.is(sentId('~google/gemini-flash-latest'), FOREIGN);
});
