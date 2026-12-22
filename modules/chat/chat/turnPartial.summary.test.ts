/** R-03: Stop w trakcie odpowiedzi -> plik sesji -> archiwum -> materiał streszczenia. */
import test from 'ava';
import { AgentMemory, conversationTurns } from '../../memory/index.js';
import { ArrayMessageStore, runAgentLoop } from '../../agent-loop/index.js';
import type { AgentLoopPartialSnapshot, RunAgentLoopOptions } from '../../agent-loop/index.js';
import { setLocale } from '../../../core/i18n/index.js';
import { RollingWindow } from './RollingWindow.js';
import { ChatTurnPartialState } from './turnPartial.js';

for (const locale of ['pl', 'en']) for (const withTool of [false, true])
test.serial(`odpowiedź przerwana Stopem trafia do streszczenia bez wyników narzędzi (${locale}, narzędzie=${withTool})`, async t => {
    setLocale(locale);
    t.teardown(() => setLocale('en'));
    const files = new Map<string, string>();
    const memory = new AgentMemory({ adapter: {
        exists: async path => files.has(path), mkdir: async () => {}, remove: async path => { files.delete(path); },
        read: async path => { const text = files.get(path); if (text === undefined) throw new Error('missing'); return text; },
        write: async (path, text) => { files.set(path, text); },
        append: async (path, text) => { files.set(path, (files.get(path) ?? '') + text); },
        list: async folder => ({ files: [...files.keys()].filter(path => path.startsWith(folder + '/')), folders: [] }),
    } }, 'Mira');
    const path = await memory.appendToActiveSession({ type: 'user_message', content: 'Gdzie jest rower?' });
    const partial = new ChatTurnPartialState({ agentName: 'Mira', ownerTabKey: 'a', sessionPath: path, turnId: 1, rw: new RollingWindow(), memory });
    const stop = new AbortController();
    let rounds = 0;
    await runAgentLoop({
        model: { stream(_payload: unknown, handlers: { chunk(r: unknown): void; done(r: unknown): void }) {
            if (withTool && rounds++ === 0) {
                handlers.done({ choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search', arguments: '{}' } }] } }] });
                return;
            }
            handlers.chunk({ choices: [{ message: { content: 'Rower stoi w piwnicy, a klucz' } }] });
            stop.abort();
        }, stopStream() {} },
        store: new ArrayMessageStore([{ role: 'user', content: 'Gdzie jest rower?' }]),
        resolveTools: () => [{ type: 'function', function: { name: 'search', parameters: {} } }],
        executeToolCall: async () => 'WYNIK-NARZĘDZIA',
        abortSignal: stop.signal,
        shouldAbort: () => stop.signal.aborted,
        callbacks: { partial: (snapshot: AgentLoopPartialSnapshot) => partial.publish(snapshot) },
    } as unknown as RunAgentLoopOptions);
    await partial.persisted();
    t.is(partial.storageError, false);
    t.is(files.get(path)!.includes('WYNIK-NARZĘDZIA'), withTool, 'paragon w pliku cytuje wynik narzędzia');

    const archived = await memory.archiveActiveSession(path);
    setLocale(locale === 'pl' ? 'en' : 'pl');
    t.deepEqual(conversationTurns((await memory.loadActiveSession(archived!)).messages), [
        { role: 'user', content: 'Gdzie jest rower?' },
        { role: 'assistant', content: "Rower stoi w piwnicy, a klucz\n[the agent's answer was interrupted here]" },
    ]);
});
