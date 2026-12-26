import test from 'ava';
import { getLocale, setInstructionLanguage, setLocale } from '../../core/i18n/index.js';
import { emptySearchNote, firstWordStem } from './searchHints.js';

const savedLocale = getLocale();
test.afterEach.always(() => {
    setLocale(savedLocale);
    setInstructionLanguage('en');
});

test('firstWordStem bierze pierwsze znaczące słowo po polsku i po angielsku', t => {
    t.is(firstWordStem('do żółwiego domu'), 'żółwie');
    t.is(firstWordStem('podróżowanie'), 'podróżowan');
    t.is(firstWordStem('traveling'), 'traveli');
    t.is(firstWordStem('meeting notes'), 'meeti');
    t.is(firstWordStem('domu'), 'domu');
    t.is(firstWordStem('do it'), 'do');
    t.is(firstWordStem('   '), '');
});

test('emptySearchNote mówi o frazie, słowie i folderze w języku instrukcji', t => {
    setLocale('en');
    setInstructionLanguage('en');
    t.is(emptySearchNote('do żółwiego domu'),
        'Nothing contains the whole phrase "do żółwiego domu" literally. Search with one word, for example "żółwie".');
    t.is(emptySearchNote('traveling'),
        'Nothing contains "traveling". Search with a word stem, for example "traveli", a synonym or another language.');
    t.is(emptySearchNote('domu'),
        'Nothing contains "domu". Try a synonym, or the same word in the language of the user\'s notes.');
    t.is(emptySearchNote('traveling abroad', 'Missing'),
        'No results in folder "Missing" (it may not exist). Call search again without where.folder.');
    t.is(emptySearchNote('traveling abroad', 'Notes', { folderAccessible: true, hasList: true }),
        'Nothing in folder "Notes" contains "traveling abroad". Call list with this folder to see its notes, or search without where.folder.');
    t.is(emptySearchNote('traveling abroad', 'Notes', { folderAccessible: true, hasList: false }),
        'Nothing in folder "Notes" contains "traveling abroad". Call search without where.folder.');
    t.is(emptySearchNote('', 'Notes', { folderAccessible: true, hasList: true }),
        'Folder "Notes" has no matching notes. Call list with this folder to see its notes, or search without where.folder.');
    t.is(emptySearchNote('', 'Notes', { folderAccessible: true, hasList: false }),
        'Folder "Notes" has no matching notes. Call search without where.folder.');
    t.is(emptySearchNote('   '), undefined);

    setLocale('pl');
    setInstructionLanguage('interface');
    t.is(emptySearchNote('do żółwiego domu'),
        'Nic nie zawiera dosłownie całej frazy "do żółwiego domu". Szukaj jednym słowem, na przykład "żółwie".');
    t.is(emptySearchNote('traveling'),
        'Nic nie zawiera "traveling". Szukaj rdzeniem słowa, na przykład "traveli", synonimem albo w innym języku.');
    t.is(emptySearchNote('domu'),
        'Nic nie zawiera "domu". Spróbuj synonimu albo tego samego słowa w języku notatek użytkownika.');
    t.is(emptySearchNote('traveling abroad', 'Brak'),
        'Brak wyników w folderze "Brak" (może go nie być). Wywołaj search jeszcze raz bez where.folder.');
    t.is(emptySearchNote('traveling abroad', 'Notatki', { folderAccessible: true, hasList: true }),
        'Nic w folderze "Notatki" nie zawiera "traveling abroad". Wywołaj list z tym folderem, żeby zobaczyć jego notatki, albo search bez where.folder.');
    t.is(emptySearchNote('traveling abroad', 'Notatki', { folderAccessible: true, hasList: false }),
        'Nic w folderze "Notatki" nie zawiera "traveling abroad". Wywołaj search bez where.folder.');
});
