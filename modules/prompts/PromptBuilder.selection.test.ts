import test from 'ava';
import { PromptBuilder } from './PromptBuilder.js';
import { setLocale, tm } from '../../core/i18n/index.js';

test.serial('ekipa trzech subów dostaje regułę wyboru po opisach', t => {
    setLocale('pl');
    try {
        const builder = new PromptBuilder();
        builder.build({ name: 'Tola' }, { availableToolNames: ['delegate'], delegateList: [
            { name: 'Lena', description: 'research rynku' }, { name: 'Marek', description: 'edycja notatek' }, { name: 'Iga', description: 'analiza danych' },
        ] });
        const sections = builder.getSections();
        t.true(sections.find(s => s.key === 'team')!.content.includes('Lena: research rynku'));
        t.true(sections.find(s => s.key === 'delegation')!.content.includes(tm('prompt.delegate.choose_team')));
        const empty = new PromptBuilder();
        empty.build({ name: 'Tola' } as never, { availableToolNames: ['delegate'], delegateList: [] });
        const emptyGuide = empty.getSections().find(s => s.key === 'delegation');
        t.truthy(emptyGuide);
        t.false(emptyGuide!.content.includes(tm('prompt.delegate.choose_team')));
    } finally { setLocale('en'); }
});
