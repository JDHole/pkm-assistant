/** Odbiór powrotu z przeglądarki na prawdziwym serwerze lokalnym. */
import test from 'ava';
import http from 'node:http';
import { listenOnLoopback } from './loopback.js';
import type { NodeServerModule } from './loopback.js';

const node = http as unknown as NodeServerModule;
const pages = () => ({ done: 'Możesz <wrócić>', stranger: 'Nie pasuje' });

function get(url: string, options: http.RequestOptions = {}): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        const request = http.request(url, options, response => {
            let body = '';
            response.on('data', part => { body += String(part); });
            response.on('end', () => resolve({ status: response.statusCode!, body }));
        });
        request.on('error', reject);
        request.end();
    });
}

test('przyjmuje powrót z właściwym adresem, obcemu odmawia, po zamknięciu port jest wolny', async t => {
    const seen: string[] = [];
    const listener = await listenOnLoopback(node, pages, query => { seen.push(query.get('code')!); return query.get('state') === 'dobry'; });
    t.regex(listener.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    const root = listener.redirectUri.replace('/auth/callback', '');
    t.is((await get(`${root}/inny?code=1&state=dobry`)).status, 404);
    t.is((await get(`${listener.redirectUri}?code=2&state=dobry`, { method: 'POST' })).status, 404);
    t.is((await get(`${listener.redirectUri}?code=3&state=dobry`, { headers: { Host: 'zly.example' } })).status, 404);
    t.deepEqual(seen, [], 'nic z tego nie doszło do logowania');
    const stranger = await get(`${listener.redirectUri}?code=4&state=zly`);
    t.is(stranger.status, 400);
    t.true(stranger.body.includes('Nie pasuje'));
    const good = await get(`${listener.redirectUri}?code=5&state=dobry`);
    t.is(good.status, 200);
    t.true(good.body.includes('Możesz &#60;wrócić&#62;'));
    listener.close();
    listener.close();
    await t.throwsAsync(get(`${listener.redirectUri}?code=6&state=dobry`), { code: 'ECONNREFUSED' });
});

test('odpowiedź dochodzi, choć nasłuch zamyka się w trakcie obsługi', async t => {
    const holder: { close?: () => void } = {};
    const listener = await listenOnLoopback(node, pages, () => { holder.close!(); return true; });
    holder.close = listener.close;
    t.is((await get(`${listener.redirectUri}?code=1`)).status, 200);
});
