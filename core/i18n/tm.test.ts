import test from 'ava';
import {
    t,
    tm,
    setLocale,
    setInstructionLanguage,
    getInstructionLocale,
} from './index.js';
import {
    tm as barrelTm,
    setInstructionLanguage as barrelSetInstructionLanguage,
    getInstructionLocale as barrelGetInstructionLocale,
} from '../index.js';
import { pl } from './pl.js';
import { en } from './en.js';

const KEY = 'mcp.read.desc';

test.serial('tm: domyślnie oddaje angielski także przy polskim interfejsie, a w trybie interface idzie za językiem interfejsu', t2 => {
    t2.teardown(() => {
        setInstructionLanguage('en');
        setLocale('en');
    });

    // Domyślny tryb ('en') przy polskim interfejsie: t() daje PL, tm() daje EN.
    setLocale('pl');
    t2.is(getInstructionLocale(), 'en');
    t2.is(t(KEY), pl[KEY]);
    t2.is(tm(KEY), en[KEY]);
    t2.not(pl[KEY], en[KEY]);

    // Tryb 'interface': tm() oddaje polski.
    setInstructionLanguage('interface');
    t2.is(getInstructionLocale(), 'pl');
    t2.is(tm(KEY), pl[KEY]);

    // Zmiana języka interfejsu w trakcie działania: tm() idzie za nim bez restartu.
    setLocale('en');
    t2.is(getInstructionLocale(), 'en');
    t2.is(tm(KEY), en[KEY]);

    setLocale('pl');
    t2.is(getInstructionLocale(), 'pl');
    t2.is(tm(KEY), pl[KEY]);

    // Powrót na 'en': znów angielski mimo polskiego interfejsu.
    setInstructionLanguage('en');
    t2.is(getInstructionLocale(), 'en');
    t2.is(tm(KEY), en[KEY]);
});

test.serial('setInstructionLanguage: nieznana wartość spada na en', t2 => {
    t2.teardown(() => {
        setInstructionLanguage('en');
        setLocale('en');
    });

    setLocale('pl');
    for (const invalid of ['pl', 'de', '', 'INTERFACE', undefined, null, 42, {}]) {
        setInstructionLanguage('interface');
        t2.is(getInstructionLocale(), 'pl');
        setInstructionLanguage(invalid);
        t2.is(getInstructionLocale(), 'en');
        t2.is(tm(KEY), en[KEY]);
    }
});

test.serial('tm: przekazuje parametry interpolacji i jest reeksportowane przez barrel core/index.ts', t2 => {
    t2.teardown(() => {
        setInstructionLanguage('en');
        setLocale('en');
    });

    setLocale('pl');
    setInstructionLanguage('en');
    t2.is(barrelGetInstructionLocale(), 'en');
    t2.is(barrelTm('summarizer.kept_messages', { count: 4 }), en['summarizer.kept_messages'].replace('{{count}}', '4'));

    barrelSetInstructionLanguage('interface');
    t2.is(barrelGetInstructionLocale(), 'pl');
    t2.is(barrelTm('summarizer.kept_messages', { count: 4 }), pl['summarizer.kept_messages'].replace('{{count}}', '4'));
});
