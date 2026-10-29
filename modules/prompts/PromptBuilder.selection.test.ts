import test from 'ava';
import { PromptBuilder } from './PromptBuilder.js';
import { setLocale } from '../../core/i18n/index.js';

test.serial('ekipa trzech subów dostaje regułę wyboru po opisach', t => {
    setLocale('pl');
    try {
        const builder = new PromptBuilder();
        builder.build({ name: 'Tola' } as never, { hasDelegates: true, delegateList: [
            { name: 'Lena', description: 'research rynku' }, { name: 'Marek', description: 'edycja notatek' }, { name: 'Iga', description: 'analiza danych' },
        ] } as never);
        const sections = builder.getSections();
        t.true(sections.find(s => s.key === 'decision_tree')!.content.includes('Lena (research rynku), Marek (edycja notatek), Iga (analiza danych)'));
        t.true(sections.find(s => s.key === 'delegate_guide')!.content.includes('Porównaj zadanie z opisami swoich subów z listy ekipy.'));
        const empty = new PromptBuilder();
        empty.build({ name: 'Tola' } as never, {} as never);
        t.is(empty.getSections().find(s => s.key === 'delegate_guide'), undefined);
    } finally { setLocale('en'); }
});
