# modules/models/

Gemini odtwarza nazwę odpowiedzi narzędzia z wcześniejszego `tool_calls` według
`tool_call_id` i grupuje wszystkie wyniki danej tury modelu w JEDNĄ turę `user`
z częściami `functionResponse` ułożonymi w kolejności wywołań z tej tury (także dla
wielu wywołań tej samej funkcji).

Resolver uwzględnia wersję skrótu klucza API (synchroniczny podwójny FNV-1a + długość;
mapa `_keyVersions` nie przechowuje jawnego sekretu), host i parametry
(`maxOutputTokens`, `temperature`, `keepAlive`) w kluczu pamięci; dla danej roli,
agenta i platformy przechowuje co najwyżej bieżącą konfigurację (twardy limit 16 wpisów
LRU). Funkcja `getModelConfigSignature()` (eksport z `index.ts`) udostępnia tę samą
sygnaturę na zewnątrz, dzięki czemu `modules/chat/chat/chat_model.ts` wykrywa zmianę
klucza lub hosta i odświeża `env.chatModel` (trwająca tura zachowuje swoją referencję).
Zmiany modelu i parametrów w sekcji Modele dodatkowo czyszczą cache oraz `env.chatModel`.
Konfiguracja modelu w formacie `prefiks/reszta` traktuje znany identyfikator platformy
jako prefiks platformy; nieznany prefiks zostaje częścią nazwy modelu wyłącznie na
platformach oznaczonych `modelIdsContainSlash: true` (np. `meta-llama/llama-3.3-70b-instruct`
na `open_router`), a na pozostałych oznacza nieznaną platformę (resolver zwraca `null`).
Podpowiedzi modeli embeddingu pochodzą ze wspólnych domyślnych wartości modułu embedding.

**Modele czatu - jedna klasa modelu + dziesięciu bezstanowych dostawców.** Uniwersalna warstwa
nad dziesięcioma platformami: ChatGPT (abonament, `chatgpt`), Anthropic, OpenAI, DeepSeek, Gemini, Groq, Ollama, OpenRouter,
xAI, LM Studio. `ChatModel` to JEDYNY obiekt, jaki reszta pluginu trzyma w ręku;
`modelResolver` jest fabryką instancji per rola (main / researcher / sub_worker; `minion` =
legacy alias przyjmowany jeszcze jeden release).

> ✅ **Moduł kompletny.** `ChatModel`, `registry`, `capabilities` i wszystkich dziesięciu
> dostawców (na bazie kształtu OpenAI: deepseek, groq, lm_studio, open_router, xai; Responses API: openai,
> chatgpt; własny kształt: anthropic, gemini, ollama) mają REALNE implementacje. Zero `not implemented` w źródłach
> modułu poza jednym komentarzem opisowym w `testing/harness.ts`, dotyczącym atrap testowych,
> nie kodu produkcyjnego. Pokryty testami (`npx ava "modules/models/**/*.test.ts"`).

**Status:** 🚀 **ACTIVE**.

---

## Co tu jest

```
modules/models/
├── index.ts                     # publiczne drzwi (barrel)
├── contracts.ts                 # KONTRAKT modułu: typy, interfejsy, stałe pinowane testami
├── CLAUDE.md                    # ten plik
├── ChatModel.ts                 # klasa modelu: bramka, trzy wyjścia streamu, polityka 429, Stop
├── reasoningHistory.ts          # czyje myślenie wolno odesłać i kto żąda pełnej historii myślenia (DeepSeek)
├── thinkingRefusals.ts          # pamięć procesu: modele, które odmówiły trybu myślenia, i pokazane komunikaty o oknie
├── defaultModels.ts             # DEFAULT_MODELS - jedyne miejsce z nazwami domyślnych modeli
├── registry.ts                  # PROVIDER_INFO (metryczki) + CHAT_PROVIDERS + resolveProvider
├── modelResolver.ts             # fabryka per rola - pięciostopniowa drabinka (logika WŁASNA)
├── requestGate.ts               # bramka równoległości per platforma (logika WŁASNA, 1:1)
├── ReasoningTagFilter.ts        # maszyna stanów `<think>…</think>` + rezerwa + rollback
├── capabilities.ts              # isVisionModel - czy model umie w obraz
├── cache_utils.ts               # limity wyjścia + metadane cache promptu (logika WŁASNA)
├── semanticStatusText.ts        # status indeksu semantycznego jako czysta funkcja (bez obsidian)
├── embedTimeoutInput.ts         # parseEmbedTimeoutSeconds - pole „Limit czasu żądania" embeddingu (sekundy → ms)
├── SettingsContent.ts           # render sekcji „Modele" w Ustawieniach
├── SettingsSection.ts           # rejestracja sekcji w rejestrze shella
├── testing/harness.ts           # atrapy testów modułu (NIE kod produkcyjny, AVA go nie odpala)
├── chatgpt/                     # konto ChatGPT: logowanie, token, sieć, katalog, modele w bibliotece (sekcja na końcu)
└── providers/                   # dziesięciu dostawców, jeden plik = jedna platforma
    ├── OpenAiCompatibleProvider.ts   # baza kształtu czatu OpenAI: pięciu dostawców i `openai` pod własnym adresem
    ├── responses.ts                  # Responses API: wspólna rozmowa, dekoder i odczyt ciała dla `openai` i `chatgpt`
    ├── toolImages.ts                 # przenoszenie obrazów narzędzi do wiadomości user
    ├── toolCallIds.ts                # identyfikatory narzędzi z cudzej historii w kształcie dostawcy docelowego
    ├── deepseek.ts  groq.ts  lm_studio.ts  open_router.ts  xai.ts
    ├── openai.ts                     # Responses API na kluczu; pod adresem spoza OpenAI dawne `/chat/completions`
    ├── chatgpt.ts                    # Responses API na abonamencie (bez klucza)
    ├── anthropic.ts                  # Messages API (własny kształt)
    ├── gemini.ts                     # generateContent (własny kształt, strumień = TABLICA JSON)
    └── ollama.ts                     # /api/chat, NDJSON (własny kształt)
```

**Czego tu NIE MA:** transportu HTTP. `HttpClient`, `StreamTransport`, parsery ramek
(`SseFrames`, `NdjsonFrames`) i `STREAM_TRANSPORT_TIMEOUT_MS` mieszkają w **`core/http/`** -
potrzebują ich DWA moduły (`models` i `embedding`), a moduły nie importują się nawzajem po
bebechach. Ten moduł je KONSUMUJE przez `core/index.js` (wstrzykiwane w `ChatModelDeps`).

---

## Public API (`index.ts`)

**Wartości:**

| Eksport | Po co |
|---|---|
| `createModelForRole(plugin, role, agent?, delegateConfig?, callerSkipCache?, pinnedModel?)` | Fabryka modelu per rola - pięciostopniowa drabinka + cache instancji |
| `getModelConfigSignature(plugin, role, agent?, delegateConfig?, pinnedModel?)` | Sygnatura bieżącej konfiguracji modelu (bez jawnego klucza) dla walidacji `env.chatModel` |
| `resolveModelSelection(plugin, role, agent?, delegateConfig?)` | Który model wyjdzie z drabinki i z którego stopnia (`sub`/`agent`/`device`/`library`/`settings`, a `agent_main` = rola suba bez własnego modelu); nazywa też model bez klucza |
| `getModelAvailability(plugin, platform)` | `available` / `no_key` / `no_provider`, a dla dostawcy z kontem `signed_out` / `plan_off`; bez sieci |
| `isForeignReasoning`, `needsReasoningHistory`, `hasReasoningGap` | Myślenie w historii od innego modelu (sekcja niżej) |
| `getModelsForRole(pkmSettings, role)` | Lista modeli dla roli z biblioteki modeli |
| `isLocalPlatform(platform)` | `true` dla `ollama`/`lm_studio` (dane zostają na maszynie usera) |
| `clearModelCache()` | Czyści cache instancji (zmiana ustawień, przełączenie agenta) |
| `createChatModel(deps)` / `ChatModel` | Model z zależności - jedyna droga jego powstania |
| `CHAT_PROVIDERS` / `PROVIDER_INFO` | Rejestr dostawców + ich metryczki (dla `config/runtimeConfig.ts`) |
| `DEFAULT_MODELS` | Domyślny model per dostawca; puste = brak (`ollama`) |
| `buildCacheMetadata(usage)` | Metadane cache promptu składane przez konsumentów |
| `resolveOutputLimit({settings, platform, modelId})` | Limit odpowiedzi, który idzie do dostawcy; `undefined` = nie wysyłamy go (gotcha 14c) |
| `isVisionModel(model)` | Czy model obsługuje obraz (decyzja o stripie multimodalnym) |
| `registerSettings(registry)` | Rejestracja sekcji „Modele" w Ustawieniach |
| `getAccountModels(plugin, platform)` | Katalog modeli konta z pamięci urządzenia; podaje się go do `supportsEffort` |
| `usesAccount(platform)`, `getAccountRefusal(plugin, platform)` | Czy dostawca działa na koncie i gotowe zdanie, gdy z konta nie da się teraz skorzystać (`null` = można albo nie dotyczy) |
| `getModelDisplayName(plugin, ref)` | Nazwa modelu dla użytkownika: z katalogu konta, bez niego identyfikator |
| `onAccountChange(plugin, listener)`, `hasAccountSessionEnded(plugin, platform)` | Zmiana stanu lub katalogu konta; czy logowanie wygasło, czy nigdy go tu nie było |
| `listAccountModels`, `showAccountModel`, `setDefaultAccountModel`, `helperAccountModel`, `setHelperAccountModel`, `pickStarterModels`, `modelFamily`, `syncLegacyModelKeys` | Modele konta w bibliotece modeli (karta w shellu); zapis na dysk należy do wołacza |
| `SharedModelLibrary` | Zmiana w bibliotece modeli razem z modelami dodanymi na drugim urządzeniu; porty składa shell |
| `watchFirstSignIn`, `openChatGptUsage`, `CHATGPT_USAGE_URL` | Pierwsze logowanie na urządzeniu; strona "Manage usage" |
| `ChatGptAccount`, `deviceStorage`, `listenOnLoopback` | Części konta ChatGPT, które składa `config/chatGptAccount.ts` |

