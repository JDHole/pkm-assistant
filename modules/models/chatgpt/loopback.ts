/**
 * Odbiór powrotu z przeglądarki na `127.0.0.1` (tylko komputer).
 *
 * Nasłuch istnieje wyłącznie w czasie próby logowania, na wolnym porcie i tylko dla tego
 * komputera. Odpowiada na jeden adres, a żądanie z cudzym `state` nie kończy próby: inaczej
 * dowolna strona otwarta w przeglądarce mogłaby ją przerwać.
 */
import { CALLBACK_PATH } from './protocol.js';

export interface LoopbackListener {
    redirectUri: string;
    close(): void;
}

/** Zwraca `true`, gdy powrót należy do bieżącej próby. */
export type CallbackHandler = (query: URLSearchParams) => boolean;

interface IncomingLike { method?: string; url?: string; headers: { host?: string } }
interface OutgoingLike { writeHead(status: number, headers: Record<string, string>): unknown; end(body: string): unknown; on(event: 'close', listener: () => void): unknown }
interface ServerLike {
    listen(port: number, host: string, ready: () => void): unknown;
    on(event: 'error', listener: (error: unknown) => void): unknown;
    address(): unknown;
    close(): unknown;
    closeAllConnections?(): void;
}
/** Moduł `http` Node'a w używanym zakresie. */
export interface NodeServerModule {
    createServer(handler: (request: IncomingLike, response: OutgoingLike) => void): ServerLike;
}

export interface CallbackPages { done: string; stranger: string }

function page(text: string): string {
    const safe = text.replace(/[&<>]/g, char => `&#${char.charCodeAt(0)};`);
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>PKM Assistant</title>`
        + `<body style="font:18px system-ui;margin:20vh auto;max-width:28em;text-align:center">${safe}</body>`;
}

export function listenOnLoopback(node: NodeServerModule, pages: () => CallbackPages, onCallback: CallbackHandler): Promise<LoopbackListener> {
    return new Promise((resolve, reject) => {
        let closed = false;
        let answering = 0;
        let host = '';
        const server = node.createServer((request, response) => {
            answering++;
            response.on('close', () => {
                answering--;
                if (closed && !answering) server.closeAllConnections?.();
            });
            const answer = (status: number, text: string): void => {
                response.writeHead(status, {
                    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
                    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Connection': 'close',
                });
                response.end(text ? page(text) : '');
            };
            const [path, query = ''] = (request.url ?? '').split('?');
            // Obcy `Host` to strona, która podstawiła 127.0.0.1 pod własną nazwę.
            if (closed || request.method !== 'GET' || request.headers.host !== host || path !== CALLBACK_PATH) {
                answer(404, '');
                return;
            }
            const accepted = onCallback(new URLSearchParams(query));
            answer(accepted ? 200 : 400, accepted ? pages().done : pages().stranger);
        });
        const close = (): void => {
            if (closed) return;
            closed = true;
            server.close();
            if (!answering) server.closeAllConnections?.();
        };
        server.on('error', error => { close(); reject(error instanceof Error ? error : new Error('Loopback listener failed')); });
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as { port?: unknown } | null)?.port;
            if (typeof port !== 'number') { close(); reject(new Error('Loopback listener has no port')); return; }
            host = `127.0.0.1:${port}`;
            resolve({ redirectUri: `http://${host}${CALLBACK_PATH}`, close });
        });
    });
}
