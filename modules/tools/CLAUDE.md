`view_image` należy do vault i wymaga osi read_notes oraz vault.read przed odczytem. Przyjmuje PNG/JPEG/GIF/WebP (SVG odsyła do read), rozpoznaje MIME i wymiary z nagłówka przed createImageBitmap, odmawia nieczytelnemu nagłówkowi, plikom >10 MiB i obrazom >40 mln pikseli. Po dekodowaniu wymiary muszą zgadzać się z nagłówkiem; wyłącznie JPEG dopuszcza też zamianę osi (orientacje EXIF 5–8), bez własnego parsera EXIF. Pozostałe rozbieżności są odrzucane. Skalowanie i summary używają wymiarów zorientowanej bitmapy (summary zachowuje rozdzielczość źródłową przed zmniejszeniem). Iloczyn pikseli pozostaje identyczny po obrocie, więc kontrola >40 MP nadal działa przed dekoderem. Testy R2 w ViewImageTool.headers.test.ts: wszystkie orientacje 1–8, PL/EN, osie skalowania i odmowy dla innych formatów. Limit pikseli ogranicza koszt rozpakowania (sam RGBA to do 160 MB, dekoder może potrzebować więcej). Dłuższy bok >1568 px zmniejsza także dla plików <1 MiB; wynik zmniejszenia ma MIME JPEG. Błąd skalowania odmawia, nie odsyła dużego oryginału. Aktywna notatka zachowuje własne dotychczasowe zachowanie.

# modules/tools/

`read` odmawia zwykłemu agentowi ukrytych ścieżek vaulta poza przepisami
`.pkm-assistant/skills`; `write` wymaga admina dla każdej ukrytej ścieżki
(a `MCPClient.executeToolCall` sprawdza `validateVaultPath` i `isAllowedWritePath`
jeszcze przed `approvalManager.requestApproval` i zapisem zgody sesyjnej).
`invocationHasAdminAccess` zwraca `false` dla każdego wywołania z niepustym
`_invocationScopeFolders`, więc pod-agent z zakresem pod adminem podlega tym samym
blokadom narzędzi plikowych co zwykły agent. Współdzielona reguła `isAllowedWritePath`
korzysta z jedynej definicji obszarów zapisu `.pkm-assistant/` w `AccessGuard`
(`AccessGuard.isAllowedPkmWritePath`), dzięki czemu `draftReviewApproval`
(`subagent_changes`) dopuszcza dla zwykłego agenta szkice artefaktów
(`.pkm-assistant/artifacts/**`) i niechronione pliki własnego katalogu, odmawiając
pozostałych ukrytych ścieżek; bezpośrednie `write` do `.pkm-assistant` nadal
blokuje `validateVaultPath`. Pamięć przez `scope=memory` zachowuje osobną bramkę
i tożsamość rodzica.
`add_text_to_image` dopuszcza ukryty cel administratorowi; zwykłemu agentowi
odmawia. Istniejący cel NIGDY nie jest nadpisywany: narzędzie wybiera pierwszy
wolny przyrostek `-2`, `-3` itd. (domyślny `foto_text.png` przy ponowieniu też),
ponownie sprawdza bramkę dla faktycznej nazwy i zwraca ją w wyniku. Nowy plik
zwykłej ścieżki powstaje przez `Vault.createBinary`; ukryty przez adapter z jawną
kontrolą istnienia, bo Vault API nie widzi dot-folderów. Opis parametru
`output_path` (PL/EN) mówi o wolnej nazwie z numerem, nie o nadpisaniu.

Narzędzie, które chce pokazać obraz modelowi, musi użyć kontraktu z `toolMedia.ts`: `kind: 'media'` z `summary` i tablicą `images` (MIME, base64 i opcjonalne wymiary). Czat rozpoznaje wynik przez `asToolMedia` i używa `mediaTextPart` oraz `toToolMessageContent`: obraz w transkrypcie występuje wyłącznie jako data-URL `data:image/<mime>;base64,<b64>` w bloku `image_url`. `generate_image` jest adaptowane przez `asToolMedia` bez zmiany surowego wyniku UI. Surowe pole `base64` w innym wyniku nie jest obrazem dla modelu i nie jest objęte gwarancją redakcji obrazów. `mediaTextPart` usuwa klucze `base64` podczas serializacji (po `toJSON`) i zastępuje same data-URL, zachowując pozostały tekst.

`toToolMessageContent` dostaje decyzję `isVisionModel` dla instancji modelu właściciela
tury, z katalogiem przechowywanym przez `ChatModel`. Jawne `multimodal: true/false`
wygrywa z heurystyką nazwy także w adapterze; bez katalogu działa nazwa (w tym rodzina
GPT-6). Odczyt nie uruchamia sieci. Kontrakt suba (opis bez obrazu) i `source:user`
(bez promocji do bloków obrazu) pozostaje bez zmian. Test przejścia do żądania:
`../chat/chat/chat_toolMedia.test.ts`; granice zaufania: `../../tool_acceptance.test.ts`.

Pamięć redaguje data-URL po serializacji wszystkich pól zdarzenia poza `content` zdarzeń `user_message` i `agent_message`; dotyczy to również zagnieżdżonych stringów JSON, `tool_calls` i treści wyników narzędzi. Wyjątek strukturalny dla surowego `generate_image` w `mcp_call.result`: replacer redaguje obiektowe klucze `base64` ze stringiem długości co najmniej 16. Nie zgaduje pól `base64` wewnątrz stringów JSON; szczegóły w `modules/memory/CLAUDE.md`.

2.4.6 F1: timeout planu uruchamia abort w callbacku `settle`, po zatrzaśnięciu
porażki i blokad, przed publikacją zakończenia. Dzięki temu pierwsze powiadomienie
prowadzącego i skrzynka rodzica dostają snapshot/handoff dotychczasowej pracy.
Późny sukces nadal nie odblokowuje następników. Przy `subagent_salvage_max_chars: 0`
agregat synchroniczny zachowuje licznik `failed` zamiast niedostarczalnego `partial`.
Testy: scenariusze F1 w `DelegateTool.plan.test.ts`.

2.4.6 F2: dorobek trafia do pierwszego powiadomienia także przy Stopie/timeoutcie
podczas zapisu `subagent_call`, po naturalnym końcu pętli. Runner udostępnia gotowy
wynik rejestrowi przed zapisem; porażka pozostaje zatrzaśnięta, zależni blocked,
niezależne gałęzie pracują dalej. Testy F2 w `DelegateTool.plan.test.ts` sprawdzają
oba przerwania i kontrole bez planu, bez podwójnych zakończeń.

2.4.6 F3: rejestr śledzi cały czas życia runnera. Stop/timeout od razu blokuje
graf, a gdy wynik jeszcze się finalizuje (w tym sprawdzenie efektów przez
`adapter.exists`), pierwsze powiadomienie czeka na dorobek najwyżej 1500 ms,
tak jak salvage timeoutu bez planu. Późny staging, naturalny finish lub fail
uzupełnia częściowy wynik bez odblokowania grafu i bez drugiego zakończenia,
również po upływie okna doręczenia. Gotowy snapshot/handoff nadal jest doręczany
od razu; koordynator rodzica czeka na odroczony wynik dziecka. Ścieżka bez
krawędzi nie zmienia się. Scenariusze F3 w `DelegateTool.plan.test.ts` wykonują
rzeczywisty WriteTool, potwierdzają Saved file i sprawdzają Stop/timeout podczas
adapter.exists, kontrolę bez planu, granicę czasu, retencję oraz inbox rodzica.

F3/B5: `MCPClient` robi wyjątek od `disabled_tool` wyłącznie dla `sub_agent message` z niepustą odpowiedzią na aktualne pytanie własnego żywego dziecka. Publiczny helper `isOwnChildQuestionReply` (`subAgentQuestionReply.ts`, współdzielony z fallbackiem runnera) sprawdza zaufany kontekst suba albo pełne pochodzenie prowadzącego, właściciela, aktualny bieg dziecka, relację i adresata oraz `question_id`; odczyt stanu uwzględnia deadline. Prowadzący musi mieć włączone `delegate`; czat udostępnia mu ograniczoną definicję odpowiedzi. Znaczniki modelu nie nadają uprawnienia. Dostarczenie nadal ponownie sprawdza pytanie w `answerParentQuestion`. Wyjątek nie obejmuje zwykłej wiadomości, `task`, `list`, `stop`, `close`, obcych pytań ani serwerów zewnętrznych. Timeout pozostaje 300000 ms. `DelegateTool.coordinator.test.ts` sprawdza MCP/fallback rodzica, a `SubAgentTool.recipients.test.ts` odpowiedzi prowadzącego, odmowy i granicę czasu.

F1: `DelegateTool` odracza zwolnienie dzierżawy po logicznym końcu biegu, dopóki nie rozstrzygną się wszystkie rzeczywiste egzekutory narzędzi lub runner nie odetnie ich po okresie łaski F2. `DelegateTool.coordinator.test.ts` mierzy aktywne modele i narzędzia niezależnie od schedulera; `DelegateTool.tree.test.ts` sprawdza zakres i narzędzia kontynuacji oraz nowego wnuka przez runner → MCP → delegację.

F2: `ExecuteToolCallOptions.abortSignal` trafia przez MCP do `BuiltinToolExecutionContext.abortSignal` (oraz bezpośrednio w fallbacku runnera). Narzędzia obsługujące sygnał mogą kończyć od razu; obcy kod ignorujący anulowanie może nadal wykonywać I/O po odcięciu. MCP pomija dalszą obróbkę wyniku po abort. `DelegateTool.coordinator.test.ts` odtwarza pięć zawieszonych `read`, zwrot slotów dokładnie po grace, ignorowanie późnych wyników, kooperatywny abort i batch szerokości 1 z niezależnym zadaniem. Licznik dzierżawy w `_withAdmission` nadal chroni slot aż do rozliczenia wszystkich uchwytów runnera.

`ask_user` przyjmuje opcjonalny `question_id` pytania suba, przekazywany w argumentach wywołania do czatu.

Kanały `ask_user` tworzy `createAskUserChannels(registry)`. Każdy ma właściciela,
identyfikator, obietnicę i idempotentne `answer`, `cancel`, `timeout`; otwarcie
rejestruje pauzę w rejestrze subów, a zamknięcie ją zwalnia. Runtime przekazuje
identyfikator przez `askUserChannelId` i umieszcza fabrykę w `_askUserChannels`.
Kanał zamknięty przed wykonaniem narzędzia pozostaje dostępny do odczytu;
nieużyty kanał UI usuwa przez `forget`. Czat otwiera kanał dla właściciela tury,
przekazuje jego identyfikator narzędziu i zamyka go po odpowiedzi lub anulowaniu.

`sub_agent list` zwraca `questionState` ostatniego biegu wątku. Wiadomość
z `question_id` przekazuje odpowiedź do protokołu po sprawdzeniu właściciela i adresata;
bez ID pozostaje zwykłą wiadomością sterującą.

**MCP runtime + built-in narzędzia agenta.** Plugin uruchamia:
1. **Built-in tools** - wbudowane narzędzia agenta (read, list, write, memory_save, delegate, web_search, ...), skompilowane w bundlu.
2. **External MCP servers** - zewnętrzne serwery przez prawdziwy klient MCP (`ExternalMcpManager`, stdio/HTTP przez `@modelcontextprotocol/sdk`), konfigurowane w ustawieniach pluginu (`data.json`), NIE w vaulcie.

3. **Plugin tool providers** — funkcje z innych zainstalowanych wtyczek, publiczne API v1, ta sama granica source:user co MCP (desktop/Android).

Built-in narzędzia żyją w **9 manifestach** (`built-in-servers/`): `core`, `vault`, `memory`, `web`, `multimodal`, `delegation`, `artifacts`, `komunikator`, `app`. Skille NIE są osobnym serwerem MCP - są przepisami czytanymi przez prymityw `read` (indeks skilli idzie w system promptcie).

---

## Dodawanie wbudowanego narzędzia

Zarejestruj implementację w `src/main.ts`, a definicję dodaj do manifestu serwera i w razie nowego serwera do `built-in-servers/index.ts` (także opis w `resolveServerDescription`). Sprawdź mapowanie akcji w `MCPClient.ts` (`ACTION_TYPE_MAP`) i `core/security/PermissionSystem.ts` (`ACTION_PERMISSIONS`, a dla celów poza vaultem `NON_VAULT_TARGET_ACTIONS`), `BUILTIN_TOOL_MAP` w `ToolRegistry.ts` oraz grupę, `GROUP_META` i decyzję o `DEFAULT_DISABLED_GROUPS` w `modules/agents/toolAxis.ts`. Ustal ryzyko każdej akcji w `core/security/autonomy.ts`, dodaj teksty i18n i wpis `TOOL_INFO` w `modules/ui-components/ToolCallDisplay.ts`.

Wspólna ścieżka MCP nie nakłada timeoutu wykonania na narzędzia wbudowane: `timeout_ms` w ich manifeście jest deklaratywny, a `resolveTimeoutMs` stosuje `ExternalMcpManager` do serwerów zewnętrznych. Poszczególne narzędzia mogą mieć własne limity.

## Co tu jest

```
modules/tools/
├── ServerManager.ts        # lifecycle built-in serwerów + ToolRegistry rejestr
├── ServerLoader.ts         # ładowanie built-in manifestów
├── ExternalMcpManager.ts   # prawdziwy klient MCP (stdio/HTTP przez SDK); external tools → source:'user' RED
├── ToolProviderRegistry.ts # public API v1: providers in RAM, validation, timeout/abort
├── ToolRegistry.ts         # registry + filterByAgent() + checkToolAxis() + BUILTIN_TOOL_MAP
├── MCPClient.ts            # egzekucja wywołań narzędzi: kanonizacja, bramki, approval, normalizeArgsAliases
├── toolEffects.ts          # czysty opis skutków narzędzi i weryfikator celów przez wstrzyknięte I/O
├── SettingsContent.ts      # Web Search / Image Gen / STT / MCP Servers settings
├── SettingsSection.ts      # rejestracja sekcji Settings
├── BackstageTab.ts / ConnectorsBackstageTab.ts  # zakładka Zaplecza „Konektory" (informacyjna)
├── DelegateTool.ts         # delegacja do sub-agentów oraz sterowanie ich wątkami
├── AgentDelegateTool.ts    # delegacja jako wiadomość do innego AGENTA (nie suba)
│
├── Prymitywy plikowe:
│   ├── ReadTool.ts, ListTool.ts                       # read/list - scope vault|memory (bramka pamięci fail-closed)
│   ├── WriteTool.ts, DeleteTool.ts, CreateFolderTool.ts  # write/delete/create_folder - vault-only
│   └── SearchTool.ts                                   # search - hybryda keyword+semantic (RRF); silnik RetrievalEngine (modules/memory)
│
├── Pamięć: MemorySaveTool.ts (create-only + ephemeral „Na teraz"), MemoryDeleteTool.ts
│   # Odczyt / streszczenia / sesje pamięci = read/list/search scope=memory (nie osobne narzędzia)
│
├── Web (2): WebSearchTool.ts, WebReadTool.ts
├── Multimodal (2): GenerateImageTool.ts, AddTextToImageTool.ts
├── Komunikacja: KomunikatorTools.ts (kom_send/kom_list/kom_read), AskUserTool.ts
│
├── built-in-servers/                   # 9 manifestów + index.ts + podfolder artifacts/
│   ├── core.manifest.ts                # ask_user - always-on, removable=false
│   ├── vault.manifest.ts               # read/list/write/delete/create_folder/search
│   ├── memory.manifest.ts              # memory_save/memory_delete - odczyt scope=memory bramkowany uprawnieniem
│   ├── web.manifest.ts                 # web_search/web_read
│   ├── multimodal.manifest.ts          # generate_image/add_text_to_image
│   ├── delegation.manifest.ts          # delegate/sub_agent/agent_delegate
│   ├── artifacts.manifest.ts           # artifact_create/read/update/list + todo
│   ├── komunikator.manifest.ts         # kom_send/kom_list/kom_read
│   ├── app.manifest.ts                 # obsidian_app (opt-in)
│   ├── artifacts/                      # ArtifactCreate/Read/Update/ListTool.ts + TodoTool.ts + index.ts
│   └── index.ts                        # resolveBuiltinManifests({pluginVersion}) + getBuiltinManifest(name) + resolveServerDescription(name)
│
├── Helpery (bez obsidian / testowalne AVA):
│   ├── server_timeout.ts               # resolveTimeoutMs (60s default, 180s ceiling)
│   ├── text_overlay_helper.ts          # renderTextOverlay() Canvas2D
│   ├── vault_path_validator.ts         # validateVaultPath/Folder() + wyjątek allowSkillsRead
│   ├── vault_adapter_io.ts             # listAdapterFolder + isHiddenVaultPath dla dotfolderów .pkm-assistant
│   ├── vault_binary_io.ts              # createBinary/modifyBinary/readBinary (obrazy) + app-aware ensureFolder
│   ├── toolAliases.ts                  # stare nazwy → nowe prymitywy/serwer (backward-compat; remap w MCPClient). Aliasy `plan_review`/`idea_review` biorą nagłówek sekcji z `artifactSection()` (barrel artefaktów) - napis zależy od języka interfejsu i MUSI zgadzać się z szablonem typu na dysku, inaczej patch wraca `not_found`
│   ├── settingsPersist.ts              # zapis/rollback ustawień serwerów MCP + kill-switch
│   ├── mcpServerPresets.ts             # gotowe presety zewnętrznych serwerów (dane w kodzie, zero sieci)
│   ├── claudeConfigImport.ts           # parser configu Claude Desktop → nasz kształt serwera
│   ├── memorySaveTarget.ts             # wspólny cel zgody i zapisu memory_save
│   ├── readBeforeWrite.ts              # pamięć pełnych odczytów pisarza (per rozmowa/agent/bieg) + wersja treści
│   └── searchHints.ts                  # podpowiedzi po pustym wyszukiwaniu w vaultcie
│
└── *.test.ts (siblings)
```

---

## Public API (`index.ts`)

### DelegateTool: wynik biegu i listy tasks

**2.4.6 P1:** `delegatePlanInput.ts` udostępnia przez barrel `index.ts`
`parseDelegatePlan(input: unknown, maxTasks: number): ParsePlanResult`.
Zwraca `{kind:'legacy'}`, `{kind:'plan', graph}` albo `{kind:'invalid', error}`.
Schema sprawdza obiekt, listę i pola grafu; istniejąca walidacja zadania, aspektu,
trybu kontekstu i pozostałych argumentów nadal należy do `DelegateTool`.
Parser nie przepisuje argumentów ani nie wykonuje zgód/rezerwacji/modeli.
Graf zwrotny jest zamrożoną kopią ID i krawędzi w kolejności wejścia.
Przynajmniej jedna krawędź wymaga ID każdego zadania; ID są unikalne,
rozróżniają wielkość liter i mają 1–64 znaki `[A-Za-z0-9_-]`.
Walidacja odrzuca błędne referencje, self-edge, duplikaty zależności i cykle
(z ich ścieżką); limit liczy wszystkie węzły. Poprawna lista bez krawędzi,
również z `depends_on: []` i bez ID, wraca jako legacy. Pojedyncze zadanie
pozostaje legacy. Od P5 parser jest podpięty do narzędzia przed walidacją pozostałych argumentów,
a schemat tasks[] publikuje id i depends_on z instrukcją i przykładem PL/EN. Eksport parsera i typu
`ParsePlanResult` utrzymuje kontrakt w grafie produkcyjnym wymaganym przez
`core/dead_code_zasieg.test.ts`, bez wyjątku w strażniku osiągalności.
Testy: `delegatePlanInput.test.ts`.

**2.4.6 P3:** pula `_runWithConcurrency` ma opcjonalny driver `nextReady`,
`canDispatch` i `onError`. Bez drivera wykonuje dotychczasową gałąź bez zmian.
Driver korzysta ze wspólnego `PlanHandle`; indeksy i wyniki zachowują kolejność
wejścia. Po `await nextReady()` sprawdzany jest Stop przez `canDispatch`, dopiero
potem startuje istniejący thunk z admission i timeoutem. `onError` musi synchronicznie
rozliczyć wyjątek węzła w rejestrze i zwrócić jego wynik; niezależne gałęzie pracują
dalej. Niewystartowane terminalne węzły zostawiają `undefined` pod swoim indeksem:
adapter planu uzupełnia je z raportu rejestru. Thunki nadal odpowiadają za ponowne
sprawdzenie zatrzasków i przygotowania po admission oraz zachowanie dzierżawy.

`buildDependencyContext(results, cap)` i typy `DependencyResult`/`DependencyContext`
są dostępne przez barrel. Wołający wybiera pełne `SubTaskResult` bezpośrednich
poprzedników w kolejności `depends_on`; wynik to `{ text, truncated }`. Budowniczy
odrzuca partial/no-answer/niepowodzenie według tej samej klasyfikacji co rejestr,
nie używa handoff ani skrótów doręczanych prowadzącemu. Teksty pozostają literalne,
ogrodzone znacznikami materiału dobranymi tak, by treść nie zamknęła własnej sekcji.
Nagłówki, informacja o braku nowych instrukcji/uprawnień i znaczniki skrócenia są PL/EN.

`delegation_dependencies_max_chars` ma default 20000, minimum 4096 i sufit 200000,
bez trybu unlimited. Limit obejmuje całą sekcję (UTF-16 jak pozostałe limity):
nagłówki, ogrodzenia, separatory i znaczniki. Pełne teksty są zachowane, jeśli się
mieszczą; inaczej równy podział budżetu oddaje wolne miejsce krótkich wyników
dłuższym, deterministycznie w kolejności wejścia. Niemożliwie mały cap daje jawny
RangeError zamiast zgubienia poprzednika. Legalne 19 poprzedników z ID długości 64
mieści oprawę również przy minimum 4096.

Wewnętrzne `SubRunControl.dependencyContext` dopina gotową sekcję w `_executeSubAgent`
po ręcznym kontekście i zadaniu, przed `runTask` oraz dopasowaniem rozmowy rodzica.
Nie przechodzi przez limit `args.context`. Od P5 cap jest zamrożony raz na wywołanie,
a materiał jest budowany w chwili dispatch przez publiczne `delegate.execute`. Testy:
`DelegateTool.dependencies.test.ts`, `delegateDependencyContext.test.ts`,
`config/limits.test.ts` oraz istniejące testy delegacji.

`delegate` przyjmuje opcjonalny `reason` dla zadania i każdego elementu `tasks[]`.
`subSelectionFromArgs` wylicza wybór przekazywany runnerowi i zakończeniom kolejki.
Wyniki pojedynczej delegacji oraz elementy `results`, `tasks` i `rejected` delegacji
zbiorczej niosą `selection` danego zadania. Kolejność przyjętych zadań może różnić
się od wejścia po odmowie. Bez `aspect` używany jest globalny szablon lub domyślny
worker; nazwę rozwiązuje się dokładnie, częściowo, a potem jako wbudowany aspekt.
Kod nie wybiera automatycznie suba po opisie.

Pojedyncze zadanie z `outcome` ma `success: true` wyłącznie przy
`outcome.completeness === 'unconfirmed'`. Pozostałe końce zwracają `success: false`,
krótki `error` opisujący koniec, opcjonalny `partial_result` z tekstu biegu albo
skrótu `tool_call_details` w tym samym limicie co salvage timeoutu, `outcome`
z polami `end`, `completeness`, `hasAnswer`, `hasMaterial`, osobną listę `effects`
i `note` mówiące, że dorobek jest zachowany i nie wolno raportować zadania
jako wykonanego. Zachowane są też pola `aspect`, `stopped_by`, `stop_reason`,
`partial`, `tools_used`, `tool_call_details`, `usage` i `duration_ms`.
Sukces zawiera dodatkowo `outcome` i `effects`; ścieżka błędu runnera zachowuje
dotychczasowe pola oraz dołącza te dwa pola, jeśli runner je poda.
Gdy budzik otrzyma wynik biegu z `outcome`, zachowuje `partial_result`,
`outcome`, `effects` i `note`, a `error` wskazuje timeout.
Jeśli runner poda `handoff`, `partial_result` używa go przed tekstem biegu i skrótem `tool_call_details`, także przy mapowaniu timeoutu.

Wynik runnera bez `outcome` jawnie przechodzi starą ścieżką odpowiedzi, by atrapy
i starszy kształt zachowały zgodność. Lista `tasks` po oczekiwaniu na pulę ma
`success: true` tylko przy sukcesie każdego elementu i zawsze zwraca wszystkie
`results` oraz `counts: { finished, partial, failed }`. `partial` liczy elementy
z `success: false`, które mają `partial_result` albo `outcome.completeness ===
'partial'`; pozostałe nieudane elementy są `failed`. Pusta lista wyników nie jest
sukcesem (`success: false`). Natychmiastowe potwierdzenie startu w tle (`started: true`)
zachowuje dotychczasowy kształt.

