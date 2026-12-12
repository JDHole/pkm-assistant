import test from 'ava';
import { reserveScrollSpace } from './scrollReservation.js';

test('rezerwa uwzględnia wysokość panelu w obu właściwościach', t => {
    const element = { style: { paddingBottom: '', scrollPaddingBottom: '' } };
    reserveScrollSpace(element, 240);
    t.is(element.style.paddingBottom, '264px');
    t.is(element.style.scrollPaddingBottom, '264px');
});

test('zerowa lub niepoprawna wysokość zachowuje bezpieczny fallback', t => {
    for (const height of [0, NaN]) {
        const element = { style: { paddingBottom: '', scrollPaddingBottom: '' } };
        reserveScrollSpace(element, height);
        t.is(element.style.paddingBottom, '120px');
        t.is(element.style.scrollPaddingBottom, '120px');
    }
});
