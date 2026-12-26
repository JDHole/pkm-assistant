# modules/ui-components/

Nagłówek wywołania `sub_agent` opisuje akcję i nazwę odczytaną z identyfikatora, bez pokazywania technicznego ID.

**Współdzielone klocki UI.** Kawałki interfejsu, których używa więcej niż jeden moduł: bloki akcji w czacie (narzędzie / myślenie / sub-agent), załączniki w polu wpisywania i autouzupełnianie `@`.

Zasada wstępu jak w `core/`, tylko dla UI: trafia tu klocek, którego potrzebuje **≥2 moduły**. Klocek używany przez jeden moduł zostaje u niego. Tu nie ma logiki biznesowej - same funkcje budujące DOM + klasy sterujące widgetem.

---

## Co tu jest

```
modules/ui-components/
├── index.ts                 # jedyne drzwi publiczne (barrel)
├── CLAUDE.md                # ten plik
├── Tile.ts                  # `createTile` - komponent kafelka `.cs-tile`, wspólny fundament rzędów akcji (2.3.0, "Czat bez ścian"). Szczegóły: sekcja "Tile" niżej
├── noteLink.ts              # `createNoteLink` + rejestr openera (`setNoteOpener`) + `isVaultNotePath` - notatki klikalne wszędzie (spec C, 2.3.0, "Czat bez ścian"). Szczegóły: sekcja "Linki do notatek" niżej
├── ToolCallDisplay.ts       # katalog TOOL_INFO (ikona + etykieta i18n per narzędzie) + `describeToolCall` (tytuł kafelka po ludzku) + pełny blok wywołania narzędzia + kompaktowy chip, oba przez `createTile`; details odczytu/wyszukiwania/listy dokłada linki notatek przez `noteLink.ts`
├── AttachmentManager.ts     # załączniki w czacie: 📎 picker, drag & drop, wklejenie z schowka (obrazy → base64, tekst → kontekst, PDF → ekstrakcja) + `addTextAttachment({name, text})` (2.3.0, spec D - załącznik tekstowy bez File/Blob, wołany przez menu na zaznaczeniu czatu)
├── MentionAutocomplete.ts   # dropdown `@` nad polem czatu: notatki i foldery vaulta, wynik jako chip nad inputem (nie tekst inline)
├── SubAgentBlock.ts         # kafelek wyniku/błędu/pokwitowania w tle sub-agenta, przez `createTile` (rola `agent`) - przepięte z `.cs-action-row` na Tile w A2 (2.3.0, "Czat bez ścian")
├── ThinkingBlock.ts         # rozwijalny wiersz „Myślenie" (reasoning modelu + czas + status), kafelek przez `createTile`
├── PluginItemView.ts        # bazowa klasa widoków (extends Obsidian `ItemView`); rejestracja rozbita na `register` (typ widoku, przed odtworzeniem zakładek) i `registerOpenCommand` (komenda palety, PO `setLocale()` - Obsidian zapamiętuje nazwę w chwili `addCommand`)
├── DiffModal.ts             # podgląd diffa przed `vault_write`
├── diffLines.ts             # silnik diffa linia-po-linii dla DiffModal, bez importu `obsidian` (testowalny w AVA)
├── ConfirmModal.ts          # zamiennik natywnego `confirm()` (wytyczne katalogu: no-alert)
├── textPreview.ts           # `truncatePreview(text, maxLength=500)` - wspólne obcinanie podglądu (InlineCommentModal, SendToAgentModal)
└── backstage_helpers.ts     # prymitywy kart Zaplecza
```

Od A2 (2.3.0) WSZYSTKIE bloki akcji w czacie (`ThinkingBlock`, `ToolCallDisplay`, `SubAgentBlock`,
bloki systemowe błędu streamu w `modules/chat/chat/chat_streaming.ts`) renderują się jako kafelek
`.cs-tile` przez `createTile` (patrz sekcja "Tile" niżej) - stara rodzina `.cs-action-row` (dawny
Crystal Soul) nie ma już ŻADNEGO producenta w kodzie. Jej CSS zostaje w `modules/chat/chat_view.css`
świadomie NIEUSUNIĘTY (poza zakresem A2 - usunięcie martwego CSS to osobna, niekrytyczna porządkowa
robota), tak samo jak selektor `.cs-action-row, .cs-tile` w `_drawConnectorLines`
(`modules/chat/chat/chat_messages.ts`) - obronny, na wypadek gdyby coś kiedyś znów wystawiło tę
rodzinę DOM-u. Wygląd i CSS obu rodzin żyją w `modules/chat/chat_view.css`, tu jest tylko struktura
DOM (poprawka nieścisłości z recenzji A1-fix: `.cs-action-row` CSS nie jest w
`modules/crystal-soul/`, mimo nazwy "Crystal Soul").

---

## Tile (2.3.0)

`createTile(spec): TileHandle` (`Tile.ts`) jest fundamentem inicjatywy "Czat bez ścian": jeden
komponent kafelka zamiast osobnej struktury DOM per typ bloku. DOM: `div.cs-tile.cs-tile--{role}.cs-tile--{status}` z `.cs-tile__head` (ikona + tytuł + skrót? + meta? + kropka statusu) i
`.cs-tile__body` (leniwie renderowane `.cs-tile__details` + `.cs-tile__actions`?). Pełny kształt
`TileSpec`/`TileHandle` i klasy DOM - patrz JSDoc w `Tile.ts`, jest tam jedyne źródło prawdy.

- **Dokument okna (popout).** `createTile(spec, doc?)`, `createToolCallDisplay(toolCall, doc?)`,
  `createCompactToolChip(toolCall, doc?)` i `createThinkingBlock(text, streaming, start, doc?)`
  tworzą elementy w dokumencie `doc` (wołacz podaje `docOf(rodzic)` z `core`), czyli w oknie, w którym
  kafelek zawiśnie. Bez `doc` zostaje `activeDoc()` (okno z fokusem). Ciało kafelka narzędzia i
  `createNoteLink(parent, ...)` biorą `docOf(body)` / `docOf(parent)` same. `MentionAutocomplete`
  bierze `docOf(textarea.parentElement)`. Bez `doc` zostają: `createSubAgentBlock`,
  `createPendingSubAgentBlock`, kafelki `machineTile`/`subQuestionView` i błędu streamu w `chat/`
  (budują kafelek, zanim znają rodzica).

- **Kolor przez rolę i status** (`TileRole`/`TileStatus`): `system` → czerwony (`--color-red`),
  ale `system` ze statusem `ok` → zielony (`--color-green`); `error` → czerwony. `user` →
  kolor usera, `agent`/`agent-muted` → kolor agenta (`--cs-agent-color-rgb`, `agent-muted` ma
  wygaszoną (3%/12%) wersję tła/obwódki - to jest kolor "przymglony" dla list/wyszukiwań/odczytów
  z briefu właściciela). Jedna zmienna CSS `--cs-tile-color` przełącza cały kafelek.
- **Zero technikaliów w nagłówku** - `title`/`summary` to zawsze tekst po ludzku (i18n), NIGDY
  surowa nazwa narzędzia, id wywołania ani JSON. Odpowiedzialność za to leży u WOŁACZA
  (`describeToolCall` w `ToolCallDisplay.ts` jest tego przykładem), nie u `Tile.ts` samego -
  komponent nie wie nic o narzędziach/agentach, tylko renderuje to, co dostał.
