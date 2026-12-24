/** Napis o planie nie może zepchnąć Wyślij: liczy się tylko to, co w panelu pola się nie kurczy. */
import test from 'ava';
import { readFileSync } from 'node:fs';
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

test('arkusz stylów kładzie napis tam, gdzie liczy go kod', t => {
    const css = readFileSync(new URL('../chat_view.css', import.meta.url), 'utf8');
    const rule = (selector: string) => {
        const start = css.indexOf(`\n${selector} {`);
        return start < 0 ? '' : css.slice(start, css.indexOf('}', start));
    };
    const line = rule('.pkm-chat-view .cs-plan-line');
    t.regex(line, /position: absolute;/, 'komputer: `bottom` z kodu działa tylko na elemencie wyjętym z kolumny');
    t.regex(line, /left: 0;/);
    t.regex(line, /right: 0;/);
    const phone = rule('body.is-phone .pkm-chat-view .cs-plan-line');
    t.regex(phone, /position: relative;/);
    const [, height] = /[^-]height: (\d+)px/.exec(phone)!, [, top, bottom] = /margin: -(\d+)px 0 -(\d+)px/.exec(phone)!;
    const taken = Number(height) - Number(top) - Number(bottom);
    t.true(hasRoomForPlanLine(44 + taken, []), 'napis zajmuje dokładnie tyle, ile liczy kod');
    t.false(hasRoomForPlanLine(43 + taken, []));
    t.regex(css, new RegExp(`cs-plan-line:not\\(\\.is-hidden, \\.is-squeezed\\) \\+ \\.cs-input-panel \\{ max-height: calc\\(100% - ${44 + taken}px\\)`));
    for (const state of ['.pkm-chat-view .cs-plan-line.is-hidden,', 'body.is-phone .pkm-chat-view .cs-plan-line.is-squeezed {']) t.true(css.includes(state));
});

test('czas czekania', t => {
    setLocale('pl');
    t.deepEqual([0, 9_900, 59_999, 60_000, 96_000, -5].map(elapsedText), ['0 s', '9 s', '59 s', '1 min 0 s', '1 min 36 s', '0 s']);
    setLocale('en');
});
