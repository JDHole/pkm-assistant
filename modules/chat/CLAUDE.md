# modules/chat/

Przycisk nowej rozmowy zgłasza błędy operacji sesji przez Notice i zapisuje szczegóły w logu. Nieudana archiwizacja nie resetuje rozmowy.

Przełączenie zakładki unieważnia współdzielone cele malowania i blok myślenia przed
przerysowaniem historii; dla trwającej tury przywraca wskaźnik pracy po renderze, tylko
jeśli zakładka i okno nadal są aktywne, a tura trwa. Kontynuacja w tle
nadal nie zeruje celów aktywnej zakładki. Test A → B → A w `chat_streaming.sendTab.test.ts`
sprawdza końcową odpowiedź w widocznym DOM i sesji.

Sekcja pytania w powiadomieniu normalizuje końce linii do LF przed obliczeniem długości. Pusty po trim handoff ustępuje dostępnemu wynikowi częściowemu.

`ask_user` z `question_id` pokazuje pytanie i zadanie suba wyłącznie dla otwartego pytania właściciela kanału. Przyjęta odpowiedź prowadzącego przechowuje dane kafelka w wyniku narzędzia, aby historia mogła go odtworzyć.

`ask_user` otwiera kanał z zamrożonym właścicielem tury (agent, ścieżka i epoka sesji).
Token trafia do MCP z runtime, a przycisk zamyka uchwycony kanał. Koniec tury, Stop
i zamknięcie widoku zwalniają wyłącznie własne kanały, także te nieprzejęte przez narzędzie.
Pauza zegara pytania suba dotyczy tylko tego samego właściciela sesji.

Pasek subów pokazuje podsumowanie od pięciu widocznych wierszy, a kroki pracującego lub zatrzymującego się biegu mają nagłówek na żywo.

**Interfejs czatu.** Główny widok pluginu - okno czatu w sidebarze Obsidiana. `ChatView` jest
koordynatorem, logika jest rozsiana po submodułach zaimplementowanych jako mixiny na
`ChatView.prototype`.

---

## Co tu jest

```
modules/chat/
├── index.js                       # publiczne drzwi
├── CLAUDE.md                      # ten plik
├── chat_view.js                   # ChatView (Obsidian ItemView), koordynator. `displayText` to getter przez `t('chat.view_title')` („Czat"/„Chat") - napis „PKM Assistant" powtarzał się z widokiem notatek wydania i dawał w palecie dwa identyczne wpisy (paleta dokleja nazwę pluginu sama)
├── consolidationRunner.js         # kontroler przebiegu konsolidacji pamięci (klej memory ↔ modal/pasek/notice)
├── SaveSessionModal.js            # `/save session` - review propozycji notatek brain/
├── saveSessionSectionLabel.js     # etykieta sekcji brain.md w oknie review w JĘZYKU UI (adres w PLIKU zostaje - `sectionKeyOf` z `modules/memory` rozpoznaje OBA zestawy nagłówków, PL i EN, więc agent z brain.md w dowolnym z dwóch języków dostaje etykietę w bieżącym języku interfejsu; tu tylko nazwa dla oczu usera); pure, test obok
├── naTerazUpdate.js               # normalizacja sekcji `BrainUpdate` ("Na teraz") do klucza API 'user'/'environment' + etykieta w oknie review - patrz gotcha niżej; pure, test obok
├── SessionCloseModal.js           # zamknięcie sesji - archive / discard (wyrzuć do kosza)
├── OpenSessionModal.js            # otwórz starą sesję - continue / compress / fresh; główny przycisk zależy od `summaryRequests` (0 = streszczenie gotowe)
├── ConsolidationProgressModal.js  # nieblokujące okno PRZEBIEGU konsolidacji
├── archiveReviewRenders.js        # rendery review (dedup + L1/L2/L3) pod modal przebiegu; badge typu notatki (kolumna scaleń) idzie przez `memoryNoteTypeLabel` (etykieta TYLKO do wyświetlenia - `merge.target_type` w danych zostaje surowym adresem dla `modules/memory`)
├── memoryNoteTypeLabel.js         # etykieta UI dla typu notatki pamięci (user/agent_rule/skill_hint/project_context/reference) w JĘZYKU UI; pure, test obok
├── modelChoiceStore.ts            # wybór modelu/siły per rozmowa w pamięci lokalnej urządzenia (limit 100 wpisów); bez obsidian
├── closedTabs.ts                  # rozmowy z zakładką zamkniętą na tym urządzeniu; pamięć lokalna; bez obsidian
├── flushDeviceStorage.ts          # wypycha pamięć lokalną na dysk (komputer), żeby przeżyła nagłe zabicie; bez obsidian
├── undeliveredResults.ts         # wyniki subów niedoręczone przed zamknięciem: powrót do kolejki po wczytaniu i dopisek do archiwum; bez obsidian
├── archiveLock.ts                # blokada rozmowy od zatwierdzenia do końca archiwizacji (WeakMap po oknie); bez obsidian
├── conversationAgent.ts          # czyja jest rozmowa na wierzchu: agent, pamięć, nazwa usuniętego; z zakładki, nie z "aktywnego"; bez obsidian
├── cloudConsent.ts                # zgoda na wysłanie lokalnej rozmowy do chmury poza turą (`/save session`)
├── modelContextTokens.ts          # okno modelu dla streszczeń: `contextBudgetResolver`, nieznane = undefined
├── consolidationRunState.js       # czyste decyzje modalu (isRunStuck/resolveStepDraft) + test
├── slash-commands/                # definicje komend slash (save_session.js)
└── chat/                          # mixiny (prototype) + helpery/rejestry
    ├── chat_streaming.js          # streaming tokenów + force-trigger injection + twardy backstop pętli
    ├── chat_ui.js                 # render UI elementów + popup `/`
    ├── chat_messages.js           # render messages, history + compact tool chips
    ├── chat_artifacts.js          # sendPluginMessage i sendPastInput (wysyłka z pominięciem pola) + guzik delegacji
    ├── chat_model.js              # model selection, multimodal handling
    ├── modelChoice.ts             # model rozmowy: API dla interfejsu (lista, podgląd, zastosowanie, opis); bez DOM
    ├── accountTile.ts            # odmowa ChatGPT w rozmowie (limit, logowanie, zgoda) po kodzie błędu
    ├── planLine.ts               # napis "Using ChatGPT plan" nad polem
    ├── waitingAnswer.ts          # czekanie na odpowiedź w całości: zegar, pasek, zdanie
    ├── modelGate.ts               # czy rozmowa może teraz wyjść do modelu: powód niedostępności, zgoda na chmurę
    ├── modelCommand.ts            # komenda `/model`, zmiana modelu ze zgodą na chmurę, teksty ostrzeżeń i odmów
    ├── modelLabels.ts             # nazwa modelu nad odpowiedzią i kreska „od teraz: X"
    ├── answerScroll.ts            # czy lista idzie za odpowiedzią (stan rozmowy), rozpoznanie przewinięcia usera
    ├── errorTile.ts               # czerwony kafelek błędu i żółty o uciętej odpowiedzi; z zakładki w tle czeka na powrót
    ├── cutOffNotice.ts            # tekst o odpowiedzi uciętej przez limit długości: co się stało i gdzie to zmienić
    ├── openTabs.ts                # układ zakładek na tym urządzeniu: kolejność i która była na wierzchu
    ├── agentChanges.ts            # rozmowa po usunięciu, powrocie i zmianie nazwy agenta
    ├── tabTitle.ts                # nazwa zakładki: agent, krótka data, pełny opis w dymku
    ├── noticeRoom.ts              # dymki Obsidiana zaczynają się pod paskiem zakładek
    ├── chatPanel.ts               # wspólny kontrakt okienek: `PopoverSpec`, odświeżanie w miejscu, zamykanie z powodem
    ├── popover.ts                 # okienko przy guziku (komputer, tablet) i `togglePopover`, które na telefonie otwiera arkusz
    ├── sheet.ts                   # to samo okienko na telefonie: arkusz od dołu na publicznym `Modal`
    ├── overlayWatch.ts            # czyj jest Esc: okno, menu albo podpowiedź Obsidiana nad czatem
    ├── subUsage.ts                # zużycie subów w liczniku rozmowy, każdy bieg raz
    ├── popoverRows.ts             # klocki okienek: wiersz, wybór, nagłówek, para liczb
    ├── composerBar.ts             # rząd pod polem: budowa, odświeżanie, ustępowanie miejsca
    ├── modelPanel.ts / insertPanel.ts / consentPanel.ts / contextPanel.ts / sessionMenuPanel.ts  # treść pięciu okienek
    ├── composerLists.ts / toolGroups.ts  # skille, suby i narzędzia agenta; wspólne dla `/` i plusa
    ├── consentOptions.ts          # tryby pytania, zestawy i przełączniki uprawnień
    ├── contextUsage.ts            # liczby kontekstu i zużycia; bez DOM
    ├── manualCompression.ts       # skracanie na prośbę: okienko kółka, `/compress`
    ├── chat_session.js            # session save/load/restore (z `modules/memory/`) + _createRollingWindow
    ├── conversationFile.ts         # czego plik rozmowy jeszcze nie ma i co zastąpiło streszczenie (WeakMap po oknie); bez obsidian i I/O
    ├── unsentMachine.ts            # jeden komunikat o wiadomościach wtyczki, które nie poszły
    ├── regeneration.ts             # "Ponów odpowiedź": które pytanie i po czym poznać takie wysłanie
    ├── restoredTranscript.ts       # usuwa niekompletne pary narzędzi przed restore
    ├── scrollReservation.ts        # rezerwa przewijania pod dolnym panelem
    ├── historyPlace.ts             # gdzie staje rozmowa po przerysowaniu (komputer, tablet) i pilnowanie tego miejsca
    ├── chat_tabs.js                # multiple chat tabs, tożsamość zakładki (`_tabKey`)
    ├── chat_popovers.js            # autonomia rozmowy, blok `ask_user`
    ├── chatViewShape.js            # TYP złożonego widoku (`ChatViewLike`) + kształty pluginu/zakładek; plik type-only
    ├── InlineChipPlugin.js         # marker parser: @@skill:, @sub-agent:, @@tool:
    ├── messagePrivileges.js        # bramki przywilejów tury (rejestr URL / markery / komendy `/`) - wszystkie pytają `meta.origin` z core/security/messageOrigin
    ├── queuedMessage.js            # kolejka wiadomości okna rozmowy: wpis = tekst, pieczątka, załączniki, wzmianki, edycja; co idzie razem; pure, testowalny
    ├── subTaskDelivery.js          # komplet bramek dostarczenia wyniku suba (zakładka → aktywność → trwająca tura → Stop → sufit łańcucha); pure, testowalny
    ├── vaultReadGate.js            # bramka `vault.read` dla Oczka i @-wzmianek; pure
    ├── safeErrorText.js            # normalizacja → maskSensitiveData → sufit; pure, testowalny
    ├── StreamingManager.js         # singleton multi-tab streaming tracking + `shouldUseFreshModel`
    ├── renderThrottle.js           # koalescencja malowania strumienia (pure, bez obsidian/DOM)
    ├── RollingWindowMessageStore.js # adapter MessageStore na RollingWindow dla runAgentLoop
    ├── RollingWindow.js            # token window
    ├── summaryModels.ts           # kto może streścić okno rozmowy: modele dozwolone bez pytania i ten, który wymaga zgody; pure
    ├── sessionSummary.ts           # streszczenie starej rozmowy na miejscu (części, prompt kompresji); bez obsidian i bez zapisów
    ├── Summarizer.js               # kompresja starych tur + sekcja MEMORY_CANDIDATES
    ├── turnOwner.js                # kto jest WŁAŚCICIELEM okna/tury: resolvery + providery RollingWindow + `freezeTurnOwner(view)`; pure, testowalny
    ├── turnAbort.js                # uchwyt przerwania tury (zatrzask); pure, testowalny
    ├── sendAdmission.ts            # nieprzerywalne przyjęcie per RollingWindow, odroczenie Stopu i Promise dla lifecycle
    ├── sessionLifecycle.ts         # kolejka i deduplikacja lifecycle przechwyconej zakładki/sesji
    ├── compressionPrompt.js        # czysty re-export z `config/default_prompts.js` (tam mieszka `defaultCompressionPrompt()`) - lokalne drzwi dla wnętrza czatu
    ├── memoryCandidates.js         # parser bloku MEMORY_CANDIDATES z odpowiedzi Summarizera
    ├── subTaskNotification.js      # treść powiadomienia o wyniku suba z tła + matchTabForOrigin (pure, testowalny)
    ├── machineMessage.js           # klasyfikator wiadomości maszynowych (spec A3) - classifyMachineMessage + buildMachineView; pure, zero obsidian, testowalny
    ├── displayText.ts              # tekst dymka: displayText, źródło człowieka albo odtworzony z treści komentarz/delegacja (czysty, tylko i18n)
    ├── answerActions.ts            # kopiowanie i ponowienie: dymek agenta oraz kafelek przerwanej odpowiedzi
    ├── machineTile.js               # render współdzielony kafelka wiadomości maszynowej (renderMachineTile) - wołany przez chat_messages.js I chat_streaming.js; obsidian przechodnio przez barrel ui-components, testowalny w AVA z atrapą harnessu
    ├── agentCrystal.js              # `agentCrystalCssVar(agent, color)` - wartość CSS `--cs-agent-crystal` (data URL SVG kryształu), jeden producent dla append_message/render_messages I `_ensureAgentMessageContainer` (kolumna dymków, 2.3.0); trzeci plik jak machineTile.js, żeby nie zamknąć cyklu między dwoma mixinami
    ├── connectorActivity.js         # `_scheduleConnectorRedraw`/`_cancelConnectorRedraw` (przeniesione z chat_ui.js) + `onMessagesContainerActivity`/`installMessagesContainerActivity` (nasłuch rozwinięcia kafelka → przerysowanie łącznika); czwarty plik mixina chat_ui.js, poza jego importem `chat_view.css` (moduł CSS, którego Node/AVA nie ładuje) - stąd testowalny bezpośrednim importem
    ├── triggerPopupLifecycle.ts     # Otwieranie i zamykanie popupu `/` wraz z timerem; czysty helper bez CSS/Obsidiana, testowany osobno
    ├── inputLifecycle.ts            # Wymiana MentionAutocomplete przy re-renderze; helper bez CSS, testowany osobno
    ├── subTaskStrip.js             # pasek biegów subów POD zakładkami czatu; obsidian-free DOM, model z modules/sub-agents
    ├── selectionMenu.js            # menu na zaznaczeniu tekstu (2.3.0, spec D) - Kopiuj / Dodaj jako kontekst / Cytuj; quoteText/insertAtCursor pure+testowalne, installSelectionMenu montuje nasłuchy na messages_container
    ├── SlashCommandsRegistry.js    # rejestr komend `/`
    ├── ToolReactorRegistry.js      # plug-in reaktory na tool results
    ├── ToolTokenCache.js           # cache countTokens(JSON.stringify(tools)) per agent
    └── TriggerPopup.js             # popup WYŁĄCZNIE `/`, sekcje Slash / Skille / Sub-Agenty / MCP (zewnętrzne)
```

CSS: `modules/chat/chat_view.css` (osobny plik styli).

`chat/chat_streaming.ts`, `chat/chat_ui.ts` i `chat/RollingWindow.ts` są świadomie
nierozbitymi monolitami (grubo ponad 800 LOC każdy) - zmiana w którymkolwiek wymaga
przeczytania całości przed edycją.

---

## Public API

`modules/chat/index.js`, najważniejsze eksporty:

- `ChatView` - klasa (rozszerza Obsidian `ItemView`)
- `CHAT_VIEW_TYPE` - kanoniczny typ widoku czatu, obsidian-free re-export (`chatViewType.js` ->
  `core/index.js`)
- `conversationAgent(view)` - agent rozmowy na wierzchu; pyta o niego strefa No-Go dla komentarza z notatki (`src/main.ts`)
- z widoku `src/main.ts` pyta przed komentarzem jeszcze o `_tabsRestored()` (wcześniej na wierzchu stoi zakładka startowa domyślnego
  agenta) i `acceptsPluginMessage()` (`sendPluginMessage` odmawia usuniętemu agentowi i archiwizowanej rozmowie)
- `insertInlineTriggerMarker(textarea, type, name)` - helper z `InlineChipPlugin.js`, wołany
  przez `modules/shell/sidebar/TriggersView.js` leniwym `import()`
- `startConsolidationRun(...)` - trigger konsolidacji pamięci; poza czatem woła go profil
  agenta (`modules/agents/profile/profile_memory.js`) leniwym `import()`, żeby nie dokładać
  statycznej krawędzi agents→chat

Mixinów `chat_*` NIE eksportujemy - to wewnętrzna struktura (prototype mixin pattern).
`TriggerPopup` jest wewnętrzną klasą, nie w barrelu (używana tylko przez `chat_ui.js`).
`defaultCompressionPrompt()` NIE jest w barrelu - mieszka w `config/default_prompts.js`,
Settings→Prompt bierze ją wprost stamtąd; lokalne drzwi `chat/compressionPrompt.js` zostają
dla wnętrza modułu (Summarizer, turnOwner). Singleton `StreamingManager` i `RollingWindow`
też nie wychodzą przez barrel - żyją i są używane wewnątrz `chat/`.

---

Edycja wiadomości rejestruje Escape w fazie bubble po nasłuchach podpowiedzi; respektuje `defaultPrevented`, a podpowiedzi zatrzymują propagację do globalnego anulowania edycji. Zachowaj tę kolejność przy zmianie pola.

## Wyzwalacze pola czatu: `/` i `@` to DWA NIEZALEŻNE mechanizmy (2.3.0)

Pole wpisywania miało kiedyś dwa popupy otwierające się razem po `@` (`TriggerPopup` i
`MentionAutocomplete`) - naprawione, dziś każdy znak ma DOKŁADNIE jednego właściciela (wyjątek
`/@` opisany niżej - tam TriggerPopup świadomie oddaje pole, zamiast dwóch popupów naraz):

- **`/`** → `TriggerPopup` (`chat/TriggerPopup.ts`, otwierany z `chat_ui.ts`'s
  `_handleTriggerKeyDown`/`_handleTriggerInput`/`_openTriggerPopup`). Cztery sekcje: Slash-komendy
  (`this.slashCommands`), Skille (`agent.allowed_skills`), Sub-agenty (custom suby usera dla
  aktywnego agenta, `getVisibleSubAgentsForAgent`) i MCP - WYŁĄCZNIE narzędzia serwerów
  ZEWNĘTRZNYCH, JEDEN WPIS PER NARZĘDZIE (nie per serwer - naprawa 2.3.0, patrz niżej).
  Dyskryminator MCP jest `tool.source === 'user'` (kanoniczne pole `ToolDefinition.source`,
  `modules/tools/ToolRegistry.ts` - built-in narzędzia mają `source` puste/`'built-in'`, external
  MCP dostaje `'user'` w `ExternalMcpManager._wrapTool`; ten sam dyskryminator, ten sam wzorzec co
  `modules/tools/ConnectorsBackstageTab.ts`'s `groupBuiltinTools`).
- **`@`** → wyłącznie `MentionAutocomplete` (`modules/ui-components/MentionAutocomplete.ts`) -
  notatki i foldery vaulta, własny nasłuch `input`, tag `@[Nazwa]` wstawiany w tekst pola plus chip
  w pasku CHIPÓW POD polem (`_chipBar`, `chat_ui.ts` ok. 212 - powstaje po wierszu textarea, nie
  jest to popup nad polem). `TriggerPopup` w ogóle nie reaguje na `@` jako WYZWALACZ:
  `_handleTriggerKeyDown` planuje otwarcie tylko dla `e.key === '/'`, a `_handleTriggerInput` zamyka
  popup, jeśli znak na pozycji wyzwalacza przestał być `/`. **`/@`** (user otworzył popup `/`,
  potem wpisał `@` jako pierwszy znak FILTRA - trigger sam zostaje `/`): `_handleTriggerInput`
  zamyka TriggerPopup, gdy filtr zawiera `@`, zamiast filtrować pustką - bez tej bramki oba popupy
  stały otwarte naraz (naprawa 2.3.0, niżej opisana razem z resztą).

- **M3 U18, klawiatura ekranowa:** na `Platform.isMobile` (telefon i tablet)
  `_handleTriggerInput(event)` dodatkowo otwiera `/`, bo Android/Gboard może wysłać
  `keydown` z `key: 'Unidentified'`. Czysty `mobileTriggerPosition` w
  `chat/triggerPopupLifecycle.ts` dopuszcza tylko `insertText` i `insertCompositionText`
  z `data` kończącym się `/`, zwiniętym kursorem tuż za tym znakiem i początkiem pola
  albo białym znakiem przed nim. Wg [Input Events Level 2](https://www.w3.org/TR/input-events-2/#interface-InputEvent)
  oba typy niosą tekst w `data`; kompozycja może zastępować cały ciąg, dlatego nie
  wymagamy `data === '/'` ani `isComposing === false`. Brak metadanych, paste/drop,
  usuwanie, undo/redo i autokorekta nie otwierają popupu. Otwarty popup lub oczekujący
  `_triggerOpenTimer` blokuje drugie otwarcie. Po `input` tekst już istnieje, więc
  otwarcie jest synchroniczne i kończy handler z początkowym pustym filtrem;
  kolejne zdarzenia filtrują/zamykają dotychczasową ścieżką. Desktopowy `keydown`
  i jego timer pozostają bez zmian. Testy: `triggerPopupLifecycle.test.ts`
  (literalne decyzje), `chat_ui.mobile.test.ts` (rzeczywiste nasłuchy renderowanego
  ChatView, popup, filtr, zamknięcie i deduplikacja na trzech platformach).
  To symulowane zdarzenia w AVA, nie pomiar Gboard ani wyboru dotykiem na Androidzie.

- **Składnia markerów wstawianych przez `onSelect`**: `@@skill:nazwa`, `@@tool:nazwa`,
  `@sub-agent:nazwa` (`InlineChipPlugin.ts`'s `makeInlineTriggerMarker`) - `@` w tych markerach
  jest częścią SKŁADNI markera wstawianego do tekstu, nie triggerem otwierającym popup; parser
  markerów (`parseInlineTriggers`) i cała reszta pętli tury czytają je bez zmian. Jedna zmiana
  TREŚCI od 2.3.0: dla sekcji MCP `nazwa` w `@@tool:nazwa` to pełna nazwa narzędzia
  (`<serverId>__<tool>`), nie nazwa serwera (szczegóły w "Naprawy 2.3.0" niżej).

### Naprawy 2.3.0 (recenzja niezależna commitu 1bb2a846)

- **Enter w otwartym popupie `/` nie wysyła już wiadomości.** `input_area` ma DWA nasłuchy
  `keydown` (`_handleTriggerKeyDown` PIERWSZY, `handle_input_keydown` DRUGI - ten wysyła na Enter
  bez Shift). Gdy popup skonsumuje klawisz, `_handleTriggerKeyDown` woła
  `e.stopImmediatePropagation()`, NIE `e.stopPropagation()` - druga zatrzymuje tylko bąbelkowanie
  do przodków, nie inne nasłuchy NA TYM SAMYM elemencie, więc Enter wybierający pozycję w popupie
  (np. slash-komendę) wysyłał od razu wiadomość zamiast tylko wstawić marker. Wzór:
  `modules/ui-components/MentionAutocomplete.ts`'s `_handleKeyDown` (ten sam problem, ta sama
  naprawa, komentarz przy Enter/Tab).
- **Sekcja MCP listuje NARZĘDZIA, nie serwery.** Wybór serwera dawniej wstawiał
  `@@tool:<serverId>` - żadne narzędzie nie nazywa się samą nazwą serwera, więc marker wskazywał
  narzędzie, którego rejestr nie zna, i model dostawał instrukcję wołania czegoś nieistniejącego.
  `buildItems()` (`TriggerPopup.ts`) dziś dodaje jeden wpis PER NARZĘDZIE zewnętrznego serwera:
  `name` = pełna nazwa z rejestru (`<serverId>__<tool>`, ta sama, którą marker `@@tool:<name>`
  niesie do egzekucji), `label` = czytelna część PO `__` (kosmetyka listy), `description` =
  opis narzędzia (dla external tools już niesie prefiks `[serverLabel] ...` z
  `ExternalMcpManager._wrapTool`, więc serwer zostaje widoczny bez dublowania). Okienko plusa
  wstawia ten sam marker z PEŁNĄ nazwą narzędzia, nigdy samą nazwę serwera. Filtr popupu (`_applyFilter`, szuka w
  `name`+`label`) łapie wpisywanie i nazwy serwera (prefiks w `name`), i nazwy narzędzia bez
  dodatkowej zmiany.

---

## Pattern: prototype mixin

ChatView jest **koordynatorem**, ale logika rozsiana jest po submodułach. Łączenie przez:

```js
import * as messages from './chat/chat_messages.js';
import * as streaming from './chat/chat_streaming.js';
// ... pozostałe

Object.assign(ChatView.prototype, messages, streaming, ...);
```

**Typ `this` mixina to `ChatViewLike` (`chat/chatViewShape.ts`), nie sama klasa.**
`ChatViewLike = ChatView & ChatViewMixins` — klasa (pola z konstruktora, deklarowane jako
`declare x: T`, zero emitu) plus wszystko, co dokładają mixiny (metody ośmiu modułów +
pola budowane w `renderView`). Kształt mieszka w OSOBNYM pliku i jest w całości type-only
z dwóch powodów: deklaracja scalona z klasą tej samej nazwy jest błędem lintera
(`@typescript-eslint/no-unsafe-declaration-merging`), a plik importowany wyłącznie przez
`import type` nie wchodzi do bundla. Nowe pole widoku dopisujesz w JEDNYM z dwóch miejsc:
ustawiane w konstruktorze → `declare` w `chat_view.ts`; dokładane przez mixin → `ChatViewMixins`.

Mixin pattern daje: separację konceptualną + zachowanie `this` (każdy submoduł jest
`ChatView`-em) + brak breaking change przy dalszym dzieleniu. Wymaga `this` consistency -
funkcja w submodule nie może być stripowana przez bundler ani zamieniona na arrow function
(gubi `this`).

**Dlaczego tyle logiki jest w czystych plikach obok mixinów, nie w samych mixinach:**
`chat_streaming.ts`, `chat_ui.ts`, `chat_model.ts`, `chat_popovers.ts`, `chat_session.ts` i
`chat_tabs.ts` importują `obsidian` (Notice, MarkdownRenderer, ItemView…), więc AVA (node) nie
potrafi ich zaimportować - test, który mierzy tylko REGEX po źródle, nie odróżnia poprawnej
gałęzi od takiej, która zachowuje napis, ale kasuje skutek. Dlatego decyzja w tym module NIGDY
nie zostaje jako logika wewnątrz mixina wiszącego na `obsidian`: idzie do czystej funkcji obok
(`turnOwner.ts`, `turnAbort.ts`, `queuedMessage.ts`, `subTaskDelivery.ts`, `vaultReadGate.ts`,
`safeErrorText.ts`, `renderThrottle.ts`, `subTaskNotification.ts`,
`memoryCandidates.ts`, `todoPanel.ts`, `StreamingManager.ts`) z testami obu stron każdej
gałęzi, a mixin jest cienkim wołaczem. Strażnik po źródle (regex na plikach z `obsidian`)
zostaje wyłącznie na OKABLOWANIE - kształt użycia (`if (!x.allowed)`, który argument leci
gdzie), nigdy na samą obecność identyfikatora.

---

## Zależności

**Importuje z:**
- `core` (Logger, i18n, sanitizePath, autonomy: `AUTONOMY_MODES`/`DEFAULT_AUTONOMY`/`normalizeAutonomy`, `core/security/messageOrigin`, `maskSensitiveData`, `maskSensitiveDeep`)
- `modules/memory/` (AgentMemory przez agentManager, `streamToComplete`, workflowy) - `RollingWindow` i `Summarizer` są lokalne w chat; ich importy z `modules/agent-loop` (`sanitizeToolTranscript`) idą wprost z domu, nie przez barrel memory
- `modules/agent-loop/` (`runAgentLoop`, `ArrayMessageStore`, `parseToolCalls`, `sanitizeToolTranscript`)
- `modules/tools/` (ToolRegistry - narzędzia dla agenta)
- `modules/models/` (ChatModel, modelResolver, isLocalPlatform)
- `modules/artifacts/` (`artifact_create`/`artifact_read`/`artifact_update`/`artifact_list` + `todo` progress)
- `modules/agents/` (AgentManager dla aktywnego agenta)
- `modules/sub-agents/` (DelegateTool integration)
- `modules/ui-components/` (bloki narzędzi/myślenia/subów + `PluginItemView` - baza `ChatView`)
- `config/default_prompts.js` (`defaultCompressionPrompt()`, przez `chat/compressionPrompt.js`)
- `obsidian` (ItemView, Notice, TFile)

Moduł **nie importuje z `modules/shell/`** - modale sesji (`SaveSessionModal`,
`SessionCloseModal`, `OpenSessionModal`) i trio konsolidacji (`ConsolidationProgressModal`,
`archiveReviewRenders.js`, `consolidationRunState.js`) mieszkają w korzeniu tego modułu,
świadomie nie w barrelu chatu.

`consolidationRunner.js` leży w korzeniu `modules/chat/`, nie w `chat/`, bo
`slash-commands/save_session.js` musi go importować - specyfikator `../chat/...` wyglądałby
dla lintera importów jak deep import w cudzy moduł.

**Importowany przez:** `src/main.js` (rejestracja view: `registerView(VIEW_TYPE_CHAT, ...)`).

---

Archiwizacja nie czyści pola (N-03). Z pola schodzi tylko wpisana komenda, przed startem przepływu; guzik i Anuluj zostawiają szkic, a wiadomość z kolejki wraca przed szkic (`_returnQueuedMessages`).

## Kontrakty i gotchas

### Fallback sekcji "Na teraz" musi być KLUCZEM API, nie nagłówkiem pliku

`SaveSessionModal._normalizeUpdate` domyślał `BrainUpdate.section` na `'## Bieżące'` (nagłówek
`brain.md`), zamiast na klucz API (`'user'`/`'environment'`). To było utwardzenie kontraktu, nie
naprawa żywej utraty danych: jedyny producent `BrainUpdate` to
`SaveSessionWorkflow._parseNaTerazUpdates` (`modules/memory/`), który iteruje literalną tablicę
`['user', 'environment']`, więc `section` zawsze przychodzi jako jeden z tych dwóch kluczy -
stary fallback był w praktyce martwą gałęzią, u userów nic się nie gubiło. Ale gdyby kiedyś
dotarła inna wartość, stary fallback rozjeżdżałby etykietę z zapisem: `_naTerazLabel` i tak
pokazywałby taki wpis jako „Na teraz: User" (fallback = wszystko poza `'environment'`), a zapis
szedłby przez `applyNaTerazOps` (`modules/memory/BrainIndex.ts`), której
`naTerazSectionKey('## Bieżące')` zwraca `null` (nie pasuje do wzorców user/environment) -
`if (!key) continue;` cicho odrzuciłby operację, mimo że etykieta obiecywała zapis pod „User".
Fix: `naTerazUpdate.ts` (`normalizeNaTerazSection`/`naTerazLabel`, pure) jest JEDYNYM miejscem
tej reguły - etykieta i zapis czytają dokładnie tę samą funkcję, więc nie mogą się już rozjechać,
niezależnie od tego, co kiedyś doda kolejny producent; modal jest cienkim wołaczem obu.

### Właściciel tury i okna - stan tury żyje w OBIEKCIE TURY, nigdy w polu widoku

Okno rozmowy (`RollingWindow`) i tura potrafią przeżyć przełączenie zakładki przez usera -
kompresja końca tury, finalizacja strumienia i sprzątanie po Stopie muszą wtedy trafić do
WŁAŚCIWEGO agenta/zakładki, nie do tego, co akurat widać na ekranie.

- **`freezeTurnOwner(view)`** (`chat/turnOwner.ts`, pure, testowalny) czyta widok RAZ,
  synchronicznie, na samym starcie `send_message` (obok `createTurnAbort()`, PRZED
  pierwszym awaitem, również zapisem usunięć i obsługą bezczynności) i oddaje `FrozenTurnOwner`:
  `agentName`, `agent`, `rollingWindow`, `tokenTracker`, `memory` (po nazwie, fail-closed),
  `sessionPath`, `sessionEpoch`, `tab`, `autonomy`, `artifactId`. Początkowa ścieżka i epoka
  pochodzą z pamięci w chwili wysłania. Zapis pytania może utworzyć/naprawić sesję;
  wtedy owner przyjmuje wynik swojego `sessionWriter`, niezależnego od wyboru zakładki.
  Od tej linii `send_message` NIE pyta już
  widoku "kto jest teraz aktywny" - prompt, resolucja skilli z markerów, Oczko, model
  (`get_chat_model({agent})`), autonomia i adres zwrotny delegacji w tle idą z `owner`, nie z
  `getActiveAgent()`.
- `FrozenTurnOwner.sessionEpoch` i `turn.origin.sessionEpoch` są zamrażane synchronicznie
  razem ze ścieżką sesji. `turn.origin` zawiera też `agentName`, `tabKey` i `sessionPath`.
  Gdy plik sesji powstaje po zamrożeniu, czat dołącza epokę tylko po potwierdzeniu zgodnej
  ścieżki w `AgentMemory`; w pozostałych przypadkach zostaje `null`. `turnKind` jest liczony
  raz z `meta.origin`: `human` daje `user`, każda inna wartość daje `machine`, i trafia do
  każdego wywołania `MCPClient` tej tury.
  Pierwszy zapis wiadomości może utworzyć plik po `freezeTurnOwner`. Wtedy czat
  przenosi potwierdzoną parę ścieżki i epoki z pisarza tury na świeżą zakładkę, jeśli jej
  tożsamość nie zmieniła się w czasie przygotowania tury. Gdy `sessionId` jest pusty po
  „Nowa sesja”, przed przypięciem ścieżki dostaje zamrożony `tabKey`, aby `_tabKey` nie
  zmienił się podczas tury i finalizacja nadal rozpoznała aktywną zakładkę.
- **Klucz tożsamości zakładki (`tabKey`) liczy się RAZ**, zaraz po `freezeTurnOwner`, i jedzie
  dalej jako `turn.origin.tabKey` (dla kroków z dostępem do `turn`) albo jako goły string do
  callbacków bez dostępu do `turn` (np. `handle_error`). Przeliczanie klucza PÓŹNIEJ, z żywego
  pola widoku, jest błędem klasy "czyta już nową wartość" - np. akcja `/save session` potrafi
  podmienić `sessionPath` zakładki NA MIEJSCU w trakcie trwania tury.
- **`_agentStates` (stan per zakładka: rolling window, token tracker, autonomia) jest
  kluczowana WYŁĄCZNIE `_tabKey(tab)`, nigdy nazwą agenta.** Dla zakładki odtworzonej z dysku
  `_tabKey` daje ścieżkę sesji, nie nazwę agenta - klucz nazwą agenta zostawiał zakładkę na
  wiecznym "generuję". Formuła `_tabKey` (`sessionId || sessionPath || sessionName ||
  agentName`) ma JEDNO źródło (`chat_tabs.js`, eksportowana) - druga kopia formuły gdziekolwiek
  indziej (popover autonomii, restore wielu zakładek) to zawsze bug w czekaniu.
- **Klucz jest niepowtarzalny: dwie zakładki jednego agenta nigdy nie mają tego samego.** `sessionId` zakładki, która powstaje,
  daje `_freeTabId(wanted)`, a zakładki, która traci rozmowę (archiwum, „Wyrzuć", nowa rozmowa), `_releaseTabKey(tab)`. Kluczem
  jest nazwa agenta (albo ścieżka), a gdy ma go już inna zakładka, ta sama nazwa z losowym dopiskiem. Wspólny klucz mieszał rozmowy:
  jedna dostawała okno, plik i szkic drugiej, a klik w nią nic nie robił. `_releaseTabKey` zdejmuje też stan spod dawnego klucza,
  bo po archiwizacji leży tam zamknięte okno. Dopisek nie trafia na dysk: po restarcie kluczem rozmowy jest jej ścieżka.
  Testy: `chatButtons.flow.test.ts`, nazwy z „jednego agenta" i „tego samego agenta".
- `handleAgentChange(agent)` („Czat" na karcie agenta, profil) nic nie przełącza, gdy na wierzchu stoi już rozmowa tego agenta: sama
  nazwa trafia w jego pierwszą zakładkę.
- **`_streamCtxMap` i `_preparingTurns` są kluczowane zamrożonym kluczem zakładki.** Wpis
  zawiera również obiekt zakładki i uchwyt przerwania. Zakładka przypisana przygotowaniu przez `_initTabs` przechodzi do wpisu strumienia tej samej tury. Zwolnienie ostatniej pracy bez zakładki gasi stan widoku tylko gdy jego aktywne okno i zakładka nie mają innej pracy. `_releaseStreamCtx(tabKey, turnId)`
  sprawdza `turnId` przed usunięciem wpisu, aby spóźniona finalizacja nie usunęła nowszej tury.
  `_isTurnActiveTab` sprawdza żywą turę, obiekt zakładki i tożsamość okna rozmowy.
  Malowanie wymaga tego samego okna, więc `archive_new` oddziela starą turę od nowej rozmowy.
  Stop aktywnej zakładki przerywa wszystkie jej tury i przygotowania według obiektu zakładki,
  także po wymianie okna. Watchdog i zamknięcie zakładki nadal podają jawny klucz tury.
  Stan generowania należy do zakładki i pozostaje prawdziwy, dopóki żyje jej tura lub
  przygotowanie. Zwolnienie ostatniego wpisu zeruje stan pod bieżącym kluczem, a na aktywnej
  zakładce wywołuje `set_generating(false)`. Po naturalnym zakończeniu uruchamia to normalny
  dren kolejki tego okna, niezależnie od `_drainSuppressed`. Stop i watchdog oddają kolejkę do pola
  przed zwolnieniem tury (sekcja "Kolejka wiadomości").
  Rejestr `StreamingManager` używa identyfikatora
  `leafId::tabKey`, więc równoczesne tury jednego agenta mają osobne wpisy.
- `_restoreActiveSession` odtwarza niepuste aktywne sesje `mine`/`unowned` bez znaku zamkniętej zakładki (przy braku id
  wszystkie jak dawniej), także kilka sesji tego samego agenta. Przed wymianą zakładek zatrzymuje tury i przygotowania rozpoczęte podczas restore.
  Każda dostaje własną zakładkę, `RollingWindow`, tracker i stan pod kluczem ścieżki.
  `chat_streaming.sameAgentTabs.test.ts` sprawdza kolejność kończenia, malowanie, Stop,
  zamknięcie zakładki oraz zmianę klucza w trakcie tury.
- **Callbacki OKNA (kompresja end-of-turn, ratunek pamięci) malują UI TYLKO gdy zakładka
  właściciela jest na wierzchu.** Zapis do dysku/pamięci leci bezwarunkowo także dla zakładki w
  tle, ale `messages_container` jest JEDEN na cały widok - malowanie bloku
  "skompresowano" agenta A w rozmowie, którą user czyta u agenta B, byłoby artefaktem cudzej
  tury. `_createRollingWindow` przekazuje do callbacków sprawdzenie tożsamości okna:
  `this.rollingWindow === rollingWindow`. Odrębne okna sesji tego samego agenta nie malują
  sobie nawzajem tych bloków, także po zmianie klucza zakładki.
- **Estymata wejścia tokenów (`lastInputTokens`/`lastInputChars`) żyje w `turn`, nie na
  widoku.** Przy dwóch turach naraz w jednym `ChatView` (patrz "świeża instancja modelu"
  niżej) tura A czytałaby estymatę nadpisaną przez turę B.
- **Decyzja "czy bieżący model jest wizyjny" pyta o WŁAŚCICIELA tury, nie o globalnie
  aktywnego agenta.** `_isCurrentModelVision(agent?, model?)` przyjmuje opcjonalnego agenta i instancję; wybór
  kształtu wyniku mediów (`view_image`, `generate_image`, `_chatExecuteToolCall`) podaje
  `turn.agent` i rzeczywisty `turn.chatModel`, także dla świeżej instancji równoległej tury.
  Synchroniczny getter `ChatModel.models` udostępnia ten sam katalog co adapterowi:
  jawne `multimodal: true/false` wygrywa z nazwą. Nie ma pobierania ani oczekiwania
  na katalog przy sprawdzaniu widzenia. Test integracyjny: `chat/chat_toolMedia.test.ts`. Ostrzeżenia
  przed wysłaniem załączników i obrazów Oczka również podają agenta właściciela oraz
  tę instancję: pojawiają się po doborze modelu, przed żądaniem, dzięki czemu `skipCache`
  nie zmienia decyzji między ostrzeżeniem a serializacją. Test rzeczywistej wysyłki:
  `chat/chat_streaming.vision.test.ts` (załącznik + Oczko, różne katalogi obu instancji).
- **Mid-loop compression ustawia `rollingWindow.sessionPath` tak samo jak end-of-turn** (czyta
  ją `Summarizer` do stopki "pełna rozmowa zapisana w: ...") - obie ścieżki kompresji muszą
  używać zamrożonej ścieżki tury, nie współdzielonego wskaźnika pamięci agenta.
- **Cała wysyłka ma właściciela przed pierwszym awaitem.** `append_message(..., owner?)`
  zapisuje do jego okna i po await nie maluje w innej zakładce. `_preparingTurns` obejmuje
  także zapis usunięć, bezczynność, wzmianki i pytanie: Stop/zamknięcie mogą przerwać tę fazę,
  a kolejne wysłanie z tego okna trafia do kolejki. Przełączenie samo nie przerywa wysyłki.
- ⚠️ **`_switchTab` NIE jest blokowany w trakcie generowania i nie będzie** - user ma prawo
  czytać inną zakładkę, gdy agent pracuje. Bezpieczeństwo stoi na tym, że żywa tura trzyma
  WŁASNE referencje (zamrożone), nie na tym, że nikt nic nie przełączy.
- **`appendToActiveSession(event, owner?)` przy ownerze używa `createSessionWriter`**
  z przechwyconą ścieżką i epoką. Nową tożsamość publikuje tylko do zgodnej zakładki,
  a do wskaźnika pamięci tylko przy niezmienionej rewizji aktywnego okna. Bez ownera
  adresuje pamięć po `event.agentName` - czyli po turze, która
  zdarzenie wyprodukowała, nie po agencie akurat wybranym w UI. Nowe zdarzenie do event-logu
  musi nieść `agentName` jawnie.
- **`handleSaveSession(agentName?, rollingWindow?)`** przyjmuje właściciela i okno tury.
  Kompresja zapisuje awaryjny ogon tylko gdy aktywna ścieżka pamięci nadal jest ścieżką tury;
  zdarzenia tury są wcześniej dopisywane pod zamrożoną ścieżką. Wołania z aktywnej zakładki
  korzystają z domyślnych argumentów.
- Znana granica: awaryjny kontekst kompresji nadal odczytuje aktywną listę todo widoku oraz
  ścieżkę z pamięci agenta. Dla dwóch sesji jednego agenta może opisać niewłaściwą sesję.
  Po zmianie klucza i zakończeniu tury zamknięcie zakładki nie ma też dawnego klucza tury
  do dopasowania subów, które nadal podają go w `origin.tabKey`.
- Gdy właściciel ma `minionEnabled === false`, `modelProvider` wybiera model przez
  `get_chat_model({ agent: ownerAgent })` dla właściciela okna.

### Proweniencja wiadomości: `meta.origin`, nie rola dymka

Wynik biegu z `sessionEpoch` trafia najpierw do zakładki o `tabKey` z tą samą ścieżką i
epoką, potem do dowolnej zakładki z tą samą parą. Bez dopasowania pozostaje w kolejce.
Starsze biegi bez epoki zachowują dotychczasowe dopasowanie.

Rola dymka (`'user'`) nie oznacza, że tekst napisał człowiek - guziki i auto-tury też
wołają `send_message()`. Trzy mechanizmy w turze traktują tekst
jak POLECENIE, nie jak dane, więc muszą wiedzieć, kto go napisał: rejestr adresów URL (bramka
`web_read`), markery inline (`@@skill:` wstrzykuje pełny przepis do promptu systemowego) i
komendy `/`.

- `meta.origin: 'human' | 'machine'` (`core/security/messageOrigin.ts`) jest jedynym źródłem
  prawdy o przywilejach wiadomości. **Brak znacznika = maszyna** (fail-closed) - dotyczy też
  `MouseEvent`, który wpada jako `opts`, gdy `send_message` jest wpięty wprost jako listener
  kliknięcia (`send_button.addEventListener('click', this.send_message.bind(this))` - z `opts`
  czyta się dlatego tylko `injectedText`, jawnie `typeof === 'string'`, i `meta`).
- `'human'` nadają dokładnie DWIE ścieżki: guzik Wyślij i Enter w polu tekstowym (`chat_ui.ts`,
  stała `HUMAN_MESSAGE_META`). Wysyłki z kodu (przywołanie agenta na artefakcie, propozycja
  delegacji, komentarz inline, auto-tura po wyniku suba) niosą `MACHINE_MESSAGE_META` albo
  `machineMeta({...})`, gdy dokładają pola (np. `_subTaskNotification`/`subTaskId`).
- Bramki żyją w jednym miejscu: `modules/chat/chat/messagePrivileges.ts`
  (`parseTriggersIfHuman`, `mayRunSlashCommand`, `registerUrlsIfHuman`).
- **Dwie osie, nie jedna.** To, skąd wysyłka bierze tekst (pole, `injectedText`, wpis `queued`),
  rządzi mechaniką inputu (historia, załączniki, czyszczenie pola, szkic). `origin` mówi "kto
  pisał" i rządzi przywilejami bezpieczeństwa. Ponowienie wiadomości maszynowej idzie
  drogą `queued`, więc `isInjected === false` nie oznacza człowieka.
Komentarz inline składa `buildInlineCommentMessage`. Dopisuje instrukcję odczytu pliku przed edycją w języku instrukcji
(domyślnie po angielsku), a czysty tekst dla dymka zapisuje w `displayText` (osobne od `parentConversationText`, które
zostaje źródłem człowieka dla projekcji rodzica i edycji). Po wczytaniu rozmowy `displayText.ts` odtwarza dymek komentarza
i delegacji z treści modelu, gdy meta nie przeżyła zapisu. `displayText` nie znaczy „ponowienie" - to jawny znacznik
`_regenerate` w meta.

- **Guziki spoza pola idą przez `sendPluginMessage(text, meta)` (`chat_artifacts.ts`)**: przywołanie
  artefaktu z notatki i 🔄, komentarz inline, delegacja. Nie czytają i nie piszą pola, nie zabierają
  załączników ani wzmianek i nie przerywają edycji. Dymek delegacji ma `displayText`
  po polsku (UI `t()`), a tekst dla modelu idzie po angielsku (`tm()`). Tekst wchodzi do kolejki rozmowy z pieczątką
  maszyny i rusza od razu albo po tym, co już czeka. Nie używaj do tego `injectedText`: to droga
  wyników subów, które mają własną kolejkę, więc na zajętej rozmowie i przy archiwizacji przepadają
  po cichu, a o zgodę na chmurę nikogo nie pytają. Testy: `chatButtons.flow.test.ts`.
- **Wpis w kolejce wozi własną pieczątkę, nie dziedziczy `human` z faktu bycia w kolejce.** Tekst maszynowy
  nigdy nie skleja się z ludzkim, idzie osobno w swoim miejscu (sekcja "Kolejka wiadomości").
- **Czego to NIE jest.** `_invocationOrigin` (`MCPClient` -> `DelegateTool`) to adres ZWROTNY
  zlecenia (zakładka + agent, gdzie wrócić z wynikiem suba) - inny wymiar, inny kształt, nie
  łączyć z `meta.origin`.
- `regenerateLastResponse` (ponów odpowiedź) NIE nadaje znacznika od siebie - czyta go z
  ponawianej wiadomości, więc powtórka ma dokładnie te same prawa co oryginał. Wiadomości
  odtwarzane z zapisanej sesji omijają `append_message` i nie zasilają rejestru adresów.
  Komendy `/` z tekstu maszynowego nie działają - żadna ze ścieżek maszynowych ich nie używa.
- **Ponowienie omija pole** (`sendPastInput`, ta sama droga co `sendPluginMessage`): wpis kolejki z tekstem, plikami
  i wzmiankami pytania, który podmienia własne pytanie (`editedMessage`). Pytanie z odpowiedzią stoją w oknie i w pliku,
  dopóki nowe się nie zapisze, więc po porażce nie ma czego cofać, a szkic w polu zostaje nietknięty. Nie wycinaj nic
  z okna przed wysyłką i nie wpisuj pytania do pola. Gdy zanim ruszy, stanęło po nim nowsze pytanie (`lastQuestion`),
  przepada z komunikatem, bo skasowałoby tamto. Przypomnienia pętli (`_nudge`) mają rolę `user`, ale pytaniem nie są.
  Wiadomość maszyny idzie z własnym `content` (np. komentarz z notatki z regułą odczytu pliku), a `displayText` zostaje
  czystym tekstem na ekranie; człowiek wysyła `parentConversationText`, bo załączniki i wzmianki wracają z meta.
  Ponowienie niesie jawny znacznik `_regenerate: true` (nie po obecności innego pola).
- **Tekst pytania składa `_joinTextBlocks`, nigdy surowe `content`**: wiadomość z załącznikiem niesie `ContentBlock[]`
  i wychodziło z niej `[object Object]` (BUG C2). Nie zastępuj tego `RollingWindow._contentToTokenText`, który łączy
  bloki bez separatora. Testy: `chat/regenerateLastResponse.test.ts`, pełna droga w `chatButtons.flow.test.ts`.

### Kolejka wiadomości

`chat/queuedMessage.ts`. To, co user wysłał w trakcie tury, czeka na jej koniec i nie ginie.

- **Kolejka należy do okna rozmowy (`RollingWindow`), nie do widoku ani klucza zakładki.** Klucz zmienia się
  w trakcie tury (nowy plik, archiwizacja), a okno nie. Dwie zakładki mają więc dwie kolejki, a pasek
  (`_showQueuedIndicator`) pokazuje zawsze tę z wierzchu, każdy wpis z krzyżykiem.
- **Wpis niesie swoje załączniki, wzmianki i edycję** od chwili wysłania. Wysyłka z kolejki
  (`send_message({ queued })`) bierze wszystko z wpisu i nie dotyka pola. Komenda załączników nie zabiera.
- **Kolejność wysłania jest kontraktem.** `nextQueuedBatch` skleja kolejne zwykłe wiadomości człowieka w jedną
  (pusta linia między nimi, wszystkie pliki). Osobno, w swoim miejscu, idzie komenda `/`, edycja, tekst
  maszynowy i ponowienie. Wiadomość wysłana wprost, gdy kolejka jest jeszcze niepusta, staje na jej końcu.
- **Wpis schodzi z kolejki dopiero, gdy wysyłka go przejmie** (`dropQueuedMessages` w `send_message` albo we
  wstrzyknięciu). Dren na zajętej rozmowie nie zdejmuje nic, ponowi go najbliższe `set_generating(false)`.
- **W trwającą turę** (`injectQueuedMessages`, między rundami narzędzi) wchodzą paczki z początku kolejki, z plikami
  i wzmiankami, aż do komendy, edycji albo zmiany modelu: te i wszystko po nich czeka na koniec tury.
- **Oddanie do pola** (`returnQueue`): Stop, watchdog, błąd i odmowa modelu, archiwizacja, `/clear`, zamknięcie
  zakładki. **Do pola wraca wyłącznie tekst człowieka (K-02)**, bo z pola wszystko idzie jako `human`. Wiadomość wtyczki
  (artefakt, komentarz inline, delegacja) znika, a `reportUnsent` mówi jednym komunikatem, co kliknąć jeszcze raz.
  Plików ani wzmianek nie niesie, więc w polu nic się przez nią nie zmienia. To samo dotyczy przygotowywanej wysyłki, archiwizacji i strzałki
  w górę. Ponowienie nie wraca do pola wcale: nie wyszło z niego, a pytanie nadal jest w rozmowie. Tekst człowieka wraca w całości przed
  szkic; rozmowa w tle dostaje go przy powrocie. Wiadomość, która sama wraca do pola, najpierw oddaje kolejkę, żeby
  stanąć przed nią.
- Kolejka zakładki w tle czeka na powrót na zakładkę.
- **Zamknięcie panelu czatu i Obsidiana oddaje kolejkę do pola, a pole przeżywa** (`sendDraft.ts`, `watchUnsent` i `unparkAll`;
  zapis: `unsentStore.ts`). Po otwarciu tekst stoi w polu swojej rozmowy jako tekst człowieka, w kolejności: kolejka, szkic. Nic
  nie wysyła się samo. Wpis to tekst, wzmianki i nazwy plików w pamięci lokalnej urządzenia, nigdy w pliku sesji.
  - Zapis: po każdej zmianie pola albo kolejki (z krótkim opóźnieniem) i od razu przy `quit`, `beforeunload`, uśpieniu
    telefonu oraz zamknięciu widoku. Jest synchroniczny, więc w zamykanym oknie też się kończy.
  - Nagłe zabicie na komputerze: przeglądarka odkłada pamięć lokalną na dysk nawet minutę, więc `flushDeviceStorage` prosi Electrona
    o zapis od razu, najwyżej co 1,5 s (`session.flushStorageData`). Bez osobnego pliku: nic nie leży w vaulcie, gicie ani Syncthingu.
    Przy zaniku prądu system mógł jeszcze nie zapisać ostatnich sekund. Telefon nie ma tej funkcji.
  - Pliki przeżywają zamknięcie panelu w pamięci wtyczki. Po restarcie zostają nazwy, a jedno zdanie mówi, co dodać jeszcze raz.
  - Rozmowa bez pliku (świeża albo zarchiwizowana w międzyczasie) oddaje tekst do pustej zakładki tego samego agenta. Zamknięta
    zakładka oddaje go po otwarciu z profilu. Tekst do usuniętego agenta zawsze trafia do aktywnego, a jedno zdanie mówi, czyj był.
  - Wpis należy do widoku, który go prowadzi (`led`). Drugi panel tej samej rozmowy go nie przejmuje i nie kasuje.
    Gdy rozmowa tego widoku znika (zwykła archiwizacja, krzyżyk na pustej), `rememberUnsent` zdejmuje wpis z urządzenia i z pamięci wtyczki.
  - Limity: 100 wpisów, milion znaków razem, 90 dni. Wypadają najstarsze, a przeterminowane kasuje otwarcie czatu.
  - Tekst leży jawnie i zostaje po odinstalowaniu. Nie maskujemy w nim kluczy, bo wróciłby do pola zmieniony; mówi o tym README.
    Ustawienia nie mają miejsca na czyszczenie danych, więc nie ma tam przycisku.
- **Tekst dopisany po komendzie nie ginie.** Komenda bez `takesArgument` (wszystkie poza `/model`) nie wykonuje się wtedy wcale
  i nie wchodzi do kolejki: tekst zostaje w polu, a komunikat mówi dlaczego (`SlashCommandsRegistry.refused`).
- Komenda to jedna linia (`SlashCommandsRegistry.match`). Oddany tekst bywa kilkuakapitowy, a komenda na jego
  początku zabrałaby resztę ze sobą.

Testy: `queuedMessage.test.ts` (reguły), `chatButtons.flow.test.ts` (nazwy od "kolejka:"),
`chat_streaming.sameAgentTabs.test.ts` (dwie zakładki, watchdog, zamknięcie),
`unsentStore.test.ts` (limity, uszkodzone wpisy), `flushDeviceStorage.test.ts` (nagłe zabicie, odstęp).

### Stop i przerwanie tury

Uchwyt przerwania (`createTurnAbort()`, `chat/turnAbort.ts` - zatrzask: raz podniesiona flaga
nie gaśnie, `abort()` idempotentne) leży w DWÓCH miejscach naraz, ten sam obiekt: w `turn.abort`
(czyta go pętla i watchdog ciszy) oraz we wpisie `_streamCtxMap` (sięga po niego
`stop_generation(tabKey)` i zamknięcie widoku). Pętla dostaje `shouldAbort: () =>
turn.abort.isAborted()`.

- Uchwyt powstaje razem z zapaleniem guzika Stop (`set_generating(true)`), nie dopiero przy
  rejestracji wpisu w `_streamCtxMap` - budowa promptu z pamięcią potrafi trwać sekundy. Na ten
  czas uchwyt i obiekt zakładki leżą w `_preparingTurns` pod zamrożonym `tabKey`; wpis znika
  przy rejestracji ctx. Zamknięcie zakładki przerywa przygotowanie i czyści jej stan generowania,
  także dla ostatniej zakładki, zachowując kolejkę należącą do innej zakładki.
  Dla dostawy wyniku lub pytania suba uchwyt i właściciel powstają przed wysyłką i są
  rejestrowane jako przygotowanie, aby zamknięcie mogło przerwać także ten etap.
- **Przerwana odpowiedź nie ma wiadomości agenta, tylko kafelek**, więc jej guziki stoją pod nim (`renderPartialAnswer`), na żywo i z
  historii. Kopiuje się sam tekst agenta (`readPartialReceipt`), a gdy go nie ma, odpowiedzi narzędzi. Ponowienie jest tylko przy ostatniej
  odpowiedzi i nie tam, gdzie tura domyka się jeszcze zwykłą wiadomością. Nowe pytanie zdejmuje ponowienie ze starszych.
- **`stop_generation` przyjmuje opcjonalny klucz zakładki jako string.** Bez argumentu lub
  przy argumencie innym niż string wybiera turę aktywnej zakładki, szukając najpierw jej
  obiektu w mapach. Pozwala to zatrzymać właściwą turę po zmianie klucza zakładki. Guzik
  wywołuje `() => this.stop_generation()`; watchdog i zamknięcie zakładki podają klucz tury.
- **`stop_all_turns(reason)`** zatrzymuje KAŻDĄ turę z obu map (kopia kluczy przed
  iteracją, bo `stop_generation` kasuje wpisy w trakcie), oddaje kolejki wszystkich okien do ich pól i prosi
  `stopSubTasksForOwners` o zatrzymanie poddrzew subów z zakładek tego widoku.
  Dodatkowo `closeQueuedForOwners` zamyka ich wątki `queued`. Właściciele, w tym zakładki
  z samą kolejką, są zbierani przed czyszczeniem stanów. Dopasowanie używa `origin.tabKey`,
  a `origin.agentName` tylko przy braku `tabKey`. Dla reason `stop` zamknięcie ma nadawcę
  `user`; zamknięcie widoku i pozostałe powody używają `system`. Biegi bez `origin`, zlecone
  spoza czatu, zostają nietknięte. `onClose` woła to PRZED rozbrojeniem watchdogów.
  Zamknięcie JEDNEJ zakładki (`_closeActiveTab`) zamyka jej queued z nadawcą `system`
  przed usunięciem tożsamości zakładki, także gdy nie ma tury w locie. Rzeczywisty przycisk Stop
  woła `stop_generation` i zatrzymuje aktywne poddrzewa oraz queued rozmowy z nadawcą `user`. Watchdog nie
  zamyka kolejek innych tur.
- **Bramka "po Stopie/watchdogu nie startujemy tury sami"** żyje jako `_drainSuppressed` -
  podnosi ją Stop i watchdog ciszy, gasi start następnej tury. Blokuje dostawcę wyniku suba
  (`_deliverSubTaskResult`) oraz planowanie drenu wyników subów przy pustej kolejce wiadomości.
  Dren wiadomości nie sprawdza tej flagi; Stop i watchdog oddają kolejkę przed zwolnieniem tury. Sam fakt, że coś zostało
  zaplanowane (timer, callback), nie jest zgodą na wykonanie - trzeba sprawdzić też, czy adresat
  to nadal ta sama zakładka/tura (okno rozmowy, `turnId`).
- **`_resetPaintTargets()` jest jedynym miejscem prawdy o wskaźnikach malowania**
  (`current_message_container`/`bubble`/`text`/`_lastPaintedContent`) - wołają go
  `handle_error`, `_finalizeTurn`, `stop_generation` i `_chatBeforeContinue`. Bez zerowania po
  błędzie kolejna odpowiedź malowałaby się do dymka poprzedniej wiadomości. Działa WYŁĄCZNIE na
  ścieżce aktywnej zakładki - pola są per-WIDOK, nie per-zakładka, więc zerowanie z tury
  kończącej się w tle wyrwałoby dymek żywej turze na wierzchu (świadomie nie zrobione dla
  gałęzi tła).

### Malowanie strumienia jest za throttlem

`handle_chunk` NIE maluje bezpośrednio - zgłasza klatkę `{text, reasoning}` do
`chat/renderThrottle.ts`, a ten woła `_paintStreamFrame` najwyżej raz na ~80 ms, zawsze
OSTATNIĄ treścią. Powód: callback `chunk` adaptera niesie treść ZAKUMULOWANĄ i leci raz na
ramkę SSE, więc malowanie per chunk jest kosztem kwadratowym względem długości odpowiedzi, a
chunki z samą deltą `tool_calls` bywają identyczne bajt-w-bajt (renderowanie ich ponownie to
czysta strata).

Przy wyłączonym „Pokaż myślenie AI" kawałek z samym myśleniem kończy się na wejściu: to tylko znak życia dla strażnika ciszy
(OpenAI przysyła streszczenie zawsze), więc wskaźnik pisania zostaje, a pusty dymek nie powstaje. `render_messages` pyta o to samo
ustawienie. Test: `chat/chat_streaming.hiddenThinking.test.ts`.

- **Każde nowe wyjście z tury musi domknąć klatkę**: `flush()` PRZED zerowaniem celów malowania
  (tak robią `_finalizeTurn`, `stop_generation`, `_chatBeforeContinue` - inaczej ginie ogon
  odpowiedzi), albo świadomy `reset()`/`cancel()`, gdy dymek jest i tak nadpisywany (ścieżka
  błędu).
- **Nie wołaj `MarkdownRenderer` z `handle_chunk`** - to złamie throttling.
- Malowanie zostaje SYNCHRONICZNE (żaden async render) - throttle capuje częstotliwość, nie
  kolejność.
- **Klatka należy do ZAKŁADKI, nie do widoku.** Timer uzbrojony tuż przed przełączeniem
  zakładki wystrzeliłby PO przerysowaniu listy i PO przywróceniu pozycji scrolla - tekst
  poszedłby w wypięte węzły starej zakładki, a scroll przewinąłby nową. `_switchTab` rozbraja
  throttle na wejściu, a `_paintStreamFrame` dodatkowo pyta `shouldPaintFrame(frame, aktywna
  zakładka)` - klatka wozi `owner` (nazwę agenta tury). Nowa ścieżka, która przerysowuje listę
  wiadomości, musi rozbroić throttle.
- **Łączniki (`_drawConnectorLines`) rysują się raz na klatkę, nie na każde wywołanie.**
  `scrollToBottom(smooth, {drawConnectors: false})` to tryb "tylko przewiń" (używa go
  malowanie strumienia - rosnący tekst ostatniej wiadomości nie przesuwa kryształu ani wierszy
  akcji); reszta wołaczy dostaje `_scheduleConnectorRedraw()` (rAF, fallback `setTimeout`).
  Funkcja skanuje CAŁĄ listę wiadomości i przeplata `getBoundingClientRect` z wstawianiem
  węzłów - nie wołaj jej w pętli.
- **Licznik tokenów okna liczy PRZYROSTOWO.** `RollingWindow` trzyma statystyki tekstu
  (długość + liczba znaków spoza ASCII) per wiadomość (`_messageStats`, WeakMap) i dla promptu
  (`_promptStats`), a tokeny składa `countTokensFromStats` z `core`. Dokładasz pole wiadomości,
  które jedzie do modelu? Dopisz je do `_messageStats` i do odcisków ważności - inaczej okno
  przestanie je widzieć. Ważność liczy TOŻSAMOŚĆ pól + długość tablic (Oczko dokłada blok
  obrazu przez `push` w miejscu).
- **Obrazy w oknie liczone są z SUFITEM, nie proporcją do długości base64.**
  `estimateImageTokens(url)` = `min(ceil(url.length/4/1.2), 1600)` - realny koszt wizji u
  providerów to ~85-1600 tokenów/obraz. `_contentToTokenText` NIE wkłada base64 obrazu do
  wspólnego stringa liczonego przez `getTokenCount` (tylko tekst); `_contentImageTokens`
  liczy sumę sufitów per obraz osobno. Bez tego pojedynczy duży obraz w wyniku narzędzia potrafi
  wybić estymatę tokenów o rzędy wielkości ponad realny koszt, wywalając hard limit okna w
  jednym wywołaniu i wywalając całą grupę wiadomości z okna, zanim model ją zobaczy.
  Trim/przycinanie treści (`_contentSize`) liczy REALNY rozmiar treści (string -> `.length`,
  tablica z obrazem -> suma długości tekstu + długość `image_url.url`), nie liczbę bloków
  tablicy - `content.length` na tablicy `[{type:'text'},{type:'image_url'}]` to zawsze 2,
  niezależnie od rozmiaru obrazu, więc taka wiadomość jest strukturalnie nietrimowalna, jeśli
  liczy się `.length` wprost.
- `renderUntrustedMarkdown` blokuje zdalne zasoby w tekście przed renderem odpowiedzi w strumieniu, renderem końcowym i renderem historii. Strumień współdzieli element wiadomości ze stanem zgody, a odtworzenie rozmowy tworzy nowe elementy z zablokowanymi obrazami.

### Watchdog ciszy modelu i timeout per-call

`StreamWatchdog` (`core/utils/StreamWatchdog.ts` - pure, node-testowalny; mieszka w `core/`, nie
w `chat/`, bo potrzebuje go też `modules/memory/streamHelper.js`, a memory nie może importować z
chat) przerywa turę, gdy model milczy zbyt długo - zarówno brak pierwszego chunka, jak i stall
mid-stream.

- Timer zbroi się na `onGateAdmitted` (wejście requestu na slot bramki platformy lokalnej), nie
  na starcie iteracji - inaczej czas spędzony w kolejce bramki liczyłby się jako cisza modelu.
  Chmura emituje ten sygnał natychmiast (zero zmian tam); na platformie lokalnej faza kolejki
  nie jest liczona. Resetowany każdym chunkiem, rozbrajany gdy model skończy mówić.
- Limit: `chat_stream_stall_timeout_ms` (`config/limits.ts`, default 120 s, 0 = wyłączony,
  sufit 600 s), nadpisywalny w Settings → Limity. Platforma bez prawdziwego streamingu
  (odpowiedź w jednym kawałku po pełnym `complete()`) jest wyłączona z watchdoga - cisza
  mid-flight jest tam normalna.
- Pas ostateczny na klasę "sygnał nigdy nie przyszedł" (np. request utknął przed samą bramką) to
  osobny `chat_model_call_timeout_ms` (default 600 s, 0 = off) - budzik per-call z JEDNYM
  przezbrojeniem na admisji.
- `_onStreamStall(turn, silentMs)` przerywa turę TĄ SAMĄ ścieżką co ręczny Stop: aktywna
  zakładka -> `stop_generation(tabKey)` + komunikat w czacie; zakładka w tle -> cleanup stanu
  jak `handle_error`. Wyrejestrowuje stream ze `StreamingManager` (wiszący XHR po abort nie
  rozstrzyga promisy pętli, więc `finally` w `send_message` mógłby nigdy nie ruszyć bez tego).
- **Watchdog celuje w turę przez zamrożony `tabKey` i `turnId`.** Sprawdza tożsamość wpisu
  przed sprzątaniem, więc spóźniony watchdog nie zatrzymuje nowszej tury. `handleNewSession`
  zatrzymuje trwającą turę na wejściu, żeby nie zostawić jej z uzbrojonym watchdogiem.
- Czas pracy narzędzi się NIE liczy do watchdoga streamu - to osobna warstwa timeoutów w
  `modules/tools/`.
- Zero wycieków timera: disarm w `finally` pętli + w `stop_generation` + `chat_view.onClose`
  (który NAJPIERW zatrzymuje tury przez `stop_all_turns`, a DOPIERO POTEM rozbraja resztki
  timerów - odwrotna kolejność zdejmowałaby strażnika turze, której nikt jeszcze nie zatrzymał).

### Backstop pętli narzędzi

Limit rund narzędzi w turze czatu = `chat_max_iterations` (`config/limits.ts`, default 8),
nadpisywalny w Settings → Limity. Gdy licznik osiągnie limit, pętla wysyła ostatnie zapytanie
BEZ narzędzi (`tools: undefined`) - model nie ma jak wywołać narzędzia, więc musi odpowiedzieć
tekstem i tura kończy się czysto (backstop jest twardy, nie tylko tekstową sugestią "przestań
wołać narzędzia").

Przypomnienie o delegacji jest wiadomością user dodawaną najwyżej raz na turę: od drugiej
iteracji, jeśli agent ma dostępne delegaty i jeszcze żadnego nie użył. Rola wiadomości pozostaje
`user`.

Mechanika iteracji, backstop, sanityzacja transkryptu i obcinanie wyników narzędzi żyją w
`modules/agent-loop` (`runAgentLoop`) - `chat_streaming.ts` jest TWARZĄ tury: przygotowanie
(`send_message`), rendering (`handle_chunk`), placeholdery/UI narzędzi (hooki) i finalizacja
(`_finalizeTurn`). Hooki pętli (`_chatResolveTools`, `_chatOnIterationStart`,
`_chatExecuteToolCall`, `_chatOnIterationStart`, `_chatOnToolCallsParsed`, `_chatOnToolResults`,
`_chatOnUsage`, `_chatOnBackstop`, `_chatBeforeContinue`, `_finalizeTurn`) są punktami
zaczepienia w tej pętli. `RollingWindowMessageStore.ts` adaptuje kontrakt `MessageStore`
(agent-loop) na `RollingWindow` - kierunek zależności chat -> agent-loop.

### Oś autonomii per zakładka

`ChatView.currentAutonomy` (`yolo`/`edge`/`all`, default `edge`) jest trzymana per zakładka
(obok rolling window/token trackera), zwierciadło w `plugin.currentAutonomy` służy dziedziczeniu
przez suby. **Autonomia to polityka UI "czy pytać", nie własność agenta** - nie ma per-agent
override. Zmiana autonomii NIE wstrzykuje wiadomości do rozmowy - model o niej nie wie.
Przekazanie: `turn.autonomy` -> `_chatExecuteToolCall` -> `mcpClient.executeToolCall(toolCall,
agent, {autonomy, resultBudgetChars, shouldAbort})`; cap wybiera `runAgentLoop` z oryginalnej
nazwy narzędzia. `MCPClient` udostępnia built-inom czwarty argument `BuiltinToolExecutionContext`
z `effectiveResultBudgetChars`, `serializeFinalResult`, `authorizeFileRead` i predykatem Stopu.
`_chatExecuteToolCall` zachowuje surowy token budżetowy `B` bez JSON-owego cytowania. Suby
dziedziczą kontekst przez `SubAgentRunner._executeTool`. Narzędzia dostępne
agentowi zależą wyłącznie od whitelisty serwerów agenta (`filterByAgent`), nie od trybu.
Przy stronicowanym `read` `RollingWindow` zachowuje w skracanym wyniku
`scope`, `path`, `source_version`, `source_length`, `offset`,
`effective_limit`, `next_offset`, `has_more` i `truncated`. Dotyczy
skracania zwykłego, agresywnego i ponownego agresywnego, aby następna
iteracja mogła wznowić odczyt. Marker w samej treści pliku nie jest
interpretowany jako metadane kontynuacji. Przy długiej ścieżce kompresja
pomija podgląd treści, gdy dołożenie go powiększyłoby już ograniczoną
zwrotkę; sam marker kontynuacji pozostaje.

### Uprawnienia w czacie (okienko zgód)

Definicja wierszy i jedyna droga zapisu: `chat/consentOptions.ts`.

Cztery wiersze popovera ("Odczyt notatek" / "Modyfikacja notatek" / "Tworzenie plików" /
"Usuwanie plików") piszą do `agent.disabled_tools` (helpery `isPermissionSwitchOn` /
`applyPermissionSwitch` z barrela `modules/agents`) - to jest oś realnie egzekwowana przy
wywołaniu narzędzia (`ToolRegistry.checkToolAxis` w `MCPClient`). Wiersze "Pamięć" i "Miejsce
pracy" (`guidance_mode`) zostają na `default_permissions` - to jedyne dwa pola tej rodziny,
które są realnie czytane. Zapis idzie przez `agentManager.updateAgent` (nie przez
`loader.saveAgent` wprost) - inaczej zmiana ląduje w pliku YAML, który loader odrzuca, i znika
po restarcie Obsidiana.

### Bramka `vault.read` dla Oczka i @-wzmianek

Oczko (aktywna notatka wciągana do promptu) i @-wzmianki wciągają pliki vaulta do promptu bez
wywołania narzędzia `read` - `chat_model.ts` buduje jeden predykat
(`evaluateVaultRead`/`createVaultReadPredicate`, `chat/vaultReadGate.ts`, pure) wołający
`permissionSystem.checkPermission(agent, 'vault.read', path)` (agent = właściciel tury) i podaje
go zarówno producentowi Oczka jako `canReadImage`, jak i sprawdzaniu wzmianek. Agenta rozwiązuje
się dopiero PO sprawdzeniu, że bramka w ogóle stoi. Cały `permissionSystem` jest przekazywany
jako obiekt (nie sama metoda) - `checkPermission` jest wołane NA NIM.

Sam otwarty plik ma w `send_message` osobne sprawdzenie (`mayShowOpenFile` w `chat_streaming.ts`), tylko
strefy No-Go: `AccessGuard.isNoGoFor(agent, path)` (ta sama reguła i ten sam wyjątek `admin_access`, z
których korzysta `PermissionSystem`). Plik ze strefy nie zostawia w zapytaniu nawet nazwy. To NIE jest
pełna bramka `read`: whitelista `focusFolders`, pliki chronione, wyłączone czytanie i `sanitizePath`
(odrzuca np. `Con.md` czy mieszane alfabety) otwartego pliku nie dotyczą, bo user otworzył go sam. Bez
ścieżki nic nie idzie. Przełącznik Oczka w pasku pokazuje tylko ustawienie, nie to, czy bieżący plik
poszedł. Test: `chat/chat_streaming.oczkoNoGo.test.ts`.

### Bezpieczny tekst błędu w oknie czatu

M2 D1: `safeErrorText` rozpoznaje publiczny `StateCorruptionError` z memory i wybiera
stały komunikat PL/EN z nazwą katalogu agenta, bez JSON-a, przyczyny adaptera ani ścieżek.
Istniejące `send_message` i `handle_error` używają tego samego mappera; reszta błędów,
maskowanie i limit pozostają bez zmian. Nie pomijamy zapisu `.state.json`: nieudane
przyjęcie nadal oddaje szkic i zatrzymuje model. Testy D1 w `chat/chat_streaming.sendTab.test.ts`
uruchamiają produkcyjny klik Wyślij przez AgentMemory/StateManager do kafelka (PL/EN,
brak naprawy i awaria kopii) oraz udaną turę po naprawie, ze świeżym odczytem sesji.

`handle_error` NIE wstawia `error.message` wprost do DOM-u ani nie loguje surowego obiektu -
ścieżka sieciowego padu strumienia bywa `JSON.stringify` całego zdarzenia streamera, co
potrafi nieść nagłówki żądania (w tym klucz API). `chat/safeErrorText.ts` (pure):
`safeErrorText(error, {limit})` = normalizacja (Error / string / obiekt bez `message` /
obiekt cykliczny, nigdy nie rzuca) -> `maskSensitiveData` (`core/index.js`) -> sufit
(`CHAT_ERROR_TEXT_LIMIT`, dalej `…`). Trzy zlewy w `chat_streaming.ts`: dymek błędu (obie
gałęzie), `log.error` w `handle_error` i w `catch` `send_message`. Do logu idzie tekst, nie
obiekt - świadoma cena maskowania. To jest ZLEW, nie źródło - normalizacja błędu po stronie
modelu (`modules/models/`) jest osobną warstwą; obrona w głąb działa nawet gdy źródło znów
wpuści nagłówek. Nie objęte: teksty błędów narzędzi/subów w blokach wyniku
(`_chatOnToolResults`) - inny zlew, inna warstwa.

### Lista narzędzi czyta rejestr, nie mapę ikon historii

Okienko plusa pokazuje narzędzia przez `toolGroups.ts`, czyli `filterByAgent`: tylko to, co agent naprawdę ma.
`TOOL_INFO` (`modules/ui-components/ToolCallDisplay.ts`) daje wyłącznie ikonę: to katalog dla renderu starej
historii i celowo zna narzędzia, których już nie ma. Ten sam wzór co w `modules/tools/ConnectorsBackstageTab.ts`.

### Konsolidacja pamięci: jedna droga triggera

`startConsolidationRun({plugin, app, agentMemory, agent, model, settings, source, include})` (
`consolidationRunner.ts`) jest jedyną drogą uruchomienia konsolidacji - klej między silnikiem
(`modules/memory`, `runWithRun`/`applyStepDecision`) i widokami (modal, pasek statusu, notice).
Rejestruje przebieg w `memoryOpsCenter`, otwiera modal leniwym `import()` (statyczny import
ciągnąłby `obsidian` do kontrolera, który musi być testowalny node'em -
`consolidationRunner.test.ts` jest w całości `test.serial`, bo centrum operacji to singleton
modułowy). `registerConsolidationModalOpener(app)` jest idempotentne dla tej samej instancji
`app` - inna instancja (dev-reload) odpina starą subskrypcję i zakłada świeżą. Próg dedupu i
`batchSize` liczą się PRZEZ `resolveConsolidationThresholds(state, settings)` (`modules/memory`,
przez barrel) - jedno liczydło zamiast osobnej formuły ad hoc w tym pliku.

- `source: 'auto' | 'manual'` (default `'manual'`) rozróżnia trigger progowy
  (`/save session` i idle-scheduler -> `'auto'`) od guzika w profilu agenta (-> `'manual'`).
  Przy PUSTYM planie `manual` mówi userowi "nie ma czego konsolidować"; `auto` milczy (tylko
  log) - licznik sesji-do-konsolidacji zeruje dopiero realny zapis paczki L1, więc przy mniej
  niż `batchSize` niepokrytych sesji próg jest przebijany przy każdym kolejnym zapisie sesji, a
  głośny notice po każdym `/save session` byłby spamem.
  Guzik "Podsumuj rozmowy" w profilu agenta jest jedynym pozostałym wejściem manualnym -
  drugi, dublujący guzik został wycięty.
- **`include?: {sessions, dedup}` (auto-konsolidacja opcjonalna, 2.2.9)** - które gałęzie planu
  budować, przekazane 1:1 do `buildConsolidationPlan(counts, {include})`
  (`modules/memory/ConsolidationRun.ts`, typ `BuildPlanInclude` = alias `AutoConsolidationInclude`
  z `consolidationStatus.ts`, jeden kształt). Brak (guzik ręczny, `source:'manual'`) = pełny plan,
  zachowanie sprzed tej opcji. `/save session` (`save_session.ts`) podaje
  `include: result.consolidationInclude` - policzone przez `SaveSessionWorkflow.applyDecision`
  → `planAutoConsolidation` (`modules/memory/consolidationStatus.ts`) z DWÓCH wyłączników usera
  w Ustawieniach, oba domyślnie WYŁĄCZONE. `include:{sessions:false, dedup:false}` (domyślna
  instalacja) daje ZAWSZE pusty plan, niezależnie od liczników - `startConsolidationRun` milczy
  jak przy każdym innym pustym planie (`source:'auto'`).
  ⚠️ **Gałąź wchodzi do `include` TYLKO gdy jest i włączona, i „due"** (DECYZJA recenzji
  niezależnej 2026-09-22 - `planAutoConsolidation` w `modules/memory/CLAUDE.md`, sekcja
  „Auto-konsolidacja opcjonalna"): wcześniejsza wersja wpuszczała gałąź do `include` na samej
  polityce, więc odrzucona propozycja L1 (licznik wyzerowany) wracała do planu, gdy tylko próg
  DRUGIEJ gałęzi (brain) się przebił - łamiąc obietnicę „odrzucona propozycja nie wraca".
  **Obrona w głąb**: `source:'auto'` bez jawnego `include` (wołacz zapomniał go przekazać) każe
  `startConsolidationRun` policzyć politykę SAM przez `planAutoConsolidation` - ten sam wynik co
  `SaveSessionWorkflow`, zamiast cicho spaść na pełny plan.
- Plan liczy `archiveCount` z `listUncoveredArchiveSessions()` (sesje BEZ stempla
  `covered_by_l1`) - tym samym źródłem, z którego generator bierze materiał, więc plan nie
  obiecuje paczek, które generator potem odrzuci jako "za mało sesji".
- Koszt (`usage` strzału propozycji, `null` na ścieżce regexowego fallbacku) idzie do `CostLog`
  (`role: 'save-session'` dla `/save session`, `role: 'memory-consolidation'` dla przebiegu) -
  zaraz po udanej analizie, niezależnie od tego, czy user zaakceptuje notatki.
- Model na abonamencie (`accountCost.ts`, `isOnAccount`) nazywa się jak płatny z API, więc każde
  z trzech wołań `CostLog.append` podaje mu `cost_usd: 0`, a linia kosztu konsolidacji pokazuje same tokeny.
- "Anuluj" w fazie propozycji realnie anuluje: decyzja usera ściga się ze strzałem do modelu
  (`Promise.race`), przegrany strzał dostaje `AbortController.abort()`.
- **Awaria modelu jest powiedziana, zanim rozmowa trafi do archiwum.** Zwis, przerwanie, błąd dostawcy i
  nieczytelna odpowiedź (`SaveSessionPrep.modelError`) zatrzymują okno na wyborze: "Ponów analizę", "Dalej bez
  notatek" (`prepareProposals({ skipModel: true })`, bez drugiego pytania modelu) albo "Anuluj". Okno pokazuje
  kategorię błędu bez surowej przyczyny; szczegóły są w logu.
- **"Brak nowych notatek" wolno pokazać tylko, gdy tak odpowiedział model** (`llmDriven`). W pozostałych
  przypadkach (pominięcie, brak modelu, odmowa zgody na chmurę) `modelSilent` mówi, że rozmowy nikt nie analizował.
- **Wyciszenie po jawnej decyzji usera „nie teraz" dla całego kroku** (auto-konsolidacja
  opcjonalna) - `RunController.skip(stepId)` (guzik „Pomiń") i `RunController.onModalClosed()`
  (krok L1 wciąż `awaiting_review`, gdy user zamyka okno przebiegu bez decyzji) wołają
  `ArchiveWorkflow.onStepRejected(kind, run?)` - ta sama funkcja, którą woła
  `ArchiveWorkflow.applyStepDecision` przy `decision.accepted === false` z modalu review. L1 →
  zeruje `archived_since_last_consolidation` i znaczy `run.meta.consolidationSilenced = true`
  (propozycja nie wraca przy KOLEJNYM zapisie sesji); DEDUP → podbija limit notatek `brain/` PO
  PROGU EFEKTYWNYM (nie po gołym `state.brain_notes_limit` - patrz `modules/memory/CLAUDE.md`,
  `_autoBumpBrainNoteLimit`). `ConsolidationProgressModal.onClose()` woła
  `controller.onModalClosed?.()` fire-and-forget, best-effort, PO `_releaseIfStuck()` - patrz
  `modules/memory/CLAUDE.md`, sekcja „Auto-konsolidacja opcjonalna", po pełne uzasadnienie.
  Test okablowania: `ConsolidationProgressModal.test.ts`.
  - ⚠️ **Podwójny reset (naprawiony).** `run.meta.consolidationSilenced` zapobiega temu, żeby
    zaakceptowanie TEJ SAMEJ paczki L1 PO wyciszeniu (user wraca do żywego przebiegu i mimo
    wszystko klika "Zaakceptuj") zerowało licznik DRUGI RAZ - inaczej sesje zarchiwizowane W
    MIĘDZYCZASIE (spoza tej paczki) by przepadały.
  - ⚠️ **Okno zamknięte W TRAKCIE generowania L1 (nie po fakcie), nie wyciszało NICZEGO.**
    `RunController._windowClosed` pamięta zamknięcie nawet gdy żaden L1 nie jest jeszcze
    `awaiting_review` - `advance()` (ogon KAŻDEJ mutacji: `generate`/`retry`/`applyDecision`/
    `skip`) sprawdza flagę ponownie i wycisza, gdy L1 NAPRAWDĘ dojdzie do `awaiting_review`.
    `RunController.onModalOpened()` (wołane z `ConsolidationProgressModal.onOpen()`) rozbraja
    flagę - user, który wrócił i PATRZY na okno, ma normalną szansę zdecydować.

### Dostarczenie wyniku sub-agenta zleconego w tle

`delegate` domyślnie nie blokuje tury - model dostaje pokwitowanie `{started, task_id}`, a bieg
suba kończy się długo po zamknięciu tury. Czat jest nadawcą adresu zwrotnego i odbiorcą wyniku.

- **Origin liczony RAZ na turę**, przed pętlą (`turn.origin = {agentName, sessionPath,
  tabKey}`), podawany do KAŻDEGO wywołania narzędzia w tej turze - nie per tool call, bo user
  może przełączyć zakładkę w trakcie, a wynik ma wrócić tam, skąd wyszło zlecenie. `tabKey`
  liczy `chat_tabs._tabKey` - ta sama tożsamość, której używa `_switchTab`.
- **Pokwitowanie ma własny render.** `_chatOnToolResults` ma gałąź `result.started === true`
  PRZED gałęzią `success`: pulsujący blok sub-agenta, lista wystartowanych zadań, licznik
  `queued`, nota "wynik wróci powiadomieniem" - bez tej gałęzi user dostawałby pustą ramkę z
  zielonym "gotowe" (zwrotka z tła nie niesie `result`/`tools_used`/`duration_ms`).
  Token tracker pomija pokwitowanie - prawdziwe zużycie przychodzi dopiero z wynikiem.
- **Czat jest dostawcą wyników** dla `plugin.subTaskNotifier`. `ChatView.onOpen` wpina dostawcę
  PO `initSessionManager()` (dopiero wtedy stoją zakładki, do których dopasowuje się origin) i
  odpala od razu `drain()` (wyniki, które skończyły się przy zamkniętym czacie, wjeżdżają na
  wejściu); `onClose` odpina dostawcę.
- **Auto-tura tylko na aktywnej i bezczynnej zakładce, pod sufitem łańcucha.**
  Dostawca sprawdza, czy zakładka nie jest zamykana. `evaluateSubTaskDelivery`
  (`chat/subTaskDelivery.ts`, pure) sprawdza w kolejności: zakładka adresata istnieje,
  jest aktywna, jest bezczynna (nie trwa tura), bramka "po Stopie/watchdogu
  nie startujemy sami" (`_drainSuppressed`) jest wyłączona, i łańcuch kolejnych auto-tur po
  subach dla tego agenta nie osiągnął sufitu (`max_consecutive_auto_turns`, `config/limits.ts`).
  Każdy warunek niespełniony = `false`, wynik zostaje w kolejce notifiera i wraca przy
  najbliższym `drain()` (koniec tury / przełączenie zakładki / otwarcie czatu). Zakładkę
  wskazuje pure `matchTabForOrigin`: najpierw dokładny `tabKey`, potem zakładka z tą samą
  `sessionPath`. Fallback do pierwszej zakładki agenta działa tylko bez `origin.sessionPath`;
  jeśli zlecenie ma ścieżkę sesji i tej sesji nie ma w zakładkach, funkcja zwraca `null`,
  a wynik zostaje w kolejce.
- **Kolejka i przyjęty wynik.** W `set_generating(false)` najpierw leci istniejąca kolejka
  wiadomości usera, a dren wyniku suba odpala się TYLKO, gdy kolejki nie było. Po Stopie/
  watchdogu drenu nie ma - wynik czeka do końca następnej tury albo do przełączenia zakładki.
  Wynik już przyjęty do dostawy ma pierwszeństwo przed zwykłą wiadomością wysłaną w oknie
  jego rezerwacji: wiadomość tej zakładki trafia do kolejki, inne zakładki nie są blokowane.
- **Wynik biegu zatrzymanego przez użytkownika** pozostaje w notifierze i trafia do pierwszej
  późniejszej tury użytkownika, która zastanie go gotowym, bez osobnej auto-tury. Dopasowanie
  zachowuje adres sesji i epokę; wynik jest dołączany przed pierwszym zapytaniem do modelu.
- **`send_message({injectedText, meta})`** przy `injectedText` NIE rusza pola wpisywania (user
  może mieć własny szkic), nie zjada załączników ani wzmianek, nie parsuje markerów
  `@@skill:` (treść wyniku suba to nie polecenie) i nie wchodzi w komendy `/`. Powiadomienie
  jest trwałe - leci przez `appendToActiveSession` jak każda wiadomość usera, więc przeżywa
  restart Obsidiana. Treść składa `chat/subTaskNotification.ts`
  (`buildSubTaskNotificationText`): nagłówek, stan po ludzku + czas, wynik przycięty do
  `subagent_result_max_chars` (default 60000, `0` = bez limitu) ALBO błąd, stopka każąca modelowi
  podjąć wątek. Gdy `task.threadId` wskazuje w chwili dostarczenia wątek `idle` i `reusable`,
  treść przed stopką niesie instrukcję użycia tego `sub_id` w `sub_agent` z akcją `task`.
  `machineMessage.ts` usuwa instrukcję z kafelka usera, zachowując osobną linię identyfikatora;
  rozpoznaje ją po trzech znakach nowej linii przed stopką (bez instrukcji są dwa),
  więc identyczne zdanie w wyniku suba pozostaje widoczne.
  Nagłówek nadal wystarcza do klasyfikacji po treści po restarcie i zmianie języka.
- ⚠️ **Kolejka `pending` notifiera żyje w RAM** (`modules/sub-agents/SubTaskNotifier.js`), a po restarcie odbudowuje ją plik
  rozmowy (`undeliveredResults.ts`, wołane z `restoreSubTaskHistory`). Wraca wynik biegu, który spełnia wszystko naraz: ma w rozmowie
  pokwitowanie `started` (historia nie zapisuje trybu tła i nie może, bo starsza wtyczka odrzuca nieznane pole), jest z pierwszego
  piętra, skończył się przed zamknięciem i nie ma `sub-result:<runId>` w pliku (`deliveredResults`).
  - Przywrócony z pliku zawsze dostaje świeże `userStopSeq` (jak po Stopie): czeka w pasku na następną wiadomość człowieka w tej
    rozmowie i idzie razem z nią, więc start ani otwarcie rozmowy nie zaczyna tury bez niego. Wynik, który nie opuścił kolejki w RAM,
    dochodzi zwykłą dostawą jak dotąd.
  - Wynik odebrany tymczasem na innym urządzeniu (`deliveredResults`) `requeueUndelivered` zdejmuje z kolejki przy przejęciu rozmowy z powrotem.
  - Po zmianie nazwy agenta odbiór z wiadomością człowieka uznaje też dawne adresy zakładki (`formerSessions`) przy tej samej epoce.
  - W archiwum zdanie o niedoręczeniu stoi za nagłówkiem i linią stanu: po nich `machineMessage.ts` rozpoznaje kafelek po ponownym otwarciu.
  - Bieg urwany zamknięciem, blokada przez niego spowodowana i bieg z usuniętego zlecenia zostają tylko w pasku.
  - Archiwizacja dopisuje niedoręczone do archiwum (`resultsForArchive`), także pracę urwaną zamknięciem. Biegu, który jeszcze trwa, nie ma czym
    dopisać, więc `_stopConversationWork` czeka także na suby, które samo zatrzymało (limit wspólny z turą). Suba pracującego przy
    milczącym prowadzącym archiwizacja nie zatrzymuje i jego późniejszy wynik nie ma już adresata.
  - Odbiór wyniku nie jest zdarzeniem rejestru, więc obie drogi dostawy same przerysowują pasek po `ack`.
  - Testy: nazwy "niedoręczony wynik" w `chatButtons.flow.test.ts`.
- **Plik rozmowy, który nie przyjął wyniku ani pytania suba, zatrzymuje dostawę w tym oknie** (`refusedDeliveries`): jeden kafelek
  (`refusedDeliveryError`), bez ponawiania z timera, a wiadomość czeka w kolejce. Odblokowuje przyjęta wiadomość człowieka albo nowe
  okno rozmowy (przejęcie z powrotem). Samo przejęcie nie woła drenu, więc wynik dochodzi najpóźniej po następnej wiadomości. Oznaczamy rozmowę, a nie zadanie: `userStopSeq` zablokowałoby pytania na dobre.
  Gdy plik zniknął, następna wiadomość zakłada nowy, z inną epoką, i wynik zostaje w kolejce. Testy: nazwy od "plik nie przyjmuje".
- ⚠️ **Notifier trzyma JEDNEGO dostawcę.** Przy dwóch otwartych widokach czatu wygrywa otwarty
  jako ostatni; zamknięcie któregokolwiek robi `setDeliverer(null)` dla obu (wyniki nie giną,
  zostają w kolejce).
- ⚠️ **Serializacja stoi na `_subTaskTurnPending`.** `drain()` woła dostawcę w pętli, a
  wysyłka wyniku rusza w mikrozadaniu. Flaga chroni od rezerwacji do wejścia
  w przygotowanie tury. Rezerwacja wiąże właściciela z uchwytem przerwania. Claim pozostaje
  niepotwierdzony do rzeczywistego dodania wiadomości do okna.
  Zwolnienie rezerwacji może obudzić kolejkę aktywnej, bezczynnej zakładki.
- Auto-tura może zlecić kolejne suby (zamierzone - "podejmij wątek"), więc łańcuch
  tło→powiadomienie→tura→tło może się ciągnąć; hamulcem jest bramka `max_parallel_delegations`
  (patrz `modules/tools/CLAUDE.md`) obok sufitu łańcucha wyżej.

### Pasek biegów subów w oknie czatu

Biegi subów lecą per agent i per sesja, więc podgląd nie należy do globalnego sidebara, tylko
do okna czatu, z którego user je zlecił.

- `chat_ui.render_view` montuje kontener zaraz po pasku zakładek, nad ciałem wiadomości.
  Render: `chat/subTaskStrip.ts` (obsidian-free DOM), model: `buildStripModel` z barrela
  `modules/sub-agents`.
- Chipy (kryształ, obok dwuwierszowa kolumna z nazwą nad stanem, czas trwania) dla biegów TEJ
  zakładki. Klik rozwija jeden szczegół: status po ludzku, liczniki kroków/narzędzi, ostatnie
  kroki, skrót wyniku/błędu, dla biegu w toku guzik Stop (`registry.requestStop`). Nie ma pola
  "wiadomość do suba" - komunikacja z subem należy do agenta.
- Filtr per zakładka: bieg z `origin.tabKey` trafia do swojej zakładki, bieg bez adresu (spoza
  czatu) - do zakładki tego samego agenta. Pusty model = zero wysokości.
- Live: subskrypcja `task:*` i `thread:created` / `thread:idle` / `thread:closed` z debounce 250 ms, wpięcie w `onOpen`
  obok dostawcy wyników, odpięcie w `onClose`. `_switchTab` przerysowuje pasek i zwija
  szczegół (biegi są per zakładka).
- ⚠️ **Stan rozwinięcia musi żyć poza DOM-em** (`ChatView` trzyma otwarty wiersz, a `WeakMap`
  renderera trzyma rozwinięte kroki poszczególnych kart) - pasek
  przerysowuje się na każdym kroku suba, więc szczegół trzymany tylko w DOM-ie znikałby co
  kilka sekund. Rozwinięcie biegu, który wypadł z listy, jest gaszone; pole tekstowe czatu i
  jego focus NIE są dotykane przez przerysowanie paska.

Szczegół pokazuje pionową oś `runIds`: każdy bieg ma jednocześnie własną kartę z nagłówkiem „Bieg N · zlecenie” i stanem. Karta zakończona pokazuje podsumowanie, wynik i efekty; przycisk „Rozwiń kroki” odsłania jej zapisane kroki. Karta biegu w toku ma kroki otwarte i własny Stop. Nie ma wyboru jednego biegu ani podmiany treści wszystkich kart. Krok `user.message` wyświetla zamaskowany podgląd z etykietą „wiadomość od agenta” i „tylko do odczytu”. Braki są renderowane wyłącznie dla efektu z `expectedCheck: 'exists'` i wynikiem `mismatch`; mismatch celu usuwania ma osobną etykietę „stan niezgodny”. Stan chipa wynika z `phase`, `stopRequested`, outcome i kolejki notifiera, nigdy z tekstu odpowiedzi. Częściowy wynik ostatniego biegu pozostaje w chipie po przejściu wątku do `idle`.
- Nagłówek zakończonej karty z outcome pokazuje osobno przyczynę końca i kompletność, także dla pustego wyniku.
- Efekty i braki każdej karty pochodzą z `outcome` jej biegu; bieg bez wyniku nie przejmuje dorobku wcześniejszych biegów wątku.
- Przy częściowym wyniku zachowany dorobek jest pod „Co powstało”, a powód awarii w nagłówku karty. Gdy nie ma dorobku, pasek pokazuje sam błąd.
- Stany mają osobne klasy obrysu. Pusty pasek jest ukryty, chipy przewijają się poziomo, a szczegół ma ograniczoną wysokość. Przy odświeżeniu zachowujemy focus aktywnego chipa lub przycisku rozwijania kroków; nie fokusujemy pola czatu. Escape zwija szczegół także z przycisku Stop i przywraca focus chipa, Enter i Spacja używają natywnej aktywacji przycisku.
- Stop wątku wywołuje `stopThread(threadId)`, które rozstrzyga bieżącą fazę przy kliknięciu: zamyka `queued` albo zatrzymuje aktualny bieg `running`. Doręczenie notifiera nie tworzy drugiego wiersza.

### Pasek dolny: input vs todo, zachowanie szkicu

Na telefonie pole jest widoczne zawsze, a lista to pasek nad nim (sekcja „Telefon 2.6.1”). Komputer i tablet:
slot paska ma DWA widoki w jednym obrysie: `'input'` (textarea) albo `'todo'` (lista zadań w
miejscu textarea). Dolny rząd guzików (wyślij/stop, spinacz, mikrofon, autonomia) widoczny w
OBU. Decyzję "który widok" podejmuje pure `resolveBottomBarMode(prev, next, current, hasDraft)`
(`chat/todoPanel.ts`): pojawienie się listy = auto-przeskok na `'todo'`, ale **nie**, gdy w polu
siedzi nieukończony szkic usera (auto-przeskok chowałby cały wiersz inputu i szkic znikałby z
oczu, mimo że wartość textarea była nietknięta); zniknięcie listy = powrót na `'input'`; update
itemów w trakcie życia listy nie rusza widoku - ręczny wybór usera (chip `📋 done/total`)
zostaje. `ResizeObserver` na pasku (który jest `position:absolute` nad wiadomościami) ustawia
jednakowe `paddingBottom` i `scrollPaddingBottom`: wysokość panelu plus 24 px, a dla
niepoprawnego pomiaru 120 px. CSS daje fallback 120 px. Cały panel z polem, chipami
i przyciskami ma tło `--background-primary`, także przy hover i fokusie.

Wysyłka z kolejki nie dotyka pola, więc szkic pisany w tym czasie nie wymaga osobnej ochrony.

**Reset panelu jest JEDNĄ funkcją, wołaną przy wymianie rozmowy.** `_resetTodoPanelState()`
(`chat_tabs.ts`, eksportowana - nie w barrelu, wewnętrzna dla modułu jak reszta mixinów) zeruje
`_activeTodoState`/`_prevTodoModel`/`_bottomBarMode` i przemalowuje pasek. Wołają ją `_switchTab`,
`handleNewSession` przy odrzuceniu/pustym oknie oraz `resetVisibleChat` w `save_session.ts`
przy wymianie rozmowy po archiwizacji. Anulowanie zachowuje panel (BUG C3: `handleNewSession` kiedyś w ogóle nie czyścił panelu,
więc nowa rozmowa TEGO SAMEGO agenta pokazywała listę zadań sesji, która już poszła do
archiwum albo kosza). Drugi ogon tego samego buga: jednorazowy plik
`.pkm-assistant/artifacts/todo/<agent>-<sessionId>.md` (silnik: `modules/tools`,
`TodoTool.ts`) żyje w OSOBNYM drzewie od `sessions/active/*.md` - wyrzucenie sesji do
kosza go nie dotyka. Gałąź `discard` w `handleNewSession` woła
`retireTodoFile(adapter, agentName, sessionId)` (publiczna furtka `modules/tools/index.js` -
patrz `modules/tools/CLAUDE.md`) z `sessionId` liczonym DOKŁADNIE jak `TodoTool.resolveSessionId`
(basename ścieżki sesji bez `.md`), best-effort (pad sprzątania nie blokuje odrzucenia sesji).
Testy: `chat/handleNewSessionTodoCleanup.test.ts`, `tools/.../TodoTool.test.ts` (`retireTodoFile`).

⚠️ **Wskaźnik zakolejkowanej wiadomości wisi POZA slotem input/todo (2.3.0, spec E "Czat bez
ścian" - werdykt właściciela: "Nie widzę tego").** `_showQueuedIndicator`/`_hideQueuedIndicator`
(`chat_streaming.ts`) montowały wskaźnik jako `input_area.parentElement.appendChild(...)`, czyli
DO ŚRODKA `_inputRow` - gdy pasek jest w trybie `'todo'`, `_applyBottomBarMode` (wyżej) dokłada
`_inputRow`-owi `is-hidden`, więc wskaźnik znikał razem z polem. Fix: `_showQueuedIndicator`
wstawia wskaźnik do `_chipBar.parentElement` (`bottomPanel`, ten sam kontener co `_chipBar`
sam - NIGDY nie dostaje `is-hidden` z `_applyBottomBarMode`), tuż PRZED `_chipBar`
(`insertBefore`) - widoczny w OBU trybach slotu. `_hideQueuedIndicator` bez zmian semantyki
(`.remove()` + zerowanie uchwytu). Test: `chat/todoPanel.test.ts` (real DOM przez fabrykowany
`this`, z lokalną atrapą globalnego `createDiv`/`createSpan` - atrapa z preloadu harnessu NIE
śledzi `parentElement`/kolejności `insertBefore`, patrz komentarz w teście).

### Przekazanie z poprzedniej rozmowy

`send_message` przed pierwszą wiadomością okna czyta `AgentMemory.getSessionHandoff()` właściciela
tury i trzyma wynik w `RollingWindow.previousHandoff`, jak `mobileEnvironment`. Decyzja zapada raz
na okno (P-02): `undefined` = nie sprawdzono, `null` = ta rozmowa go nie dostaje. Puste `messages`
nie wystarcza za dowód nowej rozmowy, bo kosz przy wiadomościach potrafi opróżnić okno trwającej rozmowy. Okna odczytane z pliku (restart, przejęcie, otwarcie starej rozmowy) dostają `null` od razu w
`bindSavedConversation` (`chat_session.ts`); nowe miejsce, które odtwarza rozmowę, też musi to wołać.
Rozmowa kontynuowana po zwykłym zapisie zachowuje swoją decyzję. Awaria odczytu nie zatrzymuje wysyłki.

- Tekst idzie do promptu systemowego (`PromptBuilder.addPreviousConversation`), nigdy do `messages`.
  Dlatego nie ma go w pliku sesji, w transkrypcie dla `/save session`, w kompresji okna, w L1-L3 ani
  w projekcji rozmowy dla subów. Cena: po restarcie rozmowa zna z niego tylko to, co w niej padło.
- Okno zapisu pokazuje sekcję tylko wtedy, gdy przekazanie jest: checkbox (odznaczone = `null`) i pole
  do edycji z `maxLength`. Pustego stanu nie ma, bo przy własnym prompcie nie wiadomo, czy coś zostało.
- Gdy agent i tak go nie przeczyta (`AgentManager.receivesHandoff` = `false`: pamięć poza promptem),
  `runSaveSessionFlow` podaje oknu pusty tekst: sekcji nie ma, a archiwizacja nic nie zapisuje (P-05).
- Test pełnej drogi: `chat/sessionHandoff.flow.test.ts`.

### Cykl życia sesji w zakładce

**Zamykane okno niczego nie zapisuje.** Jedyny zapis przy wyjściu to zadanie zdarzenia `quit`, na które Obsidian czeka. Potem
przychodzi `beforeunload` i nikt już nie czeka: zaczęty tam zapis ginął w połowie i zerował plik rozmowy. Dlatego
usunięcie wiadomości zapisuje się od razu po kliknięciu, a nie przy autozapisie.

**Pusty plik rozmowy przy starcie** (`emptySessions.ts`): wraca z kopii, a bez niej jeden komunikat wymienia rozmowy, każdą raz na
urządzeniu. Plik zostaje nietknięty; klik w profilu mówi to samo, zamiast otwierać pustą zakładkę. Gdy całą treść ma inne urządzenie,
które nie skończyło zapisu, komunikat mówi, że trzeba je uruchomić, i niczego nie odtwarza.

- **M3 U5: decyzje należą do widoku na obu platformach.**
  `sessionViewLifecycle.ts` rejestruje wyłącznie `SessionCloseModal`, `SaveSessionModal`
  i `OpenSessionModal` otwierane przez czat. `onClose` zamyka je synchronicznie jak Anuluj,
  przed oczekiwaniem na przyjęcia wysyłki i dotychczasowym zapisem wszystkich zakładek.
  SessionCloseModal zamyka także własne potwierdzenie Odrzuć. Rejestr usuwa uchwyty
  po rozstrzygnięciu; nie wprowadza drugiej flagi życia widoku. Wspólny predykat czyta
  istniejące `_viewClosed` oraz `env.state === 'disposed'`.
  `SessionLifecycleOwner.current()` obejmuje teraz zamknięcie widoku, więc istniejące
  kontrole po await chronią Nową sesję i load także z desktopowego paska. Przepływ
  `/save session` sprawdza życie po analizie, decyzji, archiwizacji i zapisach nowej
  sesji, przed resetem szkicu, okna lub tożsamości zakładki.
- **Granica anulowania U5:** przed wejściem do `discardActiveSession` albo
  `SaveSessionWorkflow.applyDecision` zamknięcie zatrzymuje decyzję bez skutków.
  Już przyjęta operacja pamięci kończy zapis pliku, ewidencji i wskaźnika; nie ma
  rollbacku ani przerywania jej pomiędzy zapisami. Po powrocie nie modyfikuje
  zamkniętego okna. Analogicznie rozpoczęte `startActiveSession` może dokończyć
  utworzenie pustej sesji, ale nie przypina jej do zamkniętej zakładki. Końcowy zapis
  starej zakładki zachowuje dotychczasowe `expectedSession`: po przeniesieniu pliku
  odmowa pamięci jest logowana, zamiast odtwarzać odrzucony lub zarchiwizowany plik.
  Wiadomości i szkic pozostają w obiekcie zamkniętego widoku; nie dodajemy trwałego
  zapisu szkicu ani odzyskiwania po zabiciu procesu Androida.
- **M3 U6: sprzątanie sesji jest niezależne od życia widoku.** Po przyjęciu decyzji
  i zakończeniu jej I/O odrzucenie kończy usunięcie todo, wyczyszczenie zgód oraz
  zamknięcie wątków dla przechwyconej ścieżki, także po `onClose`. Kontrola
  `owner.current()` stoi dopiero przed resetem kursora i widoku. Archiwizacja
  zawsze dochodzi do `applyPostArchiveAction`: czyszczenie zgód i wątków jest
  przed kontrolą życia, wspólne dla `archive`, `archive_new` i `archive_close`.
  Pruning zakończonych subów robi każde wejście archiwizacji; tylko odświeżenie paska wymaga
  żywego widoku. Nie rozszerzamy
  kasowania todo na archiwizację ani nie zmieniamy best-effort odrzucenia.
  Kontrole przed przyjęciem decyzji, przed zmianą tożsamości zakładki, resetem
  rozmowy/szkicu, powiadomieniami i po I/O nowej sesji pozostają. Nie wolno
  osłabiać globalnego `current()`, aby naprawić sprzątanie: chroni także load/restore.
  Testy U6 w `chat/sessionActions.flow.test.ts` (24 przypadki) używają produkcyjnego
  ChatView, AgentMemory, SessionWriteConsent, SubTaskRegistry i publicznego todo.
  Sprawdzają zamknięcie podczas przenoszenia do kosza oraz usuwania todo, ponowne
  użycie ścieżki w tej samej minucie bez dziedziczenia zgody/zadań, trzy warianty
  archiwizacji przez Nową rozmowę i slash, pruning oraz anulowanie przed przyjęciem.
  Macierz obejmuje telefon i desktop (guzik Nowej rozmowy); sprawdzane są
  też nienaruszone wiadomości, szkic i tożsamość zamkniętego widoku oraz cudze zgody/wątki.
- **ConsolidationProgressModal celowo pozostaje niezależny.** Jego właścicielem jest
  przebieg w `memoryOpsCenter` i `RunController`, a nie ChatView. Decyzje dotyczą
  przechwyconej pamięci agenta i kroków konsolidacji, bez resetowania RollingWindow
  lub zakładek. Nie rejestrujemy tego okna do zamykania; jego automatyczne zamknięcie
  zmieniłoby także politykę wyciszania L1 opisaną w sekcji konsolidacji.
  Testy U5 w `chat/sessionActions.flow.test.ts` wykonują produkcyjne przyciski paska
  desktopu i telefonu, trzy okna oraz potwierdzenie Odrzuć. Sprawdzają literalne
  wiadomości, szkic i bajty aktywnego pliku, decyzję tuż przed zamknięciem, opóźniony
  zapis, analizę oraz zachowanie otwartego widoku. Testy F7/F8 zachowują wszystkie
  asercje; ich adaptery ekstrakcji `onClose` dostają nowy produkcyjny helper.
- **Zamknięcie zakładki czeka na zapis.** `_closeActiveTab` jest `async` i `await`-uje
  `handleSaveSession()` przed usunięciem stanu zakładki i przełączeniem - fire-and-forget
  zapis równolegle z przełączeniem potrafił trafić do pliku już przełączonego agenta albo
  zgubić ostatnie wiadomości. Pad zapisu jest łapany (`log.warn`) - zakładka zamyka się mimo
  wszystko.
- **Ostatnia zakładka** po zatrzymaniu pracy i zapisie wywołuje przez widok
  `_startFreshSession`: bez modalu i archiwizacji starego pliku resetuje tożsamość
  oraz okno. Następna wiadomość tworzy nowy plik aktywnej sesji. Ta sama ścieżka
  resetu działa po rozstrzygnięciu modalu nowej sesji; anulowanie jej nie uruchamia.
  Zamykany obiekt zakładki pozostaje oznaczony do końca resetu, więc dostawa wyniku ani
  pytania suba nie zaczyna się w tym czasie. `_startFreshSession` przed oczekiwaniem
  uchwytuje zakładkę, jej klucz i okno, a po nim przenosi jej stan pod nowy klucz i
  przypisuje nowe okno. Globalne okno i render zmienia tylko, gdy zakładka i jej poprzednie
  okno nadal są aktywne.
- Przed restore aktywnej sesji i kontynuowaniem archiwum `normalizeRestoredTranscript`
  usuwa osierocone wyniki i nieodpowiedziane wywołania, zachowując tekst i kompletne
  pary. Nie odtwarza ID; pominięcia trafiają do jednego zbiorczego logu.
- ⚠️ `handleLoadSession` ma jedno produkcyjne wejście: przycisk przejęcia cudzej sesji w profilu
  (sekcja "2.5.2 - Skompresuj kontekst"). Otwarcia sesji z archiwum ("Kontynuuj") nic dziś nie
  woła, a `archiveActiveSession` nie zachowuje `tool_call_id` ani `tool_calls`.
  Projekt naprawy i decyzja właściciela: [[40_Pracownie/Dev Desktop/Projekty/PKM Assistant/Bugi/2026-10-29_kontynuuj-archiwum-gubi-wyniki-narzedzi.md]] w vaultcie.
- **Gałąź "wyrzuć" w modalu zamknięcia sesji** sprząta starą sesję przez
  `AgentMemory.discardActiveSession()`: plik idzie do kosza (systemowego, a bez niego
  `.trash/` w vaulcie), wpis znika z aktywnych sesji. Bez twardej kasacji. Pliki w
  `sessions/active/.discarded/` po starszych wersjach zostają nietknięte.
  Rozmowa z nierozwiązanym konfliktem synchronizacji też idzie do kosza, bez scalania (R-01).
  **Nieudane wyrzucenie nie resetuje rozmowy**: wynik `failed` albo błąd daje Notice `chat.session.discard_failed`; zakładka, okno, todo, zgody i wątki
  zostają. Rozmowa z wiadomościami, ale bez pliku (zapis wstępny padł albo plik zniknął),
  dostaje w oknie inne teksty (`SessionCloseModal.onDisk: false`): nie trafi do kosza, wiadomości
  znikną. Po potwierdzeniu nowa rozmowa rusza normalnie (R-06). `handleNewSession` ma dziś dwie gałęzie: `archive`
  (-> konsolidacja) i `discard`. Testy: `chat/sessionActions.flow.test.ts` (kosz lokalny i
  porażka obu dróg, telefon i desktop).
- **Archiwizację kończy wyłącznie przepływ drugiego okna, jedną drogą dla każdego wejścia.**
  "Nowy chat, Archiwizuj", guzik konsolidacji, `/memory` i `/save session` wołają ten sam
  `runSaveSessionFlow`. Po plain `archive` zakładka zawsze zaczyna czystą rozmowę (`resetVisibleChat`).
  Do 2.5.2 parametr `resetAfterArchive` zostawiał starą rozmowę w oknie poza "Nowym chatem", a następny
  zapis zakładał jej drugi plik i drugą taką samą notatkę; nie przywracaj go. `archive_new` tworzy
  i przypina dokładnie jedną sesję z nową epoką, `archive_close` czeka na `_switchTab` i zapis wyboru
  kolejnej zakładki. Trwająca odpowiedź staje po zatwierdzeniu, przed archiwizacją. Gdy user zdąży
  zejść z zakładki w trakcie I/O, `_finishHiddenArchive` kończy ją w tle, bez ruszania rozmowy na
  wierzchu.
  **`archive_close` i krzyżyk zdejmują zakładkę jedną funkcją (`removeTab` w `chat_tabs.ts`)**, razem z wpisem w
  `_agentStates`. Zostawiony wpis oddawał ponownie otwartemu agentowi zablokowane okno z archiwum. Suby tej zakładki
  dostają prośbę o zatrzymanie, a szkic zostaje tylko pod strzałką w górę: odłożony na urządzeniu zakładał przy następnym
  otwarciu czatu nową zakładkę, także z tekstem już wysłanym (`forgetDraft`). Krzyżyk kliknięty w trakcie archiwizacji ustępuje jej
  (`isArchiving` w `_closeActiveTab`). Ostatnia zakładka zostaje pustą rozmową tego samego agenta, ze szkicem w polu; widok bez zakładek nie powstaje.
  Testy: `chat/chat_session.archiveFlow.test.ts`, nazwy od `archive_close`.
  **Rozmowa znika z okna dopiero, gdy jej plik ma wszystko (N-01).** Po zatwierdzeniu `_saveForArchive` zapisuje okno razem
  z usunięciami (rozmowa bez pliku dostaje go w tej chwili). `null` = zapis się nie udał: `applyDecision` nie rusza,
  notatki nie powstają, rozmowa zostaje, a komunikat mówi o tym wprost. `handleSaveSession` tylko zgłasza błąd,
  więc jego powrót nie jest dowodem zapisu.
  Nie dopisuj resetu po `await consolidateSession`: odpina on nowy plik, kasuje rozmowę
  po anulowaniu albo czyści następną zakładkę. Pruning subów przy nowej rozmowie następuje
  dopiero po zatwierdzeniu drugiego okna; anulowanie zachowuje biegi i zgodę sesyjną.
  Test `chat/chat_session.archiveFlow.test.ts` składa rzeczywisty ChatView z rejestracją
  przycisków, AgentMemory/StateManager i adapterem testowym; zegar stoi w jednej minucie.
  Sprawdza wybór sesji na dysku, epokę w pliku i zakładce oraz pierwsze pytanie/odpowiedź.
  `.active_session.json` zachowuje format `{path, updated}`; epokę odczytujemy z pliku,
  na który wskazuje, bez zmiany kontraktu pamięci.
- **Akcja `archive` (bez sufiksu) czyści WSZYSTKIE cztery pola tożsamości sesji zakładki**
  (`sessionPath`/`sessionId`/`sessionName`/`sessionLabel`), nie tylko `sessionPath` - bo
  `_tabKey` sprawdza `sessionId || sessionPath || sessionName || agentName` i wiszące pole
  inne niż `sessionPath` zostawiałoby zakładkę wskazującą na już-zarchiwizowany plik przy
  każdym powrocie na nią. Nowa sesja powstaje leniwie, przy pierwszym kolejnym zdarzeniu, jak
  dla świeżej zakładki. Warianty `archive_new` (od razu nowa sesja) i `archive_close` (zamknij
  zakładkę) mają własną, jawną obsługę tych samych pól.
- ⚠️ **DWIE drogi kończą sesję i obie sprzątają zgodę oraz wątki tej sesji** -
  `handleNewSession` (`chat/chat_session.ts`) przechwytuje właściciela i ścieżkę PRZED
  discard/`startNewSession()` i po odrzuceniu, niezależnie od życia widoku, woła
  `sessionWriteConsent.clearSession(path)` oraz `subTaskRegistry.closeSessionThreads(agentName, path)`;
  `modules/chat/slash-commands/save_session.ts`'s `applyPostArchiveAction()` (`/save session`
  oraz archiwizacja z `handleNewSession`) robi to samo dla WSZYSTKICH trzech wariantów (`archive`/`archive_new`/`archive_close`) - jedno
  wołanie na wejściu funkcji, z `agentMemory.agentName` i ścieżką złapaną PRZED
  `workflow.applyDecision()` (czyli przed `archiveActiveSession`, które dla plain `archive` samo
  zeruje `activeSessionPath` - odczyt PO fakcie dawałby już `null`). Powód obu: nazwa pliku sesji
  ma rozdzielczość MINUTOWĄ i po
  discard WRACA DO PULI (po archive rezerwuje ją archiwum) - bez czyszczenia druga „nowa rozmowa" tego samego agenta w tej
  samej minucie mogłaby dostać tę samą nazwę i odziedziczyć cudzą zgodę „nie pytaj więcej".
  Wątek biegnący dostaje zamknięcie po `endRun`. `_closeActiveTab` zamyka kolejkę `queued` tej zakładki;
  biegi zatrzymuje osobno, a wątków `idle` ani zgody nie zamyka.
  Pełne uzasadnienie: `modules/tools/CLAUDE.md`, gotcha "Zgoda na zapis". Testy:
  `chat/chat_session.test.ts`, `slash-commands/save_session.archiveNewConsent.test.ts`.
- ⚠️ **`_restoreActiveSession` MUSI przekazać `tool_call_id`/`tool_calls` jako TRZECI argument
  `RollingWindow.addMessage()`.** Bug (2026-08-09): po restarcie Obsidiana odtworzona sesja
  gubiła `tool_call_id` KAŻDEGO wyniku narzędzia sprzed restartu - `sanitizeToolTranscript`
  (`modules/agent-loop`) widział `tool` message bez id i kasował go jako sierotę (log
  `drop orphan tool message (tool_call_id="undefined")`). Root cause był DWUCZĘŚCIOWY:
  (1) `activeSessionFormat.ts` (format v2, `modules/memory`) nie miało gdzie zapisać
  `tool_call_id`/`tool_calls` w ogóle - naprawione formatem v3 (pola `**tool_call_id:**`/
  `**tool_calls:**`, patrz `modules/memory/CLAUDE.md`, "Sesje aktywne"); (2) NAWET po naprawie
  czytnika, `_restoreActiveSession` wołało `addMessage(msg.role, msg.content)` bez trzeciego
  argumentu - `parsed.messages[i].toolCallId`/`toolCalls` (kiedy obecne) muszą jechać dalej do
  `RollingWindow`, inaczej odczytane dane i tak giną na ostatnim kroku. Test:
  `chat/chat_session.test.ts` (`BUG C1`).
- ⚠️ **`render_messages` pomija `assistant` bez treści DO POKAZANIA, nie bez treści.**
  Wiadomość z pustym `content` renderuje się jak dotąd, gdy niesie `tool_calls` (chip
  narzędzia) albo `reasoning_content` (blok myślenia, gdy ustawienie go pokazuje) - dopiero brak WSZYSTKICH trzech
  (content/tool_calls/reasoning_content) pomija render całego bubla. Bez tej bramki
  restore po naprawie `BUG C1` potrafił namalować pusty `.cs-message--agent` (sam rząd akcji
  kopiuj/usuń/kciuki na pustej treści) dla wiadomości, której plik miał `**tool_calls:**`, ale
  JSON się nie sparsował (`parseSessionToolCalls` → `null`, kod review MINOR #4). Test:
  `chat/render_messages.emptyAssistant.test.ts` (mierzy realne dzieci DOM-u atrapy harnessu,
  nie sam fakt wywołania).

### Rozliczanie tokenów: estymaty oznaczone jako przybliżone

Fallback zliczania tokenów (gdy API nie oddało `usage` - dotyczy zarówno subów bez zwrotki
kosztu, jak i głównej pętli w gałęziach, które nigdy nie widziały prawdziwej odpowiedzi API)
zawsze niesie `estimated: true` do `tokenTracker.record(role, in, out, {estimated})`. Token
Viewer pokazuje wtedy prefiks `~`/"przybliżone" zamiast udawać pomiar z API. `TokenTracker` ma
flagę `estimated` per rola + `hasEstimates(role)`.

`RollingWindow.getBreakdown()` liczy koszt pamięci/skilli jako część `system_prompt` (nie ma
osobnych warstw dla nich) - okienko kółka pokazuje tylko `system_tools` +
`mcp_tools_active`, jedyne warstwy realnie zasilane danymi.

### Ratunek pamięci przy kompresji okna

Kompresja kontekstu może uratować trwałe fakty jednym wywołaniem LLM. `Summarizer.getSummaryPrompt`
prosi model o opcjonalny blok kandydatów (0-3, z dedupem względem indeksu `brain.md`) obok
streszczenia; `chat/memoryCandidates.ts` (pure) odcina ten blok od streszczenia i waliduje typy.
Zapis idzie do POCZEKALNI (`brain/pending_rescue/` w `modules/memory`, patrz
`modules/memory/CLAUDE.md`) przez `turnOwner.saveMemoryCandidatesFor` (`AgentMemory.writePendingRescue`)
- review i accept/reject dzieją się w modalu zapisu sesji, nie automatycznie. Fail-soft: pad
zapisu poczekalni spada na bezpośredni zapis notatki (lepszy niezreview'owany zapis niż utrata
faktu). Indeks `brain.md` jest przebudowywany tylko po takim zapisie wprost do `brain/`: sama poczekalnia go nie rusza,
bo przebudowa zastępuje ręcznie dopracowane opisy i kolejność. Bramka per agent: `activeAgent.memory_rescue === false` wyłącza cały mechanizm (default
ON). `RollingWindow` sama NIE pisze do pamięci - `onMemoryCandidates` to fire-and-forget
callback wstrzykiwany z `chat_session._createRollingWindow`, nie blokuje kompresji.

**Skrócona rozmowa zostaje skrócona po przełączeniu zakładki i po restarcie.** `render_messages` zaczyna od tego
samego kafelka co na żywo, gdy okno ma `conversationSummary` (inny jest tylko dopisek pod nim, bo nad kafelkiem nic
nie stoi). `saveContextSummary` (`chat_session.ts`) dopisuje do pliku jedno zdarzenie `context_summary`, a
`fillRestoredWindow` oddaje oknu streszczenie i resztę wiadomości. Nowe miejsce, które odtwarza okno z pliku, ma wołać
`fillRestoredWindow`, nie pętlę po `parsed.messages`, a gdy okno ma już zakładkę, `saveWaitingSummary`: rozmowa dłuższa niż okno
streszcza się w trakcie wczytywania i bez zapisu płaciłaby za to przy każdym otwarciu. Rozmowa skrócona przed 2.6 nie ma tego wpisu i wraca cała.
Okno zgłasza zastąpione wiadomości do `conversationFile(window).replaced`, a o tym, co streszczenie zasłania w pliku,
rozstrzyga pamięć (`appendContextSummary`). Wiadomości przycięte bez streszczenia (`_trimOldestMessages`) tam nie trafiają.

Prompt kompresji jest per-agent, override'owalny: stały szkielet
(`defaultCompressionPrompt()`, `config/default_prompts.js`, placeholdery
`{{DYNAMIC_HEADER}}`/`{{CONVERSATION}}`/`{{EMERGENCY_SECTION}}`) idzie przez
`resolveWorkPrompt(activeAgent, 'compression_prompt', settings, defaultCompressionPrompt())`
(łańcuch agent>global>factory). Sentinel bloku kandydatów MUSI przeżyć override - Settings→Prompt
ostrzega przy polu.

Szkielet i nagłówki idą za językiem instrukcji modelu. `Summarizer.getSummaryPrompt` składa
główkę przez `tm()`, podaje liczbę wiadomości zachowanych przez okno i w trybie awaryjnym
dodaje sekcję `In progress` / `W toku`. Dawny placeholder `{{SESSION_PATH}}` nadal działa
w nadpisaniach. Wiadomości wtyczki z metadanymi pochodzenia i wiadomości systemowe wchodzą
do transkryptu jako `PLUGIN`. Format starych sesji nie przechowuje pochodzenia wiadomości
z rolą `user`. Linie treści wyglądające jak etykieta (`USER`, `ASSISTANT`, `PLUGIN`,
`TOOL_RESULT`, opcjonalny nawias, dwukropek) są cytowane prefiksem `> ` w transkrypcie
i na liście wiadomości usera, żeby obca treść nie dopisała roli; zwykły tekst z dwukropkiem
zostaje bez zmian. `compressionPrompt.test.ts` sprawdza etykiety, nadpisanie, sentinel pamięci
i neutralizację etykiet.

Powiadomienia i pytania pomocników, przypomnienia oraz nagłówki pokwitowań używają `tm()`.
Powiadomienie o raporcie zawiera instrukcję dla modelu przed dorobkiem. Kafelek pomija tę
instrukcję i rozpoznaje nagłówki zapisane po polsku i angielsku. `machineMessage` buduje
`MachineView.display`: tłumaczy tam tylko linie dopisane przez wtyczkę (nagłówek, stan, metryki,
nagłówki wyników), a treść raportu i wyniki narzędzi zostają co do znaku; kafelek nie woła już
`screenLines` na całości. Przypomnienie o liście zadań po skillu jest dodawane najwyżej raz na turę.

### Reload skilli po zapisie pliku skilla

`_chatOnToolResults` reaguje na `toolCall.name === 'write' || 'vault_write'` (obie nazwy -
aliasy narzędzi rebindują lokalną zmienną w `MCPClient.executeToolCall`, więc obiekt widziany
przez hooki czatu może dalej nieść starą nazwę, jeśli model jej użył) z `path` zaczynającym się
od `.pkm-assistant/skills/**`: odpala `agentManager.reloadSkills()` i odświeża render guzików
skilli. Ta sama zasada dotyczy KAŻDEGO hooka czatu porównującego `toolCall.name` z nazwą
narzędzia, które ma alias.

### Watchdog vs test bez `ChatView`

`chat_streaming.ts`, `chat_ui.ts`, `chat_model.ts`, `chat_popovers.ts`, `chat_session.ts` i
`chat_tabs.ts` importują `obsidian`. Historycznie żaden z nich nie dawał się zaimportować w AVA
(node), bo AVA nie miało dla `obsidian` atrapy. **Od atrapy `obsidian` w harnessie (2026-09-11,
`test-support/register-obsidian-for-ava.mjs`) to już nieprawda dla `chat_session.ts`** -
`chat/chat_session.test.ts` go importuje wprost i woła `_restoreActiveSession` na sfabrykowanym
`this` (patrz gotcha "Cykl życia sesji w zakładce" wyżej, `BUG C1`). Reszta listy nie została
ponownie sprawdzona po tej zmianie w atrapie - traktuj ich niedostępność jako niepotwierdzoną,
nie jako pewnik, zanim ktoś realnie spróbuje. Cała logika decyzyjna
wymieniona wyżej i tak żyje w czystych plikach obok (patrz sekcja "Pattern: prototype mixin") -
ten wzorzec zostaje niezależnie od tego, co dziś da się zaimportować wprost.
Strażnik "po źródle" (regex nad plikiem z `obsidian`) pilnuje wyłącznie OKABLOWANIA - że dana
funkcja jest wołana, z odpowiednim kształtem warunku (`if (!x.allowed)` z negacją, który
argument leci gdzie) - nie samej obecności identyfikatora, bo taki test nie odróżnia poprawnej
gałęzi od takiej, która zachowuje napis, a kasuje skutek.

Harness end-to-end (`lib/runTurn.ts` w repo harnessu) składa produkcyjne kawałki BEZ
`ChatView` - nie pokrywa więc mechanizmów, które wymagają realnego widoku i wielu zakładek
(np. zamrożenie właściciela tury czatu przy przełączeniu zakładki); pokrywa sąsiednią warstwę,
własność BIEGU SUBA.

---

### Kafelki Tile w streamie i w historii (2.3.0, "Czat bez ścian")

`ThinkingBlock`/`ToolCallDisplay`/`SubAgentBlock` (`modules/ui-components/`) i bloki systemowe
błędu streamu (ten moduł) renderują się WSZYSTKIE jako kafelek `.cs-tile` przez `createTile` (A1
+ A2 komplet - zero DOM-u `.cs-action-row` produkowanego gdziekolwiek w repo od A2) - patrz
`modules/ui-components/CLAUDE.md`, sekcja "Tile", dla kształtu i decyzji projektowych. Kilka
miejsc w TYM module dotyka to bezpośrednio:

- **Finalizacja bloku myśli.** `chat_streaming.ts` woła `finalizeThinkingBlock(this._currentThinkingBlock)` w CZTERECH miejscach (koniec naturalny w `_finalizeTurn`, backstop przed
  kontynuacją w `_chatBeforeContinue`, Stop w `stop_generation`, błąd w `handle_error`) zamiast
  dawnego gołego `classList.remove('streaming')` - kolejność względem `this._currentThinkingBlock = null` i `_resetPaintTargets()` zostaje bez zmian (strażnik po źródle:
  `chat/renderThrottle.test.ts`, test "bonus: handle_error zeruje blok myśli...").
- **Aktualizacja chipa narzędzia I bloku sub-agenta w trakcie streamingu idzie PRZEZ PEŁNE
  PRZEBUDOWANIE**, tak jak przed Tile: `_chatOnToolResults` (`chat_streaming.ts`) woła
  `toolDisplay.replaceWith(createCompactToolChip({...nowyStatus}))` (albo
  `createToolCallDisplay`, zależnie od `compactToolChips`) dla narzędzi, i analogicznie
  `toolDisplay.replaceWith(createSubAgentBlock({...}))` dla delegacji (cztery gałęzie: błąd
  transportu, pokwitowanie w tle, sukces, `!result.success`) - ani `ToolCallDisplay.ts`, ani
  `SubAgentBlock.ts` NIE trzymają `TileHandle` po zwróceniu elementu, więc nie ma tu mutacji w
  locie do zachowania. Strażnik po źródle (okablowanie, nie zachowanie): `subAgentBlockStatus.test.ts`.
- **Błąd streamu i cisza modelu (A2) renderują kafelek `system` zamiast dymka agenta.**
  `handle_error`/`_onStreamStall` budują go przez lokalny `_buildStreamErrorTile(titleKey, safeText)`
  (`role:'system'`, `status:'error'` - kolor DARMO przez `Tile.ts`, jedna zmienna CSS koloruje
  ikonę i kropkę na czerwono, zero osobnej logiki koloru tutaj). `handle_error`: gdy
  `current_message_container` istnieje (tura miała już zaczęty strumień) - kafelek ląduje W NIM,
  po wyczyszczeniu `current_message_text` (żeby nie zostawić martwego, pustego dymka OBOK); bez
  niego (błąd przed pierwszym chunkiem) - kafelek idzie prosto do `messages_container`, tak jak
  dziś dymek. Logika `ownerTabKey`/karta w tle/`set_generating(false)`/`_cleanupAskUser`
  NIETKNIĘTA - zmienił się TYLKO render. **Regula nadrzedna szczegolow kafelka (A2-fix):**
  `_buildStreamErrorTile` daje `details` TYLKO gdy `safeText` jest DŁUŻSZY niż to, co mieści
  nagłówek (`truncatePreview`, 80 zn.) - krótki błąd (typowy dla obu testowych fixture'ów w
  `handleError.tile.test.ts`) zostaje bez `details`/`is-toggleable`, cała treść już widoczna w
  nagłówku. Behawioralny test: `handleError.tile.test.ts` (patrz gotcha "`handle_error` DA SIĘ
  zaimportować i wywołać w AVA" niżej), pokrywa oba warianty (krótki i długi tekst).
- **Pokwitowanie delegacji zleconej w tle ma JEDNĄ funkcję receipt, żywą i historyczną.**
  `buildBackgroundReceiptText(startedList, queued)` (eksport z `chat_streaming.ts`, uwaga 5
  spec A2-fix) skleja linie details POD skrótem zadania: ewentualne "W kolejce: N" (tylko gdy
  `queued > 0`), potem identyfikator KAŻDEGO wystartowanego zadania, ZAWSZE jako linie OSTATNIE
  (werdykt właściciela: identyfikator nigdy w nagłówku). Wołana z DWÓCH miejsc: `_chatOnToolResults`
  (żywa gałąź `result.started === true`) ORAZ `chat_messages.ts`'s `render_messages` (uwaga 10,
  spec A2-fix - delegacja w tle odtworzona z HISTORII, `tcOutput.started === true`, dawniej
  renderowała się jak zielony wynik z samym "Zadanie", bo ta gałąź w ogóle nie istniała). Test
  czysty na samej funkcji: `chat/backgroundReceipt.test.ts`; okablowanie obu wołaczy:
  `subAgentBlockStatus.test.ts` (2 wywołania `createSubAgentBlock` w `chat_messages.ts` - wynik
  + pokwitowanie w tle, każde z własnym `status:`).
- **`_drawConnectorLines` (`chat_messages.ts`) zostaje na PODWÓJNYM selektorze `.cs-action-row,
  .cs-tile`, mimo że pierwsza rodzina nie ma już żadnego producenta.** Świadomie NIEUSUNIĘTY -
  obrona, nie martwy kod: gdyby coś kiedyś znów wystawiło `.cs-action-row`, łącznik dalej by go
  złapał. Dokładasz kolejny blok na Tile → nic tu nie trzeba zmieniać, selektor już łapie
  `.cs-tile`; dokładasz NOWĄ rodzinę DOM-u (żadną z tych dwóch) → dopisz ją tu też.

**⚠️ `handle_error` DA SIĘ zaimportować i wywołać w AVA** (zweryfikowane empirycznie przy A2, patrz
`handleError.tile.test.ts`) - poprawka nieścisłości do gotchy "Pattern: prototype mixin" wyżej,
która mówi o `chat_streaming.ts` jako CAŁOŚCI jako niemożliwym do zaimportowania w AVA. Ta gotcha
zostaje prawdziwa dla ścieżek, które REALNIE dotykają `MarkdownRenderer`/`Notice` w trakcie
wykonania (streaming markdown, powiadomienia) - `handle_error` żadnego z nich nie woła, więc
atrapa `obsidian` z repo harnessu wystarcza, żeby zaimportować CAŁY moduł (import statyczny
`MarkdownRenderer`/`Notice` na górze pliku sam w sobie nie wybucha) i wywołać tę jedną, gołą
funkcję `.call(fakeThis, ...)` - dokładnie jak `render_messages` z `chat_messages.ts`. Atrapa
`document` globalna z harnessu (`dom-shim.ts`) ma `classList` jako CAŁKOWITY no-op
(`contains()` zawsze `false`) - do weryfikacji KLAS wyrenderowanego kafelka trzeba, jak w
`modules/ui-components/*.test.ts`, podstawić WŁASNĄ, minimalną atrapę `document` (patrz
`handleError.tile.test.ts` dla wzorca). Inne funkcje tego pliku (np. te dotykające
`MarkdownRenderer.render` w trakcie renderu) mogą dalej wymagać strażnika po źródle - nie
zakładaj automatycznie, że KAŻDA funkcja stąd jest testowalna bez sprawdzenia.

### Notatki klikalne wszędzie (2.3.0, spec C "Czat bez ścian"; 2.8.0 linki w odpowiedzi agenta)

Kafelek odczytu/wyszukiwania/listy (`ToolCallDisplay.ts`), link po zapisie
(`chat_streaming.ts`, ok. linii 1433) i mencje `@[Nazwa]` w dymku usera (`chat_messages.ts`'s
`_renderUserText`) otwierają notatki JEDNYM mechanizmem: `createNoteLink`
(`modules/ui-components/noteLink.ts`) + rejestr openera. Od 2.8.0 ten sam otwieracz obsługuje
też wikilinki i linki wewnętrzne (`a.internal-link`, `data-href`) wyrenderowane przez
`renderUntrustedMarkdown` w dymkach asystenta (w trakcie streamu, po zakończeniu i po wczytaniu
rozmowy): `chat_ui.ts`'s `renderView` montuje na `messages_container` jeden delegowany nasłuch
`installNoteLinkDelegation` (klik, Ctrl/Cmd-klik, środkowy przycisk `auxclick` oraz `Enter` na
linku z fokusem; sprawdza zaznaczenie w `docOf(container).defaultView` żeby nie psuć menu Cytuj)
i odpina go razem z `_connectorActivityDetach` w `renderView` i `onClose`.
`makeNoteOpener` w `chat_ui.ts` szuka celu najpierw jako DOKŁADNEJ ścieżki pliku
(`app.vault.getAbstractFileByPath`, więc `Zadanie #1.md`, `Spotkanie: budzet.md`, ukryte `.pkm-assistant/...`
i świeżo zapisane pliki działają, zanim `#` zostanie wzięty za nagłówek), a dopiero potem parsuje
link przez `parseInternalLinkTarget` i szuka przez `app.metadataCache.getFirstLinkpathDest(linkpath, '')`.
Znaleziony plik otwiera wprost: `app.workspace.getLeaf('tab').openFile(dest, { eState: { subpath } })`,
z podścieżką tylko gdy jest narzędnik nagłówka; NIE wywołuje `openLinkText`, który tnie cel na `#`
i przy braku pliku zakłada nową notatkę. Brak celu (albo protokół) daje krótki `Notice`
(`chat.note_link.not_found`, PL/EN) i nic nie tworzy. Wygląd nierozwiązanego
linku dostarcza `untrustedMarkdown.ts` (klasa `is-unresolved`) wraz z regułami w `chat_view.css`.
Podgląd wyniku suba (`SubAgentBlock.ts`, `subTaskStrip.ts`) nadal renderuje treść przez
`textContent`, bez `MarkdownRenderer`.
Sprzątania openera w `onClose` NIE ma - decyzja (recenzja C): jeden
rejestr na plugin, opener zależy tylko od globalnego `app`, dwa widoki czatu dzielą slot;
patrz `modules/ui-components/CLAUDE.md`, sekcja "Linki do notatek", dla uzasadnienia
decyzji o tym, dlaczego ten plik nie deep-importuje `core/utils/obsidianNav.ts` mimo
że ma tam równoważną funkcję (`openNoteInMainTab`). Mencje bez odpowiednika notatki w vaultcie
(agent, osoba) zostają zwykłym, nieklikalnym tekstem badge'a - rozwiązanie idzie przez
`this.app.metadataCache.getFirstLinkpathDest(name, '')`, wołane W WIDOKU (ma `app`), nie w
`noteLink.ts` (nie zna `app`).

### Wiadomości maszynowe jako kafelek systemowy (2.3.0, A3 "Czat bez ścian")

Powiadomienie o wyniku suba z tła (`buildSubTaskNotificationText`, `subTaskNotification.ts`) i
przywołanie agenta po interakcji z artefaktem (`buildSummonMessage`, `modules/artifacts/artifactSummon.ts`)
docierają do rozmowy jako `role: 'user'` - werdykt właściciela: "wszystkie powiadomienia
systemowe mają się różnić wyglądem od wiadomości usera, muszą być zwijalne, i nie mogą pokazywać
żadnych technicznych kwestii". **Zasada nadrzędna: treść dla MODELU zostaje identyczna** (obie
funkcje budujące treść - bez zmian, testy przechodzą bez zmian treści) - zmienia się WYŁĄCZNIE
render w oknie czatu: zamiast dymka `.cs-message--user` doklejany jest kafelek `.cs-tile`
(`role:'system'`) przez `createTile`.

- **Klasyfikator** (`chat/machineMessage.ts`, czysty, zero `obsidian`): `classifyMachineMessage`
  + `buildMachineView`. Kolejność **meta-first, treść-fallback**:
  1. Meta na żywo - `addMessage()`/`RollingWindow.addMessage` rozlewa meta na wierzch wiadomości,
     więc `msg._subTaskNotification === true` / `msg._artifactSummon === true` (ten drugi
     znacznik dokłada `artifactSummon.ts` przez `machineMeta({_artifactSummon:true})`, ten sam
     wzorzec co `_subTaskNotification` w `chat_streaming.ts`) rozstrzygają natychmiast. **Meta
     wygrywa w OBIE strony (uwaga 1, spec A3-fix):** `msg.origin === 'human'` zapisany na żywo
     (`HUMAN_MESSAGE_META`) zwraca `null` PRZED fallbackiem po treści, więc człowiek piszący
     tekst, który przypadkiem zaczyna się od tego samego stałego prefiksu nagłówka co
     powiadomienie maszynowe, dostaje zwykły dymek, nie kafelek systemowy.
  2. Treść (fallback) - meta NIE przeżywa zapisu sesji na dysk (`chat_session.ts`'s
     `_restoredMessageMeta` niesie dalej WYŁĄCZNIE `tool_call_id`/`tool_calls`), więc po
     restarcie Obsidiana jedynym dowodem jest STAŁY fragment nagłówka treści, przed pierwszym
     placeholderem - liczony Z i18n (obu języków), nie z zahardkodowanego literału, żeby zmiana
     tekstu nagłówka w `pl.ts`/`en.ts` nie rozjechała się cicho z klasyfikatorem. Po restarcie
     `origin` nie ma jak przeżyć, więc dla tej ścieżki ryzyko fałszywej klasyfikacji po treści
     zostaje (znana, zaakceptowana granica - prawdopodobieństwo niskie).
  Zwykła wiadomość usera (bez meta, bez znanego nagłówka) zawsze daje `null` - `classifyMachineMessage`
  sprawdza `role === 'user'` jako pierwszy warunek.
  ⚠️ **Status suba (`ok`/`error`, tytuł "padł"/"przerwany") czyta WYŁĄCZNIE linię stanu nagłówka**
  (ta, którą `buildSubTaskNotificationText` buduje z `status` przez `meta`/`meta_with_time` -
  `chat.subagent_notification.status_error`/`status_aborted`), NIGDY treść wyniku (B3 fix,
  recenzja A3-fix: stare `.includes()` na CAŁEJ treści dawało fałszywy "padł w tle" i czerwony
  kafelek dla sukcesu, którego wynik tylko CYTOWAŁ frazę błędu, opisując wcześniejszą, już
  naprawioną awarię). `aborted` ma WŁASNY tytuł (`chat.tile.machine.subtask_aborted`), nie dzieli
  "padł w tle" z `error` - oba nadal kolorują kafelek na czerwono.
- **Trzy miejsca renderują, JEDNĄ implementacją** (`renderMachineTile`, `chat/machineTile.ts` -
  trzeci plik w module, uwaga 5 spec A3-fix): `chat_messages.ts`'s `append_message` (żywa
  wysyłka) i `render_messages` (historia), oraz `chat_streaming.ts`'s `_chatBeforeContinue` (dren
  kolejki wiadomości - QUEUE INJECT renderuje bez przechodzenia przez `append_message`, więc musi
  klasyfikować osobno przez `buildMachineView`). Do A3-fix każde z trzech miejsc miało WŁASNĄ
  kopię tej logiki ("argument cyklu importu jest słaby - trzeci plik importowany przez oba
  mixiny nie tworzy cyklu", recenzja A3); `machineTile.ts` jest importowany PRZEZ oba mixiny
  (`chat_messages.ts` ORAZ `chat_streaming.ts`), więc `chat_messages.ts`'s istniejący import
  `buildBackgroundReceiptText` z `chat_streaming.ts` (patrz sekcja "Kafelki Tile w streamie i w
  historii" wyżej) nie tworzy z nim cyklu - `machineTile.ts` sam nie importuje ŻADNEGO z tych
  dwóch mixinów. `machineTile.ts` sam nie importuje `obsidian`, ale ciągnie go przechodnio przez barrel `ui-components`; w AVA działa dzięki atrapie z preloadu harnessu (`machineMessage.ts` jest naprawdę czysty).
  Dokładasz CZWARTE miejsce, które renderuje wiadomość `role:'user'` z pominięciem
  `append_message`? Sprawdź klasyfikację tam też i wołaj `renderMachineTile` stamtąd - inaczej
  wiadomość maszynowa wraca jako goły dymek z surowym JSON-em.
- **Uwaga 7 (spec A3-fix): `...queued.meta` w `_chatBeforeContinue` (QUEUE INJECT) zostaje
  celowo.** `rw.addMessage('user', injectedText, {timestamp, ...queued.meta})` rozlewa CAŁĄ
  meta zapamiętaną przy kolejkowaniu (`chat/queuedMessage.ts`), nie tylko `origin` - powiadomienie
  suba / przywołanie artefaktu wysłane W TRAKCIE trwającej tury trafiają do TEJ SAMEJ kolejki
  (patrz "Kolejka wiadomości"), więc wiadomość zakolejkowana niesie
  `_subTaskNotification`/`subTaskId`/`_artifactSummon` DOKŁADNIE tak samo jak ścieżka żywa
  (`append_message`). Bez pełnej meta na wierzchu okno traciłoby te znaczniki, a
  `machineMessage.ts` musiałby zgadywać kafelek WYŁĄCZNIE po treści - nawet w TEJ SAMEJ sesji,
  zanim ktokolwiek zapisał ją na dysk (fallback po treści jest pomyślany jako ratunek PO
  restarcie, nie jako droga główna). Tekst dla modelu bez zmian - dotyczy wyłącznie kształtu
  wiadomości w OKNIE.
- **Akcja "Otwórz" na kafelku przywołania artefaktu** (B2 + uwaga 4, spec A3-fix): ścieżka
  notatki jest rozwiązywana PRZY RENDERZE, PRZED budową kafelka (`plugin.artifactStore.read(id)` -
  `renderMachineTile` jest `async`, wołacze już są funkcjami `async`, więc `await` przed
  `createTile` jest tani i deterministyczny - zero migotania przycisku). Sklep zna ścieżkę ->
  przycisk aktywny, klik idzie przez wspólny opener notatek (`openNoteWithRegistry`, jednostka C,
  fallback `plugin.openNote`) i nic więcej (uwaga 4 - **żadnych** skutków
  ubocznych `activateArtifactInChat`, którą stara wersja wołała: bez przypinania artefaktu jako
  aktywnego, bez odsłaniania prawego panelu, bez przełączania widoku czatu - "Otwórz" ma
  otworzyć notatkę, nic więcej). Sklep NIE zna ścieżki (JSON bez `id`, artefakt skasowany między
  wysłaniem powiadomienia a renderem) -> przycisk zostaje WIDOCZNY, ale `disabled`, z tooltipem
  i18n `chat.tile.machine.open_unavailable` (`Tile.ts`'s `TileAction.disabled`/`title`, dodane w
  A3-fix - **poprawka nieścisłości**: wcześniejsza wersja tej notatki twierdziła, że `TileAction`
  nie ma pola `disabled` i jedynym sposobem jest nie renderować przycisku wcale; to było
  nieprawdziwe - `Tile.ts`'s `.cs-tile__actions` jest w `tile.el` od razu, więc wołacz mógł
  ustawić `disabled` bez zmiany `Tile.ts` samego, co A3-fix właśnie zrobił).
- **Details budowane z REALNEJ treści wiadomości**, nie odbudowywane z metadanych - dla
  powiadomienia: wszystko OPRÓCZ pierwszego akapitu (nagłówek, staje się `title`) i OPRÓCZ
  ostatniego akapitu (stopka-instrukcja dla modelu, `chat.subagent_notification.footer` - tekst
  STAŁY bez placeholderów, więc `.endsWith()` jest dokładny w obu językach), OPRÓCZ powtórzonej
  linii stanu na starcie (uwaga 8 - `summary` już ją pokazuje w nagłówku Tile), PLUS identyfikator
  suba jako OSTATNIA linia (uwaga 2 - `chat.tile.sub.background_id`, ten sam klucz i18n co
  pokwitowanie w tle, z meta `msg.subTaskId` albo z drugiej zmiennej nagłówka treści); dla
  artefaktu: sekcje z bloku ```` ```json ```` sparsowane na "✓ tekst"/"○ tekst", BEZ samego bloku
  JSON w widoku. Parsowanie JSON-a zawiedzie ALBO sekcje wypadną puste (uwaga 3, spec A3-fix) =
  details składa się PO LUDZKU z tego, co da się ustalić - `"{tytuł}, {typ}, {status}"`, BEZ `id`
  artefaktu i BEZ frazy akcji DLA MODELU (`"user: {akcja}"` z nagłówka - stary fallback zwracał
  surowy nagłówek w całości, czyli obie te rzeczy user nie ma prawa zobaczyć); brak danych poza
  tytułem -> details to sam tytuł. `id` artefaktu (gdy sklep go zna z samego JSON-a) zostaje
  dostępny OSOBNO w `view.open.artifactId` - fallback details nigdy nie blokuje akcji "Otwórz".

### Dymki 2.3.0 (B, "Czat bez ścian") -> kolumna dymków

Werdykt właściciela: dymek usera ma kolor usera z Ustawień (nie kolor agenta), rozciąga się na
całą szerokość tak jak dymek agenta, a jedyne różnice zostają kolor i margines (rynna po
przeciwnej stronie). Front B (poniżej) wprowadził to jako pierwsze - nazwa agenta zniknęła z
nagłówka, kryształ na starcie zostawał jedynym znacznikiem CAŁEJ SERII, w nagłówku nad pierwszą
wiadomością. Kolejna faza (ten sam spec, "kolumna") poszła dalej i usunęła nagłówek CAŁKOWICIE:
odpowiedź agenta jest dziś kolumną OSOBNYCH boxów (kontener `.cs-message--agent` przezroczysty,
bez tła/ramki/paddingu, tylko `margin-left: var(--cs-bubble-gutter)`), a kryształ siedzi PRZY
KAŻDYM elemencie agenta - każdym kafelku narzędzia/myślenia/sub-agenta i każdym dymku tekstu -
nie tylko raz na serię.

- **Rynna jedną zmienną, po obu stronach.** `--cs-bubble-gutter` (`src/styles.css`, `.cs-root`,
  `22px`) jest zmierzona z dawnego wcięcia agenta i używana identycznie po obu stronach:
  `margin-left` kontenera agenta (kryształ siedzi w tej rynnie, przez `::after` z ujemnym
  `left`) i `margin-right` dymka usera od prawej (mirror). Wartość liczbowa nie zmieniła się
  od frontu B - zmieniło się tylko to, CO ją używa (margines kontenera, nie `padding-left`
  nieistniejącego już nagłówka).
- **Dymek usera używa `var(--cs-user-color, var(--interactive-accent))`**, nie
  `--cs-agent-color-rgb` jak dawniej (`.cs-message--user`, `chat_view.css`): tło
  `color-mix(... 12%, transparent)`, obramowanie 1px `color-mix(... 30%, transparent)`, pasek
  po prawej 3px pełnym `var(--cs-user-color)` (lustro paska `.cs-tile::before`, który stoi po
  LEWEJ tej samej szerokości). `max-width: none`/`width: auto`/`align-self: stretch` zastępują
  dawne `max-width: 72%`/`align-self: flex-start` - dymek usera dziś zajmuje tyle samo miejsca
  co dymek agenta, mniej rynny po przeciwnej stronie.
  Poświata (`box-shadow`), notka kryształu (`::after`) i górny gradient (`::before`) dymka usera
  też liczą kolor z `--cs-user-color` (recenzja B: zielony dymek z czerwoną poświatą agenta był
  regresją wizualną); blok obcięcia kontekstu (`.cs-trim-bubble`) ma osobne reguły dla tych
  trzech, które przywracają kolor agenta.
- **Wyjątek: `.cs-message--user.cs-trim-bubble`** (blok obcięcia kontekstu, ulubiony kafelek
  właściciela, `_renderTrimBlock` w `chat_messages.ts`) nadpisuje tło/obramowanie/marginesy z
  powrotem do stanu sprzed 2.3.0 (agent-color-rgb, `align-self: flex-start`, `margin-right: 0`) -
  specyficzność dwóch klas bije bazową regułę jednej klasy. `.theme-light` ma osobną, trzecio-
  klasową restaurację (`border-color`) z tego samego powodu - bez niej jasny motyw nadpisywałby
  kolor z powrotem na `--cs-user-color` (specyficzność dwóch klas, remis kolejnością w pliku).
  `.cs-tile` (Tile, A1-A3) nie ma klasy `.cs-message--user` [measured, grep], więc nie koliduje.
- **Dymek odpowiedzi agenta (`.cs-message--agent > .cs-message__text`) ma DOKŁADNIE styl,
  jaki miał `.cs-message--user.cs-trim-bubble`** (tło/obramowanie/`border-left`/`box-shadow`
  identyczne, tylko kolor agenta zamiast usera), plus `position: relative; margin: 8px 0;
  padding: 5px 12px` - nadpisuje bazowe `padding: 6px 0 6px var(--cs-bubble-gutter)` z
  `.cs-message__text` (specyficzność dwóch klas bije jedną; NIE zmieniaj bazowej reguły, używa
  jej też dymek usera), plus `::before` z górnym gradientem w kolorze agenta (lustro
  `.cs-message--user::before`). Tekst pusty (`:empty`, streaming tworzy `.cs-message__text`
  ZANIM chunki spłyną; tury z samymi tool callami) dostaje `display: none` - bez tego pusty
  box zostawiałby widoczną ramkę/tło bez treści.
- **Nagłówek serii ZNIKNĄŁ CAŁKOWICIE** (jeden mixin, ten sam wzorzec x3, usunięty z trzech
  producentów): `chat_messages.ts`'s `append_message` i `render_messages`, oraz
  `chat_streaming.ts`'s `_ensureAgentMessageContainer`. Zniknęło razem z nim całe pole stanu
  `_agentHeaderShown` (`chatViewShape.ts` + wszystkie pięć miejsc, które je czytały/pisały:
  `append_message`, `render_messages`, `send_message`, `_ensureAgentMessageContainer`,
  `_chatBeforeContinue` - poprawka nieścisłości, poprzednia wersja tej notatki liczyła cztery;
  dowód: `git grep _agentHeaderShown 3d3b5fdd^`) -
  bez nagłówka to był martwy stan, nic już nie pyta "czy to pierwsza wiadomość serii". Reguły
  CSS `.cs-message__agent-head`/`.cs-message__agent-crystal`/`.cs-message__agent-crystal svg`/
  `.cs-message__agent-name` usunięte (zero producentów, sprawdzone grepem po `modules/`) -
  inaczej niż `.cs-action-row` (sekcja "Kafelki Tile..." wyżej), TEN martwy CSS naprawdę
  wyleciał, bo cała koncepcja nagłówka odeszła, nie tylko jeden markup wariant.
- **Kryształ PRZY KAŻDYM elemencie agenta, przez CSS `::after`, bez zmian w producentach
  kafelków.** Nowa zmienna `--cs-agent-crystal` (`url("data:image/svg+xml,<SVG>")`) jest
  ustawiana INLINE na kontenerze `.cs-message--agent`, w TYCH SAMYCH trzech miejscach co
  `--cs-agent-color-rgb` (`append_message`/`render_messages` w `chat_messages.ts`,
  `_ensureAgentMessageContainer` w `chat_streaming.ts`), przez jedną małą funkcję pomocniczą,
  `agentCrystalCssVar(agent, color)` w NOWYM czwartym pliku mixina, `chat/agentCrystal.ts`
  (ten sam wzorzec co `machineTile.ts` - trzeci plik importowany przez OBA mixiny bez cyklu:
  `chat_messages.ts` już importuje `buildBackgroundReceiptText` z `chat_streaming.ts`, więc
  odwrotny import zamknąłby cykl; `agentCrystal.ts` nie importuje żadnego z dwóch mixinów).
  CSS maluje kryształ pseudo-elementem `::after` na kafelkach (`.cs-tile--agent`,
  `.cs-tile--agent-muted`), na bloku `.cs-ask-user` (naprawa recenzji niezależnej, patrz gotcha
  "Kryształ przy `.cs-ask-user`" niżej) i na dymku tekstu (`.cs-message--agent > .cs-message__text`) -
  `background: var(--cs-agent-crystal) center / contain no-repeat`, `18×18px`, `opacity: 0.8`.
  **Pozioma pozycja (`left`) kompensuje różnicę grubości obramowania**: `calc(-1 * rynna - 1px)`
  dla kafelka (`border: 1px` dokoła) i `calc(-1 * rynna - 3px)` dla dymka/`.cs-ask-user`
  (`border-left: 3px`, nadpisujący TYLKO lewą krawędź bazowego `border: 1px`) -
  `position: absolute` liczy offset od PADDING BOX rodzica (nie od jego zewnętrznej krawędzi z
  obramowaniem), więc grubszy `border-left` przesuwa padding box głębiej i wymaga większego
  ujemnego `left`, żeby WSZYSTKIE trzy kryształy trafiły w TEN SAM x: lewa krawędź kontenera
  agenta minus rynna (22px) [inferred z modelu pudełkowego CSS - offset absolutny liczy się od
  padding edge, nie od border edge].
  **Pionowa pozycja (`top: 9px` kafelek / `top: 7px` dymek / `top: 12px` `.cs-ask-user`) NIE
  wynika z tej samej różnicy `border-left`** (poprawka nieścisłości - poprzednia wersja tej
  notatki twierdziła, że różnica 9 vs 7 wynika z grubości obramowania; `border-left` zmienia
  WYŁĄCZNIE `left`, nigdy pozycję pionową). W pionie liczy się `border-TOP`, ten sam 1px dla
  wszystkich trzech elementów (kafelek ma go dokoła, dymek i `.cs-ask-user` dostają go z
  bazowego `border: 1px`) - różnice `top` to osobno dobrane wartości wizualne (środek kryształu
  na wysokości pierwszego wiersza KAŻDEGO bloku, różny padding-top: dymek 5px, `.cs-ask-user`
  10px), nie wzór z grubości `border-left`. Kafelki systemowe (`.cs-tile--system`) i dymek usera
  NIE dostają kryształu - selektor ich nie łapie.
- **Łącznik (`_drawConnectorLines`, `chat_messages.ts`) kotwiczy dziś na PIERWSZYM i OSTATNIM
  elemencie serii, nie na nagłówku i ostatniej ikonie.** Grupowanie serii (ciąg
  `.cs-message--agent` bez przerwy w DOM) bez zmian. Elementy serii, W KOLEJNOŚCI DOM: każdy
  `.cs-tile--agent`/`.cs-tile--agent-muted`/`.cs-ask-user` (gdziekolwiek zagnieżdżony -
  `querySelectorAll` łapie je niezależnie od opakowania, `.cs-tool-chip-wrap`/
  `.cs-tool-calls-wrapper` przy streamingu) oraz każdy `.cs-message__text` BEZPOŚREDNI dzieckiem
  kontenera agenta; element z `offsetHeight === 0` (pusty dymek, ukryty przez `:empty`) pomijany.
  Jeden element w serii (albo zero) = brak linii. Linia idzie od środka kryształu PIERWSZEGO do
  środka kryształu OSTATNIEGO elementu: x liczony RAZ z pierwszego kontenera agenta
  (`getBoundingClientRect().left` minus realny `marginLeft` z `getComputedStyle`, fallback 22,
  plus 9 - połowa 18px kryształu) - ten sam x wychodzi RÓWNY "lewa krawędź kontenera WIADOMOŚCI
  (`messages_container`) + 25px" (padding kontenera wiadomości, 16px, plus połowa kryształu, 9px
  - rynna KASUJE SIĘ algebraicznie w tej formule, bo wchodzi raz przy pozycji kontenera agenta
  względem `messages_container` i raz jako odjęta wartość w samej formule JS, więc `25px` NIE
  jest pochodną wartości rynny, mimo że rynna bierze udział w wyprowadzeniu); y środka kryształu
  per element = `getBoundingClientRect().top` + 19 dla kafelka (border-top 1 + top 9 + połowa 18)
  albo + 17 dla dymka tekstu (border-top 1 + top 7 + połowa 18, `top: 7px` w CSS) albo + 22 dla
  `.cs-ask-user` (border-top 1 + top 12 + połowa 18). Kolor linii dziedziczony z grupy bez zmian.
- Test behawioralny: `chat/render_messages.bubbles.test.ts` - PRZEPISANY na nowy kontrakt (atrapa
  DOM harnessu, `dom-shim.ts`, ma `style.setProperty`/`getPropertyValue` jako CELOWY no-op dla
  custom properties - `createStyleProxy` - więc test buduje WŁASNĄ, minimalną atrapę elementu z
  prawdziwym `style` Map-em, wzór `render_messages.delegateError.test.ts`). Sprawdza: (1) ZERO
  węzłów `.cs-message__agent-head`/`.cs-message__agent-crystal` w całym drzewie, (2) KAŻDY
  kontener `.cs-message--agent` (nie tylko pierwszy w serii) ma inline `--cs-agent-crystal`
  zaczynające się od `url("data:image/svg+xml,`, zawierające zakodowany `%3Csvg` i dekodujące
  się (`decodeURIComponent`) do stringa z `<svg`; (3) to samo dla dwóch wywołań
  `_ensureAgentMessageContainer` pod rząd (streaming). `chatStreamingDedup.test.ts`'s dedup-guard
  zmienił cel z `cs-message__agent-crystal` (usunięty string) na `--cs-agent-crystal` (ciało
  `handle_chunk` nie ma prawa ustawiać tej zmiennej samo - jedyny producent to
  `_ensureAgentMessageContainer`).
  ⚠️ **Naprawa recenzji niezależnej (3d3b5fdd, punkt 2): powyższe (2)/(3) sprawdzały tylko KSZTAŁT
  wartości, nie CZYJ to kryształ** - mutacja podstawiająca cudzego/stałego agenta
  (`agentCrystalCssVar('Inny', '#000000')`) przechodziła bez zgrzytu. `assertCrystalColor`
  (nowy helper w tym samym pliku) dekoduje SVG i sprawdza literalny `stroke="{hex agenta}"`
  (`CrystalGenerator.generate` maluje nim kontur/linie) - dopisana do WSZYSTKICH istniejących
  asercji kryształu plus dwa nowe przypadki: `_ensureAgentMessageContainer` wywołane dla DWÓCH
  różnych agentów pod rząd (każdy kontener niesie kolor SWOJEGO, nie poprzedniego) i `append_message`
  (TRZECI producent `--cs-agent-crystal`, dotąd bez własnego testu w tym pliku).

### Gotcha: łącznik przerysowuje się po zmianie wysokości, nie tylko przy scrollu/finalizacji (naprawa recenzji niezależnej 3d3b5fdd)

Recenzja punktu "Dymki 2.3.0" wyżej znalazła: `_scheduleConnectorRedraw` był wołany tylko przy
scrollu (`scrollToBottom`) i finalizacji tury (`_finalizeTurn`) - rozwinięcie/zwinięcie kafelka
(`.cs-tile__head`) zmienia wysokość SYNCHRONICZNIE w tym samym zdarzeniu, a łącznik zostawał ze
starą geometrią (kończył się w połowie kafelka albo wystawał w dół); w streamingu linia nie
dociągała do dymka, który właśnie przestał być `:empty`, ani po wstawieniu bloku myślenia/kafelka
narzędzia, aż do końca tury.

- **`chat/connectorActivity.ts` (NOWY, czwarty plik mixina `chat_ui.ts` - ten sam wzorzec co
  `agentCrystal.ts`/`machineTile.ts`) trzyma `_scheduleConnectorRedraw`/`_cancelConnectorRedraw`
  (przeniesione z `chat_ui.ts` bez zmiany zachowania) + dwie nowe funkcje.** Powód przeniesienia:
  `chat_ui.ts` importuje `chat_view.css` jako moduł (`with { type: 'css' }`) - Node/AVA nie
  potrafi tego załadować (`ERR_UNKNOWN_FILE_EXTENSION`), więc NIC importowanego wprost z
  `chat_ui.ts` nie dawało się dotąd przetestować bezpośrednim importem (żaden test tego nie
  robił). ⚠️ **Poprawka (naprawa recenzji niezależnej commitu `caa7affa`): `chat_ui.ts`
  re-eksportuje WYŁĄCZNIE `_scheduleConnectorRedraw`/`_cancelConnectorRedraw`** (te dwie UŻYWAJĄ
  `this`, mają sens jako metody na `ChatView.prototype`) - `onMessagesContainerActivity`/
  `installMessagesContainerActivity` biorą `view` jako jawny argument, nie `this`, więc re-eksport
  całej czwórki (poprzednia wersja tej notatki) lądował dwiema martwymi "metodami" na
  `ChatView.prototype` i w typie `ChatViewLike` (`UiMethods` w `chatViewShape.ts` = `typeof
  uiMethods`, czyli WSZYSTKIE nazwane eksporty `chat_ui.ts`, re-eksporty też) - nikt nie wołał
  `this.installMessagesContainerActivity(...)`. Instalacja w `renderView` woła
  `installMessagesContainerActivity(this)` przez ZWYKŁY import z `connectorActivity.js`, nie przez
  `this.`.
- **`onMessagesContainerActivity(view, ev)`** - decyzja JEDNEGO delegowanego nasłuchu (`click` +
  `keydown` + `animationend`, trzeci typ dopisany w tej samej naprawie, patrz niżej) na
  `messages_container`: zdarzenie z celem wewnątrz `.cs-tile__head` (klik albo Enter/Spacja)
  planuje przerysowanie. Nasłuch kafelka (`Tile.ts`'s `expand()`) odpala się PIERWSZY (bubbling),
  więc samo zaplanowanie PO fakcie wystarcza - `expand()` już zmienił layout zanim ten handler
  dostanie zdarzenie.
- **`installMessagesContainerActivity(view)`** montuje trzy nasłuchy na `view.messages_container`
  i zwraca funkcję odpinającą - wołane w `chat_ui.ts`'s `renderView`, TUŻ PO stworzeniu
  `messages_container`, ten sam wzorzec sprzątania co `installSelectionMenu`/
  `_selectionMenuDetach` (odepnij POPRZEDNI egzemplarz przed zamontowaniem nowego - `renderView`
  potrafi się powtórzyć, `messages_container` powstaje na nowo za każdym razem; pole
  `_connectorActivityDetach` w `ChatViewMixins`, odpięcie też w `onClose`).
- **Streaming (`chat_streaming.ts`'s `_paintStreamFrame`): dwa NOWE, wąskie wyzwalacze**, oba
  strzelają RAZ na RUNDĘ narzędzi (poprawka nieścisłości - poprzednia wersja tej notatki mówiła
  "raz na turę"; `_chatBeforeContinue` zeruje `_currentThinkingBlock`/`_lastPaintedContent` przed
  KAŻDĄ kolejną rundą tej samej tury, więc druga/trzecia runda z własnym blokiem myślenia albo
  własną pierwszą treścią trafia tu ponownie jako "wstawienie"), nie w gorącej pętli
  throttlowanych klatek (throttle i tak woła tę funkcję dziesiątki razy na sekundę):
  1. **Wstawienie NOWEGO bloku myślenia** (gałąź `if (!this._currentThinkingBlock)`) - nowa
     kotwica łącznika, planuje przerysowanie od razu. `updateThinkingBlock` (gałąź istniejącego
     bloku, dopisywanie treści W RAMACH jednej rundy) NIE planuje ponownie - zbiór kotwic się nie
     zmienia.
  2. **Pierwsza niepusta treść dymka** (`!hadTextBefore && frame.text`, `hadTextBefore` liczone Z
     `_lastPaintedContent` SPRZED nadpisania) - dymek traci `:empty` (`display:none`) dopiero
     TERAZ, więc dopiero teraz staje się kotwicą. Rosnący tekst w KOLEJNYCH klatkach tej samej
     rundy NIE planuje ponownie - stały offset od GÓRY dymka (`_crystalCenterY`) się nie
     przesuwa, dlatego `scrollToBottom` niżej i tak dostaje `drawConnectors: false`.
- **`_chatOnToolCallsParsed` (Faza 1, placeholdery kafelków narzędzi)** planuje przerysowanie
  RAZ na rundę (nie w pętli per `tool_call`), TYLKO na aktywnej zakładce (`isActiveTab`) - tura w
  tle nie rusza łącznika widoku, którego user i tak nie widzi.
- ⚠️ **Cztery brakujące wyzwalacze (ważne, naprawa recenzji niezależnej commitu
  `caa7affa`) - zwinięcie bloku myślenia i podmiana kafelka zmieniają wysokość TEŻ poza
  streamingiem.** `finalizeThinkingBlock` (`ThinkingBlock.ts`) woła `expand(false)` - ciało kafelka
  myślenia znika SYNCHRONICZNIE, kafelki niżej podskakują. Poprzednia runda planowała przerysowanie
  tylko w `_finalizeTurn` (koniec naturalny) - trzy INNE ścieżki, które też finalizują blok
  myślenia, zostawały bez przerysowania: `_chatBeforeContinue` (reset kontenera przed kontynuacją
  pętli, w środku rundy), `handle_error` (błąd streamu), `stop_generation` (ręczny Stop - ta
  funkcja NIE liczy `isActiveTab` wcale, więc wywołanie jest tu bezwarunkowe, jak reszta kodu w
  tej gałęzi). Czwarty brak: `_chatOnToolResults` - `toolDisplay.replaceWith(...)` (kafelek błędu
  startuje ROZWINIĘTY, `Tile.ts`, `status:'error'`; bloki sub-agenta mają inną wysokość niż
  placeholder "w toku"; obrazek wygenerowany dokłada własny blok) ZMIENIA wysokość PO KAŻDYM
  wyniku w rundzie - przerysowanie na końcu funkcji (`if (isActiveTab) this._scheduleConnectorRedraw()`),
  raz na całą rundę, nie w pętli per wynik.
- ⚠️ **`handle_error`: przerysowanie w za wąskim warunku (naprawa recenzji niezależnej, dogrywka).**
  Runda opisana w punkcie wyżej wstawiła `_scheduleConnectorRedraw()` TYLKO wewnątrz
  `if (this._currentThinkingBlock)` w `handle_error` - ta sama gałąź `isActiveTab` robi jednak
  ZAWSZE też `current_message_text.empty()` (dymek wraca do `:empty`, znika przez CSS) i wstawia
  kafelek błędu, niezależnie od tego, czy tura miała żywy blok myślenia w locie. Bez bloku
  myślenia łącznik więc nadal kończył się obok nowego kafelka do następnej tury. Wywołanie
  przeniesione na KONIEC całej gałęzi `if (isActiveTab)` (po zwinięciu bloku myślenia, przed
  `_resetPaintTargets()`), bezwarunkowo - ten sam wzorzec co `stop_generation` (już dziś
  bezwarunkowy w swojej gałęzi, patrz wyżej).
- ⚠️ **Animacja wejścia (niskie, naprawa recenzji niezależnej commitu `caa7affa`).**
  `.cs-message--agent`/`.cs-ask-user` wjeżdżają animacją `cs-message-enter` (`translateY(6px) ->
  0`, `chat_view.css`) - nowy wyzwalacz (klik kafelka, pierwsza treść dymka…) strzela w PIERWSZEJ
  klatce animacji, gdy `getBoundingClientRect` liczy jeszcze transform w trakcie, nie pozycję
  końcową, więc kotwica wychodziła do 6px za nisko aż do NASTĘPNEGO przerysowania.
  `onMessagesContainerActivity` dostał trzeci typ zdarzenia, `animationend` (bąbelkuje z
  elementu animowanego do `messages_container` z definicji CSS Animations) - cel wewnątrz
  `.cs-message--agent` albo `.cs-ask-user` planuje przerysowanie.
- Test: `chat/connectorRedraw.activity.test.ts`. `onMessagesContainerActivity` - atrapa DOM
  harnessu (`dom-shim.ts`) ma `addEventListener`/`dispatchEvent`/`closest`/`matches` jako CELOWE
  no-opy [measured, grep w repo harnessu], więc testy wołają funkcję-handler wprost (`ev.target` =
  fake obiekt z WŁASNYM, działającym `closest()`), przez PRAWDZIWY `_scheduleConnectorRedraw` (nie
  mock). ⚠️ **Poprawka (BLOKER-adjacent, naprawa recenzji niezależnej commitu `caa7affa`): mock
  `requestAnimationFrame` musi mieć KOLEJKĘ i ręczny `flush()`, nie wołać callback synchronicznie
  wewnątrz `requestAnimationFrame(cb)`.** Stary, synchroniczny mock (`useSyncRaf`) wołał `run()`
  W ŚRODKU wywołania `window.requestAnimationFrame(run)` - `_scheduleConnectorRedraw` przypisuje
  `this._connectorRedrawCancel` PO tym wywołaniu, więc z synchronicznym mockiem ta linia
  NADPISYWAŁA z powrotem na niepustą wartość to, co `run()` przed chwilą wyzerował -
  `_connectorRedrawCancel` zostawał trwale niepusty po PIERWSZYM udanym zaplanowaniu, więc każde
  KOLEJNE planowanie w tym samym teście było dławione niezależnie od tego, czy kod pod testem
  faktycznie działał (test rozpoznawania klawisza Spacja przechodził, nawet gdyby produkcyjny kod
  Spacji w ogóle nie rozpoznawał - zweryfikowane [measured] tymczasowym sabotażem selektora klawisza
  w trakcie tej naprawy). Atrapa z kolejką odzwierciedla PRAWDZIWY async rAF: `requestAnimationFrame`
  tylko rejestruje callback, `flush()` odpala zakolejkowane na żądanie testu - kolejność w
  `connectorActivity.ts` (przypisanie `_connectorRedrawCancel` PO wywołaniu rAF) NIE jest wyścigiem
  w runtime, bo prawdziwy rAF jest zawsze asynchroniczny (wyścig istniał WYŁĄCZNIE w starym mocku
  testowym). Grupa 2 (`_paintStreamFrame`/`_chatOnToolCallsParsed`) TĄ SAMĄ techniką - PRAWDZIWY
  `_scheduleConnectorRedraw` + `_drawConnectorLines` jako licznik (poprzednia wersja stubowała
  `_scheduleConnectorRedraw` samo wywołanie, co dowodziło tylko, że produkcyjny kod ZAWOŁAŁ
  schedulera, nie że cokolwiek się przerysowało - regresja w samym schedulerze przeszłaby bez
  zgrzytu). Testy negatywne dostały krok pozytywny w TEJ SAMEJ fixturze (klik poza nagłówkiem →
  potem na nagłówku; pusta klatka → potem z tekstem; zakładka w tle → potem aktywna) - sam pusty
  test negatywny przechodzi też wtedy, gdy funkcja pod testem nic nie robi (kontrola z `CLAUDE.md`
  głównego repo, "Testy: zachowanie, nie implementacja"). Osobny test koalescencji: dwa planowania
  PRZED jednym `flush()` → jedno przerysowanie.
  Geometria linii (pozycje x/y) weryfikuje wyłącznie pomiar na żywo w Obsidianie - atrapa DOM nie
  ma silnika layoutu (`getBoundingClientRect` zwraca zera).

### Gotcha: kryształ przy `.cs-ask-user` (naprawa recenzji niezależnej 3d3b5fdd, dokończona po recenzji `caa7affa`)

`.cs-ask-user` (blok pytania `ask_user`) siedział w `.cs-tool-calls-wrapper` kontenera agenta jako
JEDYNY element kolumny bez kryształu i bez bycia kotwicą łącznika - werdykt właściciela ("każda
rzecz od agenta" ma kryształ) go pomijał. O ZAGNIEŻDŻENIU `.cs-ask-user` W `.cs-message--agent`
(kluczowe dla całej reszty tej notatki) decyduje `chat_streaming.ts`'s `_chatOnToolCallsParsed`
(dokleja blok zwrócony przez `_renderAskUserBlock` do `toolCallsContainer` wewnątrz kontenera
agenta) - **poprawka nieścisłości (dogrywka recenzji niezależnej)**: poprzednia wersja tej
notatki przypisywała tę decyzję `chat_popovers.ts` - błędnie. Błędnie przypisujący komentarz
siedział w `chat_view.css` (commit `caa7affa`, ówczesne linie ok. 1027-1029: "`.cs-ask-user`
renderuje się ZAWSZE zagnieżdżony w `.cs-message--agent` (patrz `chat_popovers.ts`)"), NIE w
samym `chat_popovers.ts` - `git grep caa7affa` na tym pliku daje ZERO trafień, plik nigdy nie
był tym commitem dotknięty. `chat_popovers.ts`'s `_renderAskUserBlock`
buduje WYŁĄCZNIE ODPIĘTY div, bez rodzica - o miejscu w drzewie nie wie nic. Naprawa jest czysto
CSS (plus jedna linijka w `_drawConnectorLines`, patrz niżej), ZERO zmian w `chat_popovers.ts`
(zmienna `--cs-agent-crystal` już jest ustawiona na kontenerze `.cs-message--agent` - custom
properties dziedziczą się w dół DOM-u automatycznie).

- `.cs-ask-user::after` MIAŁ kiedyś własny, starszy wygląd (romb-dekoracja: `border`, `transform:
  rotate(45deg)`, `background` stałym kolorem) - USUNIĘTY (poprawka nieścisłości: poprzednia
  wersja tej notatki mówiła "nowa reguła zeruje border/transform", czyli że stara reguła
  ZOSTAJE; naprawa recenzji `caa7affa` ją usunęła zamiast zerować drugi raz - selektor kryształu
  (`.cs-message--agent .cs-ask-user::after`, DWIE klasy) jest bardziej specyficzny niż był stary
  (`.cs-ask-user::after`, JEDNA klasa) i WYGRYWAŁ go zawsze, bo `.cs-ask-user` renderuje się
  ZAWSZE zagnieżdżony w `.cs-message--agent`). **Poprawka nieścisłości (dogrywka recenzji
  niezależnej):** poprzednia wersja tego zdania twierdziła, że romb "nigdy nie był faktycznie
  widoczny, więc to był martwy kod, nie dekoracja do zachowania" - nieprawda. Do commitu
  `caa7affa` `.cs-ask-user::after` miał TYLKO tę jedną, starą regułę (jedna klasa, nic jej nie
  przebijało specyficznością) - romb BYŁ widoczny. `caa7affa` dopiero dołożył bardziej
  specyficzny selektor kryształu na tym samym pseudo-elemencie - od tego commitu romb przestał
  wygrywać kaskadę. To zmiana WYGLĄDU (romb zastąpiony kryształem agenta), nie martwy kod od
  początku - sam kryształ był wtedy jeszcze niewidoczny z INNEGO powodu (BLOKER
  `overflow: hidden`, patrz niżej), naprawionego dopiero commitem kończącym tę rundę recenzji.
- ⚠️ **BLOKER (naprawa recenzji niezależnej commitu `caa7affa`): kryształ był CAŁKOWICIE
  przycięty.** `.cs-ask-user` ma bazowo `overflow: hidden` (powód nieudokumentowany w historii
  repo śledzonej tym repozytorium - poprzedza commit startowy `287301c`; [inferred z geometrii]:
  jedyny inny bezpośredni potomek na `position: absolute` był stary romb `::after` przy
  `left: -2px`, usunięty wyżej - `overflow: hidden` chował jego 2px wystający skrawek pod
  krawędzią; `::before`, gradient na górze, mieści się w całości w pudełku, więc nie potrzebował
  clippingu), a krysztal (`::after`, pozycja niżej) siedzi w UJEMNYM `left` POZA własnym
  pudełkiem `.cs-ask-user` - bez nadpisania `overflow` był więc przycięty do zera, niewidoczny.
  Naprawa: `.cs-message--agent .cs-ask-user { overflow: visible; overflow-wrap: anywhere; }`
  (`chat_view.css`) - nadpisanie ścisłe w kontekście kolumny agenta (ta sama wygrana
  specyficzności jak wyżej), nie zmiana bazowej reguły `.cs-ask-user` samej (`.cs-ask-user` poza
  kontekstem `.cs-message--agent` teoretycznie nadal miałby `overflow: hidden` - dziś
  nieosiągalne w praktyce, bo blok renderuje się ZAWSZE zagnieżdżony).
  ⚠️ **Poprawka nieścisłości (dogrywka recenzji niezależnej):** poprzednia wersja tego akapitu
  twierdziła, że "żadne dziecko `.cs-ask-user` nie polega na obcinaniu przez rodzica" - fałsz.
  `overflow: hidden` do tej pory przycinał TEŻ długi tekst (`__question`/`__context`/`__answer`,
  etykiety opcji) bez żadnego łamania - żaden element w tym łańcuchu nie miał
  `overflow-wrap`/`word-break`, więc długa ścieżka albo URL w pytaniu wychodziłby za prawą
  krawędź i dawał poziomy pasek na liście wiadomości. Stąd `overflow-wrap: anywhere` w TEJ SAMEJ
  regule, obok `overflow: visible`. `.cs-ask-user__input` (`width:100%` + padding + border)
  zostaje bezpieczny bez własnej poprawki, bo Obsidian ma globalnie
  `* { box-sizing: border-box }` [measured na żywo 24.09 przez właściciela projektu] - reszta
  dzieci (`__head`/`__options`/`__opt` itd.) ma własny, wewnętrzny układ bez przekraczania
  bazowego `border-radius: 2px`, teraz też bez polegania na obcinaniu tekstu przez rodzica.
- Pozycja: `.cs-ask-user` ma TEN SAM wzorzec obramowania co dymek tekstu (`border: 1px` bazowo,
  `border-left: 3px` nadpisujące tylko lewą krawędź) - ta sama korekta `left` co dymek
  (`calc(-1 * rynna - 3px)`). `top: 12px` (zamiast dymka `7px`) to hand-tuned wartość pod
  większy padding-top bloku (10px vs 5px dymka) - `_crystalCenterY` liczy dla niego offset 22
  (border-top 1 + top 12 + połowa 18).
- `_drawConnectorLines`'s selektor kotwic rozszerzony o `.cs-ask-user` (obok
  `.cs-tile--agent`/`.cs-tile--agent-muted`) - blok pytania jest dziś pełnoprawną kotwicą
  łącznika, tak jak kafelek.

### Gotcha: arkusz czatu wchodzi przez `adoptedStyleSheets`, bije `<style>` w `<head>`

`chat_view.css` trafia do dokumentu przez `import chat_view_styles from '../chat_view.css' with
{ type: 'css' }` (`chat_ui.ts`) + `adoptSheet(chat_view_styles)` (`modules/crystal-soul/`) -
czyli `CSSStyleSheet` w `document.adoptedStyleSheets`, nie zwykły `<style>`/`<link>` w `<head>`.
Przy RÓWNEJ specyficzności arkusz adoptowany bije arkusz z `<head>` (adopted stylesheets liczą
się jako ostatnie w kaskadzie) - to odkryto empirycznie przy podglądzie na żywo tej jednostki:
reguła w `<style>` o tej samej specyficzności, którą normalnie kolejność w pliku by wygrała,
przegrywała z regułą stąd. Dopisujesz regułę, która ma konkurować z czymś wstrzykniętym przez
Obsidian albo inny plugin jako `<style>`? Licz się z tym, że wygrywasz przy remisie
specyficzności niezależnie od kolejności w pliku - podnieś specyficzność selektora, jeśli
naprawdę potrzebujesz przegrać.

### Zaznaczanie i menu cytatu (2.3.0, spec D "Czat bez ścian")

Werdykt właściciela (dosłownie): "Nie mogę zaznaczyć tekstu i go np. skopiować, a jak już przy
tym jesteśmy to możesz przy okazji zrobić 'dodaj jako kontekst': czyli dodaje się jako
załącznik, a druga opcja to cytuj i kopiuje się to do chatu jako cytat."

- **Diagnoza (zrobiona na żywo w Obsidianie właściciela, [measured]):** łańcuch przodków
  `.cs-message__text` dziedziczył `user-select: none` od samego `body` (Obsidian ustawia to
  domyślnie). Naprawa jest CSS, nie JS - `.cs-message__text`, `.cs-tile__body`, `.cs-ask-user`,
  `.pkm-compression-text`, `.cs-trim-details` (`modules/chat/chat_view.css`) dostają
  `user-select: text` / `-webkit-user-select: text`. Nagłówki (`.cs-tile__head`,
  `.cs-message__meta`, kryształy/etykiety serii) zostają bez zmian - kryteria akceptacji
  dotyczą wyłącznie TREŚCI, nie etykiet. Jedyny WŁASNY `user-select: none` w CSS czatu sprzed
  tej zmiany siedzi na `.cs-action-row__head` (rodzina martwa od A2, patrz sekcja "Kafelki Tile
  w streamie i w historii" wyżej) - nietknięty.
- **Menu na zaznaczeniu na desktopie** (`chat/selectionMenu.ts`): nasłuch `mouseup` i `keyup`
  (Shift+strzałki) na `messages_container`; gdy `window.getSelection()` jest niepuste i
  zakotwiczone wewnątrz `.cs-message__text` lub `.cs-tile__body` - pokazuje `div.cs-selection-menu`
  (`position: absolute` w `messages_container`, nad ostatnim `range` przez
  `getBoundingClientRect`) z trzema przyciskami: `chat.selection.copy` ("Kopiuj"),
  `chat.selection.context` ("Dodaj jako kontekst"), `chat.selection.quote` ("Cytuj"). Menu
  znika: klik poza (`document.mousedown`, capture), `Escape` (`document.keydown`), scroll
  kontenera, albo po samej akcji (kopiuj/kontekst/cytuj sprzątają po sobie i czyszczą
  `window.getSelection()`).
  - **Kopiuj:** sprząta menu i zaznaczenie od razu, następnie `navigator.clipboard.writeText(text)`;
    potwierdza sukces przez `showCrystalNotice` (`chat.selection.copied`, `type:'success'`, 2 s),
    a odmowę przez `chat.selection.copy_failed` (`type:'error'`, 4 s).
  - **Dodaj jako kontekst:** `attachmentManager.addTextAttachment({ name: 'Cytat z czatu ' +
    HH:MM + '.md', text })` - patrz `modules/ui-components/CLAUDE.md`.
  - **Cytuj:** `quoteText(sel)` (pure - każda linia dostaje prefiks `> `, plus jedna pusta
    linia na końcu). `afterAction()` najpierw czyści menu i zaznaczenie, potem
    `insertAtCursor(textarea, text)` (pure) wstawia cytat w `input_area`, a `handleInputResize()`
    i fokus przenoszą kursor na koniec; czyszczenie po wstawieniu cofało kursor na pozycję 0.
  - `quoteText`/`insertAtCursor` oraz `installSelectionMenu` są testowane w
    `chat/selectionMenu.test.ts` na lokalnej atrapie elementów i zaznaczenia.
- **Montaż w `renderView`, odpięcie w `onClose` (`chat_view.ts`).** `chat_ui.ts`'s
  `renderView` woła `this._selectionMenuDetach?.(); this._selectionMenuDetach =
  installSelectionMenu(this, { isMobile: Platform.isMobile });` - odpina POPRZEDNI egzemplarz przed montażem nowego (`renderView`
  potrafi się powtórzyć w cyklu życia jednego widoku, patrz wołacze w `chat_view.ts`, a
  `messages_container` powstaje na nowo za każdym razem - bez tego odpięcia nasłuchy na
  `document` by się mnożyły przy każdym kolejnym renderze). Pole `_selectionMenuDetach`
  (`(() => void) | null`) żyje w `ChatViewMixins` (`chat/chatViewShape.ts`). Odpięcie przy
  ZAMKNIĘCIU widoku jest wpięte w `onClose` (`modules/chat/chat_view.ts`): bez tego każda
  zamknięta instancja widoku zostawiałaby parę nasłuchów na `document` trzymającą cały widok
  w pamięci. `chatViewClose.test.ts` wywołuje ciało `onClose` ze źródła i sprawdza realny helper
  zamykający popup. Wymiana MentionAutocomplete jest pokryta zachowaniem helpera
  `inputLifecycle.ts`, bo `renderView` buduje cały widok i importuje CSS.

---

### Sub-agent outcome w czacie

Blok delegacji bierze `selection` z wyniku, a pasek pokazuje źródło wyboru w
podpowiedzi. Stare pojedyncze wywołanie bez `selection` używa argumentów; dla starej
listy bez wyboru widok nie zgaduje powodu. Parser częściowej tury rozpoznaje obecne
i dawne statusy nierozstrzygniętego narzędzia w PL i EN.

- Czysty model wyniku z `modules/sub-agents` jest wspólnym źródłem klasyfikacji końca, kompletności i efektów dla paska oraz ramek wyniku. Ramki używają jego wyboru dorobku, a pasek zachowuje osobne reguły legacy. Adapter widoku przekazuje `thread` jawnie: `reusable` z niepustym `sub_id` tylko wtedy, gdy ma dowód wielokrotnego wątku; `single` dla pojedynczej delegacji; `unknown`, gdy historia nie zawiera dowodu. Nie wolno wyprowadzać wielokrotności z `task_id`, `threadId`, outcome ani samego istnienia wątku.
- `getStripStateLabelParts` zwraca klucz przyczyny i opcjonalny osobny klucz kompletności. `buildSubTaskResultModel` klasyfikuje outcome, wybiera pełny materiał i efekty oraz zwraca błąd oddzielnie. Pasek przycina wynik do podglądu dopiero po użyciu wspólnego modelu; wiersz nadal pokazuje te same stany i sekcje.

- `chat/subAgentCallView.ts` rozstrzyga czysto, czy placeholder, wynik i historia używają bloku sub-agenta czy chipa. `delegate` pozostaje blokiem; `sub_agent` blokuje tylko akcję `task` z pokwitowaniem `started` albo z `outcome`, a odmowa bez tych pól zostaje chipem.
- `chat_streaming.ts` i `chat_messages.ts` współdzielą tę decyzję. `sub_agent task` używa tego samego buildera opcji co `delegate`; pokwitowanie w tle zachowuje `task_id` jako ostatnią linię szczegółów. Pozostałe akcje korzystają ze statusu `toolResultStatus`.

- `buildSubTaskNotificationText` (`chat/subTaskNotification.ts`) używa `outcome.end` i `outcome.completeness` do stałej linii stanu. `unconfirmed` pokazuje wynik i informację o braku sprawdzenia wobec zlecenia, `partial` pokazuje zakaz raportowania jako wykonanego i dorobek z `result.handoff`, następnie `partial.text` albo `result.text`, a `empty` podaje powód końca. Efekty są podawane dla `partial` i `empty`. Bieg bez `outcome` zachowuje dawną treść. Wszystkie nowe komunikaty mają klucze `chat.subagent_notification.*` w `core/i18n/pl.ts` i `en.ts`.
- Wynik blokującego `delegate` składa `buildDelegateBlockOptions` (`chat/delegateBlockView.ts`), używany przez `chat_streaming` i `chat_messages`. Błąd z `partial_result` zachowuje narzędzia, szczegóły, zużycie i rzeczywisty czas. Nazwa suba może pochodzić z `result.aspect`, a tekstowe zwrotki starszych sesji zachowują odpowiedź.
- `matchTabForOrigin` sprawdza kolejno `tabKey`, `sessionPath`, a następnie pierwszą zakładkę agenta tylko dla zleceń bez ścieżki sesji. Dostawca przekazuje `ChatTab.sessionPath` obok `_tabKey`.

### Ramki wyniku S4b

- Pokwitowania są rozliczane osobno według ID biegu, po dodaniu ramki wyniku; aktualizacja zachowuje kotwicę przewijania i pozostałe rozwinięcia, a przeniesienie fokusu na wynik nie przewija historii.
- `chat/subAgentResultView.ts` jest jedynym adapterem do ramki wyniku dla `delegate`, `sub_agent task` i powiadomienia w tle. Przekazuje jawne `thread`: `reusable` wymaga niepustego `sub_id`, `single` jest jawne, a brak dowodu to `unknown`. `task_id`, `threadId` ani cytowana instrukcja nie dowodzą możliwości kontynuacji. Etykiety oraz sekcje pochodzą z `buildSubTaskResultModel` w barrelu `sub-agents`.
- Blok delegacji przenosi outcome, efekty, handoff, `partial_result` i `partial.text` do adaptera. Lista `outcome.effects` ma pierwszeństwo przed zbiorczymi efektami wątku, które dostarczają dopasowane metadane `expectedCheck`. Osobna lista jest fallbackiem, gdy outcome nie ma własnej listy, jak w wyniku blokującego delegate. Starszy wynik bez `outcome` zachowuje dotychczasowy render. Wynik i błąd mają osobne sekcje.
- Powiadomienie w tle przekazuje `_subTaskResult` w meta wyłącznie dla renderera, budowane z oryginalnego taska: osobno `outcome`, `result` (tekst i handoff), `partial`, `error`, efekty z `expectedCheck` oraz jawny `thread`. Dzięki temu tekst błędu złożony z partial na wejściu modelu nie dubluje dorobku w ramce. `reusable` i `sub_id` są ustawiane tylko wtedy, gdy powiadomienie zawiera instrukcję `reusable_thread`; brak dowodu nie jest wyprowadzany z `task_id` ani `threadId`. Meta pozostaje przy wiadomości także po włożeniu do kolejki czatu. Tekst dla modelu z `buildSubTaskNotificationText` przy pustym wyniku `failed` zawiera konkretną przyczynę błędu. Po odtworzeniu historii odtwarzamy z nagłówka i linii stanu wyłącznie zakończenie oraz kompletność. Body pozostaje tekstem: cytowana fraza błędu nie staje się błędem, a akapit podobny do efektu nie staje się faktem. Systemowe zdania o niepełnym lub niesprawdzonym wyniku są pomijane jako materiał. Instrukcja `reusable_thread` jest dowodem tylko w końcowej pozycji przed stopką i z zabezpieczeniem trzech znaków nowej linii. Cytat w materiale nie daje tej informacji.
- Zarówno świeża ramka powiadomienia, jak historia sprawdza dostępność wątku w bieżącym rejestrze tym samym resolverem: kontynuacja wymaga wątku `idle` z `reusable`. Komunikat o pustym wyniku nie jest materiałem biegu.
- `render_messages` porównuje identyfikatory pokwitowań `started` z późniejszymi prawidłowymi powiadomieniami. Powiadomienie usuwa duplikat pokwitowania; jeśli task istnieje, o stanie „w toku” decyduje jego status, więc zakończony bieg pozostaje zakończony także podczas kolejnego biegu wątku. Bez taska faza wątku `queued` albo `running` oznacza stan „w toku”; brak obu oznacza zakończoną ramkę o restarcie. Zakończony wątek bez zachowanego taska pokazuje niedostępność wyniku, nie zielony sukces. Historia pokazuje tylko zapisany materiał i fakty, bez dopowiadania handoff, braków ani efektów, których nie zapisano.
- Wąski panel zawija nagłówek i ścieżki, a sekcje opierają kolory na zmiennych Obsidiana.
- Stop przy zamknięciu zakładki i widoku czatu podaje `requestStop(id, 'system')`. Przycisk Stop w pasku zachowuje domyślnego nadawcę `user`.

---

## Powiązane

- [`modules/memory/CLAUDE.md`](../memory/CLAUDE.md) - `AgentMemory` (przez agentManager),
  `RollingWindow`/`Summarizer` są lokalne w chat mimo że koncepcyjnie żyły kiedyś w memory;
  format pliku aktywnej sesji, `brain/pending_rescue/`
- [`modules/artifacts/CLAUDE.md`](../artifacts/CLAUDE.md) - chat renderuje Plan + Todo z
  artefaktów
- [`modules/agent-loop/CLAUDE.md`](../agent-loop/CLAUDE.md) - `runAgentLoop`, backstop, Stop w
  trakcie finalnego strzału
- [`modules/sub-agents/CLAUDE.md`](../sub-agents/CLAUDE.md) - `SubTaskRegistry`,
  `SubTaskNotifier`, `postMessage`/`requestStop`
- [`modules/tools/CLAUDE.md`](../tools/CLAUDE.md) - `DelegateTool`, `max_parallel_delegations`,
  timeouty narzędzi


U3: `ChatTurnPartialState` synchronously adds one system receipt to the frozen owner RollingWindow, updates it by revision and observes queued `appendSessionEvent` persistence to the captured path. Snapshot masking uses `maskSensitiveDeep(..., { redactUrlCredentials: true })` from `core/index.js` without JSON round-tripping so values with `\n` or `"` stay valid and sensitive field names stay masked. Native turn AbortSignal preserves the first cause; turnId and frozen tab key protect newer turns from late callbacks. The machine classifier recognizes `loop_partial` from metadata or its localized system header.

**Paragon przerwanej tury jest w pliku raz.** Po Stopie pętla ogłasza ten sam stan dwa razy, a różni go tylko
doliczone zużycie: `publish` porównuje treść bez `usage` i `revision` i nie dopisuje powtórki. Zdarzenie niesie
`message_id` wiadomości z okna, więc edycja albo usunięcie zdejmuje paragon także z pliku. Zmiana stanu (limit
rund, potem Stop w trakcie syntezy) nadal daje drugi wpis, bo pierwszy chroni dorobek przed zabiciem aplikacji;
czytnik pokazuje ostatni (`modules/memory/CLAUDE.md`).

Partial tiles carry `_loopPartialHasToolResults` while live. After history restoration drops metadata, `buildMachineView` checks localized tool receipt headings and their retained previews in the content. A Stop without tool results has an empty tile summary, even if an older receipt still contains the former unconditional disclaimer.
# Pytania subów w tle

Pasek odświeża się także po zdarzeniu `question:clock`, więc zmiana pauzy nie czeka na kolejną klatkę. Render historii i `append_message` korzystają z danych zadania w rejestrze lub zapisanego terminalnego pytania, a kafelek bezpośredniego wyniku narzędzia ze zwrotki zawierającej `question`.

Notifier przekazuje czatowi także pytania. Auto-tura wymaga aktywnej sesji właściciela,
wolnego czatu i przejścia tych samych bramek co wynik. Claim jest potwierdzany po
synchronicznym dopisaniu wiadomości do okna, a pytanie przed dopisaniem jest ponownie
sprawdzane w rejestrze. Metadane niosą identyfikator pytania i właściciela.
Przyjęcie rejestruje uchwyt przerwania przed oczekiwaniem na render i zapis; zamknięcie
widoku zatrzaskuje go, a przerwana tura nie uruchamia modelu. Uchwyt przygotowania jest
adresowany zamrożonym kluczem zakładki, więc dwie sesje tego samego agenta nie nadpisują
swoich uchwytów; zamknięcie widoku zatrzymuje wszystkie przygotowania. Rezerwacja blokuje zwykłą
wiadomość tylko w sesji właściciela podczas przygotowania; po przekazaniu do stanu tury
nie blokuje innych sesji.

Przy zamknięciu zakładki uchwyt jej przygotowania jest przerywany po kluczu zakładki.
Zakładka odtworzona przez `_initTabs` przejmuje przygotowanie lub strumień bez zakładki w swoim oknie; rejestracja strumienia zachowuje przypisaną zakładkę, uchwyt przerwania i pusty klucz tury. Zwolnienie ostatniej pracy bez zakładki gasi stan generowania widoku, jeśli jego aktywne okno i zakładka nie mają innej pracy. Stop przyjmuje także jawny pusty klucz, a zwolnienie usuwa taki wpis mapy.
Zamknięcie zakładki oddaje jej kolejkę do pola; kolejka innej zakładki pozostaje.
Kontekst aktywnego strumienia jest kluczowany zamrożonym kluczem zakładki, a identyfikator
tury chroni jej następcę przed spóźnionym sprzątaniem.

Powiadomienie o pytaniu suba jest osobnym kafelkiem: klasyfikator rozpoznaje także zapisany tekst PL/EN, pokazuje nazwę, zadanie z rejestru (albo jego identyfikator) i pytanie. Wynik niesie terminalne `question` w metadanych i w zdarzeniu sesji zarówno w auto-turze, jak w wyniku pobranym w trakcie tury. Po odczycie historii pytanie pozostaje dostępne także przy pustym rejestrze. Powód i tekst pytania są osobną sekcją powiadomienia dla modelu, poza limitem dorobku.

Kafelek powiadomienia o pytaniu suba oraz zwinięty kafelek odpowiedzi prowadzącego używają statusu `attention`. Adapter ustala ten status, tytuł i znacznik ramki wyniku z otwartym pytaniem; pełne pytanie trafia do osobnego bloku. Adapter i powiadomienie dla modelu usuwają z początku surowego materiału wyłącznie dokładną `question.note` przekazaną przez runnera, raz i wraz z następującymi pustymi liniami. Bez notki nie zgadują jej treści. Powiadomienie dla modelu umieszcza sekcję z powodem i pełnym pytaniem po efektach; długość w znaczniku zamykającym pozwala odczytać ją od końca, bez szukania granicy w treści. Fallback historii nie usuwa notki na podstawie tekstu i czyta sekcję pytania tylko dla wyniku częściowego lub pustego i przy wyróżnionej granicy stopki. Cytaty w materiale nie są sekcją. Wyniki narzędzi pozostają, a błędy i zatrzymanie bez pytania zachowują status błędu.

Decyzja: po `cancelled` (Stop) kafelek nie pokazuje otwartego pytania ani instrukcji wznowienia, a model dostaje pytanie w sekcji powiadomienia.

P3 - `stop_generation` (ręczny Stop) i `stop_all_turns` korzystają ze wspólnego `stopSubTasksForOwners` w `turnAbort.ts`. `ChatStreamContext.origin` przechowuje zamrożoną tożsamość tury również po zmianie sesji na obiekcie zakładki. Pełna tożsamość sesji trafia do `registry.requestStopForOwner`; dostępna ścieżka i epoka mają pierwszeństwo przed kluczem zakładki. Stare wpisy bez pełnego właściciela zachowują dopasowanie po tabKey lub agentName. `_drainSuppressed` jest ustawiane przed callbackami Stopu, więc synchroniczny późny wynik nie uruchamia samoczynnej tury. Naturalna finalizacja tury nie zatrzymuje tła. Test `chat_streaming.queuedStop.test.ts` sprawdza rzeczywisty notifier, izolację epoki i brak samoczynnego send_message.


P6 - obie ścieżki `_restoreActiveSession` importują `parsed.subTaskHistory` do rejestru
z właścicielem ustalonym z agenta, ścieżki i epoki odczytanego pliku. Sesja zawierająca
wyłącznie poprawną historię drzewa zachowuje zakładkę również po ponownym restore;
nie dopisuje się sztucznych wiadomości do RollingWindow. Import nie uruchamia modeli,
powiadomień, pytań ani zgód. Brak nowych rekordów zachowuje zachowanie starszych sesji,
w tym terminalne pytanie w treści i pusty rejestr. `chat/chat_session.test.ts` sprawdza
obie ścieżki, idempotencję i historię queued/running po restarcie. Restore odświeża istniejący
pasek po związaniu zakładki z odczytaną epoką; renderer drzewa bez zmian.

### Drzewo na pasku subów (P7, makieta 2.4.4)

`subTaskStrip.ts` korzysta z `buildStripTreeModel` przez barrel sub-agents. Przy
rzeczywistej relacji rodzic–dziecko pokazuje pionowe wiersze, zagnieżdżone gałęzie
z łącznikami, strzałki, `+N`, podsumowanie i dymek kolejki. Układ i kolory drzewa
są wyłącznie w `src/styles.css` (`pkm-substrip*`, zmienne motywu Obsidiana).
Płaska lista zachowuje stary DOM, klasy, opisy, próg podsumowania i style.
Zwinięcia oraz widoczność dymków żyją w WeakMap per kontener i właściciel zakładki
(agent/ścieżka/epoka); odświeżenie i przełączenie zakładki ich nie zeruje.
Strzałka działa niezależnie od otwierania szczegółów. Zwinięte potomstwo nie pokazuje
swojego szczegółu. Focus wraca do właściwej strzałki, informacji lub Stopu.
Stop przy rodzicu wysyła `requestStop(id, 'user')` do jego konkretnych biegów,
aby P3 objął także potomków wcześniejszego, zakończonego biegu tego wątku.
Pytanie w szczególe wnuka pokazuje jego rodzica zamiast prowadzącego.
Testy: `chat/subTaskStrip.test.ts` — klasy, teksty, interakcje, izolacja widoków,
Stop na prawdziwym rejestrze oraz literalny DOM płaskiej listy z HEAD `882d8b7`.

## 2.4.5 P1 - osobna projekcja rozmowy

`RollingWindow.parentConversation` zbiera czysty tekst przed kompresją; nie czyta
`conversationSummary`. `clear()` wymienia projekcję. Tura przechwytuje jej referencję razem
z oknem przed przygotowaniem promptu, więc nowa epoka na tym samym oknie nie podmienia źródła.
`send_message` przekazuje `parentConversationText` sprzed załączników i rozwinięcia wzmianek tylko
dla człowieka; wiadomość maszyny wchodzi do projekcji własną treścią (nie udaje źródła człowieka).
Pisze też opcjonalne JSON `parent_conversation_text: {text}` w evencie user. Restore przekazuje
pole z parsera przed addMessage/kompresją. Legacy user bez osobnego źródła pomijamy w projekcji
z licznikiem i `truncated`, zachowując dotychczasową historię modelu. Pusty tekst jest celowy
(np. sam obraz), nie oznacza zgody na użycie content. Metadane nie wychodzą do API modelu.
`_chatExecuteToolCall` tworzy snapshot wyłącznie dla delegate z projekcji i origin zamrożonej
tury oraz `chatModel.providerId`, z bieżącym `assistantText` poza store. Nie czyta aktywnej
zakładki/pamięci. Testy: `chat_streaming.parentConversation.test.ts` (pełne send_message,
PDF/image/wzmianki, dwie zakładki jednego agenta, reset epoki, późne dopiski), `chat_session.test.ts`
(round-trip), `../sub-agents/ParentConversation.test.ts` (kompresja). UI pozostaje poza P1.

## 2.4.5 P5 - oznaczenia rozmowy rodzica

`chat/parentConversationView.ts` zamienia metadane biegu na wspólny opis UI dla
`delegateBlockView`, pokwitowań live/restore, końcowych powiadomień `machineMessage`
i płaskiego/drzewiastego `subTaskStrip`. Pending pokazuje „z rozmową - oczekuje” i nie
potwierdza wysłania ani rozmiaru. Included pokazuje „z rozmową”, truncated dodatkowo
„rozmowa skrócona”, omitted „rozmowa pominięta” z wyjaśnieniem braku treści/miejsca.
Szczegóły zawierają bezpośrednie źródło lead/sub i ID tury/biegu, liczby wiadomości,
szacowane tokeny, informację o szacunkowym oknie oraz wyłączeniu załączników/myślenia.
Nie renderujemy treści snapshotu ani zgody. Brak metadanych zachowuje stary DOM.

Pasek słucha `task:context`, więc dopasowanie po kolejce natychmiast aktualizuje
znacznik. Oś wątku używa metadanych każdego biegu osobno; kontynuacja clean nie
dziedziczy oznaczenia poprzednika. Powiadomienie czyta metadane zadania po ID biegu
z rejestru (również odtworzonego z P6), a pokwitowanie preferuje rejestr przed
zapisanym wynikiem narzędzia. Wszystkie nowe style są w `chat_view.css`.
Testy: `render_messages.delegateError.test.ts` (live/historia, błąd, kolejka,
pominięcie, końcowy kafelek i restore P6), `subTaskStrip.test.ts` (zdarzenie i oś biegów).

### 2.4.5 F4 — usuwanie, ponowienie i zamknięcie zgody

Kasowanie, edycja gałęzi i ponowienie używają `RollingWindow.removeMessages`: usuwa ono
również odpowiadające wpisy projekcji, w tym starsze wyciągi. Kompresja nadal zachowuje
projekcję. Ponowienie przenosi jawny znacznik `_regenerate` i osobne `parentConversationText`
człowieka w metadanych wysyłki (także przez kolejkę); null oznacza legacy bez rozdzielnego tekstu i wyklucza je z eksportu.
`_chatExecuteToolCall` przekazuje sygnał abort tury do MCP, więc zamknięcie zakładki
zamyka też modal zgody. Testy sekwencji: `chat_messages.parentConversation.test.ts`
oraz `modules/tools/DelegateTool.parentConversation.test.ts` (F4-6, prawdziwy modal/MCP).

### 2.4.5 F5 — zapis usunięć i źródło edycji

`RollingWindow.removeMessages` zbiera identyfikatory i zakresy usuniętych wiadomości;
`handleSaveSession` zapisuje je również dla pustego okna, a `send_message` przed dopisaniem
zastępczego pytania. Kolejka znika dopiero po udanym zapisie. Restore przenosi tożsamość
z parsera; kompresja jej nie zmienia i nie zgłasza usunięć.
Edycja oraz ponowienie używają `parentConversationText` sprzed rozwinięć dla człowieka; dla maszyny
źródłem edycji jest `displayText` (albo odtworzony z treści), a ponowienie wysyła własne `content`.
zachowują kopie `userAttachments` i `userMentions`: edycja pokazuje je jako chipy, ponowienie wysyła wprost.
Nie zapisujemy binariów/chipów w nowych polach sesji; po restarcie dostępny jest osobny
tekst źródłowy. Legacy z rozpoznanym załącznikiem/wzmianką bez osobnego tekstu daje pusty
edytor; zwykła wiadomość zachowuje tekst przekazany przez dymek (jak 2.4.1).
Akcje dymka wskazują obiekt wiadomości, nie porównują źródła z rozwiniętym `content`.
Testy: F5-1 w `chat_session.test.ts`, F5-2 w `chat_messages.parentConversation.test.ts`.

### 2.4.5 F7 — potwierdzenie edycji i zapis przy zamykaniu

`messageEdit.ts` wiąże szkic z obiektem wiadomości i oknem. Otwarcie edytora nie usuwa
historii; dopiero wysłanie poprawki przez człowieka ucina gałąź i zapisuje usunięcia
przed nową wiadomością. Powiadomienie suba ani komenda slash nie potwierdzają edycji.
Edycja wysłana podczas generowania należy do swojego wpisu w kolejce i czeka do końca tury, zamiast wejść w jej środek.
To celowe odroczenie względem 2.4.1, które ucinało historię już przy kliknięciu Edytuj.
Kontynuacja otwiera pełną ścieżkę archiwum i przekazuje osobny tekst źródłowy.

Domyślne `handleSaveSession()` zapisuje też ukryte zakładki z ich ścieżką i epoką;
wariant z jawnym oknem nadal zapisuje tylko wskazane okno. Zamknięcie zakładki, nowa
sesja i wymiana okna zapisują także puste okno z usunięciami. `onClose` zwraca Promise
zapisu, a plugin onunload uruchamia tę samą ścieżkę dla wszystkich zakładek. `beforeunload` od 2.6 nie zapisuje rozmów.
Dodatkowo event workspace `quit` dostaje Promise zapisu przez `Tasks.addPromise`, aby
łagodne zamknięcie Obsidiana mogło na niego poczekać. Zabicie procesu w trakcie zapisu
sprawdzają `core/utils/replaceFile.test.ts` i `modules/memory/interruptedWrites.test.ts`.
Testy sekwencji F7: `chat/chat_f7.test.ts`; stare F4/F5 potwierdzają symulowaną wysyłkę
przez `commitMessageEdit`, a F7 wywołuje rzeczywiste `send_message`.

### 2.4.5 F8 — przełączenie zakładki i porzucenie edycji

`_switchTab` zapisuje stan wychodzącego okna i zamraża ścieżkę/epokę zapisu przed
pierwszym await. Aktywna zakładka, agent i okno zmieniają się synchronicznie; oczekiwanie
na I/O jest na końcu, więc klik A → B → C nie przypisuje okna B do sesji A.
`messageEdit` wiąże edycję z wiadomością, oknem, zakładką, agentem i tożsamością sesji.
Przed wysłaniem przełączenie zakładki/agenta, nowa lub wczytana sesja, zamknięcie,
wymiana inputu, wyczyszczenie szkicu i Escape anulują tryb bez usuwania historii.
Po przyjęciu Wyślij `takeMessageEdit` odpina nasłuchy i przekazuje zamiar wysyłce;
przełączenie nie anuluje tego zamiaru. Historia jest ucinana dopiero przez commit
wysłanej poprawki, po rozpoznaniu, że tekst nie wykonał komendy slash. Znacznik PL/EN nad
polem znika przy anulowaniu i potwierdzeniu; wygląd jest wyłącznie w CSS.
Edycja wysłana do kolejki schodzi z pola razem z tekstem (`takeMessageEditSubmission`); czyszczenie pola anuluje
tylko edycję, której nikt nie wysłał. Restart nie odtwarza szkicu ani trybu.
Testy sekwencji, callbacków zamykania i odczytu zapisanych plików: `chat/chat_f8.test.ts`.

### 2.4.6 P4 — prezentacja planu zależności

Pasek odświeża się na `task:plan`. Wiersz planu pokazuje `ID · nazwa`, waiting
wylicza pozostałych poprzedników bez numeru i dymka kolejki, blocked wskazuje
pierwotne niepowodzenia i nie ma Stopu. Niewystartowane biegi pokazują jawny opis
bez czasu, tokenów i kroków modelu. Plan prowadzącego pozostaje płaski; drzewo
wynika wyłącznie z rzeczywistego parentId. Dotychczasowe style wystarczają.
Zwykła lista zachowuje literalny stary DOM (test regresji w `subTaskStrip.test.ts`).

`subTaskNotification` dodaje tabelę wszystkich stanów przez publiczny
`buildPlanNotice` z sub-agents, poza limitem dorobku. Blocked opisuje brak startu,
bez pozornego błędu modelu i czasu. `subTaskResultDelivery` przenosi metadane planu,
raport transakcji i `plan_complete` w `_subTaskResult`. Ostatnia transakcja kończy
plan bez dodatkowego zbiorczego notice. Payload skrzynki rodzica używa tego samego
helpera w runnerze. Historia rejestru zachowuje blokady i przerywa żywe węzły;
import nadal nie rozpoczyna strumieni ani doręczeń. Testy: `planDelivery.test.ts`,
`subTaskStrip.test.ts` i `../sub-agents/SubTaskHistory.test.ts`.


### 2.4.6 P5 — Stop oczekujących zadań planu

`turnAbort.collectSubTaskIdsForOwners` uwzględnia waiting obok running, również dla
starszych wpisów dopasowanych po tabKey/agentName. Pełna tożsamość sesji nadal ma
pierwszeństwo. Lifetime planu po pokwitowaniu obsługuje DelegateTool; zmiana aktywnej
zakładki nie zmienia właściciela kolejnej fali. Testy: `../tools/DelegateTool.plan.test.ts`.

### 2.4.6 P6 — odczyt planu w czacie

ID w wierszu to ID węzła planu, nie `task_id` biegu ani `sub_id` wątku.
`waiting` oznacza oczekiwanie na poprzedników i ma Stop; `queued` oznacza
gotowość i oczekiwanie na przyjęcie do wykonania. `blocked` nie startuje i nie
ma Stopu. Stop węzła blokuje jego następców, lecz nie zatrzymuje niezależnych
gałęzi. Pytanie z planu blokującego promuje niedokończony plan do tła; wynik
częściowy nie jest sukcesem odblokowującym kolejny węzeł.

Po restarcie historia pokazuje przerwane wcześniej aktywne węzły i zachowane
blokady, bez wznawiania planu. Lista bez krawędzi, również z `depends_on: []`,
zachowuje dotychczasowe pokwitowania, powiadomienia i pasek.


### 2.4.7 P5 — przegląd kopii

`draftPresentation.ts` waliduje opcjonalną projekcję, tłumaczy liczniki/ścieżki
i odczytuje aktualne decyzje z rejestru według właściciela i draftId. Adapter
blokującego delegate i renderer powiadomień przekazują ją do SubAgentBlock;
nie ma dodatkowych elementów ani pól odpowiedzi dla zwykłego odczytu.
Pasek słucha draft:changed i pokazuje Do przeglądu/Konflikty/Przyjęto/Odrzucono
oraz ścieżki w szczegółach. Niewidoczne/odtworzone kopie własnego agenta dają
licznik zaległych zmian bez ujawniania ścieżek innych sesji. Decyzje wykonuje
wyłącznie prowadzący przez subagent_changes. Obserwatory odpinają subskrypcje
przy usunięciu widoku z DOM.

Powiadomienie modelu niesie draft_id, liczbę zmian i instrukcję przeglądu także
przy Stopie, timeoucie i błędzie, poza limitem materiału. Outcome pozostaje osobną
osią; przyjęcie pliku nie zmienia zatrzymanego biegu w sukces. Metadane doręczenia
niosą opcjonalną projekcję; po restarcie historia/rejestr łączą referencję ze store.
Testy P5 w `chat/subTaskStrip.test.ts`, `../tools/vaultDraftRuntime.test.ts`
i `../ui-components/SubAgentBlock.test.ts`; stare asercje DOM pozostają.

Po restarcie nierozstrzygnięte kopie pozostają dostępne do przeglądu; odtworzenie
nie wznawia subagenta. UI nie ma przycisków przyjęcia: prowadzący wywołuje narzędzie,
a istniejący przepływ zgody i diff obsługuje rzeczywisty zapis.


### 2.4.7 — potwierdzenie epoki przed uruchomieniem modelu

`send_message` zamraża ownera przed pierwszym awaitem. Po zapisie pytania
`ensureTurnSessionEpoch(view, owner?)` uzupełnia epokę jego sesji przez niezależny
`sessionWriter`, gdy rejestr udostępnia `delegate` lub `sub_agent` (starszy host bez
rejestru również próbuje). Przełączenie A→B pozwala dokończyć turę A; nie publikuje
jej epoki do pamięci wskazującej B. Kontrola właściciela porównuje obiekt zakładki,
ID/ścieżkę/epokę z migawką PRZYJĘCIA wysyłki, instancję pamięci i jej RollingWindow
(aktywny albo zachowany w stanie zakładki). Sprawdza też sygnał przerwania.
Nie wolno robić nowej migawki po I/O: wymiana sesji mogła już nastąpić.
Tylko publikacja po udanej kontroli przesuwa migawkę do tożsamości nadanej przez tę turę. Bez pisarza zachowany jest dotychczasowy kontrakt
hosta z kontrolą aktywnego okna i rewizji. Dwie sesje dzielą kolejkę adaptera;
każdy pisarz przyjmuje potwierdzoną epokę tego samego pliku.
AgentMemory dopisuje epokę natywnym append
i potwierdza ją readbackiem (kontrakt P3 w `../memory/CLAUDE.md`). Brak rzeczywistego właściciela nadal
odmawia piszącemu subowi, bez zapisu live. Testy: `chat_streaming.epochMigration.test.ts`
(produkcyjne send_message), F1 w `turnOwner.test.ts` i harness 74 (piszący sub po boocie).

P4 migracji: tylko `SessionEpochPersistenceError` z samej migracji pozwala
kontynuować bez epoki po kontroli właściciela. Zapis pytania musi wcześniej się udać.
Nie ma fail-soft dla niezapisanego pytania legacy: błąd zapisu zatrzymuje wysyłkę,
oddaje szkic i trafia do `handle_error`. Faza A porównuje odczytaną epokę z zamrożoną;
`SendIdentityConflictError` odróżnia konflikt tożsamości od awarii migracji.
Stop podczas migracji jest odroczony do zakończenia fazy B, więc nie rozdziela
publikacji epoki do pliku, zakładki i pamięci aktywnego właściciela.

P5 migracji: `chat_session.test.ts` odtwarza epokę eventową i dokładne wiadomości
nową pamięcią i adapterem, zarówno przez listę sesji, jak przez fallback restore.
`chat_streaming.epochMigration.test.ts` sprawdza pięć nieudanych odczytów/dopisków
z odpowiedziami modelu i udaną szóstą turę bez dodatkowych plików. A→B→A w trakcie
readbacku (również z błędem) nie publikuje starej epoki ani diagnostyki do nowej rewizji.


### P1 — wysyłka poprawki podczas przełączania zakładki

Treść, zamiar edycji, załączniki, wzmianki i kontekst Oczka są przechwytywane przed
pierwszym awaitem. Input jest czyszczony przy przyjęciu wysyłki; kontynuacja nie czyści
szkicu ani chipów innej zakładki. Rozpoznane komendy slash zachowują oczekujące
załączniki i wzmianki; zużywa je dopiero wiadomość do modelu. Usunięcia i poprawka trafiają jednym zapisem do sesji A,
a model i finalizacja korzystają z tego samego ownera. `isOwnerActive` bramkuje tylko UI.
Testy `chat/chat_streaming.sendTab.test.ts` uruchamiają rejestracje klik/Enter i klik
zakładki z produkcji, prawdziwe okna, pisarza sesji, pętlę oraz finalizację. Kontrolowane
I/O obejmuje usunięcia, bezczynność, slash-fallback, wzmianki, addMessage z/bez załącznika,
zapis pytania, zimny odczyt, tworzenie sesji, migrację/readback epoki, prompt, Oczko,
odbiór zatrzymanego suba i hook pierwszej iteracji. Sprawdzane są pełne treści obu okien
oraz plików sesji, payload modelu i szkic/załącznik B.


### F1 — przygotowanie jest częścią trwającej tury

`send_message` rejestruje `_preparingTurns` i ustawia `set_generating(true)` przed
pierwszym awaitem. `is_generating` opisuje cały czas zajęcia wybranego okna, od
przyjęcia szkicu do końca tury, a nie wyłącznie strumień modelu. Istniejące bramki
Nowej sesji, Escape, Stopu, pickerów, kolejki i doręczeń widzą więc przygotowanie.
Pole tekstowe pozostaje dostępne do pisania kolejnej wiadomości; próba wysłania
trafia do kolejki. Przełączenie A→B nie anuluje A, a powrót odtwarza zajętość A.
Zamykanie zakładki/widoku przerywa fazę A i model, a na fazę B czeka.

F6 wprowadza dwie fazy przyjęcia:

- **A, przerywalna:** wzmianki, Oczko, slash-fallback, zimne odczyty i kontrola
  tożsamości. Nie zapisuje usunięć ani snapshotu bezczynności i nie ucina RAM.
  `sendDraft.ts` oddaje tekst, załączniki, wzmianki i zamiar edycji właścicielowi;
  w tle szkic czeka na `_switchTab`. Przywraca tylko wcześniej wyczyszczone chipy.
- **B, nieprzerywalna:** `sendAdmission.ts` obejmuje zapis, tworzenie sesji i migrację,
  zmianę RAM/projekcji oraz `addMessage` z awaryjną kompresją, aż do pokwitowania.
  Poprawka używa `saveSendMessage`: pozostała historia, nowa wiadomość o stałym ID
  i usunięcia idą do istniejącego `saveSession` jako jeden plan i jeden write.
  RAM zmienia się po udanym zapisie. Odrzucony zapis zachowuje starą rozmowę,
  oddaje szkic i nie uruchamia modelu.

`stop_generation` w B zapamiętuje Stop; nie abortuje uchwytu ani kompresji.
`finish()` wykonuje odroczony Stop przed budową promptu i startem prowadzącego.
`handleSaveSession` pobiera snapshot po oczekiwaniu. Zamknięcie, Nowa sesja,
load/restore czekają tylko na przyjęcie, nigdy na całą odpowiedź modelu.
`sessionLifecycle.ts` przechwytuje obiekt zakładki, okno, ścieżkę i epokę przy
kliknięciu. Zamknij, Nowa sesja, load i restore istniejącego widoku serializują
kroki dla tego właściciela; powtórne żądanie tej samej operacji współdzieli trwającą
Promise (load również rozróżnia ścieżkę pliku do otwarcia), także gdy własny zapis
wstępny lub trwające przyjęcie tej zakładki opublikuje ścieżkę/epokę pomiędzy
kliknięciami. `current()` uzgadnia zapisane publikacje admission przed deduplikacją,
nie dopiero po `admission.done`. Po zakończeniu żądania
można je ponowić. Każdy powrót z oczekiwania przed następnym skutkiem sprawdza
obecność zakładki, tożsamość sesji i okno. B może uzupełnić pustą ścieżkę/epokę
swojej świeżej lub legacy sesji wyłącznie przez publikacje zapisane przez
`publishTurnSessionIdentity` w konkretnym `SendAdmission`. Samo zakończenie B
nie uprawnia do przyjęcia wartości zastanej w zakładce (również przy początkowym
null); istniejącej ścieżki/epoki nie zastępujemy cudzą.

Zapis wstępny Nowej sesji bez ścieżki (również po zwykłym Archive, które zachowuje
transkrypt) używa niezależnego `createSessionWriter`. Wewnętrzny czwarty argument
`handleSaveSession` przekazuje właściciela lifecycle: po udanym zapisie przyjmuje on
ścieżkę i epokę tego pisarza, tylko jeśli przechwycona zakładka/tożsamość/okno nadal
pasują. Publikacja aktualizuje również zakładkę i klucz jej stanu; wspólny kursor
pamięci wymaga dodatkowo aktywnego okna i niezmienionej rewizji. Nie wolno odgadywać
wyniku zapisu z bieżącego kursora pamięci po await. Archive, Discard i reset używają
przyjętej tożsamości; Cancel zachowuje zapisany transkrypt. Testy
`chat/sessionLifecycle.regression.test.ts` przechodzą przez rejestrację slash,
przyciski paska i modali, odraczają zapis pliku/stanu/wskaźnika i rzeczywistą
kompresję oraz czytają następny plik świeżą instancją pamięci.

Modal Nowej sesji i modal load zwalniają kolejkę na czas decyzji człowieka,
pozostając objęte deduplikacją. Wybór wraca do tej samej kolejki: po zamknięciu
lub wymianie A jest bez skutku, także Archive/Discard/Cancel. Przed wejściem do
istniejącego workflow archiwizacji przywracamy A i ponownie sprawdzamy właściciela;
wnętrze tego workflow nie jest zmienione. Discard podaje przechwyconą ścieżkę,
a reset okna trafia do A także po przełączeniu podczas I/O. Zamknięcie sprawdza
właściciela po zapisie i indeks przed splice; zamknięcie A w tle nie wybiera B.
Zmiana wybranej zakładki pozostaje natychmiastowa.
Nie wolno omijać tej bramki bezpośrednim abortem `_preparingTurns`.

`_deliverSubTaskResult` zwraca `false` przy zaplanowaniu auto-tury; pobiera claim
w mikrozadaniu. `onAccepted`, ack i licznik wymagają udanego zapisu oraz przyjęcia
przez uchwycone okno. Błąd renderowania po tych dwóch krokach nie cofa pokwitowania.
Sama obecność wiadomości w RAM nie uprawnia do ack, również w `finally` dostawcy
ani `_consumeUserStoppedSubTasks`. Stałe ID `sub-result:<taskId>` i
`sub-question:<questionId>` pozwalają ponowić zapis bez drugiego wstrzyknięcia;
plan zapisu zawiera każde ID tylko raz. Pytania zachowują własną kontrolę ważności.
Licznik auto-tur ma generację per agent: człowiek zeruje licznik i zwiększa generację;
opóźniony odbiór wyniku rozlicza tylko generację, z której wystartował.

Listener `quit` rejestrowany przez `initSessionManager` przekazuje hostowi jedną
Promise: najpierw wszystkie przyjęcia z rejestrów przygotowania/streamingu, również
bez ścieżki i w tle, potem zbieranie zapisów sesji. Sam Stop w B nie jest zadaniem
hosta; nie wolno zastąpić tego oczekiwania filtrowaniem zakładek po `sessionPath`.
Kolejność wygaszania w `src/main.ts` pozostaje poza tym kontraktem.

Testy F7 w `chat_streaming.sendTab.test.ts` używają produkcyjnych rejestracji
przycisków i quit. Obejmują podwójne Zamknij, Nowa→Zamknij→każdą decyzję,
Nowa+Nowa, Zamknij+Nowa, Stop+Zamknij, load+Zamknij przy zapisie, trzech awaitach
migracji i rzeczywistej kompresji; restore+Zamknij w obu kolejnościach; zapisy,
przełączenie, discard, todo i reset wskaźnika po B; zmianę ścieżki/epoki/obiektu
zakładki oraz quit z jedną i dwiema trwającymi wysyłkami.

Testy F6 w `chat_streaming.sendTab.test.ts` obejmują A/B ze Stopem, Escape,
Nowa→Cancel, zamknięciem zakładki/widoku, pojedynczy write poprawki, EACCES,
trzy granice migracji z kolejną pełną turą, rzeczywistą kompresję `addMessage`,
retry zwykłego/zatrzymanego wyniku oraz reset licznika w drugiej zakładce.
Odczyty kontrolne używają świeżej instancji pamięci i adaptera.

Granica nie gwarantuje odzyskiwania po częściowym zapisie lub zerwaniu procesu.
Nie dodaje readbacku każdego zapisu, dziennika ani timeoutu kompresji;
zawieszona kompresja może więc opóźnić zakończenie B.

Testy F1 w `chat/chat_streaming.sendTab.test.ts` używają produkcyjnych nasłuchów,
`handleNewSession`, Stopu/zamykania, notifiera i wzmiankowania. Macierz obejmuje
każde zatrzymanie I/O przygotowania oraz tworzenie pliku, wyniki w tle i lukę
mikrozadania, ponowne użycie nazwy z inną epoką, EACCES oraz A→B→A z nowym szkicem.


Przegląd czytelników `is_generating` / `_preparingTurns` (F1, uzupełniony F6):

- `chat_streaming.send_message`: początkowa bramka kolejki zostaje (uwzględnia
  też konkretne okno). Rejestracja przygotowania teraz od razu ustawia zajętość.
  Kontrola rezerwacji pytania sprawdza `_streamCtxMap`, aby nie odrzucać własnego
  przygotowania. Sprzątanie błędów pozostawia ownera w mapie do `handle_error`,
  potem wspólny finally synchronizuje stan. Przejście przygotowanie→strumień i
  usuwanie własnego wpisu przy abort pozostają warunkowane tożsamością uchwytu.
- `chat_streaming._deliverSubTaskResult`: bramka zajętości pozostaje, ale ponawiamy
  ją w mikrozadaniu przed wysyłką; ack przeniesiony na przyjęcie wiadomości.
  `_deliverSubTaskQuestion` pozostaje: ta sama bramka teraz obejmuje przygotowanie.
- `chat_streaming.hasTabWork`, `syncTabGenerating`, `handle_error`, `stop_generation`,
  `stop_all_generations`: bez zmiany czytelników map; już uwzględniają oba rodzaje
  pracy, klucz zakładki i/lub jej okno. `set_generating` i timer drenu kolejki bez
  zmiany: dostają teraz poprawną zajętość od początku przygotowania.
- `chat_tabs._initTabs`, `_switchTab` (zapis `isGenerating`), `_stopTabWork`: bez
  zmiany czytelników; mapy już obejmują przygotowanie. `_switchTab` dodatkowo
  przywraca odzyskany szkic okna przed odtworzeniem zajętości.
- `chat_session._restoreActiveSession` i `handleNewSession`: zatrzymują przygotowanie
  i czekają na ewentualne przyjęcie B przed wymianą sesji.
- `chat_ui`: wszystkie sześć bramek bez zmiany: wybór skilla, subagenta, MCP,
  odświeżenie artefaktów, picker artefaktu i globalny Escape. Wczesna zajętość
  blokuje te akcje lub udostępnia Stop. Pole pozostaje dostępne do kolejki.
- `chat_view`: `onClose` czeka na przyjęcia przed zniszczeniem UI;
  `subTaskDelivery` i `autoTurnChain`: wzmianki w kontraktach/komentarzach,
  bez samodzielnego odczytu stanu widoku. Bez zmian.

### F2 — właściciel po asynchronicznej komendzie i wyniku narzędzia

Asynchroniczne `/save`, `/memory` i `/compress` czyszczą pole tylko przy tej samej
aktywnej zakładce i niezmienionej treści komendy. Kontynuacja po narzędziu sprawdza
aktywną zakładkę przed każdym malowaniem po I/O; kafelek maszyny powstaje poza
widocznym kontenerem i jest dołączany po ponownej kontroli. Tura nadal pracuje w tle.


### F4 — nazwa po archiwizacji

Nowa sesja omija nazwy istniejące również w archiwum. Przy `archive_new` w tej samej
minucie zwykle dostaje `_2.md`; gdy stare active kolidowało już z archiwum, archiwizacja
może zająć `_2.md`, a nowa sesja dostaje `_3.md`. Zakładka zawsze przyjmuje zwróconą
ścieżkę i epokę pamięci. Nie należy zakładać zgodności basename active i archive.
Testy P4 w `chat_session.archiveFlow.test.ts` nadal sprawdzają pojedynczy nowy plik
i wszystkie asercje tożsamości; oczekiwana nazwa zmienia się na `_2.md`.
F4 dokłada dwie kolejne rozmowy, dwa odrzucenia, kolizję zastaną na dysku i kontynuację
archiwum z sufiksem, z prawdziwymi ChatView, AgentMemory i StateManager.

## Mobile M1 P1 - Enter

`handle_input_keydown` używa istniejącego `Platform.isMobile`: Enter bez podpowiedzi
pozostaje nieprzechwycony na mobile (nowa linia), wysyła przycisk. Desktop zachowuje
Enter wysyłający i Shift+Enter bez wysłania. To zachowanie wejścia, nie układ, dlatego
warunek nie używa `isPhone`. Obsługa `@` i `/` ma nadal pierwszeństwo.
`chat/chat_ui.mobile.test.ts` renderuje prawdziwy ChatView i wywołuje zdarzenia pola
oraz przycisku: obie platformy, Shift, wielowierszowa wiadomość i wybór podpowiedzi
Enter/Tab. Test uzupełnia relację parentElement w atrapie DOM bez zmiany harnessu.

## Mobile M1 P2 - modele urządzenia w czacie

Gdy `pkmAssistant.useDeviceModels === true`, `get_chat_model` zawsze pyta resolver
przed użyciem runtime cache, także gdy agent nie ma własnego modelu. Null nie
uruchamia starej instancji agenta. Przy wyłączonym ustawieniu dotychczasowa drabinka
i zachowanie desktopu zostają. Model wybrany dla rozmowy wygrywa z tą polityką
(sekcja „Model rozmowy” na końcu pliku).

Etykietę „Model tego urządzenia" zastąpiła w 2.6 nazwa modelu nad każdą odpowiedzią
(`modelLabels.ts`, sekcja „Układ 2.6"). Domyślny model na guziku i w okienku liczy ten sam
resolver co tura (`resolveModelSelection`), więc przy włączonej polityce pokazuje model biblioteki, a nie agenta.
`deviceModelUi.test.ts` sprawdza mapper podpowiedzi.

`handle_error` dopisuje i18n po dotychczasowej normalizacji i maskowaniu błędu,
wyłącznie dla brakującego klucza nadpisania agenta lub rozpoznanego błędu połączenia
modelu zgodnego z nadpisaniem. Przy włączonej polityce i błędach niezwiązanych
z modelem tekst się nie zmienia. Nie klasyfikujemy wszystkich błędów dostawców:
nieznany komunikat lub błąd poza tym mapperem zachowuje oryginalną treść.

R1: `handle_error` przekazuje mapperowi także obiekt błędu. `ChatModel` zachowuje
publiczny kod `transport`/`timeout`, więc awaria produkcyjnego fetch nie zależy od
języka komunikatu. Dotychczasowy fallback tekstowy pozostaje dla starszych błędów.
Testy `chat_streaming.sameAgentTabs.test.ts` wykonują pełne `send_message` przez
resolver i `FetchStreamTransport` z rzucającym fetch oraz rzeczywisty brak klucza
agenta; sprawdzają końcowy tekst kafelka z literalną podpowiedzią w PL i EN.

## Telefon: szuflada (M3 U1)

Układ jest wyłącznie za `body.is-phone` / `Platform.isPhone`; tablet zachowuje desktop.
`chat_view.css` pozostaje arkuszem adoptowanym. Rynna 20 px jest ustawiona na
`.pkm-chat-messages.cs-root`: ustawienie na samym widoku przegrywa z lokalną
zmienną `.cs-root`. `_drawConnectorLines` nie wymaga zmiany: dla paddingu 6 px
x = (6 + 20) - 20 + 9 = 15 px względem listy. Pseudo-elementy kompensują
border-left 1/3 px, więc wszystkie kryształy zachowują tę samą oś.

U8: zwykły dymek użytkownika na telefonie ma prawy margines 8 px i tekst bez
wewnętrznego wcięcia rynny; `.cs-trim-bubble`, rynna agenta 20 px i geometria
kryształów/łącznika pozostają bez zmian. Nagłówki Tile mają tytuł nad skrótem
12 px, osobną prawą kolumnę kropki stanu i minimum 44 px wysokości; czas myślenia
oraz opcjonalne oznaczenia sub-agenta zajmują kolejne wiersze kolumny tekstu.
Pomiar U8 w Chrome 153, z produkcyjnymi fabrykami kafelków i atrapą hosta:
przy 360x804 tekst użytkownika 274 -> 306 px, lista scrollWidth = clientWidth = 354,
kod/tabela przewijane osobno. 48 wariantów (przed/po, PL/EN, jasny/ciemny,
telefon 300/360, desktop 360/1024, tablet 360/768) potwierdziło układ nagłówków
i brak zmian desktopu/tabletu oraz obcięcia kontekstu. To nie jest test WebView Androida.

Na telefonie panel wpisywania jest elementem flex pod przewijaną listą, z marginesem
4 px. Cała wysokość panelu (textarea/todo, chipy, kolejka i pasek) zajmuje miejsce
w układzie; `ResizeObserver` nie dopisuje tam rezerwy. Desktop/tablet zachowują
absolutny panel i rezerwę `offsetHeight + 24`. Lista telefonu nie ma maski gradientowej.
Nie przywracać absolutnego panelu bez ponownego rozwiązania rezerwy miejsca.

Akcje dymków są stale widoczne, wyrównane do prawej, bez wypełnienia i cienia.
U3 zachowuje cele 44x44 px, z ikoną 18 px i opacity 0.55. Marginesy pionowe -6 px
wykorzystują padding dymka i ograniczają dodatkową wysokość rzędu do 32 px.
Rząd nie zawija przycisków; bez dodatkowych odstępów mieści też piątą akcję,
godzinę (może zawinąć tekst) i ikonę cache przy szerokości szuflady 300 px.
`_renderUserText` nadal tworzy bezpieczne węzły tekstowe
wewnątrz `p`, z osobnymi badge'ami wzmianek. LF widać dzięki `pre-wrap`: na telefonie na całym
tekście dymka, na komputerze i tablecie tylko na samym `<p>` i poza `.cs-trim-bubble`. Nowa droga
rysowania tekstu usera ma go wkładać do `<p>` będącego dzieckiem `.cs-message__text`.
U20 dodaje mobilne `selectionchange` dla menu cytatu; desktop zachowuje `mouseup`/`keyup`.

Testy TS: `chat/chat_ui.mobile.test.ts` (etykiety PL/EN i DOM trzech platform,
wysyłka wielolinijkowa, rezerwa desktop/tablet i przejście na telefon).

Tylko telefon łamie długie ciągi w tekście wiadomości (również inline code/strong),
nagłówkach i treści kafelków oraz etykiecie modelu przez `overflow-wrap: anywhere`.
Okna sesji dziedziczą tę regułę z `src/styles.css`. `pre` zachowuje formatowanie,
a `pre` i tabele mają własne przewijanie i `max-width: 100%`; tabela jest blokowym
obszarem przewijania. Lista wiadomości nie udostępnia poziomego paska przewijania.

## M3 U19 - podpowiedzi `@` i nagłówek `/`

`chat_view.css` ogranicza nowe reguły do `body.is-phone .pkm-chat-view
.pkm-mention-dropdown`. Współdzielony `MentionAutocomplete` jest obecnie tworzony
tylko w `chat_ui.ts`, ale selektory nie obejmą jego użyć poza czatem. Bez zmiany DOM
grid zachowuje ikonę, daje nazwie pozostałą szerokość wiersza i ścieżkę pod nazwą.
Nazwa ma 15 px, łamanie w dowolnym miejscu i limit trzech linii; ścieżka 12 px
z dotychczasowym wielokropkiem na końcu. Nie używamy sztucznego RTL do obcinania
początku ścieżki, żeby nie zmieniać kolejności znaków. Nagłówek kategorii ma 12 px,
wiersz minimum 44 px. Komponent nie renderuje stopki ani podpowiedzi klawiszy.
Wysokość ogranicza miejsce nad polem (sekcja „Telefon 2.6.1”), z pionowym przewijaniem; `overscroll-behavior-y: contain` zatrzymuje gest na liście.
Filtrowanie, wybór i wstawianie `@[Nazwa]` pozostają w niezmienionym komponencie.

`TriggerPopup._headerText()` tylko dla `Platform.isPhone` używa nowych kluczy i18n
`chat.trigger_popup.phone_hint` / `phone_filter` PL/EN. Telefon nie pokazuje
strzałek ani Enter/Esc. Desktop i tablet zachowują dokładnie dotychczasowe teksty,
również polski nagłówek w języku EN (jego tłumaczenie jest poza zakresem U19).
`TriggerPopup.phone.test.ts`: sześć testów renderu nagłówka (telefon/tablet/desktop,
PL/EN), aktualizacji po filtrowaniu, wyniku filtra i powrotu do podpowiedzi.
AVA uzupełnia lokalnie brak wyszukiwania dzieci w atrapie DOM; harness bez zmian.
Nie ma testów porównujących tekst CSS.

Pomiar U19 w Chromium 153: rzeczywisty `MentionAutocomplete`, kontroler U7,
produkcyjne CSS z app.css hosta, uproszczona obudowa czatu i atrapa vaulta.
28 par przed/po: PL/EN, klawiatura 0/300 px, telefon 300/360 px,
desktop 360/1024 px, tablet 360/768 px i lista poza czatem na telefonie 360 px.
Osiem wariantów listy czatu na telefonie spełnia minima 44/15/12 px, nie obcina
nazw poziomo (także 160 znaków bez spacji), mieści się nad polem i pozwala
przewinąć do końca. Dotknięcie ostatniego wiersza przez Chromium wstawia
`@[Krótka] ` i właściwą ścieżkę w chipie; kolejne `input` filtruje do wskazanej
notatki. Pozostałe 20 par ma identyczną geometrię przed/po. Przy 360 px lista
ma krawędzie x=13 i x=347, wysokość 260 px. To pomiar komponentu, nie pełnego
Obsidiana ani WebView Androida; natywna klawiatura, animacja i gest wymagają telefonu.

## M3 U7 - klawiatura ekranowa

Tylko `Platform.isPhone` instaluje `chat/phoneKeyboard.ts`; CSS jest za `body.is-phone`.
Natywna warstwa Obsidiana ustawia `--keyboard-height` na korzeniu dokumentu. Host
ogranicza `.app-container`, ale `.workspace-drawer` ma stałe `top: 0; bottom: 0`.
Padding czatu odejmuje od wysokości klawiatury odległość dołu widoku od dołu okna;
jego border-box nie zależy od paddingu, a lista kurczy się we flexie. Główna karta
już skrócona przez hosta nie odejmuje klawiatury ponownie. Schowana daje zero.
JS dostarcza geometrię i zapas `innerHeight - visualViewport.height - offsetTop`;
CSS czyta wysokość natywną bezpośrednio, także gdy zmienia się po zdarzeniu.
ResizeObserver widoku/listy/panelu aktualizuje limity. U9 liczy śledzenie dołu z
bieżącej treści i scrollTop, ale poprzedniej wysokości listy, wspólną regułą
`scrollGeometry.followsChatBottom` (<150 px, jak dotychczas w `scrollToBottom`).
Nie zapamiętuje przypięcia z pustej listy ani ze zdarzeń scroll, więc pośrednia
klatka smooth nie odłącza śledzenia, a czytelnik na 0/3000 nie skacze na dół.
Przy powiększeniu listy uwzględnia również już wykonane przez przeglądarkę
ograniczenie scrollTop do nowego dołu. Desktop zachowuje dokładnie ten sam próg.
Aktywne pole `ask_user` odsłania w liście; pytania skilla mają własny arkusz (`sheet.ts`).
Obserwowany jest też wiersz pola: panel ma górną granicę, więc pole potrafi się przesunąć bez zmiany jego wysokości.
Wszystkie nasłuchy i obserwator
należą do renderu; ponowny render i synchroniczny początek `onClose` je odpinają,
także podczas oczekiwania na przyjęcie wiadomości. Dwa widoki nie dzielą stanu.

Na telefonie `/` jest montowany przy polu jak `@`, z przewijaną wysokością ograniczoną
do miejsca nad polem. Desktop zachowuje montaż w body i pozycjonowanie. Edycja używa
tego samego pola; cały panel przesuwa się razem.

Przegląd app.css/app.js Obsidiana 1.15.0: `Modal.open()` dopina kontener do body,
poza `.app-container`, bez limitu klawiatury. `src/styles.css` skraca tylko kontenery
ApprovalModal, DiffModal (U9), MasterPasswordModal, SaveSessionModal i InlineCommentModal
przez natywne `--keyboard-height`. Te modale nie mają zapasu visualViewport.
U9: kontener modala jest kontenerem zapytań CSS o dostępną wysokość. Do 480 px
cały formularz, wraz z podglądem i decyzjami, przewija się w modalu; powyżej zostają
powierzchnie U7. To próg zachowawczy dla nagłówka, czterech decyzji i pól, nie próg
szerokości telefonu. Dodatkowe overflow-y:auto treści decyzji chroni też nietypowo
długie etykiety przy większych wysokościach. Do 96 px znika rezerwa 24 px i minimum
100 px hosta, żeby nad klawiaturą zmieścił się pełny cel dotykowy. Wszystko tylko
za body.is-phone; kolejność DOM, obsługa decyzji i układ desktopu/tabletu bez zmian.

U9: odtwarzanie wcześniej wywoływało render historii bez oczekiwania, a sam
`render_messages` nie przewijał. `_switchTab` przywracał niezerową pozycję przed
końcem asynchronicznego Markdown. Desktop miał tę samą przyczynę i ma własne
rozwiązanie (`historyPlace.ts`). Na telefonie `phoneHistoryScroll` czeka na koniec renderu,
widoczny prostokąt i dwie zgodne klatki geometrii, potem ustawia najnowszą wiadomość.
Ukryty widok czeka na IntersectionObserver/ResizeObserver bez pętli odpytywania.
U10 ogranicza stabilizację do 60 klatek widocznego widoku po renderze (około 1 s przy 60 Hz, aby dać czas na animację szuflady bez blokowania pozycji przez ciągły strumień); po limicie pojedyncze przewinięcie do dołu lub zapamiętanej pozycji używa bieżącej geometrii i czyści żądanie, ukrycie nie zużywa budżetu, a przejęcie przez czytelnika nadal anuluje żądanie.
Stan zakładki `hasScrollPosition` odróżnia zapamiętane 0 od początkowego 0 po restore.
Zapamiętana pozycja ma pierwszeństwo także przy `_needsRefresh`; opuszczenie zakładki
przed odsłonięciem nie zapamiętuje jeszcze pozycji czytelnika. Nowy render historii
unieważnia poprzednie żądanie przewinięcia; dotyk, kółko, pointerdown i klawiatura
w liście oddają sterowanie czytelnikowi. Instalacja klawiatury odpina również
oczekujące klatki i obserwację widoczności przy zamknięciu/przebudowie widoku.
To ustalenie pozycji po renderze Markdown, nie stałe śledzenie późnych osadzeń
z innych pluginów, które zmienią wysokość już po ustabilizowaniu widoku.
Testy U7 w `chat/chat_ui.mobile.test.ts`: geometria, produkcyjny render i zdarzenia,
odpięcie nasłuchów, ponowny render, dwa widoki, przewijanie i trzy platformy/popup.
U9 dopisuje scenariusz smooth 1200/400/800 -> 1220/225/995, czytelnika bez scroll
na 0 oraz 3000, odroczony Markdown i odsłonięcie, zakładki z zapamiętanym 0/3000,
przejęcie przewijania przez czytelnika, nieodwiedzoną zakładkę, spóźniony render
oraz zamknięcie/przebudowę podczas oczekiwania. Setup testu przypięcia U7 zaczyna
teraz na rzeczywistym dole 800, zamiast polegać na błędnej pamięci pustej listy;
wszystkie wcześniejsze asercje pozostały.
Lokalna atrapa zastępuje no-op stylów/nasłuchów; harness bez zmian. Chrome z CSS hosta
potwierdził 175 px kompensacji (dół panelu 500, klawiatura od 504), powrót do 675,
zero dla głównej karty, zapas visualViewport i przewijane popupy ponad polem.
Pomiar U9 w Chromium 153 z app.css Obsidiana i rzeczywistymi klasami modali:
360 wariantów (dwie orientacje, klawiatura 0/160/300, PL/EN, trzy platformy,
przed/po). Każdy przycisk telefonu osiągalny przewinięciem, desktop/tablet z tą samą
geometrią. Przy 804x360 i klawiaturze 160 wysokości modali wynoszą 176 px,
InlineComment 200 px; przy klawiaturze 300 wszystkie mają 60 px. Przy 360x804
istniejące cztery okna zachowują geometrię U7. DiffModal dodatkowo respektuje
klawiaturę: 780 -> 480 px przy 300 px, bo wcześniej jego decyzje były zasłonięte.
Osobna próba kontrolerów w Chromium na odtworzonym DOM czatu potwierdziła koniec
historii po animowanym odsłonięciu (6669/6669), po klawiaturze (6844/6844),
nieruszane 0 czytelnika i dół panelu 675 -> 500 -> 675 px. To próby komponentów,
nie całego Obsidiana ani urządzenia Android.

Do sprawdzenia na telefonie: animacja/panowanie WebView, obrót, wieloliniowa edycja,
todo, odpowiedź `ask_user`, pola pre-pytań skilla, Przekieruj/powód odmowy,
hasło/potwierdzenie MasterPasswordModal, opis/treść notatki i aktualizacja brain
w SaveSessionModal, komentarz InlineCommentModal. Chrome z atrapą hosta nie zastępuje
Androida Kuby. iOS, tablet i modale bez natywnej zmiennej pozostają nieweryfikowane;
desktop/tablet celowo nie dostają tego mechanizmu.

## Telefon 2.6.1: ten sam układ co na komputerze

Telefon używa tych samych `_renderTabBar`, `composerBar.ts`, `sessionActions.ts` i paneli (`modelPanel`, `insertPanel`,
`consentPanel`, `contextPanel`, `sessionMenuPanel`). Nie dorabiaj drugich: różnica to arkusz zamiast okienka i poniższe
warunki `Platform.isPhone`. Wymiary i cele dotyku (44 px, Wyślij i Stop 48 px) daje CSS pod `body.is-phone`.

- **Arkusz** (`sheet.ts`) stoi na publicznym `Modal`. Systemowy Wstecz trafia w Obsidianie do ostatnio otwartego okna
  (`onHistoryBack`), a dopiero bez okien zamyka szufladę; rejestr tych okien nie jest publiczny, więc własny element w widoku
  czatu Wstecz by nie dostał. `Modal` daje też Esc, schowanie klawiatury, animację i przeciąganie: Obsidian pozwala ciągnąć
  za `.modal-header` (od 1.14) albo za `.modal-title` (do 1.13), dlatego uchwyt to nagłówek, a pusty tytuł leży na całym jego polu.
  Ukryty tytuł = martwy uchwyt w starszych wersjach. Okno leży w `body`, poza szufladą, więc jej gesty go nie widzą.
  Położenie bierze z prostokąta widoku (`--cs-sheet-left`, `-width`, `-area`), najwyżej 80% miejsca od góry czatu do dołu ekranu.
- **Wstecz z podlisty**: panel ustawia `popover.back` przy każdym rysowaniu. Esc, uchwyt i stuknięcie obok zamykają całość.
  Obsidian 1.11 i 1.12 nie zna `onHistoryBack` i woła wprost `close()`, więc tam Wstecz z podlisty też zamyka cały arkusz.
- **Klawiatura**: `shouldRestoreSelection = false`, bo oddane zaznaczenie oddałoby fokus polu. Fokus do pola daje tylko wstawienie
  (`insertMarker`, `startMention`, „Użyj" w pytaniach skilla). `set_generating(false)` na telefonie nie fokusuje pola.
- **`keepsInput`** (pytania skilla): stuknięcie obok nie zamyka. Arkusz wraca sam tylko do czatu, który widać.
- Zjeżdżający arkusz nie przyjmuje kliknięć (`closed` w nasłuchu przechwytującym): jego wiersze dotyczą poprzedniego stanu rozmowy.
  Drugie szybkie stuknięcie zbiera `shieldTaps`, przezroczysta osłona na 350 ms od zamknięcia; bez niej trafiało w kosz pod spodem.
  Czeka na podniesienie palca, a po ściągnięciu arkusza uchwytem nie powstaje, gdy ten jest już na dole.
- Potwierdzenia (chmura, skracanie, wyrzucanie) i menu załącznika są oknami Obsidiana nad arkuszem albo po nim.
- **Rząd** oddaje miejsce w kolejności procent, przedrostek nazwy, a na końcu strzałka z wielokropkiem (`PHONE_FIT_LEVELS`).
  Ikony zamiast nazwy modelu na telefonie nie ma. Oczko stoi w plusie, a ikona zgód pokazuje tryb, chyba że agent nie może edytować.
- **Lista zadań** to pasek nad polem: `_bottomBarMode === 'todo'` znaczy tu „rozwinięty", pole nie znika nigdy.
- **Dodatki** (lista zadań, artefakt, kolejka, załączniki) leżą w `.cs-input-extras` nad polem. Panel ma górną granicę wysokości,
  a przewijają się w nim tylko dodatki, więc Wyślij i Stop zostają na ekranie także przy klawiaturze i poziomo.
  Popupy `/` i `@` stoją nad całym panelem, a gdy zostaje tam mniej niż 160 px, zachodzą na dodatki, nigdy na pole.
- „+" otwiera na telefonie wybór agenta jako arkusz: nakładki komputera Wstecz by nie zamknął.
- `body.is-phone .mod-root` odsuwa czat otwarty w głównej karcie nad pływający pasek nawigacji Obsidiana.

`chat/sessionActions.ts` jest jedyną definicją akcji sesji (identyfikator, klucze i18n, ikona, handler, zajętość). Zajętość jest
wskaźnikiem, NIE blokadą; drugie skracanie tej samej rozmowy zatrzymuje osobno `manualCompression.ts`.
Popup `/` wybiera konkretny indeks przez `mousedown`, niezależnie od hovera.

`body.is-phone` w arkuszu czatu i `src/styles.css` ogranicza cztery okna sesji do szerokości viewportu, przewijania treści
i pionowych przycisków minimum 44 px. Klasa szerokiego archiwum jest współdzielona z shell, więc reguła szerokości
konsolidacji wymaga potomka `.cs-consolidation-modal` i nie zmienia ArchiveModal.

Testy: `chat/sheet.test.ts` (Wstecz, powody zamknięcia, stuknięcie obok, osłona), `chat/sessionActions.flow.test.ts` (te same wejścia na
telefonie i komputerze, menu nie przeżywa swojej rozmowy), `chat/chatButtons.flow.test.ts` (od „telefon:"), `chat/composer.test.ts`.
AVA nie ma silnika układu ani gestów: arkusz, przeciąganie i wymiary sprawdza się w Obsidianie w trybie telefonu, a klawiaturę
i systemowy gest Wstecz na prawdziwym telefonie.

## Mobile M2 D2/D2b/D2c/D2d - cudza rozmowa i jawne przejęcie

Restore pomija `foreign` i `ambiguous` przed ładowaniem okna i historii subów;
po odczycie ponownie sprawdza własność. Sprzątanie pustego wpisu przy id wymaga
kolejnego świeżego odczytu potwierdzającego `mine`/`unowned` i brak wiadomości/subów.
EACCES, cudzy lub niejednoznaczny nagłówek zachowują wspólny `.state.json`.
`safeErrorText` mapuje `ForeignSessionError` na PL/EN; przyjęcie wysyłki zwraca szkic
do pola i nie wywołuje modelu ani nie dopisuje do cudzej sesji.

`handleLoadSession` używa dla aktywnej ścieżki `loadActiveSession`, również z BOM.
`ambiguous` dostaje komunikat o naprawie, bez możliwości przejęcia. `foreign`
otwiera `OpenSessionModal`: Przejmij/Anuluj, ostrzeżenie o synchronizacji i archiwum,
domyślny fokus Anuluj. Zamknięcie anuluje. `.cs-takeover-session-modal` zapewnia
cele przycisków 48 px na telefonie. Potwierdzenie przejmuje, czyta świeży plik
z ponowną kontrolą własności i otwiera historię z właściwą ścieżką/epoką/subami.
Kontrole lifecycle chronią uchwyconą zakładkę podczas I/O. Przy przejmowaniu sesji
już otwartej pomijamy autozapis starego snapshotu. Archiwum zachowuje swój czytnik.

Publiczne `openProfileSession` przez barrel czatu najpierw oczekuje
`plugin.openChatView()` (ta sama ścieżka co komenda otwarcia czatu, oczekuje
`setViewState` i bez prawego liścia korzysta z `getLeaf('tab')`). Dopiero potem
wyszukuje gotowy widok, wybiera agenta i kieruje do `handleLoadSession`. Wywołuje je przycisk przy cudzej aktywnej sesji
w Profilu agenta, zakładka Persona (tam jest ta lista; Pamięć/Sesje to archiwum).
To miejsce wskazuje komunikat PL/EN.

`handleNewSession` sprawdza świeżą własność przed zapisem i po decyzji z modalu.
Odmowa z przycisku lub `/clear` pokazuje ten sam komunikat co wysyłka,
odpina uchwyconą zakładkę i przygotowuje nową własną rozmowę, zachowując szkic.
Cudzy plik, jego wpis stanu i zasoby nie są odrzucane ani archiwizowane. `/clear`
oczekuje zakończenia handlera, obsługuje odrzucenie i czyści tylko wpisaną komendę,
nie szkic zmieniony podczas oczekiwania. Bez id pozostaje dotychczasowy lifecycle.

`sessionActions.flow.test.ts` sprawdza realne wejścia przycisk/slash w PL/EN,
przejęcie przed akcją i podczas modalu, szkic i nowy własny zapis; świeże sprzątanie
oraz EACCES; BOM i pełne wejście profil -> modal -> anuluj/przejmij -> czat.
`chat_streaming.sendTab.test.ts` sprawdza odmowę wysyłki po przejęciu, komunikat,
szkic oraz udaną wysyłkę po przejęciu z powrotem. Testy używają oddzielnych adapterów
urządzeń nad wspólnymi plikami. Cele dotykowe są deklaracją CSS, nie pomiarem telefonu.

D2c: produkcyjny przycisk profilu z zamkniętym czatem i `getRightLeaf(false) === null`
jest sprawdzany przez rzeczywiste `openChatView` z `src/main.ts`: powstaje nowa karta,
widoczny modal przejęcia, brak komunikatów błędu (PL/EN, anulowanie i przejęcie).
Test `/clear` zatrzymuje `handleNewSession` na kontrolowanej obietnicy, wymaga
nierozstrzygniętej komendy i po odrzuceniu sprawdza obsłużony komunikat oraz szkic;
mutacja `await` na `void` psuje asercję oczekiwania. D2d zastępuje test awarii adopcji
przy wiadomości testem wysyłki PL/EN: model odpowiada, pełna historia pozostaje
czytelna, stary prefiks jest nietknięty, brak przepisywania nagłówka i kopii.

D2d: wybór `AgentMemory.restoreActiveSession` jest wspólny z id i bez:
`state.last_used`, `state.active_sessions`, lokalny `.active_session.json`;
z id pomija cudze i niejednoznaczne sesje. Dopiski do starszej sesji bez `device`
pozostawiają ją niczyją. Dopiero zastany zapis metadanych `saveSession` dodaje
właściciela, także gdy wszystkie wiadomości już są w pliku. Ubicie aplikacji przed
nim pozostawia możliwość dopisku z drugiego urządzenia. Ochrona z konstrukcji
obejmuje nowe sesje D2 i starsze po pierwszym zapisie metadanych; zwykła wysyłka
legacy nadal zachowuje kontrakt P3 (stare bajty nietknięte, epoka przez dopisek).

## Mobile M2 D7 - rozmowa po konflikcie synchronizacji

Restore (lista oraz fallback) i otwarcie z profilu używają wyniku pamięci D7.
Naprawialny konflikt odtwarza normalną rozmowę bez komunikatu i bez zapisu transkryptu;
naprawa z kopią następuje przy pierwszej operacji piszącej. `conflict: 'unresolved'`
powoduje jeden komunikat PL/EN na plik w ramach otwarcia, również gdy własność D2
wyklucza odtworzenie zakładki. Zbiór powiadomień przeżywa wewnętrzne ponowienie restore.
Pruning pustych sesji nie usuwa wpisu rozpoznanego konfliktu. Prywatny mixin restore
przyjmuje opcjonalny port powiadomień; domyślnie jest to Obsidian Notice.

`safeErrorText` rozpoznaje publiczny `SessionConflictError` przez barrel memory,
analogicznie do D1. Istniejąca bramka przyjęcia wysyłki zatrzymuje model, zachowuje
okno i przywraca szkic. Komunikat mówi o zachowanym oryginale lub jego kopii, ponieważ
awaria przywracania pliku może pozostawić wyłącznie zweryfikowaną kopię w backups.
Odmowa własności oraz ręczne otwarcie niejednoznacznego nagłówka nadal używają komunikatów D2. Nie dodano pól do plików sesji.

Osiem testów D7 w `chat/chat_streaming.sendTab.test.ts` wykonuje produkcyjne restore,
render dymków i wysyłkę: lista/fallback, PL/EN, naprawialny/nienaprawialny fixture.
Sprawdzają literalne teksty, pojedyncze powiadomienie, brak zmian źródła na odczycie,
kopię 1:1 po turze, zerową liczbę znaczników, odmowę modelu i zachowany szkic.
Warstwa Notice i MarkdownRenderer jest zastąpiona portem/atrapą hosta; układ i zachowanie
prawdziwego telefonu oraz synchronizacja GitSync/obsidian-git wymagają próby na urządzeniach.

### M2 D7b - stare okno i oczekujące usunięcie

Restore (lista/fallback) i pełne otwarcie przechowują w WeakMap okna ślad odczytu
z memory (`sessionRemovalContext`). `saveSendMessage` przekazuje ślad zamrożonego
okna, `handleSaveSession` ślad zapisywanego okna. To dane tylko w RAM, bez zmian
formatu vaulta i bez dodatkowych odczytów. Memory usuwa zakres obejmujący obce ID,
pozostawiając jawną listę usuwanych ID; przy niepewnej tożsamości `legacy:N` odmawia
przez publiczny `SessionRemovalConflictError`. Zawartość pliku decyduje także wtedy,
gdy naprawę wcześniej wykonał dopisek innego pisarza. Zdrowy zakres zostaje zakresem.

`safeErrorText` mapuje odmowę na `chat.session.removal_conflict` PL/EN. Bramka wysyłki
zachowuje szkic i dotychczasowe wiadomości, nie uruchamia modelu. Autosave pokazuje
Notice i nie potwierdza kolejki usunięć. Ponowne otwarcie daje nowy ślad i pozwala
powtórzyć świadome usunięcie. Naprawiony plik może pozostać na dysku mimo odmowy
usunięcia; nie cofamy bezpiecznej naprawy. Ślad legacy wymaga dokładnego prefiksu
event-logu, więc zmiana dawnych bajtów może wymagać otwarcia nawet bez zmiany sensu.

D7c zmienia rozpoznawanie w memory, bez nowych tekstów ani handlerów czatu.
Przykład o innych etykietach niż prawdziwe scalenie we wspólnej wiadomości przed
rozbieżnością jest zachowany, również bez ID. Te same etykiety przed rozbieżnością,
inne po niej, literalne znaczniki w dopisku jednej strony, niepełne bloki albo
niezgodny prefiks powodują `SessionConflictError` i istniejący komunikat PL/EN.
Remisy czasu odmawiają, gdy zostawiają niejednoznaczny wspólny nagłówek. Pełna
reguła, walidacja seq i wyjątek dla błędnych bloków strukturalnych: memory/CLAUDE.md.
Bez struktury znaczniki pozostają zwykłą treścią (`not-applicable`), również gdy
nie da się odróżnić prawdziwego konfliktu samych pól od przykładu. Po odmowie
plik pozostaje nietknięty; dalsza praca wymaga nowej rozmowy albo ręcznej naprawy.
Ślad starego okna jest teraz małym odciskiem (długość + FNV-1a), nie pełnym tekstem;
ponowne otwarcie i obsługa `SessionRemovalConflictError` działają jak wcześniej.

Osiem testów D7b w `chat_streaming.sendTab.test.ts` wykonuje produkcyjne restore,
edycję i kliknięcie wysyłki: PL/EN, jawne/legacy ID, naprawa teraz/wcześniej przez
osobny adapter. Sprawdzają tekst komunikatu, zachowane obce wiadomości, szkic i okno,
brak wywołania modelu przy odmowie oraz skuteczną ponowną edycję po otwarciu.

## Mobile M3 U20 - menu zaznaczenia na dotyk

`chat_ui.ts` przekazuje `Platform.isMobile` do `installSelectionMenu`; telefon i tablet
używają jednej ścieżki oceny `document.selectionchange`, bez desktopowych wyzwalaczy
`mouseup`/`keyup` na kontenerze. Mobilny `document.mouseup` tylko zwalnia blokadę menu.
Opcjonalny port timera pozwala testować 250 ms uspokojenia bez czekania. Zaznaczenie
musi należeć do treści `.cs-message__text` / `.cs-tile__body` tego kontenera;
nasłuch dokumentu nie przejmuje zaznaczeń z innego widoku. Pusty tekst, nagłówki
oraz zaznaczenia całkiem poza widoczną listą nie pokazują menu.

Czysta `mobileSelectionPosition` używa ostatniego prostokąta `getClientRects()`
i `MOBILE_HANDLE_GAP = 28` px pod zaznaczeniem. Przy braku miejsca wybiera pierwszy
prostokąt i `MOBILE_TOOLBAR_GAP = 64` px nad nim. To przybliżenia do sprawdzenia
na urządzeniu, nie pomiar systemowego paska. Pozycja jest ograniczona do listy;
przy braku miejsca również nad zaznaczeniem priorytet ma dostępność menu w liście,
więc odstęp może być mniejszy. Szerokość i wysokość menu są ograniczone przed
pomiarem: CSS zawija przyciski i udostępnia pionowe przewijanie w małym obszarze.
Geometria listy już uwzględnia U7, bez drugiego pomiaru klawiatury. Dodatkowe
przecięcie z górą panelu pola chroni tablet, który nadal ma panel absolutny.

Mobile pokazuje kolejno istniejące etykiety i18n Cytuj / Dodaj jako kontekst,
bez Kopiuj. Reguły `body.is-mobile .pkm-chat-view` dają przyciskom minimum
44 px wysokości i 14 px tekstu. U21 wyróżnia sam dymek ramką `--interactive-accent`,
tłem `--background-secondary` i mocniejszym cieniem; bazowe reguły desktopowe pozostają niezmienione.
Każdy przycisk przechowuje tekst z chwili pokazania menu. `pointerdown` i `mousedown`
na menu wywołują `preventDefault`, żeby nie przenosić fokusu. `touchstart` tylko
blokuje usunięcie menu (passive), ponieważ anulowanie tego zdarzenia może usunąć
późniejszy `click`. Uspokojenie pustego `selectionchange` podczas naciśnięcia
nie usuwa przycisku przed akcją. Kliknięcie wykonuje dotychczasową akcję i czyści
menu oraz zaznaczenie. U21 zwalnia blokadę przy każdym `pointerup`, `mouseup` lub
`touchend`, również wewnątrz menu i bez późniejszego `click`. Klik samego menu
zwalnia ją także wtedy, gdy nie dotarło zdarzenie puszczenia. Zwolnienie uruchamia
tę samą ocenę po 250 ms: brak zaznaczenia chowa menu, zachowane zaznaczenie odświeża
tekst i pozycję. Menu pozostaje przez te 250 ms dla oczekującego kliknięcia przycisku;
czas przytrzymania przed puszczeniem jest nieograniczony. Akcja sprząta oczekującą
ocenę, a bąbelkowanie jej kliknięcia nie uruchamia jej ponownie. Anulowanie gestu
lub nowe naciśnięcie poza menu nadal zwalnia blokadę.
Scroll chowa menu od razu i ponawia ocenę po 250 ms.
Escape anuluje oczekującą ocenę. Odpięcie usuwa nasłuchy dokumentu/kontenera,
kasuje timery obu platform i blokuje spóźnione callbacki przed odczytem DOM.
Cykl `_selectionMenuDetach` w renderze i zamknięciu pozostaje bez zmian.

`chat/selectionMenu.mobile.test.ts`: 38 testów na syntetycznym DOM i zegarze.
Cztery testy geometrii sprawdzają literalne pozycje pod/nad, obie krawędzie,
wieloliniowość i niski obszar. PL/EN sprawdzają debounce i dokładnie dwa przyciski;
desktop sprawdza brak reakcji na selectionchange, trzy etykiety, pozycję oraz
mysz/klawiaturę/scroll. Pozostałe sprawdzają zakres zaznaczenia, sześć kombinacji
naciśnięcia i akcji po utracie zaznaczenia, powrót po scrollu, panel tabletu
oraz wysokość listy U7, anulowanie gestu/Escape i sprzątanie na obu platformach.
Istniejące 10 testów menu pozostaje bez zmian asercji.
U21 dodaje 19 testów: dla pointer/mouse/touch klik paddingu i zanik zaznaczenia,
odświeżenie pozycji oraz późniejszy cytat z nowego tekstu, puszczenie bez kliknięcia
na paddingu i przycisku, a także obie akcje po długim naciśnięciu, utracie zaznaczenia
i puszczeniu. Osobny test sprawdza klik paddingu bez zdarzenia puszczenia.
Pierwotne sześć kombinacji naciśnięcia i akcji zachowuje wszystkie asercje.

Pomiar U20 w Chromium 153: produkcyjny kontroler menu i CSS, syntetyczna obudowa
czatu, PL/EN przy 360x804, 412x880 i 768x804. Sześć wariantów mobile mieści menu
w liście ponad panelem, z odstępami 28 px pod / 64 px nad i przyciskami 44 px,
tekstem 14 px; rzeczywiste zdarzenia dotyku Chromium wykonują cytat i kontekst.
Sześć par desktop przed/po ma identyczne etykiety i geometrię. To próba komponentu,
bez uruchomienia całego Obsidiana ani natywnego paska zaznaczenia.

Ograniczenia: atrapa AVA nie mierzy CSS ani natywnej kolejności zdarzeń.
Rzeczywista kolejność dotyku w Android WebView, pozycja paska systemu i możliwe
nakładanie oraz działanie z otwartą klawiaturą ekranową wymagają fizycznego telefonu.

## Mobile T1 - migawka środowiska

`RollingWindow.mobileEnvironment` zamraża możliwości przy pierwszej turze okna; nowe okno pobiera nową migawkę, więc zmiany w trakcie sesji nie są odzwierciedlane w prompcie.

### Blok kontekstu wiadomości

`contextBlock` zamraża `Now`/`Teraz` przy wysyłce. Do wiadomości człowieka dokłada ścieżkę
otwartej notatki, jej treść i obrazy po zmianie lub wypadnięciu poprzedniego wycinka z okna,
analogicznie aktywny artefakt oraz nieprzeczytaną pocztę. Wiadomości maszyny dostają czas
i ewentualną ścieżkę. Oczko respektuje No-Go, a po jego wyłączeniu pomijana jest też ścieżka.
`getMessagesForAPI` dodaje blok tylko w kopii dla modelu, a `_addTextStats` uwzględnia go w budżecie.
Dymki i streszczanie korzystają z treści rozmowy. Pole `context_block` ze zdarzenia aktywnej
sesji wraca z przesunięciem strefy przez `_restoredMessageMeta`; wiadomość maszyny ma w nim
`origin: 'machine'` i odczyt przywraca tylko `origin: 'machine'` (nigdy `human`, brak znacznika
zostawia nieznane pochodzenie). Ponowienie po wczytaniu nie daje nieznanej wiadomości
przywilejów człowieka, ale nie utrwala też `origin: 'machine'` (zapisuje je tylko gdy oryginał
miał jawny znacznik lub rozpoznany nagłówek maszynowy). Streszczanie traktuje żywe `origin: 'human'`
zawsze jako `USER` (nawet przy wklejonym nagłówku powiadomienia), rozpoznaje stare sesje 2.7 bez znacznika po
nagłówkach z `machineMessage.ts` (powiadomienie, pytanie, artefakt, wynik częściowy, komentarz
z notatki; oba języki), a wiadomości z role user, które wyglądają jak etykieta, cytuje `> `.

Kolejka zachowuje czas, otwartą notatkę i identyfikator artefaktu z chwili wysłania.
Jeśli kilka wpisów połączy się w jedną wiadomość, ta wiadomość bierze migawkę ostatniego wpisu.
Ponowienie zachowuje blok oryginału, a edycja tworzy nowy. Ponowienie przenosi też obrazy Oczka
z podmienianej wiadomości, pomijając obrazy z `userAttachments` (te wracają z załącznikami, więc
nie idą dwa razy). Po wczytaniu rozmowy obrazów nie ma w wiadomości z blokiem, więc otwarta
notatka z obrazami idzie jeszcze raz (treść i obrazy), dopóki wiadomość z tym blokiem w oknie
nie ma tych obrazów.

### Poprawki odbioru narzędzi vaulta i dostawców

Interpretacja mediów w _chatExecuteToolCall uwzględnia źródło rejestrowe pobrane przed wykonaniem. Tylko built-in może oddać bloki obrazów; dostawcy i MCP (source:user) oraz brak tożsamości dają zwykły JSON przez budżet, nawet gdy wynik przypomina kind:media.
# Przywołania artefaktów w historii

Kafelek rozpoznaje obecne nagłówki PL i EN, z identyfikatorem lub bez, a stan odczytuje z JSON-a wewnątrz `vault_content`. Starsze rozmowy zachowują obsługę nagłówka z tytułem i nieogrodzonego bloku JSON; uszkodzony JSON nie daje akcji otwarcia.


### Zbiorczy zapis zdarzeń rundy narzędzi (WYD-CHAT-04)

`_chatOnToolResults` i `_chatBeforeContinue` czekają na zapis przez `AgentMemory.appendSessionEvents`
przed kontynuacją rundy, z jednym odczytem sesji dla partii `mcp_call`/`mcp_error`
i jednym dla partii `agent_message` i `tool_result`.
Po błędzie I/O dopisku z ustalonym `BatchSessionWriteError.writtenCount` czat ponawia
pozostałe zdarzenia w kolejności przez `appendTurnSessionEvent`, z osobnym `catch` na zdarzenie.
Ten sam zapis pojedynczy obsługuje atrapy bez metody zbiorczej. Odmowa lub niepewny
stan pliku kończą zapis partii z ostrzeżeniem.

### 2.5.1 - okna bez `:has` w CSS telefonu

`ConsolidationProgressModal.onOpen` dodaje na `.modal` także `cs-consolidation-modal-host`
(odróżnia je od ArchiveModal, który dzieli `cs-archive-modal-wide`), a `SaveSessionModal.onOpen`
dodaje `pkm-phone-dialog-container` na `.modal-container`; jego `.modal` rozpoznaje dotychczasowe
`cs-save-session-modal-wide`. Reguły: `src/styles.css`, komentarz przy M3 U7/U9.

### Popout: dokument widoku (2.5.1)

Nasłuchy na dokumencie (menu zaznaczenia, `TriggerPopup`, okienka z `popover.ts`, globalny `keydown` widoku) i nakładki w `body` (podgląd obrazu, wybór agenta) idą przez `docOf(element)` z `core`, czyli dokument okna, w którym leży widok. Style osobnego okna daje `popoutSheets.ts` (`modules/crystal-soul`). Dokument jest liczony raz i zapisany obok nasłuchu (`handleGlobalKeydownDoc`, `_docMouseDoc`, `closeDoc`), żeby sprzątanie zdejmowało go z tego samego dokumentu. `selectionMenu` sprawdza typ węzła przez `Node.instanceOf` (porównanie z `instanceof` zawodzi dla węzła z innego okna). Atrapy `Element` w testach menu zaznaczenia mają `instanceOf`.

### 2.5.2 - "Skompresuj kontekst" bez gotowego streszczenia

`handleLoadSession` ustala przed otwarciem okna, czy rozmowę obejmuje L1 (`_findCoveringL1Summary`),
i podaje `OpenSessionModal.summaryRequests`:

- `0` (L1 jest): bez zmian, "Skompresuj kontekst" jest główny, ma fokus i wczytuje treść L1.
- `>0` (L1 nie ma): główny i z fokusem jest "Kontynuuj sesję", a drugi przycisk mówi, że streszczenie
  powstanie teraz i ile zapytań do modelu zużyje. Liczba pochodzi z tego samego podziału, który
  potem idzie do modelu (`sessionSummaryParts`). Budżet części to mniejsza z wartości `maxContextTokens`
  i znanego okna modelu (R-02), więc instancja modelu powstaje przed otwarciem okna, a katalog
  dostawcy może opóźnić okno o najwyżej 1,5 s. Limit czyta `modelContextTokens.ts` przez
  `contextBudgetResolver` (to samo źródło co rozmowa rodzica u subów); wartość zapasowa resolvera
  nie liczy się jako znany limit. Ta sama funkcja podaje okno konsolidacji (`consolidationRunner.ts`).

Streszczenie robi `sessionSummary.ts`: materiał i podział wspólne z L1 (`conversationTurns`,
`splitConversation` z `modules/memory`), prompt kompresji (`compression_prompt`), bo agent ma ciągnąć
rozmowę. Kolejne części idą przez "poprzednie podsumowanie", jak w kompresji okna. Wynik trafia
wyłącznie do okna jako wiadomość `system`: nie powstaje plik L1, sesja nie dostaje stempla, kandydaci
pamięci są pomijani (rozmowa dalej czeka na konsolidację). Koszt idzie do `CostLog` z rolą
`session-summary`.

- **Zapytanie leci poza `serializeSessionLifecycle`**, jak oczekiwanie na decyzję z okna. Trwały Notice
  pokazuje czekanie. `interrupted()` co 250 ms i przed wejściem do kolejki sprawdza `owner.current()`,
  widoczne okno, `is_generating` i liczbę wiadomości; każda zmiana przerywa zapytanie i wczytanie bez
  żadnego dopisku, a user dostaje krótki komunikat (zamknięty widok: bez komunikatu).
- **Model jest świeżą instancją** (`skipCache: true`): przerwanie woła `stopStream()`, które na wspólnej
  instancji ubiłoby turę innej zakładki.
- Brak modelu, błąd, zwis (limit `chat_stream_stall_timeout_ms`, bez ponowienia) i pusta odpowiedź
  wczytują całą rozmowę jak "Kontynuuj", z komunikatem mówiącym o tym wprost.
- ⚠️ Jedyne produkcyjne wejście do `handleLoadSession` to dziś przycisk przejęcia cudzej sesji
  w profilu (`openProfileSession`), a tam okno pokazuje Przejmij/Anuluj. Lista w profilu odświeża
  się po zamknięciu okna, więc po przejęciu przycisk znika (R-04). Wariant z trzema opcjami nie ma
  własnego przycisku; zobaczy go tylko ktoś, kto kliknie przejęcie na nieaktualnej liście, gdy
  sesja w międzyczasie stała się własna albo niczyja.

Testy: `chat/chat_session.summarizeNow.test.ts` (materiał, części, pięć porażek, sześć zmian rozmowy,
kolejka) i `chat/sessionActions.flow.test.ts` (przyciski, fokus, klik i komunikaty PL/EN, telefon i desktop).

## Model rozmowy: wybór modelu i siły myślenia

`chat/modelChoice.ts` jest API dla interfejsu, bez DOM: `listModelChoices`, `previewModelChoice`,
`applyModelChoice`, `checkContextFit`, `describeCurrentModel`, `getMessageModel`, `findModelChoices`.
Teksty ostrzeżeń i odmów dają `modelWarningText`/`modelRefusalText` (`chat/modelCommand.ts`).

- **Gdzie leży wybór:** `RollingWindow.modelChoice` (`{model?, effort?}`, obiekt niezmienny, zapis tylko
  przez `setModelChoice`). Okno jest rozmową: przechodzi przez przełączanie zakładek i tury w tle,
  a nowa rozmowa dostaje nowe okno, więc sama wraca do domyślnego. `get_chat_model` bez `choice` czyta
  okno widoczne; tura i providery okna podają swój wybór jawnie (`null` = świadomie bez wyboru).
- **Tura zamraża wybór** w `freezeTurnOwner` (`owner.modelChoice`). Kroki narzędzi i workerzy tej tury
  używają zamrożonego. Wiadomość z kolejki nie wchodzi w trwającą turę, gdy wybór zmienił się od jej
  startu: zostaje w slocie i rusza nowym modelem. Kompresja w trakcie tury (razem z tą na jej końcu)
  też idzie zamrożonym (`RollingWindow.compressionChoice`), a poza turą bieżącym.
- **Pamięć:** `app.saveLocalStorage('pkm-assistant.conversation-models')`, tablica
  `{path, epoch, model?, effort?}`, najwyżej 100 wpisów. Nigdy w nagłówku sesji: plik jeździ między
  urządzeniami, a różne wartości psułyby scalanie konfliktów. Wpis szukany jest najpierw po epoce, potem po
  ścieżce (M-03): epoka przeżywa zmianę nazwy agenta, a zarazem odsiewa starą rozmowę o tej samej nazwie pliku.
  Zapis: `applyModelChoice`. Przyjęcie wiadomości (`storeWindowChoice`) zapisuje wybór sprzed powstania pliku,
  a poza tym tylko przesuwa wpis na koniec kolejki i odświeża ścieżkę (M-07): limit wyrzuca najdawniej używany,
  a widok, który wyboru nie zmieniał, nie kasuje ani nie nadpisuje wpisu drugiego widoku tej rozmowy.
  Sprzątanie w tych samych dwóch miejscach co zgoda sesyjna: `applyPostArchiveAction` i wyrzucenie
  w `handleNewSession`. Zamknięcie zakładki zostawia wpis, bo rozmowa dalej jest aktywna.
- **Niedostępny model** (brak klucza, zamknięty sejf, usunięty dostawca) nigdy nie spada na inny. Komunikat
  mówi, który to przypadek (`chosenModelUnavailable`, M-08). Ponowienie i edycja sprawdzają model
  (`conversationModelProblem`, także domyślny), zanim cokolwiek usuną z okna lub pliku (M-02). Wiadomość z pola
  zatrzymuje się w fazie A i wraca do pola; wstrzyknięty wynik suba zostaje przyjęty i dopiero wtedy
  pokazuje błąd (inaczej dren podawałby go w kółko). `handle_error` pomija wtedy podpowiedź o modelu agenta.
- **Z lokalnego do chmury bez wyboru** (M-03): gdy ostatnią odpowiedź napisał model lokalny
  (`RollingWindow.lastAuthor`, także z pliku), a rozmowa bez wybranego modelu poszłaby do domyślnego w chmurze
  (zgubiony wpis, rozmowa z innego urządzenia, zmieniony model agenta), `pendingCloudConsent` każe zapytać.
  `askCloudConsent` stoi przed wysyłką, ponowieniem i propozycjami `/save session`. Odmowa
  oddaje tekst do pola, a przy zapisie sesji daje drogę bez modelu. Wynik i pytanie suba nie startują auto-tury:
  czekają w notifierze, aż człowiek wyśle wiadomość, a `waitsForConsent` mówi o tym raz na rozmowę, osobno dla
  wyniku i pytania, które może w tym czasie wygasnąć (N-09). Zgoda (`modelChoice.cloudConsent`) dotyczy jednego
  modelu, żyje do końca rozmowy także po restarcie, a `applyModelChoice` z ostrzeżeniem `local_to_cloud` też nią jest.
- **Streszczenie ma własną zgodę** (N-04, `chat/summaryModels.ts`). Streszcza osobny model, więc zgoda na model odpowiedzi
  nic o nim nie mówi. Rozmowa, w której odpowiadał model lokalny (`RollingWindow.localAuthor`, nie znika) albo której
  domyślny model jest lokalny, wychodzi tylko do modelu lokalnego, do ostatniego autora i do modelu ze zgodą. Kolejność:
  model streszczeń, lokalny model rozmowy, domyślny; pierwszy dozwolony streszcza, drugi jest zapasem. Gdy nie ma
  żadnego albo wszystkie zawiodły, a w chmurze został ktoś bez zgody, wynik to `needs_consent`: automat czeka i nic nie
  wycina, a ręczna kompresja (`compressWithConsent`) pyta o ten konkretny model.
- **Konsolidacja nie wynosi lokalnych rozmów** (N-05): `isLedLocally` każe archiwum zapamiętać, kto prowadził rozmowę
  (`local_model`, `modules/memory/CLAUDE.md`), a `startConsolidationRun` z modelem w chmurze omija takie pliki. Ręczny guzik
  pyta raz, z liczbą tych rozmów, które ten przebieg naprawdę by wysłał; odmowa pomija je i konsoliduje resztę.
- **Zasięg:** kompresja okna, streszczenie wczytywanej rozmowy, propozycje `/save session`, worker bez
  własnego modelu w YAML i sub innej roli, gdy żaden model nie jest dla niej ustawiony (`conversationModel`,
  `modules/tools/CLAUDE.md`). Konsolidacja, `web_read`, diagnostyka i profil zostają przy swoich. Bez wyboru kompresja idzie jak dotąd modelem
  sub-agentów, a gdy ten nie odpowie, próbuje modelu rozmowy (`fallbackModelProvider`).
- **Wczytanie starej rozmowy** zachowuje model zakładki, bo treść wchodzi do jej pliku; przejęcie zmienia
  plik, więc bierze wybór tamtej rozmowy.
- **Autor odpowiedzi:** `writtenBy: {platform, model}` na wiadomości asystenta, w pliku pole `**model:**`
  (`modules/memory/CLAUDE.md`). Archiwum (transkrypt) autora nie przechowuje.
- **Strażnik ciszy i kalibracja tokenów** pytają o `chat_model.providerId` tury. `streamMode: 'complete'`
  z metryczki dostawcy wyłącza strażnika.
- **Myślenie wyłączone** (M-06): `CurrentModel.thinkingOff` mówi, że model odpowie teraz bez myślenia mimo
  wybranej siły, bo wymaga myślenia z całej historii, a tej brakuje (DeepSeek z narzędziami: odpowiedź
  innego modelu, rozmowa po restarcie, odpowiedź bez myślenia). To ta sama reguła, którą stosuje
  `providers/deepseek.ts`; interfejs ma pokazać to zamiast siły (`thinkingOffText`).
- **Komendy `/` w trakcie tury:** rozpoznana komenda czeka w kolejce do końca tury i nigdy nie jest
  wstrzykiwana do modelu. `duringTurn: true` (`/model`) wykonuje ją od razu, z pominięciem kolejki.
- **Haki dla interfejsu:** `view._openModelChoice` (samo `/model`; `false` = nie ma guzika, komenda
  wypisuje listę) i `view._modelChoiceChanged` (odśwież guzik).

### Jedna kompresja okna naraz (M-01)

Ręczna, miękka i awaryjna idą przez `RollingWindow._summarizeOnce`: gdy jakaś trwa, następny chętny
dostaje jej obietnicę zamiast zaczynać drugą, a `getCompressionNeeded` mówi wtedy `summarize`, żeby
pętla dołączyła przed kolejnym żądaniem. Streszczenie obejmuje migawkę wiadomości z chwili wysłania.
Dopisane później zostają w oknie, a gdy przez nie nadal jest za dużo, `_compressBelow` robi drugi obieg.

- `interrupted` (Stop, zastąpienie strumienia, anulowanie w kolejce, usunięte wiadomości, `clear`) nie
  uruchamia zapasu, nie nakłada spóźnionego wyniku i nie wycina wiadomości. Zapas rusza tylko po
  prawdziwej awarii (`failed`); dopiero wtedy działa dawne awaryjne cięcie najstarszych.
- `beginTurn({signal, choice})` wiąże okno z turą: przerwanie jej sygnału ubija kompresję i nie pozwala tej
  turze zacząć następnej. `stop_all_turns` przerywa też kompresję po zakończonej turze.
- `stop_generation` anuluje kompresję okna, zanim odroczy się do końca przyjęcia wiadomości (N-07): przyjęcie czeka na
  streszczenie (`addMessage` przy twardym limicie), więc sam odroczony Stop czekałby na milczący model.
- `Summarizer` oddaje `null` po awarii, a przerwanie rzuca dalej (`isInterruptedStream`).
- Kompresja dostaje zawsze świeżą instancję modelu, bo na wspólnej z turą jedno zapytanie ubija drugie.

Testy: `chat/RollingWindow.compression.test.ts` oraz M-01 w `chat/modelChoice.flow.test.ts`.

Testy: `chat/modelChoice.flow.test.ts` (prawdziwa wysyłka do granicy sieci), `chat/modelChoice.test.ts`,
`slash-commands/save_session.model.test.ts`, `../tools/DelegateTool.conversationModel.test.ts`.

### 2.6 - rozmowa w trakcie archiwizacji (N-01, N-02)

Kolejność w `runSaveSessionFlow` po zatwierdzeniu: `lockForArchive` -> `_stopConversationWork` ->
`_saveForArchive` -> `applyDecision` -> `lock.archived()` -> wymiana okna; `release()` stoi w `finally`.

- **Blokada należy do okna rozmowy**, nie do widoku: inne zakładki wysyłają normalnie. Pyta o nią `send_message`
  (tekst, załączniki i wzmianki zostają w polu, a pole przechodzi do nowej rozmowy), dostawcy wyniku i pytania
  suba (zostają w notifierze), ponowienie, edycja, usuwanie i `_summarizeOnce`.
- `_stopConversationWork` zatrzymuje też `_preparingTurns`, poza wpisem z `command: true` (to komenda, która
  uruchomiła archiwizację), i czeka na `settled` zatrzymanych tur, najwyżej 3 s, żeby paragon przerwanej odpowiedzi
  zdążył do pliku.
- Tekst zakładki zarchiwizowanej i zamkniętej w tle idzie do historii pola (`retireDraft`).
- `handleSaveSession` zablokowanego okna czeka na wynik (`archiveSettled`): po udanej archiwizacji milczy, po nieudanej
  zapisuje. Nie wołaj go spod blokady i nie czekaj na niego, bo czekałby na siebie; do tego jest `_saveForArchive`.
- Po `archived()` okno zostaje zablokowane na zawsze. Nowa rozmowa ma nowe okno.

### 2.6 - naprawy po przeklikaniu guzików

Testy zachowania wszystkich punktów: `chat/chatButtons.flow.test.ts` (prawdziwy ChatView, AgentManager
i AgentMemory; atrapy tylko dla dysku, DOM-u hosta, powiadomień i sieci modelu).

- **Historia rysuje się raz.** `render_messages` tworzy wszystkie wiadomości synchronicznie i dopiero na
  końcu czeka na markdown. `await` w pętli pozwalał dwóm rysowaniom dokładać dymki na przemian.
  `_switchTab` czyta `_needsRefresh` przed jedynym rysowaniem. `_finalizeTurn` po zwolnieniu wpisu tury
  pyta o widoczne okno (`isSendWindowActive`), bo `_isTurnActiveTab` bez wpisu zawsze mówi "w tle".
  Kto dopisuje wiadomość do okna i maluje ją po `await`, porównuje `historyRenderMark` sprzed dopisania
  (`historyRender.ts`): inny znacznik = historia narysowała ją sama.
- **Szkic należy do zakładki.** `stashDraft` (`sendDraft.ts`) odkłada tekst, załączniki i wzmianki do tej
  samej mapy po oknie, z której `restoreSendDraft` oddaje nieudaną wysyłkę. Okno wymienione w tle bierze
  szkic ze sobą (`moveDraft`). Nietknięta kopia edytowanej wiadomości nie jest szkicem.
  **Edycja pożycza pole** (`editInField`): szkic, pliki i wzmianki sprzed niej czekają w tej samej mapie i wracają po
  Esc, po wyczyszczeniu pola, po usunięciu edytowanej wiadomości i zaraz po wysłaniu poprawki. Dopóki edycja trwa,
  `restoreSendDraft` nic do pola nie wkłada, więc kolejka oddana przez Stop też czeka i nie idzie razem z poprawką.
  Porzuconą poprawkę oddaje strzałka w górę, a przy zejściu z zakładki stoi za szkicem (`leaveEdit`). Tak samo
  (`leaveEdit` w `agentChanges.ts`), gdy agent rozmowy znika albo zmienia nazwę: edycja się kończy, a tekst zostaje w polu.
  `agent:switched` po zniknięciu agenta nie anuluje edycji, a `restoreSendDraft` wtedy jej nie otwiera. Tekst zamkniętej
  zakładki idzie do historii pola (strzałka w górę), a w całości, z plikami, czeka na ponowne otwarcie tej
  rozmowy z profilu. Szkic nie przeżywa zamknięcia panelu. Stop nie rusza kolejki innej otwartej zakładki.
- **Plik i dyktowanie należą do rozmowy, w której się zaczęły** (N-06): `captureDraftOwner` na starcie, `addToStoredDraft`
  na końcu. Inna zakładka na wierzchu = wynik czeka w szkicu swojej, z komunikatem; nowa rozmowa w tej samej zakładce
  dostaje go do pola; zakładka zamknięta = podyktowany tekst idzie do historii pola. Nowa asynchroniczna droga do pola
  musi iść tak samo, nigdy wprost przez `input_area` po `await`.
- **Nowy chat najpierw pyta.** Turę, edycję wiadomości i kolejkę zatrzymuje dopiero wybór w oknie; po nim
  rozmowa zapisuje się drugi raz, jeśli urosła. Pusta rozmowa nie ma o co pytać, więc przygotowywana
  wiadomość od razu wraca do pola. `/clear` podaje `{ command: true }`: własne wykonanie komendy też zapala
  `is_generating` i nie wolno go zatrzymywać, bo komenda wracałaby do pola.
- **Błąd zapisu ma komunikat** (`saveFailure.ts`), raz na serię w danej rozmowie: z `handleSaveSession`
  i ze zdarzeń tury (`ChatTurn.onSaved`). Udany zapis milczy i kończy serię. Milczymy, gdy plik przeniosła
  przyjęta właśnie decyzja, a widok jest już zamknięty, oraz dla tury przerwanej.
- **Po powrocie dysku plik najpierw dostaje to, czego mu brakuje.** Nieudany dopisek zgłasza `conversationFile(window).refused()`
  (to nie jest seria komunikatów, którą zamyka byle udany zapis). Każdy następny dopisek tej rozmowy (pytanie, runda
  narzędzi, odpowiedź, paragon, streszczenie) woła przed sobą `completeSessionFile`: pełny zapis po identyfikatorach.
  Gdy i on się nie uda, nowszy wpis nie wchodzi, bo stanąłby przed brakującymi, a pytanie wraca do pola. Nowy dopisek do
  pliku aktywnej rozmowy musi iść tą samą drogą. Zdarzenia spoza okna (`mcp_call`) z czasu awarii przepadają, wiadomości nie.
- **Okno się skraca, a plik ma mieć wszystko (K-03).** `conversationFile.ts` pamięta to, czego nie widać w `messages`:
  wiadomości, które zeszły z okna przed zapisem (streszczenie, przycięcie), pełne wyniki narzędzi skrócone w oknie i wpisy
  przerwanej tury, których nikt jeszcze nie dopisał (`noteRound`, `noteUnwritten`, `requireWritten`). `begin()` oddaje je przed resztą okna, `done()` zwalnia
  po udanym zapisie. Udany pojedynczy dopisek zgłasza `noteSaved`. Skracania to nie wstrzymuje, a streszczenie, którego
  dysk nie przyjął, czeka na następny udany zapis (`summaryWaits`).
- **Pliku, którego nie da się uzupełnić, nie udajemy pełnego** (`reportLostFile`, raz na serię): zniknął, należy do innej
  rozmowy albo urządzenia, ma nierozwiązany konflikt. Gdy zniknął, następna wiadomość zakłada nowy z całą rozmową z okna.
- **Wynik konsolidacji ogłasza tylko `runSaveSessionFlow`** (zarchiwizowana, anulowana, niezarchiwizowana, notatki
  nieudane, niepełna pamięć). Wołacze zgłaszają wyłącznie wyjątek.
- **Po restarcie na wierzchu stoi ta zakładka co przedtem, w dawnej kolejności** (`openTabs.ts`, pamięć lokalna urządzenia, nigdy
  plik sesji). Czas pliku tego nie mówi: zamykanie dopisuje coś do wszystkich rozmów naraz. Zapis idzie razem z niewysłanym
  tekstem (`watchUnsent`), dopiero po `restoreTabLayout`, bo wcześniej widok ma jedną zakładkę domyślnego agenta. Pusta rozmowa nie ma
  pliku, więc zna ją tylko ten zapis i to on ją odtwarza. Gdy rozmowa z wierzchu zniknęła albo należy do innego urządzenia,
  na wierzchu stoi najnowsza rozmowa domyślnego agenta. Każda odtworzona zakładka dostaje domyślną autonomię SWOJEGO agenta.
- **Zamknięta zakładka nie wraca sama, a rozmowa zostaje aktywna.** `closedTabs.ts` pamięta ją na tym urządzeniu
  (pamięć lokalna, tożsamość po epoce, limit 300), nie w pliku sesji: drugie urządzenie ma własne zakładki, a zmiana
  nagłówka psułaby scalanie. `_restoreSessions` ją pomija i w ścieżce zapasowej zeruje wskaźnik pamięci, bo nowe
  pytanie weszłoby do zamkniętej rozmowy. Powrót: profil agenta, Persona, Aktywne sesje, „Otwórz w czacie"
  (`openProfileSession` -> `openActiveSession`), do własnej zakładki i razem ze szkicem, z którym ją zamknięto
  (`parkDraft`, także po restarcie i z ostatniej zakładki, której pole przechodzi do nowej rozmowy puste). Otwarcie, przejęcie z drugiego urządzenia, archiwizacja i kosz zdejmują znak. Gdy zapis przy zamykaniu się nie udał, znaku nie ma.
  Agent dodany plusem nadal dostaje pustą rozmowę.
- Wstawienie skilla, suba lub narzędzia woła `_showInputField`, zanim ustawi fokus. Skill z pytaniami
  dokłada treść za wpisanym tekstem. Artefakt z listy wraca do otwartej karty `markdown` tej notatki.
- `agent:updated` odświeża tarczę i kłódkę.

### Układ 2.6: jeden rząd pod polem zamiast paska bocznego

Od 2.6.1 dotyczy też telefonu; czym się tam różni, mówi sekcja „Telefon 2.6.1”.

- **Góra** (`_renderTabBar`, `.cs-head`): przewijają się tylko zakładki; plus, „Nowy chat" i „⋯" stoją obok
  przewijania, więc nie wypadają poza panel. Krzyżyk na zakładce w tle (`_closeTab`) najpierw ją pokazuje,
  bo zamykanie zna tylko rozmowę widoczną, i na końcu wraca do poprzedniej. `announceTabClose` sprawia, że
  tak pokazana zakładka nie odbiera czekających wyników subów ani wiadomości z kolejki, czyli nie rusza tury.
- **Rząd** (`composerBar.ts`): `refreshComposer` rysuje cały stan z bieżących danych. Wołają go zmiana agenta,
  zakładki, modelu, autonomii, zapis Ustawień (`settingsStore.onChange`), odtworzenie sesji i koniec odpowiedzi.
  `updateComposerContext` rusza samo kółko, bo leci po każdym zdarzeniu zużycia.
- **O miejscu decyduje szerokość panelu.** `fitComposerBar` mierzy rząd i dokłada klasy po kolei: `is-compact`
  (napisy i pełna nazwa modelu), `is-tight` (procent), `is-tiny` (nazwa z wielokropkiem), `is-micro` (ikona modelu).
  To tylko wybór, co schować: Wyślij i Stop trzyma w panelu sam CSS, bo miejsca ustępuje wyłącznie lewa grupa.
  Dlatego mierzymy lewą grupę, a nie rząd, który nigdy nie wystaje. Kto zmienia treść rzędu poza
  `refreshComposer` (chip zadań, licznik nagrania), woła `_refitComposer`. Gdy i ikony się nie mieszczą
  (200 px, mikrofon i lista zadań naraz), lewa grupa zawija się do drugiej linii.
- **Okienka** (`popover.ts`) są dziećmi widoku, nie guzika. Naraz otwarte jest jedno (`view._popover`). Esc
  łapiemy w fazie przechwytywania, żeby globalny nasłuch nie przerwał nim odpowiedzi; Esc i kliknięcia w oknach
  Obsidiana omijamy. Tab krąży w środku. Nazwę daje `aria-labelledby`, nigdy `aria-label` na kontenerze:
  Obsidian robi z niego dymek nad całym okienkiem. `refresh()` zachowuje fokus (`data-key`) i przewinięcie. Dopóki okienko jest otwarte,
  koniec odpowiedzi nie przenosi fokusu do pola.
- **Esc a okna Obsidiana** (`overlayWatch.ts`): Obsidian zamyka swoje w fazie przechwytywania przed nami i stawia
  `preventDefault` przy każdym Esc, także w zwykłym czacie, więc `defaultPrevented` nic nie mówi. Pamiętamy,
  kiedy z `body` ostatnio zniknęło okno, menu albo podpowiedź, i porównujemy z `event.timeStamp` w zegarze
  tego samego okna przeglądarki. Pyta o to globalny `keydown` i `popover.ts`.
- **Formularz pytań skilla** (`_showSkillPreQuestions`) żyje poza okienkiem, w `skillForms`: osobno dla każdej rozmowy
  (klucz: `RollingWindow`) i skilla, tylko w pamięci. Klik obok go nie zamyka (`keepsInput`), a po innym okienku, innej
  zakładce i `renderView` wraca przez `_popoverClosed`, bez zabierania fokusu. Zamknięty przez Esc, Wstecz albo uchwyt sam nie
  wraca, ale trzyma odpowiedzi, aż user znów wybierze ten skill. Kasuje je Użyj, Anuluj, koniec rozmowy i zmiana pytań lub treści skilla.
- **Zużycie subów** (`subUsage.ts`): liczy je zdarzenie `task:finished` rejestru, także dla biegów w tle i wnuków.
  Wynik narzędzia i doręczenie są drugim wejściem do tej samej księgi, więc nowe miejsce ma wołać
  `countFinishedRun`, nie `tokenTracker.record`. Zera z `estimated` znaczą „nie wiadomo".
- **Zmiana modelu** idzie przez `changeConversationModel` (pytanie przed wyjściem z komputera do chmury), tak
  samo z okienka i z `/model`. `currentModelNotes` w `modelPanel.ts` jest miejscem na zdania o bieżącym modelu.
- **Przewijanie** (`answerScroll.ts`): własna wiadomość włącza podążanie, ruch usera w górę je wyłącza, powrót
  na dół włącza z powrotem. Stan jest przy oknie rozmowy, więc przeżywa zmianę zakładki. Przewinięcie usera poznajemy
  po wejściu (kółko, dotyk, klawisz, suwak), bo listę przewija też samo malowanie. Na telefonie decyduje nadal
  odległość od dołu, a `scrollToFinalMessage` używa tam dawnego selektora. Kafelek przerwanej odpowiedzi powstaje dopiero po
  Stopie, więc sam dosuwa listę do dołu, żeby było widać jego guziki.
- **Miejsce po przerysowaniu** (`historyPlace.ts`): `render_messages` stawia dymki od razu, a markdown i obrazy dostają
  wysokość później, więc zapisana liczba pikseli kończyła się na krótszej liście. Przy wyjściu z zakładki `rememberHistoryPlace`
  zapisuje przy oknie rozmowy koniec albo czytaną wiadomość z odległością od góry okna, a `holdHistoryPlace` po powrocie,
  po starcie i po wczytaniu rozmowy ustawia to miejsce (bez zapisu: koniec) i poprawia je z `ResizeObserver` na dymkach.
  Pilnowanie kończy pierwszy ruch usera na liście, cofnięcie listy suwakiem, każde następne `render_messages`, przewinięcie
  do odpowiedzi i `onClose`. Odpowiedź skończona w tle pokazuje swój początek, chyba że user przewinął wyżej.
  Kafelek przegapionego błędu ma pierwszeństwo przed oboma: `showEndNext` przed `showMissedError`, `holdHistoryPlace` po nim.
  Pozycję ustawiamy `scrollTo` z `behavior: 'instant'`: lista ma w CSS `scroll-behavior: smooth`, więc zwykłe przypisanie
  `scrollTop` to animacja do nieaktualnego celu. Kto rysuje historię poza tymi trzema wejściami, sam woła `holdHistoryPlace`.
- **Błąd własnej wiadomości** (`showErrorTile` z `own`) zawsze przewija do kafelka. Kafelka nie ma w oknie rozmowy, więc
  zakładka w tle dostaje dymek, a kafelek po powrocie (`keepErrorForTab`).
- **Nazwa zakładki** (`tabTitle.ts`): data tylko przy rozmowie wczytanej z dysku i przy kilku rozmowach jednego agenta.
  Nazwa pliku trzyma UTC, pokazujemy czas usera (`sessionStartedAt` z `modules/memory`).
- **Podpisy modeli** liczą się z `writtenBy` odpowiedzi, a kreska na końcu rozmowy z bieżącego wyboru, więc na
  żywo i po otwarciu wychodzą te same. Kreska na końcu to zapowiedź: jest jedna na widok i znika, gdy przed
  odpowiedzią wybór się zmieni. Dopiero pierwszy podpis nowego modelu (`renderAnswerLabel`) stawia ją na stałe
  przed pytaniem, na które odpowiada. Kotwicą jest ostatni element rozmowy: linię łączącą kafelki (`PASSING`) czat
  co chwilę stawia na końcu listy od nowa. W trakcie odpowiedzi nowa zapowiedź czeka na jej koniec.
- **Skracanie na prośbę** (`runManualCompression`): jedno potwierdzenie, streszczenie niezależnie od progu
  (`performTwoPhaseCompression(false, true)`), bez kafelka awarii, na końcu liczby przed i po.
  Różnicę mierzymy tylko na wiadomościach objętych skracaniem, bo w trakcie dochodzą nowe pytania i prompt.
  Przerwanie (`interrupted`) ma inny komunikat niż brak streszczenia.
- **Archiwizacja** ma w oknie dwa warianty: „Archiwizuj sesję" i „Archiwizuj i zamknij chat". Akcja `archive_new`
  nie ma już guzika; gałąź w `applyPostArchiveAction` została, bo opisują ją testy współbieżności.

Testy: `chat/chatButtons.flow.test.ts`, `chat/composer.test.ts`, `chat/modelLabels.test.ts`,
`chat/manualCompression.test.ts`, `chat/overlayWatch.test.ts`, `chat/sessionActions.flow.test.ts` (wejścia komputera i telefonu), `chat/sheet.test.ts`.
AVA nie ma silnika układu: szerokości i położenie okienek sprawdza się w prawdziwym Obsidianie.

### 2.6 - drobiazgi po drugiej próbie

- **`/save`** idzie przez `saveOnRequest` (`saveFailure.ts`): zawsze jest odpowiedź, także w trwającej serii błędów, którą autozapis przemilcza.
- **"Zapisz i zakończ" przy modelu lokalnym** czeka w kolejce do modelu. `streamToComplete` zgłasza to przez `onWaiting`, a okno mówi "Czekam na wolny model". Budzik ciszy rusza dopiero, gdy żądanie wejdzie do modelu.
- **Paragon częściowy** nie powstaje, gdy model padł, zanim cokolwiek napisał albo zrobił (`turnPartial.ts`). Mówi o tym kafelek błędu.
- **Nazwa pliku w dymku** bierze się z `userAttachments` w oknie. Plik sesji jej nie ma, więc po restarcie dymek jest bez niej.
- **Numer w nazwie zakładki** (`tabTitle.ts`) pojawia się tylko, gdy dwie otwarte rozmowy agenta zaczęły się w tej samej minucie; to numer z nazwy pliku.

### 2.6 - usunięty agent i zmiana nazwy

- **Agent rozmowy bierze się z jej zakładki** (`conversationAgent.ts`), nigdy z `getActiveAgent()`. Po usunięciu agenta aktywnym zostaje
  ktoś inny, a przy dwóch panelach czatu aktywny bywa agentem drugiego. Nowe miejsce w tym module pyta `conversationAgent(view)` /
  `conversationMemory(view)`; `null` znaczy "nie ma agenta" i nie wolno go zamieniać na aktywnego.
- **Czy agent jest, rozstrzyga menedżer** (`isAgentGone`), przy każdym pytaniu. Zakładka nie pamięta usunięcia, więc agent, którego plik
  wrócił po synchronizacji, dostaje swoją rozmowę z powrotem. Agent założony od nowa pod tą samą nazwą też, razem ze starym folderem pamięci.
- **Rozmowa usuniętego agenta jest do odczytu.** `followAgentList` (`agent:deleted`, `agents:reloaded`, `agent:created`) zatrzymuje turę, kolejkę,
  streszczanie i suby tą samą drogą co zamknięcie zakładki, a teksty wracają do pola. `showAgentState` pokazuje zdanie, blokuje pole i chowa
  guziki klasą `is-agent-gone`; puste pole znika. Każde wejście, które zmienia rozmowę, woła `refuseWithoutAgent`: wysyłka, ponowienie, edycja,
  usuwanie, skracanie, menu rozmowy. Tekst wtyczki i wynik suba nie wchodzą. Zamknięcie takiej zakładki nic nie zapisuje i nie obiecuje
  zapisu; po ostatniej zostaje zakładka agenta, który jest.
- **Plik agenta usunięty na innym urządzeniu**: `checkAgentFiles` przed wysłaniem (faza odczytów) i co 15 s.
- **Zmiana nazwy we wtyczce** (`agent:renamed`): `moveTab` zmienia nazwę, ścieżkę i klucz zakładki, a trwająca tura dostaje nowy adres przez
  `followAgent` i kończy się normalnie. Potem jeden pełny zapis, bo dopiski z czasu kopiowania folderu zostały w starym pliku. Wynik suba
  zleconego przed zmianą znajduje rozmowę po `formerSessions`. Teksty odłożone na urządzeniu przepisuje `renameUnsentAgent` z `src/main.ts`,
  bo czat bywa wtedy zamknięty. Okno rozmowy pyta o nazwę właściciela za każdym razem.
- **Zmiana nazwy na innym urządzeniu** wygląda jak usunięcie i nowy agent. Rozmowa przechodzi do tego, który ma jej plik z tą samą epoką.

Testy: `chat/chatButtons.flow.test.ts` (od "Usunięty agent"), `../agents/AgentManager.files.test.ts`.

## Odpowiedź ucięta przez limit długości (2.7.1)

`_finalizeTurn` czyta `RunAgentLoopResult.cutOff` i rysuje żółty kafelek w dymku odpowiedzi (bez dymku: na końcu listy, a dla zakładki
w tle po powrocie, tą samą drogą co błąd). Kafelek jest tylko na ekranie: w oknie rozmowy i w pliku sesji zostaje sam tekst modelu, więc
po przerysowaniu listy komunikat znika. `cutOffNotice.ts` podaje limit, który naprawdę obowiązywał, i pole, które o nim decyduje
(własne pole dostawcy albo ogólne). Przy pełnym oknie modelu (`cause: 'context'`) nie radzi zmiany limitu, tylko skrócenie rozmowy. Gdy limitu nie wysyłamy albo lokalny model skończył przed nim (skończyło się jego okno), odsyła do
ustawień serwera. Samej odpowiedzi nie kontynuujemy.

Wywołania narzędzia uciętego w połowie pętla nie oddaje do `_chatExecuteToolCall`, więc `turn.rawResults` go nie zna:
`_chatOnToolResults` bierze wtedy powód z `ToolResultEntry.error` i pokazuje go w kafelku narzędzia oraz w dzienniku (`mcp_error`).

Test: `chat/chat_streaming.cutOff.test.ts` (ramki sześciu dostawców, PL i EN, tło, urwane narzędzie).

## Konto ChatGPT w czacie (2.7)

`ModelChoiceAvailability` ma dodatkowo `signed_out` i `plan_off`; teksty są w `modelGate.ts`, `modelCommand.ts` i `modelPanel.ts`, a
`noModelError` mówi o logowaniu zamiast o kluczu, gdy domyślny model jest z konta. Siłę myślenia modelu z konta rozstrzyga jego
katalog (`getAccountModels`), nie nazwa. Strażnik ciszy milczy, gdy w chwili ciszy
`chat_model.answersAtOnce` (komputer za proxy przechodzi na całość naraz w trakcie tury). Model na koncie kończy listę kandydatów do
streszczenia (`summaryModels.ts`), także bez logowania: zamiast innego modelu jest komunikat o logowaniu (`turnOwner.ts`). `/save session`
mówi o logowaniu i nie uruchamia konsolidacji bez modelu, bo sklejone podsumowania zostałyby na stałe.

- **Nazwy:** `shortModelName` i `modelFullName` biorą widok, bo nazwa (`GPT-6.2-Sol`) leży w katalogu konta. Zostaje też po
  wylogowaniu; bez katalogu jest identyfikator. W zapisie rozmowy i wyborze modelu jest zawsze identyfikator.
- **`accountTile.ts`:** odmowa ChatGPT ma własny kafelek zamiast czerwonego. O rodzaju decyduje wyłącznie `error.code`
  (`KIND_BY_CODE`), nigdy treść. `ConversationModelUnavailableError.code` niesie te same kody, gdy zatrzymujemy się przed wysłaniem.
  Kafelek nie jest wiadomością: znika przy następnej, a prośba o logowanie także po nowym logowaniu (`settleAccountTiles`; sam stan `available`
  nie wystarczy, bo kod `subscription_sharing_invalid_user` przychodzi przy koncie, które tu wygląda na działające). Prośba z zakładki
  w tle i spóźniona odmowa przepadają, gdy w międzyczasie ktoś się zalogował; zostaje zdanie, żeby wysłać wiadomość jeszcze raz. Liczy się
  logowanie, z którym poszło odrzucone żądanie (`ctx.signIn`, odświeżane w `onGateAdmitted`), nie to z chwili błędu. Nie dopisuj do
  niego, kiedy limit wróci: serwer tego nie podaje. Okno logowania otwiera `plugin.openChatGptSignIn`, bo czat nie importuje shella.
- **`planLine.ts`:** napis "Using ChatGPT plan" tylko wtedy, gdy następna wiadomość pójdzie z planu. Komputer: pasek nad panelem, `bottom`
  i miejsce na dole rozmowy ustawia `reserveSpace`. Telefon: element kolumny, 25 px miejsca przy celu dotyku 44 px. Miejsce oddają mu
  dodatki nad polem, a gdy samo pole i guziki zabierają ekran, napis znika (`is-squeezed`). Wyślij stoi wtedy dokładnie tam, gdzie bez
  napisu. Liczymy sumę części panelu, nie jego wysokość, bo ta ma górną granicę.
- **`waitingAnswer.ts`:** gdy `answersAtOnce`, wskaźnik pracy dostaje zegar liczony od początku tury, pasek i zdanie, że odpowiedź przyjdzie
  w całości. Zegar sam się zatrzymuje, gdy wskaźnik wypadnie z dokumentu. Stop mówi wtedy, że wiadomość mogła się już policzyć do planu.
- **Okienko modelu:** `modelGroups` dzieli listę na ChatGPT, klucze i lokalne tylko wtedy, gdy są w niej modele z ChatGPT. "Dodaj model
  w Ustawieniach" otwiera kartę ChatGPT zalogowanemu, a pozostałym sekcję Modele (`openSettingsSection`).
- Widok słucha konta przez `onAccountChange` (`_accountUnsub`), bo logowanie i katalog zmieniają się poza ustawieniami.

Testy: koniec `chat/chatButtons.flow.test.ts`, `chat/planLine.test.ts`, `chat/modelGate.account.test.ts`.

Bez wybranego modelu (`resolveModelSelection` = `null`) `noModelError` prosi o wybór modelu
(`chat.model_choice.not_selected`), gdy dostawca nie bierze klucza (`ollama`) albo żadnego nie wskazano;
dostawca z brakującym kluczem dostaje `NOT_CONFIGURED`, bo ten tekst rozpoznaje `addDeviceModelHint`.
Test: `chat/modelGate.notSelected.test.ts`.
