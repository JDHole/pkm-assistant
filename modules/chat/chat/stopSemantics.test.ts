/**
 * Stop i przełączenie zakładki mają PIERWSZEŃSTWO przed każdym „domknij turę".
 *
 * Mechanizmy, które domykają turę „po fakcie" (dren kolejki na `setTimeout`, dostawca wyniku
 * suba, kasowanie wpisu mapy tur, wskaźniki malowania) muszą pytać, czy w międzyczasie user
 * nie kliknął Stopu i czy nadal patrzy na TĘ zakładkę - inaczej efekt uboczny trafia w cudzą
 * zakładkę albo w turę, która już nie istnieje.
 *
 * `chat_streaming.ts` importuje `obsidian` (i maluje DOM), więc AVA go nie zaimportuje -
 * decyzje siedzą albo w pure helperach, albo są pilnowane PO ŹRÓDLE.
 * Wzór: `turnOwner.test.ts`, `safeErrorText.test.ts`.
 */
import test from 'ava';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const readSource = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** Kod bez komentarzy — strażnik pilnuje WYWOŁAŃ, nie opisów historii. */
function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** Ciało funkcji od jej `export [async] function <name>` do następnego `\nexport `. */
function bodyOf(src: string, name: string): string {
    const head = new RegExp(`export (?:async )?function ${name}\\(`).exec(src);
    if (!head) return '';
    const rest = src.slice(head.index + head[0].length);
    const to = rest.indexOf('\nexport ');
    return stripComments(to < 0 ? rest : rest.slice(0, to));
}

const streaming = readSource('./chat_streaming.ts');
const streamingCode = stripComments(streaming);

// Stop, zamknięcie i przełączenie zakładki wobec kolejki sprawdzają testy zachowania:
// `chat_streaming.sameAgentTabs.test.ts` i `chatButtons.flow.test.ts`.

// ── po Stopie czat nie startuje tury z wynikiem suba ────────────────────────

test('_deliverSubTaskResult pyta o _drainSuppressed', t => {
    const body = bodyOf(streaming, '_deliverSubTaskResult');
    t.true(body.length > 0, 'nie znalazłem _deliverSubTaskResult');
    // Bramka nie jest gołym `if (this._drainSuppressed) return false;` - stan Stopu jedzie
    // do czystej `evaluateSubTaskDelivery`, która ma test obu stron. Strażnik pilnuje, że
    // wartość naprawdę tam WCHODZI (nie `false`, nie zanegowana) - a nie że słowo
    // `_drainSuppressed` gdziekolwiek w funkcji pada.
    t.regex(body, /drainSuppressed:\s*this\._drainSuppressed\s*,/,
        'notifier woła dostawcę WPROST (task:finished), z pominięciem set_generating - stan Stopu musi wejść do bramki tutaj');
});

test('_deliverSubTaskResult wykonuje werdykt bramek: `if (!delivery.allowed)` → return false', t => {
    const body = bodyOf(streaming, '_deliverSubTaskResult');
    t.regex(body, /\bconst delivery = evaluateSubTaskDelivery\(\{/,
        'komplet bramek dostarczenia musi liczyć czysta funkcja, nie ciąg ifów w mixinie z `obsidian`');
    // Negacja jest tu całą treścią naprawy: bez `!` dostawca startowałby auto-turę DOKŁADNIE
    // wtedy, gdy któraś bramka odmawia (Stop, tło, trwająca tura).
    t.regex(body, /if\s*\(!delivery\.allowed\)\s*\{[\s\S]{0,700}?return false;/,
        'werdykt musi być odczytany z negacją i kończyć dostarczanie `return false` (wynik zostaje w kolejce notifiera)');
    // Wszystkie cztery pozostałe wejścia bramki naprawdę pochodzą ze stanu widoku.
    for (const wiring of [
        /\btab,\s*$/m,
        /isGenerating:\s*this\.is_generating\s*,/,
        /subTaskTurnPending:\s*this\._subTaskTurnPending\s*,/,
        /chainAllowed:\s*chain\.allowed\s*,/,
    ]) {
        t.regex(body, wiring, `wejście bramki dostarczenia rozjechało się ze stanem widoku: ${wiring}`);
    }
});

// ── finalizacja starej tury nie kasuje wpisu żywej ──────────────────────────

test('wpis mapy tur kasuje się TYLKO po tożsamości tury', t => {
    // `_streamCtxMap` jest kluczowana NAZWĄ agenta. Gdy dla jednej nazwy istnieją dwie tury,
    // bezwarunkowy `delete` starej wyrzucałby uchwyt ŻYWEJ - Stop nie miałby już czego zatrzasnąć.
    const naked = streamingCode.match(/this\._streamCtxMap\.delete\(/g) || [];
    t.is(naked.length, 1,
        `goły delete wpisu mapy tur poza _releaseStreamCtx (${naked.length}) usuwałby też żywą turę`);
    t.regex(streamingCode, /function _releaseStreamCtx\(/, 'brak wspólnego zwalniania wpisu mapy tur');
    t.regex(bodyOf(streaming, '_finalizeTurn'), /_releaseStreamCtx/,
        'finalizacja tury musi zwalniać wpis warunkowo (turnId)');
});

// ── ścieżka błędu zeruje wskaźniki malowania ────────────────────────────────

test('handle_error zeruje wskaźniki malowania jak ścieżka sukcesu', t => {
    const body = bodyOf(streaming, 'handle_error');
    t.true(body.length > 0, 'nie znalazłem handle_error');
    t.regex(body, /_resetPaintTargets\(\)/,
        'bez zerowania następna odpowiedź maluje się do dymka poprzedniej (często wypiętego z DOM)');
});

test('_resetPaintTargets to JEDNO miejsce prawdy o wskaźnikach malowania', t => {
    t.regex(streamingCode, /function _resetPaintTargets\(/, 'brak wspólnego resetu wskaźników');
    for (const fn of ['_finalizeTurn', 'stop_generation', '_chatBeforeContinue']) {
        t.regex(bodyOf(streaming, fn), /_resetPaintTargets\(\)/, `${fn} zeruje wskaźniki po staremu`);
    }
});

// ── żadnego pustego catch ────────────────────────────────────────────────────

test('parsowanie wyniku agent_delegate nie łyka wyjątku po cichu', t => {
    t.notRegex(streamingCode, /catch\s*\{\s*\}/,
        'pusty catch {} = diagnoza „czemu nie ma guzika delegacji" jest ślepa');
    t.regex(streamingCode, /_pendingDelegation\s*=\s*parsed;[\s\S]{0,200}?catch\s*\([\s\S]{0,120}?log\.warn\(/,
        'wyjątek przy odczycie propozycji delegacji musi trafić do loga');
});
