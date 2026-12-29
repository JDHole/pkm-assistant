import test from 'ava';
import { setInstructionLanguage, setLocale, t as translate } from '../../core/i18n/index.js';
import { buildMachineView } from './chat/machineMessage.js';
import { resultsForArchive } from './undeliveredResults.js';
import type { SubResultRuntime } from './undeliveredResults.js';

test.serial('undelivered result in the archive: model language in the file, interface language on screen', t => {
    t.teardown(() => { setLocale('en'); setInstructionLanguage('en'); });
    const task = {
        id: 'sub/worker#1', name: 'worker', agentName: 'Mira', status: 'done', createdAt: 0, startedAt: 0, endedAt: 1000, steps: [], budget: {},
        background: true, origin: { agentName: 'Mira', sessionPath: 'agents/mira/a.md' },
        outcome: { end: { kind: 'finished' }, completeness: 'unconfirmed', hasAnswer: true, hasMaterial: true, effects: [] },
        result: { text: 'Raport o Radomiu', toolsUsed: [], durationMs: 1000, usage: null },
    };
    const runtime = { subTaskRegistry: { list: () => [task], getTask: () => task }, subTaskNotifier: { pending: () => [task] } } as unknown as SubResultRuntime;
    for (const [language, sentence, footer] of [
        ['en', '[Sub-agent result that did not reach the agent before this conversation was archived]', translate('chat.subagent_notification.footer', undefined, 'en')],
        ['interface', '[Wynik sub-agenta, który nie doszedł do agenta przed archiwizacją rozmowy]', translate('chat.subagent_notification.footer', undefined, 'pl')],
    ]) {
        setLocale('pl');
        setInstructionLanguage(language);
        const [{ runId, text }] = resultsForArchive(runtime, { agentName: 'Mira', sessionPath: 'agents/mira/a.md' });
        t.is(runId, 'sub/worker#1');
        t.true(text.includes(`\n\n${sentence}\n\n`), text);
        t.true(text.includes('Raport o Radomiu'));
        t.false(text.includes(footer), 'no order to act: nobody acts in the archive');

        const view = buildMachineView({ role: 'user', content: text }, { t: translate });
        t.is(view?.kind, 'subtask_notification');
        // Kafelek rysuje `material`: polskie zdanie i raport, bez informacji przeznaczonej dla modelu.
        t.is(view?.subAgentResult?.material, '[Wynik sub-agenta, który nie doszedł do agenta przed archiwizacją rozmowy]\n\nRaport o Radomiu');
    }
});