`error` przy `success: false` to zdanie `mcp.delegate.outcome_error` z powodem po ludzku:
gdy runner poda `stopReason`, powód bierze te same teksty co pętla (`agentLoop.reason_*`,
mapa `STOP_REASON_TEXT_KEY` w `DelegateTool.ts` na dosłownych kluczach); bez `stopReason`
powód wynika z `outcome.end`. Naturalny koniec bez odpowiedzi ma własny tekst
`mcp.delegate.reason_no_answer`. Nigdy nie wstawiamy surowego kodu ani tekstu modelu.

**Eksporty RUNTIME, wszystkie wypisane z nazwy** - `index.ts` nie używa `export *`: gwiazdka wynosiłaby na zewnątrz wszystko dany plik eksportuje, w tym rzeczy, które nigdy nie miały być publiczne. Dopisujesz narzędzie → dopisujesz fabrykę TUTAJ; bez tego `src/main.ts` jej nie zobaczy, a build wywali się na nieistniejącym eksporcie.

**Runtime + registry:**
- `ServerManager` - runtime built-in serwerów; widoczność wyznacza `mcp_servers[]` (`*` = wszystkie, lista = wskazane + `core`), bez dawnej bramki `permissions.mcp`
- `ExternalMcpManager` - klient external MCP (stdio/HTTP)
- `ToolRegistry` (+ `filterByAgent(agent)` + `getBuiltinServerForTool(name)` + `getBuiltinServerMap()`)
- `MCPClient` (+ static `MCPClient.normalizeArgsAliases(args, toolName)`)

`ServerLoader` NIE jest w barrelu - zero konsumentów poza modułem; klasa dalej żyje, `ServerManager` ją deep-importuje u siebie, testy też idą deep-importem.

**Presety + import external MCP:** `MCP_SERVER_PRESETS`, `getMcpServerPreset` - gotowe serwery zaszyte w kodzie, konsumuje `modules/shell/MCPServerEditorModal`.

**Fabryki narzędzi (22):** `createDelegateTool`, `createSubAgentTool`, `createAgentDelegateTool`, `createReadTool`, `createListTool`, `createWriteTool`, `createDeleteTool`, `createCreateFolderTool`, `createSearchTool`, `createMemorySaveTool`, `createMemoryDeleteTool`, `createArtifactCreateTool`, `createArtifactReadTool`, `createArtifactUpdateTool`, `createArtifactListTool`, `createTodoTool`, `createWebSearchTool`, `createWebReadTool`, `createAskUserTool`, `createKomunikatorTools`, `createGenerateImageTool`, `createAddTextToImageTool`.

Realny `app` dociera do narzędzia jako 2. argument `execute(args, app, plugin)` (kontrakt w `ToolRegistry.ts`) - fabryki go nie potrzebują w sygnaturze i większość go nie bierze. Built-in może dodatkowo dostać czwarty, zaufany `BuiltinToolExecutionContext`; wrappery MCP użytkownika go nie dostają. Wyjątki, które realnie czytają `app` we własnej sygnaturze: `createDelegateTool`, `createCreateFolderTool`.

`BuiltinToolExecutionContext` ma pola: `resultBudgetChars` (cap AgentLoop dla oryginalnej
nazwy, 0 = bez limitu pętli), `effectiveResultBudgetChars` (min(dodatni cap, 12000), a przy
capie 0 dokładnie 12000), `shouldAbort`, `authorizeFileRead(canonicalPath)` oraz
`serializeFinalResult(result)`. Callback autoryzacji zamyka tę samą tożsamość agenta,
autonomię i `scopeFolders`, a sprawdza pełne `PermissionSystem.checkPermission(agent,
'vault.read', canonicalPath, {autonomy, scopeFolders})`. Serializer odtwarza końcowe aliasowe
`alias_note`, post-filter `count`/`total` i `isError` przed pomiarem JSON. Nie czytaj tych
wartości z argumentów modelu.

MCP robi końcowy check długości tylko dla strukturalnej strony `read` (`scope`, `path`,
`source_version`, `source_length`, `offset`, `effective_limit`, `next_offset`, `has_more`,
`truncated`, `metadata_in_content`, `content`) lub wyniku `search` z `mode_used:'text'`,
`scope:'vault'`, `results` i `scan`. Legacy wyniki i inne narzędzia nie podlegają temu
post-checkowi. Dla błędów read/text rozpoznawane są kody kontraktu `file_changed`, `file_missing`,
`access_denied`, `invalid_offset`, `invalid_version`, `invalid_args`, `read_error` i
`unsupported_type`. Przekroczenie zwraca `{success:false, code:'budget_too_small', isError:true}`
bez opcjonalnego `alias_note`, jeśli pełny JSON mieści się w limicie; inaczej surowy token `B`.
Czat i sub-agent zachowują
`B` bez cudzysłowu, a sub-agent zachowuje strukturalne błędy read/text bez prefiksu tłumaczenia.

`read` zachowuje stary wynik dla krótkiego pliku. Długi odczyt domyślnie oddaje stronę
`{scope,path,source_version,source_length,offset,effective_limit,next_offset,has_more,truncated,metadata_in_content,content}`.
Następną stronę pobiera się tym samym `path`, `offset:next_offset` i `source_version`.
Offset i długość liczą jednostki UTF-16; granica strony nie rozcina pary zastępczej.
Wersja SHA-256 wiąże zakres, kanoniczną tożsamość źródła i pełną treść, więc zmiana
źródła wymaga startu od zera. Wersję sprawdzamy przed walidacją offsetu wobec bieżącej
treści: nawet gdy plik skrócono albo zmieniono granicę pary zastępczej, kontynuacja
ze starą wersją zwraca `file_changed` i `restart_offset:0`. Aliasy `memory_read` i
`memory_read_summary` przekazują `offset`, `limit`, `source_version` bez usuwania
obecnych, choć błędnych wartości; waliduje je kanoniczne `read`. Pamięć zwraca logiczną ścieżkę, a frontmatter pozostaje
w `content`; krótki wynik pamięci zachowuje pole metadanych legacy. Każda strona
vaulta ponownie sprawdza `authorizeFileRead` na kanonicznej ścieżce przed odczytem.
Gdy kontekst runtime istnieje, lecz bramka nie zezwala, odczyt kończy się
`access_denied` bez I/O. Obecny adapter nadal czyta cały plik przed wydzieleniem strony.

**Settings + Zaplecze:** `registerSettings`, `registerBackstage`.

### Opis skutków narzędzi

`describeToolEffect(toolName, args, result?)` opisuje oczekiwany stan po wykonaniu wywołania;
nie wykonuje I/O. Zwraca `null` dla narzędzi bez bezpośredniego skutku (tylko do odczytu oraz
`delegate`, którego własne wywołanie nie ma celu do sprawdzenia) i dla `todo` z akcją `list`
albo inną nieobsługiwaną akcją. Wpisy efektów suba zbiera `SubAgentRunner` (opis w `modules/sub-agents/CLAUDE.md`).
Nazwy aliasów przechodzą przez `resolveToolAlias`, więc aliasy opisują ten
sam efekt co nazwy kanoniczne. ⚠️ Każda nazwa spoza tej listy i spoza tabeli efektów (narzędzia
zewnętrznych serwerów MCP `<serverId>__<toolName>`, nowe wbudowane narzędzie bez wpisu) dostaje
efekt `unknown` bez celów i `check: 'none'`, nigdy `null`: `null` znaczy "brak skutku", a tego dla
nieznanego narzędzia nie wiemy. To odpowiada wierszowi kontraktu „narzędzia zewnętrznych
serwerów MCP: brak celu, not-checked”, ponieważ `check: 'none'` daje w `checkEffectTargets`
wynik `not-checked`. Dokładasz wbudowane narzędzie? Dopisz je tutaj albo do listy bez
skutku. Wynik opisuje stan celu, nie dowodzi, że dane wywołanie wykonało zapis.

Typ `ToolEffect` ma pola `tool`, `action`, `targets` i `check`. Cele są typu
`vault-file`, `vault-folder`, `memory-file`, `message` albo `todo-list`; sprawdzenie to
`exists`, `absent` lub `none`. Dla ulotnego `memory_save` celem jest `memory-file`
z `result.path`, a przed wynikiem zapasowo logiczne `brain.md`; `check: 'none'`.
Dla `memory_delete` cel pochodzi wyłącznie z `result.path`, bo narzędzie przyjmuje tylko `fact`
i samo wybiera notatkę. Przed zwrotem wyniku cele są puste, a `check: 'none'`.
Dla `todo` akcje `create`, `check`, `uncheck`, `add` i `finish` opisują listę zadań
sesji z `check: 'none'`. Dla `artifact_update` ścieżka do sprawdzenia pochodzi z
`result.artifact.path`; sam `id` bez tej ścieżki pozostaje z `check: 'none'`.

`checkEffectTargets(effect, io)` zwraca `not-checked` bez I/O, gdy `check: 'none'`,
lista celów jest pusta albo choć jeden cel nie ma niepustej ścieżki. W pozostałych
przypadkach wywołuje `io.exists(path, kind)` kolejno dla celów. `matches` oznacza,
że wszystkie cele mają oczekiwany stan; `mismatch` oznacza pierwszą wykrytą
niezgodność i kończy dalsze sprawdzanie. Wyjątek I/O daje `not-checked`, także
jeśli wcześniejsze cele zostały już sprawdzone.

`ExecuteToolCallOptions.onExecutionStart` jest wywoływany raz po bramkach, zgodzie,
diffie i kolejce zgody, tuż przed `tool.execute`. Odmowa nie uruchamia callbacku;
wyjątek callbacku jest logowany i nie przerywa wykonania narzędzia.

**Cykl życia:** `stopAllDelegations(reason)` - wołane z `PluginBase.onunload` (patrz Gotchas).

**Sprzątanie todo:** `retireTodoFile(adapter, agent, sessionId)` - cienki wrapper na
`TodoFileStore.finish`: SAM AKT kasowania ma tę samą logikę (brak pliku = sukces, idempotencja),
ale **NIE tę samą serializację**. `retireTodoFile` konstruuje WŁASNĄ, jednorazową instancję
`TodoFileStore` - jej kolejka zapisu (`_writeQueues`, pole INSTANCJI) jest pusta i niezależna od
kolejki `plugin._todoStore` (instancja, której realnie używa narzędzie `todo` do
`create`/`patch`/`finish` w trakcie tury). Kasowanie przez `retireTodoFile` NIE czeka więc w tej
samej kolejce co zapis narzędzia na TEN SAM plik - to best-effort delete obok, nie zakolejkowana
operacja tego samego pisarza. Bezpieczne w praktyce tylko dlatego, że dziś woła go WYŁĄCZNIE
`modules/chat`'s `handleNewSession` na `discard`, czyli w momencie, gdy user już zamknął starą
sesję i żaden tool call `todo` tej sesji nie powinien być w locie - to założenie usera/UI, nie
gwarancja silnika. Jedyny publiczny akt mutacji pliku
`.pkm-assistant/artifacts/todo/<agent>-<sessionId>.md` dla wołaczy spoza tego modułu (BUG C3).
`TodoFileStore` sama (create/patch/clearForAgent - surowa mutacja listy) zostaje wewnętrzna.

### Co świadomie NIE jest w barrelu (deep-import wewnątrz modułu + w testach)

- `validateVaultPath` / `validateVaultFolder` - `vault_path_validator.ts` (tam też `invocationHasAdminAccess` + `getInvocationAgentName` - jedna kopia dla całego modułu)
- `resolveTimeoutMs` - `server_timeout.ts`
- `BUILTIN_MANIFESTS` / `resolveBuiltinManifests` / `getBuiltinManifest` / `resolveServerDescription` - `built-in-servers/index.ts`
- `emptySearchNote` - `searchHints.ts`; `resolveToolAlias` / `isToolAlias` - `toolAliases.ts`; `listAdapterFolder` / `isHiddenVaultPath` / `ensureAdapterFolder` - `vault_adapter_io.ts`; I/O binarne - `vault_binary_io.ts`
- `TodoFileStore` / `TODO_FOLDER` - `built-in-servers/artifacts/index.ts` (żyją w `TodoTool.ts`, wołane u siebie + w teście)
- `renderTextOverlay` - `text_overlay_helper.ts` (używa jej `AddTextToImageTool`)

---

## External MCP - prawdziwy klient MCP

Nie ma sandboxa custom-JS - user nie ładuje `.js` z vaulta. Zewnętrzne serwery obsługuje `ExternalMcpManager`:

- **Transport:** `stdio` (lokalny proces, TYLKO desktop - gate `Platform.isMobile`) albo `http` (`StreamableHTTPClientTransport`, też mobile). SDK + `child_process` importowane leniwie.
- **Rejestracja:** narzędzia serwera wchodzą do `ToolRegistry` jako `<serverId>__<toolName>` z `source:'user'` + `serverName` → `MCPClient` liczy `isExternalTool` → `classifyToolRisk` daje **RED bezwarunkowo**.
- **Zaufanie:** RED = obowiązkowy PIERWSZY approval; modal ma „Zawsze zezwalaj (to narzędzie)" → trwała reguła `external.call::<prefixedToolName>` w `ApprovalManager`.
- **Akcja:** `external.call` w `ACTION_PERMISSIONS` (nie-vault, bez path-checków, wzór web).
- **Konfiguracja:** `settings.pkmAssistant.externalMcpServers[]` w `data.json` (komenda+env / URL+headers mogą nieść sekrety - NIE synchronizują się z vaultem). Opt-in per agent = `mcp_servers[]`.
- **Wynik → tekst:** `normalizeMcpResult` (pure, eksportowana) skleja `content[]` na czysty string; obrazek zostaje jedną adnotacją `[image image/png, ~123 kB]` zamiast base64. Adnotacje są po ANGIELSKU i świadomie bez i18n - to treść dla MODELU, nie napis w UI. Wpięta w `execute` wrappera - `callTool` nadal zwraca surowy wynik SDK.
- **Presety + import:** `mcpServerPresets.ts` (kilka gotowych serwerów, dane w kodzie, zero sieci - lista programów do uruchomienia na komputerze usera nie może przychodzić ze zdalnego źródła); `claudeConfigImport.ts` przenosi serwery z konfiguracji Claude Desktop, bez włączania autostartu i bez nadpisywania istniejącej konfiguracji usera.
- **Błąd połączenia** dostaje czytelne zdanie i18n rozpoznane po kształcie (401, `ENOENT`, `EACCES`/`EPERM`, `ECONNREFUSED`/`ENOTFOUND`/timeout); nierozpoznany kształt wraca surowym tekstem zamaskowanym przez `maskSensitiveData`. Do logu leci zawsze pełny zamaskowany tekst, do UI samo zdanie. Interaktywnego OAuth NIE MA - token wpisuje się ręcznie w Nagłówkach.
- **Podgląd przed zapisem:** `previewTools(serverConfig)` - efemeryczna próba (własny klient + transport → `connect` → `listTools` → `close`), zwraca listę narzędzi albo błąd. NICZEGO nie rejestruje w `ToolRegistry` i nie dotyka stanu połączeń - podgląd nie jest „połączeniem". Wołacz: `MCPServerEditorModal`.
- **Kill-switch per serwer:** `cfg.enabled === false` = serwer nie dostarcza narzędzi. Przełącznik w Ustawieniach → Serwery MCP zapisuje ustawienia i zamyka połączenie od razu (narzędzia znikają z rejestru), blokuje guzik „Połącz" i pokazuje stan „WYŁĄCZONY". `MCPServerEditorModal` zachowuje istniejące `enabled` przy edycji - domyślne `true` tylko dla NOWEGO serwera, żeby edycja nie odwracała po cichu wyłączenia usera.
- **Argumenty w approvalu:** `MCPClient._extractToolContext` dokłada do `approvalContext` pole `externalArgs` (kopia argumentów bez znaczników wewnętrznych), a `ApprovalModal` renderuje je jako JSON - user widzi, co dokładnie leci do cudzego serwera.
- **Filtr znaczników wewnętrznych** (`ExternalMcpManager.stripInternalArgs`) jest jedną, wspólną funkcją - używają jej i wysyłka, i podgląd w approvalu.

- **`new Function` w bundlu, dawniej z Ajv wewnątrz SDK MCP, dziś ZERO wystąpień - wycięte aliasem builda.** `ExternalMcpManager._createClient` podaje `jsonSchemaValidator: new CfWorkerJsonSchemaValidator()` (`@cfworker/json-schema`, `dependencies` w `package.json`) przy tworzeniu `Client` z `@modelcontextprotocol/sdk` - ten walidator ocenia WYŁĄCZNIE `outputSchema`/`structuredContent` wyników narzędzi zewnętrznych serwerów, nigdy argumenty wejściowe (osobna ścieżka w `MCPClient`/`ToolRegistry`, nieruszona). **Sama ta opcja NIE WYSTARCZA** - SDK statycznie importuje `AjvJsonSchemaValidator` z `validation/ajv-provider.js` i konstruuje ją jako fallback w konstruktorze (`options?.jsonSchemaValidator ?? new AjvJsonSchemaValidator()`), więc bez drugiego kroku ta referencja zostaje osiągalna dla esbuild i `ajv` (z jego kompilatorem schematów przez `new Function`) i tak ląduje w bundlu, mierzone empirycznie. Drugi krok: `esbuild.js`'s `ajvProviderShimPlugin()` przechwytuje import `validation/ajv-provider.js` **tylko gdy importer leży wewnątrz `node_modules/@modelcontextprotocol/sdk`** i podmienia go na `esbuild.cfworkerValidatorShim.mjs` (plik obok `esbuild.js`), który reeksportuje `CfWorkerJsonSchemaValidator` pod tą samą nazwą `AjvJsonSchemaValidator` - SDK dalej importuje i konstruuje ją bez zmian w swoim kodzie, tyle że to teraz de facto `CfWorkerJsonSchemaValidator`. Efekt mierzony: `grep -c "new Function" dist/main.js` = 0, `grep -o 'ajv-formats\|AjvJsonSchemaValidator\|require("ajv")' dist/main.js` = puste, bundle mniejszy o ok. 121 KB (`ajv`+`ajv-formats` cięższe niż `@cfworker/json-schema`) mimo doszycia nowej zależności. Wpis `ajv` w `dependencies`/`overrides` w `package.json` ZOSTAJE - dalej pin dedupu wersji tree-wide (inne pakiety, np. narzędzia lintu, dalej ciągną własny `ajv`), nie import (`core/dead_code_zasieg.test.ts`).
  - ⚠️ **Alias zależy od WEWNĘTRZNEJ ścieżki pliku SDK, nie części jego publicznego kontraktu** (`package.json#exports`). Podbicie `@modelcontextprotocol/sdk` (nawet patch) może po cichu przenieść/przemianować `validation/ajv-provider.js`, wyłączając alias BEZ ŻADNEGO błędu builda - regex po prostu nic by nie złapał, `ajv`/`new Function` wróciłyby do bundla po cichu. **Dlatego jest strażnik**: `assertNoAjvNewFunction()` w `esbuild.js`, wołany na końcu `finishBuildPlugin`'s `onEnd` (PRZED `copyStaticArtifacts`/`deployToVaults` - w tej samej funkcji, więc rzucony wyjątek blokuje kopiowanie i deploy tego builda), liczy dosłowne `new Function` w gotowym `dist/main.js` i wywala build (esbuild zamienia rzucony wyjątek w błąd builda, `ctx.rebuild()` w `main()` odrzuca obietnicę), gdy jest ich więcej niż 0 - komunikat wskazuje alias jako pierwszego podejrzanego. Działa też przy `DESTINATION_VAULTS=""` (CI). Test strukturalny źródła: `build_kontrakt.test.ts` (root).
  - ⚠️ **Różnice semantyczne Ajv vs `@cfworker/json-schema`** (nieoceniane empirycznie na realnym serwerze MCP - patrz `modules/tools/ExternalMcpManager.test.ts` dla testu kontraktowego z fake serwerem): Ajv w tej konfiguracji (`strict:false`, `validateSchema:false`, `ajv-formats`) NIE waliduje samego schematu i akceptuje słowa kluczowe spoza specyfikacji; `@cfworker/json-schema` nie ma odpowiednika `validateSchema:false`. Draft: Ajv idzie za deklaracją schematu/config; `CfWorkerJsonSchemaValidator` bez argumentu konstruktora domyślnie zakłada `2020-12` - serwer MCP deklarujący starszy draft (`4`/`7`) może wymagać jawnego `new CfWorkerJsonSchemaValidator({ draft: '7' })` zamiast bezargumentowego wywołania użytego dziś. Oba wspierają `format: 'uri'` i podstawowe formaty JSON Schema (test kontraktowy niżej to pokrywa); zakres pełnej listy formatów `ajv-formats` vs `@cfworker/json-schema` nie był punkt po punkcie porównany. `$ref` do zewnętrznych/rekurencyjnych schematów - nieoceniane (brak w tym repo realnego serwera MCP z `outputSchema` używającym `$ref`).

Bramka `.pkm-assistant/**` + No-Go + `sanitizePath` w prymitywach vaultowych działa niezależnie od tego wszystkiego.

---

## Zależności

**Importuje z:**
- `core` (AccessGuard, SensitiveDataGuard, sanitizePath, isProtectedPath, Logger, i18n)
- `modules/memory/` (memorySearchHelper potrzebuje EmbeddingHelper; RetrievalEngine)
- `modules/sub-agents/` (DelegateTool wywołuje SubAgentRunner)
- `modules/skills/` (indeks skilli w prompcie; skille czytane przez `read`)

**Importowany przez:**
- `src/main.ts` (rejestracja built-in tools)
- `SubAgentRunner` (filter tools per sub-agent)
- `ChatView` (gdy agent woła tool)
- Większość widoków (UI dostępu do tooli przez `ToolRegistry.get()`)

---

## Kluczowe decyzje

- **Built-in vs external MCP servers** - built-in kompilowane w bundlu; zewnętrzne przez `ExternalMcpManager` (prawdziwy protokół MCP, stdio/HTTP). Identyczny shape rejestracji w `ToolRegistry` (`{name, description, inputSchema, serverName, source, execute}`).
- **Trusted runtime context** - built-in factory tools registered without `source` get `source:'built-in'` only when their exact name exists in `BUILTIN_TOOL_MAP`; explicit `source:'user'` wins even for a spoofed built-in name, and unknown tools remain untrusted. `MCPClient` supplies authorization and result-budget context only to those built-in entries.
- **Zero sandboxa custom-JS.** `new Function()` + shadowed globals jako granica bezpieczeństwa nigdy nie był szczelny (prototype-chain escape) - zastąpiony prawdziwym klientem MCP + kontraktem `source:'user'` → RED.
- **`sanitizePath` w każdym prymitywie vaultowym**, który dotyka path - blokuje `../`, URL-decoded traversal, null bytes, zero-width unicode.
- **`SensitiveDataGuard`** - maskuje API keys w logach + w wynikach (gdyby narzędzie zwróciło je przez błąd).
- **Jedno narzędzie `search`** zastępuje osobne narzędzia retrieval per typ zapytania (keyword/semantic/filter/links/glob) - kontrakt `{query?, scope?('vault'|'memory'), where?{folder,glob,path,yaml,links_to,links_from}, mode?('auto'|'keyword'|'semantic'|'text'), limit?}`, silnik `RetrievalEngine.runSearch()` (modules/memory), hybryda keyword+semantic przez RRF. **Domyślny zakres (brak `scope`) to PAMIĘĆ wołającego agenta, nie vault** - notatki usera wymagają jawnego `scope:"vault"`. Szczegóły reguły i wyjątków (sub-agent, pamięć wyłączona/nieistniejąca) - gotcha "Domyślny zakres `search`" niżej.
- **`mode:"text"`** jest odrębnym, jawnym skanem literalnym tylko dla `scope:"vault"`, z exact `where.path` albo parą `where.folder` + `where.glob`. Czyta wyłącznie `.js`, `.json`, `.md`, autoryzuje każdy kanoniczny plik przez zaufany runtime callback przed treścią i raportuje `complete`/`partial`/`aborted` oraz liczniki `scan`. Pliki i foldery niewidoczne dla wołającego nie wchodzą do żadnego licznika, powodu ani limitu 2000 (ich liczba idzie tylko do logu debug); Do folderu No-Go skan nie wchodzi wcale (`context.mayContainReadable`, reguła `AccessGuard.isNoGoFor`). Folder spoza whitelisty/zakresu jest listowany tylko, gdy któryś wpis może sięgać pod niego (przy wpisie z `**` każdy), nie jest zgłaszany i ma osobny limit 2000 przejść (`folder_limit`). Po otrzymaniu listy od adaptera dotyka i sortuje najwyżej pozostałe wpisy z limitu 2000; sprawdza Stop podczas ich pobierania i przetwarzania. Gdy lista ma pominięte wpisy, raportuje `candidate_limit` i `partial`; sortowanie dotyczy wybranego podzbioru. Stop zachowuje status `aborted` nawet gdy dopasowanie do budżetu JSON usuwa wcześniejsze trafienia. Listing i pojedynczy odczyt adaptera mogą nadal zwrócić pełne dane; limity dotyczą przetwarzania i wyniku, nie twardego I/O.
- **Prymitywy plikowe bez prefiksów, ze scope w parametrze** (wzór `search`): `read`/`list` mają `scope: 'vault'|'memory'`; `write`/`delete`/`create_folder` są vault-only. API-first: `read` → `getAbstractFileByPath`+`cachedRead`, `list` → `TFolder.children`/`getFiles`, `write` → `vault.process`/`vault.create` (fallback `modify` dla hostów bez `Vault.process`), `delete` → `fileManager.trashFile` (domyślnie, według ustawienia Obsidiana „Usunięte pliki”: kosz systemowy, `.trash` albo trwale) / `vault.delete` (`trash:false`, wymuszone trwałe). Wytyczna Obsidiana zabrania `Vault.trash()`; `git grep "vault\.trash("` w kodzie poza testami ma zwracać pusto. `.pkm-assistant/` (pamięć, dotfoldery) zostaje na adapterze - Vault API tego nie widzi.
- **Skille bez własnych narzędzi.** Odkrywalność = indeks w system promptcie (nazwa + opis + ścieżka), pełny przepis SKILL.md czytany przez `read` (wyjątek izolacji `allowSkillsRead` w `vault_path_validator`, TYLKO odczyt - zapis/kasowanie/create_folder dalej blokowane).
- **Model kontroli = autonomia, nie tryby pracy.** `MCPClient.executeToolCall` przyjmuje `opts.autonomy` (`yolo`/`edge`/`all`), który decyduje TYLKO o pytaniach (approval modal, diff). `yolo` = zero pytań, ale **NIE omija** No-Go / protected paths / whitelisty / uprawnień agenta - te są sprawdzane wcześniej, w `checkPermission`, przed bramką approvalu.

