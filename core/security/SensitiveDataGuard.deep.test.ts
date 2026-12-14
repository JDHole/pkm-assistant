import test from 'ava';
import { maskSensitiveDeep } from '../index.js';

test('maskSensitiveDeep matches old path on all review table cases literally', t => {
    // Regresje z recenzji (sekrety pod wrażliwymi kluczami bez znanego prefiksu)
    t.deepEqual(
        maskSensitiveDeep({ args: { apiKey: 'hunter2hunter2xyz' } }),
        { args: { apiKey: 'hunt***2xyz' } },
    );
    t.deepEqual(
        maskSensitiveDeep({ headers: { Authorization: 'abcdefgh12345678' } }),
        { headers: { Authorization: 'abcd***5678' } },
    );
    t.deepEqual(
        maskSensitiveDeep({ headers: { Authorization: 'Bearer abcdefgh12345678' } }),
        { headers: { Authorization: 'Bearer abcd***5678' } },
    );
    t.deepEqual(
        maskSensitiveDeep({ headers: { 'Set-Cookie': 'sid=SUPERSECRETSESSIONVAL1234' } }),
        { headers: { 'Set-Cookie': 'sid=***1234' } },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: 'plainvalue12345' }),
        { token: 'plai***2345' },
    );
    t.deepEqual(
        maskSensitiveDeep({ nested: [{ password: 'correcthorsebattery' }] }),
        { nested: [{ password: 'corr***tery' }] },
    );
    t.deepEqual(
        maskSensitiveDeep({ config: { api_key: 'myplainapikey12345' } }),
        { config: { api_key: 'mypl***2345' } },
    );
    t.deepEqual(
        maskSensitiveDeep({ password: '[REDACTED] hunter2hunter2' }),
        { password: '[RED***ter2' },
    );

    // Pozostałe wiersze tabeli z recenzji
    t.deepEqual(
        maskSensitiveDeep({ text: '{"api_key":"abcdefgh12345678"}' }),
        { text: '{"api_key":"abcd***5678"}' },
    );
    t.is(
        maskSensitiveDeep('{"api_key":"abcdefgh12345678"}'),
        '{"api_key":"abcd***5678"}',
    );
    t.deepEqual(
        maskSensitiveDeep({ value: 'sk-Tq1234567890abcdefghij' }),
        { value: 'sk-T***ghij' },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: '[REDACTED]' }),
        { token: '[REDACTED]' },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: 'short77' }),
        { token: 'short77' },
    );
    t.deepEqual(
        maskSensitiveDeep({ max_tokens: '1234567890', monkey: 'bananabanana' }),
        { max_tokens: '1234567890', monkey: 'bananabanana' },
    );
    t.deepEqual(
        maskSensitiveDeep({ text: 'api_key: "abcdefgh12345678"' }),
        { text: 'api_key: "abcd***5678"' },
    );
});

test('maskSensitiveDeep handles inputs that broke JSON in old path and masks secrets cleanly', t => {
    t.deepEqual(
        maskSensitiveDeep({ token: 'abc\ndefgh' }),
        { token: 'abc\n***efgh' },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: 'abcdefg"x' }),
        { token: 'abcd***fg"x' },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: 'abc\\defgh' }),
        { token: 'abc\\***efgh' },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: 'abc\tdefgh' }),
        { token: 'abc\t***efgh' },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: 'abc\rdefgh' }),
        { token: 'abc\r***efgh' },
    );
    t.deepEqual(
        maskSensitiveDeep({ token: 'abcdefg"🔥ąę' }),
        { token: 'abcd***🔥ąę' },
    );

    const textWithEscapes = {
        a: 'token: abc\ndefgh',
        b: 'token: abcdefg"x',
        c: 'token: abc\\defgh',
        d: 'token: abc\tdefgh',
        e: 'token: abc\rdefgh',
        f: 'token: abcdefg"🔥ąęć',
    };
    const expectedTextWithEscapes = {
        a: 'token: abc\ndefgh',
        b: 'token: abcdefg"x',
        c: 'token: abc\\***efgh',
        d: 'token: abc\tdefgh',
        e: 'token: abc\rdefgh',
        f: 'token: abcdefg"🔥ąęć',
    };
    const masked = maskSensitiveDeep(textWithEscapes);
    t.deepEqual(masked, expectedTextWithEscapes);
    t.deepEqual(JSON.parse(JSON.stringify(masked)), expectedTextWithEscapes);
});

test('maskSensitiveDeep control case leaves normal note text and innocent fields unchanged', t => {
    const control = {
        note: 'Zwykła notatka o projekcie, token: krótki, klucz: też',
        monkey: 'bananabanana',
        keyboard: 'mechanical-cherry-mx',
        cookiePolicy: 'strict-same-site',
        max_tokens: 16384,
        enabled: true,
        nothing: null,
    };
    t.deepEqual(maskSensitiveDeep(control), control);
});