- **`details` renderują się LENIWIE, RAZ** - string/`HTMLElement`/funkcja `(body) => void`
  budująca się dopiero przy PIERWSZYM przejściu w stan rozwinięty (albo od razu przy konstrukcji,
  jeśli kafelek startuje rozwinięty - np. `status:'error'` bez jawnego `expanded:false`). Kolejne
  rozwinięcia/zwinięcia NIE wołają funkcji ponownie. `setDetails(nowyDetails)` podmienia treść
  do wyrenderowania: jeśli szczegóły jeszcze się nie zdarzyły - czeka na pierwsze rozwinięcie z
  NOWĄ treścią; jeśli już się zdarzyły - renderuje nową treść OD RAZU (czyści i buduje ponownie).
  Kafelek bez `details` i bez `actions` nie jest "toggleable" wcale (`is-toggleable` na `.cs-tile`
  decyduje o kursorze; `aria-expanded` nieobecny; klik nic nie robi) - `.cs-tile__body` i
  `.cs-tile__details` istnieją strukturalnie ZAWSZE (puste, `hidden`), to tylko interaktywność
  jest wyłączona.
- **Kto na nim stoi:** `ThinkingBlock.ts` (`createThinkingBlock`/`updateThinkingBlock`, rola
  `agent`) i `ToolCallDisplay.ts` (`createToolCallDisplay`/`createCompactToolChip`, rola
  `agent-muted`) - oba A1. `SubAgentBlock.ts` (rola `agent`) przepięty na Tile w A2 - wynik/błąd
  delegacji i pokwitowanie delegacji w tle (`opts.pending`) to WSZYSTKIE dziś kafelki `.cs-tile`,
  zero DOM-u `.cs-action-row` produkowanego gdziekolwiek w repo (poprawka nieścisłości z recenzji
  A1-fix: `ask_user`/lista zadań szły przez `ToolCallDisplay.ts`'s chip narzędzia, czyli TEŻ przez
  `createTile` już od A1 - `.cs-action-row` nigdy nie było ich domem; bloki systemowe błędu streamu
  (rola `system`, `modules/chat/chat/chat_streaming.ts`'s `handle_error`/`_onStreamStall`) doszły
  w A2). `.cs-ask-user` w `modules/chat/chat_view.css` to osobna, WCZEŚNIEJSZA markupa - poza
  zakresem A2, nie została ruszona.
- **Dwa różne wzorce aktualizacji "w locie" - świadomy wybór, nie przypadek.**
  `ToolCallDisplay.ts` NIE trzyma `TileHandle` po zwróceniu elementu: `chat_streaming.ts`
  aktualizuje status narzędzia (pending → ok/error) przez `toolDisplay.replaceWith(createCompactToolChip({...nowyStatus}))` - PEŁNE przebudowanie, bo tak już działało PRZED Tile (i tak
  działa dziś dla `SubAgentBlock` - `replaceWith(createSubAgentBlock({...}))`, ten sam wzorzec,
  ŚWIADOMIE niezmieniony w A2: `SubAgentBlock.ts` też NIE trzyma `TileHandle` między wywołaniami).
  `ThinkingBlock.ts` INACZEJ - w trakcie streamingu tekst
  rozumowania dopisuje się dziesiątki razy na sekundę, więc pełna przebudowa DOM-u za każdym
  razem byłaby zbyt kosztowna (dopisuje deltę zamiast podmieniać całość - test kosztu liniowego,
  nie kwadratowego: `ThinkingBlock.test.ts`). `createThinkingBlock` trzyma więc PRYWATNY
  `WeakMap<HTMLElement, TileHandle>` (klucz = element `.cs-tile` zwrócony wołającemu - publiczna
  sygnatura zostaje gołym `HTMLElement`, nie `TileHandle`), a `updateThinkingBlock` OMIJA nawet
  ten uchwyt dla samego tekstu (bezpośrednia mutacja `.cs-tile__details` przez `querySelector`,
  dokładnie jak przed Tile) - uchwyt służy WYŁĄCZNIE `finalizeThinkingBlock` (nowy eksport) do
  finalizacji końca streamingu: `setStatus('ok')` + `setTitle(t('thinking.done'))` +
  `expand(false)`. Auto-scroll w trakcie streamingu przewija `.cs-tile__body` (kontener z
  regułą `overflow` w `chat_view.css`), NIE `.cs-tile__details` (goły tekst, bez `overflow`) -
  naprawione B3 (recenzja A1-fix): przed poprawką `scrollTop` lądował na elemencie, który nigdy
  się nie przewijał, więc rosnący tekst myślenia znikał pod dolną krawędzią bloku.

### Reguła nadrzędna szczegółów kafelka (2.3.0, A2-fix)

Decyzja prowadzącego (spec A2-fix), zastępuje "details zawsze zaczynają się od summary": jak
`ToolCallDisplay.ts`'s `_buildToolDetails` skleja ciało kafelka narzędzia z `summary`/`detail`
zwróconych przez `formatToolOutput`. Dwa kroki, oba czyste funkcje w `ToolCallDisplay.ts`:

1. **`_coerceToText(value)`** - `summaryText`/`detailText` NAJPIERW przechodzą przez
   `typeof === 'string'` (inaczej: tablica -> KAŻDY element rekurencyjnie przez `_coerceToText`,
   potem `join('\n')`; obiekt -> `_safeStringify` (niżej); reszta -> `String(x)`). Bez
   `[object Object]` i bez wyjątku dla danych, które przyszły z JSON-a; poza zasięgiem zostają tablica
   zawierająca samą siebie (RangeError) i obiekt z `toJSON` zwracającym `undefined` (`[object Object]`),
   oba nieosiągalne z odpowiedzi narzędzia [measured, druga recenzja A3-fix] (B2 fix, A2-fix - regresja zmierzona względem HEAD: `kom_send`
   z `message` obiektem, `idea_review` z `comments` tablicą, `todo` z polem-obiektem rzucały
   `TypeError`/`appendChild` na obiekcie zamiast Node).
   ⚠️ **B1 fix (recenzja A3-fix, 2026-09-24): pierwsza wersja obiecywała "nigdy wyjątek" i tego
   nie dotrzymywała.** Gołe `value.join('\n')` na tablicy OBIEKTÓW wołało `String(obj)` na każdym
   elemencie - czyli dosłownie `[object Object]` (realny wejście: `idea_review`/`plan_review`
   `comments` jako tablica obiektów z zewnętrznego serwera MCP albo modelu - pole jest
   zadeklarowane jako `string`, ale nic tego nie waliduje). Gołe `JSON.stringify(value)` na
   obiekcie z cyklem rzucało `TypeError: Converting circular structure to JSON`, a na obiekcie z
   BigIntem `TypeError: Do not know how to serialize a BigInt` - `JSON` nie zna tego typu.
   Naprawa: tablica koercjuje KAŻDY element rekurencyjnie (element-obiekt trafia do
   `_safeStringify`, nie do gołego `String()`); obiekt idzie przez `_safeStringify(value, limit)`
   - `JSON.stringify` z replacerem (`bigint` -> `String(v)`, cykl wykryty `WeakSet` ->
   `'[cykl]'`), całość w `try/catch` z fallbackiem na listę kluczy obiektu (drugi, wewnętrzny
   `try/catch` na wypadek gdyby nawet `Object.keys` rzucił). Testy przez PUBLICZNE
   `createCompactToolChip`, dokładnie wejścia z sondy recenzenta:
   `ToolCallDisplay.coerce.test.ts`.
2. **`_composeTileBody(summaryText, detailText)`** - `detailText` w całości, gdy ZAWIERA
   `summaryText` (`.includes()`, **nie** `.startsWith()` - `ask_user`'s `detailText` zawsze
   niesie pytanie WEWNĄTRZ szablonu "Pytanie: {q}\n...", więc ten jeden generyczny check usuwa
   podwójne pytanie bez kodu specyficznego dla `ask_user`, B1 fix) albo gdy `summaryText` jest
   puste; inaczej oba, oddzielone pustą linią; gdy `detailText` puste: samo `summaryText`.

Ta sama reguła (osobna implementacja, ten sam kształt) dla kafelka systemowego błędu streamu
(`_buildStreamErrorTile` w `modules/chat/chat/chat_streaming.ts`): `details` TYLKO gdy tekst
DŁUŻSZY niż to, co mieści nagłówek (`truncatePreview`, 80 zn.) - inaczej bez `details` i bez
`is-toggleable` (nagłówek już pokazuje całą treść).

⚠️ **Pułapka `.includes()` na treści z JEDNEGO powtarzającego się znaku.** Fixture zbudowany z
jednego znaku, obcięty do dwóch różnych sufitów tym samym sufiksem `"..."` (np. 5000×`"x"`
ucięte do 120 zn. w summary i do 2000 zn. w detail), sprawia że KOŃCÓWKA dłuższego pola
dosłownie odpowiada krótszemu - `.includes()` wtedy wraca `true`, a ciało to sam `detailText`
(bez powtórzenia). To świadoma, zaakceptowana konsekwencja decyzji prowadzącego, nie regresja -
patrz test w `ToolCallDisplay.truncate.test.ts` ("regula nadrzedna" w nazwie testu).

Błąd narzędzia BEZ pola `toolCall.error` (np. `{success:false}`) ma OSOBNĄ, węższą regułę
(`_buildToolDetails`'s gałąź `isError`): `detailText` w całości, jeśli jest; inaczej
`summaryText` W CAŁOŚCI, ale TYLKO gdy dłuższy niż 80 zn. - krótki, GENERYCZNY label bez realnej
treści (np. `"Send error"` z `kom_send`, gdzie `data.message`/`data.error` są oba puste) zostaje
przy `chat.tile.tool.error_no_details`. Krótka, ale REALNA treść (np. `"Plik nie istnieje"` z
zewnętrznego narzędzia, złapana w `formatToolOutput`'s catch branch) trafia jako `detailText` już
od źródła - ten branch populuje `detail` ZAWSZE, gdy jest jakikolwiek tekst, niezależnie od
długości (B3 pkt 1, spec A2-fix - dawniej tylko gdy `s.length > 120`, więc krótka REALNA treść
dostawała mylące `error_no_details` zamiast echa własnego opisu).

---

## Linki do notatek (2.3.0, spec C "Czat bez ścian")

Werdykt właściciela (dosłownie): "jak jest odczyt jakiejś notatki to musi być możliwość otwarcia
jej w nowym oknie w Obsidianie (...) przy wyszukiwaniu i w ogóle w każdym momencie jak się
gdziekolwiek pokazują notatki z vaulta to można kliknąć nazwę i otwiera się ona w osobnym
głównym oknie". `noteLink.ts` daje cztery eksporty:

- `isVaultNotePath(s)` - `.md`/`.canvas`/`.base`, bez protokołu, bez białych znaków na końcach,
  bez ukrytego segmentu (`.pkm-assistant/...`, `.obsidian/...` - Obsidian nie otwiera ich jako
  notatek, klik dawałby pustą kartę; recenzja C).
- `openNoteWithRegistry(path, ev)` - otwiera przez zarejestrowany opener, `false` gdy rejestru nie
  ma (wołacz decyduje o fallbacku; tak robi przycisk Otwórz karty artefaktu w `machineTile.ts`).
- `setNoteOpener(opener | null)` - rejestr MODUŁU (jeden opener aktywny naraz). `ui-components`
  świadomie NIE zna `app`/`obsidian` (zasada wstępu tego modułu - same funkcje budujące DOM),
  więc otwieranie realizuje WOŁACZ: widok czatu (`modules/chat/chat/chat_ui.ts`'s `renderView`)
  wywołuje `setNoteOpener(makeNoteOpener(this.app))` w `renderView`. `makeNoteOpener(app)` jest
  fabryką na poziomie modułu `chat_ui.ts`, poza `renderView`; zwrócony callback zamyka tylko `app`.
  Cel szuka najpierw jako dokładnej ścieżki (`vault.getAbstractFileByPath`), dopiero potem jako linku
  z `#nagłówkiem` (`metadataCache.getFirstLinkpathDest`), i otwiera plik wprost przez
  `workspace.getLeaf('tab').openFile(dest, { eState: { subpath } })` (zawsze NOWA karta w głównym
  obszarze - nigdy nie podmienia zawartości panelu czatu, z którego klik wyszedł); `openLinkText`
  nie jest wołane, bo tworzy brakującą notatkę. Sprzątania w
  `onClose` NIE ma - decyzja: jeden rejestr na plugin,
  opener zależy tylko od globalnego `app`, a dwa otwarte widoki czatu dzielą slot, więc `null`
  z jednego odbierałby klikalność drugiemu; każdy `renderView` nadpisuje poprzedni opener.
- `createNoteLink(parent, path, label?)` - `a.cs-note-link[data-path]` klikalny przez
  zarejestrowany opener (klik i środkowy przycisk `auxclick` wołają `opener(path, ev)` z
  DOKŁADNĄ ścieżką, `preventDefault`); BEZ openera - zwykły `span.cs-note-link[data-path]`,
  bez `href`, bez listenera (nieklikalny, ten sam tekst). Tekst = `label` jeśli podany, inaczej
  nazwa pliku bez folderów i bez rozszerzenia.
- `parseInternalLinkTarget(raw)` - dzieli cel wikilinku (`Notatka`, `Folder/Notatka`,
  `Notatka#Nagłówek`) na `{ linkpath, subpath }`, odrzucając puste cele, samo `#Nagłówek`
  oraz schematy URL (`https://`, `javascript:`, `obsidian:`, ...).
- `installNoteLinkDelegation(container)` - jeden delegowany nasłuch na kontenerze (`click`,
  środkowy przycisk `auxclick` i `Enter` z `keydown`) dla `a.internal-link` z `renderUntrustedMarkdown`,
  przekazujący `data-href` (albo `href`) do `openNoteWithRegistry`. Wstrzymuje nawigację kliknięciem,
  gdy w `docOf(container).defaultView?.getSelection?.()` jest aktywne zaznaczenie tekstu (menu
  Cytuj), i zwraca funkcję odpinającą nasłuchy.

**Dlaczego `core/utils/obsidianNav.ts` (który MA równoważną funkcję, `openNoteInMainTab`) nie
jest tu wołany.** `core/utils/*` poza `core/utils/Logger.js` jest poza barrelem `core/index.ts`
(kontrakt node-safe - `obsidianNav.ts` dotyka `Keymap` z `obsidian` jako WARTOŚCI) i poza
dozwolonymi wyjątkami ESLint-a (`compositionRootPatterns` w `eslint.config.js` obejmuje
WYŁĄCZNIE `src/main.ts` jako composition root) - `modules/chat/chat/chat_ui.ts` deep-importujący
`core/utils/obsidianNav.js` byłby błędem `npm run lint` (`no-restricted-imports`). Widok czatu
implementuje więc RÓWNOWAŻNĄ logikę lokalnie (`makeNoteOpener(app)` w `chat_ui.ts`, wprost przez
`workspace.getLeaf('tab').openFile`, bez tworzenia pliku), świadomie BEZ rozpoznawania modyfikatorów
klawiatury (`Keymap.isModEvent`) - spec chce tego samego wyniku (nowa karta) dla zwykłego i
Ctrl/Cmd-klik, więc duplikowanie logiki `resolveTarget` z `obsidianNav.ts` nie dawałoby niczego.
`core/utils/obsidianNav.ts`'s `openNoteInMainTab` zostaje jako reużywalny prymityw dla
przyszłych wołaczy Z DOSTĘPEM do niego (np. `src/main.ts`/`PluginBase.ts`, poza scope tej
jednostki), nie jest dziś wołany przez nic w repo poza własnym testem.

**Miejsca podpięte (jednostka C):** kafelek odczytu/wyszukiwania/listy (`ToolCallDisplay.ts`'s
`_buildToolDetails` - sekcja linków NAD dotychczasową treścią, jeden `createNoteLink` na
ścieżkę; szczegóły w komentarzu `_extractNoteLinkPaths`), link po zapisie
(`modules/chat/chat/chat_streaming.ts`, ok. linii 1433 - zastąpił własny `<a>`+`openLinkText`),
mencje `@[Nazwa]` w dymku usera (`modules/chat/chat/chat_messages.ts`'s `_renderUserText` -
nazwa rozwiązana na ścieżkę przez `this.app.metadataCache.getFirstLinkpathDest(name, '')` W
WIDOKU, `createNoteLink` dostaje już gotową ścieżkę; nazwa bez odpowiednika notatki zostaje
zwykłym, nieklikalnym tekstem badge'a).

**Nie podpięte (poza write_paths tej jednostki):** przycisk "Otwórz" kafelka artefaktu
(`modules/chat/chat/machineTile.ts`) woła dziś `plugin.openNote(path)` bezpośrednio (biegnie
przez `core/utils/obsidianNav.ts`'s `openNote`, INNY mechanizm niż `createNoteLink`/opener) -
`machineTile.ts` nie jest w write_paths jednostki C, więc ujednolicenie ("ten sam opener")
zostaje jako TODO dla kolejnej jednostki.

---

## Public API (`modules/ui-components/index.ts`)

`createSubAgentBlock` przyjmuje opcjonalny `selectionText` i pokazuje go pod
nagłówkiem kafelka, używając helperów Obsidiana.

| Export | Rola |
|---|---|
| `renderUntrustedMarkdown(app, markdown, target, sourcePath, owner)` | Filtruje tekst z modelu, narzędzi i pamięci przed przekazaniem go rendererowi Obsidiana. Render trafia wprost do widoku, gdzie znaczniki stają się zaślepkami, a zdalny obraz HTTP(S) wymaga kliknięcia „Pokaż”. Dla `a.internal-link` oznacza brakujące lub protokołowe cele klasą `is-unresolved` przez `app.metadataCache.getFirstLinkpathDest`. |
| `prepareUntrustedMarkdown(markdown)` | Czysta funkcja zwracająca tekst i tablicę zasobów dla zaślepek. Ponowne przekazanie całego wyniku zachowuje jego znaczniki i tablicę. Każdy przekazany ciąg tekstowy przechodzi filtr jako niezaufane wejście. |
| `createTile(spec, doc?)` | Komponent kafelka `.cs-tile` - fundament "Czat bez ścian" (2.3.0). Patrz sekcja "Tile" wyżej. |
| `createNoteLink(parent, path, label?)` / `setNoteOpener(opener)` / `openNoteWithRegistry(path, ev?)` / `isVaultNotePath(s)` / `parseInternalLinkTarget(raw)` / `installNoteLinkDelegation(container)` | Notatki klikalne wszędzie (spec C, 2.3.0) oraz delegowana obsługa `a.internal-link` z odpowiedzi agenta. Patrz sekcja "Linki do notatek" wyżej. |
| `TOOL_INFO` | Katalog `{ nazwa_narzędzia: { icon, label } }`. `label` jest **getterem** wołającym `t()` w momencie odczytu - dzięki temu respektuje aktualny język bez przebudowy katalogu. |
| `getToolIcon(toolName)` | Ikona dla narzędzia; nieznane narzędzie dostaje fallback (nie wybucha). |
| `describeToolCall(name, input, status?)` | `status` rozróżnia zapis: „Do zapisania", „Zapisał", „Nie zapisał". Tytuł kafelka narzędzia po ludzku (i18n `chat.tile.tool.*`, pl+en) - `read`/`search`/`write`/`list`/`web_search`/`web_read`/`todo`/`ask_user` mają własny szablon, reszta dostaje `chat.tile.tool.generic` (surowa nazwa narzędzia - jedyna dostępna informacja). Zero JSON-a, zero id w wyniku. **Totalna - nigdy nie rzuca** (B1 fix, recenzja A1-fix): pole złego typu od modelu (`path` jako tablica, `url` jako liczba, cały input jako string `"null"`) jest pomijane (`typeof === 'string'`), nie wywala tury/renderu historii. |
| `createToolCallDisplay(toolCall, doc?)` | Pełna karta wywołania narzędzia - kafelek `agent-muted` przez `createTile`. Surowe argumenty wejścia (techniczne) idą jako zwinięta sekcja "Szczegóły techniczne" w natywnym `<details>` na końcu ciała, WYŁĄCZNIE gdy `toolCall.input != null` (puste `{}` jako input DOSTAJE sekcję - to niepusty argument, po prostu bez pól; sekcja znika tylko przy braku pola `input` w ogóle). Ciało kafelka (sukces/pending) skleja **regułą nadrzędną szczegółów kafelka** (spec A2-fix, decyzja prowadzącego - patrz sekcja "Tile" niżej): `_composeTileBody(summaryText, detailText)`. Błąd bez pola `error` (np. `{success:false}`): `detailText` w całości, jeśli jest; inaczej `summaryText` W CAŁOŚCI, ale TYLKO gdy DŁUŻSZY niż 80 zn. (nagłówek go i tak ucina) - krótki, generyczny label bez realnej treści zostaje przy literalnym i18n `chat.tile.tool.error_no_details`; krótka, ale REALNA treść (np. "Plik nie istnieje" z zewnętrznego narzędzia) trafia do ciała, bo `formatToolOutput`'s catch branch populuje `detail` ZAWSZE, gdy jest jakikolwiek tekst (B3 pkt 1, spec A2-fix). `todo`/`chat_todo`: nagłówek = `"{done}/{total}"` (+ tytuł listy, jeśli agent go podał), ciało = CAŁA lista `"✓ tekst"`/`"○ tekst"` (spec A2, sekcja 2); po `TodoTool.finish()` (lista PUSTA + `finished:true`) nagłówek i ciało = `chat.tile.todo.finished` ("zamknięta"/"closed"), nie "0/0" (uwaga 2, spec A2-fix). `ask_user`: nagłówek = PYTANIE (nie odpowiedź), ciało `t('chat.tile.ask.body', {question, answer})` = `"Question: {question}\nAnswer: {answer}"` niezależnie od długości pytania - regułę nadrzędną (`.includes()`) wystarcza to zawrzeć raz, bez kodu specyficznego dla `ask_user` (B1 fix, spec A2-fix: dawniej pytanie potrafiło się powtórzyć - raz jako summary, raz w szablonie). Nieudane `ask_user` odtworzone z HISTORII (`chat_messages.ts` podaje `error: tcOutput.error`, kod typu `"ask_user.timeout"`) dostaje TEN SAM szablon z kodem błędu zmapowanym przez i18n na tekst po ludzku (`chat.tile.ask.timeout`/`chat.tile.ask.failed`), nie surowy kod (B1 fix). |
| `createCompactToolChip(toolCall, doc?)` | TEN SAM kafelek co `createToolCallDisplay`, bez sekcji technicznej, opakowany w `span.cs-tool-chip-wrap` (zgodność wsteczna: TYLKO jego test, `render_messages.emptyAssistant.test.ts`, szuka tej klasy - `chat_messages.ts` sam jej nie czyta) - tryb `pkmAssistant.compactToolChips` w historii czatu. |
| `AttachmentManager` | Klasa. `new AttachmentManager(container, plugin, { onChange, onReject })` → `buildMessageContent()` / `hasAttachments()` / `clear()` / `addTextAttachment({name, text})`. Opcjonalne `onReject(message)` dostaje komunikat i18n dla każdej odrzuconej próby dodania pliku po zakończeniu przetwarzania listy; domyślnie jest no-op. Opcjonalne `captureOwner()` jest wołane na starcie wczytywania, a zwrócona funkcja dostaje każdy gotowy plik: `true` = pole pokazuje już inną rozmowę i wołacz oddał plik właściwej (N-06). `addTextAttachment` dodaje załącznik tekstowy tą samą drogą co `_processFile`, z limitami `MAX_ATTACHMENTS`/`MAX_TEXT_SIZE`; zwraca `{added:true}` albo `{added:false, message}` z literalnym komunikatem i18n odmowy. |
| `MentionAutocomplete` | Klasa. `new MentionAutocomplete(textarea, plugin, { onChange })` → `getMentions()` / `hasMentions()` / `clear()` / `destroy()`. Nazwa może mieć kilka słów (do sześciu): lista zostaje wtedy tylko, gdy coś pasuje, więc zwykłe zdanie po małpie wysyła się Enterem. |
| `createSubAgentBlock(opts)` | Kafelek `agent` (A2, przez `createTile`) wyniku/błędu delegacji ALBO pokwitowania w tle (`opts.pending === true` - status `pending` zamiast `ok`/`error`, `opts.response` niesie w tym trybie linie pokwitowania, nie wynik). Nagłówek = tytuł po ludzku (`"Sub-agent {name}"` / `"Zlecono w tle: {name}"`) + skrót zadania (`opts.query`, TYLKO gdy `typeof === 'string'` - uwaga 3, spec A2-fix: `query` odtworzone z historii bywa obiektem, bez tej bramki naglówek pokazywał `[object Object]`; ucięty przez Tile) + czas trwania w `meta` - ZERO nazw narzędzi i ZERO liczby tokenów (werdykt właściciela: "żadne techniczne sprawy"). `details` (leniwie): akapit "Task"/akapit "Result" + stopka `"Used: {narzędzia unikalne} ({N calls})"` (`{N calls}` już w pełni odmienione przez `pluralCalls(n, locale)` - uwaga 1, spec A2-fix: pl 1 "wywołanie", 2-4 poza 12-14 "wywołania", reszta "wywołań"; en 1 "call", reszta "calls" - i18n interpoluje TYLKO gotowy tekst, szablon sam nie odmienia) przy sukcesie; komunikat błędu (albo `chat.tile.sub.error_no_details` = "Sub-agent zgłosił błąd bez opisu"/"Sub-agent reported an error without details", gdy `opts.response` puste - uwaga 7, WŁASNY klucz, nie tekst narzędzia) + akapit "Task" przy błędzie (bez stopki); skrót zadania + linie od wołacza (ostatnia ZAWSZE `"Identyfikator: {id}"`, pl - `"Id: {id}"`, en) przy pokwitowaniu w tle - identyfikator NIGDY w nagłówku, linie budowane przez `buildBackgroundReceiptText` w `modules/chat/chat/chat_streaming.ts` (uwaga 5, spec A2-fix - ta sama funkcja renderuje pokwitowanie odtworzone z HISTORII, `chat_messages.ts`, uwaga 10). |
| `createPendingSubAgentBlock(type, agentName)` | Kafelek „w toku" (A2, rola `agent`, status `pending`, BEZ `details`/`actions` - nie jest jeszcze toggleable) - podmieniany PRZEZ WOŁACZA na finalny `createSubAgentBlock(...)` po powrocie suba (`toolDisplay.replaceWith(...)`, pełne przebudowanie, ten sam wzorzec co `ToolCallDisplay.ts`). |
| `createThinkingBlock(text, isStreaming, startTime, doc?)` | Wiersz myślenia modelu - kafelek `agent` przez `createTile`, rozwinięty (`is-streaming`) w trakcie streamingu. |
| `updateThinkingBlock(el, text, ...)` | Dolewa treść do istniejącego wiersza w trakcie streamingu (bez przebudowy DOM). `text` to ślad ZAKUMULOWANY, więc funkcja pamięta ostatnio wpisaną treść NA ELEMENCIE (`_pkmThinkingText`) i dopisuje samą deltę; identyczny tekst = zero zapisów i zero odczytów `scrollHeight` (wymuszony layout przy rozwiniętym bloku). Nie czytaj `textContent`, żeby to porównać - jego getter jest O(n). |
| `finalizeThinkingBlock(el)` | Koniec streamingu: zdejmuje `is-streaming`, `setStatus('ok')`, `setTitle(t('thinking.done'))`, zwija kafelek. Wołane z czterech miejsc w `chat_streaming.ts` (naturalny koniec, backstop przed kontynuacją, Stop, błąd) zamiast dawnego gołego `classList.remove('streaming')`. `block` nieznany uchwytowi (`WeakMap`) albo `null`/`undefined` - no-op, nie rzuca. |
| `renderFilterBar` / `getCategoryLabel` / `renderUseAtAgentButton` / `renderTemplateVersionBadge` / `renderCardAction` | Prymitywy kart Zaplecza (pasek filtrów, etykieta kategorii, guzik „Użyj u agenta…", plakietka `vN`, akcja na karcie) z `backstage_helpers.js`. Wołają je zakładki Zaplecza z `modules/skills` i `modules/sub-agents` - dwa moduły, więc dom klocka jest tutaj, nie w shellu. |
| `DiffModal` | Przyjazny diff przed `vault_write` (przekreślenia / podświetlenia zamiast surowego patcha) + `waitForApproval()`. Jedyny wołacz: `modules/tools/MCPClient.js` leniwym `import()`. Gdy wołacz poda `opts.rememberAvailable:true`, renderuje checkbox „Nie pytaj więcej w tej sesji" - stan w chwili Zatwierdź trafia do PUBLICZNEGO pola instancji `rememberForSession` (zawsze `false` po Odrzuć), czytanego PO rozstrzygnięciu `waitForApproval()` - jej kontrakt `Promise<'approve'\|'deny'>` się nie zmienił. |
| `ConfirmModal` / `confirmModal(app, opts)` | Zamiennik natywnego `confirm()` (wytyczne katalogu: no-alert). Kontrakt: rozstrzyga się raz - klik guzika potwierdzenia = `true`, Anuluj / Esc / klik poza modalem = `false`. `opts: ConfirmModalOptions`, w tym `destructive: true` → guzik potwierdzenia dostaje klasę `mod-warning` (zamiast `mod-cta`) i fokus startowy leci na Anuluj, żeby przypadkowy Enter/Spacja zaraz po otwarciu nie potwierdziły akcji niszczącej. |
| `PluginItemView` | Baza widoków workspace'u - `extends` Obsidian `ItemView`. Statyki `viewType` / `displayText` / `iconName`, `register(plugin)` (**sam typ widoku**) + `registerOpenCommand(plugin)` (komenda palety „otwórz"), JEDNA sygnatura `open(workspace, state?, active?)`, `whenRuntimeLoaded()` i **opcjonalna** `renderView` (widok czatu dostaje ją miksinem, więc `abstract` dałoby TS2515). Kontrakt: `core/runtime/contracts.ts`. Dziedziczą: `ChatView` (`modules/chat`) i `ReleaseNotesView` (`modules/shell`). |

`TOOL_DESCRIPTIONS` świadomie NIE jest w barrelu - zero konsumentów. Opisy narzędzi, które REALNIE widzi user i model, żyją w i18n `mcp.<tool>.desc` (idą do API razem z definicją narzędzia).

---

## Zależności

**Importuje z:**
- `modules/crystal-soul/` (`UiIcons`, `setSvg`, `IconGenerator`) - ikony i wygląd
- `core/i18n` (`t`, `getDateLocale`), `core/utils/Logger`
- `obsidian` (`ItemView` - tylko `PluginItemView`)

**Importowany przez:**
- `modules/chat/chat/chat_streaming.js` - bloki narzędzi / myślenia / subów w trakcie streamingu
- `modules/chat/chat/chat_messages.js` - te same bloki przy renderze historii
- `modules/chat/chat/chat_ui.js` - `MentionAutocomplete` + `AttachmentManager` przy polu wpisywania
- `modules/chat/chat/chat_popovers.js` - `TOOL_INFO`
- `modules/sub-agents/SubAgentDetailView.js`, `modules/sub-agents/SubAgentsBackstageTab.js` - `TOOL_INFO` + `getToolIcon`
- `modules/sub-agents/SubAgentEditorModal.js` - `TOOL_INFO`
- `modules/skills/SkillsBackstageTab.js` - prymitywy kart Zaplecza
- `modules/tools/MCPClient.js` - `DiffModal` leniwym `import()` przed `vault_write`
- `modules/chat/chat_view.js` (`ChatView extends PluginItemView`) + `modules/shell/ReleaseNotesView.ts` (`ReleaseNotesView extends PluginItemView`) - oba widoki importują wprost stąd

**Zero importów z `modules/chat`, `modules/sub-agents`, `modules/tools`, `modules/shell`** - kierunek jest jednostronny (konsumenci → ui-components). Nie odwracaj go: klocek UI nie może wiedzieć, kto go rysuje.

**Dlaczego `DiffModal` i `backstage_helpers` mieszkają akurat tu.** Oba mają wołaczy wyłącznie w modułach NIŻSZYCH niż shell (`modules/tools` / `modules/skills` + `modules/sub-agents`), więc mieszkanie w shellu zmuszałoby te moduły do importu „w górę", z barrela shella. `backstage_helpers` spełnia regułę wstępu wprost (≥2 moduły), `DiffModal` ma jednego wołacza, ale to modal generyczny (podgląd zmiany pliku) - nie należy ani do narzędzi, ani do widoków. Barrel ui-components i tak nie jest obsidian-free (`PluginItemView`), więc dołożenie modalu niczego nie psuje.

---

## Gotchas

- Nowe miejsca renderujące niezaufany Markdown wywołują `renderUntrustedMarkdown` z barrela. Przy odświeżaniu jednej wiadomości przekaż ten sam `target`. Utworzenie nowego elementu wiadomości zaczyna od pustej zgody.
- Ścieżki względne i vaulta oraz schematy `app:`, `capacitor:`, `data:`, `blob:` przechodzą w obrazach lokalnych. Surowe lokalne `img` przechodzą tylko z prostymi atrybutami obrazu. Kontrola drzewa po renderze wychwytuje zasoby utworzone mimo filtra i ostrzega bez zapisu adresu.

- Dynamiczny import `obsidian` nie działa w paczce CommonJS pluginu; symbole hosta importujemy statycznie, a strażnik AST w `modules/ui-components/hostImports.test.ts` zabrania dynamicznych importów `obsidian` i `electron` w źródłach produkcyjnych.

- `ToolCallDisplay.ts` ma wpis `sub_agent` z ikoną robota. Nagłówek pokazuje etykietę akcji i nazwę odczytaną z poprawnego `sub_id`, a skrót wejścia etykietę akcji; nie pokazują treści `task` ani `text`. Stary lub niepoprawny identyfikator nie daje nazwy.

- ⚠️ **`ToolCallDisplay.ts` jest blisko monolitu** - próg czytelności jeszcze nie przekroczony, ale plik rośnie z każdym nowym narzędziem (katalog `TOOL_INFO` = jeden wpis per narzędzie). Zanim dorzucisz kolejną porcję, rozważ wyniesienie katalogu do osobnego pliku (`toolCatalog.ts`) - sam render bloku jest wtedy krótki.
- ⚠️ **`TOOL_INFO[x].label` to getter, nie string.** Nie cache'uj go do zmiennej przy starcie ani nie serializuj katalogu - po zmianie języka odczytana wcześniej wartość zostanie stara. Czytaj przy renderze.
- ⚠️ **Nieznane narzędzie musi się rysować.** `getToolIcon` ma fallback, bo agent może wywołać narzędzie z userowego serwera MCP, którego nie ma w katalogu. Nie dodawaj tu twardego throw. `getToolCallLabel` zwraca surową nazwę narzędzia, gdy w i18n nie ma klucza `tool.<name>` - inaczej czat renderowałby dosłowne `tool.serwer__tool` dla narzędzi z zewnętrznych serwerów MCP.
- ⚠️ **`formatToolInputHint` (dawniej `formatToolInput`) nigdy nie zwraca surowego JSON-a** (B2 fix, recenzja A1-fix). Nierozpoznane narzędzie w stanie `pending` (`generate_image`, `kom_list`, KAŻDE narzędzie z zewnętrznego serwera MCP) dostaje pustą podpowiedź (`''`), nie `JSON.stringify(input)`. Dokładasz nowy `case` do `formatToolInputHint`? Rób to też w `formatToolInputDetail` i `formatToolOutput`, jeśli narzędzie ma sensowny skrót/wynik - trzy switche w tym pliku rozjeżdżają się łatwo (patrz `ToolCallDisplay.searchCase.test.ts`).
- ⚠️ **Nagłówek kafelka (`.cs-tile__summary`) nie pokazuje surowego JSON-a w praktyce, ale NIE dlatego, że każda gałąź `formatToolInputHint`/`formatToolOutput` jest utwardzona z osobna** (poprawka nieścisłości z Porządków po A1, punkt 4/3 - poprzednia wersja tej notatki twierdziła "nigdy nie ma prawa pokazać `{`" jako właściwość TYCH funkcji; nieprawda, kilka gałęzi oddaje pole wprost jako `data.xxx || ''` bez `typeof`, np. `search`'s `data.query || ''` - narzędzie z zewnętrznego serwera MCP może podać `query` jako obiekt). Gwarancję daje JEDNA bramka niżej w łańcuchu: `_buildToolTile` (`ToolCallDisplay.ts`) rzutuje wynik obu funkcji przez `typeof rawSummary === 'string' ? rawSummary : undefined` TUŻ PRZED przekazaniem do `createTile` - jeden `typeof` chroniący WSZYSTKIE gałęzie naraz, zamiast utwardzania każdego `case` z osobna. Dokładasz nową ścieżkę budowania `summary` w tym module (poza `_buildToolTile`)? Dodaj tam TAKĄ SAMĄ bramkę - `Tile.ts`'s `truncatePreview`/`textContent` zamienia obiekt w dosłowne `[object Object]`, nie rzuca.
- ⚠️ **`.cs-tile__title` ma `min-width:0` + `text-overflow:ellipsis`, `.cs-tile__summary` dzieli z nim flex** (B4 fix, recenzja A1-fix). Bez tego długi tytuł (zapytanie, URL, ścieżka z `describeToolCall`, nieobcięte przez i18n) wypychał kropkę statusu (`.cs-tile__dot`) poza widoczny obszar czatu w wąskim sidebarze. Dokładasz pole do nagłówka `.cs-tile__head`? Dopisz `flex-shrink: 0`, inaczej ten sam bug wróci dla nowego pola.
- ⚠️ **`MentionAutocomplete` i `AttachmentManager` trzymają nasłuchy na DOM** - czat woła `destroy()` / `clear()` przy zamknięciu zakładki. Jak wpinasz je w nowe miejsce, zadbaj o sprzątanie, inaczej zostają wiszące listenery per otwarta zakładka.
- ⚠️ **Wynik `@` to chip nad inputem, nie tekst w textarei.** Świadome: ścieżki ze spacjami rozwalały wariant inline.
- ⚠️ **Testy DOM modali (`extends Modal`) DZIAŁAJĄ w AVA** dzięki atrapie `obsidian` z repo harnessu (`test-support/register-obsidian-for-ava.mjs` w tym repo tylko ją lokalizuje) - `Modal.open()` w tej atrapie jest jednak NO-OPEM, więc test woła `onOpen()` wprost (tak jak realny Obsidian robi to za kulisami `open()`). Guziki dostają napis przez `setSvgLabel` → `el.appendText(...)` (rozszerzenie DOM Obsidiana), którego atrapa DOM-u (`dom-shim.ts`) NIE implementuje - nieznana metoda jest łańcuchowalnym no-opem, więc `textContent` guzika zostaje pusty. Odróżniaj guziki po klasie CSS (`mod-cta`/`mod-warning`/`mod-muted`), nie po tekście - patrz `DiffModal.test.ts`.


## Ramka wyniku sub-agenta (resultView)

`SubAgentResultView` jest gotowym opisem do renderowania. Wołacz przekazuje `title`, opcjonalne `summary` i `badge`, `status`, materiał, błąd, brakujące cele, efekty i osobne `notes`. Komponent nie interpretuje outcome, wątku ani treści; notes renderuje jako tekst, a decyzja o ich treści należy do adaptera. `role` przyjmuje `agent` albo `system` i domyślnie ma wartość `agent`.

Gdy `resultView` jest podany, `createSubAgentBlock` tworzy zwinięty kafelek także dla błędu. Nagłówek pokazuje tytuł i badge. Szczegóły renderują osobno sekcje CO POWSTAŁO, błąd, CZEGO BRAKUJE (tylko gdy lista nie jest pusta) i EFEKTY (narzędzie, cel, etykieta stanu), a następnie notatki. Puste sekcje nie powstają. Tekst trafia przez `textContent`. Bez `resultView` obowiązuje dotychczasowe renderowanie wyniku i pokwitowania w tle.

`TileSpec.badge` dodaje opcjonalną etykietę `.cs-tile__badge` do nagłówka; pozostali konsumenci `createTile` nie muszą jej ustawiać. Wszystkie kafelki z `resultView` dostają root class `.cs-tile--subresult`, niezależnie od roli `agent` lub `system`; arkusz `modules/chat/chat_view.css` używa jej do zawijania tytułu i badge w wąskim panelu. Klasy `.cs-subresult`, `.cs-subresult__section`, `.cs-subresult__effect`, `.cs-subresult__error` i `.cs-subresult__note` są zaczepami strukturalnymi.

`SubAgentResultView.openQuestion` zawiera tekst pytania bez odpowiedzi: kafelek pokazuje je w osobnej linii. Tytuł i znacznik otrzymuje od adaptera.

`TileStatus.attention` oznacza stan wymagający uwagi: pasek, ikona i kropka korzystają z `var(--text-warning)`. Adapter ustawia `SubAgentResultView.status`, także dla otwartego pytania; komponent mapuje ten status bez interpretacji pytania. Materiał komponent renderuje bez zmian.

## 2.4.5 P5 - opis kontekstu delegacji

Barrel eksportuje typ `SubAgentConversationView` (`state`, `badge`, `details`).
`createSubAgentBlock({conversation})` dokłada osobny znacznik nagłówka i leniwą sekcję
szczegółów zarówno do pokwitowania, jak wyniku/błędu i `resultView`. Nie interpretuje
metadanych domenowych, nie importuje sub-agents i nie zmienia znacznika outcome.
Klasy: `cs-tile--conversation`, `cs-parent-conversation__badge`,
`cs-parent-conversation--pending|included|truncated|omitted`,
`cs-parent-conversation__details`. Wygląd i zawijanie w wąskim panelu ustala wyłącznie
CSS czatu. Teksty są przekazywane przez adapter i renderowane jako tekst, bez HTML.
Bez `conversation` DOM i zachowanie komponentu pozostają niezmienione.

### 2.4.5 F5 — odtworzenie chipów podczas edycji

`AttachmentManager.snapshotAttachments()` / `restoreAttachments()` kopiują załączniki
wiadomości w RAM i odświeżają pasek. `MentionAutocomplete.restoreMentions()` odtwarza
kopie referencji i zgłasza onChange. Czat używa ich przy edycji/ponowieniu, bez wklejania
rozwiniętej zawartości do pola użytkownika; nie są mechanizmem trwałego zapisu plików.


### 2.4.7 P4 — podgląd przyjęcia kopii

`DiffModal` nadal przyjmuje path/oldContent/newContent/agentName i zwraca
Promise<approve|deny>; pole rememberForSession zachowuje dotychczasowy kontrakt.
Opcjonalny rozłączny `preview` dodaje text, deleted (etykieta usunięcia + diff),
binary (operacja, rozmiary, opcjonalny obraz przez tymczasowy Blob URL) i folder.
Binary nie diffuje ani nie renderuje base64. Rasterowe PNG/JPEG/GIF/WebP/AVIF/BMP
mogą pokazać obraz; URL jest zwalniany po zamknięciu. Checkbox sesyjny występuje
wyłącznie dla legacy/text, nawet gdy wołacz omyłkowo poda rememberAvailable innemu
wariantowi. Opcjonalny AbortSignal zamyka okno z deny. Brak preview/signal zachowuje
starą strukturę DOM. Nie dodano przycisków zapisu poza istniejącą zgodą modala.
Testy: nowe przypadki P4 w `DiffModal.test.ts` oraz niezmienione testy legacy.


### 2.4.7 P5 — opcjonalna prezentacja kopii

`SubAgentDraftView` zawiera read() z title/summary/details i opcjonalne subscribe.
`createSubAgentBlock({draft})` dodaje licznik i leniwą sekcję Zmiany w kopii,
aktualizuje je po zdarzeniu i odpina listener po usunięciu kafelka. Nie interpretuje
decyzji domenowych, nie importuje rejestru ani magazynu i nie tworzy przycisków
zapisu. Status/badge/outcome biegu pozostają bez zmian. Bez draft DOM jest ten sam.
Klasy cs-tile--draft/cs-subdraft__summary/cs-subdraft__details mają style w src/styles.css.
Test P5 w SubAgentBlock.test.ts przechodzi od pending do accepted/rejected przez
rzeczywisty runtime/review oraz sprawdza zatrzymanie i odpięcie subskrypcji.

Prezentacja kopii i podgląd są opcjonalne: publiczne `SubAgentDraftView`,
`createSubAgentBlock` i `DiffModal` nie podejmują decyzji domenowych. Konflikty oraz
odtworzone po restarcie propozycje pokazuje projekcja dostarczona przez czat.


### P1 — zawartość załączników po przyjęciu wysyłki

`AttachmentManager.buildMessageContent(userText, attachments?)` przyjmuje opcjonalny
snapshot z `snapshotAttachments()`. Czat przekazuje go po rozwiązaniu wzmianek,
żeby zmiana chipów podczas await nie podmieniła załączników wysłanej wiadomości.
Bez drugiego argumentu metoda nadal korzysta z bieżących załączników. Kolejność
kontekstu i format treści są takie same dla obu wariantów.

### Mobile M3 U4 - podgląd zmiany na telefonie

`DiffModal` tylko przy `Platform.isPhone` grupuje informacje i podgląd w przewijanym
`.pkm-decision-body`, zostawiając nagłówek, etykietę checkboxa i decyzje poza nim.
Telefon tworzy Zatwierdź przed Odrzuć w DOM, więc Tab zgadza się z układem; desktop
i tablet zachowują poprzednią strukturę i kolejność. `src/styles.css` ogranicza
te reguły do `body.is-phone`: przyciski 48 px na pełną szerokość, 16 px przed odmową,
wiersz checkboxa 44 px, zawijanie ścieżek i przewijanie długiego diffa/obrazu.
Wynik i pamięć sesyjna nie zmieniają kontraktu. Testy platform i obu decyzji:
`modules/shell/decisionModals.mobile.test.ts`; geometria wymaga Chrome/Obsidiana.

### Mobile M4 F1 - załączniki z telefonu i PDF

`AttachmentManager` czyta `Platform.isPhone` przy kliknięciu spinacza: natywne
`Menu` Obsidiana oferuje Zrób zdjęcie / Zdjęcie z galerii / Plik (PL i EN).
Aparat ustawia `accept="image/*"`, `capture="environment"`, bez `multiple`;
galeria `accept="image/*"` z `multiple`; Plik zachowuje dotychczasową listę
rozszerzeń. Desktop i tablet od razu otwierają dotychczasowy picker.
Wszystkie wejścia trafiają do `_processFileList`. Pole nie jest dołączane do DOM;
`change`, `cancel`, następny picker i `destroy()` usuwają jego nasłuchy i referencję.
Nie ma nasłuchów okna ani zgadywania anulowania timerem. Starszy WebView bez
zdarzenia `cancel` zostawia jedno odłączone pole i dwa nasłuchy do następnego
otwarcia albo `destroy()`. `destroy()` zamyka również otwarte menu; jego zapisane
callbacki, callback pola i wynik odczytu pliku po zniszczeniu niczego nie dodają
ani nie renderują. Ponowny klik spinacza zamyka poprzednie menu.

Rozpoznawanie obrazów nadal używa rozszerzenia lub MIME, więc JPEG/PNG/WebP/GIF
bez znanego rozszerzenia są przyjmowane. Tylko telefon odrzuca HEIC/HEIF istniejącym
`attach.unsupported_type` przez `onReject`: nie wysyła niedekodowalnego pliku
po cichym fallbacku optymalizacji. MIME obsługiwanego zdjęcia ma pierwszeństwo przed
rozszerzeniem HEIC/HEIF, np. gdy aparat faktycznie zwróci JPEG. Nie ma konwersji HEIC.
Desktop/tablet zachowują wcześniejszą akceptację `image/*`.

Na obu platformach `_loadPdfJs()` najpierw używa `window.pdfjsLib`, a przy jego
braku publicznego `loadPdfJs()` ze statycznie importowanego namespace `obsidian`.
Obecność API sprawdzana jest dopiero przy użyciu: starszy host bez eksportu daje
fallback. Natywny dynamiczny import nie korzysta z `require` dostarczonego przez
hosta paczce CommonJS, dlatego nie potrafi znaleźć modułu `obsidian`.
Opcja konstruktora `loadPdfJs?: () => Promise<PdfJsLib | null>` pozwala testować
bez prawdziwego hosta. Brak API, null lub wyjątek ładowarki daje dotychczasowy
`attach.pdf_attached`; wyjątek ma log. Błędy samej ekstrakcji nadal dają
`attach.pdf_extract_failed`. Limit 50 stron i składanie treści nie zmieniły się.
Atrapa Obsidiana w harnessie nie eksportuje `loadPdfJs`; test F1b uzupełnia lokalną
kopię jej eksportów bez zmiany harnessu i wykonuje domyślną ładowarkę w wrapperze
CommonJS z `require` hosta. Sprawdza wywołanie API i literalny tekst PDF w wiadomości;
pozostałe testy zachowują pokrycie braku API oraz wstrzykiwanej ładowarki.

Limity pozostają: obraz do 10 MB, optymalizacja dopiero powyżej 1 MB, dłuższy bok
1568 px, JPEG 0,85. Z kodu: 4000x3000 px przejdzie do 1568x1176, ale najpierw
powstaje pełny bitmap (~48 MB RGBA), potem canvas (~7,4 MB), plus kodowane dane
i bufory dekodera. Powodzenie na telefonie zależy od wolnej pamięci; błąd
optymalizacji zachowuje dotychczasowy fallback do oryginału. `createImageBitmap`
używa domyślnego `imageOrientation: from-image` ([standard HTML](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#dom-createimagebitmap)),
więc dekoder powinien uwzględnić EXIF w pikselach; zapis canvas nie kopiuje metadanych.
Nie jest to pomiar RAM ani orientacji na Androidzie. Do próby na urządzeniu:
uprawnienia aparatu, galeria, systemowy Back/anulowanie, zdjęcie 12 Mpx z EXIF,
pamięć WebView i tekst PDF przed pierwszym otwarciem przeglądarki PDF Obsidiana.

`AttachmentManager.mobile.test.ts` testuje kliknięcie spinacza i menu PL/EN,
parametry trzech pól, wspólne przetwarzanie, sprzątanie i ponowny wybór, ścieżki
desktop/tablet, tekst PDF i fallbacki, pierwszeństwo globalu, limit stron oraz MIME
zdjęć i odmowę HEIC/HEIF. Testy używają rzeczywistego EventTarget i kontrolowanego
FileReader na granicy środowiska, nie zastępują metod AttachmentManager.

F1b: `hostImports.test.ts` wykonuje także kliknięcie Użyj u agenta dla skilla
i suba, rzeczywisty zapis kopii przez adapter, przypisanie i literalny Notice.
Strażnik AST obejmuje pięć drzew produkcyjnych, pomijając testy, komentarze
i importy typów. Test sprzątania pickera ma własną granicę DOM śledzącą rodzica
i usuwanie; mutacja usuwająca `input.remove()` powoduje jego porażkę. Macierz
MIME/rozszerzenia sprawdza telefon, desktop i tablet bez zmiany klasyfikacji.

Wywołania `check_syntax` mają etykietę PL/EN i pokazują ścieżkę.

### Poprawki odbioru narzędzi vaulta i dostawców

Katalog ToolCallDisplay zawiera tłumaczone PL/EN nazwy move i view_image; podpowiedź move pokazuje obie ścieżki. Etykiety osi uprawnień mają osobne tools.label.* dla obu narzędzi.

### 2.5.1 - klasy stanu zamiast `:has` w CSS

`renderUseAtAgentButton` zmienia stan menu wyłącznie przez lokalne `setOpen`, które
przełącza `cs-collapsed` na menu i `cs-template-use--open` na wrapperze (reguła telefonu
w `modules/shell/sidebar/SidebarViews.css`). Nowa ścieżka otwierania lub zamykania menu
musi iść przez `setOpen`. `DiffModal.onOpen` dodaje `pkm-diff-modal-host` na `.modal`
i `pkm-phone-dialog-container` na `.modal-container` (reguły telefonu w `src/styles.css`).
Test: `backstage_helpers.test.ts` (otwarcie, zamknięcie, wybór agenta).

## Język komunikatów

Kafelki narzędzi i delegacji korzystają z `screenText()` i `screenLines()` przy renderowaniu statusów i błędów, ale tłumaczą WYŁĄCZNIE wyniki narzędzi wbudowanych (nazwa bez prefiksu `<serwer>__`); błąd z zewnętrznego serwera MCP (i dostawcy wtyczek) zostaje w oryginale. Treści plików, fragmenty wyszukiwania i odpowiedzi sub-agentów zachowują swój tekst.
W `SubAgentBlock` odpowiedź pomocnika i surowy błąd modelu idą co do znaku; własne bezparametrowe komunikaty wtyczki w polu błędu tłumaczy `screenExactText()` (dokładne dopasowanie całego napisu bez parametrów), a stałe etykiety wtyczki idą przez `t()`.
