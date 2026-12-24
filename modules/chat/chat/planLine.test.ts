/** Napis o planie nie może zepchnąć Wyślij: liczy się tylko to, co w panelu pola się nie kurczy. */
import test from 'ava';
import { setLocale } from '../../../core/i18n/index.js';
import { hasRoomForPlanLine } from './planLine.js';
import { elapsedText } from './waitingAnswer.js';

const part = (offsetHeight: number, cls = '') => ({ offsetHeight, classList: { contains: (name: string) => name === cls } as unknown as DOMTokenList });

test('napis ustępuje dopiero, gdy samo pole i guziki zabierają miejsce', t => {
    const field = part(160), buttons = part(52);
    t.true(hasRoomForPlanLine(470, [part(300, 'cs-input-extras'), field, buttons]), 'załączniki się przewijają');
    t.true(hasRoomForPlanLine(281, [field, buttons]));
    t.false(hasRoomForPlanLine(280, [field, buttons]));
});

test('czas czekania', t => {
    setLocale('pl');
    t.deepEqual([0, 9_900, 59_999, 60_000, 96_000, -5].map(elapsedText), ['0 s', '9 s', '59 s', '1 min 0 s', '1 min 36 s', '0 s']);
    setLocale('en');
});