**Typy** wychodzą tym samym barrelem przez `export type` - wszystkie z `contracts.ts`.

⚠️ **Barrel NIE re-eksportuje transportu ani `NormalizedError`/`ChatSettingsSlice`** - te
wychodzą z `core/index.js`. Druga droga do tego samego typu to pierwszy krok do rozjazdu.

---

## Zależności

| Co używa models | Po co |
|---|---|
| `config/runtimeConfig.ts` | Składa `RuntimeConfig.chat = { providers, http, transport }` |
| `modules/chat/chat/chat_model.ts` | `createModelForRole` + slot runtime `env.chatModel` |
| `modules/chat/chat/chat_streaming.ts` | `isLocalPlatform` + Stop przez `stopStream()` |
| `modules/tools/DelegateTool.ts` | Model per sub-agent + `_gatePriority` / `_streamGateLimit` |
| `modules/tools/WebReadTool.ts` | Model roli `researcher` do streszczania stron |
| `modules/agents/AgentManager.ts` | `clearModelCache` przy zmianie agenta |
| `modules/shell/pkm_settings_tab.ts` | `getModelsForRole`, `isLocalPlatform` w UI Ustawień |
| `modules/agents/profile/profile_advanced.ts`, `modules/sub-agents/SubAgentEditorModal.ts` | `getModelsForRole` w pickerach |
| harness (osobne repo, https://github.com/JDHole/pkm-assistant-harness) | Podmiana dostawców na harnessowe (adres fake-serwera) |

**Models zależy od:** `core/index.js` (transport HTTP, `normalizeError`, typy ustawień,
rejestr sekcji), `core/i18n`, `core/utils/Logger`. **Zero `obsidian`** - cały moduł wstaje
w gołym Node.

---

## Gotchas (CZYTAJ ZANIM COKOLWIEK ZMIENISZ)

### Anthropic thinking i temperatura zależą od rodziny Claude

Żądania dla Claude starszych niż 4.6 oraz modeli zgodnych z Anthropic, które nie są Claude,
zachowują `thinking: {type: 'enabled', budget_tokens}` i nagłówek beta
`interleaved-thinking-2025-05-14`; temperatura jest wysyłana, gdy budżet thinking nie został
włączony. Claude 4.6 używa `thinking: {type: 'adaptive'}` bez budżetu i bez temperatury, a bez
thinking dopuszcza temperaturę. Claude 4.7 i nowsze używają przy thinking
`{type: 'adaptive', display: 'summarized'}`; zawsze pomijają temperaturę, a bez thinking
pomijają pole thinking. Tryby adaptive nie potrzebują nagłówka beta. Plugin odbiera bloki
thinking w odpowiedziach, ale nie odsyła ich dalej wraz z podpisem.

### 🔴 1. `ChatModel.stream()` obsługuje jednego właściciela na instancję

Każde wywołanie ma własny stan tury (bilet bramki, uchwyt odrzucenia, kontroler, budzik retry,
dekoder i epokę). Drugie równoległe `stream()` na tej samej instancji jawnie przerywa pierwsze;
spóźnione callbacki i cleanup starego requestu nie mogą dotknąć nowego biletu ani jego streamu.
`modelResolver` nadal pomija cache dla ról sub (`skipCache = (effectiveRole !== 'main') || isSubWorker || callerSkipCache`).

⚠️ **Rola `main` też potrafi się zderzyć** - dwa taby tego samego agenta albo tura +
konsolidacja pamięci w tle. Dlatego `createModelForRole` ma PIĄTY parametr `callerSkipCache`:
wymusza świeżą instancję TEŻ dla `main`, bez kasowania istniejącego wpisu w cache.

### 🔴 1b. `complete()` ma WŁASNY bilet bramki - nie dotyka tury strumienia

Instancja nie jest concurrent-safe (gotcha 1), ale nikt wołaczom nie zabrania odpalić
`complete()` na modelu, na którym akurat leci `stream()`. Do integracji fali 1 `complete()`
zerowało wtedy `_gateTicket` biegnącej tury - a tura zwalnia slot WŁAŚNIE przez to pole, więc
na platformie lokalnej (pojemność 1) slot zostawał zajęty na zawsze i kolejka stawała.

Dziś tor bez strumienia rozlicza się polem `_completeTicket` i lokalną zmienną „wjechał",
nie rusza właściciela tury `stream()`. `stopStream()` anuluje też ten bilet, także gdy nie
uruchomiono żadnego streamu. `cancel()` z kontraktu bramki rusza WYŁĄCZNIE bilet czekający
w kolejce - żądanie już lecące po sieci dokończy i zwolni slot samo. Strażnicy:
`ChatModel.concurrent.test.ts` i `ChatModel.lifecycle.test.ts`.

### 🔴 1c. Host z ogonem `/v1` nie może dać `/v1/v1/...`

User wpisuje w Ustawieniach adres tak, jak go widzi w dokumentacji - a dokumentacja LM Studio
pokazuje `http://localhost:1234/v1`. `joinUrl` w `OpenAiCompatibleProvider` zdejmuje więc
wspólny kawałek między ogonem hosta a początkiem ścieżki, licząc CAŁYMI SEGMENTAMI
(`https://v1.example.com` nie ma nic wspólnego ze ścieżką `/v1/…`, choć kończy się tymi samymi
znakami). Bez tego jedyną informacją zwrotną dla usera było 404 „model nie odpowiada".
Strażnik: `providers/openAiCompatibleRequest.test.ts` (cztery testy adresu czatu).

### 🔴 2. Bramka platform lokalnych ma PRIORYTET: główny czat przed sub-agentem

`_gatePriority` - wyższa liczba wchodzi z kolejki pierwsza; **brak pola = 1** („to główny
czat"), nie 0. `DelegateTool` zbija ŚWIEŻEJ instancji suba `_gatePriority = 0`. Bramki
chmurowe (limit 0) priorytet ignorują - tam nie ma kolejki.

Pojemność: `pkmAssistant.limits.local_platform_max_concurrent` (default 1, min 1, sufit 10).

### 🔴 3. `stopStream()` ROZSTRZYGA promisę streamu (znacznik `_aborted`)

Przerwanie transportu NIE emituje żadnego zdarzenia - ani końca, ani błędu. Bez tego promisa
`stream()` wisiałaby do budzika pętli, a bieg kończył się jako „błąd / Model timeout" zamiast
„Przerwany".

- Uchwyt odrzucenia jest **jednorazowy**, przerwanie transportu **bezwarunkowe**.
- Błąd niesie `_aborted === true` + komunikat z i18n (`model.stream_aborted`).
- Slot bramki zwalnia się także wtedy, gdy dostawca nigdy nie settluje.
- Bilet CZEKAJĄCY w kolejce rozstrzyga się osobno - `GateCancelledError`, fraza
  „anulowany w kolejce", BEZ `_aborted`.
- **Kolejność jest kontraktem:** odrzucenie ze `stopStream` idzie łańcuchem mikrozadań, więc
  synchroniczny budzik pętli dalej wygrywa swój wyścig (parytet, pinowane w `AgentLoop`).
- Najpierw budzi okno backoffu 429, dopiero potem przerywa transport - po Stopie NIE wolno
  polecieć kolejnemu, PŁATNEMU żądaniu.

### 🔴 4. `stream()` ma TRZY wyjścia

1. **sentinel platformy** (zdarzenie `done` dekodera) - pełna treść, zero ostrzeżeń;
2. **domknięcie transportu przy HTTP 200 BEZ sentinela** - `log.warn('stream.closed_without_sentinel')`
   + `handlers.done` + resolve tym, co przyszło; przy ZEROWEJ treści reject zdaniem;
3. **błąd** - `handlers.error` **oraz** odrzucenie promisy TYM SAMYM obiektem (obie drogi).

Drugiego wyjścia nie mają dostawcy z `endsOnlyWithSentinel` (`openai`, `chatgpt`): bez znacznika końca odpowiedź jest błędem
`stream_incomplete`, także z tekstem, i tak samo w `complete()`.

Sentinel przybyły RAZEM z domknięciem połączenia **wygrywa** - decyzja o „zamknięciu bez
sentinela" musi być odroczona o jedno makrozadanie, a flaga „zdecydowano" zapada przy WEJŚCIU
w ścieżkę, nie przy `resolve`.

`finish_reason: 'length'` znaczy to samo u każdego dostawcy (Anthropic `max_tokens`, Gemini `MAX_TOKENS`, Ollama `done_reason:
length`) i to po nim pętla poznaje uciętą odpowiedź. `context_full` to nasza wartość spoza słownika OpenAI: rozmowa zapełniła okno
modelu (Anthropic `model_context_window_exceeded`), więc większy limit nie pomoże. Claude ucięty, zanim podał argumenty narzędzia,
zostawia je puste (`''`); `{}` wstawiamy dopiero, gdy dalszy ciąg dowiedzie, że narzędzie ich nie ma. Dostawcy kształtu OpenAI oddają powód końca także wtedy, gdy serwer pominął
sentinel. W Responses `response.incomplete` z powodem `max_output_tokens` to u `openai` zwykły koniec z `length`; każdy inny powód,
a u `chatgpt` także ten (limitu tam nie wysyłamy), jest błędem `response_incomplete`. Wywołanie ze `status: 'incomplete'` bez
argumentów zostaje puste, bo `{}` pozwoliłoby je wykonać; kompletne bez argumentów dostaje `{}`.

### 🔴 4b. `stream.chunk_parse_failed` leci TYLKO z licznika `droppedFrames`

Ostrzeżenie o nieczytelnej porcji zapadało dawniej z heurystyki „porcja miała domkniętą linię,
a zdarzeń zero". W kształcie OpenAI to opis DWÓCH całkiem poprawnych ramek KAŻDEJ tury -
pierwszej (`delta:{role:"assistant",content:""}`) i przedostatniej (`delta:{}` +
`finish_reason`) - więc user dostawał 2 fałszywe alarmy na każdą odpowiedź modelu.

Dziś śmiecia zgłasza ten, kto go widzi: dekoder zlicza wyrzucone ramki w `droppedFrames`
(opcjonalne pole {@link StreamDecoder}), a `ChatModel` porównuje licznik przed i po `feed()`.
Warn leci, gdy dekoder RZUCIŁ albo licznik urósł. Sama pustka po `feed()` nie znaczy nic -
ramka mogła jeszcze nie dojechać albo po prostu nic nie nieść.

Nowy dostawca ze WŁASNYM koszem (`catch` przy `JSON.parse`, pominięta linia) musi ten licznik
podbijać, inaczej jego zepsute ramki znikną po cichu. Strażnicy: dwa testy „008/052"
w `ChatModel.streamExits.test.ts` - jeden pilnuje, że śmieć zostawia log, drugi, że poprawna
ramka bez zdarzeń go NIE zostawia.

### 🔴 4c. Własność requestu, korelacja i aktywność

`StreamHandlers.activity` podaje wyłącznie stałe nazwy zdarzeń, wygenerowany request ID, numer
próby, czas i zbiorcze liczniki bajtów/porcji/znaków. Pierwsza obserwacja transportu nie ma jeszcze
liczników semantycznych, więc komentarz SSE nie udaje postępu treści. Ostrzeżenie parsera nie
zawiera fragmentu ramki. Request ID zostaje po stronie pluginu (zdarzenia `activity`, logi);
plugin nie dokleja go ani żadnego innego własnego nagłówka do żądań dostawców, lokalnych
ani chmurowych (niestandardowy nagłówek wymusza zapytanie wstępne CORS, którego serwer
lokalny nie dopuszcza), i nigdy nie trafia on do body. Sentinel i błąd semantyczny przerywają własny
reader. Stop i supersesja budzą wewnętrzny wyścig także wtedy, gdy transport ignoruje abort.
Stary request od supersesji odrzuca się z markerem `_superseded === true`. Strażnik:
`ChatModel.httpBoundary.test.ts`.

Pole `outcome` opisuje zakończenie jako `completed`, `aborted` lub `error`, ale nie rozróżnia przyczyn zewnętrznego przerwania, takich jak cisza i timeout zadania.

Bilet może zająć realny slot jeszcze przed wznowieniem `await admitted`. Wynik admission
zapisujemy również po Stopie/supersesji, żeby zwolnić dokładnie ten bilet. Nowy właściciel
jest instalowany przed obserwacją anulowania starego: także ten callback może uruchomić
kolejny stream. Po każdym callbacku konsumenta ponownie sprawdzamy anulowanie przed siecią,
następną obserwacją lub `done`. Sukces nadal awaituje `done`; Stop/supersesja przerywa to
oczekiwanie bez czekania na callback ani transport ignorujący abort. Żądanie emituje dokładnie
jedno zdarzenie końcowe (`completed`, `cancelled` albo `failed`). Emulacja xAI liczy semantykę
pełnej odpowiedzi; liczniki surowego transportu pozostają zerowe, bo ten tor ich nie obserwuje.
Zdarzenia z `decoder.finish()` również powiększają liczniki semantyczne i emitują pierwszą obserwację przed `done`, także przy EOF LM Studio z rezerwą filtra myślenia. Stop lub supersesja w tej obserwacji blokuje dalsze callbacki starego requestu; sentinel, który już wypchnął rezerwę, nie zlicza jej ponownie.
Strażnik tych wyścigów: `ChatModel.lifecycle.test.ts` i `ChatModel.httpBoundary.test.ts`.

### 🔴 4d. Odmowa trybu myślenia: jedno ponowienie bez `think`, model zapamiętany

Ustawienie `showThinking` jest domyślnie włączone, więc czat prosi o myślenie także modele,
które go nie mają. Demon Ollamy odpowiada wtedy błędem „does not support thinking". Dostawca
może to rozpoznać opcjonalną metodą `refusesThinking(status, body)`; `ChatModel` na taką
odpowiedź ponawia żądanie raz, bez pól `thinking` i `effort`, bez backoffu i bez zużywania
próby 429, a model ląduje w pamięci procesu (`thinkingRefusals.ts`, klucz: dostawca + adres +
model). Kolejne tury tego modelu od razu idą bez myślenia, bez dodatkowego żądania. Ślad w logu:
`stream.thinking_refused_retry` (info) przy ponowieniu i `stream.thinking_skipped` (debug)
przy pominięciu dla zapamiętanego modelu; dane to wyłącznie dostawca i model. Numer próby
w telemetrii (`attempt`) rośnie przy każdym żądaniu, także po odmowie myślenia; sufit 429
liczy osobny licznik. Tor
`complete()` tego nie robi.

OpenAI odmawia samego streszczenia myślenia (HTTP 400, `error.param: "reasoning.summary"`), dopóki organizacja nie przejdzie
weryfikacji. O streszczenie prosi sam dostawca (gotcha 14e), więc odmowa nie zależy od `thinking`. Rozpoznaje ją
`refusesThinkingSummary`: jedno ponowienie z `withoutThinkingSummary` i z siłą wybraną przez użytkownika oraz osobna pamięć modelu, więc
następne żądania od razu idą bez streszczenia. Znacznik ustawia też `probeConnection`, bo próba nie umie ponowić; nie jest polem API i
nie trafia do ciała żadnego dostawcy. Ślady: `stream.thinking_summary_refused_retry` i `stream.thinking_summary_skipped`. Po takiej
odmowie model milczy przez całe myślenie, więc długie myślenie potrafi przerwać strażnik ciszy (czat i zapis pamięci 120 s, subagent
180 s). Strażnik obu odmów: `ChatModel.thinkingRefusal.test.ts`.

### 🔴 4e. Za małe okno Ollamy: komunikat i to samo pytanie po staremu

Demon domyślnie wycina po cichu początek promptu, który nie mieści się w oknie: tożsamość agenta, zasady,
część narzędzi. Strumień niesie więc `truncate: false`, a demon odpowiada błędem 400. Rozpoznaje go
opcjonalna metoda dostawcy `refusesOverflow`, a `ChatModel` ponawia żądanie raz, z `allowTruncation`, czyli
bez `truncate`: rozmowa działa jak dawniej, a użytkownik wie, co traci. To ta sama pętla co w 4d, z jedną
różnicą: okno jest ustawieniem Ollamy, które użytkownik po komunikacie zmienia, więc każde żądanie pyta od
nowa (odmowa wczytanego modelu to ok. 25 ms), a pamięć w `thinkingRefusals.ts` pilnuje tylko, żeby komunikat
pokazać raz na model i wielkość okna. To jedyna notka modułu. Tor `complete()` nie umie ponowić, więc nie
niesie `truncate`. Ollama sprzed 0.12.6 nie zna pola i ucina po cichu jak dawniej. Część modeli (zmierzone:
qwen3-vl) odmawia też bez `truncate`; wtedy tura kończy się błędem demona, jak dawniej.
Strażnik: `ChatModel.contextOverflow.test.ts`.

### 🔴 5. Sentinele rozpoznaje się STRUKTURALNIE, nie podciągiem

- DeepSeek / LM Studio: `data: [DONE]` dopasowaniem DOKŁADNYM - model piszący „[DONE]"
  w treści NIE kończy strumienia.
- OpenAI i ChatGPT (Responses): zdarzenie `response.completed`, `response.incomplete` albo `response.failed`.
- Ollama: `done_reason` LUB `done === true` z WYPARSOWANEJ ostatniej linii NDJSON.
- Gemini: `finishReason` z wyparsowanego kandydata; strumień to TABLICA JSON, nie linie SSE,
  a dwa obiekty zlepione w jednej porcji → liczy się OSTATNI.

### 🔴 6. `tool_calls` akumuluje się PO INDEKSIE, nie po kolejności

Slot wybiera `delta.tool_calls[].index` (kształt czatu OpenAI) albo `chunk.index` bloku (Anthropic); w Responses `output_index`
liczy też myślenie i tekst, więc dekoder numeruje wywołania sam, w kolejności pojawienia się. Bramka
zakresu `[0, TOOL_CALL_MAX_INDEX)`: indeks ujemny, ułamkowy i ≥ 64 lądują w slocie 0 i NIE mogą
rzucić ani pchać pustych slotów pętlą.

**NAZWA W SLOCIE SKLEJA SIĘ, nie nadpisuje** (`mergeToolName` w `ChatModel.ts`).
DeepSeek Reasoner potrafi wypchnąć DWA wywołania na TYM SAMYM indeksie (`read` z własnymi
argumentami, zaraz po nim `list` z własnymi). Nadpisanie zostawiało jedno wywołanie o nazwie
DRUGIEGO i ciele `{…}{…}` - pierwsze narzędzie znikało po cichu, a to, które zostało, dostawało
cudze argumenty. Sklejanie daje `readlist` + `{…}{…}`, czyli kształt, który rozkleja kanon pętli
(`splitConcatenatedToolCalls` + `_decomposeToolName` w `modules/agent-loop`). Powtórzenie TEJ
SAMEJ nazwy w kolejnej delcie NIE dokleja się drugi raz (`read` + `read` ≠ `readread`).
Strażnicy: `ChatModel.toolCallNames.test.ts` + scenariusz testowy `10_sklejone_tool_calls`.

**Gemini nie podaje indeksu**, a równoległe wywołania przysyła w osobnych porcjach. Dekoder numeruje je
więc sam, przez całą odpowiedź, i rozpoznaje po `functionCall.id` (Gemini 3 podaje je zawsze). Bez id każda
część z nazwą to nowe, całe wywołanie, a część bez nazwy dokańcza ostatnie. Liczenie od zera w każdej porcji
robiło z `a.md` i `b.md` jeden odczyt `a.mdb.md`. Strażnicy: `providers/gemini.test.ts`, `providers/toolLoop.test.ts`.

**Ollama** każde wywołanie przysyła w całości, a równoległe w osobnych liniach, więc każde jest nowe i wychodzi z kolejnym
numerem od zera. Numeru serwera (`function.index`) nie przepuszczamy: wersje 0.12-0.15 dają przy części modeli zero
wszystkim, a numeracja od jedynki zostawiałaby dziurę w `tool_calls`, na której pada tura. Strażnicy: `providers/ollama.test.ts`, `providers/toolLoop.test.ts`.

### 🔴 7. Sekrety w błędach

Gdy strumień pada BEZ CIAŁA, do normalizacji NIE wolno podać obiektu żądania ani zdarzenia
transportu. Buduj własny krótki komunikat (`Stream error (HTTP 503)` / `(no response)`)
i zachowaj `http_status`. Klucz API nie może pojawić się w `handlers.error`, w odrzuceniu
promisy ani w logu; słowo `bearer` też nie.

**Klucz odbity W CIELE odpowiedzi (nie w naszym żądaniu) potrzebuje osobnej warstwy.**
`ChatModel.errorFromBody` i `payload.error`/`event.error` w dostawcach (`OpenAiCompatibleProvider`,
`responses.ts`, `anthropic.ts`, `gemini.ts`) dostają ciało błędu jako SUROWY obiekt - klucz NIESTANDARDOWY (bez
znanego prefiksu `maskSensitiveData`), który dostawca albo proxy odbije w treści błędu,
przeszedłby jawnie, gdyby trafił prosto do `normalizeError`. `redactSecretsDeep(raw, [ctx.apiKey])`
(`core/utils/errorUtils.ts`, eksport z barrela) redaguje ten SUROWY obiekt PO DOSŁOWNEJ WARTOŚCI
klucza użytego w TYM żądaniu - PRZED `normalizeError`, nie po nim: `normalizeError` tnie `message`
do `MAX_ERROR_MESSAGE_LENGTH` (4000 znaków), a klucz siedzący dokładnie na granicy cięcia
wyszedłby przecięty na pół, gdyby redakcja czekała na gotowy `NormalizedError`. Dopiero na
WYNIKU `normalizeError(redactSecretsDeep(raw, secrets))` providerzy stosują `redactSecretValues`
jako obronę w głąb (idempotentna - sekret już zniknął), potem `maskSensitiveData` na tym, co
zostało - `_maskValue` (`core/security/SensitiveDataGuard.ts`) zostawia bez zmian wartość, która
JEST dokładnie tokenem `[REDACTED]` (dopasowanie dokładne, nie podciąg), więc ta trzecia warstwa
nie zjada tego, co zamieniły poprzednie dwie. Szczegóły i pełne uzasadnienie - `core/CLAUDE.md`
gotcha 4e. `ollama.ts` nie ma tej warstwy - `needsApiKey:false`, żaden klucz nie idzie w żądaniu.

### 🔴 7b. `_completeOnce()` rzuca `ModelRequestError`, nie goły obiekt

Walidator katalogu (`@typescript-eslint/only-throw-error`) nie akceptuje `throw` na gołym
obiekcie. Pięć `throw` w `_completeOnce()` opakowuje więc wynik `toConsumerError`/`errorFromBody`/
`normalizeError` w `new ModelRequestError(...)` (`ModelRequestError.ts` - `extends Error
implements NormalizedError`, `message` jest wymuszone jako WŁASNA enumerowalna własność, żeby
`{...err}`/`Object.keys`/`JSON.stringify` nie odróżniały się od starego kształtu).

⚠️ **`isSettledError()` MUSI znać `ModelRequestError`.** Skoro to prawdziwy `Error`, bez
jawnego `e instanceof ModelRequestError` wpadłby w gałąź „nierozliczone" przy KAŻDYM
powtórnym przejściu przez `toConsumerError` (np. `_emulateStream` łapiące błąd
`_completeOnce()`) - `code`/`details`/`http_status` ginęłyby, zostałby sam zamaskowany
`.message`. Ten sam wzorzec (znacznik rozpoznawany PRZED „czy to Error" w `isSettledError`)
już istniał dla `_aborted`/`_queueCancelled` - `ModelRequestError` dołącza do tej samej listy.

### 🔴 8. `stream_options: { include_usage: true }` jest OPT-IN

Włączone dla `deepseek` i dla `openai` pod własnym adresem (`ChatProviderInfo.streamUsage`). Wysłanie go do Groqa,
OpenRoutera czy LM Studio kończy się 400. Anthropic/Gemini/Ollama mają własny kształt żądania
i nie dostają go w ogóle, a Responses (`openai`, `chatgpt`) podaje zużycie samo, w ostatnim zdarzeniu.

`usage` bez danych zostaje **PUSTYM OBIEKTEM** (nie `undefined`, nie zera) - pusty obiekt jest
sygnałem dla pętli „estymuj".

### 🔴 9. Anthropic: `usage` jest w DWÓCH miejscach, a trzy liczniki są ROZŁĄCZNE

`message_start` niesie `message.usage` (input + oba liczniki cache + PLACEHOLDER
`output_tokens` - POMIJAĆ), `message_delta` niesie `usage` na poziomie głównym. Merge, nie
nadpisanie. `prompt_tokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens`
- u Anthropica te trzy są rozłączne, a konwencja OpenAI zakłada, że cache jest PODZBIOREM.

### 🟠 9b. Anthropic: znacznik cache na OSTATNIM narzędziu

`cache_control` obejmuje wszystko przed sobą, więc znacznik na pierwszym narzędziu zapamiętywał tylko to jedno
i po każdej zmianie promptu cała lista narzędzi szła od nowa. Układ: ostatnie narzędzie, ostatni blok systemu,
dwie ostatnie wiadomości; razem cztery, czyli sufit API. Strażnik: `providers/anthropic.test.ts`.

### 🔴 10. `<think>` - dwie reguły i rezerwa

1. Tag uzbraja parser **TYLKO na początku wiadomości** (przed nim wyłącznie biel). Tag po
   widocznej treści zostaje TEKSTEM - model PISZĄCY o znaczniku nie może stracić zdania.
2. Znacznik **niedomknięty** do końca strumienia NIE był myśleniem: treść wraca do `content`,
   a `reasoning_content` jest KASOWANE (`undefined`), nie zerowane pustym stringiem.
3. Rezerwa ≤ 8 znaków na tag rozcięty między porcje; `finish()` MUSI ją dopchnąć.
4. Natywne myślenie dostawcy (`delta.reasoning`, `delta.reasoning_content`, `message.thinking`)
   przechodzi nietknięte i WYŁĄCZA parser tagów od pierwszej porcji.

Zwrotka `stream()` jest **kopią** snapshotu - `finish()` nie może zmutować obiektu, który
poszedł już do `handlers.chunk`.

### 🔴 11. xAI nie streamuje - `streamMode: 'complete'`

`app://obsidian.md` nie dostaje nagłówków CORS od api.x.ai, więc transport strumieniowy jest
blokowany. `stream()` emuluje strumień JEDNYM wywołaniem `complete()`: `chunk` z całą treścią →
AWAITOWANE `done` → resolve. To WŁAŚCIWOŚĆ DOSTAWCY, nie podmiana klasy w composition roocie
(dawna podklasa w `src/main.ts` zniknęła).

### 🟠 12. Multimodal strip respektuje i18n

Wiadomość user złożona z samego obrazu na modelu bez vision idzie jako
`t('model.image_stripped')` - nie blokuje wysyłki. Wiadomość MIESZANA traci TYLKO blok obrazu.
Klucze modułu: `model.stream_aborted`, `model.image_stripped`.

### Wspólna decyzja o widzeniu

`isVisionModel` jest jedyną polityką czatu i wszystkich adapterów: jawne
`multimodal: true/false` dla dokładnej nazwy → nazwa → rodzina/kształt nazwy.
Normalizacja `models/` działa WYŁĄCZNIE dla `providerId: 'gemini'`.
`VisionModelLike.providerId` jest opcjonalne: czat przekazuje istniejące pole
`ChatModel.providerId`, a adapter Gemini podaje je do tej samej polityki przez
`filterImageBlocks`. Brak dostawcy i wszyscy inni dostawcy zachowują dopasowanie
z 99f75cb (trim + lowercase, bez usuwania prefiksu), więc `x` i `models/x` to różne id.
Dla Gemini decyzja usuwa jeden prefiks po lowercase, również w katalogu:
`Models/x` jest aliasem `x`, `models/models/x` zostaje `models/x`, a `models/`
staje się pustą nazwą. Przy sprzecznych metadanych aliasów wygrywa pierwszy wpis
katalogu, niezależnie od wybranej formy nazwy. `normalizeGeminiModelId` (`modelId.ts`)
nadal służy też do budowy URL i `listModels()` Gemini (bez zmiany ich zachowania).
`models/gemini-2.5-pro` i `gemini-2.5-pro` mają tę samą decyzję w trzech warstwach;
jawne `multimodal: false` nadal wygrywa z rozpoznaniem nazwy.
Rodzina `gpt-6` obejmuje również `gpt-6-astra-high`, `gpt-6-sol` i `gpt-6.1-terra`.
Metryczka platformy `supportsVision` nie przesłania katalogu ani tej polityki.

`ChatModel.models` to synchroniczny getter tego samego `ProviderContext.models`,
który czyta adapter. `listModels()` zachowuje w nim ostatni niepusty katalog;
wcześniej wyłącznie zwracało wynik. Katalog podany w konstruktorze jest widoczny
od razu. Pusta odpowiedź nie kasuje poprzedniej wiedzy, ponieważ dostawcy zwracają
`[]` także przy awarii HTTP; wołacz nadal otrzymuje `[]`. Katalog jest per instancja,
bez globalnego cache między hostami/kluczami. Brak katalogu oznacza decyzję po nazwie.
Odczyt możliwości, `complete()` i `stream()` nie pobierają katalogu ani nie czekają
na trwające `listModels()`. Nie zmieniamy biblioteki modeli ani UI.

Testy: `ChatModel.vision.test.ts` (odświeżenie, awaria, wysyłka podczas pobierania),
`capabilities.test.ts`, `providers/gemini.test.ts` i `../chat/chat/chat_streaming.vision.test.ts`
(prefiks `models/`, katalog true/false/brak, obrazy user/tool, załącznik i Oczko),
`providers/visionParity.test.ts` (wszystkie adaptery, tool/user, stream/complete,
kolizje id w obu kolejnościach, wielkość liter, podwójny i pusty prefiks),
`providerCollision.test.ts` (16 regresji recenzenta przez resolver/listModels/czat/wysyłkę
oraz usuwanie obrazu przez OpenAI-compatible z produkcyjnym Loggerem),
`providers/toolImages.test.ts` (GPT-6) i `../chat/chat/chat_toolMedia.test.ts`
(rzeczywista serializacja wyniku view_image przez LM Studio).

### Obraz w wyniku narzędzia - per provider

OpenAI-compatible wysyła wynik `tool` jako tekst i zbiera obrazy w jednej wiadomości `user` za ostatnim `tool` ciągłego bloku.
Anthropic umieszcza bloki `image` w `tool_result`; Ollama wysyła `images` w następnej wiadomości `user` za blokiem tool.
Gemini przenosi obrazy narzędzi do kolejnej wiadomości `user`, przed konwersją do `inline_data`;
`functionResponse` zachowuje opis tekstowy zamiast gubić obraz nazwanego wyniku.
OpenAI i ChatGPT (Responses) dostają obrazy jako `input_image` w wiadomości `user` za blokiem wyników.

### 🟠 13. Step 4b (fallback ról sub) musi znać `agent.models.main`, nie tylko legacy `agent.model`

`models` NIE MOŻE importować z `agents` (`agents` już importuje `models`; odwrotny kierunek
zapętliłby moduły), więc normalizacja `"platforma/model"` żyje tu jako świadoma, jednorazowa
kopia tej samej normalizacji, którą po swojej stronie ma `modelFieldSync.ts`.

⚠️ Jeśli kiedyś dojdzie kolejne „kanoniczne" pole per-agenta, musi wejść do Step 4b tą samą
drogą - inaczej role sub cicho tracą model dla configów, które go faktycznie mają.

### 🟠 14. Nieznana platforma NIE rzuca

`azure`, `custom`, `google` mogą wciąż leżeć w starym `settings.json` - te platformy nigdy nie
zostały automatycznie zmigrowane. `resolveProvider` spada na PIERWSZY wpis rejestru, a
`modelResolver` bez wpisu w `DEFAULT_MODELS` zwraca cicho `null` + `log.debug`.

### 🟠 14b. Nieznane pole żądania jedzie do ciała

Dostawcy na wspólnej bazie przepisują do ciała każde pole `ChatRequest`, którego nie zarządzają (`passthroughFields`), a np. Groq
odrzuca nieznane pola błędem 400. Metadane nie mogą więc wejść do żądania pod własną nazwą. Responses (`openai`, `chatgpt`) składa
ciało z zamkniętej listy pól i niczego nie przepisuje. Nazwę agenta dla
`prompt_cache_key` (OpenAI) i `x-grok-conv-id` (xAI) dostawca bierze z `ProviderContext.agentName`, które wpisuje resolver;
`ChatRequest.agentName`, gdy ktoś je poda, ma pierwszeństwo. Klucz OpenAI ma najwyżej 64 znaki. Strażnik całej drogi z czatu:
`../chat/chat/chat_streaming.requestFields.test.ts` (jawna lista pól każdego dostawcy).

### 🔴 14c. Limit odpowiedzi: 4096 w polu ogólnym znaczy „nie ustawiono"

`resolveOutputLimit` (`cache_utils.ts`): pole dostawcy (`pkmAssistant.maxTokens[platforma]`), potem ogólne
`pkmAssistant.chat.maxTokens`, potem limit dostawcy. Fabryczne 4096 leży w ustawieniach każdego użytkownika i nie da się go odróżnić
od wpisanego ręcznie, więc w polu ogólnym ta liczba nie jest limitem. Rozstrzyga to odczyt (`readGlobalOutputLimit`); nie dodawaj
migracji, bo drugie urządzenie zapisałoby 4096 z powrotem. U dostawcy 4096 jest zwykłą liczbą.

| Dostawca | Bez własnej liczby | Dlaczego |
|---|---|---|
| anthropic, openai | 16384 | każdy dostępny model tyle przyjmuje; Anthropic wymaga pola |
| gemini | 16384 | myślenie liczy się do limitu, a prosimy o budżet 8192; modele dają 64 tys. |
| xai | 8192 | liczba, którą pole w Ustawieniach pokazywało od początku |
| ollama | 4096 | małe okna modeli lokalnych |
| groq | 4096 | limit żądania liczy się do limitu tokenów na minutę (8 tys. na zwykłym koncie) |
| open_router | 4096 | na czas żądania blokuje koszt całego limitu; bez pola blokuje własny, nieznany nam pułap |
| deepseek, lm_studio | pola nie wysyłamy | DeepSeek ma 8 tys., a z myśleniem 64 tys.; LM Studio ma własne ustawienie przy modelu |

`undefined` = pole nie idzie do serwera. Sub-agenci podają własny limit w żądaniu i tej tabeli nie używają. Pola w Ustawieniach
pokazują limit, który obowiązuje, i odświeżają się po zmianie ogólnego. Pomyłka w tabeli w górę to odmowa zamiast odpowiedzi, więc
najpierw sprawdź dokumentację dostawcy.

### 🔴 14d. Nazwy domyślne stoją w JEDNYM miejscu (`defaultModels.ts`)

Resolver, registry, dostawcy i kreator (`modules/onboarding`, przez `index.js`) czytają
`DEFAULT_MODELS`. Zmieniając nazwę, sprawdź narzędzia, obrazy (`capabilities.ts`) i to, czy
dzisiejszy kształt żądania przechodzi: wyłączone i zapowiedziane modele stoją na
liście w `defaultModels.test.ts`, który pada, gdy któryś wróci. Świadomy wyjątek:
`ollama` nie ma domyślnego (resolver zwraca `null`, user wybiera zainstalowany model).
Wyboru zapisanego przez usera nie migrujemy.

### 🔴 14e. OpenAI: Responses API, a pod cudzym adresem `/chat/completions`

GPT-5 i nowsze odrzucają `max_tokens` i `temperature`, a GPT-6 z narzędziami w większości działa tylko przez Responses, więc
`openai` woła `/v1/responses`. Rozmowę, narzędzia, dekoder i odczyt ciała dzieli z `chatgpt` (`providers/responses.ts`); różnice
kształtu są wyłącznie w `ResponsesDialect`.

- **Własny adres.** Most, proxy albo Azure zna `/chat/completions`, więc dostaje żądanie i dekoder wspólnej bazy, bez wymogu
  znacznika końca. Wariant wybiera `forContext(ctx)`, bo różni się też metryczka; wołają ją `ChatModel` w konstruktorze i
  `probeConnection`. Kto zbuduje żądanie dostawcy wprost z cudzym adresem, dostaje wyjątek. Za adres OpenAI liczy się brak adresu,
  `https://api.openai.com` i hosty regionalne (`https://eu.api.openai.com`), z dowolną ścieżką; porównujemy sparsowany host.
- **Klucz idzie tylko na wpisany host**, także przy liście modeli: `/v1/models` pobieramy z tego samego serwera co rozmowę, a gdy
  własny adres nie kończy się na `/chat/completions`, wcale.
- **System** jedzie jako wiadomości `developer` na swoim miejscu w `input`. Pola `instructions` nie wysyłamy, bo od GPT-6.2 jest
  doklejane za `input` i liczone bez pamięci podręcznej (https://developers.openai.com/api/docs/guides/prompt-caching.md).
- **`store: false` zawsze**, inaczej OpenAI trzyma rozmowę 30 dni. Myślenia nie odsyłamy, a `function_call` jedzie bez `id`:
  samo `id` bez elementu `reasoning` to błąd 400.
- **`temperature`** tylko dla `gpt-3.5*`, `gpt-4*`, `chatgpt-4o*` i strojonych od nich; nieznana nazwa jej nie dostaje.
  **`max_output_tokens`** podnosimy do 16, czyli minimum API.
- **`reasoning`** tylko dla modeli myślących: `effort`, gdy użytkownik wybrał, i `summary: 'auto'` w KAŻDYM strumieniu, niezależnie od
  `thinking`. Streszczenie to jedyny znak życia przez całe myślenie: subagent, konsolidacja i zapis sesji nie proszą o myślenie, a bez
  niego strażnik ciszy ubijał im zdrowe, płatne żądania. `complete()` o nie nie prosi. Czat z wyłączonym „Pokaż myślenie AI" dostaje je i
  chowa. Modele `*-pro` nie przyjmują siły `low`, więc `supportsEffort` ich nie obejmuje, a streszczenie dostają.
- **Lista modeli** nie opisuje możliwości, więc obrazy, dźwięk i wideo odsiewamy po nazwie (`NON_CHAT_MODEL_*`).
- **429 bez ponawiania** (`isFinalRefusal`): brak środków i limity wydatków kończą turę od razu, bo ponowienie nic nie da. Poznajemy je po
  `error.type: insufficient_quota` albo po kodzie z `FINAL_REFUSAL_CODES`. Limit tempa i każde inne 429 dalej ponawiamy, a pod własnym
  adresem wszystkie. Brak środków bywa też zgłoszony w strumieniu przy HTTP 200; to zwykły błąd w paśmie, bez ponowień.

Strażnicy: `providers/openai.test.ts`, `providers/toolLoop.test.ts`, `ChatModel.retry.test.ts`, `../diagnostics/connection.test.ts`.

### 🟡 15. Sekcja „Modele" nie ma już guzika migracji starego indeksu

Cały podsystem migracji danych indeksu v1.x jest **skasowany, nie przemianowany**. Nie
dochodzą też żadne nowe klucze i18n.

---

## Testy modułu

| Plik | Co pilnuje |
|---|---|
| `ChatModel.streamExits.test.ts` | Trzy wyjścia streamu, błąd w paśmie, zepsuta porcja, sufit 429, twardy timeout |
| `ChatModel.lifecycle.test.ts` | Reentrant Stop/supersesja, natychmiastowy admission, held done, kolejka i pojedyncza telemetria końcowa |
| `ChatModel.stopStream.test.ts` | Semantyka Stopu (`_aborted`, idempotencja, slot bramki, kolejka) |
| `ChatModel.concurrent.test.ts` | Bramka lokalna, cooldown zwolnienia slotu (seam czasu, zero pomiarów zegara) |
| `ChatModel.retry.test.ts` | Backoff wykładniczy + `Retry-After` (seam `scheduleRetry`); brak środków u OpenAI kończy turę po jednym żądaniu |
| `ChatModel.thinkingRefusal.test.ts` | Odmowa myślenia (Ollama) i samego streszczenia (OpenAI): jedno ponowienie, siła zostaje, pamięć modelu |
| `ChatModel.contextOverflow.test.ts` | Za małe okno Ollamy: jeden komunikat, jedno ponowienie bez `truncate`, jedna odpowiedź |
| `ChatModel.gate.test.ts` | Co model PODAJE bramce: klucz, pojemność, priorytet |
| `ChatModel.complete.test.ts` | Tor bez strumienia + normalizacja błędu dostawcy |
| `modelRequestError.test.ts` | `ModelRequestError`: instanceof Error, pola enumerowalne, `JSON.stringify`/`{...err}` = jak goły obiekt, `name` nie jest własną własnością |
| `ChatModel.errors.test.ts` | Sekrety nie wychodzą do konsumenta ani do logu |
| `ChatModel.notifications.test.ts` | Zwykła tura NIE pokazuje notek |
| `ReasoningTagFilter.test.ts` | Rezerwa i rollback jednostkowo, bez dostawcy |
| `defaultModels.test.ts` | Domyślne modele żywe i jednakowe we wszystkich czytelnikach |
| `registry.test.ts` | Metryczki dostawców + fail-safe nieznanej platformy |
| `modelResolver.test.ts` | Pięciostopniowa drabinka, cache, role sub |
| `cache_utils.test.ts` | Limity wyjścia (6 gałęzi) + metadane cache |
| `outputLimit.test.ts` | Limit od ustawień do ciała żądania, u każdego dostawcy |
| `SettingsContent.outputLimit.test.ts` | Pola limitu pokazują to, co obowiązuje |
| `capabilities.test.ts` | `isVisionModel` - trzy warstwy decyzji |
| `requestGate.test.ts`, `semanticStatusText.test.ts` | Logika WŁASNA, przeniesiona 1:1 |
| `providers/toolLoop.test.ts` | Dwa kroki z narzędziami przez prawdziwą pętlę agenta: wykonane narzędzia i ciało następnego żądania, a u OpenAI także odpowiedź ucięta w środku wywołania |
| `providers/openai.test.ts` | Pełne ciało Responses, strumień, ucięcia, klucz odbity w błędzie, `complete()`, własny adres z dawnym żądaniem co do pola |
| `providers/*.test.ts` | Kaprysy per dostawca: endpointy, nagłówki, sentinele, parser myślenia |

`testing/harness.ts` daje atrapy: `collect`/`collectEvents` (dekoder → snapshot),
`ScriptedTransport`, `HangingTransport`, `CapturingHttpClient`, `makeCtx`/`makeModel`,
`makeSpyGate`.

`ChatRequest.effort` is an optional `ReasoningEffort` (`low`, `medium`, `high`). Providers translate it independently of the legacy `thinking` option; absent effort preserves existing request bodies. `supportsEffort(provider, model)` describes the adapter's supported combinations. Groq is restricted to documented models with all three levels; DeepSeek and xAI are limited to documented model families; DeepSeek maps medium to high on its server. LM Studio forwards the OpenAI field for bridge use. OpenAI over the Responses API sends `reasoning.effort`; its `*-pro` models are excluded because they reject `low`. Ollama effort is limited to recognized thinking model families; legacy thinking remains unchanged. OpenRouter uses only reasoning.effort.

### Budżet opcjonalnej rozmowy rodzica

Ten sam resolver podaje okno modelu streszczeniom rozmów (`modules/chat/modelContextTokens.ts`,
tam wynik `fallback` znaczy "nieznane").

Publiczne `ContextBudgetResolver`, `contextBudgetResolver`, `estimateContextTokens` oraz typy
`ContextWindow`, `ContextBudgetModel`, `ContextBudgetClock`, `ContextBudgetSettings` pochodzą z
`contextBudget.ts`. Resolver bierze dokładny `pkmAssistant.model_context_limits[providerId][modelId]`,
potem dodatnie `max_input_tokens` wybranego modelu z katalogu, a na końcu walidowany
`pkmAssistant.limits.parent_conversation_fallback_tokens` (domyślnie 32768). Wynik podaje źródło i
flagę szacunku. Odczyt katalogu jest ograniczony do 1500 ms i cache'owany per instancja modelu,
także po braku wyniku; inna instancja ma osobny cache. Estymator jest deterministyczny i nie
stanowi gwarancji liczby tokenów providera. Testy: `contextBudget.test.ts`.

## Mobile M1 P2 - modele tego urządzenia

`pkmAssistant.useDeviceModels` jest opt-inem (default `false`), także na desktopie.
Sekcja Modele ma przełącznik z opisem nad kontrolką; zapis czyści cache resolvera
oraz `env.chatModel`. Ustawienie żyje w settings.json, nie zmienia YAML-i agentów.
Jest per urządzenie tylko wtedy, gdy użytkownik nie synchronizuje tego pliku.

Jedyny punkt polityki wyboru to `createModelForRole`. Przy `false` kolejność zostaje:
- worker: własny `delegateConfig.model`, potem nadpisania agenta dla roli/main;
- pozostałe role: `agent.models[role]`, alias slotu, dla main legacy `agent.model`,
  potem `delegateConfig.model`;
- domyślny wpis biblioteki (pierwszy, jeśli brak isDefault), legacy ustawienia;
- dla ról sub na końcu legacy `agent.model` lub kanoniczny `agent.models.main`.

Przy `true` pomijamy wszystkie nadpisania YAML, również ostatni fallback agenta.
Pozostaje biblioteka urządzenia i dotychczasowy fallback legacy ustawień.
`researcher` używa slotu `minion`, `sub_worker` slotu `main`. Brak klucza/modelu
zwraca null; czat przy tej polityce nie wraca do starego singletonu.
Klucze API i hosty nadal pochodzą z ustawień urządzenia.

Szósty opcjonalny argument `pinnedModel: ModelRef` ma pierwszeństwo (od wyboru modelu w rozmowie
podaje go też czat; niezarejestrowany dostawca daje `null`, nie pierwszy wpis rejestru):
przekazuje go wyłącznie runtime kontynuacji istniejącego wątku suba po sprawdzeniu
jego dostępności. To nie jest pole YAML ani argument narzędzia. Chroni kontrakt
niezmienności modelu rozmowy suba. Nowy `delegate` zawsze stosuje bieżącą politykę.
Wybór modelu w czacie opisuje `modules/chat/CLAUDE.md` („Model rozmowy”); `delegate` nie przyjmuje
argumentu model. Edytory profili zapisują YAML, nie wybór lokalny dla tury.

Testy P2: `deviceModels.test.ts` (literalne modele, delegacja, cache, fallback),
`SettingsContent.deviceModels.test.ts` (interakcja i zapis przełącznika).

R1: normalizacja `HttpTransportError` zachowuje wyłącznie publiczne kody
`transport` i `timeout` obok dotychczasowego bezpiecznego komunikatu. Nie przenosi
`cause`, nagłówków ani danych żądania. Czat używa kodu do podpowiedzi o modelach
urządzenia, bez dopasowywania zlokalizowanego komunikatu transportu. Sprawdzian
pełnej ścieżki: `modules/chat/chat/chat_streaming.sameAgentTabs.test.ts`.

## Historia rozmowy od innego modelu

Rozmowa może zmienić model w trakcie, więc dostawca dostaje transkrypt napisany przez kogoś innego.
Naprawiamy to przy budowie żądania; okno rozmowy zostaje nietknięte. Tabela 9x9: `providers/foreignHistory.test.ts`.

- **Myślenie.** Czat usuwa z KOPII wiadomości `reasoning_content` innego modelu (`isForeignReasoning`,
  autor z `writtenBy`). Groq, xAI i LM Studio nie dokumentują tego pola na wejściu; OpenRouter
  przyjmuje je jako alias `reasoning`, ale nic nie mówi o myśleniu z innego modelu. OpenAI i ChatGPT (Responses) nie dostają
  żadnego myślenia, także własnego.
- **Groq** zna w wiadomości asystenta tylko `reasoning`, a `reasoning_content` odbija błędem 400, więc własne
  myślenie między krokami z narzędziem jedzie pod tą pierwszą nazwą. Strażnik: `providers/toolLoop.test.ts`.
- **DeepSeek** (https://api-docs.deepseek.com/guides/thinking_mode): myślenie jest domyślnie włączone,
  a żądanie z narzędziami wymaga `reasoning_content` KAŻDEJ wcześniejszej odpowiedzi, inaczej 400. Gdy
  którejś brakuje (inny model, restart Obsidiana: myślenia nie zapisujemy w pliku), dostawca wysyła
  `thinking: {type: 'disabled'}` bez `reasoning_effort`. `deepseek-chat` nie myśli, więc go to nie dotyczy.
  Żeby własna rozmowa myślała dalej, czat zachowuje myślenie także przy KOŃCOWEJ odpowiedzi DeepSeek.
- **Anthropic** (https://platform.claude.com/docs/en/api/messages/create): `tool_use.id` i `tool_use_id`
  muszą pasować do `^[a-zA-Z0-9_-]+$`. `createToolIdMapper` zamienia tylko niepasujące, tak samo po obu
  stronach pary i tak samo w każdej turze (prefiks cache promptu). Limit 64 znaków jest nasz, dokumentacja
  podaje sam wzór.
- **OpenAI** (M-04): najwyżej 40 znaków identyfikatora. Dokumentacja o tym milczy, a API zwraca 400
  `string_above_max_length` (adresy zgłoszeń w `providers/toolCallIds.ts`). Pod własnym adresem i w OpenRouterze znaków nie
  ograniczamy; w Responses (`openai`, `chatgpt`) tylko `[a-zA-Z0-9_-]`, bo zakres nie jest opisany. Nazwy narzędzi z innym znakiem,
  a u `openai` też dłuższe niż 64 znaki, idą zamienione i wracają do pętli oryginalne.
  **OpenRouter** dostaje regułę dostawcy modelu: `openai/`, `anthropic/` i `mistralai/` (dokładnie 9 znaków
  alfanumerycznych). Dla Groqa, xAI, DeepSeek i LM Studio nie znaleźliśmy żadnego limitu, więc ich nie ruszamy.
  Nowy limit = metoda `toolIdRule` dostawcy.
- **Gemini 3+** (https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures): pierwsze
  `functionCall` każdego kroku bieżącej tury musi nieść `thoughtSignature`, inaczej 400. Podpisy trzyma
  pamięć procesu w `gemini.ts` (id wywołania -> model + podpis, sufit 1000): bieżąca tura nie przeżywa
  restartu, więc nie wożą ich ani pętla, ani plik sesji. Brakujący podpis w bieżącej turze zastępuje
  udokumentowane `skip_thought_signature_validator`, ale tylko gdy nazwa modelu mówi, że to wersja 3 lub nowsza.
  Znany podpis od tego samego modelu wraca zawsze, także pod aliasem w rodzaju `gemini-flash-latest` (M-09).

## Konto ChatGPT (`chatgpt/`, dostawca `chatgpt`, 2.7)

Rozmowa na abonamencie użytkownika. Protokół: https://developers.openai.com/siwc/token-sharing-open-source.
Kodu `openai/sign-in-with-chatgpt-devkit` nie wolno tu przenosić ani naśladować (licencja niekomercyjna).

**Token zna tylko `chatgpt/session.ts` i `chatgpt/accountTransport.ts`.** Nie ma go w `ProviderContext`, ustawieniach, sygnaturze,
logu ani błędach. Dostawca składa żądanie bez niego, a `AccountStreamTransport` / `AccountHttpClient` dokładają nagłówek tuż przed
wysłaniem, wyłącznie pod `https://api.openai.com/`. Dlatego dostawca ignoruje `ctx.endpoint`. Nie wkładaj tokenu do `apiKeys`:
mikrofon, obrazy i embedding użyłyby go jako klucza (embedding odpowiada na niego 401).

| Plik | Rola |
|---|---|
| `protocol.ts` | adresy, zakresy, stałe czasu, błąd konta |
| `session.ts` | logowanie, ważny token, wylogowanie; wszystko przez porty, wstaje w gołym Node |
| `record.ts` | jeden wpis na urządzeniu: `app.secretStorage`, a bez niego (Obsidian przed 1.11.4) `saveLocalStorage` |
| `idToken.ts`, `loopback.ts` | podpis RS256 z kluczy OpenAI; nasłuch na `127.0.0.1` tylko w czasie próby |
| `accountTransport.ts` | token do żądania, po 401 jedno odświeżenie i jedno ponowienie, ciało dla `complete()` ze zdarzeń |
| `catalog.ts`, `account.ts` | katalog modeli konta (doba w pamięci urządzenia) i całość jako `ProviderAccount` |
| `accountModels.ts` | modele konta w bibliotece modeli: zestaw na start, przełączniki, domyślny, subagenci |
| `sharedLibrary.ts` | modele z pliku ustawień dokładane przed zmianą i kolejka zmian |
| `firstSignIn.ts` | okno powitalne i zestaw na start, raz na urządzenie |
| `usage.ts` | adres "Manage usage" |

- **Resolver**: dostawca z `needsAccount` bierze z `env.config.chat.accounts[id]` stan, sieć i katalog. Sygnatura to konto i treść
  katalogu, więc odświeżenie tokenu nie tworzy nowej instancji. Klucz wpisany pod nazwą `chatgpt` jest ignorowany.
- **Bez cichego zastępcy.** Sesja konta kończy się sama w trakcie pracy, więc brak logowania nigdy nie oznacza innego modelu ani klucza
  API. Resolver oddaje wtedy `null`, a każdy, kto przy `null` ma drugi wybór, najpierw pyta `getAccountRefusal` i przy zdaniu przestaje
  szukać: delegacja, `web_read`, streszczanie okna (`chat/summaryModels.ts`, także bez zapasu po błędzie ChatGPT), zapis sesji,
  konsolidacja pamięci. Zwykły brak klucza u innych dostawców działa po staremu.
- **Jedna instancja modelu = jedno konto.** `ProviderAccount.connect()` daje sieć przypiętą do konta z chwili budowy modelu. Po zmianie
  konta stara tura kończy się błędem `chatgpt_account_changed`, a spóźniony katalog poprzedniego konta przepada.
- **Token odświeżania jest jednorazowy.** Odświeżenie idzie w `navigator.locks` (okna Obsidiana) i w kolejce, a po wejściu do blokady
  zapis czytany jest od nowa. Nowa para wchodzi jednym zapisem. Gdy zapis się nie uda, para żyje w pamięci do końca sesji Obsidiana.
  Sesję kończą tylko kody z `FINAL_REFRESH_CODES`; brak sieci, 5xx i nieznany kod ją zostawiają. Stop porzuca czekanie, nie odświeżenie.
  Tak samo limit: wołacz czeka 30 s, ale odpowiedź, która przyjdzie później, nadal zapisuje nową parę. Dlatego żądanie odświeżenia idzie
  BEZ `timeoutMs` (klient wyrzuciłby spóźnioną odpowiedź), a blokada puszcza po 2 minutach. Zegar odpalony długo po terminie znaczy, że
  telefon spał, i liczy od nowa. Dobra para, która przyjdzie po sesji zakończonej przez serwer (`ended`, ten sam klient), przywraca
  logowanie. Odwołujemy ją tylko wtedy, gdy użytkownik sam się wylogował albo zmienił konto.
- **Blokadę bierze tylko odświeżanie.** "Wyloguj" i nowe logowanie zapisują się od razu, bo blokadę mogłoby trzymać wiszące odświeżenie;
  ono po powrocie i tak porównuje zapis. Odczyt, porównanie i zapis muszą zostać w jednym kroku bez `await`.
- **Logowanie**: jedna próba naraz, 10 minut, `state` + `nonce` + PKCE. Nowa sesja zastępuje starą dopiero po sprawdzeniu tożsamości.
  Wydany `client_id` jest zapisany przed wymianą kodu. Cudzy `state` nie kończy próby, żeby obca strona nie mogła jej przerwać.
  Próba zużywa się dopiero tuż przed wysłaniem kodu: brak sieci przy pobieraniu kluczy pozwala dokończyć to samo logowanie. Sesję wydaną,
  ale niezapisaną (anulowanie, inne konto, odrzucona tożsamość) odwołujemy w tle, chyba że zapisana działająca sesja należy do tego samego
  `client_id`: nie wiemy, czy OpenAI nie zamknęłoby wtedy także niej. `revoke` sprawdza to przed każdym wysłaniem, więc obejmuje też ponowienia.
  Na telefonie próba z wklejaniem adresu leży w zapisie, bo system potrafi ubić Obsidiana, gdy na wierzchu jest przeglądarka.
- **Drogi sieciowe**: `fetch` odpada, serwer nie wysyła CORS dla udanych odpowiedzi (401 je ma, więc diagnoza po 401 myli).
  Komputer: `NodeStreamTransport`, telefon: `BufferedStreamTransport`. `ChatModel.answersAtOnce` mówi wtedy strażnikom ciszy w czacie,
  pętli i `streamToComplete`, że brak porcji jest normalny. Komputer za proxy albo z podmienionym certyfikatem: gdy połączenie Node'a
  padnie przed wysłaniem, `config/chatGptAccount.ts` powtarza żądanie raz drogą telefonu. Zostaje przy niej, gdy tamtędy przyszła odpowiedź,
  a Node odrzucił certyfikat albo zawiódł drugi raz z rzędu; odpowiedź przez Node zeruje licznik. Bez tego jedna porażka DNS po wybudzeniu
  laptopa wyłączała pisanie na żywo do restartu. Gdy cokolwiek mogło dojść do serwera, nie powtarza.
- **`isFinalRefusal`**: limit abonamentu (429 `subscription_sharing_*`) kończy turę bez ponowień i z zachowanym `code`; `openai` ma
  własną listę (gotcha 14e). Odpowiedź bez `response.completed` jest błędem jak u `openai` (gotcha 4).
- **Żądanie** (kształt z `providers/responses.ts`, różnice wobec `openai` w `CHATGPT_DIALECT`): narzędzia w jednej grupie `namespace` (dokumentacja gwarantuje tylko taką postać), wywołania z historii niosą tę samą
  nazwę grupy. System idzie do `instructions`. Myślenia, własnego ani cudzego, nie odsyłamy. Obrazy z narzędzi idą w następnej
  wiadomości użytkownika. `temperature`, `max_output_tokens` i reszta z `preview-limitations` są zakazane: serwer odrzuca całe żądanie.
- **Nazwy narzędzi**: znak spoza `[a-zA-Z0-9_-]` (kropka, ukośnik, spacja, polska litera) odrzuca CAŁE żądanie kodem 400. Dostawca zamienia
  takie nazwy na liście i w historii (`mapToAccepted`), a w odpowiedzi oddaje pętli oryginalne. Bez zmian przechodzą: długie nazwy, schemat
  bez `type`, puste `parameters`, `$ref`, `oneOf`, powtórzone nazwy, 130 narzędzi (zmierzone na żywym serwerze).
- **Katalog modeli** pobiera się sam po zalogowaniu, po udanej odpowiedzi i przy otwarciu Ustawień, gdy go nie ma albo ma ponad dobę. Po
  porażce rozmowa próbuje znowu po godzinie, a Ustawienia po 30 s.
- **Wybór modeli leży tylko w `pkmAssistant.modelLibrary`.** Karta w Ustawieniach (`modules/shell/chatgpt/`) pokazuje katalog, a stan
  przełączników, domyślny i model subagentów czyta i zapisuje przez `accountModels.ts`. Pusta biblioteka jest pułapką: pierwszy wpis
  zostaje domyślny, więc przed dodaniem czegokolwiek wchodzi do niej model, którym rozmowy idą dziś ze starych ustawień.
  Klucz zamknięty w sejfie liczy się jako działający. Tablice zmieniaj w miejscu: otwarty ekran Ustawień trzyma tę samą.
- **Biblioteka jeździ z vaultem, logowanie nie.** Każda zmiana na podstawie konta (zestaw na start, przełącznik, domyślny, subagenci) idzie
  przez `SharedModelLibrary.change` (`sharedLibrary.ts`): odczyt pliku, dołożenie brakujących modeli wszystkich dostawców, zmiana, zapis.
  Niczego nie usuwa i nie bierze z pliku innych ustawień, bo starszy plik wyglądałby jak celowe usunięcia. Domyślny z pliku wchodzi, gdy
  tu nie ma żadnego albo gdy lista w pliku zna modele ChatGPT, a domyślny jest tu ten sam co przy starcie. Zmiany stoją w kolejce, a odczyt czeka
  na trwające zapisy, inaczej drugi szybki klik przywróciłby model wyłączony pierwszym. Zapis po zmianie jest zwykły, z całymi
  ustawieniami, więc równoczesne zmiany na dwóch urządzeniach mogą się nadpisać (`core/CLAUDE.md`). Wpisy ChatGPT na urządzeniu bez
  logowania zostają i są niedostępne; nikt ich nie czyści, a sekcja Modele pisze przy nich powód (`getAccountRefusal`).
- **Model dla subagentów** wybrany na karcie zostawia we wpisach dwa znaczniki: `beforeChatGpt` (domyślny sprzed wyboru, wraca po cofnięciu)
  i `fromChatGptCard` (wpis dodany przez kartę, znika razem z wyborem). Wpisy dodane ręcznie w sekcji Modele zostają.
- **Pierwsze logowanie** (`watchFirstSignIn`) działa od gotowości wtyczki, nie z Ustawień, bo przeglądarka potrafi wrócić po ich zamknięciu.
  Włącza po jednym modelu z rodzin Astra, Sol i Luna (rodzina to ostatni człon nazwy, w rodzinie pierwszy według serwera), a miejsce
  brakującej zajmuje pierwsza inna rodzina. Domyślny jest Sol albo pierwszy, i tylko gdy obecny domyślny nie ma klucza. Krok jest
  zrobiony dopiero po udanym zapisie: porażka daje komunikat i następną próbę przy kolejnej zmianie konta. Biblioteka, która zna już modele ChatGPT, zostaje bez zmian. Znacznik "było" leży w pamięci lokalnej Obsidiana
  (`pkm-assistant.chatgpt-first-sign-in`), osobnej dla urządzenia i vaulta.
- **Nazwa do pokazania**: `getModelDisplayName`. Katalog zostaje na urządzeniu po wylogowaniu, więc stare odpowiedzi mają czytelny podpis.
- **Stan `available` nie dowodzi świeżego logowania**: serwer potrafi odrzucić konto, które tu nadal wygląda na działające. Kto czeka na
  ponowne logowanie, zapamiętuje `getAccountSignIn` z chwili wysłania żądania i pyta `hasSignedInSince`. Znak (`signInId`) zmienia tylko nowe logowanie, nigdy
  odświeżenie tokenu ani katalogu.
- **Możliwości modelu** bierze katalog: `visibility: "list"`, `input_modalities`, `context_window`, siły myślenia. Po nazwie zgadujemy tylko
  obraz i tylko wtedy, gdy katalogu jeszcze nie ma.

Testy: `chatgpt/*.test.ts` (atrapa serwera z prawdziwym podpisem: `chatgpt/testUtils/fakeOpenAi.ts`), `providers/chatgpt.test.ts`,
`config/chatGptAccount.test.ts`, `core/http/accountTransports.test.ts`.
