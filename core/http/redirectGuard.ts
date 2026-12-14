/**
 * Wspólny strażnik przekierowań HTTP dla `FetchStreamTransport` i `FetchHttpClient`.
 *
 * W Electronie i mobilnych WebView `window.fetch` z `redirect: 'manual'` zwraca dla każdego
 * przekierowania odpowiedź typu `opaqueredirect` bez statusu i bez nagłówka `Location`, więc
 * plugin nie może sprawdzić, dokąd ono prowadzi. Rozpoznawanie klucza API po nazwach
 * nagłówków lub parametrów query również jest zawodne, bo sekret może trafić do ciała żądania
 * albo niestandardowego nagłówka. Dlatego każde żądanie pod adres inny niż ten komputer
 * (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`) oraz adres nieparsowalny idzie z
 * `redirect: 'manual'`, a każde przekierowanie (`301`/`302`/`303`/`307`/`308` z `Location`
 * lub `opaqueredirect`) kończy się błędem transportu bez drugiego żądania. Żądania pod
 * adresy tego komputera (np. lokalne Ollama, LM Studio) zachowują dokładnie dotychczasowy
 * kształt wywołania `fetch`, bez pola `redirect`.
 */
import type { HttpRequestSpec } from './contracts.js';
import { t } from '../i18n/index.js';

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const LOOPBACK_IPV4_RE =
    /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** Wewnętrzny błąd zablokowanego przekierowania, mapowany na `HttpTransportError`. */
export class BladPrzekierowania extends Error {}

function czyTenKomputer(rawUrl: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '[::1]') {
        return true;
    }
    if (host.endsWith('.localhost') && host.length > '.localhost'.length && !host.startsWith('.') && !host.includes('..')) {
        return true;
    }
    return LOOPBACK_IPV4_RE.test(host);
}

/**
 * Wykonuje `fetch` z blokadą przekierowań dla adresów innych niż ten komputer.
 * `wywolajFetch` musi być funkcją przekazaną jako wartość (wołaną bez odbiornika).
 */
export async function wykonajZKontrolaPrzekierowan(
    wywolajFetch: (url: string, init: RequestInit) => Promise<Response>,
    spec: HttpRequestSpec,
    signal: AbortSignal,
): Promise<Response> {
    if (czyTenKomputer(spec.url)) {
        return wywolajFetch(spec.url, {
            method: spec.method,
            headers: spec.headers,
            body: spec.body,
            signal,
        });
    }

    const odp = await wywolajFetch(spec.url, {
        method: spec.method,
        headers: spec.headers,
        body: spec.body,
        signal,
        redirect: 'manual',
    });

    if (odp.type === 'opaqueredirect') {
        try {
            await odp.body?.cancel();
        } catch {
            // Anulowanie ciała nie może przykryć błędu zablokowanego przekierowania.
        }
        throw new BladPrzekierowania(t('http.redirect_blocked'));
    }

    if (REDIRECT_STATUSES.has(odp.status)) {
        const location = odp.headers.get('location')?.trim();
        if (!location) {
            return odp;
        }
        try {
            await odp.body?.cancel();
        } catch {
            // Anulowanie ciała nie może przykryć błędu zablokowanego przekierowania.
        }
        throw new BladPrzekierowania(t('http.redirect_blocked'));
    }

    return odp;
}