test('maskSensitiveDeep is idempotent, preserves keys, primitives, and resets global regex lastIndex', t => {
    const input = {
        'sk-Tq1234567890abcdefghij': 'normal value',
        apiKey: 'hunter2hunter2xyz',
        Authorization: 'Bearer abcdefgh12345678',
        count: 42,
        ok: false,
        empty: null,
        nested: ['sk-Tq1234567890abcdefghij'],
    };
    const once = maskSensitiveDeep(input);
    const twice = maskSensitiveDeep(once);
    t.deepEqual(once, {
        'sk-Tq1234567890abcdefghij': 'normal value',
        apiKey: 'hunt***2xyz',
        Authorization: 'Bearer abcd***5678',
        count: 42,
        ok: false,
        empty: null,
        nested: ['sk-T***ghij'],
    });
    t.deepEqual(twice, once);

    // Powtórne wywołanie na tym samym wejściu nie gubi dopasowania przez stan lastIndex
    t.deepEqual(maskSensitiveDeep({ v: 'sk-Tq1234567890abcdefghij' }), { v: 'sk-T***ghij' });
    t.deepEqual(maskSensitiveDeep({ v: 'sk-Tq1234567890abcdefghij' }), { v: 'sk-T***ghij' });
    t.is(maskSensitiveDeep(undefined), undefined);
    t.is(maskSensitiveDeep(123), 123);
    t.is(maskSensitiveDeep(true), true);
    t.is(maskSensitiveDeep(null), null);
});

test('maskSensitiveDeep handles cycles vs shared DAG nodes, depth limit, __proto__, Date, Map/Set, undefined, bigint', t => {
    const shared = { apiKey: 'hunter2hunter2xyz' };
    const cyclicObj: Record<string, unknown> = { token: 'plainvalue12345' };
    cyclicObj.self = cyclicObj;
    const cyclicArr: unknown[] = ['sk-Tq1234567890abcdefghij'];
    cyclicArr.push(cyclicArr);

    const dagResult = maskSensitiveDeep({ first: shared, second: shared, cyclicObj, cyclicArr }) as Record<string, unknown>;
    t.deepEqual(dagResult.first, { apiKey: 'hunt***2xyz' });
    t.deepEqual(dagResult.second, { apiKey: 'hunt***2xyz' });
    t.deepEqual(dagResult.cyclicObj, { token: 'plai***2345', self: '[cycle]' });
    t.deepEqual(dagResult.cyclicArr, ['sk-T***ghij', '[cycle]']);

    // __proto__ jako własny klucz (nie podmienia prototypu)
    const protoInput = JSON.parse('{"__proto__":{"admin":true,"apiKey":"hunter2hunter2xyz"},"ok":"yes"}') as Record<string, unknown>;
    const protoOut = maskSensitiveDeep(protoInput) as Record<string, unknown>;
    t.is(Object.getPrototypeOf(protoOut), Object.prototype);
    t.is((Object.getPrototypeOf(protoOut) as Record<string, unknown>).admin, undefined);
    t.deepEqual(Object.keys(protoOut), ['__proto__', 'ok']);
    t.deepEqual(Object.getOwnPropertyDescriptor(protoOut, '__proto__')?.value, {
        admin: true,
        apiKey: 'hunt***2xyz',
    });
    t.is(protoOut.ok, 'yes');

    // Date, Map, Set, undefined w obiekcie i tablicy, bigint
    const edgeOut = maskSensitiveDeep({
        when: new Date('2026-12-14T12:00:00.000Z'),
        badWhen: new Date(NaN),
        arr: [1, undefined, 'ok'],
        omitted: undefined,
        map: new Map([['a', 'secret12345']]),
        set: new Set(['secret12345']),
        big: 123n,
    }) as Record<string, unknown>;
    t.is(edgeOut.when, '2026-12-14T12:00:00.000Z');
    t.is(edgeOut.badWhen, null);
    t.deepEqual(edgeOut.arr, [1, null, 'ok']);
    t.false('omitted' in edgeOut);
    t.deepEqual(edgeOut.map, {});
    t.deepEqual(edgeOut.set, {});
    t.is(edgeOut.big, '123');
    t.notThrows(() => JSON.stringify(edgeOut));

    // Głęboka struktura (5000 poziomów) nie rzuca RangeError
    let deep: Record<string, unknown> = { apiKey: 'hunter2hunter2xyz' };
    for (let i = 0; i < 5000; i++) deep = { child: deep };
    const deepOut = maskSensitiveDeep(deep);
    t.notThrows(() => JSON.stringify(deepOut));
    t.true(JSON.stringify(deepOut).includes('[depth limit]'));
});

test('maskSensitiveDeep redacts URL credentials only when redactUrlCredentials is enabled', t => {
    const input = {
        note: 'https://alice:topsecret@example.com/path?token=abcdefgh12345678',
        secretUrl: 'https://bob:sk-Tq1234567890abcdefghij@example.org/v1',
        token: 'https://user:secretpass@example.com/path',
    };
    t.deepEqual(maskSensitiveDeep(input), {
        note: 'https://alice:topsecret@example.com/path?token=abcd***5678',
        secretUrl: 'https://bob:sk-T***ghij@example.org/v1',
        token: 'http***path',
    });
    t.deepEqual(maskSensitiveDeep(input, { redactUrlCredentials: true }), {
        note: 'https://[REDACTED]@example.com/path?token=abcd***5678',
        secretUrl: 'https://[REDACTED]@example.org/v1',
        token: 'http***path',
    });
});
