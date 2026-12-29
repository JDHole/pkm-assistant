import test from 'ava';
import { getLocale, setInstructionLanguage, setLocale } from '../../core/i18n/index.js';
import { emptySearchNote, firstWordStem } from './searchHints.js';

const savedLocale = getLocale();
test.afterEach.always(() => {
    setLocale(savedLocale);
    setInstructionLanguage('en');
});

test('firstWordStem bierze najdłuższe słowo mające co najmniej 4 litery', t => {
    t.is(firstWordStem('do żółwiego domu'), 'żółwie');
    t.is(firstWordStem('podróżowanie'), 'podróżowan');
    t.is(firstWordStem('traveling'), 'traveli');
    t.is(firstWordStem('meeting notes'), 'meeti');
    t.is(firstWordStem('domu'), 'domu');
    t.is(firstWordStem('do it'), '');
    t.is(firstWordStem('co to jest inwazyjnosc'), 'inwazyjno');
    t.is(firstWordStem('   '), '');
});

test('emptySearchNote mówi o frazie, słowie, rdzeniu, filtrach i uciętym skanie w języku instrukcji', t => {
    setLocale('en');
    setInstructionLanguage('en');
    t.is(emptySearchNote('do żółwiego domu', undefined, { stem: 'żółwie' }),
        'Nothing contains "do żółwiego domu" or its stem "żółwie". Try a synonym, or the word in the language of the user\'s notes.');
    t.is(emptySearchNote('traveling', undefined, { stem: 'traveli' }),
        'Nothing contains "traveling" or its stem "traveli". Try a synonym, or the word in the language of the user\'s notes.');
    t.is(emptySearchNote('traveling', undefined, { filters: ['where.glob'], stem: 'traveli' }),
        'Nothing matching the filters (where.glob) contains "traveling" or its stem "traveli". Search without the filters, or use fewer of them.');
    t.is(emptySearchNote('traveling', undefined, { filters: ['where.yaml', 'where.links_to'] }),
        'Nothing matching the filters (where.yaml, where.links_to) contains "traveling". Search without the filters, or use fewer of them.');
    t.is(emptySearchNote('', undefined, { filters: ['where.glob'] }),
        'No notes match the filters (where.glob). Call search without the filters.');
    t.is(emptySearchNote('traveling', undefined, { truncated: { scanned: 300, candidates: 640 } }),
        'Only part of the vault was searched (300 of 640 notes). Narrow the search with where.folder.');
    t.is(emptySearchNote('domu'),
        'Nothing contains "domu". Try a synonym, or the same word in the language of the user\'s notes.');
    t.is(emptySearchNote('do żółwiego domu'),
        'Nothing contains the whole phrase "do żółwiego domu" literally. Search with one word, for example "żółwie".');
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
    t.is(emptySearchNote('do żółwiego domu', undefined, { stem: 'żółwie' }),
        'Nic nie zawiera "do żółwiego domu" ani jego rdzenia "żółwie". Spróbuj synonimu albo tego samego słowa w języku notatek użytkownika.');
    t.is(emptySearchNote('traveling', undefined, { filters: ['where.glob'], stem: 'traveli' }),
        'Nic pasującego do filtrów (where.glob) nie zawiera "traveling" ani jego rdzenia "traveli". Szukaj bez filtrów albo z mniejszą ich liczbą.');
    t.is(emptySearchNote('traveling', undefined, { truncated: { scanned: 300, candidates: 640 } }),
        'Przeszukano tylko część vaulta (300 z 640 notatek). Zawęź wyszukiwanie przez where.folder.');
    t.is(emptySearchNote('domu'),
        'Nic nie zawiera "domu". Spróbuj synonimu albo tego samego słowa w języku notatek użytkownika.');
    t.is(emptySearchNote('do żółwiego domu'),
        'Nic nie zawiera dosłownie całej frazy "do żółwiego domu". Szukaj jednym słowem, na przykład "żółwie".');
    t.is(emptySearchNote('traveling abroad', 'Brak'),
        'Brak wyników w folderze "Brak" (może go nie być). Wywołaj search jeszcze raz bez where.folder.');
    t.is(emptySearchNote('traveling abroad', 'Notatki', { folderAccessible: true, hasList: true }),
        'Nic w folderze "Notatki" nie zawiera "traveling abroad". Wywołaj list z tym folderem, żeby zobaczyć jego notatki, albo search bez where.folder.');
    t.is(emptySearchNote('traveling abroad', 'Notatki', { folderAccessible: true, hasList: false }),
        'Nic w folderze "Notatki" nie zawiera "traveling abroad". Wywołaj search bez where.folder.');
});
