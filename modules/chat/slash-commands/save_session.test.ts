import test from 'ava';
import { setLocale } from '../../../core/i18n/index.js';
import { describeAnalysisFailure } from './save_session.js';

setLocale('pl');
test('opisuje przerwanie analizy zrozumiałym komunikatem', t => {
    const message = describeAnalysisFailure({ name: 'AbortError', message: 'request aborted' });

    t.is(message, 'Analiza sesji została przerwana. Możesz ją ponowić albo przejść dalej bez notatek.');
});

test('opisuje timeout analizy bez surowego błędu', t => {
    const message = describeAnalysisFailure(new Error('Request timed out'));

    t.is(message, 'Model nie odpowiedział na czas, więc nie ma propozycji notatek ani przekazania dla następnej rozmowy. Możesz ponowić analizę albo przejść dalej bez nich.');
});

test('rozpoznaje timeout z kodu streamu', t => {
    const error = Object.assign(new Error('Stream stalled: 60000ms without a chunk'), { code: 'stream_stalled' });
    t.is(describeAnalysisFailure(error), 'Model nie odpowiedział na czas, więc nie ma propozycji notatek ani przekazania dla następnej rozmowy. Możesz ponowić analizę albo przejść dalej bez nich.');
});

test('rozpoznaje przerwanie z kodu streamu bez podciagu abort w komunikacie', t => {
    const error = Object.assign(new Error('stream closed by caller'), { code: 'aborted' });
    t.is(describeAnalysisFailure(error), 'Analiza sesji została przerwana. Możesz ją ponowić albo przejść dalej bez notatek.');
});

test('opisuje pozostałe błędy analizy ogólnym komunikatem bez ujawniania szczegółów', t => {
    const message = describeAnalysisFailure(new Error('boom'));

    t.is(message, 'Model zwrócił błąd albo nieczytelną odpowiedź, więc nie ma propozycji notatek ani przekazania dla następnej rozmowy. Szczegóły są w logu. Możesz ponowić analizę albo przejść dalej bez nich.');
    t.false(message?.includes('boom'));
});