---

## Gotchas

### Cykl życia i przerwanie

- ⚠️ **Fallback modelu delegacji musi tworzyć osobną instancję na każdy bieg.** Gdy slot researchera jest pusty, `DelegateTool` rozwiązuje model `main` z pominięciem cache. Nie używa `env.chatModel`: równoległy `stream()` wyparłby cudzą turę, a Stop lub timeout suba zatrzymałby aktualny strumień czatu albo innego suba. `_gatePriority = 0` dotyczy tylko instancji suba. Strażnik: `DelegateTool.test.ts` (fallback researchera, dwa zadania i czat).
- ⚠️ **Bieg delegacji ma DWÓCH właścicieli - rejestr i moduł.** Uchwyt trafia do `SubTaskRegistry` już na początku `_withAdmission`, przed oczekiwaniem i przygotowaniem modelu; `onTaskCreated` podpina go ponownie do bytu runnera. Dla zgodnościowych ścieżek bez schedulera `DelegateTool` trzyma WŁASNY zbiór żywych kontrolek abortu i wystawia `stopAllDelegations(reason)`. `onunload` woła najpierw `subTaskRegistry.stopAll()`, potem to - inaczej bieg złapany w tym oknie startowałby pętlę już po wyładowaniu pluginu. Każda ścieżka delegacji musi zdjąć swoją kontrolkę w `finally`.
- ⚠️ **`stopAllDelegations` ma DRUGĄ, wcześniejszą bramkę dla zadań jeszcze w kolejce.** Zadania oczekujące w schedulerze mają już kontrolki abortu; legacy fallback bez schedulera może nadal trzymać nieuruchomione thunki. Dlatego moduł trzyma osobną flagę „wyładowany", podnoszoną PRZED pętlą po kontrolkach; pula wykonawcza sprawdza tę flagę przed startem KAŻDEGO kolejnego zadania i odmawia bez budowy modelu i bez odczytu promptu z dysku. Flaga raz podniesiona zostaje do końca życia pluginu.
- ⚠️ **Budzik `ask_user` ma DWÓCH właścicieli - `finally` i cykl życia pluginu.** `clearTimeout` w `finally` zdejmuje go po rozstrzygnięciu wyścigu, ale w oknie oczekiwania (user jeszcze nie odpowiedział) obietnica nigdy się nie rozstrzyga - przy wyładowaniu budzik tykałby dalej na martwym pluginie. Uchwyt idzie więc dodatkowo przez rejestrację interwału pluginu (opcjonalna - host bez tej metody, np. testy, działa jak dotąd).

### Widoczność i egzekucja narzędzi

- ⚠️ **Tożsamość agenta w `executeToolCall` jest FAIL-CLOSED, nigdy nie podmienia się cicho.** Nazwa PODANA wołaniem (`invocationAgentName` niepusty), której `getAgent` nie rozwiąże (agent usunięty w trakcie tury, stara sesja po zmianie nazwy), kończy się odmową (`perm.agent_missing`) - NIGDY przejściem na aktywnego agenta, bo to byłoby wykonanie akcji pod cudzą tożsamością. `getActiveAgent()` jest dozwolony wyłącznie w gałęzi „brak nazwy" (żaden właściciel tury nie został zadeklarowany). Brak jakiegokolwiek agenta na końcu (`perm.no_agent`) odmawia PRZED `checkPermission`, dla wszystkich narzędzi łącznie z pamięcią - `permResult` nie ma prawa zostać na domyślnym `{allowed:true}` bez oceny. Okna zgody (approval + diff) podpisują się `agent.name` (obiekt, na którym policzono bramki), nie surową nazwą z wywołania.
  Ta sama reguła obowiązuje w narzędziach, które szukają agenta same: `delegate`, `add_text_to_image` i model streszczający w `web_read`
  z podaną, a nieznaną nazwą nie sięgają po aktywnego.
- ⚠️ **`ToolRegistry.filterByAgent(agent)` to JEDNA oś: wszystkie built-in ON minus `agent.disabled_tools[]`** (negatywna lista). Narzędzia zewnętrznych serwerów MCP dodatkowo bramkowane pozytywną listą `mcp_servers`. Sub-agent = przecięcie z narzędziami rodzica.
- ⚠️ **WIDOCZNOŚĆ i EGZEKUCJA to JEDNA funkcja - `ToolRegistry.checkToolAxis(agent, toolName)`.** `filterByAgent` to jej przelot po rejestrze (co model dostaje w definicjach narzędzi), a `MCPClient.executeToolCall` woła ją jako BRAMKĘ, zanim pobierze narzędzie z rejestru i zanim ruszy `checkPermission` - bez tego model, który zna nazwę wyłączonego narzędzia (stara sesja, cudzy transkrypt), mógłby je wywołać bez oporu. **Nie dokładaj drugiego miejsca liczenia tej reguły** - dwie kopie rozjadą się przy pierwszej zmianie. Trzy konsekwencje: (1) sprawdzenie idzie na nazwie KANONICZNEJ, czyli po `resolveToolAlias` - stara nazwa nie może być obejściem wyłączenia; (2) odmowa jest fail-closed i **nie pyta usera** - to nie ryzyko do zaakceptowania, tylko narzędzie, którego user agentowi nie dał; (3) dla serwerów zewnętrznych brak listy `mcp_servers` = brak opt-inu = odmowa. Sub-agenci chodzą pod tożsamością rodzica, więc dostają tę bramkę za darmo; ich własna whitelista (przecięcie rodzic∩sub) odbija wywołanie jeszcze wcześniej. Wyjątek F3 dla odpowiedzi na otwarte pytanie własnego dziecka jest opisany na początku pliku; nie zmienia reguły dostępności całego narzędzia.
- ⚠️ **Zewnętrzne serwery MCP = kod, który uruchamiasz u siebie.** stdio spawnuje proces z Twoimi prawami, http wysyła dane rozmów do zdalnej usługi. Żaden sandbox ich nie ogranicza. Instaluj tylko z zaufanych źródeł; `source:'user'` → RED wymusza pierwszy approval.
- ⚠️ **Oś narzędziowa mierzy nazwę WYWOŁANEGO narzędzia, więc skutek trzeba bramkować tam, gdzie się dzieje.** `agent_delegate` (grupa `delegation`) i `kom_send` (grupa `komunikator`) robią to samo - zostawiają tekst modelu w cudzej skrzynce - więc agent z włączoną delegacją i wyłączoną pocztą mógł by inaczej ominąć wyłączenie. Bramka poczty jest w chokepoincie: `sendAgentMail` jako pierwszy warunek pyta `checkToolAxis(agent, 'kom_send')`, niezależnie skąd przyszło wywołanie. Druga połowa: akcja `agent_delegate` mapuje się na `agent.message`, nie na `delegate` - przełącznik zgody ma odpowiadać SKUTKOWI, nie nazwie narzędzia.
- ⚠️ **`DORMANT_TOOLS` (`ToolRegistry.ts`, dziś: `{agent_delegate}`) odcina narzędzie WYŁĄCZNIE
  w `filterByAgent` (widoczność), świadomie NIE w `checkToolAxis` (egzekucja).** Uśpienie
  narzędzia (2.3.0, spec E "Czat bez ścian" - delegacja do INNEGO AGENTA "stara i niepotrzebna"
  do inicjatywy 2.4+) jest decyzją PRODUKTOWĄ "nie oferujemy w menu", nie decyzją bezpieczeństwa
  "agent nie ma prawa" - żaden profil (nowy ani stary, z narzędziem jawnie włączonym we własnej
  liście) nie dostaje go w definicjach narzędzi wysyłanych modelowi, ale wywołanie PO DOKŁADNEJ
  NAZWIE przez `MCPClient.executeToolCall` (stara sesja, kod, który zna nazwę) zostaje możliwe
  bez zmian - to odstępstwo od reguły "WIDOCZNOŚĆ i EGZEKUCJA to JEDNA funkcja" (obok odpowiedzi F3)
  wyżej, bo `AgentDelegateTool.test.ts` integracyjnie testuje TĘ ścieżkę (zgoda usera, dzielony
  przełącznik z `kom_send`, maska sekretów w błędzie) i ma zostać zielone. `BUILTIN_TOOL_MAP`/
  manifest `delegation.manifest.js`/`toolAxis.ts`'s `BUILTIN_TOOL_GROUPS` dalej niosą
  `agent_delegate` bez zmian - tylko `filterByAgent` (czyli to, co realnie trafia do modelu w
  definicjach narzędzi, patrz `chat_streaming.ts`'s `mcpAllowed`/`AgentManager.ts`'s
  `availableToolNames`) mówi "nie". `delegate` (sub-agenci) nie jest w tym zbiorze - zero zmian.
  Dopisujesz drugie uśpione narzędzie, które MA też blokować egzekucję? To już inny przypadek -
  ten sam `Set` idzie wtedy też do `checkToolAxis`, ale sprawdź najpierw, czy coś (testy,
  transkrypty) nie zależy od tego, że stare wywołanie po nazwie dalej działa.

### Ścieżki plików i cele operacji

