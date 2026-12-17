/**
 * Znacznik builda podstawiany przez esbuild (`define`). Build wydania (`npm run build`):
 * 12 znaków hex skrótu treści bundla, ten sam przy każdym buildzie z tych samych źródeł
 * (powtarzalny build, `utils/buildManifest.ts#stampContentMarker`). Watch (`npm run dev`):
 * krótki SHA gita, czas UTC startu kontekstu i dopisek `watch`. Import źródeł bez builda
 * (AVA, typecheck) daje `dev`.
 */
declare const __PKM_BUILD__: string;
export const BUILD_MARKER = typeof __PKM_BUILD__ === 'string' ? __PKM_BUILD__ : 'dev';