- ⚠️ **Bramka i zlew oglądają JEDEN ciąg.** `MCPClient._extractToolContext` kanonizuje ścieżkę vaultową i **podmienia ją w argumentach**, zanim `checkPermission` cokolwiek oceni. Ścieżka nie do uratowania = odmowa bez pytania usera i bez `execute`. **Nie dokładaj własnej normalizacji ścieżek w narzędziach** - `validateVaultPath` w `execute` ma być idempotentnym powtórzeniem, nie drugą, inną interpretacją.
- ⚠️ **Narzędzie dotykające pliku MUSI podać bramce cel.** `PermissionSystem` odmawia fail-closed, gdy akcja wymagająca celu (write/create/create_folder/delete, artifact create/update/read, image generate) przyjdzie z pustym `targetPath` - pusty cel przeskakiwałby No-Go, pliki chronione, whitelistę i zakres suba. Narzędzie bez wprost podanego pola `path` liczy cel w `contextExtractor` (wzór: `artifact_*` → ścieżka instancji; `generate_image` → folder zapisu z ustawień; `add_text_to_image` → `output_path`). **Prompt/zapytanie NIE jest celem** - takie rzeczy jadą do `approvalContext`, inaczej strażnik ocenia tekst pisany przez model.
- ⚠️ **`add_text_to_image` dotyka DWÓCH ścieżek - obie muszą być fail-closed.** CEL ZAPISU idzie przez bramkę `MCPClienta` (`output_path`), a OBRAZ ŹRÓDŁOWY przez pełny `PermissionSystem.checkPermission(agent, 'vault.read', ...)` WEWNĄTRZ narzędzia, przed odczytem. Sama walidacja składni ścieżki nie wystarcza - nie zna No-Go, whitelisty ani zakresu suba. **Narzędzie, które CZYTA jeden plik i PISZE drugi, musi oddać bramce oba** - inaczej `{path:'Prywatne/skan.png', output_path:'Publiczne/kopia.png'}` przepisuje cudzy plik tam, gdzie agent sięga. Tożsamość i zakres brane są z ZAUFANYCH znaczników wstrzykiwanych przez `MCPClient`, tą samą drogą co gdzie indziej - dwie bramki muszą oceniać tę samą tożsamość. Brak agenta albo brak systemu uprawnień = odmowa, nigdy cichy odczyt. Okno zgody pokazuje też ŹRÓDŁO, nie tylko cel.
- ⚠️ **Adresat poczty ma JEDEN kanon, liczony przed bramką.** `kom_send` toleruje kilka nazw tego samego pola (`to`/`to_agent`/`agent`/`target`) - jeśli klient je interpretuje osobno od narzędzia, dwie strony mogą się rozjechać (np. modal pokazuje literał pola zamiast realnego adresata, a reguła „Zawsze zezwalaj" zapisuje się pod złym kluczem - auto-zgoda na dowolnego adresata). Kanon liczy jedna funkcja w `KomunikatorTools.ts` i wołają ją OBIE strony: kontekst bramki (cel, opis w modalu, klucz reguły zgody) oraz `execute` (to, co realnie leci do skrzynki). Kanonem jest nazwa z rejestru agentów; nierozpoznany adresat zostaje dosłowny - cel od wołacza nigdy nie ma prawa zamienić się w wieloznacznik.

### Dziedziczenie kontekstu przy delegacji

- P1 drzewa: `ExecuteToolCallOptions.subRunContext` niesie zaufane `{runId, level, origin}` z runnera. MCP nadpisuje `_invocationSubRunContext`, głębokość i adres rozmowy danymi runtime; bez kontekstu usuwa modelowy znacznik. Fallback runnera stosuje tę samą regułę. `delegate` waliduje rodzica **wyłącznie przy obecnym kontekście** - samo starsze `_invocationDelegationDepth` nie wymaga rodzica w rejestrze, więc ścieżka prowadzącego zostaje zgodna.
- Rodzic musi nadal pracować, mieć zgodny poziom i pełnego właściciela sesji; łańcuch przodków sprawdza publiczne `SubTaskRegistry.getDelegationAncestors`. Nazwa rozwiązanej konfiguracji (także alias/fuzzy, worker z szablonu i zamrożona konfiguracja kontynuacji) nie może należeć do rodzica ani przodka. Kontrola powtarza się przed startem zadania z kolejki. `parentId` wskazuje bieg, nigdy `threadId`; `level` i relacja są zapisane już w rezerwacji. `sub_agent.task` przekazuje kontekst bieżącego wołającego, a kontynuacja nie dziedziczy starej relacji. Testy: `DelegateTool.tree.test.ts`; domyślna głębokość pozostaje 1, tryb wnuków zmienia P5 poniżej.

- ⚠️ **Dziecko delegacji dostaje PRZECIĘCIE, nie własny config.** `MCPClient` wstrzykuje do argumentów zaufane znaczniki: zakres folderów wołającego, jego whitelistę narzędzi, głębokość delegacji, tryb autonomii - podawane przez runtime, a POZA delegacją usuwane. `delegate` liczy z nich przecięcie z configiem odpalanego suba: zakres jako część wspólna (rozłączne = odmowa), narzędzia jako iloczyn whitelisty rodzica i suba. Bez tego wnuk delegacji startowałby z zakresem policzonym wyłącznie z własnego (pustego) configu, czyli z pełnym zasięgiem agenta głównego. **Dokładasz cokolwiek, co dziecko dziedziczy - przekaż to znacznikiem, nie odczytem globalnego stanu pluginu.**
- ⚠️ **`_invocationAutonomy` to zamrożony tryb pytań TURY.** `MCPClient` wstrzykuje do args znormalizowaną autonomię przy każdym wywołaniu; `delegate` ją czyta i zamraża w biegu suba, bo bieg z czatu leci w tle i przeżywa przełączenie zakładki. Nie czytaj globalnego stanu autonomii pluginu w kodzie, który wykonuje się po zakończeniu tury - może już mówić o innej turze.
- ⚠️ **`_invocationTurnKind` jest zaufanym rodzajem tury.** `MCPClient` ustawia go z opcji runtime `turnKind` (`user` albo `machine`), nadpisując argument modelu. Bez poprawnej opcji pole jest usuwane. Wspólny filtr `_invocation*` usuwa znacznik z podglądu zgody i argumentów przekazywanych do zewnętrznego serwera MCP.
- ⚠️ **`_invocationTurnStartedSeq` pochodzi wyłącznie z opcji runtime.** Argument modelu jest nadpisywany poprawnym znacznikiem startu tury albo usuwany, gdy opcja jest nieobecna lub niepoprawna.
- ⚠️ **Zaufane znaczniki `_invocation*` - bramka ogląda worek PO nadpisaniu, execute PRZED.** `contextExtractor` bierze tożsamość z kontekstu runtime'u, NIGDY z worka argumentów - worek może co najwyżej nieść tę samą wartość, więc nie ma czego z niego brać (inaczej model mógłby sam podać cudzą tożsamość i bramka policzyłaby cel dla jednej ścieżki, a zapis poszedłby pod drugą). `execute` MOŻE czytać `_invocation*` z argumentów, bo tam worek jest już nadpisany przez runtime. Cel policzony przez bramkę i ścieżka zapisu mają być tym samym ciągiem.

### Pamięć i skrzynka pocztowa

`memory_save` przyjmuje `ephemeral:true` do aktualizacji sekcji „Na teraz" w `brain.md` aktualnego agenta bez pól trwałej notatki. Trwała notatka wymaga `name`, `description`, `type` i `content`; wykonawca sprawdza te pola i zwraca błąd walidacji, gdy ich brakuje. W aktualizacji ulotnej `content`, `description` lub `fact` dodaje wpis, a `remove` go usuwa.

Podgląd zgody używa pełnej ścieżki pamięci rozwiązanego agenta, wyliczonej przez
`memorySaveTarget.ts`: `brain.md` dla ulotnego zapisu, plik w `brain/` dla trwałego.
Ulotność rozpoznaje także tekst `"true"`. Klient przekazuje cel jako zaufany znacznik,
usuwając wartość od modelu; wykonanie odmawia zapisu, jeśli cel zmienił się po zgodzie.

- **Liczby z `list`/`search` po vaultcie powstają po filtrze dostępu i przed cięciem.** `MCPClient` daje narzędziu `context.filterByAccess` (No-Go, whitelist, zakres suba); `list` nakłada go na pełny listing, `search` na kandydatów z `getMarkdownFiles` i trafienia semantyczne, zanim silnik utnie do `limit`. Wynik ucięty niesie `truncated: true`. Gdy `search` ma trafienia po znaczeniu, `total` to w `semantic` liczba pokazanych, a w `auto` liczba trafień słownych (nie mniej niż pokazane), a działający indeks bez widocznych trafień nie dostaje noty o braku semantyki. Klient ufa liczbie narzędzia tylko gdy filtr został użyty (albo wołający to admin bez zakresu), inaczej podaje długość przefiltrowanej listy, żeby suma nie zdradzała ukrytych plików. Wyjątek: listing adapterowy (skille, ukryte foldery admina) dalej kończy przejście na 100 wpisach i sygnalizuje to samym `truncated`.
- **Nazwa notatki w postaci ze spisu** (`brain/plik.md`): `read` ze `scope: memory` i `memory_delete` przyjmują ją obok gołego `plik.md`, bo tak wygląda wpis w spisie pamięci w prompcie. `read` zdejmuje przedrostek tylko przed pojedynczą nazwą (`brain/../x` dalej odpada w walidatorze). `memory_delete` dla tej postaci dopasowuje wyłącznie całą nazwę pliku, nie fragment.
- ⚠️ **Rozwiązywanie pamięci jest FAIL-CLOSED.** `memory_save`, `memory_delete` oraz `read`/`list`/`search` ze `scope: memory` biorą pamięć TOŻSAMOŚCI Z RUNTIME'U i nie mają zjazdu na „aktywnego agenta", gdy tożsamość jest znana - nietrafiona nazwa kończy się błędem `no_agent`, nie cudzym katalogiem pamięci. Fallback na aktywnego agenta zostaje TYLKO gdy żadnej tożsamości nie da się ustalić.
- ⚠️ **Domyślny zakres `search` (brak `scope`) to PAMIĘĆ wołającego agenta, nie vault.** Reguła (i test) żyje w JEDNEJ funkcji, `SearchTool.resolveSearchScope(args, plugin)`, wołanej z DWÓCH miejsc — `contextExtractor` (bramka `targetPath`) i `execute` (silnik) — żeby obie strony nigdy nie oceniły innego zakresu dla tego samego wywołania (ten sam wzorzec co reszta modułu: „bramka i zlew oglądają jeden ciąg"). Jawne `scope:"vault"`/`scope:"memory"` (`source:'explicit'`) zachowuje dzisiejsze bramki fail-closed bez zmian (`denied_memory`/`no_agent`); dopiero BRAK `scope` (albo nierozpoznana wartość, np. literówka `"Vault"`) przechodzi przez trzy zjazdy na `vault` (`source:'default_fallback'`), w tej kolejności:
  1. `reason:'sub_agent'` — wywołanie z wnętrza sub-agenta (`_invocationDelegationDepth > 0`, zaufany znacznik z `MCPClient.ts:709-713`/`SubAgentRunner.ts:751-752`). Sub nie ma własnej szuflady pamięci; rama suba (`modules/sub-agents/framePrompt.ts:36,47`) każe mu podać `scope="memory"` jawnie, gdy naprawdę chce pamięć rodzica.
  2. `reason:'memory_off'` — agent (dokładnie ta sama tożsamość i warunek co `denied_memory`) ma `permissions.memory === false`. Fallback na `vault` zamiast odmowy: domyślne wywołanie bez `scope` ma dalej coś znaleźć, nie zwrócić błąd.
  3. `reason:'no_memory'` — `resolveAgentMemory` nie znalazła pamięci (brak `agentManagera`/brak wpisu). Bez tego domyślne `search` kończyłoby się `no_agent`.
  Dopiero gdy żaden z trzech nie zadziała → `{scope:'memory', source:'default'}`. Wynik dostaje wtedy DODATKOWE pole `scope_hint` (`t('mcp.search.scope_hint_default_memory')`) — mówi modelowi wprost, że przeszukał TYLKO pamięć i że pusty wynik nie znaczy „notatki nie ma w vaultcie". `scope_hint` NIE pojawia się dla jawnego `scope` (obu wartości) ani dla żadnego z trzech fallbacków — wynik zostaje bajtowo identyczny jak dziś. `RetrievalEngine.runSearch()` (`modules/memory/`) ma WŁASNY, inny default (niskopoziomowy zapas gdyby ktoś go wywołał bez `scope` z pominięciem tego narzędzia) - `SearchTool` podaje mu `scope` zawsze jawnie, więc jego default nigdy nie jest w praktyce brany. Z tego samego powodu aliasy wsteczne `vault_*` w `toolAliases.ts` niosą `scope:'vault'` JAWNIE: stara nazwa obiecuje vault, a alias bez `scope` po cichu przeszukiwałby pamięć. Dokładasz nowy alias na `search` → wpisz mu `scope`.
- ⚠️ **„Zmiana zatwierdzona" ≠ „indeks pamięci odświeżony".** Przebudowa indeksu pamięci po zapisie/kasacji notatki siedzi w WŁASNYM bloku obsługi błędów, osobno od samego zapisu (który jest już nieodwracalny). Jej pad NIE zamienia udanej operacji w porażkę - zwrotka zostaje sukcesem i dostaje dodatkowe pole `index_stale` + ostrzeżenie, plus wpis do logu. Powód: przebudowa indeksu jest fail-closed i RZUCA przy niepewnym odczycie, a gdyby siedziała w tym samym bloku co zapis, jej wyjątek zamieniałby udaną zmianę w zgłoszoną porażkę - model próbowałby ponowić operację i odbijał się o „już istnieje"/„nie znaleziono".
- ⚠️ **`TodoFileStore` pisze przez KOLEJKĘ per ścieżka.** Pętla agenta puszcza wywołania narzędzi jednej tury równolegle, więc dwa `todo` w tej samej turze bez kolejki kasowałyby sobie nawzajem zmiany. Klucz kolejki to dokładnie ten string ścieżki, który leci do adaptera. Nie wołaj operacji zapisu z wnętrza już zakolejkowanej operacji (zakleszczenie); odczyt jest świadomie POZA kolejką.
- ⚠️ **`TodoFileStore.patch` czyta przez bezpieczny „odczytaj jeśli istnieje", nie przez osobne `exists()+read()`.** Na niektórych backendach synchronizacji `exists()` potrafi zwrócić fałsz dla pliku, który realnie istnieje - dwuetapowe sprawdzenie traktowałoby wtedy istniejącą listę zadań jako świeżą i nadpisywałoby ją pustym szkieletem, kasując resztę zadań agenta. Bezpieczny odczyt czyta NAJPIERW, więc `exists()` nie ma szans skłamać; stan sprzeczny jest fail-closed (plik nie jest dotykany, narzędzie zwraca błąd modelowi).
- ⚠️ **`kom_send` ma dwa niezależne sufity: PARA nadawca-adresat i sam NADAWCA.** Wyczerpanie limitu pary daje inny komunikat niż wyczerpanie całej puli nadawcy (druga wersja świadomie bez rady „napisz do kogoś innego" - user i tak nie ma dokąd pisać więcej). Produkcyjna droga rezerwuje i zwalnia limit atomowo, żeby równoległe wywołania z jednej tury nie ominęły bramki.
- ⚠️ **`ExternalMcpManager` nasłuchuje śmierci serwera** (zamknięcie/błąd transportu), a nie tylko własnych akcji `close()`. Bez tego po padzie procesu stdio status dalej pokazywałby „połączony", a martwe narzędzia szłyby modelowi w definicjach. Zamknięcie ZAMIERZONE (`close(id)`) zdejmuje wpis z rejestru POŁĄCZEŃ jako pierwsze, więc nasłuch, który zaraz i tak dostanie sygnał zamknięcia, nie przemalowuje stanu z powrotem na błąd.
- ⚠️ **Zamykanie wszystkich zewnętrznych serwerów przy wyładowaniu pluginu nie czeka sekwencyjnie na każdy z osobna** - równoległe zamykanie z sufitem czasu per serwer, bo Obsidian nie czeka na `onunload`. Po przekroczeniu sufitu porzucamy obietnicę zamknięcia z logiem zamiast wisieć. Flaga „wyładowany" bramkuje też autostart i nowe połączenia w tym oknie.

### Wynik narzędzia i błędy

- ⚠️ **`delete` nie zna wyniku `trashFile`, więc nie obiecuje kosza (od 2.5.1; w 2.5.0 `trashedToSystem: true` przy każdym `trash:true`, także gdy plik szedł do `.trash` albo znikał).** Plik z indeksu: `trash:true` → `app.fileManager.trashFile(file)`, wynik `{success, path, disposition:'obsidian_setting', note}` (`note` mówi modelowi, żeby nie obiecywał odzyskania); `trash:false` → `vault.delete`, `disposition:'permanent'`. Ścieżka adaptera (ukryte pliki, admin) zostaje: `trashedToSystem` jest tam prawdziwy (z `adapter.trashSystem`, zapas `trashLocal`), plus `disposition` `system_trash`/`local_trash`/`permanent`. Obsidian 1.14 zwraca z `trashFile` `Promise<void>`, od 1.16 `Promise<boolean>`: typy w `DeleteTool` i `ArtifactStore` mają `Promise<unknown>`. Odczyt ustawienia (`vault.getConfig('trashOption')`) świadomie pominięty: to nieudokumentowane API. Testy: `DeleteTool.test.ts`.

- ⚠️ **Porażka narzędzia ma JEDEN kształt, ustawiany w JEDNYM miejscu.** Na wyjściu egzekucji narzędzia dopisywana jest flaga błędu każdemu wynikowi, który reguła klasyfikacji uzna za porażkę - bez kasowania pozostałych pól wyniku. Regułę „co jest porażką" czyta czat (status chipa, link do zapisanego pliku, odtwarzanie historii) i runner subów. **Nie licz statusu drugi raz po swojemu w narzędziu.** W narzędziach dalej wolno zwracać jawny obiekt błędu; PUSTY wynik to sukces z pustymi danymi, NIGDY porażka.
- ⚠️ **`ask_user` bez interfejsu w danej zakładce ODMAWIA, nigdy nie zmyśla odpowiedzi.** Gdy tura leci w zakładce w tle (bez aktywnego UI pytania), narzędzie zwraca błąd z instrukcją „nie zgaduj" zamiast fabrykować zgodę użytkownika z pierwszej opcji. To samo dotyczy timeoutu oczekiwania (kilka minut bez odpowiedzi usera) - timeout też zwraca błąd, nie sfabrykowaną odpowiedź. **Nie przywracaj auto-odpowiedzi w żadnej z tych gałęzi** - nic w UI nie odróżnia sfabrykowanej zgody od prawdziwej odpowiedzi człowieka.
- ⚠️ **`delegate` w trybie wielozadaniowym w tle rozróżnia zadania przyjęte, zakolejkowane i odrzucone.** Zadania odbite od razu (pusty task, nietrafiony aspekt) nie wchodzą do rejestru biegów, więc powiadomienie o nich nigdy nie przyjdzie - liczone są osobno, PRZED pulą wykonawczą, i oddawane modelowi w osobnym polu wyniku. Sama paczka samych odrzuceń to porażka całego wywołania.
- ⚠️ **Odmowa `delegate` zachowuje wybór suba.** Każda odmowa zawiera `selection`; odmowa całej paczki zawiera także `results` z wyborem `selection` każdego zadania.
- ⚠️ **Zapis ustawień serwerów MCP ma własny meldunek, a kill-switch nie czeka na zapis.** Kolejność: zmiana w pamięci → zamknięcie połączenia (przy wyłączaniu, NIEZALEŻNIE od wyniku zapisu) → zapis na dysk; pad zapisu cofa zmianę w pamięci, pokazuje komunikat i przerysowuje UI ze stanu faktycznego. Bez tego nieudany zapis mógłby zostawić UI pokazujące „wyłączony" nad serwerem, który dalej dostarcza narzędzia.
- ⚠️ **Pamięć odmów approvalu w kliencie WYGASA.** Odmowa całego narzędzia (bez konkretnej ścieżki - np. external MCP, `delegate`) jest zapamiętywana, żeby nie pytać drugi raz od razu, ale wpis ma czas życia - klient żyje przez cały cykl pluginu, więc bez wygasania jedno kliknięcie „Odmów" odbijałoby każde następne wywołanie bez modala, w każdej zakładce, aż do restartu. Model dostaje przy odmowie instrukcję „nie ponawiaj", więc bez wygasania temat umierałby na stałe. Przed upływem TTL pamięć agenta zdejmuje czat (`clearDenials(agent)`), gdy agent przyjmie nową wiadomość CZŁOWIEKA (wysyłka lub wiadomość z kolejki wpleciona w trwającą turę); tury maszynowe tego nie robią. Odmowy subagentów leżą pod nazwą agenta prowadzącego, więc schodzą razem z jego własnymi.
- ⚠️ **Błąd wyjątku, który wraca do modelu, zawsze idzie przez tę samą maskę sekretów** (`maskSensitiveData`) - niezamaskowany komunikat streamu potrafi nieść całe surowe zdarzenie razem z nagłówkiem autoryzacji, a błąd I/O adaptera pełną ścieżkę systemową. **Każdy nowy `catch`, którego treść wraca do modelu, ma iść tą samą maską - nie pisz drugiej.**
- ⚠️ **Import serwerów z Claude Desktop ma TĘ SAMĄ walidację id co ręczne dodawanie serwera** - kolizję z nazwą wbudowaną i duplikat WEWNĄTRZ importowanej paczki (dwie różne nazwy, które po slugifikacji dają to samo id), nie tylko kolizję z istniejącymi ustawieniami. Druga warstwa kontroli siedzi też w miejscu zapisu do ustawień, więc nawet gdyby UI kiedyś przestał czytać poprawnie flagę kolizji, zapis i tak zostaje czysty.
- ⚠️ **Równoczesne łączenie z TYM SAMYM zewnętrznym serwerem jest serializowane.** Bez blokady per-serwer dwa równoczesne żądania połączenia (np. autostart plus klik „Połącz" w oknie wolnego handshake'u) mogłyby oba przejść test pustego stanu i wystawić dwa osobne procesy/klienty, z których jeden nigdy nie dostałby zamknięcia (proces-zombie do końca sesji). Drugie i kolejne żądanie w oknie trwającego łączenia dostaje TĘ SAMĄ obietnicę zamiast startować własną.

### i18n opisów (serwery + narzędzia)

- ⚠️ **Opis wbudowanego serwera (katalog Ustawienia → Serwery MCP) NIE mieszka w manifeście.** `BuiltinServerManifest` (`built-in-servers/index.ts`) świadomie nie ma pola `description` — hardkodowany literał w jednym języku pokazywał userowi zły język dla połowy serwerów (`core`/`vault`/`memory` tylko po angielsku, `artifacts`/`delegation`/`komunikator`/`multimodal` tylko po polsku, niezależnie od ustawienia UI). Tekst liczy `resolveServerDescription(name)`, eksportowana z `built-in-servers/index.ts`: switch po `name` z LITERALNYMI wywołaniami `t('mcp.server.<id>.desc')` (nie szablon `t('mcp.server.' + name + '.desc')` — `core/i18n/parity_repo.test.ts` skanuje tylko literalne wywołania i inaczej nie złapałby brakującego klucza). Wołacze: `ServerLoader.getServerCatalog()` i `ServerManager.connectServer()`.
- ⚠️ **Ten opis jest liczony PRZY KAŻDYM WYWOŁANIU, nie raz przy `loadAllServers()`.** Ustawienia → dropdown język → `setLocale()` → `owner.render()` wołają `getServerCatalog()` na nowo, więc zmiana języka w sesji działa bez restartu pluginu TYLKO jeśli nikt nie cache'uje przetłumaczonego tekstu w polu obiektu — cache'uj `name`, tłumacz przy odczycie.
- Definicje dla modelu liczą opisy i parametry przez `tm()` przy odczycie getterów fabryk.
- Schemat nie wystawia `memory_save.fact`, `add_text_to_image.image_path`, `web_search.lang`, `delegate.aspect_explicit` ani `delegate.timeout_ms` (także w `tasks[]`). Wykonanie nadal je przyjmuje.
- Odmowę diffa sygnalizuje `UserDeniedError`. Odczyt i delegacja używają kodów. Komunikaty dla modelu używają `tm()`, okna zgody, etykiety, ustawienia i tekst zapisywany w notatkach używają `t()`.
- Przy braku pliku w vaultcie `read` podpowiada tylko `search` lub `list` dostępne wywołującemu. Nota musi mieścić się w budżecie. Po pełnym pustym skanie `search` podpowiada rdzeń albo pominięcie filtra folderu; rdzeń, który to samo wywołanie już sprawdziło, dostaje zdanie `Nothing contains "X" or its stem "Y"...` (`mcp.search.empty_with_stem`), zamiast radzić ten sam rdzeń. Przy aktywnych filtrach (path, folder, glob, yaml, linki) zdanie mówi o filtrach i radzi szukać bez nich (`mcp.search.empty_filtered*`). Ucięty skan (`scan.truncated`) mówi wprost, że przeszukano część vaulta i warto zawęzić folderem (`mcp.search.empty_partial*`). Gdy folder istnieje i jest widoczny dla wołającego, `mcp.search.empty_folder_visible*` mówi wprost, gdzie szukać (`list` z tym folderem tylko gdy `context.hasTool('list')`), a dla nieistniejącego i ukrytego zostaje jedno ostrożne zdanie `(it may not exist)` bez zdradzania ukrytych folderów. `where.folder` bez rozróżniania wielkości liter trafia w rzeczywisty folder (`projekty` -> `Projekty`), jeśli agent go widzi. Rdzeń równy szukanemu słowu nie daje mylącego przykładu (`mcp.search.empty_word_no_stem`). Brak semantyki daje krótką informację o wyszukiwaniu po słowach.
- `list` na nieistniejącym lub ukrytym folderze (ten sam `mcp.list.not_found`) dopisuje `Call list without folder to see the top-level folders.`
- Po pustym wyniku `search` w `scope: "vault"` narzędzie ponawia raz rdzeniem najdłuższego słowa mającego co najmniej 4 litery (`retryStem` w `searchHints.ts`; krótkie słowa jak `jest` nie dają rdzenia) w TYM SAMYM przejściu: `RetrievalEngine` (parametr `stemQuery`) i `TextSearch` sprawdzają od razu frazę i rdzeń przy czytaniu każdego pliku, a wyniki rdzenia oddają tylko wtedy, gdy fraza nie dała nic. Nie ma zapamiętywania treści ani drugiego odczytu vaulta - każdy plik jest czytany raz, a pełna treść nie zostaje w żadnej strukturze (snapshot w silniku powstaje tylko dla trafień w top `limit` i trzyma tytuł i fragmenty; testy liczą odczyty i sprawdzają zwolnienie treści). Ponowienie jest pomijane dla admina, uciętego skanu, przerwania i gdy rdzeń równa się zapytaniu. Wynik niesie `note` z `mcp.search.stem_retry`, mówiąc wprost, że to wyniki dla rdzenia, nie dla całej frazy.
- Gdy `search` w `scope: "vault"` zwraca co najmniej jeden wynik, a wołający ma narzędzie `write` (`context.hasTool('write')`), wynik niesie w `note` dopisek `mcp.search.read_before_change`: fragmenty to tylko krótkie podglądy, przeczytaj notatkę przed zmianą. Dotyczy to też `mode: "text"` (dodaje `TextSearch.ts`); `scope: "memory"` go nie dostaje.
- ⚠️ **Placeholder ścieżki w presetach zewnętrznych serwerów jest NEUTRALNYM tokenem technicznym, nie słowem w żadnym języku ludzkim.** `PRESET_PATH_PLACEHOLDER` (`mcpServerPresets.ts`) to `'<PATH>'` — polskie `'<ŚCIEŻKA>'` wstrzykiwane w argumenty presetu Filesystem wychodziłoby tak samo pod angielskim UI. Hint (`settings.mcp_preset_hint_filesystem`, en+pl) ma wskazywać na TEN SAM token co stała.

### Nadpisanie po przeczytaniu (write replace)

- ⚠️ **`write` w trybie `replace` (także bez `mode`, bo to domyślny tryb) na ISTNIEJĄCYM,
  niepustym pliku wymaga pełnego odczytu wcześniej w tej samej rozmowie przez TEGO agenta
  (albo zapisu całej treści przez niego w tej rozmowie).** Bramka stoi w `MCPClient`
  (`_requireReadBeforeReplace`) po uprawnieniach, a PRZED kolejką zgody, pytaniem usera
  i `tool.execute` - odmowa nic nie zapisuje i nie otwiera modala (`mcp.write.read_before_replace`).
  Pamięć `ReadBeforeWriteMemory` (`readBeforeWrite.ts`) dziedziczy po `SessionWriteConsent`
  (czyści ją to samo `sessionWriteConsent.clearSession(path)`), żyje tylko w RAM, kluczuje
  sesją (`origin.sessionPath`; bez niej stabilnym zastępczym kluczem rozmowy `tabKey` albo
  agenta), agentem i biegiem pomocnika (`subRunContext.runId`), więc pomocnik ani równoległe
  biegi nie dziedziczą odczytów prowadzącego. Decyzja opiera się na migawce stanu odczytów
  zrobionej SYNCHRONICZNIE na wejściu `executeToolCall` (przed pierwszym `await`): równoległy
  `read` w tej samej turze nie uprawnia `replace`. `read` legacy i strony doliczają pokrycie
  zakresu w dowolnej kolejności i równolegle (komplet, gdy suma stron tej samej wersji
  pokrywa plik; ponowny odczyt pierwszej strony nie kasuje kompletu), a wersja treści
  porównuje się jak `source_version` (`sha256` z `readBeforeWrite.ts`) - zmiana pliku na
  dysku znów wymaga odczytu. Agent bez narzędzia `read` nie podlega tej ochronie ani w
  bramce wejściowej, ani w powtórnej kontroli wersji z `readBeforeWrite` (zostaje mu
  ochrona okna zgody). Własne `append`/`prepend`/`patch` po pełnym odczycie nie unieważniają wiedzy
  agenta (nowa wersja treści po zmianie); udane `delete` i `move` unieważniają wiedzę o starej
  ścieżce (a `move` przenosi ją na nową, jeśli treść zgadza się z odczytem), zaś brak pliku
  w chwili polecenia oznacza nowy plik; `create`, nowy i pusty plik oraz `tool.execute`
  wołane wprost przez kod pluginu zostają bez zmian. Przy pytaniu o zgodę (krok 6 i diff 6b)
  dla `replace`/`create`/`patch` klient zapamiętuje stan pliku z chwili pytania (nie ma / pusty /
  wersja) dla KAŻDEGO agenta (również bez `read`) i tuż przed zapisem porównuje go z aktualnym
  stanem na dysku (a dla agenta z `read` w `replace` także ze stanem z bramki wejściowej):
  zmiana w międzyczasie nic nie zapisuje i zwraca `mcp.write.changed_before_write`. `patch` przepuszcza
  dodatkowo własne zapisy tego agenta z tej rozmowy (`OwnWriteTrail`: z jakiego stanu do jakiego prowadził
  każdy zapis), żeby kilka zatwierdzonych poprawek jednej notatki w turze zapisało się w całości; cudza
  zmiana nadal odmawia. Sprawdzenie i zapis idą po kolei per ścieżka (`_acquireWriteTurn`), już po zgodach. Pamięć odczytów ma znacznik epoki sesji: spóźniony zapis po
  `clearSession`/`clear` nie odtwarza wpisu, a `clearRun` (wołane przez `DelegateTool` na końcu
  biegu pomocnika) usuwa odczyty tego biegu. Na rozmowę trzyma maksymalnie
  `MAX_READ_PATHS_PER_SESSION` (1000) ścieżek i wyrzuca najstarsze. W kopii roboczej pomocnika
  (overlay) bramka czyta treść z hosta tej kopii, więc działa tak samo; testy:
  `readBeforeWrite.test.ts`, `subToolExecution.test.ts` („helper draft copies require...”).

### WriteTool: lost update na patch/append/prepend

- `mode` jest normalizowany przed ochroną i zapisem (`normalizeWriteMode` w `readBeforeWrite.ts`):
  brak, `""` i `overwrite` znaczą `replace` (bez rozróżniania wielkości liter); nieznany niepusty tryb zwraca
  `mcp.write.unknown_mode` i nic nie zapisuje (także na ukrytej ścieżce). `patch`, którego
  `old_text` nie ma w pliku, radzi przeczytać notatkę i przepisać fragment dokładnie, a jeśli
  go tam nie ma, dodać nowy tekst zamiast podmieniać (`mcp.write.old_text_not_found`).
- `patch` bez `new_text`, ale z `content` (typowy błąd modelu po wyniku `search`) odmawia tekstem
  `mcp.write.patch_content_ignored`: nowy fragment idzie w `new_text`, a `content` jest w tym
  trybie pomijany - nic nie jest zgadywane ani zapisywane. Brak `new_text` i `content` zostaje
  przy dotychczasowym `mcp.write.patch_requires_new_text`.
- ⚠️ **`patch`/`append`/`prepend` (ścieżki INDEKSOWANE, nie ukryte) liczą nową treść WEWNĄTRZ
  callbacku `vault.process(file, (data) => ...)`, na `data` DOSTARCZONYM w chwili zapisu - NIGDY
  na treści przeczytanej wcześniej.** Bug zgłoszony w recenzji: stara wersja czytała plik RAZ
  (`await app.vault.read(file)`), liczyła `finalContent` z TEJ jednej migawki, i dopiero potem
  wołała `vault.process(file, () => finalContent)` - callback IGNOROWAŁ świeże `data`, więc
  `vault.process`'s obietnica „atomowego odczyt-zmiana-zapis" (wytyczna Obsidiana, `@since 1.1.0`)
  była fikcją. Skutek: `Promise.all` w `modules/agent-loop/AgentLoop.ts` (tool-calle jednej tury
  RÓWNOLEGLE) - trzy równoległe patche `A→a`/`B→b`/`C→c` na plik `"A\nB\nC"` wszystkie kończyły
  się `success:true`, a w pliku zostawało `"A\nB\nc"` (tylko OSTATNI zapis, dwa pierwsze zgubione
  po cichu). `writeFileContent` (helper prywatny) przyjmuje teraz `string | ((data: string) =>
  string)` - `patch` i `append`/`prepend` podają FUNKCJĘ (wyszukanie `old_text`, sprawdzenie
  unikalności i sklejenie nowej treści dzieje się w środku niej), `replace`/`create` nadal
  podają gotowy string (nie zależą od treści istniejącej - nie ma tu czego zgubić).
- ⚠️ **Callback, który rzuci (np. `old_text` nie znaleziony/wieloznaczny na ŚWIEŻEJ treści),
  NIC nie zapisuje** - wyjątek leci przez odrzuconą obietnicę `vault.process(...)` prosto do
  `execute`'s zewnętrznego `try/catch`, tym samym kanałem co każdy inny błąd walidacji. Dwa
  równoległe patche na TEN SAM `old_text` (ta sama para atomów jak wyżej) - PIERWSZY (w kolejności
  faktycznego zapisu, nie zlecenia) wygrywa, DRUGI dostaje `old_text_not_found` (bo jego `old_text`
  już zniknął z treści po pierwszym zapisie), zamiast po cichu nadpisać czyjś patch albo wygrać
  z nim "kto zapisze ostatni".
- ⚠️ **Ścieżki UKRYTE (`.pkm-assistant/**`, adapter zamiast `vault.process`) NIE są tą naprawą
  objęte - świadomie.** `DataAdapter` Obsidiana nie ma atomowego odpowiednika `process()` (same
  `read`/`write`, bez transakcji), więc `patch`/`append`/`prepend` na ukrytych ścieżkach
  ZACHOWUJĄ starą, stale-read semantykę (ten sam lost-update, po prostu nienaprawiony tu - naprawa
  wymagałaby kolejki zapisu PER ŚCIEŻKA, ten sam wzorzec co `TodoFileStore` już ma, patrz gotcha
  „Pamięć i skrzynka pocztowa" wyżej). Realny wpływ: `memory_save`/`memory_delete` i inne
  wewnętrzne zapisy pluginu idą własnymi, dedykowanymi ścieżkami (nie przez `write`/WriteTool),
  więc luka dotyczy WYŁĄCZNIE agenta świadomie wywołującego `write`/`vault_write` z `path`
  wskazującym w `.pkm-assistant/`.
- Zapis na ukrytej ścieżce idzie przez `replaceFile` (`core/CLAUDE.md`), więc zabity proces nie zostawia pustego pliku.
  Zmiana, która przyszła w trakcie podmiany z innego urządzenia, daje przy `patch`/`append`/`prepend` ponowny odczyt,
  a przy `replace` błąd dla agenta: tamtej wersji nie widział. Testy: `changedDuringWrite.test.ts`.
- ⚠️ **`minAppVersion` tego pluginu to 1.11.0, `vault.process` istnieje od 1.1.0 - na KAŻDYM
  wspieranym hoście `vault.process` JEST dostępny.** Fallback na `vault.modify` (brak `process`)
  zostaje wyłącznie dla wąskich atrap testowych bez tej metody - i tam ATOMOWOŚCI NIE MA (callback
  dostaje treść sprzed wywołania, nie w chwili zapisu), bo `modify` nie daje na to żadnego haka.
  Testy: `modules/tools/WriteTool.test.ts` (3 równoległe patche na różne `old_text` - wszystkie
  trzy zaaplikowane; 2 równoległe patche tego samego `old_text` - drugi dostaje błąd, nie
  nadpisuje; 3 równoległe append + 2 równoległe prepend na tym samym pliku - wszystkie pięć
  fragmentów obecne w końcowej treści).
- ⚠️ **Ta naprawa stoi na atomowości PRAWDZIWEGO `vault.process` Obsidiana** (`obsidian.d.ts`:
  „Atomically read, modify, and save the contents of the file") - **atrapa harnessu
  (`pkm-assistant-harness`, `mock/app.ts:216-222`) NIE jest atomowa**: robi `await adapter.read(p)`,
  potem `fn(content)`, potem `await adapter.write(p, next)`, z prawdziwym `await` między odczytem a
  zapisem, więc dwa równoległe wywołania `process()` w atrapie MOGĄ się przeplatać i zgubić jedno z
  nich - dokładnie ten sam lost-update, który ta naprawa miała wyeliminować. Harness więc TEJ
  naprawy nie potwierdzi, nawet z `--live` (bieg poszedłby przez atomową-w-teorii, ale nie w
  praktyce atrapę) - uatomowienie `mock/app.ts`'s `process` to osobna robota, w repo harnessu, nie
  tutaj. Testy w tym pliku dowodzą poprawności na WŁASNEJ atrapie (`makeVaultApp`, bez `await`
  między odczytem a zapisem wewnątrz `process` - patrz jej komentarz), nie przez harness.
- ⚠️ **Podgląd diffa (krok 6b) przy RÓWNOLEGŁYCH zapisach na ten sam plik może rozjechać się z
  realnym zapisem.** Diff pokazywany userowi liczy się na treści przeczytanej PRZED tym, jak
  kolejka zgody (`_withConsentQueue`, patrz gotcha „Zgoda na zapis" niżej) cokolwiek serializuje -
  a realny `applyPatch` liczy się PÓŹNIEJ, wewnątrz callbacku `vault.process`, na treści ŚWIEŻEJ w
  chwili faktycznego zapisu. Między tymi dwoma momentami inny równoległy zapis do tego samego
  pliku mógł już przejść. Znane ograniczenie: user widzi diff, klika „zatwierdź", a patch, którego
  `old_text` w międzyczasie zniknął, i tak dostanie błąd (`old_text_not_found`) - pokazany podgląd
  był już nieaktualny w chwili kliknięcia. Nie naprawione (wymagałoby przeniesienia liczenia diffa
  za bramkę kolejki, zamiast przed nią).

### Zgoda na zapis — dwie bramki + pamięć sesyjna

- ⚠️ **Krok 6 i krok 6b w `executeToolCall` to DWIE NIEZALEŻNE bramki zgody.** Krok 6 (ogólny
  approval, `this.plugin.approvalManager.requestApproval()` → `ApprovalModal` z `modules/shell`)
  pyta o KAŻDĄ akcję, którą `PermissionSystem.requiresApproval` uzna za wymagającą zgody — w tym
  `write` w trybach `append`/`prepend`, gdzie diff (krok 6b) nic by nie pokazał. Krok 6b
  (`_requestDiffApproval()` → `DiffModal` z `modules/ui-components`) dokłada się TYLKO dla
  `write`/`vault_write` w trybie `create`/`replace`/`patch`, i tylko gdy krok 6 uznał, że trzeba
  pytać. Dla `write(mode: 'patch')` podgląd kroku 6 dostaje wyłącznie `- old_text` / `+ new_text`
  (bez mylącego `args.content`), a zgoda sesyjna w kroku 6 jest zablokowana
  (`rememberAvailable: false`, bez ustawiania `sessionConsentGranted`). `patch` otwiera
  `DiffModal` z trzema wyjątkami: istnieje już zgoda sesyjna na ten plik (z wcześniejszego
  zapisu innego niż patch), autonomia to `yolo`, albo `old_text` nie występuje w pliku
  dokładnie raz — wtedy zapis i tak kończy się błędem. Żadna z dwóch bramek nie wie nic
  o drugiej poza wspólnym `permResult.requiresApproval` — stąd osobne warunki w kodzie,
  nie jeden przełącznik.
- ⚠️ **`sessionWriteConsent` (`readonly` pole instancji, `core/security/SessionWriteConsent.ts`)
  to TRZECIA pamięć zgody, obok dwóch istniejących** — trwałej `ApprovalManager.alwaysApproved`
  (dysk, na zawsze, klucz agent+akcja+cel dosłowny) i efemerycznej pamięci ODMÓW
  `MCPClient._deniedActions` (RAM, TTL 15 min, tylko odmowy). Zgoda sesyjna „Nie pytaj więcej w tej
  sesji o zapisy do tego pliku" jest PER PLIK i PER SESJA CZATU, wyłącznie RAM, BEZ TTL — gaśnie
  sama z nową sesją (nowy `origin.sessionPath`, np. po `handleNewSession` w czacie) i z
  przeładowaniem pluginu (nowa instancja `MCPClient` = nowa instancja `sessionWriteConsent`).
  Obejmuje WYŁĄCZNIE `write`/`vault_write` — `delete` i każde inne narzędzie pyta jak dotąd, zawsze.
- ⚠️ **Klucz sesji jest `origin.sessionPath`, NIGDY `agentName` ani `tabKey`.** Żaden z tamtych
  dwóch nie identyfikuje jednoznacznie ROZMOWY: `agentName` jest wspólny dla wszystkich zakładek
  tego samego agenta, a `tabKey` bywa równy samej nazwie agenta (fallback w `chat_tabs.ts`). Brak
  `origin.sessionPath` (np. wywołanie bez kontekstu czatu) = zgoda sesyjna NIEDOSTĘPNA: oba modale
  dostają `rememberAvailable:false`, checkbox „nie pytaj więcej w tej sesji" się nie pokazuje, a
  `SessionWriteConsent.grant()` z pustym kluczem jest jawnym no-opem (zwraca `false`).
- ⚠️ **`origin.sessionPath` NIE JEST unikalny na zawsze — nazwa pliku sesji ma rozdzielczość
  MINUTOWĄ** (`AgentMemory._generateActiveSessionFilename`), a po archiwizacji/odrzuceniu ta
  ścieżka WRACA DO PULI (plik jest PRZENOSZONY do `sessions/archive/` albo do kosza —
  `AgentMemory.archiveActiveSession`/`discardActiveSession`). „Nowa rozmowa" + druga „nowa rozmowa"
  TEGO SAMEGO agenta w tej samej minucie MOGĄ dostać dokładnie tę samą nazwę pliku — bez jawnego
  sprzątania stara zgoda „wracałaby" razem z reużytą nazwą. **Obrona jest DWUWARSTWOWA, nie
  jednowarstwowa**: unikalność nazwy (pierwsza linia, rzadko przebijana) NIE WYSTARCZA sama —
  DWIE drogi kończą sesję jawnym wywołaniem `plugin.mcpClient?.sessionWriteConsent.clearSession(
  staraŚcieżka)` PRZED wymianą tożsamości (druga linia, ten moduł jej NIE woła — wołacz jest po
  stronie czatu, bo tylko on wie, KIEDY sesja się kończy):
  `modules/chat/chat/chat_session.ts`'s `handleNewSession()` (guzik „Nowa rozmowa")
  i `modules/chat/slash-commands/save_session.ts`'s `applyPostArchiveAction()` (`/save session`,
  wszystkie TRZY warianty - `archive`/`archive_new`/`archive_close` - kończą TĘ SAMĄ sesję, więc
  wołanie jest JEDNO, na wejściu funkcji, przed rozgałęzieniem po `action`). Zamknięcie
  zakładki (`_closeActiveTab`) tego nie robi - zapisuje sesję na miejscu i nie przenosi
  pliku, także gdy ostatnia zakładka rozpoczyna świeżą sesję. Testy:
  `modules/chat/chat/chat_session.test.ts`,
  `modules/chat/slash-commands/save_session.archiveNewConsent.test.ts`.
- ⚠️ **Zgoda nadana w kroku 6 pomija krok 6b W TYM SAMYM wywołaniu.** `sessionConsentGranted` jest
  zmienną MUTOWALNĄ w `executeToolCall` — jeśli user zaznaczy checkbox i zatwierdzi w kroku 6,
  flaga idzie na `true` OD RAZU, więc warunek kroku 6b (`!sessionConsentGranted`) już jej nie pyta.
  Bez tego jedna tura z zaznaczonym checkboxem w ogólnym approvalu i tak pokazywałaby zaraz potem
  diff — user właśnie powiedział „nie pytaj więcej", a modal pytałby drugi raz o TEN SAM zapis.
- ⚠️ **`rememberForSession` wraca `true` gdy checkbox jest zaznaczony i user kliknął Zatwierdź
  ALBO „Zawsze zezwalaj"** — obie ścieżki niosą tę samą intencję („nie pytaj więcej o TEN plik w
  tej sesji"), i działają NIEZALEŻNIE OD SIEBIE (trwała reguła „Zawsze zezwalaj" i efemeryczna
  zgoda sesyjna to dwie osobne pamięci, nie jedna zamiast drugiej) — nigdy po Odrzuć, Przekieruj,
  ani po cichej ścieżce `ApprovalManager.isAlwaysApproved` (ta w ogóle nie woła modala, więc pole
  zostaje `undefined`). `DiffModal` (bez guzika „Zawsze zezwalaj" — tylko Zatwierdź/Odrzuć) trzyma
  stan na PUBLICZNYM polu instancji (`rememberForSession`, czytanym z modala/fabryki PO
  rozstrzygnięciu `waitForApproval()` — kontrakt `Promise<'approve'|'deny'>` się nie zmienił,
  patrz `MCPClientOptions.diffModalFactory`), `ApprovalModal` (core→shell) dokłada je wprost do
  `ApprovalModalResult` na OBU guzikach.
- ⚠️ **Zgoda sesyjna działa TAKŻE w trybie autonomii `all` („pytaj o wszystko").** Świadome: user
  jawnie zaznaczył checkbox dla TEGO KONKRETNEGO pliku - to ta sama, jednostkowa decyzja co
  „Zawsze zezwalaj" (które też nie jest gaszone przez `all`), nie ogólne obniżenie progu pytań.
  `all` nadal pyta o WSZYSTKO INNE - nowy plik, inne narzędzie, `delete` na tym samym pliku.
- Po oczekiwaniu na zgodę i diff `MCPClient` sprawdza `shouldAbort` przed rozpoczęciem wykonania narzędzia i ponownie po callbacku startu.
- ⚠️ **Trzy równoległe zapisy JEDNEJ tury (`Promise.all` w `modules/agent-loop/AgentLoop.ts`) nie
  mają prawa otworzyć trzech modali o JEDNĄ decyzję.** `executeToolCall` nie ma ani jednego
  `await` między startem wywołania a bramką zgody sesyjnej, więc N równoległych zapisów na TĘ SAMĄ
  ścieżkę w TEJ SAMEJ sesji dochodzi tam w TYM SAMYM ticku - bez dodatkowego mechanizmu
  wszystkie sprawdziłyby `sessionWriteConsent.has()` PRZED rozstrzygnięciem pierwszego modala.
  `MCPClient._withConsentQueue` (kolejka łańcuchów obietnic, klucz `${sessionKey}::${targetPath}`,
  `null` = brak sesji/write → zero szeregowania) serializuje CAŁĄ decyzję (rekontrola + krok 6 +
  krok 6b) per klucz: pierwsze wywołanie leci od razu, kolejne CZEKA aż poprzednie się rozstrzygnie
  (fulfil ALBO reject — odmowa NIE MA PRAWA ZABLOKOWAĆ SAMĄ KOLEJKĘ, czyli zatrzymać przejście do
  następnego oczekującego wywołania), a po obudzeniu sprawdza `has()` PONOWNIE - jeśli poprzednie
  właśnie nadało zgodę, korzysta z niej. **Pamięć ODMÓW (`_isDenied`/`_recordDenial`, osobny
  mechanizm bez pojęcia o sesji) jest czytana DWA razy, symetrycznie do `has()`.** DECYZJA
  BEZPIECZEŃSTWA (fail-closed, runda 2 recenzji - świadomie ODMIENNA od pierwszej wersji tej
  kolejki): odmowa jednego z równoległych zapisów na tę samą ścieżkę w tej samej sesji MA
  blokować pozostałe czekające w kolejce, BEZ ponownego pytania handlera - tak jak nadana ZGODA
  „zaraża" kolejkę pozytywnie, tak samo ODMOWA ma ją „zarazić" negatywnie; asymetria (zgoda
  obejmuje kolejne wywołania, odmowa nie) byłaby niespójna z resztą modelu i dawałaby drogę do
  rozbicia jednej odmowy usera na serię modali dla tego samego pliku, tylko przez rozbicie zapisu
  na N równoległych tool-calli w jednej turze. Odczyt nr 1 (`alreadyDenied`, PRZED wejściem do
  kolejki) łapie odmowę zapisaną PRZED tym wywołaniem (poprzednia tura, wcześniejszy sekwencyjny
  zapis) bez kosztu wchodzenia do kolejki, gdy wynik jest już przesądzony; odczyt nr 2 (ŚWIEŻY,
  WEWNĄTRZ zamknięcia, tuż przed otwarciem modala) łapie odmowę zapisaną przez POPRZEDNIE
  wywołanie W TEJ SAMEJ kolejce, podczas gdy TO czekało - stąd nie może polegać na tej samej, raz
  przeczytanej wartości co odczyt nr 1. Skutek: 3 równoległe zapisy do jednego pliku, pierwszy
  odmówiony → drugi i trzeci dostają błąd „Użytkownik WCZEŚNIEJ odmówił" BEZ pytania handlera
  (handler wołany DOKŁADNIE raz). Różne ścieżki/różne sesje = różne klucze = zero szeregowania
  między nimi. Kolejka sprząta po sobie wpis mapy (`_consentQueues`) niezależnie od wyniku - nie
  ma jak puchnąć przez cały cykl życia pluginu. Testy: `core/security/security_integration.test.ts`
  (bloki `(l)`/`(m)`/`(n)`).

### Bezpieczne skróty, których świadomie NIE zrobiliśmy

- ⚠️ **Nie cache'uj treści pliku przez granicę approvalu.** Próba cache'owania odczytanej treści (żeby narzędzie zapisu nie czytało pliku drugi raz po podglądzie diffa) została odrzucona: znacznik z cache'owaną treścią byłby ustawiany, ale nie zawsze kasowany, więc model mógłby sam podać podrobioną „starą treść" w trybach, które pomijają podgląd diffa (np. append, albo autonomia bez pytań) - narzędzie policzyłoby wtedy finalną treść na sfałszowanym punkcie odniesienia, zapisując dowolną treść modelu jako „zatwierdzoną przez usera" edycję. Do tego dochodzi wyścig: podgląd czeka na człowieka bez limitu czasu, więc nawet uczciwy cache mógłby się zestarzeć względem realnego stanu pliku. Jeśli temat wróci, rozwiązanie musi albo czytać RAZ tuż przed zapisem bez cache, albo weryfikować hash/mtime między podglądem a zapisem - nie ufać samej zgodności ścieżki.

### Wydajność (bez zmiany granic bezpieczeństwa)

- ⚠️ **Listing dotfolderów przez adapter ma sufit liczby plików, nie tylko sufit wyniku.** Gałąź adapterowa (jedyna droga do dot-folderów, których Vault API w ogóle nie widzi - `.pkm-assistant`, `.obsidian`, `.trash`) potrafiła przejść cały drzewostan tylko po to, żeby oddać pierwsze kilkadziesiąt wyników. Walker dziś zatrzymuje się, jak tylko zbierze potrzebną liczbę plików, bez rekursji w kolejne podfoldery. Kolejność pierwszych wyników jest identyczna jak przy pełnym przebiegu - cięcie wcześniej nie zmienia WYNIKU, tylko liczbę operacji dyskowych.
- ⚠️ **`web_read` kanonizuje adres RAZ** (na wejściu) - provenance, filtr domen, klucz cache i reader dostają ten sam ciąg. Dodatkowy strażnik pilnuje, żeby sklejka adresu z URL-em readera nie pozwoliła segmentom `..` zwinąć się PO sklejce i wysłać żądanie na inną domenę niż ta, którą sprawdził filtr.

---

## Powiązane

- `modules/sub-agents/CLAUDE.md` - `DelegateTool` używa `SubAgentRunner`
- `modules/memory/CLAUDE.md` - `RetrievalEngine` (silnik `search`), pamięć agentów
- `modules/komunikator/CLAUDE.md` - mechanika skrzynki, którą woła `KomunikatorTools`
- `modules/web/CLAUDE.md` - silnik wyszukiwania/czytania stron pod `web_search`/`web_read`
- `modules/multimodal/CLAUDE.md` - adaptery generowania obrazu/STT pod narzędziami multimodalnymi

Paginated read I/O failures use bounded codes without raw exception text: `ENOENT` becomes `file_missing`, `EACCES`/`EPERM` becomes `access_denied`, and other failures become `read_error`. This also covers stale Obsidian index entries whose `cachedRead` fails. Legacy unpaged errors retain their existing shape.

Przyjęte elementy listy `tasks` rezerwują wątki `queued` w kolejności wejścia, przed uruchomieniem puli. Rezerwacja zapisuje identyfikator, właściciela i `origin`; model, limity i narzędzia są rozwiązywane dopiero po wejściu elementu na slot. Runner przejmuje ten sam identyfikator i synchronicznie zmienia stan na `running`. Pokwitowanie w tle zawiera wszystkie przyjęte elementy z `task_id`, `sub_id` i flagą `queued`; zbiorczy licznik obejmuje tylko elementy nadal czekające. Zadania odrzucone w prechecku lub przez twardy limit przyjęcia nie dostają rezerwacji. Zamknięta rezerwacja nie uruchamia modelu i jest rozliczana jako pusty wynik zatrzymany. `sub_agent` przekazuje nadawcę `lead`; sprzątanie sesji i unload przekazują `system`. Błąd rezerwacji odrzuca wyłącznie jej zadanie, zwraca błąd w `rejected` i nie uruchamia modelu; jeśli wątek zdążył się zapisać, powstaje połączony z nim bieg `failed/work` z pierwotnym błędem. Wczesna odmowa po przyjęciu rezerwacji również jest rozliczana jako bieg błędu. `finishQueuedStop` obsługuje rezerwacje zamknięte przez Stop lub sprzątanie, nie zwykłe odmowy uruchomienia. Pozostałe przyjęte zadania zachowują kompletne pokwitowanie i poprawny licznik kolejki. Pojedyncza delegacja i kontynuacja używają tej samej admisji oraz terminalnego rozliczenia rezerwacji.


U3: each delegation owns an AbortController with a first-cause latch (`manual-stop` or `task-timeout`). The per-request stop guard prevents duplicate cancellation; final settlement clears the stop closure and existing timeout finalization cancels stale grace. Both result branches retain partial/stop_reason/tools_used/tool_call_details/usage.

Zegar zadania delegacji pauzuje podczas oczekiwania na odpowiedź na `ask_parent`, a po odpowiedzi wraca z pozostałym budżetem. Pierwsza admisja nadal jednokrotnie przezbraja limit; pauza nie odnawia grace. Blokująca kontynuacja zwraca aktualne pytanie i promuje żywy bieg do tła; notifier nie doręcza ponownie tego pytania. Obietnica pełnego biegu nadal posiada zegar, kontrolkę abortu i miejsce w liczniku tła, aż do zakończenia; wynik dostarcza notifier. Terminalne `question` z treścią i rozstrzygnięciem przechodzi przez zwrotkę i ratowanie dorobku. Odpowiedź na nieaktualne `question_id` dostaje kod `question_expired` i może wskazać `activeQuestionId` nowego pytania tego samego wątku.

## Wątki sub-agentów przez `sub_agent`

`createSubAgentTool` jest rejestrowane obok `createDelegateTool` i używa serwera `delegation`. Parametr `action` wybiera `message`, `task`, `stop`, `close` albo `list`. Właściciel nie jest argumentem narzędzia: każda operacja bierze `agentName`, `sessionPath` i `sessionEpoch` z zaufanego `_invocationOrigin`, wymaga kompletu i porównuje go z właścicielem wątku. Wątek bez pełnego klucza nie jest dostępny przez to narzędzie.

`task` przechodzi wyłącznie w wątku `idle` i `reusable`, a bieg startuje przez wspólną ścieżkę `delegate`, z jej rezerwacją, schedulerem rozmowy, timeoutem, bramką modelu i uchwytem Stopu. Po Stopie kontynuację przyjmuje dopiero tura użytkownika rozpoczęta później niż Stop; kontrola jest ponawiana przy atomowym przyjęciu biegu przez rejestr. Flaga `userStop` jest wtedy zdejmowana, ale próg ostatniego Stopu pozostaje. Gdy wątek nie jest reusable, model dostaje wskazówkę, aby utworzyć nowego suba przez `delegate`.

Kolejny bieg używa `modelId` i `providerId` zapisanych w konfiguracji wątku. Zmiana modelu domyślnego nie zmienia suba ani jego rozmowy. Model wpisany jawnie w konfiguracji suba lub rozwiązywany z ustawień agenta nie wymaga wpisu w bibliotece. Gdy model wybrany z biblioteki zostanie z niej usunięty albo dostawca jest niedostępny, narzędzie odmawia przed startem biegu, zamyka wątek i kieruje prowadzącego do `delegate`.

Identyfikator kontynuacji i wybór trybu tła trafiają z `sub_agent` do `delegate` jako wewnętrzny uchwyt modułu. `delegate` ignoruje pola `_invocationThreadId`, `_invocationThreadAccepted` i `_invocationBackground` w argumentach, a `MCPClient` usuwa je przed wykonaniem. Dzięki temu model nie może wznowić wątku zatrzymanego przez usera ani zmienić trybu tła zastrzeżonym argumentem. Przy klasyfikacji ryzyka `sub_agent` używa `action` także wtedy, gdy model poda dodatkowe `mode`.

Odpowiedź `delegate` niesie `sub_id`, gdy wątek po biegu nadaje się do ponownego użycia. Potwierdzenie biegu w tle niesie identyfikator nowego wątku. Zgoda dla `task` i `message` korzysta z przełącznika `delegate`; kontekst zawiera `sub_id`, akcję i pełną treść w `approvalContext`, a `targetPath` pozostaje pusty. Akcje `stop`, `close` i `list` są GREEN w trybie edge.
W trybie blokującym każdy element listy `tasks` osobno dostaje `sub_id` po sprawdzeniu, czy jego wątek pozostał reusable. Nieudany element z `sub_id` dostaje notkę o kolejnym zadaniu przez `sub_agent`.

Globalny szablon workera przekazuje opcjonalne `effort` do konfiguracji delegacji, bez dziedziczenia od prowadzącego.


P2 - `delegate` odrzuca wyłącznie zbyt długą pojedynczą listę (`tasks.length > max_parallel_delegations`), a nie sumę z globalnym `_backgroundCount`. Ten licznik pozostaje księgowością obietnic, bez decyzji o pojemności sesji. Limit pracy to pięć dzierżaw per pełny właściciel rozmowy. Rezerwacje wszystkich przyjętych zadań i ich synchroniczne enqueue poprzedzają oczekiwanie. Przy pełnej rozmowie single zwraca `started:true, queued:true, task_id, sub_id`; lista zwraca pokwitowanie wszystkich rezerwacji nawet wtedy, gdy żadna nie zaczęła pracy. `started` oznacza przyjęcie do wykonania, a `queued` odróżnia oczekiwanie.

`_withAdmission` jest wspólną ścieżką pojedynczych zadań, list i kontynuacji: czeka na dzierżawę PRZED budową modelu, runnerem i `_withTimeout`. Lokalna szerokość listy jest ograniczeniem `AdmissionGroup` w tym samym schedulerze; nie ma drugiego zajętego slotu puli. Właściwa bramka dostawcy pozostaje bez zmian. Abort oczekującego usuwa wpis, a zamknięcie rezerwacji daje jeden terminalny zapis. Wszystkie przyjęte elementy posiadają kontrolki w `_liveAborts`, więc unload obejmuje też czekających. Dzierżawa kończy się wraz z rzeczywistą obietnicą runnera - sam wcześniejszy wynik timeoutu jej nie oddaje. Błędy konfiguracji/modelu zwalniają slot i rozliczają rezerwację jako `failed/work`.

Kontynuacja rezerwuje nowe `queuedRunId`, zachowuje `threadId`, transkrypt i model oraz przyjmuje relację nowego biegu. Druga próba uruchomienia tego samego wątku w kolejce odmawia. P1 waliduje rodzica nadal wyłącznie dla `SubRunContext`; root bez sesji zachowuje brak `origin` na biegu. Testy P2: `DelegateTool.scheduler.test.ts` (prawdziwy runner, rejestr i sterowany model; timeout przez `QuestionTestClock`) oraz `SubTaskScheduler.test.ts`.

P3 - `_withAdmission` rejestruje abort pod ID rezerwacji przed `acquire`. Stop z rejestru obejmuje więc przygotowanie, kolejkę i wykonanie, a zatrzask obsługuje także Stop wyemitowany przez `thread:created` przed wejściem w `_withAdmission`. Zatrzymana rezerwacja jest rozliczana dokładnie raz przez `finishQueuedStop`, z zachowaniem metadanych pokwitowania. Testy `DelegateTool.tree.test.ts` przechodzą rzeczywiste MCP i fallback oraz sprawdzają brak kolejnych modeli po późnym callbacku dostawcy; istniejące testy delegacji nie zmieniają oczekiwań.


P4 - `sub_agent` wyprowadza adresata odpowiedzi z zaufanego `_invocationSubRunContext` dostarczonego przez MCP lub fallback runnera. Przy obecnym kontekście sprawdza żywy bieg, poziom i pełnego właściciela przez `getDelegationAncestors`; bez kontekstu zachowuje ścieżkę prowadzącego. `message(question_id)` przekazuje do rejestru aktora `{kind: 'sub', runId}` albo korzysta ze zgodnościowego wariantu odpowiedzi prowadzącego. Prowadzący nie może odpowiedzieć na Qg za rodzica. Wiadomość bez ID nadal jest wiadomością, nie odpowiedzią na pytanie.

`list`, `message`, `stop` i `close` wywołane przez suba obejmują tylko jego bezpośrednie dzieci według bieżącego `thread.parentId`; inny rodzic w tej samej sesji nie uzyskuje dostępu. `task` pozostaje nową delegacją: przy kontynuacji relację wyznacza aktualny bieg wołającego, zgodnie z P1, a walidację wykonuje `delegate`. P4 dostarcza adresowanie, a P5 podłącza odbiornik i kontrolne narzędzie do runnera. Testy `SubAgentTool.recipients.test.ts` przechodzą przez MCP z fałszywymi znacznikami modelu, sprawdzają stare Q, kolejne biegi rodzica, ścieżkę prowadzącego oraz rzeczywiste kanały `ask_user` z `QuestionTestClock`. Dotychczasowe asercje delegacji pozostają bez zmian.


P5 - `delegate` z zaufanym `SubRunContext` zawsze przyjmuje pracę w tle, również dla `sub_agent.task(background:false)`. Pokwitowanie pojedynczego zadania/listy/kontynuacji powstaje po rezerwacji, bez czekania na inicjalizację modelu ani wynik. `started:true` oznacza przyjęcie; `queued` opisuje fazę rezerwacji. Wczesny błąd po pokwitowaniu dociera skrzynką rodzica jako terminalny bieg. Wywołania prowadzącego i starsze z samą głębokością zachowują swoje ścieżki; walidacja rodzica nadal wymaga kontekstu.

`_withAdmission` przekazuje `RunAdmission` przez publiczny barrel sub-agents. Runner oddaje i odzyskuje tę samą dzierżawę przez scheduler rozmowy; nie trzyma osobnego slotu grupy podczas snu. `_withTimeout` zachowuje pozostały czas dla `waiting`, `waiting-children` i `queued`; równoległe pracujące narzędzie nie pozwala ogłosić pauzy. `onQuestion` pozostaje osobnym sygnałem otwarcia pytania. Pomocnik testowy `_settleBackground(true)` oczekuje także na potomków dodanych podczas kończenia rodziców, przez obietnice istniejących biegów; bez flagi zachowuje dotychczasową barierę migawki.

Testy P5: `DelegateTool.coordinator.test.ts` z prawdziwym runnerem, MCP/fallback i rejestrem. Asercje testów P1 `DelegateTool.tree.test.ts` uwzględniają pokwitowania zamiast blokujących wyników: błędy sprawdzają na terminalnych biegach, a liczba streamów obejmuje iteracje rodzica po pokwitowaniu i zdarzeniach. Pozostałe kontrakty P1 i delegacja prowadzącego pozostają zachowane.


P6 - domyślny limit delegacji wynosi 2 (sufit 3). Test w `DelegateTool.coordinator.test.ts`
nie ustawia override głębokości i prowadzi pytanie wnuka przez rodzica, prowadzącego,
`ask_user(question_id: Qp)`, kanał Kuby oraz `sub_agent.message` z zachowaniem Qp/Qg.
Zegar sterowany testem potwierdza pauzę obu pytań podczas oczekiwania na człowieka i brak
pozostałych timerów po wyniku. Test starej odmowy przy limicie 1 teraz jawnie ustawia 1;
asercje delegacji pozostają bez zmian.

## 2.4.5 P1 - prywatny kanał rozmowy rodzica

`ExecuteToolCallOptions.parentConversation` i `BuiltinToolExecutionContext.parentConversation`
niosą zamrożone dane source/owner/turnId/providerId/snapshot (typy z sub-agents/index).
MCP przekazuje je wyłącznie narzędziu o nazwie `delegate` ze źródłem `built-in`, jako czwarty
argument execute. Treść nie jest doklejana do argumentów ani ich logów i nie wychodzi do
zewnętrznych MCP lub innych built-inów. Brak źródła to undefined, bez poszukiwania innej sesji.
P1 nie publikuje `context_mode` i nie zmienia wykonania samego DelegateTool; konsument trybu,
zgoda oraz metadane delegacji należą do następnych paczek. Test: `MCPClient.parentConversation.test.ts`.

## 2.4.5 P3 - przygotowanie i jednorazowa zgoda przed przyjęciem zadania

`prepareDelegateExecution` wydziela z `DelegateTool` dotychczasowy wybór konfiguracji
oraz rzeczywistego modelu (override, fallback i przypięty model kontynuacji). Nie tworzy
runnera, rezerwacji ani dzierżawy. Stara ścieżka wywołuje go w tym samym miejscu co wcześniej.
`parentConversationConsent.ts` jest punktem integracji runtime dla P4. Barrel `index.ts`
eksportuje `prepareParentConversationDelegation`, `isPreparedParentDelegationCurrent`
i typy `ParentConsentResult`/`PreparedParentDelegation` (bez publikacji schematu narzędzia):
- `prepareParentConversationDelegation` dla braku trybu/`clean` nie czyta żadnych zależności;
- dla `parent_conversation` kopiuje i zamraża źródło przed pierwszym await, następnie
  konfigurację i tożsamość rzeczywistego modelu; sama instancja modelu pozostaje operacyjna;
- porównuje providerId bezpośredniego rodzica ze snapshotu z finalModel.providerId,
  nigdy z globalną platformą czatu; nieznane ID wymagają jawnej zgody;
- wymusza `delegate.share_conversation` niezależnie od autonomii i zapisanych zgód;
- odmowa, redirect, brak handlera/źródła i anulowanie zwracają konkretny wynik narzędzia,
  bez startu clean. Redirect zachowuje instrukcję użytkownika;
- wołacz dostarcza sygnał Stop/zamknięcia i walidator właściciela, epoki, przodków oraz
  uprawnień. Walidacja biegnie przed i po zgodzie. `isPreparedParentDelegationCurrent`
  służy też ponownemu sprawdzeniu po kolejce; zmiana providerId/modelId unieważnia wynik.

P3 nie publikuje argumentu ani nie podpina bramki do dispatchera/batcha - to P4/P5.
Wynik przygotowania żyje tylko w RAM, nie jest argumentem modelu ani rekordem historii.
Test `parentConversationConsent.test.ts` przechodzi przygotowanie, ApprovalManager,
sterowane przyjęcie przez prawdziwy rejestr i runner: zero slotów/streamów/budzików przed
zgodą, potem literalny prompt i sterowany done; używa QuestionTestClock/deferred.
Pokrywa też fallback, wnuka, OpenRouter, brak dostawców, odmowę, redirect, wszystkie
tryby autonomii, Stop/zamknięcie/unload i późne approve. Integracja kolejek i batcha jest w P4.

### Integracja rozmowy rodzica (P4)

Wewnętrzne `context_mode` obsługuje `clean` i `parent_conversation`; schemat modelowy
pozostaje niezmieniony do P5. Dla każdego zadania osobno przygotowanie modelu i zgoda
poprzedzają rezerwację, a po kolejce ponownie sprawdzane są źródło, rodzic, uprawnienie,
anulowanie i tożsamość zamrożonego modelu. Snapshot i konfiguracja po zgodzie są
niezmienne. Pokwitowanie niesie `parentConversation` pending albo końcowe metadane,
a wynik powtarza końcowy stan; batch zachowuje oddzielne odmowy.

### Publikacja argumentu (2.4.5 P5)

`delegate.inputSchema` publikuje opcjonalne `context_mode: clean|parent_conversation`
w pojedynczym zadaniu i każdym elemencie `tasks[]`. Schemat odrzuca null i inne
wartości trybu; wewnętrzny walidator odrzuca jednoczesne zewnętrzne `context_mode`
i `tasks` (od M4 F2d warunek `not` nie jest wysyłany dostawcom). Brak pola oznacza clean;
ręczny `context` pozostaje niezależny. Opisy PL/EN objaśniają zakres, wykluczenia,
zgodę innego dostawcy i brak startu po odmowie. Wykonanie zachowuje walidator P4.
Testy P5 w `DelegateTool.parentConversation.test.ts`: publiczne definicje narzędzi,
literalne prompty lead → sub → wnuk (bez odziedziczonego głównego czatu) oraz
identyczne prompty clean z ręcznym kontekstem dla braku pola i jawnego clean.

### 2.4.5 F4 — walidacja, zatrzask Stop i redakcja eksportu

`delegate.execute` waliduje cały argument schematem przed przygotowaniem i rezerwacją;
limit liczby zadań pozostaje konfigurowalną bramką. Zewnętrzne `context_mode` przy `tasks`
jest błędem; tryb nie jest dziedziczony. Zatrzask wywołania obejmuje zgodę i wszystkie
zadania clean, reaguje na Stop właściciela, abort tury, zamknięcie rodzica i unload.
Sprawdzany przed rezerwacją, po przygotowaniu i przy starcie po admisji; odmowa samej
zgody nadal dotyczy wyłącznie zadania wymagającego przekazania rozmowy.
`prepareParentConversationDelegation` przyjmuje `knownSecrets` i redaguje kopię snapshotu
przed podglądem oraz budżetowaniem: `configuredChatSecrets` z ustawień pluginu,
`redactSecretValues` po wartości i `maskSensitiveData` po wzorcach z core/security.
Ten sam zredagowany snapshot trafia do runnera także przy zgodnym dostawcy, bez modala.
Testy F4 w `DelegateTool.parentConversation.test.ts` przechwytują rzeczywisty payload
modelu i przechodzą ścieżkę zamknięcia zakładki przez MCP, ApprovalManager i ApprovalModal.

### 2.4.5 F5 — kolejność redakcji

DelegateTool redaguje snapshot synchronicznie przed structuredClone, korzystając z pełnych
źródeł projekcji przez `redactParentConversationSnapshot`. Zgoda również wywołuje ten
helper: redakcja skonfigurowanych wartości i lokalnego wzorca sk- poprzedza wyciągi,
podgląd i dopasowanie budżetu. Bez zmiany globalnego SensitiveDataGuard.
Testy F5-3 przechwytują podgląd oraz payload: sekret na granicy 160/240 znaków i sklejony sk-.


### 2.4.6 P5 — publiczne wykonanie planu

`delegate.execute` parsuje cały graf przed zgodami i rezerwacjami. Co najmniej jedna
krawędź wybiera plan; poprawne `task`, `tasks` i `depends_on: []` zachowują stare
odpowiedzi. Po przygotowaniu wszystkich elementów i wymaganych zgodach `reservePlan`
atomowo rejestruje także terminalne odmowy. Driver gotowości uruchamia dotychczasowe
thunki z jedną AdmissionGroup, ponowną walidacją przygotowania i istniejącym timeoutem.
Zewnętrzny timeout zatrzaskuje `settle(timeout)` przed abortem runnera.

Pokwitowanie zawiera `plan_id`, `tasks: [{id, task_id, sub_id?, name, state}]`,
`waiting`, `queued` i `plan_complete`. Bariera czatu obejmuje wyłącznie początkowo
gotowe korzenie; zaufany sub→sub dostaje pokwitowanie bez tej bariery. Wyniki i pytania
wracają dotychczasowym notifierem lub inboxem rzeczywistego rodzica.
Synchroniczna odpowiedź ma wyniki w kolejności wejścia i rozłączne liczniki
`finished/partial/failed/blocked`. Pytanie promuje wszystkie niedokończone węzły
wspólnie do tła; `completed_results` w pokwitowaniu zachowuje wcześniejsze wyniki,
bez ponownej emisji ich powiadomień. Bez publicznego rejestru prywatny rejestr żyje
wyłącznie przez wywołanie blokujące i odrzuca pytania bez adresata.

Nasłuchy właściciela, sygnału tury i unload żyją do rozliczenia puli, również po
pokwitowaniu. Stop sygnału/unload używa transakcji `requestStopPlan`; Stop właściciela
zachowuje autora i transakcję rejestru. Referencje do zadań chronią końcową agregację
przed retencją; teksty wyników nie są kopiowane do metadanych grafu.
Testy integracyjne: `DelegateTool.plan.test.ts` (prawdziwy runner, rejestr i sterowane modele).

### 2.4.6 P6 — kontrakt materiału i identyfikatorów

W planie `id` oznacza węzeł, `plan_id` cały plan, `task_id` bieg, a `sub_id`
wątek. Co najmniej jedna krawędź `depends_on` włącza plan; poprawna lista bez
krawędzi, także z pustymi tablicami, korzysta ze starej ścieżki i jej odpowiedzi.

Następnik dostaje pełne `result.text` wyłącznie bezpośrednich poprzedników,
w kolejności `depends_on`, bez streszczania modelem. Zamrożony dla wywołania
`delegation_dependencies_max_chars` (domyślnie 20000) ogranicza całą sekcję,
łącznie z nagłówkami, separatorami i znacznikami przycięcia; to nie limit całego
promptu. Partial nie odblokowuje następników. Niepowodzenie blokuje ich przechodnio,
niezależne gałęzie pracują dalej, a ponowienie wymaga nowego `delegate`.

`parent_conversation` wybiera się osobno dla elementu: snapshot bezpośredniego
rodzica powstaje przy delegowaniu, a wyniki zależności dochodzą później jako
osobna sekcja przed dopasowaniem rozmowy do budżetu. Odmowa zgody blokuje
następników tego węzła. Zaufany sub→sub otrzymuje pokwitowanie po przyjęciu
planu, a wyniki i pytania przez skrzynkę rodzica; plan pozostaje żywy po zwrocie
pokwitowania aż do rozliczenia puli, także dla Stopu i unload.


### 2.4.7 P2 — host kopii

Barrel eksportuje `prepareSubToolExecution` oraz `VaultExecution` (`live`,
`overlay-read` z view, `overlay-write` z workspace — wspólnym `DraftView` biegu).
Wołacz dostarcza zaufaną kanoniczną tożsamość narzędzia z rejestru i `callId`, poza
argumentami modelu. Przygotowanie jest po aliasach/whiteliście, przed extractorem;
TA SAMA para app/plugin ma trafić do extractora i execute. Uprawnienia, zgody, filtrowanie wyników i odcięcie definicji MCP są podłączone
w integracji P3–P5 opisanej poniżej.

`draftToolHost.ts` tworzy zamknięte lokalne app/vault/adapter/fileManager/metadataCache.
Nieznana metoda daje `mutation-denied`; nie ma automatycznego przekazywania metod,
rename, globalnych podmian ani fallbacku zapisu do vaulta. Wszystkie zapisy są
potwierdzane przez trwały DraftStore. `plugin.app` wskazuje TEN SAM lokalny host.
Lokalny plugin udostępnia tylko usługi czytane przez narzędzia treści; artefakty
korzystają z `ArtifactStore.forHost`, z własnymi indeksami i bez nasłuchów globalnych.
Metadane artefaktów są wczytywane tylko pod rootem artefaktów; inne odczyty metadanych
wyszukiwania używają dotychczasowego parsera na treści odczytanej z overlayu.

Każde wywołanie tworzy osobny host (odrębna tożsamość cache skanu); `DraftView` i jego
kolejka `process` są wspólne dla biegu. Jawne create_folder utrwala tylko docelowy
folder, pomocnicze mkdir/createFolder writerów pozostają wymaganiami plików,
bez dodatkowych pozycji przeglądu. Pamięć/todo/poczta oraz scope memory zachowują
oryginalny host. Nieznane narzędzia i source:user są odmawiane w trybach kopii.

SearchTool rozpoznaje host poprzez prywatny WeakMap, nie argument modelu:
keyword/text czytają overlay; semantic używa bazowego pluginu i bazowych fragmentów
(także przy dotychczasowej degradacji semantyki); auto przechodzi jawnie na keyword.
`draft_note` ma komunikaty PL/EN. Bez wpisu WeakMap odpowiedzi pozostają bez zmian.
Testy: `subToolExecution.test.ts` — prawdziwe narzędzia oraz binarne helpery obrazów,
bez runnera, sieci, canvasu i Obsidiana.

### 2.4.7 P3 — wykonanie narzędzi suba w kopii

`createDelegateTool(app, {drafts})` może wstrzyknąć wspólny `SubRunDrafts` do runnerów.
Plan przekazuje zaufane `draftDependencies` oddzielnie od `dependencyContext`,
bez pól modelowych; następnik startuje dopiero po trwałym zamknięciu poprzednika.
Wyniki delegacji przenoszą opcjonalne `draft: DraftRef`. Produkcyjny composition
root wstrzykuje to DI po odtworzeniu magazynu (P5).

`ExecuteToolCallOptions.vaultExecution` to zaufany kontekst runnera, poza argumentami.
MCP przygotowuje host po rozwiązaniu aliasu i osi narzędziowej. Extractor i wykonanie
otrzymują TEN SAM lokalny plugin; błąd extractora overlayu nie przechodzi do fallbacku.
Uprawnienia nadal oceniają kanoniczny logiczny cel. Dla propozycji writerów pomijamy
zgodę/diff skutku plikowego; przyjmowanie musi ponownie ocenić uprawnienia i zgodę.
`generate_image` zachowuje odrębną zgodę na wywołanie dostawcy zgodnie z autonomią.
Lokalne `add_text_to_image` odracza zgodę plikową; operacje poza kopią zachowują swoje bramki.
Sukces writera ma `vault_effect: {kind:'draft', draftId}`. Pamięć, todo i poczta
zachowują oryginalny host oraz dotychczasową politykę zgód.

Wspólny `isDraftToolAllowed` z ToolRegistry filtruje definicje runnera i wykonanie
w adapterze. Liczy `source`, nie prefiks/nazwę; source:user nie podszyje się pod
built-in. Znane nazwy zewnętrznych MCP także są odmawiane. Próba dostarczenia
`_draft_id`, `vaultExecution`, `_invocationVaultExecution` lub `_invocationDraftId`
w argumentach daje `mutation-denied`. Tych pól nie czyta się jako kontekstu.
`supportsVaultDrafts: true` oznacza klienta obsługującego ten kontrakt; runner w trybie
kopii odmawia starszego klienta i bezpośredniego fallbacku.

Niejednoznaczny cel A/B po kontroli uprawnień zwraca `ambiguous-input`, logiczną
ścieżkę i obie referencje w `sources`. Odczyt/patch nie wybiera zwycięzcy. Semantyczne
wyszukiwanie zachowuje bazowy widok. Bez kontekstu kopii dotychczasowy host,
wyniki, zgody i diff pozostają na starej ścieżce.

Testy P3: `runnerDrafts.test.ts` (przez rzeczywisty runner, MCP i publiczne delegate).
Obrazy testowane z kontrolowanym requestUrl i canvasem, bez sieci; pozostałe writery
oraz odczyty pamięci, todo i manager poczty wykonują rzeczywisty kod.


### 2.4.7 P4 — pojedyncza decyzja prowadzącego

Barrel eksportuje `createSubagentChangesTool(review)` i `createDraftReviewHost(app)`.
Narzędzie jest zarejestrowane w manifeście delegacji i produkcyjnym runtime (P5). Fabryka
od M4 F2d publikuje płaski obiekt, a ścisły oneOf list/accept/reject
(additionalProperties:false) pozostaje wewnętrznym walidatorem. Argumenty
są unknown do walidacji i nie dopuszczają all, force, ścieżki, treści ani znaczników
_invocation. Brak zaufanego kontekstu zawsze odmawia. List/reject nie pytają o zapis, ale w trybie autonomii `all` przechodzą przez bramkę `approvalManager.requestApproval` (osobno `subagent_changes.list` i `subagent_changes.reject`).

MCP rozpoznaje wyłącznie built-in `subagent_changes` i przekazuje surowe argumenty
plus osobny `BuiltinToolExecutionContext.draftReview`. Prywatny helper
`draftReviewApproval.ts` wymaga pełnego origin prowadzącego, odrzuca subRunContext,
głębokość suba i host overlay. Przy każdej kontroli pobiera aktualny profil agenta.
Sprawdza oś narzędzia przeglądu, źródłowego writera i rzeczywistej operacji oraz
PermissionSystem na niezmienionej kanonicznej ścieżce. Rodzice pliku wymagają
create_folder. Yolo pomija okna, nigdy dostęp ani konflikt. Zgoda używa tego samego
PermissionSystem.requiresApproval i ApprovalManager co zwykłe writery; potem
DiffModal. Helper współdzieli też pamięć odmów MCP: równoległe odrzucone przyjęcia
nie otwierają następnych okien. Zgoda sesyjna pozostaje ograniczona do tekstowego write, bez binariów,
usuwania i folderów. Odczyty do podglądu są fail-closed. Anulowanie tury blokuje
późne approve. Wszystkie inne narzędzia pozostają na poprzedniej gałęzi MCP.

Host review ma wyłącznie jawne metody I/O. Tekst nadpisuje przez process z kontrolą
świeżej treści w callbacku, nowe pliki przez create/createBinary; binaria przez
modifyBinary (ukryte: adapter.writeBinary), usunięcia plików z indeksu przez `FileManager.trashFile` (ustawienie Obsidiana
„Usunięte pliki”: kosz systemowy, `.trash` albo trwale; od 2.5.1, wcześniej zawsze kosz systemowy),
ukryte przez kosz adaptera; bajty do odzyskania zapisuje checkpoint przed operacją, również gdy
propozycja żądała permanent. Przed destrukcyjną operacją host woła checkpoint, który
utrwala bieżące bajty jako recoveryBlob w manifeście decyzji; zdarzenia hosta i ponowny
odczyt wykrywają obserwowalne wyścigi. Niezgodność daje recovery-required ze wskazaniem bloba. `adapter.process` w obecnych deklaracjach API obsługuje ukryty tekst;
nie zmienia to starego WriteTool ani jego fallbacków opisanych wyżej.
Granica optymistyczna binariów/usunięć i metadanych ukrytych plików jest szczegółowo
opisana w `modules/vault-drafts/CLAUDE.md`. Adapter magazynu dostarcza P5.
Testy P4: `SubagentChangesTool.test.ts`; dotychczasowe asercje pozostają bez zmian.


### 2.4.7 P5 — aktywacja

`initializeVaultDrafts({storage, vault, hasher, registry, clock?})` odtwarza magazyn,
podpina projekcję rejestru, tworzy SubRunDrafts/DraftReview i zwraca narzędzie
`subagent_changes`, issues, flush i dispose. `desktopDraftPorts(app)` waliduje
zdolności filesystemu i dostarcza prywatny DesktopDraftStorage oraz review/view I/O.
Od F2n composition root rejestruje definicje od razu, a wykonanie delegacji i przeglądu
czeka na wspólną bramkę restore + początkowego GC (po `_ready`). Narzędzie
należy do manifestu delegation i tej samej grupy osi uprawnień agents.

Wyniki z kopią dodają draftSummary, draft_id i instrukcję subagent_changes; zwrotki
bez kopii pozostają bez dodatkowych pól. Manager utrzymuje wejścia aktywnego planu
i dostępnych kontynuacji, zwalnia je po zamknięciu i uruchamia GC rozstrzygniętych
kopii. Retencja rejestru nie jest retencją magazynu. Błąd recovery jest raportowany
w Notice i logu, bez wznawiania modeli.
Testy aktywacji: `vaultDraftRuntime.test.ts` i przypadki P5 `runnerDrafts.test.ts`.

Gdy inicjalizacja magazynu zawiedzie, composition root przekazuje rozłączny stan
`{kind:'unavailable'}` zarówno do `createDelegateTool`, jak i `createSubAgentTool`. Writer suba odmawia przed modelem, zwykły sub
odczytowy i pozostałe narzędzia głównego agenta nadal są dostępne. Historyczne
wywołania testowe bez DI zachowują stary kontrakt. Produkcyjne `delegate` oraz wewnętrzny
`delegate` tworzony przez `sub_agent` dostają ten sam runtime albo unavailable; kontroluje
to scenariusz harnessu 75 po pełnym boocie pluginu.


### 2.4.7 — poprawki recenzji 1

`vault_path_validator`, PermissionSystem i AccessGuard bezwarunkowo odmawiają wejścia
w `.pkm-assistant/subagent-drafts/`, również z admin_access/allowProtected.
Listing adapterowy i Vault API filtrują ten namespace przed zwrotem; walker nie wchodzi
do niego. Dedykowany runtime przeglądu korzysta z własnego portu, poza narzędziami treści.
Testy `AdminVaultTools.test.ts` obejmują list/read/write/delete/create_folder administratora
oraz publiczne MCP i ponowny odczyt nietkniętego manifestu.

Listing kopii przenosi `status:'ambiguous-input'` i `sources` z zamrożonych warstw,
zarówno przez Vault API, jak przez adapter administratora. Filtr uprawnień nadal działa
na tych samych logicznych ścieżkach. Test A/B → C w `runnerDrafts.test.ts` czyta wynik
publicznego list i read, a nie wewnętrzny model widoku.

P4 migracji epoki: DelegateTool przenosi opcjonalne `sessionEpochFailure` z zaufanego
origin przez parser schematu memory (`unknown`, maskowanie, zamrożona kopia).
Niepoprawne dane są pomijane; przy potwierdzonej epoce diagnostyka nie jest przenoszona.

`obsidian_app` is an opt-in built-in tool registered only when the plugin setting is enabled; its `app` manifest is filtered by the same flag. The setting defaults off and changes take effect after plugin reload. The workspace port and serialization live in `modules/obsidian-app`; `app.state` has no vault target and `app.open` is checked against the requested vault path. Fresh agents have the group disabled.

## Mobile M1 P1 - granice desktopu

Composition root nie inicjalizuje `desktopDraftPorts` na mobile i przekazuje obu
narzędziom (`delegate`, `sub_agent`) runtime adapterowy z F2b oraz `isMobile`;
`{ kind: 'unavailable' }` pozostaje wyłącznie po błędzie inicjalizacji.
Nie ma fallbacku zapisu do żywego vaulta. Czytający subagent nadal działa.
`SettingsContent` na mobile od razu wybiera import JSON z pliku, bez czytania
`process` ani `fs`. `ExternalMcpManager` odmawia stdio czytelnym komunikatem i18n
przed importem SDK lub fabryką klienta, także dla preview i autostartu. HTTP pozostaje
na istniejącej ścieżce. `ObsidianAppTool` dostaje null zamiast portu Electron na mobile;
state/open pozostają dostępne. Odmowa screenshot ma tekst PL/EN tylko na mobile,
a desktop zachowuje kod i treść `screenshot_disabled`. Kolejność kontroli wykonawcy
pozostaje bez zmian, MCP odmawia przed zgodą i dostępem do hosta.
Testy: `SettingsContent.mobile.test.ts` (przycisk i import pliku kontra automatyczny
odczyt desktopowy), `ExternalMcpManager.test.ts` (stdio connect/preview/autostart,
HTTP, oba języki), `ObsidianAppTool.test.ts` (MCP i bezpośrednia odmowa, brak zgody
oraz portu), `runnerDrafts.test.ts` (delegate i kontynuacja sub_agent, odmowa PL/EN,
odczyt bez kopii i niezmieniony plik), `src/main.mobile.test.ts` (podłączenie produkcyjne).

## Mobile M1 P2 - delegacja a modele urządzenia

Nowa delegacja (builtin worker/explorer, generyczna, własny sub, szablon) przechodzi
przez wspólny `createModelForRole`: opt-in `useDeviceModels` ignoruje nadpisania
agenta i konfiguracji suba. Sam argument `delegate` nie zawiera wyboru modelu.
Kontrakt kontynuacji pozostaje: sprawdzamy dostępność zamrożonej pary, przekazujemy
ją szóstym argumentem resolvera, a nie jako sztuczne nadpisanie agenta. Dzięki temu
zmiana domyślnego modelu urządzenia nie podmienia modelu istniejącej rozmowy.
Niedostępny model nadal zamyka wątek i kieruje do nowej delegacji.
Test `SubAgentTool.test.ts` uruchamia kontynuację prawdziwym runnerem przy opt-inie
oraz innym domyślnym modelu; sprawdza model wykonania i powrót wątku do idle.


## Mobile M4 F2 - porty i inicjalizacja kopii

Barrel eksportuje `mobileDraftPorts(app)`, wybierane wyłącznie przez
`Platform.isMobile` w composition root. Granica sprawdza siedem metod magazynu:
list/readBinary/writeBinary/rename/remove/stat/mkdir. Host review jest wspólny
z desktopem: używa Vault API i adaptera, bez Node/Electrona; operacje review
zachowują istniejące wymagania process/create/trash, bez niezabezpieczonych fallbacków.
SHA-256 pochodzi z Web Crypto. Desktop zawsze używa `desktopDraftPorts`, również
przy niedostępnym Node odmawia zamiast wybierać magazyn adapterowy.

Opcjonalny port `storagePresent` w `initializeVaultDrafts` służy tylko mobilnemu
sprawdzeniu korzenia. Wyłącznie potwierdzony brak (`stat === null`) pozwala
utworzyć pusty store bez restore i początkowego GC: jeden stat, zero zapisów.
Nie jest to cache istnienia: dalsze operacje i GC używają zwykłego adaptera.
Istniejący katalog przechodzi pełne restore i GC przed dopuszczeniem delegacji;
błąd stat/restore trafia raz do Loggera, start pozostaje udany, a writer dostaje
odmowę i18n. Czytanie i rozmowa pozostają dostępne. Mobile nie pokazuje notice
przy starcie dla niedostępnego runtime; desktop zachowuje dotychczasowy notice.

Testy `src/main.mobile.test.ts`: produkcyjny start, licznik operacji, brak Node,
brak każdej metody portu, awaria stat/restore, zachowany desktop i brak fallbacku.
Dawny test „mobile pomija vault i rejestruje tylko delegate/sub_agent” zastąpiono
asercją jednego stat oraz rejestracji subagent_changes razem z delegacją.
`runnerDrafts.test.ts` używa syntetycznego adaptera i sterowanego modelu:
write/continuation, nietknięty vault, list, restart, accept/reject z literalnymi
bajtami i podglądem, read-only oraz odmowy PL/EN przy niedostępnym runtime.

Przegląd kodu UI F2b: `chat/chat/draftPresentation.ts` to projekcja danych,
`chat/chat/subTaskStrip.ts` otwiera szczegóły przez click, a ApprovalModal i DiffModal
mają przyciski click i telefoniczne reguły M3 U4 w `src/styles.css` (48 px,
przewijanie, zawijanie treści). Nie znaleziono blokady przyjęcia/odrzucenia dotykiem;
nie jest to wynik próby na fizycznym ekranie i nie wymaga zmiany UI w F2b.

Uwaga poza zakresem F2b (z kodu, bez pomiaru ekranu): pasek drzewa nie gwarantuje
celów dotyku 44 px - `src/styles.css:1453` ustawia min-height:0 chipów,
a `src/styles.css:1500` daje toggle min-width:29px. To kandydat do późniejszej
poprawy wygody, nie blokada przycisków przyjęcia/odrzucenia w modalach.

## Mobile M4 F2d - schematy dostawców i walidacja argumentów

Schemat wystawiany modelowi jest płaskim obiektem z `type: 'object'` i `properties`.
Na najwyższym poziomie nie umieszczamy `oneOf`, `anyOf`, `allOf`, `not`, `if`,
`then`, `else` ani `$ref`; `required` wskazuje wyłącznie istniejące pola.
Ścisła walidacja zależności pozostaje wewnątrz narzędzia. Reguła dotyczy obu
platform, ponieważ ten sam schemat trafia do dostawców z desktopu i telefonu.

`subagent_changes` publikuje sześć pól, `additionalProperties:false` i wymagane
`action`. Opis PL/EN wyjaśnia zależności akcji, a prywatny `oneOf` zachowuje odmowy
`invalid_args`, wzorce identyfikatorów/kursora, zakres rewizji oraz zakaz dodatkowych
pól. Pola obu schematów powstają ze wspólnych definicji. `delegate` przenosi tylko
warunek `not(tasks + context_mode)` do istniejącego walidatora; dotychczasowy opis
parametru już wyjaśnia to wykluczenie. Wykonanie obu narzędzi pozostaje bez zmian.

Strażnik `F2d provider schema guard` w `src/main.mobile.test.ts` uruchamia produkcyjny
start desktop/mobile z włączonymi modułami opcjonalnymi (komunikator i Obsidian App).
Bada wszystkie definicje z `ToolRegistry.getToolDefinitions()`, bez własnej listy
narzędzi. Osobny `F2d provider boundary` przepuszcza produkcyjne `subagent_changes`
przez `buildRequest` wszystkich dziewięciu dostawców, w obu trybach strumienia;
sprawdza także rzeczywiste `mapTools` Anthropic i deklarację Gemini. Weryfikuje typ,
komplet sześciu pól oraz zachowanie całego schematu z opisami i ograniczeniami.
Nie dodajemy napraw schematu w dostawcach. Obecny kod OpenAI-compatible oraz Ollama
przekazuje parametry bez konwersji; repo nie implementuje konwersji OpenAI strict.

`SubagentChangesTool.test.ts` zawiera tabelę 34 przypadków, sprawdzoną także przed
zmianą: list/accept/reject, brakujące i nadmiarowe pola, zależne identyfikatory,
typy i granice rewizji, scope/cursor. Asercje odmów sprawdzają pełny wynik wykonania,
a poprawne decyzje także bajty pliku i stan kopii. Dotychczasowe asercje zależności
schematów przeniesiono na wykonawców, ponieważ to oni nadal egzekwują te same
odmowy. Pełna droga F2b pozostaje sprawdzana w `runnerDrafts.test.ts`.

## Mobile M4 F2e - obserwacja startu magazynu

`initializeVaultDrafts` przyjmuje opcjonalny synchroniczny `onProgress`, który
nie może rzucać, z eksportowaną unią `DraftStartupProgress`: presence przed sondą,
restore z wynikiem sondy, cleanup z wynikiem sondy i liczbą issues. Zwraca też
`present: boolean | undefined` (undefined bez sondy). Callback jedynie obserwuje
istniejące kroki; nie dodaje await, I/O, retry ani nowej obsługi wyjątków.
Composition root dodaje etapy not-started, registry (brak rejestru), ports oraz
register (F2f). Ready oznacza ukończony start magazynu i udaną rejestrację wszystkich
trzech narzędzi: subagent_changes, delegate i sub_agent. Wyjątek rejestracji zapisuje
register i referencję błędu, po czym propaguje tę samą wartość jak przed diagnostyką.
Awaria magazynu nadal rejestruje narzędzia delegacji; udana rejestracja po takiej
awarii nie zastępuje etapu awarii przez ready. Dotyczy to też ponownej próby
z zachowanym runtime: available może pozostać true przy etapie ports.
F2f przy starcie zachowuje wyłącznie referencję unknown do złapanego błędu.
Name/code czyta dopiero komenda diagnostyki, a raport waliduje je istniejącym
słownikiem D2. Nowa obserwacja nie odczytuje żadnych pól błędu podczas startu;
dotychczasowe przekazanie do loggera i wszystkie operacje I/O pozostają bez zmian.

Cleanup oznacza pierwsze prune/collectResolved/oczekiwanie na pending, a od F2n
podpięcie rejestru dopiero po ich zakończeniu. Dotychczasowy catch asynchronicznego collectResolved pozostaje:
loguje awarię, ale nie odmawia startu. Taka awaria nadal kończy się ready;
nie dodajemy nowego trybu awarii ani Notice. Sprzątanie stagingu należy do restore.
Mobile nie pokazuje nowego Notice, desktopowy Notice pozostaje bez zmian.

Odmowa mobile PL/EN mówi teraz, że zapisy przez kopie nie uruchomiły się na tym
urządzeniu, i wskazuje istniejącą komendę diagnostyki. Nazwa komendy i odmowa
korzystają ze wspólnej wartości w każdym słowniku i18n. Rozmowa i zadania tylko
do odczytu działają dalej; tekst desktopowy oraz kolejność bramek bez zmian.

`vaultDraftRuntime.startup.test.ts` sprawdza literalne ślady portu obu platform
oraz adaptera mobile dla pustego magazynu i jednej zamkniętej pending kopii,
a także rzeczywiście odtworzoną propozycję. Ślady porównano z runtime sprzed F2e
(6fff56f): w F2e były identyczne. F2k zachowuje 1 operację dla pustego namespace,
a koszt jednej propozycji nowego pliku z pustym stagingiem obniża z 23 do 9,
bez zapisów przy starcie.
`src/main.mobile.test.ts` sprawdza zapis raportu przez produkcyjny start/komendę;
`runnerDrafts.test.ts` zachowuje odmowę PL/EN przez rzeczywiste narzędzia delegacji.

## Mobile M4 F2g - host kopii bez przejścia vaulta

Oba porty produkcyjne (`mobileDraftPorts`, `desktopDraftPorts`) przekazują teraz
`DraftViewIO.index`, budowany przez prywatny `createDraftFileIndex(app)` w
`draftFileIndex.ts`. To synchroniczny port get/files i leniwych dzieci folderu,
bez adaptera, Node ani wynoszenia żywych TFile do narzędzi. Rozmiar i mtime bazy
pochodzą z TFile.stat. Samo składanie portu nie wylicza nawet listy plików.

`draftHostIndex.ts` od F2i odtwarza pełną migawkę w RAM przy utworzeniu hosta
oraz po każdym udanym write/mkdir. To ten sam porządek co historyczny refresh/walk:
synchroniczny list/stat z indeksu i resolvedChanges, ambiguous przed plikami,
potem foldery z zejściem w głąb, na końcu brakujące foldery techniczne w kolejności
dopisania. Dzieci powstają z kolejności wpisów migawki, bez ukrytych ścieżek.
Nie ma przyrostowego księgowania rodziców, blokad ani promocji folderów.
getAbstractFileByPath, children, getRoot, getFiles i getMarkdownFiles czytają tę samą
migawkę; zmiany indeksu lub innych hostów są widoczne dopiero po odświeżeniu.
Nieudana operacja nie publikuje nowej migawki. Techniczni rodzice zapamiętani przed
błędem mkdir trafiają do niej dopiero przy następnym udanym odświeżeniu tego hosta;
nowy host ma własny pusty zbiór folderów technicznych, jak historyczny kod.

Wariant pełnego przejścia w pamięci wybrano dla zgodności ze starym algorytmem.
Koszt CPU i RAM rośnie z liczbą wpisów indeksu (dodatkowo sortowanie dzieci folderów);
praca nad zmianami obejmuje ich przodków. Nie ma I/O adaptera zależnego od rozmiaru
vaulta, timerów ani cache'u między hostami. Jawny search lub rekursywny list nadal
może przetwarzać szeroki zakres zgodnie z kontraktem tych narzędzi.

Ukryte ścieżki są poza indeksem. `prepareSubToolExecution` przekazuje requestedPaths
z argumentów ścieżkowych; host przygotowuje ich stat i rodziców przed synchronicznym
wykonaniem narzędzia, po tej samej kanonizacji ścieżki. Błędne/prywatne argumenty
pozostają do dotychczasowej walidacji narzędzia. Bezpośredni konsument hosta z indeksem,
który potrzebuje synchronicznego get dla ukrytego celu, musi podać go w requestedPaths.
Adapter czyta/listuje leniwie tylko żądany zakres; po zapisie ukryty wpis jest od razu
widoczny dla get. Jak wcześniej, ukryte wpisy nie trafiają do children ani getFiles,
a prywatny magazyn jest odmawiany i pomijany w listingach, także dla administratora.

Metadane są wczytywane wyłącznie z metadataFolder, również dla jego ukrytych wpisów.
Od F2j każde odświeżenie porównuje stat i pochodzenie propozycji plików w tym
poddrzewie migawki. Wczytuje nowe/zmienione metadane, usuwa cache znikających
plików, tombstones i niejednoznaczności, również po mutacji przez drugi host.
Niezmienione wpisy nie powodują ponownego read. ArtifactStore.forHost dostaje dodatkowo
enumerację Markdown ograniczoną do swojego poddrzewa, więc jego wewnętrzny filtr
nie dodaje kolejnej enumeracji całego indeksu. Publiczny host narzędzia nadal zwraca
pełne getMarkdownFiles. I/O metadanych artefaktów jest proporcjonalne do ich folderu;
CPU budowy migawki obejmuje cały widoczny indeks, jak opisano wyżej.

Granica świeżości: Obsidian może jeszcze nie widzieć zewnętrznej zmiany na dysku.
Dotyczy to synchronicznego istnienia, listingu i metadanych. Treść oraz first-touch
nadal pochodzą z adaptera; sekwencja stat -> bajty -> stat i kontrola integralności
pozostają bez zmian. Nie ma obejść ani cache'u między biegami. Historyczne DI bez
index nadal uruchamia pełny walker i refresh; produkcja obu platform zawsze daje index.

Przegląd całej drogi: weryfikacja efektów runnera pyta view.stat wyłącznie o cele,
summary projektuje manifest, a prune/collectResolved/collectOrphans obejmują rejestr
biegów i prywatny namespace kopii. Nie przechodzą bazowego vaulta; ich koszt nadal
zależy od liczby kopii i blobów. Format, DraftStore, review i uprawnienia są nieruszone.

Testy F2g w runnerDrafts.test.ts: prawdziwy delegate -> runner -> MCP i porty obu
platform, dwa syntetyczne rozmiary vaulta, create/patch/read+list, literalne liczniki,
bajty i pola manifestu; pomiar obejmuje weryfikację efektów i flush sprzątania.
Testy F2g w subToolExecution.test.ts porównują oba hosty i przypinają wyniki
odczytu/listingu/search/zapisów/artefaktów, ukrytego get/adaptera, poprzedników,
tombstones, ambiguous A/B, synchronicznych aktualizacji i folderów technicznych,
także kolizji pliku przodka z potomkiem oraz technicznego folderu nad tombstone.
Dodatkowo mierzą listing 50/500 plików, metadane przy 30/3000 obcych plików oraz
sprawdzają first-touch przy nieaktualnym indeksie. syntheticVaultIndex jest wyłącznie
syntetyczną atrapą indeksu w testach; nie zastępuje produkcyjnego składania portów.

F2h: projekcja dołącza foldery techniczne po drzewie propozycji, jak dawny refresh.
Tombstone nadal blokuje potomne propozycje, ale nie techniczne foldery; te zachowują
kolejność utworzenia także pod tombstone. Nieudane mkdir zachowuje poprzedni widok
synchroniczny: nowa migawka powstaje dopiero po walidacji całej operacji i udanej
mutacji jawnego folderu. Historyczny adapter może nadal widzieć technicznego rodzica
zapamiętanego przed odmową mkdir; nie oznacza to opublikowania go w widoku hosta.
Poprawki dotyczą obu platform, bez dodatkowego I/O ani skanowania vaulta.

Testy F2h w `subToolExecution.test.ts` przypinają literalnie oba warianty folderu
technicznego pod tombstone, widok po odrzuconym mkdir oraz kolejność dzieci roota
i folderu z propozycjami. Oczekiwania odtworzono na pełnym kodzie f5f13b6, łącznie
z ówczesnym DraftView.list; testy porównują też obecną ścieżkę bez indeksu.
`draftFileIndex.test.ts` podaje produkcyjnemu portowi nieprzefiltrowaną atrapę vaulta
i sprawdza osobno get/files/children, w tym segmenty z kropką i prywatny magazyn.


F2i: `draftHostProjection.test.ts` wykonuje 500 deterministycznych sekwencji po
6-12 operacji, w 20 partiach. Porównuje sukces/kod odmowy, pełne get z dziećmi,
root, getFiles/getMarkdownFiles i adapter.exists/stat/list po każdej operacji,
także nieudanej. Sekwencje obejmują zamrożonych poprzedników i niezależną
niejednoznaczność. Trwałe hosty wykonują identyczne operacje na dwóch równoważnych
widokach; świeży host i wyrocznia czytają ten sam store, draft ID oraz poprzedników.
Wyrocznia używa starego walkera bez indeksu i niezależnej kopii listingu f5f13b6
ze stat per dziecko, więc nie dzieli optymalizacji DraftView.list. Przy błędzie
asercja podaje ziarno i sekwencję. Pięć literalnych reprodukcji recenzji uruchamia
obie ścieżki, a osobny test sprawdza granice migawki. Pomiar 20000 plików w 3700
folderach raportuje czas tworzenia i odświeżenia po mutacji, bez progu czasowego;
sprawdza 0 operacji adaptera przy tworzeniu i 4 stat całego create z odświeżeniem.
Liczniki runnera F2g oraz asercje F2g/F2h pozostają bez zmian.

## Mobile M4 F2j - dwa hosty wspólnego widoku

Przygotowanie ukrytego celu rejestruje tylko ścieżkę i jej ukrytych rodziców.
Asynchroniczny refresh odczytuje każdy z tych celów raz przez `DraftView.statBase`,
czyli port vaulta bez nakładki. Dopiero na tę bazę nakłada aktualne resolvedChanges.
Anulowana propozycja nie wraca z cache, a zmiana stat ukrytego pliku na dysku
staje się widoczna po udanej operacji tego hosta. Punkty odświeżenia nie zmieniły
się: start oraz await po udanym write/mkdir, nigdy po odmowie mutacji.
Koszt I/O wynosi jeden stat na unikalną przygotowaną ścieżkę/ukrytego rodzica
przy każdym odświeżeniu, bez listowania ukrytych drzew i bez przejścia vaulta.
Host bez takich celów zachowuje dotychczasowy koszt.

Indeks przechowuje dodatkowo relacje rodzic-dzieci z ukrytymi wpisami, używane
wyłącznie do enumeracji metadanych pod metadataFolder. Publiczne children/getFiles
nadal pomijają ukryte wpisy. Początkowy listing przygotowuje bazowe ukryte artefakty;
dalsze odświeżenia biorą ścieżki z migawki, w tym nowe propozycje innych hostów.
Odciski wersji obejmują stat i rozwiązane pochodzenie, więc wycofanie propozycji
do bazy albo podmiana propozycji o tej samej długości unieważnia cache.
Nie dodajemy listingu metadanych przy każdym zapisie ani odczytu obcych plików.

`draftHostProjection.test.ts` dodaje 300 deterministycznych sekwencji dwóch hostów
na jednym DraftView oraz dwóch starych hostów na równoległym widoku. Po każdym
kroku porównuje wynik operacji i oba hosty: get/children, getFiles/getMarkdownFiles,
adapter.exists/stat/list i metadane. Przeplot zawiera ukryte cele przygotowane
w obu hostach, anulowanie propozycji, zmianę ukrytej bazy, dodanie/zmianę/usunięcie
artefaktów i tombstones, zarówno w widocznym, jak i ukrytym metadataFolder.
Wyrocznia zachowuje stary walk i niezależny listing ze stat per dziecko.
Sześć testów literalnych (trzy przypadki na obu ścieżkach) przypina anulowaną
ukrytą propozycję, metadane zmienione przez drugi host oraz zmianę ukrytej bazy
z zachowaniem starej migawki po odrzuconym zapisie.

Dwa testy kosztu (30/3000 obcych plików) dla przygotowanego `.hidden/data.md`
mierzą 2 stat na start, 5 stat przy create pliku w root oraz 6 stat + 1 read
przy modify ukrytego pliku, bez list. Pomiar tej samej sekwencji na cee4d99:
2, 3 oraz 5 stat + 1 read. Przyrost create to dwa ponowne stat (cel i rodzic);
przy modify to jeden dodatkowy stat bazy celu, bo rodzic był już czytany wcześniej.
Liczniki runnera bez ukrytych celów pozostają 104/123/8 mobile i 4/6/1 desktop
dla obu rozmiarów. Mutacje wyłączające ponowny odczyt ukrytej bazy oraz
ograniczające odświeżenie metadanych do lokalnego celu są wykrywane przez
generator (ziarno 15867904, odpowiednio krok 6 i 4) oraz testy literalne.


## Mobile M4 F2k - magazyn kopii: jeden skan i termin ważności pokwitowań

Runtime obu platform scala zdarzenia thread:closed/task:finished/task:plan/draft:changed:
jeden aktywny przebieg i jedna flaga oczekującego, bez kolejki N identycznych zadań.
Prune nadal zwalnia referencje; store decyduje w RAM, czy potrzebny jest skan.
`flush()` czeka także na przebieg dołączony w trakcie oczekiwania. Błędy GC nadal
mają log i nie odmawiają startu. Runtime przekazuje store predykat ochrony biegu
waiting/running, planu z dowolnym takim biegiem oraz niezamkniętego wątku.
Od F2l reguły `keepPlan` i `keepThread` są wspólne dla tego predykatu i
`SubRunDrafts.setRetention`; zakończony własny bieg i zamknięty własny wątek nie
odbierają ochrony żywego planu. Plan kopii pochodzi z trwałego manifestu, z fallbackiem
do metadanych biegu dla starszych wywołań. Przy starcie wygasają tylko pokwitowania
starsze niż 30 dni według updatedAt, sealed, payloadCollected, wyłącznie
accepted/rejected, bez recoveryBlob, powyższej ochrony i referencji RAM, po czystym
skanie i przy rozpoznanym układzie. Każdy pozostający manifest chroni też trwałymi
inheritedFrom wszystkich wskazywanych przodków; store usuwa następników przed
poprzednikami w ramach tego samego skanu. Szczegóły granic zegara, bezpieczeństwa
i przerwań: `../vault-drafts/CLAUDE.md`.
Desktop wymaga dodatkowo rmdirSync do usuwania pustych katalogów; mobile używa
opcjonalnego rmdir adaptera wyłącznie przy GC katalogu. Brak tej zdolności nie
zmienia uruchamiania ani zapisu kopii, ale pozostawia katalog do ponowienia.

`vaultDraftRuntime.gc.test.ts`: 1/20 pokwitowań na obu portach, seria 10 zdarzeń
z barierą podczas skanu, oczekiwanie flush, żywy bieg/wątek oraz literalne odpowiedzi
narzędzia list/accept/reject po wygaśnięciu. `runnerDrafts.test.ts`: pełny
MCP -> delegate -> runner -> write przy 1/20 pokwitowaniach: 11 wywołań portu
w obu przypadkach i na obu platformach (wcześniej 59/458), mobilny adapter 54
(wcześniej 129/756). Pomiar kończy się po zakończeniu runnera i flush, przed
kontrolnym odczytem propozycji. Desktopowe liczby portu obejmują też fs, podczas
gdy licznik adaptera desktopu mierzy wyłącznie bazowy vault.

F2e: jedna pending propozycja kosztuje 9 zamiast 23 wywołań adaptera mobile;
pusty namespace nadal 1. F2g: 104/123/8 spada do 62/75/2 mobile dla
create/patch/read-list; desktopowe 4/6/1 wywołań adaptera pozostaje bez zmian.
Testy zachowują literalne ślady i pełne asercje treści, bazy i przeglądu.
F2l w `vaultDraftRuntime.gc.test.ts` rezerwuje rzeczywisty plan: pokwitowanie
zamkniętego węzła zostaje przy następniku running albo waiting, a wygasa po końcu
planu. Każdy wariant sprawdza listę plików na obu portach po starcie przy dniu 31.
Liczniki startu i delegacji F2k pozostają bez zmian; graf ochrony nie dodaje odczytów.
Nie zmieniono hosta kopii, schematów, uprawnień ani odpowiedzi review.
Próba fizycznego urządzenia nadal potrzebna do oceny czasu startu i trwałości
przy ubiciu procesu; test pamięciowy nie modeluje zachowania CapacitorAdapter.

## Mobile M4 F2m - menu suba bez przeglądu kopii

Na obu platformach definicję `subagent_changes` usuwa wyłącznie `_getTools`
w runnerze. `filterByAgent` prowadzącego i zwrotka delegacji z instrukcją
przeglądu pozostają bez zmian. Ukrycie definicji porządkuje menu, a granicą
bezpieczeństwa pozostaje egzekucyjna odmowa: whitelista suba, `draftReviewContext`
i `SubagentChangesTool`. Nie zmieniono zgód, diffów, uprawnień ani list/accept/reject.

Sukces writera w `overlay-write` dostaje obok `vault_effect` pole `draft_note`
(`subagent.draft.proposal_note`, PL/EN): zapis jest propozycją do decyzji agenta
zlecającego, sub nie zatwierdza jej sam. Wspólne miejsce w MCP obejmuje wszystkie
writery treści; zapis live i edytowalna rama suba zachowują dotychczasowy kontrakt.
Testy F2m w `runnerDrafts.test.ts` sprawdzają rzeczywiste żądania modelu przez
publiczne delegate/sub_agent, dziedziczenie whitelisty, zamrożenie narzędzi wątku,
odmowy zgadniętej nazwy bez skutków oraz tekst po zapisie i przegląd prowadzącego.


## Mobile M4 F2n - skan kopii poza startem pluginu

Obie platformy mają jedną ścieżkę. Przy pierwszym uruchomieniu
`src/main.initializeVaultDraftRuntime` sprawdza porty i wykonuje istniejącą
mobilną sondę obecności (1 stat, zero zapisów), po czym
rejestruje definicje. Desktop nie ma sondy i wykonuje tu 0 operacji portu.
Koszt do powrotu z tej metody jest identyczny dla 0/1/20 pokwitowań. Po ustawieniu
`_ready` composition root wywołuje idempotentne `DraftStartupTask.start()`.
Sam skan nie używa timera ani uruchamiania na żądanie pierwszego konsumenta.
`initializeVaultDrafts` pozostaje pełnym asynchronicznym inicjalizatorem; jego
bezpośredni, zaufani użytkownicy muszą awaitować wynik jak wcześniej.
Przy pierwszym uruchomieniu otrzymuje zapamiętany wynik sondy, więc nie powtarza
I/O obecności. Przy zastąpieniu zadania sonda czeka na poprzednika, jak opisano niżej.

Jedna obietnica `DraftStartupTask.ready` obejmuje restore, pierwsze GC i obsługę
wyniku w composition root. Magazyn, persistence, drafts i review nie są publikowane
przed końcem tego przebiegu. Restore przekazuje skan pierwszemu GC tak jak F2k;
issues nadal blokują GC przez cały runtime. Rejestr dostaje store po GC i emituje
`draft:changed`, by odświeżyć także kopie bez powiązanego zadania w RAM.
F2o podpina subskrypcje thread:closed/task:finished/task:plan/draft:changed po restore,
ale przed pierwszym collect. Zdarzenie podczas GC ustawia requested i powoduje
kolejny przebieg przed otwarciem bramki. Własna emisja draft:changed po attach
odświeża projekcje, lecz nie zleca GC; liczniki F2k pozostają bez zmian.
Dalsze zdarzenia nadal mają jeden aktywny przebieg GC i jedną flagę oczekiwania.

Mapa konsumentów:

| Konsument | Granica gotowości |
|---|---|
| `delegate`, wszystkie akcje `sub_agent`, także kontynuacje i plany | Executor czeka na ready przed uruchomieniem istniejącej fabryki runnera; getter deps odczytuje końcowy SubRunDrafts albo dawny stan unavailable. |
| `SubRunDrafts.open/recordLive/prune`, RunDraft, hosty i widoki runnera | Dostępne wyłącznie przez gotowy runtime, z delegacji dopuszczonej po bramce. |
| `subagent_changes` list/accept/reject | Fasada list/decide czeka na ready; nie publikuje częściowej ani pustej listy po błędzie. |
| `DraftReview`, persistence, bloby i store | Surowe obiekty pozostają lokalne do zakończenia inicjalizatora; późniejsi konsumenci dziedziczą tę granicę. |
| `registry.attachDraftStore`, GC zdarzeń | Subskrypcje po restore, przed pierwszym GC; podpięcie store po GC. Ochrona czyta aktualny rejestr, zdarzenia w czasie GC żądają kolejnego przebiegu. |
| Pasek czatu, `draftPresentation`, SubAgentBlock i szczegóły | Niezależne synchroniczne projekcje RAM/historii. Nie wykonują decyzji ani I/O. Podpięcie po GC i `draft:changed` dostarczają końcowy stan, bez await w renderowaniu zwykłej rozmowy. |
| ApprovalModal i DiffModal | Powstają dopiero w review po przejściu fasady list/decide. |
| Zwykłe MCP read/list/write i tura prowadzącego | Niezależne: używają live vaulta, nie runtime kopii. Ścieżka odczytu podsumowań przy renderowaniu czatu też nie czeka. |
| Diagnostyka | Niewystartowane zadanie: migawka od razu. Rozpoczęte: ready lub limit 5 s, następnie aktualna migawka. Abort/unload przerywa czekanie i usuwa timer. Słownik i statusy F2f bez zmian. |
| Unload i flush | Unload zamyka task przed zatrzymywaniem delegacji; zwalnia ready i sygnał stopped. Flush gotowego runtime czeka na kolejne GC, ale zamknięcie przerywa oczekiwanie. |

Awaria skanu loguje dotychczasowy błąd i zachowuje notice desktopu oraz odmowę
writera obu platform. Mobilna rozmowa i odczyt pozostają dostępne. Nieudane review
już oczekujące na bramce dostaje istniejący read_error; po awarii definicja review
jest usunięta jak przy dawnym nieudanym starcie. Issues zachowują recovery_error.
Błąd rejestracji nadal propaguje i pozostaje etapem register również po skanie.
Sam skan nie rejestruje ponownie narzędzi po `_ready`.

`draftStartupTask.ts` sprawdza zamknięcie przed i po każdej operacji storage,
a na mobile także wewnątrz wieloetapowych operacji portu, przez wąski adapter.
Wznowiony po unload odczyt nie uruchomi publikacji naprawy, sprzątania stagingu
ani GC; nie podpina rejestru i nie wyświetla notice. Obietnice pracy mają odbiorcę
odrzucenia. Nie da się cofnąć operacji adaptera już rozpoczętej przed unload;
pozostaje ograniczenie rename z F2a. Nowy plugin dostaje nową bramkę i port.

F2o rozdziela ready/stopped (natychmiastowe zwolnienie konsumentów) od drained()
(faktyczny koniec pracy startowej i wszystkich rozpoczętych operacji storage).
Przy ponowieniu na tej samej instancji najpierw walidowane są porty następcy.
Nieudana walidacja zachowuje gotowy runtime i jego bramkę, zgodnie z F2f.
Po walidacji poprzedni task dostaje dispose, runtime odpina subskrypcje GC i store
od rejestru, a pole runtime jest czyszczone. Nowe fasady używają nowej bramki;
wcześniej pobrane fasady odmawiają przez closed. Jeśli _ready jest ustawione,
następca startuje od razu (także przy błędzie rejestracji, zachowując etap register).
Jego sonda obecności i skan czekają na drained poprzednika. Łańcuch obejmuje także
zastąpionych następców, którzy jeszcze czekali, oraz GC gotowego starego runtime.
Nie ma okna równoległego I/O magazynu w tym łańcuchu; rozpoczętego I/O adaptera
nie odwołujemy. Nie jest to blokada między niezależnymi instancjami/procesami.

W kodzie produkcyjnym jedynym wywołującym initializeVaultDraftRuntime jest blok
rejestracji narzędzi w src/main.initialize, uruchamiany po layoutReady. Reload
ustawień w PluginRuntime przeładowuje runtime core, nie wywołuje tej metody.
Bezpośrednie powtórzenia występują w testach; jawne ponowienie initialize też
przechodzi przez powyższy blok. Samodzielnej ścieżki ponownego startu narzędzi brak.

Ograniczenie: delegate/sub_agent/subagent_changes nadal czekają bez limitu, gdy
skan nie wystartował albo host nie zwrócił I/O. To ochrona przed dopuszczeniem
pisarzy bez restore. Diagnostyka pokaże presence/restore/cleanup po najwyżej 5 s
oczekiwania na bramkę (przed startem bez oczekiwania); sam raport ma własne próby
adaptera. Timer DRAFT_DIAGNOSTIC_WAIT_MS używa hostWindow i jest usuwany w finally
po ready, limicie, abort i unload, także bez AbortController. Kolejna komenda
może zapisać nową migawkę. Nie dodano faktów ani I/O na starcie.

Testy F2n w `src/main.mobile.test.ts` uruchamiają produkcyjny composition root:
0/1/20 pokwitowań, pełny onload z zatrzymanym skanem, list/accept/reject,
publiczne MCP delegate/sub_agent z zapisem, live read, synchroniczną projekcję
czatu, diagnostykę, awarię skanu, issues blokujące GC i unload/reload.
Liczniki całego skanu nadal wynoszą 12/145 mobile i 5/81 portu dla 1/20 kopii.
Stare testy końcowego stanu jawnie kończą nową fazę; ich asercje pozostają.
Dodatkowe próby zatrzymują GC po zdarzeniu i potwierdzają zwolnienie flush przez
unload oraz brak dalszych usunięć. Łącznie F2n ma 22 przypadki.
Kontrola mutacyjna: przywrócenie `task.start(); await task.ready` przed powrotem
ze startu magazynu daje 5 czerwonych z 6 testów kosztu (desktop 0/1/20,
mobile 1/20). Pusty mobile nadal wymaga tylko jednego stat. Mutację usunięto.
AVA mierzy operacje i kolejność, nie czas ani trwałość na fizycznym telefonie.

F2o w src/main.mobile.test.ts dodaje 22 przypadki na obu platformach: migawkę
przed startem i po limicie, sukces przed limitem, abort/unload oraz abort bez
AbortController, ponowny raport, blokadę review, działające narzędzia po ponowieniu,
odpięcie starego runtime, łańcuch trzech właścicieli z unload i bez niego,
przekazanie namespace podczas późniejszego GC oraz zamknięcie wątku A podczas
sprzątania B (payloadCollected i pusty katalog blobów). Zegar czekania jest
sterowany; operacje magazynu i zapis raportu są rzeczywiste na syntetycznych danych.

Kontrole mutacyjne F2o (uruchomione, potem wycofane): przywrócenie bezwarunkowego
await diagnostyki daje 2 timeouty przed startem; usunięcie startu następcy przy
_ready daje 2 timeouty narzędzi; usunięcie dispose poprzednika oblewa 2 próby
zastąpienia z unload; przesunięcie subskrypcji za pierwsze GC oblewa 2 próby
payloadCollected dla A. Każda para obejmuje desktop i mobile.

Testy delegacji używają `testUtils/withoutTaskTime` przy porównywaniu treści zadania. Sekcje STT i obrazów pokazują trzy stany wspólnego klucza `chat.apiKeys` (dostępny, zablokowany, brak) oraz przycisk `owner.openSection` do sekcji Połączenie z AI, bez wartości klucza.

## check_syntax

`CheckSyntaxTool.ts` sprawdza tylko JS i JSON bez wykonywania kodu; `CHECK_SYNTAX_ENABLED` włącza rejestrację. YAML i Markdown nie są obsługiwane, a pakiet `yaml` jest tylko zależnością developerską. Narzędzie używa paginacji `read`, limitów 512 KiB JS, 2 MiB JSON i 256 poziomów JSON oraz sprawdza anulowanie; każda strona ponownie czyta źródło. Błędy składni zwracają `ok: false`, a błędy odczytu są porażką. JS próbuje kolejno ciało funkcji async, skrypt i moduł; `mode` wskazuje pierwszy zaakceptowany tryb. Stop sprawdzany jest przed parsowaniem i między trybami, ale synchronicznego parsowania w tym samym wątku nie można przerwać; limit 512 KiB ogranicza jego czas.

## render_check

`obsidian_app render_check` jest domyślnie wyłączony i ukryty w schemacie; eksperymentalny przełącznik użytkownika działa tylko przy włączonej nawigacji Obsidiana po przeładowaniu pluginu; MCP odmawia przed zgodą i dostępem do portów. Po jawnym włączeniu wymaga `app.open`, jawnej tożsamości i ponownych kontroli uprawnień; sub-agenci są odrzucani. `ObsidianAppTool.ts` maskuje komentarze i używa skanera z `markdownFences.ts`, reeksportowanego przez `syntaxValidator.ts`, wyłącznie do liczenia bloków źródłowych. `counts_match` porównuje tylko liczby, a maska może nie rozpoznać danych w błędach innych wtyczek. Ograniczenia obserwacji i warunki włączenia opisuje `modules/obsidian-app/CLAUDE.md`.

`syntaxValidator.ts` odmawia także nieobsługiwanych rodzajów przekazanych bezpośrednio do `checkSyntax` (problem `limit`); wyczerpujący switch chroni przed cichym sukcesem bez parsowania.


## move

`move` przenosi plik przez `fileManager.renameFile` (linki według ustawień Obsidiana)
lub kopiuje przez `vault.copy`, bez dekodowania treści. Odmawia istniejącemu celowi,
sprawdzając indeks, opcjonalne getAbstractFileByPathInsensitive i adapter.exists
również bezpośrednio przed copy/rename, po utworzeniu folderu. Host nie daje
atomowego no-replace: inny proces może utworzyć cel między ostatnią kontrolą a
operacją; nie gwarantujemy atomowej ochrony przed takim wyścigiem.
Nowy plik wymaga dokładnie osi write i vault.write jak write(mode:create).
create_files:false wyłącza dziś tylko create_folder, nie write(create).
Brakujący folder wymaga dodatkowo osi create_folder i vault.create_folder dla
jego ścieżki, również tuż przed mkdir po oczekiwaniu na zgodę. Obie ścieżki podlegają osobnym bramkom:
źródło delete/read, cel write. Zgoda trwała ma klucz z trybem i obiema ścieżkami,
a sesyjna zgoda write nie obejmuje move. Narzędzie odmawia w hostach szkiców,
ponieważ nie obsługują one przenoszenia ani kopiowania binariów. Jest writerem w
subToolExecution, lecz runner usuwa move z definicji przed wykrywaniem writerów,
gdy runtime szkiców jest skonfigurowany (gotowy lub niedostępny). Sama obecność
move w konfiguracji nie blokuje biegu. Zgadnięta nazwa albo stary transkrypt
otrzymuje odmowę pojedynczego wywołania PL/EN; reszta biegu działa dalej, bez
mutacji live przez move/copy. Dotyczy także kontynuacji i planów. Testy F6/R2:
`../../tool_acceptance.test.ts`. Raport skutków move/copy wskazuje oba cele, bez fałszywego wspólnego sprawdzenia exists/absent. `.pkm-assistant`
jest zabronione także administratorowi.

## P2 — publiczne API dostawców narzędzi

`ToolProviderRegistry` oraz typy `PkmAssistantPublicApi`, `ToolProviderRegistration`,
`ProviderTool`, `ProviderToolContext`, `ToolProviderHandle` są eksportowane przez barrel.
Composition root publikuje zamrożoną fasadę `plugin.api` z apiVersion:1 po `_ready`
i emituje `pkm-assistant:api-ready`; wyjątek słuchacza jest łapany i logowany, nie przerywa startu. Przed gotowością i po unload API jest undefined.
Unload usuwa narzędzia i przerywa wykonania; stare uchwyty są no-op, stare API nie
rejestruje do następcy. Rejestr żyje tylko w RAM, zero ładowania kodu z vaulta.
Kontrakt i przykład JS: `docs/tool-providers.md`.

Definicje mają `source:'user'`, serverName=id i nazwę `<id>__<tool>` jak MCP.
MCPClient rozpoznaje `external.call` oraz pełne argumenty/approvalTarget po source,
a nie tylko po ExternalMcpManager; RED, PermissionSystem, ApprovalManager, opt-in,
sub-whitelista i budżet AgentLoop są wspólne. Istniejące yolo nadal pomija pytania,
nie opt-in. ApprovalModal pokazuje pełny JSON bez dawnego cięcia 1500 znaków.
Dostawca nie dostaje BuiltinToolExecutionContext ani hosta: typowany executeProvider
otrzymuje z MCP nazwę profilu i abortSignal; wrapper tworzy dokładnie trzy pola
agentName/isMobile/signal. Argumenty czyści wspólny stripInternalArgs.

Walidacja całej listy poprzedza mutację. setTools atomowo zastępuje definicje;
wykonanie pobranej wcześniej, już zastąpionej definicji odmawia. Schematy są kopiami
JSON; wynik jest migawką JSON (niedopuszczalne także stratne wartości nested).
Tablice JSON wracają jako tekst, bo tablice w AgentLoop oznaczają zaufane bloki
multimodalne i omijają zwykły limit tekstu. Błędy bez stosu przechodzą maskSensitiveData.
Timeout 30000 ms, integer 1000–120000: race zwraca błąd i abortuje sygnał.
Stop/unregister/unload też zwalniają czekającego. Nie da się zatrzymać synchronicznego
kodu blokującego event loop ani cofnąć skutków niekooperatywnego dostawcy.

Nazwy built-in i id skonfigurowanych MCP są zarezerwowane przy rejestracji.
Dostawca już żywy wygrywa z później dodanym MCP: editor/import odmawiają zapisu,
manager odmawia connect przed handshake oraz po await przed publikacją. Po restarcie
zapisana konfiguracja MCP rezerwuje ID jako pierwsza. Sprawdzane są również pełne
nazwy narzędzi; nowe id/nazwy dostawców zabraniają `__`. Zgody dostawców mają osobną przestrzeń provider + para JSON (id, pełna nazwa); stare klucze MCP pozostają zgodne. Zgody nadal wiążą id/nazwę,
nie kryptograficzną tożsamość zainstalowanej wtyczki.

SettingsContent pokazuje pozycje tylko do odczytu, profil przypina ten sam id w
mcp_servers; napisy PL/EN, zawijanie na telefonie. Diagnostyka ma osobne
mcp.providers.count/ids, bez nazw/opisów narzędzi. Testy: ToolProviderRegistry.test.ts
(przez rzeczywiste MCP, PermissionSystem, ApprovalManager, modal, sub-executor i
AgentLoop), ToolProviderUi.test.ts (render i klik), src/main.mobile.test.ts (pełny
start, event, wykonanie, raport, unload na obu platformach).

### Media i tekst (poprawki odbioru)

Czat rozpoznaje media dopiero po źródle narzędzia pobranym z rejestru przed wykonaniem: source:user i brak tożsamości dają zwykły JSON przez budżet, także dla obiektu kind:media. API dostawców v1 nie wysyła obrazów. Sub-agent obsługuje obecnie tylko tekst: każdy kind:media oraz adapter generate_image są redagowane przez wspólne mediaTextPart i dostają jawne image_delivery o braku widzenia. Redakcja imageRedaction w core działa przed cięciem logów; nie zależy od nazwy narzędzia. Testy odbiorowe w korzeniu: tool_acceptance.test.ts, provider_acceptance.test.ts; nagłówki w ViewImageTool.headers.test.ts, logi w core/utils/Logger.media.test.ts.
Pola kluczy Stability AI, Replicate, Deepgram i AssemblyAI w ustawieniach mediów korzystają
z sejfu w jednej sekcji krytycznej, gdy jest włączony; zablokowany sejf prosi o hasło przed zapisem,
a błąd zapisu cofa zmianę w pamięci przed przerysowaniem UI.

## Model rozmowy w delegacji

`ExecuteToolCallOptions.conversationModel` -> `BuiltinToolExecutionContext.conversationModel` niesie model
wybrany przez użytkownika dla rozmowy, tylko do wbudowanych `delegate` i `sub_agent`, nigdy z argumentów.
`prepareDelegateExecution` daje go roli `sub_worker` bez własnego `model` w YAML/szablonie (przy
„Modelach tego urządzenia” własny model i tak nie obowiązuje, więc wygrywa wybór). Niedostępny model
rozmowy odmawia (`mcp.delegate.conversation_model_unavailable`), bez zjazdu na `main`. Pozostałe role
(`researcher` i reszta) trzymają się własnego modelu i biblioteki. Tylko tam, gdzie dotąd spadały na model
główny agenta (brak modelu dla roli albo model roli bez klucza), biorą model rozmowy, żeby rozmowa
ustawiona na model lokalny nie wyszła przez suba do chmury (M-10); bez wyboru w rozmowie zjazd na `main`
zostaje. Rozpoznaje to `resolveModelSelection(...).source === 'agent_main'`. Zgoda na oddanie
rozmowy dostaje to samo `runControl`, więc pyta o faktycznego dostawcę. Runner przenosi model dalej do
narzędzi suba (także ścieżką bez MCP), dzięki czemu worker zlecony przez suba też go dziedziczy.
Kontynuacja wątku zostaje przy modelu zamrożonym; model rozmowy spoza biblioteki nie zamyka wątku.
Test: `DelegateTool.conversationModel.test.ts`.

Wyjątek od każdego zjazdu: gdy model roli, rozmowy albo główny wskazuje dostawcę z kontem (ChatGPT) i konto jest
niedostępne, delegacja kończy się zdaniem z `getAccountRefusal`, bez próby innego modelu. Istniejącego wątku
to nie zamyka, bo po zalogowaniu działa dalej (kontynuację z kolejki nadal rozlicza i zamyka rejestr). `web_read` w tej sytuacji ucina stronę, mówi o logowaniu
i nie zapamiętuje wyniku, także wtedy, gdy sesja skończyła się dopiero w trakcie streszczania.
