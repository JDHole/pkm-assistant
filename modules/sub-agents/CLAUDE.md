# modules/sub-agents/

F1: kontynuacja przecina zamrożone `scopeFolders` i `callerToolNames` z ograniczeniami bieżącego wołającego, bez zmiany konfiguracji wątku. Rozłączne zakresy odmawiają startu; puste przecięcie narzędzi nie daje dostępu. Runner trzyma `RunAdmission.retainExecutor()` do rozstrzygnięcia każdego wykonawcy poza oczekującym `ask_parent`, również po logicznym Stopie, najwyżej do odcięcia po okresie łaski F2. Zatrzaski Stopu są usuwane po końcu biegu i przez retencję; `attachAbort` bez żywego biegu/rezerwacji natychmiast abortuje. Wiersz `queued` bierze relację z rezerwacji. Testy F1: `SubAgentRunner.thread.test.ts`, `SubTaskRegistry.stopTree.test.ts`, `subTaskPanelModel.tree.test.ts` oraz `../tools/DelegateTool.{coordinator,tree}.test.ts`.

F2: prywatny `RetainedExecutor.ts` po abort uzbraja monotoniczny okres łaski `subagent_executor_abort_grace_ms` z `config/limits.ts` (domyślnie 10000 ms, dodatnia liczba całkowita, sufit 60000 ms). Wcześniejsze rozstrzygnięcie usuwa timer i nasłuch abort; upływ oznacza egzekutor jako `detached`, loguje ostrzeżenie z `runId` i nazwą narzędzia, usuwa timer/nasłuch oraz rozlicza uchwyt dzierżawy. Późny wynik lub błąd odciętego egzekutora nie zmienia transkryptu/efektów ani nie budzi koordynatora. To odcięcie wyniku, nie gwarancja przerwania I/O narzędzia ignorującego sygnał. `AbortSignal` dociera do kontekstu narzędzia przez MCP i fallback. Brak nowego klucza w starszej konfiguracji wątku używa walidowanego defaultu. Testy: `../tools/DelegateTool.coordinator.test.ts` oraz `SubTaskScheduler.test.ts`.

Zegar pytania po zbyt wczesnym wywołaniu timera uzbraja go ponownie na
pozostały czas; termin nadal rozstrzyga zegar monotoniczny.

Model paska `summarizeStripRows` zlicza widoczne wiersze: pracujące i zatrzymujące się, oczekujące w kolejce oraz wszystkie wiersze.

Rejestr i model paska przyjmują opcjonalne `parentId` i `level` także na rezerwacji `SubThread`; syntetyczne wyniki zatrzymanej lub nieudanej kolejki zachowują te pola. Runner zapisuje `RunOptions.parentId` i poziom biegu (root = 1), a przez MCP i fallback przekazuje `SubRunContext = Readonly<{ runId; level; origin }>`. `origin` pozostaje adresem rozmowy prowadzącego. P6 odtwarza relację po restarcie z historii sesji.

P1: `SubTaskRegistry.getDelegationAncestors(context, agentName)` zwraca łańcuch biegów od rodzica do korzenia albo `undefined`. Wymaga żywego rodzica bez prośby Stop, pełnego właściciela (agent, ścieżka, epoka), zgodnych poziomów i kompletnego, acyklicznego łańcucha tej samej sesji. Delegacja prowadzącego bez `SubRunContext` nie używa tej walidacji. `DelegateTool` wyklucza konfiguracje rodzica i przodków po kanonicznej nazwie, również po fuzzy/aliasie oraz ponownie po oczekiwaniu w kolejce. Rezerwacja zna relację przed startem; kontynuacja bierze relację i poziom z nowego wywołania, nie ze starego wątku. `create` aktualizuje relację wątku do najnowszego biegu. Retencja i `pruneSession` zachowują cały łańcuch przodków żywych biegów i rezerwacji queued, nawet ponad `maxDone`.

Testy P1: `modules/tools/DelegateTool.tree.test.ts` (rzeczywista ścieżka runner -> MCP/fallback -> delegate -> registry, sterowane stream/done bez pollingu) i `SubTaskRegistry.tree.test.ts` (retencja biegu i kolejki). Od P6 domyślna głębokość wynosi 2, historia po restarcie jest odtwarzana; renderer drzewa jest poza planem. Stop poddrzewa dostarcza P3, skrzynkę rodzica P4, odbiornik pętli i dzierżawy P5.

> Fizyczne źródła modułu mają rozszerzenie `.ts`. Zapisy `.js` poniżej to specyfikatory
> importów, które celowo zostają `.js`.

**Unified delegation system.** Sub-agenci to "minionki" agenta - drugorzędne instancje z własnym system promptem, własnym budżetem tokenów, własnym zestawem narzędzi. Dziedziczą model nadrzędnego agenta (override możliwy w YAML).

**Status:** 🚀 ACTIVE - kod fizycznie w `modules/sub-agents/`.

Plugin daje **jeden generyczny worker** (`delegate(task:"...")` bez `aspect` - działa nawet gdy agent nie ma żadnych subów), a każdy asystent buduje **własne custom suby** (po nazwie: `aspect:"klara-prep"`). Sub sam czyta pamięć (`search/read/list scope=memory`) albo dostaje fragment w `context` - nie ma zbiorczego wstrzykiwania pamięci na starcie. Kanał main↔sub `runTask` i przecięcie uprawnień rodzic∩sub są niezmiennikami modułu. Szablony subów w UI opisane niżej ("Szablony sub-agentów").

---

## Co tu jest

```
modules/sub-agents/
├── index.js                    # publiczne drzwi
├── CLAUDE.md                   # ten plik
├── SubAgentLoader.js           # skanuje .pkm-assistant/sub-agents/, parsuje YAML, save/delete/starter + migracje tools
├── SubAgentRunner.js           # wykonanie sub-agent z tool-calling loop
├── maskPartialSnapshot.ts      # cienki wrapper na `maskSensitiveDeep(..., { redactUrlCredentials: true })` z `core/index.js`; prywatny
├── SubTaskScheduler.ts         # FIFO rozmowy, dzierżawy pracy i anulowalna admisja; pure
├── SubTaskRegistry.js          # SubTask jako byt (id/status/kroki/wynik/budżet) + szyna zdarzeń + side-channel abortów; pure, obsidian-free
├── RetainedExecutor.ts        # dzierżawa narzędzia do rozstrzygnięcia lub odcięcia po abort grace
├── SubRunCoordinator.ts        # odbiór skrzynki w jednej pętli modelu, bariera końca i oddawanie dzierżawy
├── SubTaskHistory.ts           # wersjonowany zapis danych drzewa, walidacja schematem i bezczynny import
├── SubTaskInbox.ts             # FIFO pytań i wyników dzieci do konkretnego biegu rodzica; bez timerów i UI
├── subSelection.ts             # typ i normalizacja źródła wyboru suba
├── SubTaskNotifier.js          # skrzynka wyników subów z tła: kolejka + `setDeliverer`/`drain`; pure, obsidian-free
├── subTaskPanelModel.js        # CO pasek biegów ma narysować (per zakładka czatu): filtr, kolejność, liczniki, skróty; pure (zero obsidian/DOM/i18n)
├── SubAgentTemplateStore.js    # magazyn szablonów subów (.pkm-assistant/templates/sub-agents/)
├── SubAgentEditorModal.js      # modal tworzenia/edycji suba; importuje `obsidian`, poza barrelem (lazy-load)
├── types.js                    # wspólne typy modułu (SubAgentData, ScopeData, …)
├── framePrompt.js              # defaultSubAgentFramePrompt() - fabryczna rama suba PL+EN (placeholdery), leniwa
├── BackstageTab.js             # register tab + lazy-load renderSubAgentsTab
├── SubAgentsBackstageTab.js    # render Sub-Agents tab w Backstage sidebar
├── SubAgentDetailView.js       # render single sub-agent detail view
├── editorDecisions.ts          # pure decisions for template editor roles, validation, and advanced section
├── deleteOutcome.ts            # resolveDeleteOutcome: co zameldować po
│                                #   próbie skasowania suba/szablonu; woła SubAgentEditorModal + SubAgentsBackstageTab
└── templateUseOutcome.ts       # guardTemplateUse: co zameldować po
                                 #   "Użyj u agenta" w Zapleczu; woła SubAgentsBackstageTab
```

> Brak osobnego folderu `roles/` i wbudowanych ról systemowych - domyślny zestaw narzędzi
> workera to stała `DEFAULT_SUB_AGENT_TOOLS` w `SubAgentLoader.js`.

**Plus YAML files w vaulcie:**
```
.pkm-assistant/sub-agents/<slug>/
├── SUB_AGENT.yaml          # config (name, description, role, tools, max_iterations, ...)
└── KNOWLEDGE.md            # specjalistyczna wiedza dla sub-agenta (body promptu)
```

---

## Public API (`index.js`)

### 2.4.6 P1 — kontrakt planu zależności

`DelegationPlan.ts` eksportuje przez barrel branded `PlanId`/`PlanNodeId`,
`DelegationGraph`, `DelegationPlan`, `PlanNode`, `PlanTaskMetadata`, `PlanTaskState`,
`PlanReport` oraz pomocnicze `PlanGraphNode`, `Dependency`, `NonEmpty`, `FailureReason`.
`parsePlanId(unknown)` waliduje 1–128 znaków `[A-Za-z0-9_-]`, a `parsePlanNodeId(unknown)`
1–64; obie funkcje zwracają ID albo `undefined`, bez normalizacji lub generowania ID.
Unikalny PlanId dostarcza runtime. Graf zachowuje kolejność wejściową.

`getPlanDependencyState(dependencies, states)` liczy gotowość: tylko `finished`
odblokowuje; waiting/queued/running pozostają w `pending`, failed/blocked dają
`blocked` z unikalnymi pierwotnymi przyczynami w kolejności zależności.
`queued` w tym wyniku znaczy gotowość do przyjęcia, nie zajęcie slotu.
`propagatePlanBlocks(plan)` zwraca nowy stan przechodnich blokad, nie mutuje wejścia,
nie zmienia terminalnych stanów i nie przejmuje gotowych zadań. Aktualizację `pending`
oraz atomowe waiting → queued wykonuje rejestr, korzystając z helpera gotowości.
Helpery przyjmują kompletny, wcześniej zwalidowany DAG i mapowanie nodeId → runId;
brak rekordu zależności jest błędem kontraktu wewnętrznego.

`getPlanReport(plan)` zwraca głęboko zamrożoną kopię metadanych w kolejności wejścia,
liczniki sześciu stanów i `complete` dla niepustego planu bez waiting/queued/running.
Raport nie zawiera tekstów wyników. Niepełne wykonanie to failed/incomplete;
rozłączne liczniki dorobku finished/partial/failed/blocked wylicza adapter narzędzia.
Rejestracja i wykonanie są podłączone przez `DelegateTool`. Testy: `DelegationPlan.test.ts`.

### 2.4.6 P2 — rejestr planu, zakończenie i Stop

`reservePlan(input: ReservePlanInput): PlanHandle` przyjmuje zwalidowany DAG z P1,
unikalny `planId`, mapowanie węzłów na `runId`, wspólnego właściciela/rodzica oraz
`PlanReservation[]`. Każdy element ma rozłączne `preparation`: `ready` z ID wątku
oraz przygotowaną konfiguracją albo `rejected` z błędem. Wołający musi zakończyć
przygotowanie i wymagane zgody **przed** `reservePlan`; API nie uzyskuje zgód,
nie rozwiązuje konfiguracji i nie wywołuje modelu. Odrzucony element ma terminalny
SubTask bez rezerwacji wykonawczej. Błąd kopiowania konfiguracji lub kolizja ID
odrzuca rejestrację przed zapisaniem rekordów i emisją zdarzeń.

Wszystkie placeholdery i ich pojedyncze wpisy `thread.runIds` istnieją przed pierwszym
zdarzeniem. `SubTask.plan` zawiera tylko metadane, `SubTask.status: waiting` obejmuje
zarówno zależności (`plan.state: waiting`), jak i gotowość (`queued`). Placeholder
nie zajmuje slotu ani nie uruchamia timera. `acquire` i `beginQueuedRun` dopuszczają
wyłącznie gotowy, niezatrzymany placeholder; dotychczasowa kontrola właściciela
pozostaje. Runner wywołuje `create` po `beginQueuedRun`: aktywuje ten sam obiekt i ID,
zapisuje budżet oraz `startedAt`, bez drugiego `task:created` i wpisu osi.
Placeholder nie może pytać ani być żywym rodzicem delegacji.

`settle(runId, terminal: TaskTerminal): boolean` zatrzaskuje pierwszy wynik, błąd,
timeout albo abort. `finish` i `fail` korzystają z tej samej ścieżki. Sukces wymaga
naturalnego końca z odpowiedzią (`unconfirmed`); partial/backstop, pusta odpowiedź,
`no-answer`, timeout i błąd blokują przechodnich następców, wskazując pierwotne
nieudane węzły. Status `done` sam nie odblokowuje grafu. Blokada ma pusty dorobek.
Wyniki i blokady są zapisane przed `task:finished`; każdy terminalny task otrzymuje
niemutowalny `planReport` z tej transakcji. Następnie `task:plan` publikuje raport,
również przy rejestracji i aktywacji. Zagnieżdżone synchroniczne zakończenia są
kolejkowane do publikacji, a rekordy pozostają chronione do końca emisji.
`PlanHandle.getReport()` zwraca bieżący, zamrożony raport w kolejności wejściowej;
uchwyt po zakończeniu zachowuje tylko metadane, bez tekstów wyników i callbacków.

Stop pojedynczego węzła obejmuje jego rzeczywistych potomków (`parentId`), a następcy
DAG dostają `blocked`. Stop czekającego C daje C `failed/aborted` i nie zatrzymuje A/B.
Stop drzewa, właściciela i unload najpierw zatrzaskuje cały zakres; niewystartowane
zależne węzły są blokowane, pozostałe wybrane abortowane. Plan zostaje logicznie
rozliczony przed callbackami abort, również przy Stopie między admission a aktywacją;
nie zastępuje to zwolnienia dzierżawy przez wykonawcę. Zapisany wcześniej partial
pozostaje dorobkiem zatrzymanego węzła. Późne finish/fail nie zmieniają pierwszego
rozstrzygnięcia ani nie wysyłają kolejnego wyniku. Starsze biegi bez planu nadal
zmieniają status dopiero po powrocie pętli. Mapa Stopu łączy task i rezerwację tego
samego ID, zachowując oba rekordy oraz pierwszego nadawcę i próg Stopu użytkownika.

Retencja i `pruneSession` chronią `waiting`, przodków i wszystkie wyniki aktywnego
planu, także ponad `maxDone`; pełny wynik pozostaje wyłącznie w SubTask. Ochrona planu
znika po terminalnej publikacji, a potem działa zwykła retencja. `dispose` zwalnia
mapę planów. Prywatny `planTaskLifecycle.ts` liczy gotowość, klasyfikuje zakończenia
i wybiera węzły do abortu podczas Stopu. Publiczne typy są dostępne przez barrel.

Integrację DelegateTool i barierę dzieci `waiting` dostarcza P5; driver gotowości
i materiał poprzedników pochodzą z P3, UI/historia oraz raporty z P4. Konsument `task:plan` powinien traktować
payload jako snapshot zdarzenia, a aktualny stan pobierać przez `getReport()`.
Testy zachowania: `SubTaskRegistry.plan.test.ts` (rejestr, scheduler, notifier,
skrzynka rodzica, pytania, Stop i retencja), plus istniejące testy rejestru.

### 2.4.6 F1 — dorobek po Stopie i retencja trace

2.4.6 F1: `settle(runId, terminal, beforePublish?)` dla planu najpierw zatrzaskuje
porażkę i blokady, chroni całą transakcję przed retencją, następnie synchronicznie
wywołuje `beforePublish` (abort runnera), a dopiero potem publikuje zakończenia.
Stop używa tej samej kolejności. `publishPartial(task, snapshot, material?)` może
uzupełnić dorobek uruchomionego węzła zatrzymanego zewnętrznym Stopem/timeoutem;
runner dostarcza od razu istniejący handoff i stan efektów. Późniejsze `finish`
dopina końcowy dorobek przez `task:partial`, bez zmiany przyczyny,
grafu, czasu końca ani drugiego `task:finished`. Spóźniony sukces nie zmienia porażki.
Uprawnienie do uzupełnienia jest słabą referencją i wygasa po końcu runnera.
Kroki po zakończeniu/usunięciu zadania nadal trafiają do trace, ale ich funkcje
scope nie wracają do cache. Testy F1: `SubTaskRegistry.plan.test.ts` oraz
`../tools/DelegateTool.plan.test.ts` (natychmiastowe powiadomienie i inbox rodzica).

2.4.6 F2: przed asynchronicznym zapisem `subagent_call` runner przekazuje gotowy
wynik do `stagePlanResult(task, result)`. Rejestr trzyma go przez WeakMap tylko
dla pracującego węzła planu, bez publikacji ani odblokowania następców. Stop/timeout
w tym oknie przejmuje dorobek do pierwszego zakończenia, z zatrzaśniętym outcome
`stopped`/`timeout` i kompletnością `partial` przy niepustym materiale. Terminalna
transakcja usuwa referencję; późniejszy naturalny `finish` nie zmienia porażki,
blokad ani liczby powiadomień. Biegi bez planu zachowują dotychczasową ścieżkę.
Testy F2 w `../tools/DelegateTool.plan.test.ts` wstrzymują `appendSessionEvent`
runnera dla Stopu i timeoutu; obejmują też oba warianty kontrolne bez zależności.

2.4.6 F3: `trackPlanRunner(task)` obejmuje cały bieg od aktywacji; zwrócony,
idempotentny callback runner wywołuje w `finally`. Po zatrzaśnięciu Stopu/timeoutu
`publishPartial`, `stagePlanResult`, `finish` (także naturalny) i `fail` mogą uzupełnić
odpowiedź, materiał, efekty i handoff. Uprawnienie wygasa przy końcu runnera;
powtórny finish nie nadpisuje wyniku. Outcome pozostaje stopped/timeout z partial
przy niepustym dorobku, bez zmiany statusu, grafu, raportu ani czasu końca.

Gdy runner jeszcze działa i nie przekazał wyniku, rejestr odracza wyłącznie jego
`task:finished` do gotowego materiału/końca runnera, najwyżej o 1500 ms (jak okno
salvage timeoutu w DelegateTool). Snapshot F1 i gotowy staging F2 nadal pozwalają
na natychmiastowe doręczenie. Blokady i `task:plan` powstają od razu; niezależne
gałęzie pracują dalej. `isAwaitingPlanResult(runId)` pozwala koordynatorowi rodzica
czekać także na takie logicznie zakończone dziecko, zanim zamknie jego skrzynkę.
Do publikacji rejestr chroni zadanie i przodków przed retencją. Timer znika przy
publikacji lub `dispose`; limit czasu zwalnia silną referencję również przy
zawieszonym I/O. Po limicie pierwsze powiadomienie zawiera dostępny wtedy dorobek;
późniejszy wynik aktualizuje kartę przez `task:partial`, bez drugiego powiadomienia.
Bez planu dotychczasowe zakończenie pozostaje bez zmian.

Testy F3: `../tools/DelegateTool.plan.test.ts` (WriteTool, odczyt Saved file,
Stop/timeout podczas adapter.exists, kontrola bez planu, granica 1499/1500 ms,
doręczenie rodzicowi) i `SubTaskRegistry.plan.test.ts` (naturalny finish/fail bez
stagingu przed/po limicie, handoff, jednokrotna publikacja, retencja i dispose).

### 2.4.6 P3 — gotowość dla puli

`PlanHandle` rozszerza `PlanReadyDriver`: `nextReady(): Promise<number | undefined>`
oddaje indeks w kolejności wejściowej, najwyżej raz, a `undefined` dopiero po
terminalnym rozliczeniu całego planu. Wszystkie robotniki używają tego samego uchwytu.
Przejście `waiting → queued` pozostaje atomową częścią transakcji `settle` z P2
(przed `task:finished`); driver synchronicznie zajmuje gotowy indeks przed pierwszym
`await`. Dzięki temu nie zmienia obserwowalnego kontraktu P2 i nie startuje zadania
dwukrotnie przy jednoczesnym końcu poprzedników. Nie ma bariery całej fali.

`canDispatch(index)` ponownie sprawdza stan po oczekiwaniu na indeks. Thunk nadal
musi zachować istniejący Stop i walidację po admission. Driver nie przyjmuje slotów,
nie tworzy modeli, timerów ani kopii wyników. Śpiące wywołania subskrybują `task:plan`
i odpinają nasłuch po obudzeniu; czytają bieżący raport, nie snapshot zdarzenia.
Cykl życia jest taki jak rejestru: przed `dispose()` trzeba wywołać Stop, aby
rozliczyć plan i obudzić śpiących. Uchwyty planu należy zwolnić po zakończeniu puli.

Barrel udostępnia też `terminalPlanState`, aby budowniczy materiału w tools używał
tej samej klasyfikacji sukcesu co rejestr. Publiczne uruchamianie planu, zamrożenie
limitu dla wywołania i lifetime tła są podpięte w P5. Testy kontraktu puli z
prawdziwym rejestrem/schedulerem: `../tools/DelegateTool.dependencies.test.ts`.

### Istniejący runtime

Protokół pytań rodzica jest częścią `SubTaskRegistry`: `openParentQuestion(taskId, text)` zwraca pytanie i Promise rozstrzygnięcia albo odmowę; `answerParentQuestion(taskId, questionId, owner, actor, text)`, `getQuestionState`, `isQuestionOpen`, `promoteToBackground` i `registerUserWait(owner, cancel)` obsługują odpowiedź, stan i pauzę. `actor: QuestionRecipient` wskazuje prowadzącego albo konkretny bieg rodzica. Starszy wariant `answerParentQuestion(taskId, questionId, owner, text)` oznacza wyłącznie prowadzącego. Funkcja zwolnienia kanału użytkownika jest idempotentna; `dispose` anuluje otwarte kanały. Zegar pytania mierzy monotonicznie 300000 ms, pauzuje tylko dla pełnego właściciela i nie resetuje pozostałego czasu. Stop, koniec biegu i unload zamykają oczekiwanie przed powiadomieniem obserwatorów. `SubTask.questionState` jest opcjonalne dla starszych danych, a model paska normalizuje brak do `none`.

Zmiana zegara oczekującego pytania emituje `question:clock` po zapisaniu pauzy lub wznowienia, z pytaniem jako payloadem. Model wyniku przyjmuje stan pytania oraz pytanie z wyniku; zamknięty stan ma pierwszeństwo. Dla `no-answer` udostępnia treść otwartego pytania, a `cancelled` zachowuje jako osobne rozstrzygnięcie.

`SubTaskNotifier` udostępnia dodatkowo `setNoticeDeliverer`, `pendingNotices` i `claimNotices` dla unii `SubTaskNotice` (pytanie albo wynik). Zamknięcie pytania usuwa także zajęty wpis, więc późne `ack` lub `release` nie przywróci go. Starsze metody pozostają adapterami samych wyników. Typy protokołu i zegara są eksportowane przez barrel.

Runner dodaje lokalne `ask_parent` subowi pierwszego piętra (głębokość 1, a 0 dla starszych wywołań) oraz potomkowi z runtime `parentId`, również przy pustej konfiguracji narzędzi. Głębsze starsze wywołanie bez rodzica nadal nie dostaje definicji ani instrukcji i nie otwiera pytania. Rejestr sprawdza żywego rodzica i właściciela. Runner odmawia `ask_user`. Odpowiedź trafia do tego samego transkryptu. Brak odpowiedzi lub anulowanie przerywa pętlę bez syntezy; partial, wynik i handoff zachowują treść pytania i rozstrzygnięcie. `onQuestion` informuje o otwarciu i zamknięciu; `onActivity` opisuje pracę, rzeczywiste oczekiwanie lub kończenie. Otwarte pytanie z równoległym pracującym narzędziem nie pauzuje budżetu. `cancelParentQuestion` zamyka oczekiwanie przy zewnętrznym abort przed publikacją partial. `DelegateTool` pauzuje budżet biegu podczas oczekiwania. Pierwsze pytanie biegu blokującego wraca bezpośrednio w pokwitowaniu i promuje bieg do tła; notifier pomija je, a kolejne pytania i wynik doręcza normalnie. Terminalne `question` zachowuje treść i rozstrzygnięcie `no-answer` lub `cancelled` w wyniku runnera, rejestru i zwrotce delegacji.

Opcjonalne `question.note` to dokładny prefiks dodany przez runnera do handoffu, po maskowaniu i przycięciu, bez separatora. Pole nie występuje, gdy nie dodano notki; typ `TerminalQuestion` eksportuje barrel. Snapshot przechowuje pytanie strukturalnie, bez dopisywania zdania o nim do `partial.text`, które może być użyte jako dorobek przy pustym handoffie.

`ask_parent` normalizuje CRLF i samotne CR do LF przed otwarciem pytania. Zapis zdarzenia partialu zawiera także strukturalne `question` snapshotu. Runner maskuje snapshot partialu przez `maskPartialSnapshot` (`maskSensitiveDeep(..., { redactUrlCredentials: true })` z `core/index.js`), obejmując zarówno wartości tekstowe, jak i wartości pod wrażliwymi nazwami pól bez `JSON.stringify`/`JSON.parse`, dzięki czemu wartości z `\n` lub `\"` nie psują składni JSON i nie gubią wyniku częściowego.

**Publiczne drzwi modułu:** klasy runtime + helpery widoczności/migracji.

| Export | Po co |
|---|---|
| `SubSelection`, `subSelectionFromArgs` | Typ i normalizacja wyboru: `user`, `model` z powodem albo `default`. Powód modelu jest przycinany do 200 znaków, pusty daje `null`; wybór użytkownika nie niesie powodu. |
| `SubAgentLoader` | Klasa - skanowanie `.pkm-assistant/sub-agents/`, parse YAML + KNOWLEDGE.md, cache, save/delete, ensureStarter |
| `SubAgentRunner` | Klasa - wykonanie sub-agent (`runTask()`), ujednolicony system prompt builder (`framePrompt.js`, NIE zależy od roli - patrz „Model delegacji" niżej), tool-calling loop przez `runAgentLoop` (`modules/agent-loop`, wspólna pętla z czatem) |
| `SubTaskRegistry` | Księga biegów subów + szyna zdarzeń (`task:*`, `thread:*`). `issueTurnStartSequence()` wydaje znacznik startu tury ze wspólnego licznika runtime. API wątków: `createThread`, synchroniczne `beginRun` z kontekstem rodzaju i znacznika bieżącej tury, `endRun`, `closeThread`, `closeSessionThreads`, `closeAll`, `listThreads`. Pure - zero `obsidian`, zero I/O. Skrzynka biegu: `attachAbort` / `requestStop` / `requestStopForOwner` oraz `postMessage` / `takeMessages`. |
| `SubThread`, `SubThreadOwner` (typy) | Czysty byt rozmowy suba i wymagany klucz właściciela przy kontynuacji. |
| `SubRunResult`, `SubRunStoppedBy` (typy) | Kształt zwrotki `runTask` - zgodnościowe `stoppedBy` (`natural`/`backstop`/`abort`/`error`) i `failed?: true` oraz nowe `outcome`. Czyta je `DelegateTool`. |
| `buildStripModel`, `formatDuration` (+ typy `StripRow`/`StripStep`/`BuildStripModelInput`) | Czysta arytmetyka **paska biegów w oknie czatu**: filtr per zakładka, kolejność, liczniki, skróty. Konsumentem jest `modules/chat` (`chat/subTaskStrip.ts`), stąd eksport; plik zostaje pure, więc barrel dalej jest obsidian-free. |
| `SubTaskNotifier` | Skrzynka wyników subów odpalonych W TLE. Siedzi na `task:finished`, bierze WYŁĄCZNIE taski z `background === true` bez `parentId`, trzyma je w kolejce (sufit 200, najstarsze niezajęte wypadają) aż dostawca je skonsumuje. API: `setDeliverer(fn\|null)` (`true` = skonsumowane; `false`/wyjątek = zostaje), `drain()`, `pending()`, `pendingFor(agentName)`, `claimPending(predicate)`, `dispose()`. Claim wyłącznie zajmuje wynik: `ack()` usuwa wpis, `release()` pozostawia go w kolejce; `pending()` pokazuje go do potwierdzenia, a `dispose()` unieważnia uchwyty. Stawia go composition root jako `plugin.subTaskNotifier`; dostawcę wstrzykuje czat. Pure - nigdy nie rzuca. **Dostawcą jest `ChatView`** - patrz gotcha niżej. |
| `SubTask`, `SubTaskStatus`, `SubTaskStep`, `SubTaskBudget`, `SubTaskResult`, `SubTaskOrigin`, `SubRunContext`, `SubTaskDeliverer` (typy) | Kształt bytu biegu suba + adres zwrotny zlecenia + kontrakt dostawcy, dla konsumentów zdarzeń. |
| `getVisibleSubAgentsForAgent` | Filtr: **tylko** custom suby z prefiksem `<agent-slug>-` (brak ról systemowych; legacy standalone bez prefiksu ukryty) |
| `DEFAULT_SUB_AGENT_TOOLS` | Jednolity domyślny zestaw workera: `search/list/read/check_syntax/web_search/web_read` (`connect_to_server` wyłączony). Przecięcie z rodzicem robi `_getTools`. |
| `PKM_SUB_NAME` | Nazwa syntetycznego workera (`'pkm-sub'`) dla `delegate` bez `aspect`. |
| `SubAgentTemplateStore` | Magazyn szablonów subów (Zaplecze). Owner: `AgentManager.subAgentTemplateStore`. |
| `registerBackstage` / `renderSubAgentDetailView` | Rejestracja zakładki Zaplecza + widok detalu (lazy-load, barrel zostaje obsidian-free). |
| `defaultSubAgentFramePrompt(locale?)` | Fabryczna rama suba (`framePrompt.js`, pure/obsidian-free) z klucza i18n `subagent.frame`, domyślnie w języku instrukcji modelu (`getInstructionLocale()`). Wystawiona w Settings→Prompt, rozwiązywana łańcuchem agent>global>factory przez `resolveWorkPrompt`. Puste pola `scope` i `method` nie zostawiają pustych linii ani nagłówka `SCOPE:`. Komunikaty modelu w `SubAgentRunner` i `planNotice` idą przez `tm()`. |

> Kilka eksportów nie wchodzi do barrela (zero konsumentów spoza modułu):
> `DEPRECATED_TOOL_RENAMES`, `migrateDeprecatedTools`, `SUB_AGENT_TEMPLATES_PATH`.
> **Definicje ŻYJĄ w bebechach** - migrację nazw narzędzi w user YAML odpala `SubAgentLoader`
> przy load (i zapisuje plik z powrotem) oraz `SubAgentRunner._resolveToolNames` jako fail-safe;
> ścieżkę magazynu szablonów zna `SubAgentTemplateStore`. `DEPRECATED_TOOL_RENAMES` i
> `migrateDeprecatedTools` mają realnego deep-importera (`SubAgentRunner.ts` / testy loadera).
> Dla `SUB_AGENT_TEMPLATES_PATH` żaden test po nią nie sięgał - sam `export` na stałej w pliku
> był zbędny: słowo `export` zdjęte, stała zostaje prywatna dla `SubAgentTemplateStore.ts`. Ta
> sama poprawka objęła `DEFAULT_RESEARCHER_MAX_TOOL_RESULT_LENGTH` w `SubAgentLoader.ts` (nigdy
> nie był w barrelu, miał jedno użycie w tym samym pliku).

**Ważne metody publiczne `SubAgentLoader`** (używane przez DI):
- `loadAllSubAgents()` - load + cache (AgentManager init)
- `getSubAgent(name)` / `getAllSubAgents()` - read cache (sidebar views)
- `saveSubAgent(data)` / `deleteSubAgent(name)` - UI tworzenia (SubAgentEditorModal)
- `ensureStarterSubAgents()` - **ensure-folder, NIE factory:** tylko sprawdza/tworzy `.pkm-assistant/sub-agents/` jeśli nie istnieje. Plugin nie zasiewa żadnych domyślnych subów.
- `reloadSubAgents()` - hot reload (clear cache + re-load)

**`SubAgentRunner` ma TYLKO 1 metodę publiczną:**
- `runTask(taskPrompt, agent, config, model, options)` - wywoływana z `DelegateTool._executeSubAgent`

---

## Klasyfikacja końca biegu

Publiczne API eksportuje `StopBy`, `RunEnd`, `RunEffect`, `RunOutcome` oraz czystą funkcję `classifyRunEnd`. Wynik opisuje rodzaj końca, kompletność, odpowiedź, materiał i efekty. `hasAnswer` jest prawdziwe wyłącznie dla niepustego `finalText` z naturalnego końca albo z ukończonej syntezy (`partial.synthesis === 'completed'`); treść odpowiedzi nie jest analizowana.

Wpisy efektów tworzy runner przy rozpoczęciu właściwego wykonania narzędzia po bramkach MCPClient albo bezpośrednio przed wykonaniem w ścieżce zapasowej. Opis celu pochodzi z `describeToolEffect` w module narzędzi; dla `memory_delete` cel pojawia się dopiero w wyniku narzędzia. Gdy celu nie da się pewnie sprawdzić, runner ustawia `not-checked`. Ledger zamyka się przed publikacją częściowego wyniku, aby odbiorca `task:partial` nie mógł zmienić opublikowanego `unknown` późnym zwrotem narzędzia. `matches` oznacza, że stan sprawdzonego celu odpowiada oczekiwanemu stanowi po operacji; nie dowodzi, że to konkretne wywołanie dokonało zapisu. Wynik `runTask` oraz `SubTask` niosą `outcome`; ślad `effects.checked` zawiera wyłącznie liczniki sprawdzeń. `requestStop(id, by)` zapisuje pierwszego nadawcę, a `stopAll` zapisuje `system`.

## Model delegacji

Nowe wpisy rejestru niosą `selection` przekazane przez runnera; model paska
udostępnia je dla biegu i zamienia brak na `{ kind: 'default' }`. Rejestr jest
pamięciowy, a historia korzysta z wyniku delegacji lub argumentów starego pojedynczego wywołania.

**Brak ról systemowych.** Plugin NIE wnosi żadnych wbudowanych subów. Są dwa sposoby delegacji:

1. **Generyczny worker** - `delegate(task:"...")` bez `aspect`. `DelegateTool.buildGenericWorkerConfig()` tworzy syntetyczny config `{ name: PKM_SUB_NAME /* 'pkm-sub' */, tools: DEFAULT_SUB_AGENT_TOOLS }` (bez `config.prompt`, bez roli). Działa **nawet gdy agent nie ma żadnych subów**. Model = slot sub-agentów.
2. **Custom sub usera** - `delegate(task:"...", aspect:"<nazwa>")`. Rozpoznawany po nazwie (exact → fuzzy po nazwie; **brak fallbacku po roli**). Widoczny tylko dla swojego agenta (prefiks `<agent-slug>-`).

Stary YAML agenta z przypisaniem nieistniejącej roli systemowej (np. dawne `prep-memory`) sprawia, że `delegate` zwraca czysty błąd „konfiguracja sub-agenta X nie znaleziona" - te nazwy nie istnieją jako suby. Nowy agent (od wersji po 2.2.6) startuje bez żadnych subów - zero auto-tworzenia na dysku. Suby `<slug>-prep`, które istnieją u userów z wcześniejszych wersji, to pozostałość po wyciętym automacie i działają dalej jak każdy custom sub - nikt ich nie kasuje ani nie migruje.

**Jednolite defaulty (rola nie steruje wyborem narzędzi/promptu/limitów):** `DEFAULT_SUB_AGENT_TOOLS = search/list/read/check_syntax/web_search/web_read` (`connect_to_server` wyłączony), `max_iterations` = worker (`subagent_max_iterations_worker` w `config/limits.ts`, **default 25**, sufit 100; zob. gotcha „Limity iteracji/timeout/długości" niżej), `min_iterations` = 1, `max_tool_result_length` = 15000, cap kontekstu delegata = **`delegation_context_max_chars`, default 48000**. **Precedencja config-vs-default:** `sanitizeLimit` przyjmuje poprawne pole z YAML custom suba w granicach `LIMIT_SPECS`; 0 iteracji i brak pola spadają na default z `config/limits.ts`, a 0 długości wyniku oznacza brak limitu. `config.tools` wygrywa nad `DEFAULT_SUB_AGENT_TOOLS`, a przecięcie z uprawnieniami rodzica robi `SubAgentRunner._getTools` DOPIERO PO tym wyborze.

**Lista narzędzi i dysk:** brak `tools` w YAML suba oznacza sześć domyślnych nazw, `tools: []` oznacza brak narzędzi, a lista określa wybrane nazwy. Dawne aliasy suba są migrowane i deduplikowane. Zapis zachowuje to rozróżnienie, a cache zawiera konkretną tablicę zgodną z ponownym odczytem, także przed dodaniem `extra_tools`. Szablon zachowuje swój dotychczasowy odczyt: brak pola i pusta lista dają w jego cache `[]`, lista zachowuje nazwy. Przy odlewie pusty szablon pomija pole, więc sub dostaje defaulty; niepusta lista przechodzi do suba.

**Thin prompt (`_buildTaskPrompt`) - „piecz metodę, pulluj dane":** nagłówek + `config.description` + `config.prompt` (miękki cap **`subagent_prompt_max_chars`, default 24000**) + jedna linia wskazówki pull do pamięci (`scope=memory`) + SCOPE (jeśli custom sub go ma) + BUDŻET + jedna wspólna lista ZASAD. Brak zbiorczego wstrzykiwania pamięci na starcie (żadnego katalogu `brain/` ani listy lokalizacji w promptcie) - sub REALNIE czyta pamięć rodzica przez `read/search/list scope=memory` (`MCPClient` przekazuje `agentName` rodzica → `_invocationAgentName` → `readMemory` czyta pamięć wołającego agenta; bramka `permissions.memory` fail-closed, default true; blokada `.pkm-assistant/**` dotyczy tylko `scope=vault`). Dlatego zostaje linia pull, a nie martwe ścieżki plików.

`max_iterations` i `max_tool_result_length` z YAML są sanityzowane przez `sanitizeLimit` i sufity `LIMIT_SPECS`; 0 iteracji spada do defaultu, a 0 znaków pozostaje legalnym brakiem limitu. Jeden pomocnik wylicza efektywne limity dla pętli i ramy. Głębokość rozstrzyga jedna funkcja dla widoczności narzędzi i ramy: na limicie `delegate` oraz `agent_delegate` są ukryte, a rama każe wykonać zadanie samodzielnie. Bramka w `DelegateTool` nadal odrzuca próbę wywołania na limicie.

Dla wyniku innego niż `unconfirmed` runner tworzy `handoff` w kolejności: efekty ze stanem sprawdzenia, ostatnia wypowiedź suba, wyniki narzędzi od najnowszego. Przed przycięciem podglądu i całego tekstu runner maskuje klucze z ustawień oraz stosuje `maskSensitiveData` także do argumentów i treści handoff. Limit całości to `subagent_salvage_max_chars`. Runner zachowuje argumenty wykonanych wywołań na wypadek błędu syntezy, ponieważ migawka `partial` ich nie zawiera. Handoff trafia do `SubRunResult` i `SubTaskResult`, także w ścieżce błędu.

Przy terminalnym pytaniu handoff zaczyna się od zamaskowanego pytania, które może zająć do połowy jego limitu. Snapshot przechowuje skrót pytania do 2000 znaków i uwzględnia jego rozmiar przy formatowaniu tekstu w łącznym limicie 12000 znaków wyświetlanych pól; nazwy i stany narzędzi mają pierwszeństwo przed ostatnią wypowiedzią i podglądami. Osobne `question` wyniku zachowuje pełną zamaskowaną treść.

### Custom YAML scope schema

Custom sub-agenty mogą definiować `scope` w `SUB_AGENT.yaml`:

```yaml
scope:
  folders: ["Projekty/X/"]
  frontmatter: { project: "X" }
  sections: ["## Drafty"]
  pinned_notes: ["Strategia X.md"]
```

Wszystkie pola opcjonalne. Domyślny `max_tool_result_length: 15000` jeśli nie podany. Walidacja **permissive** (forward-compatible - nieznane pola nie są odrzucane).

### Hyperfocused per-akcja (kierunek dalszy)

Baza jest gotowa: user buduje N hyperfocused per agent. Convention: `<role>-<context>-<action>` (np. `prep-x-post-finder`, `strateg-li-brief-creator`). Klikalne w chacie identycznie jak skille (plus pod polem + popup `/` + sidebar tab Triggery; `@` to wylacznie MentionAutocomplete z notatkami).

### Model suba

`RunOptions.conversationModel` (model wybrany dla rozmowy) runner tylko przenosi do narzędzi suba;
który sub go dostaje, rozstrzyga `modules/tools/DelegateTool.ts`.

Rama suba czyta budżety z `config/limits.js`, nie hardcody - `_buildTaskPrompt` bierze cap instrukcji custom suba (`config.prompt` z `KNOWLEDGE.md`) z `subagent_prompt_max_chars`. Nota o obcięciu podaje realną liczbę. Limity są czytane RAZ na budowę promptu i ten sam obiekt karmi cap ORAZ blok BUDŻET, więc prompt nie może obiecać modelowi innej liczby iteracji niż ta, którą dostanie pętla (pilnuje tego test).

**Drabinka modelu suba.** Decyduje JEDNO pole - `config.role`:

- `role: 'worker'` → `createModelForRole(plugin, 'sub_worker', …)` = **model rodzica** (ta sama drabinka co main: `agent.models` → `agent.model` → biblioteka → legacy), zawsze świeża instancja. Dotyczy wbudowanego `aspect:"worker"` **i** custom suba, który ma `role: worker` w `SUB_AGENT.yaml`.
- wszystko inne (brak roli, `researcher`, `explorer`, dowolna etykieta) → dotychczasowy slot sub-agentów, a gdy ten jest pusty: model wybrany w rozmowie, bez wyboru model główny agenta (M-10). Zero zmian dla `pkm-sub`, szablonów i istniejących YAML-i.
- `config.model` z YAML wygrywa w OBU przypadkach tylko przy wyłączonym `useDeviceModels` - rozstrzyga to `createModelForRole`.

Kontynuacja istniejącego wątku suba zachowuje model, z którym wystartował, także po włączeniu przełącznika, ponieważ transkrypt jest związany z dostawcą; nowe wątki biorą model urządzenia.

⚠️ **Rola przestała być czysto opisową etykietą.** Jedna jej wartość - `worker` - steruje wyborem modelu. Reszta pól (narzędzia, prompt, limity) nadal nie zależy od roli. Kto pisze migrację ról, musi o tym wiedzieć.

Same wbudowane aspekty (`pkm-explorer` / `pkm-worker`) żyją w `modules/tools/DelegateTool.ts` - nie mają plików na dysku, nie przechodzą przez `SubAgentLoader` i nie są nazwami z tego modułu. Szczegóły: `modules/tools/CLAUDE.md`.

---

## Szablony sub-agentów

Magazyn: `SubAgentTemplateStore.js` (`.pkm-assistant/templates/sub-agents/<slug>/SUB_AGENT.yaml` + opcjonalny `KNOWLEDGE.md` + `version: N`). API jak w skillach. Owner = `AgentManager.subAgentTemplateStore`.

- **`PKM_SUB_NAME = 'pkm-sub'`** (`SubAgentLoader.js`, eksport w barrelu). Syntetyczny worker `delegate` BEZ `aspect` nazywa się `pkm-sub`. Byt istnieje tylko w kodzie (nie na dysku), więc jest niezniszczalny bez żadnego mechanizmu ochrony. Syntetycznego suba identyfikuje się po nazwie `PKM_SUB_NAME`, nie przez porównanie z rolą `worker`; porównanie `role === 'worker'` jest poprawne przy wyborze listy modeli w edytorze.
- **Kopia, nie link:** `instantiate(slug, agentName, {subAgentLoader})` odlewa kopię pod nazwą `<agent-slug>-<slug szablonu>` (konwencja widoczności `getVisibleSubAgentsForAgent`), kolizja → sufiks `-2`. Kopia niesie `from_template: "<nazwa> vN"`; osobne pole `version` nie wchodzi do żywego YAML-a. `SubAgentLoader` czyta i zapisuje `from_template` (pole przelotowe).
- **Edycja szablonu:** zmienia wyświetlaną `name` w YAML i cache, a slug oraz folder pozostają stałe. Komunikat sukcesu używa nazwy zwróconej przez zapis.
- **Formularz:** dla roli `worker` lista modeli pochodzi ze slotu `sub_worker`; pozostałe role używają slotu `researcher`. Zmiana roli aktualizuje listę. Przy otwarciu zachowany jest model spoza obecnej biblioteki, aby sama edycja opisu go nie usuwała. `max_iterations` przyjmuje tylko liczbę całkowitą w widełkach `LIMIT_SPECS.subagent_max_iterations_worker` (dziś 1..100); widełki pola, walidacja i komunikat biorą je z jednego miejsca (`editorDecisions.maxIterationsBounds`), a błąd pokazuje się przy polu i blokuje zapis. Domyślne narzędzia nowego suba w edytorze (`EDITOR_DEFAULT_TOOLS`: `search`, `read`, `list`, `check_syntax`) to co innego niż `DEFAULT_SUB_AGENT_TOOLS` workera `delegate`; decyzja o rozwinięciu „Zaawansowanych” porównuje z tą pierwszą listą i z `DEFAULT_LIMITS`. Narzędzia, zakres, limity i przełącznik aktywności są w sekcji „Zaawansowane”; sekcja otwiera się dla istniejących niestandardowych wartości, w tym wyłączonego szablonu. Foldery są twardą granicą, natomiast frontmatter, sekcje i przypięte notatki są tylko wskazówkami i nie blokują dostępu. Odznaczenie w edytorze wszystkich narzędzi zapisuje jawne `tools: []`, czyli sub bez narzędzi, tak samo przed i po ponownym odczycie z dysku; edycja istniejącego suba zachowuje jego listę.
- **Kasowanie szablonu:** potwierdzenie mówi, że odlane kopie pozostają i działają dalej. Nazwy rozpoznaje po pełnym zapisie `from_template` jako `<nazwa> vN`, dzięki czemu szablon `Raport` nie przejmuje kopii szablonu `Raport v2`. Po zmianie nazwy starsze kopie mogą być nierozpoznawalne. Potwierdzenie subów używa własnego klucza i18n, aby wspólny tekst skilli nie dostał placeholdera `copies`.
- **Globalny sub:** `settings.pkmAssistant.globalSubTemplate` (slug szablonu albo `null`). To konfiguracja, której `DelegateTool` używa dla delegacji BEZ `aspect`, **dla wszystkich agentów**. `null` = fabryczny `pkm-sub` (zawsze dostępny jako odwrót). Wybór klika się na kartach zakładki „Szablony subów"; zawsze dokładnie jeden globalny. **Fail-soft:** brakujący / niekompletny / nieparsowalny szablon → `pkm-sub` + `log.warn`, delegacja nigdy nie pada przez złą decyzję usera.
- **Przecięcie narzędzi rodzic∩sub (`SubAgentRunner._getTools`) NIETKNIĘTE** - granica bezpieczeństwa zostaje bez zmian, także dla workera z szablonu.
- **Rama suba wspólna dla wszystkich:** `resolveWorkPrompt(agent, 'subagent_frame_prompt', …)`, łańcuch agent > global > factory. Szablon NIE ma własnego pola ramy - rama edytowalna wyłącznie w Ustawieniach → Prompt.
- **UI:** `SubAgentsBackstageTab` pokazuje kartę `pkm-sub` (read-only) + karty szablonów; `SubAgentEditorModal` ma tryb `{template:true}` i checkbox `{alsoTemplate:true}`; `SubAgentDetailView` obsługuje `params.template` i pokazuje ślad `from_template`.

### Szablon fabryczny `researcher`

`ensureFactoryTemplates()` (`modules/agents/factoryTemplates.js`, seed RAZ przez marker `.factory-seeded-v1`) dokłada do magazynu szablonów fabrycznego **`researcher`**: `tools: [search, list, read, web_search, web_read]`, `max_iterations: 12` (deep research potrzebuje więcej niż default workera), `max_tool_result_length: 15000`, KNOWLEDGE z ostrym promptem jakości (dosłowne cytaty + URL/wikilink przy każdym; format odpowiedzi USTALENIA/LUKI/ŹRÓDŁA; „lepiej nie znalazłem niż zmyślona pewność"). Treść w i18n (`factory.template.researcher.*`).

Odlew per agent = `<agent-slug>-researcher` (standardowe `instantiate`). Przepisy skilli deep-research delegują `aspect:"researcher"` - fuzzy match (`endsWith('-researcher')`) trafia odlew; brak odlewu → przepis każe powtórzyć bez `aspect` (jedzie `pkm-sub`). Kasacja szablonu przez usera SZANOWANA (nie wraca po restarcie). Jeden szablon obsługuje OBA tryby researchu (web+vault) - skrzynka pełna, przecięcie rodzic∩sub i tak tnie (agent bez web = sub bez web_search).

---

## Zależności

**Importuje z:**
- `core/utils/yamlParser` (parseYaml, stringifyYaml)
- `core/utils/slugify`
- `core/utils/Logger`
- `core/i18n/index.js` (`t`)
- `modules/agent-loop/index.js` (`runAgentLoop`, `ArrayMessageStore` - wspólna pętla tool-callingu z czatem)

**Importowany przez:**
- `modules/agents/AgentManager.js` - `SubAgentLoader` (centralny manager agentów, instancjuje per plugin)
- `modules/tools/DelegateTool.js` - `SubAgentRunner` tworzony dla delegacji.
- `modules/agents/profile/profile_team.js` - „od zera" bierze `loadSubAgentEditorModal()`
  z barrela (leniwy `import()` w handlerze kliknięcia). Sam `SubAgentEditorModal.js` mieszka
  TUTAJ, nie w `modules/shell/` - wewnątrz modułu wołany wprost, na zewnątrz przez leniwy
  akcesor, bo statycznie importuje `obsidian`, a barrel subów musi zostać obsidian-free
  (`DelegateTool`/`TriggerPopup` mają testy w AVA).
- `modules/shell/sidebar/{BackstageViews,DetailViews,HomeView}.js` - listing + counter (DI)
- `modules/agents/profile/{profile_prompt,profile_team}.js` - profil agenta (DI)

---

## Gotchas

- Prompt pod-agenta w `SubAgentDetailView.ts` renderuje `renderUntrustedMarkdown`, bo plik pod-agenta mógł zapisać model: zdalne obrazy są zaślepką z przyciskiem „Pokaż”, a zgoda żyje tyle, co widok.

- Dynamiczny import `obsidian` nie działa w paczce CommonJS pluginu; symbole hosta importujemy statycznie, a strażnik AST w `modules/ui-components/hostImports.test.ts` zabrania dynamicznych importów `obsidian` i `electron` w źródłach produkcyjnych.

- ⚠️ **Zasada zamrożenia stanu tury: bieg suba NIE CZYTA globalnych luster pluginu.**
  Delegacja z głównego czatu jest zawsze w tle, więc bieg z definicji przeżywa turę i dożywa
  chwili, w której user przełączył zakładkę. `agentManager.activeAgent`, `getActiveMemory()` i
  `plugin.currentAutonomy` opisują wtedy KOGOŚ INNEGO. Dlatego:
  - **pamięć** → `getAgentMemory(agentName)` po WŁAŚCICIELU biegu (argument `runTask`, ten sam,
    który ląduje w `SubTask.agentName`). Brak instancji dla nazwanej tożsamości = **odmowa
    zapisu**, nigdy zjazd na `getActiveMemory()`;
  - **tryb autonomii** → `RunOptions.autonomy`, zamrożony przy zleceniu dokładnie jak
    `scopeFolders`. Wartość jedzie: tura → `MCPClient` (`_invocationAutonomy`, zaufany
    znacznik, zawsze nadpisywany) → `DelegateTool` → `runTask` → `_executeTool`.
    `plugin.currentAutonomy` został **wyłącznie jako fallback** dla starych wołaczy.
  Dokładasz nową rzecz, której bieg potrzebuje (model, ścieżka sesji, uprawnienie)? **Przekaż ją
  w opcjach zlecenia**, nie sięgaj po nią z pluginu w trakcie biegu.
- ⚠️ **Komunikat błędu suba wychodzi z runnera JUŻ ZAMASKOWANY.** Maskowanie siedzi w
  `_extractSafeErrorMessage` - jednym miejscu, przez które przechodzą WSZYSCY trzej odbiorcy:
  rejestr biegów, plik aktywnej sesji w vaultcie i wynik oddany narzędziu `delegate` (czyli
  kontekst modelu rodzica). Zdarzenie strumienia bez `data` bez tej maski potrafi ujawnić
  komunikat będący całym `JSON.stringify(event)` razem z nagłówkiem `Authorization`. Dokładasz
  nową drogę wyjścia błędu? Bierz string z tej funkcji, nie z surowego `error`.
- ⚠️ **Padnięte narzędzie suba jest ZNACZONE, choć egzekutor nadal nie rzuca.** `_executeTool`
  mierzy wynik funkcją `toolResultStatus` (`core/index.js`, ta sama reguła co status chipa w
  czacie): porażka wraca do transkryptu suba linią `subagent.tool_error` (po polsku „Błąd
  narzędzia …", z pełnym payloadem, przez maskę wyżej) i zapala hak `onFailure`. `runTask`
  opakowuje `trace` pętli i tym hakiem stawia `status:'error'` na kroku `tool.post` (parowanie po
  KOLEJNOŚCI wywołań - jeden `tool.post` na wywołanie, bez dubli i bez zawyżania licznika), więc
  gałąź błędu w `subTaskPanelModel.detailFromPost` nie jest martwa. **Kontrakt „egzekutor NIE
  rzuca" zostaje** - sygnał idzie obok tekstu, nie zamiast niego.
- ⚠️ **Etykieta trace suba: `sub/<nazwa|rola|sub>#<znacznik 8 hex>-<licznik>`.** Licznik wywołań w
  procesie (base36), bo `delegate` z listą `tasks` odpala N workerów RÓWNOLEGLE - bez niego
  wszystkie pisałyby pod wspólną etykietą i przebiegów nie dałoby się rozdzielić. Konwencja jak
  w pętli głównej (`chat/<agent>#<id sesji>`); czas by nie wystarczył, bo równoległe suby startują
  w tej samej sekundzie. **Dopasowanie etykiety musi być PREFIKSOWE** (`<label>#`, nie goły
  `startsWith(label)`) - `sub/pkm-sub` nie może łapać `sub/pkm-sub-extra` (pokryte testem w
  `SubAgentRunner.test.ts`).
- ⚠️ **Źródłem śladu suba jest REJESTR, nie plik.** `SubAgentRunner.runTask` zakłada bieg
  w `plugin.subTaskRegistry` (`create`) pod TĄ SAMĄ etykietą co w trace (`id` taska = etykieta),
  a pętli podaje funkcję-tee `registry.traceFor(task)`. **trace.log jest PIERWSZYM KONSUMENTEM**
  zdarzenia `task:step` (subskrypcja żyje w konstruktorze `SubTaskRegistry`, gdy dostanie
  `traceLog`) - pisze przez `traceLog.scope(task.id)`, więc **format linii nie zmienia się o
  bajt**. Panel podglądu (pasek biegów w oknie czatu) jest DRUGIM konsumentem, bez dotykania
  runnera.
  - **Fallback bez rejestru** (`plugin.subTaskRegistry` puste - testy jednostkowe, stary bootstrap):
    runner woła `traceLog.scope(label)` wprost.
  - **Księgowość nigdy nie zmienia wyniku suba.** Rejestr jest fail-soft w środku (każda metoda
    w try/catch, `EventEmitter.emit` łyka wyjątki handlerów), a runner dodatkowo owija wołania
    w `_safeRegistry`. Wywalony rejestr = brak wpisu, nie wywalony sub.
  - **Maskowanie NA WEJŚCIU:** `step()` przepuszcza stringowe wartości pól przez wstrzykniętą
    maskę (`maskSensitiveData` w produkcji), więc każdy konsument dostaje dane już bezpieczne.
    `fail()` maskuje też treść błędu (API lubi zwrócić w niej klucz).
  - **Konkret `tool.pre` pochodzi z `fields.detail`.** Pętla wybiera dozwolone pole, pomija
    wartości `data:`, maskuje i tnie do 80 znaków przed emisją. Panel nie czyta surowych `args`.
  - **Sufity pamięci:** `maxStepsPerTask` 500 (kroki ponad limit NIE lądują w tablicy, ale
    zdarzenie leci dalej → plik ma pełny ślad) i `maxDone` 50 (najstarsze ZAKOŃCZONE biegi
    wypadają z mapy; biegi `running` nie są usuwane nigdy). `dispose()` na `onunload`.
- ⚠️ **Byt w rejestrze powstaje PRZED budową promptu, nie po niej.** `runTask` liczy etykietę i
  woła `registry.create` na samym początku `try`, zanim padnie pierwszy `await` - bo delegacja
  w tle musi oddać modelowi `task_id` biegu, który dopiero rusza. Skutek uboczny (pożądany):
  wyjątek z `_buildTaskPrompt` domyka byt przez `fail`, a nie znika bez śladu.
  - **Dostawcą wyników z kolejki notifiera jest `ChatView`** (`modules/chat`): wpina się przez
    `setDeliverer` i `setNoticeDeliverer` w `onOpen` PO odtworzeniu sesji (dopiero wtedy stoją zakładki, do których
    dopasowuje się `origin`) i odpina w `onClose`. **Polityka aktywnej zakładki:** auto-tura
    wymaga aktywnej, bezczynnej i niezamykanej zakładki adresata oraz pozostałych bramek dostawy.
    Czat zwraca `false` także przy przyjęciu wyniku, po czym asynchronicznie zajmuje wpis przez
    `claimNotices`. Po dopisaniu wiadomości wykonuje `ack`, a w przeciwnym razie `release`.
    Pytania suba używają tego samego protokołu. Niedostarczony wpis zostaje w kolejce do
    kolejnego `drain()`; auto-tura na niewidocznej zakładce jest zabroniona.
    ⚠️ Notifier trzyma JEDNEGO dostawcę, a jego kolejka żyje w RAM. Po restarcie czat oddaje
    niedoręczone wyniki przez `requeue(task)`: raz na bieg w jednym uruchomieniu, bez dostawy od ręki.
    **Po Stopie czat nie odpala automatycznie zaległych wyników.** Notifier woła dostawcę WPROST
    z `_onFinished` (`task:finished`), z pominięciem `set_generating` - a bezpiecznik czatu „po
    Stopie nie sięgamy sami po zaległe wyniki" (`_drainSuppressed`) musi więc siedzieć w jednym
    wspólnym wąskim gardle: `_deliverSubTaskResult`. Inaczej sub kończący bieg tuż po Stopie
    startowałby auto-turę z własnym raportem. Po stronie notifiera nic się nie zmienia - `false`
    znaczy „zostaw w kolejce".
  - Pola `options` runnera: `origin` i `background` (lecą **1:1** do `registry.create`, runner ich
    nie interpretuje) oraz `onTaskCreated(task)` - hak wołany ZARAZ po `create`, pod tym samym
    `_safeRegistry` co reszta księgowości. **Bez rejestru hak nie jest wołany** (fallback bez
    zmian), a wyjątek z haka nie może wywrócić suba.
- ⚠️ **„Stop" z panelu to PROŚBA, nie egzekucja.** Rejestr nie wie, jak się ubija suba - trzyma
  cudzą funkcję. `DelegateTool` wpina uchwyt przy admisji rezerwacji, a następnie w haku
  `onTaskCreated` wiąże go z bytem runnera. Przerwanie idzie dokładnie tą samą
  drogą co timeout delegacji: `abortCtl.aborted = true` (pętla staje między iteracjami) +
  `abortCtl.stop()` (`stop_stream` modelu). Dotyczy WSZYSTKICH trzech ścieżek delegacji -
  multi-task, single w tle i single BLOKUJĄCY (tam hak istnieje wyłącznie po to).
  - `requestStop(id, by = 'user')` zwraca `true`, gdy przyjęto Stop żywego biegu lub rezerwacji w poddrzewie,
    również przed podpięciem uchwytu. Ustawia znacznik `stopRequested` na karcie (panel rysuje „zatrzymywanie…") i zapisuje
    krok `stop.requested {by}` - nowy TYP zdarzenia w trace.log. `by` to nadawca (`user` z paska
    i domyślnie, `lead` z narzędzia prowadzącego, `system` z zamknięcia i demontażu); pierwszy
    zapisany nadawca wygrywa i trafia do `outcome.end.by` zatrzymanego biegu.
  - **Dla biegu bez planu status zmienia się dopiero, gdy pętla naprawdę stanie** i domknie byt przez `finish`/`fail`
    (zwykle `aborted`). `stopRequested === true` przy `status === 'running'` to normalny stan
    przejściowy, nie awaria.
  - Uchwyt jest kasowany przy `task:finished` (subskrypcja BEZWARUNKOWA, w odróżnieniu od
    konsumenta trace), przy retencji i w `dispose()` - inaczej byłby wyciek domknięć.
- ⚠️ **Demontaż NAJPIERW zatrzymuje, POTEM odpina.** `dispose()` NICZEGO NIE ZATRZYMUJE - puszcza
  uchwyty, nie woła ich (i zostaje best-effort + idempotentny). Od zatrzymania jest
  `stopAll(reason)`: woła KAŻDY uchwyt (osobny try/catch, uchwyt który rzucił nie blokuje reszty),
  znaczy karty `stopRequested` i nadawcę `system` oraz zapisuje `stop.requested {by:'system', reason}`. `onunload` woła
  `stopAll('unload')` PRZED `subTaskNotifier.dispose()` / `dispose()` / `closeAll()` MCP -
  odwrotna kolejność zrywałaby kanały raportowania, ale zostawiałaby bieg mielący na vaultcie.
- ⚠️ **UI wysyłania wiadomości do biegnącego suba nie istnieje.** Komunikacja z biegnącym subem
  należy do AGENTA, nie do usera - user może bieg wyłącznie PRZERWAĆ (Stop). **Sam kanał ZOSTAJE
  i jest świadomie utrzymywany, nie jest martwym kodem:** `registry.postMessage` / `takeMessages`
  + hook `beforeContinue` w `SubAgentRunner` obsługują wiadomości agenta: `sub_agent message`
  sprawdza właściciela i fazę wątku, po czym wywołuje `postMessage` dla bieżącego biegu.
- ⚠️ **Widok czyta rejestr, nie odwrotnie - i mieszka w CZACIE.** Biegi pokazuje pasek pod
  zakładkami czatu (`modules/chat/chat/subTaskStrip.ts`), bo należą do agenta i sesji, nie do
  globalnego sidebara. Pasek bierze `plugin.subTaskRegistry.list()` + `plugin.subTaskNotifier.pending()`
  i oddaje je czystemu `buildStripModel`. Wszystko, co da się policzyć źle po cichu (bieg z
  cudzej zakładki, duplikat wiersza, licznik z sufitu `maxStepsPerTask`), siedzi w modelu i ma
  testy AVA modelu oraz renderu w `modules/chat/chat/subTaskStrip.test.ts`; widok robi DOM. ⚠️ **`subTaskPanelModel.ts` NIE MOŻE
  zacząć importować `obsidian` ani i18n** - idzie do barrela zwykłym re-eksportem, a barrel modułu
  musi zostać obsidian-free (wiszą na nim testy AVA `DelegateTool`/`TriggerPopup` i sam moduł
  chat). Etykiety dobiera widok.
- `buildStripModel` grupuje biegi według `SubThread.runIds` i filtruje wątki po pełnym właścicielu: agent, ścieżka sesji i epoka. Biegnący bieg z wątku starej sesji pozostaje widoczny jako osobny wiersz. `StripRow.state` jest unią z `kind`; zawiera kolejkę z numerem miejsca, fazę wątku, `stopRequested`, outcome ostatniego biegu albo oczekiwanie notifiera. Częściowy wynik ostatniego biegu pozostaje oznaczony na chipie także po przejściu wątku do `idle`. Każdy bieg ma własny stan w osi, a zamknięty wątek zachowuje oś biegów.
- `StripRow.selection` przekazuje wybór suba do paska także przed pierwszym biegiem, z `SubThread.selection` dla wątku w kolejce.
- Samodzielny i osierocony bieg musi należeć do aktywnego agenta także wtedy, gdy jego `origin.sessionPath` pasuje do sesji. Wynik nadal oczekujący w notifierze uzupełnia dane biegu po retencji rejestru; ten sam bieg pozostaje jednym wierszem wątku. Liczniki tokenów biegu w toku czytają sumę zapisanych pól `in` i `out` z kroków `model.done`, gdy wynik biegu nie ma jeszcze `usage`.
- Limit `bieg N z M` pochodzi z `SubTaskRegistry.getThreadMaxRuns()`, który czyta zamrożony config albo domyślny limit rejestru. `postMessage` zachowuje w kroku `user.message` liczbę znaków i zmaskowany podgląd do 200 znaków.
- Szczegóły wiersza obejmują maksymalnie 20 ostatnich kroków, liczniki biegu liczone z pełnych zachowanych danych rejestru, efekty z wynikiem sprawdzenia oraz potwierdzone cele, które miały istnieć, lecz ich stan jest niezgodny z oczekiwaniem. Sprawdzenie efektu jest kojarzone z biegiem po narzędziu, akcji, stanie i celu; przy identycznych efektach w kilku biegach rejestr nie przechowuje osobnego identyfikatora sprawdzenia. Brak treści kroku lub treści odpowiedzi pośredniej nie jest uzupełniany przez model.
- Efekty w szczegółach pochodzą wyłącznie z `outcome` wybranego biegu. Zbiorcze `SubThread.effects` może uzupełnić stan sprawdzenia jego efektu, lecz bieg bez `outcome` pokazuje pustą listę efektów i brakujących celów, nawet gdy wątek pamięta dorobek wcześniejszego biegu.
- Przy częściowym końcu `StripRun.outcome` pokazuje najpierw `result.handoff`, potem `partial.text`, a dopiero dla biegu bez awarii `result.text`. Jeśli istnieje dorobek i błąd, `StripRun.endReason` niesie błąd osobno. Bez dorobku pozostaje sam komunikat błędu.
- Model przekazuje karcie biegu osobno klucze etykiet przyczyny końca i kompletności.
- ⚠️ **`runTask` mówi, JAK sub zszedł - i czy w ogóle dojechał.** Zwrotka niesie `stoppedBy`
  (`natural` = model domknął sam, `backstop` = skończyły się iteracje, `abort` = ubity z
  zewnątrz, `error` = wyjątek) oraz `failed: true` **wyłącznie** w gałęzi `catch`. Tekst błędu
  ZOSTAJE w polu `result` (kompatybilność), ale to `failed` decyduje, że `DelegateTool` odda
  modelowi `{success:false}` - patrz `modules/tools/CLAUDE.md`.
  - **`'error'` powstaje w runnerze, nie w pętli.** `runAgentLoop` przy wyjątku po prostu rzuca
    dalej i nie zna takiej wartości; runner ją nadaje w `catch`.
  - **Backstop nie jest wyjątkiem, ale nie jest też sukcesem.** Sub, któremu skończyły się
    iteracje, ma `stoppedBy:'backstop'` i `outcome.end.kind:'limit'`, więc `completeness` nigdy
    nie jest `unconfirmed`. `DelegateTool` oddaje wtedy `success:false` z `partial_result`
    (dorobek zachowany), a nie sukces (reguła 6.1, `modules/tools/CLAUDE.md`). Rozróżnienie
    „zaślepka czy dorobek" widać w `outcome.hasAnswer`/`hasMaterial` i w trace pętli
    (`loop.end … fallback=1`, patrz `modules/agent-loop/CLAUDE.md`).
- ⚠️ **`postMessage` to DORĘCZENIE PRZY NAJBLIŻSZEJ ITERACJI, nie przerwanie.**
  `registry.postMessage(id, tekst)` wrzuca polecenie do kolejki biegu; runner zdejmuje je hakiem
  `beforeContinue` (wiadomości sterujące; koordynator używa też hooków iteracji i zakończenia) i dopisuje do transkryptu jako
  wiadomość usera z ramką `subagent.steer_prefix`.
  - **Sub w środku długiego strumienia przeczyta ją dopiero po nim** - hak leci między
    wywołaniami modelu, a nie w trakcie. **Sub, który wszedł już w ostatnią iterację (backstop),
    może jej nie przeczytać wcale**: kolejka znika razem z biegiem (`task:finished`). Od twardego
    zatrzymania jest `requestStop`, nie wiadomość.
  - `postMessage` zwraca `true` tylko, gdy bieg istnieje, ma status `running`, tekst nie jest
    pusty i kolejka nie jest pełna. **Sufit (`maxMessagesPerTask`, default 10) ODMAWIA zamiast
    wypychać najstarszą** - cicha utrata polecenia sterującego byłaby gorsza od uczciwego „nie
    zmieściło się".
  - Ślad: `user.message {chars}` - nowy TYP zdarzenia w trace.log. Do logu idzie sama DŁUGOŚĆ;
    treść i tak siedzi w transkrypcie suba, a w kolejce jest już przepuszczona przez maskę
    (`maskSensitiveData`).
  - **Bez rejestru hak NIE jest podpinany.**
- ⚠️ **`options.onGateAdmitted` to PRZELOT, nie logika runnera.** Runner podaje go pętli 1:1
  (`RunAgentLoopOptions.onGateAdmitted`) i sam nie wie, po co komu ten sygnał - czyta go
  `DelegateTool`, żeby budżet CAŁEGO zadania (`delegation_timeout_ms`) liczył czas ROBOTY, a nie
  stania w kolejce bramki platformy lokalnej. Bez tej opcji nic się nie zmienia (jak
  `shouldAbort`). Szczegóły mechanizmu: `modules/tools/CLAUDE.md`.
- ⚠️ **Dziedziczenie autonomii: tryb pytań przychodzi ze ZLECENIA.** `SubAgentRunner._executeTool`
  woła `mcpClient.executeToolCall(toolCall, agentName, { autonomy: execOptions.autonomy ??
  this.plugin?.currentAutonomy })` - sub-agent PYTA (albo nie) tak jak tura, która go odpaliła.
  Czytanie wyłącznie plugin-globalnego zwierciadła zamiast przekazanej wartości sprawiłoby, że
  sub odpalony w trybie `all` dokańczałby bieg w `yolo`, gdyby user przeskoczył na inną zakładkę
  w trakcie. Zwierciadło zostaje fallbackiem dla wołaczy, którzy trybu nie przekazują. Autonomia
  nie nadaje uprawnień - sub-agent i tak jest ograniczony przecięciem whitelisty rodzic∩sub.
- ⚠️ **Budżet i Stop narzędzia są kontekstem runtime.** `runAgentLoop` przekazuje do callbacku
  `executeToolCall` drugi argument `ToolExecutionContext` `{resultBudgetChars, shouldAbort}`;
  cap jest wyliczony dla pierwotnej nazwy narzędzia. `_executeTool` przenosi oba pola do
  `MCPClient`, który przekazuje built-inom czwarty argument `BuiltinToolExecutionContext`.
  Ten zawiera `resultBudgetChars`, `effectiveResultBudgetChars` (sufit read/text 12000),
  `shouldAbort`, `authorizeFileRead(canonicalPath)` i `serializeFinalResult(result)`. Runtime
  nigdy nie bierze limitu ani tożsamości z argumentów modelu. Przy błędzie bounded read/text
  runner maskuje sekrety i zachowuje JSON oraz limit. Maska uszkadzająca znak ucieczki
  powoduje zwrot bezpiecznego kodu z opcjonalnym `restart_offset`; za mały budżet daje
  `budget_too_small` albo `B`. Zwykłe błędy nadal dostają `subagent.tool_error`.
  `read` sprawdza `authorizeFileRead` na każdej stronie przed I/O. Bez `MCPClient`
  bezpośredni fallback runnera nie ma pełnego kontekstu uprawnień i przekazuje
  callback odmawiający, więc odczyt vaulta kończy się `access_denied`.
- ⚠️ **`ChatModel.stream()` NIE concurrent-safe** - sub-agenci muszą skipować cache. Patrz
  `SubAgentRunner._executeTool` przez MCPClient + `modules/models/modelResolver.js` skipCache logic.
- ⚠️ **`max_tokens` musi być explicit** w `streamToCompleteWithTools` options - inaczej
  `to_openai()` nie wysyła do API → truncated odpowiedzi. Default w runnerze: `maxTokens: 16384`.
- ⚠️ **Limity iteracji/timeout/długości = `config/limits.js`, JEDEN moduł.**
  `subagent_max_iterations_worker: 25` (worker na sensownej robocie potrafi zjeść dużo iteracji,
  sufit 100), `delegation_timeout_ms: 900000` (sufit 30 min - zegar ścienny to awaryjny sufit,
  głównym strażnikiem jest **watchdog ciszy** `subagent_stall_timeout_ms: 180000` przekazywany
  pętli jako `stallTimeoutMs`; do tego `subagent_salvage_max_chars: 12000` → `salvageMaxChars` -
  skrót dorobku przy padzie syntezy, oraz `subagent_result_max_chars: 60000` - sufit FINALNEGO
  wyniku suba przy doręczeniu do maina, 0 = bez limitu), `max_tool_result_length: 15000` (surowe
  zrzuty narzędzi SUBA - wynik suba dla maina ma własny, większy sufit), `subagent_prompt_max_chars: 24000`,
  `delegation_context_max_chars: 48000`. `subagent_max_iterations_strategist` nie istnieje - nie
  ma roli strategist. `SubAgentRunner.runTask` czyta limity przez `getLimits(this.plugin?.env?.settings)` -
  per-sub-agent config (`config.max_iterations` itd.) nadal wygrywa; `getLimits` daje default gdy
  config nie ma pola. User może nadpisać przez Settings → Limity.
- ⚠️ **Walidacja w `DelegateTool`: pusty task → odmowa.** Patrz `DelegateTool.js:84,98`.
- ✅ **`modelRole = 'researcher' | 'strategist'` w `DelegateTool.js`** - `DelegateTool` nie
  tłumaczy roli na `minion/master`, a `modelResolver` mapuje nazwy do legacy slotów biblioteki
  modeli bez deprecation warning.
- ⚠️ **Rama suba = fabryka `framePrompt.js`, nie hardcode w runnerze.** Stały szkielet (nagłówek
  + „pull pamięć" + ZASADY) żyje w `framePrompt.js` z placeholderami; `_buildTaskPrompt`
  rozwiązuje go przez `resolveWorkPrompt(agent, 'subagent_frame_prompt', settings, factory)`
  (łańcuch agent>global>factory) i wstrzykuje mechaniczne sekcje (METHOD z `config.prompt`,
  SCOPE z `config.scope`, BUDŻET z limits). **User-editowalna** globalnie (Settings→Prompt)
  i per agent rodzic (nie przez template z `modules/prompts/`).
- Fabryczna rama suba idzie za językiem instrukcji modelu i liczy się raz na bieg.
  `defaultSubAgentFramePrompt()` pobiera tekst PL lub EN z klucza `subagent.frame`.
  Fabryczna rama pomija puste opis, metodę i zakres. Własne ramy nadal dostają domyślny opis.
  Bloki składane w kodzie (METHOD/SCOPE/BUDGET + domyślny opis suba) idą przez klucze
  `subagent.frame.*` w i18n; `_buildTaskPrompt` skleja je przy każdym biegu, więc zmiana języka
  w sesji działa bez restartu.
  **ADRESY zostają identyczne w obu językach** (to nie proza): literal `scope="memory"`, nazwy
  narzędzi `search`/`read`/`list` i `delegate`/`agent_delegate`, nagłówek `SCOPE:`. `BUDŻET:` →
  `BUDGET:` SIĘ tłumaczy - nic go nie parsuje.
  **Nic w kodzie nie parsuje tej ramy ani odpowiedzi suba po tekście:** status biegu liczy
  `toolResultStatus` (flagi `isError`/`success`, `core/utils/toolResultStatus.ts`), a `stoppedBy`
  nadaje runner - żadnych markerów tekstowych. Dlatego tłumaczenie jest bezpieczne; scenariusze
  harnessu subów (40/41/43) też nie pinują treści ramy.
  Strażnicy: `SubAgentRunner.test.ts` - render EN bez ani jednego polskiego znaku, render PL,
  lista ADRESÓW obecna w obu, literalna lista placeholderów `[AGENT_NAME, BUDGET, DESCRIPTION,
  METHOD, SCOPE, SUB_NAME]` w obu i zero placeholderów w gotowym prompcie, override
  agent > global > fabryka w obu językach. Testy pinujące polskie napisy jadą pod
  `setLocale('pl')` i wracają do `'en'`.
- ⚠️ **`_getTools(toolNames, parentAgent, callerToolNames)` ma TRZY składniki przecięcia.** Na
  piętrze >1 `parentAgent` to nadal agent GŁÓWNY (sub chodzi pod jego tożsamością), więc
  `filterByAgent` sam nie chroni: read-only sub z `tools: [read, delegate]` mógłby wystawić
  wnukowi pełną listę narzędzi agenta przez `delegate {aspect:"worker"}`. Trzeci składnik to
  whitelista suba ZLECAJĄCEGO - `RunOptions.callerToolNames`, podawana przez `DelegateTool` ze
  znacznika `_invocationToolNames`.
  - **`_executeTool` przekazuje własną whitelistę suba dalej do `MCPClient`**
    (`callerToolNames: [...allowedToolNames]`) - to ona staje się znacznikiem dla delegacji
    piętro niżej. Lista jest już przecięciem rodzic∩sub, więc łańcuch może się tylko zwężać.
  - **`RunOptions.scopeFolders` przychodzi już PO przecięciu** z zakresem wołającego (liczy je
    `DelegateTool` przez `AccessGuard.intersectScopeFolders`). Runner go nie interpretuje na
    ścieżce z `MCPClient` - niesie 1:1 dalej, egzekwuje go `PermissionSystem.checkPermission` po
    drugiej stronie. Zakresy rozłączne kończą się odmową delegacji, więc runner nigdy nie dostaje
    pustej listy „na wszelki wypadek". **Wyjątek - ścieżka fallback BEZ `MCPClient`**
    (`_executeTool`, `SubAgentRunner.ts`): runner NIE umie wyegzekwować `scopeFolders` na tej
    ścieżce, bo woła `tool.execute()` wprost i omija `PermissionSystem` w całości. Zamiast
    fail-open (cicho rozszerzyć suba z „konkretne foldery" na „cały vault"), niepusty
    `scopeFolders` na tej ścieżce = odmowa wykonania KAŻDEGO narzędzia
    (`subagent.tool_scope_unenforceable`). Brak `scopeFolders` w `execOptions` przechodzi bez
    zmian.
- ⚠️ **Pusta instrukcja KASUJE `KNOWLEDGE.md`** (`SubAgentLoader.saveSubAgent` i
  `SubAgentTemplateStore._write`). Naiwne `if (data.prompt)` zostawiłoby starą treść na dysku:
  cache mówiłby „pusto", user dostawałby „zapisany", a `loadAllSubAgents()` po restarcie
  wstrzykiwałby subowi SKASOWANĄ metodę (a szablon niósłby metodę z poprzedniej wersji). Próg
  jest ten sam co przy odczycie - `prompt.trim()`, bo `_loadSubAgentFromFolder` i cache i tak
  trymują.
- ⚠️ **`deleteSubAgent`/`store.delete` mogą zwrócić `false` i TĘ wartość trzeba przeczytać.** Decyzja
  o komunikacie mieszka w czystym `deleteOutcome.ts` (`resolveDeleteOutcome`): tylko `true`
  znaczy „Usunięto", cokolwiek innego (w tym `undefined` z opcjonalnego łańcucha) to
  `modal.sub_agent.delete_failed` - modal zostaje otwarty, kafel Zaplecza nie znika. Dla żywego
  suba `deleteSubAgent` usuwa pusty folder, a dodatkowe pliki zachowuje i wymienia w ostrzeżeniu;
  w obu przypadkach usuwa wpis z cache i zwraca `true`. Błąd sprzątania pustego folderu daje
  `false`. `SubAgentTemplateStore.delete` ignoruje błędy sprzątania folderu: po usunięciu plików
  szablonu zwraca `true` i usuwa wpis z cache, a dodatkowe pliki pozostają na dysku.
  Gdy usunięcie któregoś pliku szablonu (`SUB_AGENT.yaml`, `KNOWLEDGE.md`) rzuci, zwraca `false`,
  a wpis zostaje w cache.
- ⚠️ **Handler kafla Zaplecza przechwytuje odrzuconą obietnicę.** `renderUseAtAgentButton`
  (`ui-components/backstage_helpers.ts`) porzuca obietnicę z `onPick(agent.name)`, więc handler
  owija operację przez `guardTemplateUse`. Czyste `useTemplateWithCompensation` wykonuje odlew i
  przypisanie; jeśli przypisanie rzuci, próbuje usunąć kopię pod dokładną nazwą zwróconą przez
  `instantiate`. Nieudane sprzątanie trafia osobno do `log.error`, a użytkownik dostaje klucz
  `backstage.template_use_failed`.
  ⚠️ Pas bezpieczeństwa w SAMYM `renderUseAtAgentButton` (`Promise.resolve(onPick(...)).catch(...)`)
  **nie jest dołożony** - to plik innego modułu, więc każdy nowy handler kafla musi sam się
  owinąć.
- ⚠️ **`subagent_error` ma TEN SAM kształt bloku co `subagent_call`.** Te same pola nagłówka
  (`role`/`prompt`/`result`/`duration_ms`), status niesie treść `result` - a jest nią to samo
  zdanie `subagent.error`, które dostaje agent zlecający (plik sesji i wołacz mówią jedno). Odczyt
  tego bloku zależy od mapowania typu w `roleFromEvent` (`modules/memory/activeSessionFormat.ts`) -
  bez wpisu tam parser POMIJA cały blok razem z jego numerem. **Nowy typ zdarzenia biegu = wpis
  w `roleFromEvent` i `isSubRunEvent`**, bo dziennik biegu nie jest wypowiedzią prowadzącego. Paragon
  biegu niesie w `result.run` napis (ID biegu); po nim czytnik odróżnia go od paragonu tury, więc nie
  zmieniaj go na liczbę. Szczegóły: `modules/memory/CLAUDE.md`, „Dziennik pomocników”.
- ⚠️ **`asTranscript` w `_executeTool` tnie base64 z wyniku `generate_image` PRZED
  `JSON.stringify`.** `GenerateImageTool` zwraca w sukcesie pełny base64 zapisanego obrazu (obok
  `path`/`note_path` - obraz JEST już w vaulcie, base64 służy TYLKO ścieżce czatu z modelem
  vision). Bez cięcia transkrypt suba różni się tu od czatu (który obcina `copy.base64`) - realny
  obraz (rzędu setek tysięcy znaków base64) zjadałby niemal cały sufit `max_tool_result_length`
  transkryptu suba (domyślnie 15000 - `config/limits.ts`), wypychając
  `format`/`revised_prompt`/`message` poza limit, i byłby budowany od nowa (`JSON.stringify`) przy
  KAŻDEJ kolejnej iteracji pętli. Helper `stripImageBase64ForTranscript(toolName, result)`
  (top-level w `SubAgentRunner.ts`) działa WYŁĄCZNIE na `generate_image` z niepustym `base64`
  (inne narzędzia, błędy, `generate_image` bez base64 przechodzą bez zmian); zamiast base64
  dokłada jednolinijkową adnotację rozmiaru (`[image ~N kB - ...]`, wzór `normalizeMcpResult` w
  `modules/tools/ExternalMcpManager.ts`). Wpięty w JEDNYM miejscu (`asTranscript`), więc obejmuje
  OBIE ścieżki egzekucji (`MCPClient` i fallback bez klienta). **Dokładasz narzędzie, które
  zwraca duży binarny payload w wyniku (base64/podobne)?** Ten sam wzorzec - filtr po `toolName`
  w `asTranscript`, nie osobna kopia w `GenerateImageTool.ts` (jedno miejsce decyzji).

---

## Wątki sub-agentów

`SubTask` nadal opisuje pojedynczy bieg. `SubThread` z rejestru przechowuje właściciela
(`agentName`, `sessionPath`, `sessionEpoch`), konfigurację, rozmowę, efekty, listę biegów
i fazę `queued`, `running`, `idle` albo `closed`. Klucz właściciela musi być kompletny
i zgodny przy `beginRun`, który rezerwuje wątek synchronicznie. Wątki bez ścieżki lub epoki
sesji są jednorazowe. Wyjątek runnera, limit pięciu biegów, limit rozmowy 200000 znaków,
zamknięcie albo sprzątanie wyłącza ponowne użycie. Zamknięcie zwalnia rozmowę i zapis efektów.

Stop użytkownika zapisuje kolejność na biegu i wątku; `beginRun` atomowo wymaga odpowiednio
nowszej tury, a historyczny próg pozostaje po zdjęciu `userStop`.

Każdy kolejny bieg dostaje świeży prompt systemowy z konfiguracji pierwszego biegu,
zachowaną głęboką kopię rozmowy oraz wiadomość z ramką agenta zlecającego. Zestaw narzędzi,
zakres i limity pozostają zamrożone, także liczby zapisane w nowym prompcie systemowym; bieżąca
autonomia wznowienia (`options.autonomy`, ograniczona do autonomii rodzica w momencie wznowienia)
NIE jest nadpisywana starą wartością z `frozenOptions`.
Tożsamość modelu obejmuje `providerId` i `modelId`; zmiana platformy odmawia kontynuacji.
Wątek zachowuje do 100 najnowszych efektów ze wszystkich biegów i ponownie sprawdza ich cele
według zapisanego `ToolEffect.check` oraz tej samej ścieżki sprawdzania co po biegu.
Efekty z `check: none`, w tym ulotny `memory_save`, pozostają niesprawdzone bez I/O.
Potwierdzone usunięcie jest opisane jako usunięcie, a stan nieznany każe sprawdzić cel przed
powtórzeniem. Przed kontynuacją `countTokens` szacuje całą serializowaną wiadomość, w tym
`tool_calls` i `reasoning_content`. `modules/models/cache_utils.ts` zna limity odpowiedzi, ale
nie okna kontekstu modeli, więc limit zastępczy wynosi 128000 tokenów z marginesem 16384 tokenów
na odpowiedź.

Idle wątki są sprzątane przy `createThread` i `endRun`, bez timerów: po 30 minutach
bez aktywności oraz ponad trzy wątki w sesji, od najstarszego. Rejestr emituje
`thread:created`, `thread:idle` i `thread:closed`, które zapisują `thread.created`,
`thread.idle` i `thread.closed` do trace.
Retencja usuwa zamknięty wątek wraz z konfiguracją, gdy usunięto jego ostatni przechowywany bieg, także gdy zamknięcie nastąpiło po wyparciu tego biegu. Zamknięta rezerwacja kolejki czeka na `finishQueuedStop`. `pruneSession` usuwa też zamknięte wątki tej sesji.

Skrzynka `postMessage` dostarcza wiadomość w ramce od agenta zlecającego przez hak
`beforeContinue`, między wywołaniami modelu.

### Scheduler rozmowy (P2)

`SubTaskRegistry.acquire(owner, runId, signal): Promise<Lease>` synchronicznie kolejkuje bieg i przydziela najwyżej pięć dzierżaw dla pełnego klucza `agentName + sessionPath + sessionEpoch`. `tabKey` nie jest kluczem schedulera. Niepełny właściciel izoluje wywołanie po `runId`, zamiast łączyć obce rozmowy; nie uprawnia do zagnieżdżania. Wewnętrzny `SubTaskScheduler.ts` nie ma timerów ani zależności od UI. `Lease.release()` jest idempotentne; po zwolnieniu można wywołać `acquire` z tym samym ID, trafiając na koniec FIFO. Ponowne `acquire` bez zwolnienia odmawia. `getRunActivity(runId)` zwraca `queued | working | inactive` niezależnie od `SubTask.status`.

Opcjonalny czwarty argument `AdmissionGroup = Readonly<{limit}>` zachowuje szerokość pojedynczej listy dla lokalnego dostawcy. Grupa jest tożsamością obiektu danej paczki. Jej przydział jest atomowy z dzierżawą rozmowy: czekający nie trzyma dodatkowego slotu puli. FIFO obejmuje kolejne uprawnione wywołania tej samej rozmowy: scheduler wybiera pierwszy wpis z dostępnym limitem grupy, pomijając zablokowane wpisy bez zmiany ich kolejności. Zablokowany batch nie zatrzymuje niezależnej pracy przy wolnym slocie. Sygnał anuluje tylko oczekiwanie; po przydziale abort należy do runnera, a slot zwalnia dopiero `release`. `dispose` zamyka admisję i odrzuca oczekujących, bez uruchamiania następnych. Typy `Lease`, `AdmissionGroup` i `SubRunActivity` są w barrelu.

Testy: `SubTaskScheduler.test.ts` i `modules/tools/DelegateTool.scheduler.test.ts` - literalne wyniki, sterowane stream/done i `QuestionTestClock`, bez pollingu. Automatyczne oddawanie slotu przy pytaniu lub oczekiwaniu na dzieci dostarcza koordynator P5 opisany niżej.

### Rezerwacja z kolejki

Każde zadanie (pojedyncze i z listy `tasks`) dostaje `SubThread` w fazie `queued` przed admisją schedulera.
Rezerwacja zapisuje jego `selection`, aby pasek znał źródło wyboru przed startem biegu.
Runner dostaje `queuedThreadId` i przejmuje rezerwację przez synchroniczne
`beginQueuedRun(threadId, owner, frozenConfig)`. Przejście do `running` sprawdza
właściciela i fazę bez `await`; runner używa tego samego identyfikatora jako id biegu
i nie tworzy drugiego wątku. Konfiguracja pełna, w tym limity i model, jest kopiowana
przy starcie. Kontynuację rezerwuje synchroniczne `reserveContinuation(threadId, owner, runId, turn, relation)`: sprawdza dotychczasową zgodę na wznowienie, ustawia `queued` i `queuedRunId`, zachowując transkrypt, zamrożoną konfigurację i flagę `userStop` aż do faktycznego `beginRun`. Runner dostaje `reservedRunId`; `beginRun` przejmuje wyłącznie zgodną rezerwację i ponawia kontrolę właściciela oraz progu Stopu. Historyczne bezpośrednie `beginRun` z `idle` nadal działa. Syntetyczny koniec kolejki używa `queuedRunId` kontynuacji, więc nie nadpisuje pierwszego biegu ani nie dopisuje go drugi raz.

`allocateSubTaskId(name)` z publicznego barrela przydziela identyfikatory w formacie
`sub/<nazwa>#<znacznik>-<licznik-base36>`. Wątek zamknięty przed startem nie wywołuje modelu.
`finishQueuedStop(threadId, { background, taskPreview })` dopisuje syntetyczny bieg do
`thread.runIds` przed emisją `task:created` i `task:finished`, z wynikiem stopped/empty,
więc pasek zachowuje oś wątku, a zwykły notifier dostarcza wynik.
Jeśli rezerwacja nie wystartuje z powodu błędu konfiguracji/modelu/runnera, `finishQueuedFailure`
zapisuje zamiast tego syntetyczny bieg error z zachowanym komunikatem błędu i również wiąże go
z `thread.runIds`; tylko jawne zatrzymanie i unload używają `finishQueuedStop`.
`closeThread(threadId)` domyślnie zapisuje `closedBy: 'user'`; jawne `by` zachowuje
pierwszego nadawcę zamknięcia queued. `closeSessionThreads` i `closeAll` używają
`system`. `closeQueuedForOwners({ tabKeys, agentNames }, by)` zamyka wyłącznie queued:
jeśli origin ma `tabKey`, dopasowuje tylko zakładkę; `agentName` jest fallbackiem
wyłącznie dla origin bez `tabKey`. Wątki idle zostają bez zmian.

Przy osiągniętej głębokości runner ukrywa `delegate`, `agent_delegate` i `sub_agent`
w definicjach narzędzi. Backendowa bramka delegacji nadal obowiązuje.

### Model wyniku współdzielony z czatem

Barrel eksportuje `getStripStateLabelParts` oraz `buildSubTaskResultModel` z
`subTaskPanelModel.ts`, a także typy modelu wyniku. Model wyniku dostaje
`SubTaskResultThread`: `{ kind: 'reusable'; sub_id: string }` dla wątku wielokrotnego
albo wariant bez `sub_id`. Czat używa `thread.kind` i `sub_id` do wspólnej etykiety
stanu, sekcji efektów i informacji o kontynuacji. Logika etykiet i sekcji pozostaje
w jednym czystym modelu, współdzielonym z paskiem.
Naturalny koniec `finished` o kompletności `empty` dostaje etykietę „pusty wynik”.

## TODO

Najważniejsze:
- 🟠 YAML schema custom sub-agentów - doprecyzować schemat zakresu: foldery wyznaczają twardą granicę dostępu; frontmatter, sekcje i przypięte notatki pozostają wskazówkami bez egzekwowania
- 🟠 Hyperfocused per-akcja + klikalność w chacie

---

## Powiązane

- `modules/agent-loop/CLAUDE.md` - stamtąd przychodzi `runAgentLoop` (wspólna pętla tool-callingu z czatem; `streamToCompleteWithTools` w `modules/memory` zostało usunięte tym samym zadaniem)


U3: `SubTask.partial` and `publishPartial` expose a copied, masked snapshot via `task:partial` without completing the task. Runner failure retains actual tools, details, usage and partial; partial and terminal journaling use captured origin memory/path. Storage failure is explicit on the task, while notifier delivery still starts only at the terminal event.

## Identyfikatory biegów i wątków

Identyfikator biegu i wątku ma postać `sub/<nazwa>#<znacznik>-<licznik>`: znacznik to 8 znaków szesnastkowych losowanych przy załadowaniu modułu, licznik rośnie w danym uruchomieniu. Osiem znaków wystarcza do rozróżnienia uruchomień, a krótkie ID ułatwia modelowi przepisanie `sub_id` do narzędzia. Dawny format bez znacznika nie jest generowany w nowym uruchomieniu i niezakończone pokwitowanie jest pokazywane jako przerwane przez restart.

## Stop z paska

`SubTaskRegistry.stopThread(threadId)` synchronicznie sprawdza bieżącą fazę wątku: zamyka rezerwację `queued` jako user albo wysyła `requestStop` jako user do aktualnego biegu `running`. Dla pozostałych faz zwraca `false`.
Stop użytkownika zapisuje znacznik kolejności na wątku i biegu przed przerwaniem pracy; dla rezerwacji znacznik przechodzi do jej syntetycznego biegu. Kontynuację przyjmuje atomowo `beginRun` według progu ostatniego Stopu, który pozostaje także po zdjęciu `userStop`.

Sub-agent and template YAML may contain `effort: low|medium|high`. Invalid values are logged and ignored; absence never inherits from the lead. The editor resolves the model for an explicitly supplied agent through the runtime resolver (without an execution context it shows a neutral hint), template instantiation copies the choice, and the runner forwards it to model options.

### Stop poddrzewa (P3)

`requestStop(id, by): boolean` zbiera biegi i rezerwacje według `parentId` konkretnego biegu, także pod zakończonym rodzicem. `requestStopForOwner(owner, by): number` zatrzymuje rozmowę po pełnym `agentName + sessionPath + sessionEpoch`; niepełny właściciel zwraca 0. Liczba oznacza przyjęte żywe biegi i rezerwacje. Biegi bez kontekstu suba nadal przechodzą dotychczasową ścieżkę delegacji prowadzącego.

Transakcja schedulera wstrzymuje przydziały, zatrzaskuje anulowanie wszystkich członków przed zdarzeniami, usuwa oczekiwanie na slot, zamyka pytania i rezerwacje, wywołuje zapamiętane aborty od liści, a dopiero potem drenuje FIFO. Wyjątek uchwytu nie blokuje pozostałych; synchroniczne finish/release nie uruchamia zatrzymanej kolejki. Późny `attachAbort` natychmiast przerywa bieg. Reentrantne rezerwacje pod zatrzymanym rodzicem oraz w trakcie Stopu całej rozmowy są odrzucane. Odpowiedź na pytanie zatrzymanego biegu jest odrzucana już po ustawieniu zatrzasku, przed emisją zamknięcia pozostałych pytań.

Pierwszy nadawca Stopu i progi kontynuacji pozostają zachowane. Zatrzymany bieg może pozostać wątkiem `idle/reusable`; nowa legalna kontynuacja ma nowy runId. `finishQueuedStop` rozlicza anulowaną rezerwację raz, z oryginalnym podglądem zadania i flagą tła przekazanymi przez delegację. `stopAll` blokuje nowe przyjęcia do końca życia rejestru, obejmuje też rezerwacje, ale zgodnościowo zwraca liczbę bezbłędnie wywołanych uchwytów istniejących SubTask. Kolejność unload pozostaje `stopAll` przed `dispose`; samo `dispose` nie wywołuje już podpiętych abortów.

Testy: `SubTaskRegistry.stopTree.test.ts`, `modules/tools/DelegateTool.tree.test.ts`, `modules/chat/chat/chat_streaming.queuedStop.test.ts`. Kontrolowane stream/done, Promise i QuestionTestClock; bez pollingu i rzeczywistych opóźnień. P4-P6 pozostają poza P3.


### Adresowanie pytań i skrzynka rodzica (P4)

`ParentQuestion.recipient: QuestionRecipient` jest zamrożonym adresem: `{kind: 'lead'}` dla biegu bez rodzica albo `{kind: 'sub', runId}` wyliczonym z `SubTask.parentId`. Właściciel nadal oznacza pełną rozmowę prowadzącego, a adresat konkretny bieg, nigdy wątek. Rejestr odmawia otwarcia pytania do nieżywego lub obcego rodzica. Odpowiedź sprawdza ID pytania, właściciela i adresata; sub odpowiadający musi nadal pracować w tej samej sesji. Inny adresat daje `wrong-recipient`; stary wariant API nie pozwala prowadzącemu odpowiedzieć za rodzica. Kontynuacja rodzica nie przejmuje pytań skierowanych do jego poprzedniego biegu.

Publiczne `takeChildNotices(parentId): SubTaskNotice[]` opróżnia FIFO; `waitChildNotice(parentId, signal): Promise<SubTaskNotice | undefined>` odbiera jeden wpis albo zwraca `undefined` po abort, Stopie, końcu rodzica lub dispose. Obie metody współdzielą konsumpcję dokładnie raz. Zdarzenie między zewnętrznym `take` a `wait` pozostaje w kolejce. Sprawdzenie kolejki i rejestracja budzenia wewnątrz `wait` są synchroniczne, bez pollingu; samo budzenie nie zabiera wpisu. Zamknięte pytanie znika również przed powrotem obudzonego odbiorcy, a odczyt ponownie sprawdza termin zegarem monotonicznym. Abort usuwa wyłącznie oczekiwanie, nie zdarzenia. Skrzynka nie tworzy timerów; usuwa nasłuch abortu przy każdym rozstrzygnięciu.

`SubTaskInbox` jest prywatnym elementem rejestru. Dostaje pytania przed publikacją na zewnętrznej szynie oraz wyniki z `task:finished`, także błędy i terminalne rezerwacje. Wnuki trafiają wyłącznie do skrzynki rodzica, niezależnie od `background`; notifier czatu przyjmuje pytania do prowadzącego i wyniki bez `parentId`, zachowując dotychczasową regułę tła. Wynik czekający w skrzynce przeżywa retencję rekordu dziecka. Stop, koniec rodzica i dispose opróżniają jego skrzynkę, zwalniają oczekujących i blokują późne doręczenia.

Qg i eskalowane Qp zachowują osobne ID oraz osobne 300000 ms. Eskalacja nie odnawia Qg. Kanały człowieka pauzują oba pytania wyłącznie po pełnym właścicielu; dopiero ostatni zwolniony kanał wznawia zachowany czas. Testy `SubTaskInbox.test.ts` i `modules/tools/SubAgentTool.recipients.test.ts` sprawdzają literalne wyniki, granice 299999/300000, Qg -> Qp -> odpowiedź Qp -> odpowiedź Qg, dwa kanały człowieka, izolację rodziców, wyścigi, retencję i sprzątanie. Używają `QuestionTestClock` i zdarzeń, bez rzeczywistych opóźnień.

P4 dostarcza transport, a P5 podłącza go do runnera, udostępnia pytania wnukom i zwalnia dzierżawy podczas oczekiwania. Default 2 i trwałą historię dostarcza P6; renderer drzewa jest poza tym planem.


### Koordynator biegu (P5)

`SubRunCoordinator.ts` jest prywatny. Starszy rejestr DI bez API skrzynki zachowuje poprzednią pętlę. Publiczny typ `RunAdmission` (`release(): void`, `resume(): Promise<void>`) przekazuje runnerowi dzierżawę uzyskaną przed inicjalizacją modelu. `_withAdmission` zachowuje właściciela, ID i grupę przy ponownym wejściu FIFO. Zwolnienie dotyczy także grupy lokalnej platformy; sama bramka dostawcy pozostaje per stream. Licznik batcha pomija wywołania ucięte przez limit odpowiedzi (trzeci argument `onToolCallsParsed`), bo pętla nie oddaje ich egzekutorowi.

`onIterationStart` odzyskuje slot, odbiera pytania/wyniki bezpośrednich dzieci i dopisuje zamaskowane rekordy `Child notices:` do istniejącego transkryptu. `beforeFinish` chroni wszystkie naturalne wyjścia pętli: odbiera zaległy wynik albo zwalnia slot i czeka zdarzeniowo na dziecko. Po odzyskaniu slotu ponownie sprawdza ważność pytania. Zwrócone `continue` zużywa normalny budżet iteracji; nie powstaje druga pętla ani równoległy stream rodzica. Przedwczesna odpowiedź nie zostaje końcowym wynikiem. Backstop, błąd i Stop zatrzymują pozostałych potomków; późny callback nie wznawia rodzica.

Licznik całego batcha powstaje przed pierwszym wykonawcą. `ask_parent` oznacza oczekiwanie jednego narzędzia; dzierżawę i budżet oddajemy dopiero, gdy wszystkie pozostałe narzędzia się rozstrzygną. Odpowiedź wymaga odzyskania slotu przed dalszą pracą. `RunActivity` ma dodatkowe `waiting-children` i `queued`; `DelegateTool` pauzuje wtedy pozostały budżet, bez resetowania go. `onQuestion` służy do obserwacji samego pytania nawet podczas pracującego batcha.

Sub uprawniony do `delegate` dostaje kontrolne `sub_agent` także bez niego w YAML. Przy włączonym narzędziu automatyczna definicja i wykonawca dopuszczają tylko `message/list/stop/close`; P4 ogranicza je do własnych dzieci. F3: gdy agent ma `sub_agent` w `disabled_tools`, automatyczna definicja oferuje wyłącznie `message` z wymaganym `question_id`, `sub_id` i `text`. MCP oraz fallback pozwalają tylko odpowiedzieć na otwarte pytanie własnego żywego dziecka (wspólny `isOwnChildQuestionReply` z publicznego API `tools`); pozostałe akcje są odrzucane, także zwykła wiadomość. Timeout 300000 ms i ścieżka prowadzącego pozostają bez zmian. Testy F3 w `modules/tools/DelegateTool.coordinator.test.ts` i `SubAgentTool.recipients.test.ts` używają rzeczywistego filtra uprawnień. Ta zdolność nie dodaje `task`, nie jest zapisywana jako pełne uprawnienie w konfiguracji wątku ani przekazywana jako takie wnukowi. Jawne `tools: []` nadal nie przyznaje delegacji. Potomek dostaje własne zadanie i konfigurację; domyślnie nie dostaje transkryptu rodzica, lecz jawne `parent_conversation` może przekazać snapshot bezpośredniego rodzica po wymaganej zgodzie. Fabryczna rama PL/EN wyjaśnia pokwitowanie, odpowiedź na oryginalne `question_id` i eskalację osobnym pytaniem.

Testy: `SubRunCoordinator.test.ts`, `modules/tools/DelegateTool.coordinator.test.ts`, `modules/agent-loop/AgentLoop.finish.test.ts`. Sterowane stream/done/error, zdarzenia, deferred i `QuestionTestClock`, jawny limit głębokości 2. Pokrywają pięciu rodziców i pięciu pytających wnuków, MCP/fallback, dwa pytania z eskalacją, pauzę człowieka, oba porządki batcha read/delegate/ask_parent, resztę budżetu 599/600 ms, Stop podczas reacquire, backstop/błąd/późny wynik, wygasłe pytanie w kolejce i kontrolę obcego dziecka. P6 dodaje scenariusz na domyślnym limicie 2 z rzeczywistymi narzędziami ask_user/sub_agent i kanałem odpowiedzi Kuby; renderer pozostaje bez zmian.


### Trwała historia drzewa (P6)

`SubTaskHistoryRecord` (wersja 1) i `parseSubTaskHistoryRecord` wychodzą przez `index.ts`.
Rekord zawiera ID biegu i wątku, nazwę, pełnego właściciela (agent/ścieżka/epoka), rodzica,
poziom, stan, czasy oraz opcjonalny podgląd zadania, dorobek, outcome, błąd i pytanie.
Schemat JSON jest walidowany przez `@cfworker/json-schema` bez generowania kodu.
Nie zapisujemy konfiguracji wykonawczej, transkryptu, zgód, dzierżaw, timerów ani callbacków.

`SubTaskRegistry({appendHistory})` podpina konsumenta rezerwacji (także kontynuacji), startu,
partialu, otwarcia/zamknięcia pytania i końca. Snapshot powstaje synchronicznie, zapis jest
kolejny, a błąd I/O trafia do Loggera i nie blokuje następnych wpisów ani biegu.
Composition root w `src/main.ts` zapisuje przez `appendSessionEvent(path, event, epoch)`
we właściwym `AgentMemory`, nigdy przez bieżącą sesję. Niepełny właściciel nie daje prawa zapisu.
`flushHistory()` pozwala czekać na dotychczasowe wpisy; `dispose()` odpina subskrypcje.

`importHistory(records, owner, background?)` waliduje wersję, kształt i cały graf przed importem. `background` to ID biegów w tle
pierwszego piętra, które zna wołacz; rekord o tym nie mówi, a nowego pola starsza wtyczka by nie przyjęła.
Rekord należy do rozmowy o tej samej epoce i nazwie pliku; agent i folder mogą być sprzed zmiany nazwy, a import wpisuje bieżącego właściciela.
Akceptuje dziecko zapisane przed rodzicem, deduplikuje ID, nie cofa terminalnego stanu do running,
odrzuca sprzeczną tożsamość, brak rodzica, błędne poziomy/cykle i obcego właściciela/epokę.
Nie nadpisuje istniejących biegów/wątków i nie doczepia historii do żywej pracy.
Import jest idempotentny i nie emituje zdarzeń uruchamiających notifier, skrzynkę ani zapis.
Odtworzone wątki są zamknięte i niekontynuowalne; queued/running stają się aborted z
`interruptedByRestart: true` i końcem `stopped/system`. Otwarte pytanie staje się zamknięte
(`cancelled/system/run-ended`); nie wracają zegary ani Promise. Dorobek i terminalny outcome zostają.

Default `max_delegation_depth` wynosi 2, jawny zakres nadal 1-3. Wnuk na limicie nie dostaje
`delegate`; jawne `tools: []` nadal nie daje delegacji. Bez kontekstu runtime ścieżka prowadzącego
nie podlega walidacji żywego rodzica. Testy: `SubTaskHistory.test.ts` (prawdziwy AgentMemory,
parser i model paska, restart, błędne dane, stop kolejki, dorobek, brak wycieków),
`modules/chat/chat/chat_session.test.ts` i `modules/tools/DelegateTool.coordinator.test.ts`.

### Model drzewa paska (P7)

`buildStripTreeModel(rows, collapsed)` jest publicznym, czystym modelem prezentacji.
Łączy `parentId` z ID biegu w `StripRow.runs`, zachowuje kolejność korzeni i rodzeństwa,
a brakującego rodzica traktuje jako korzeń; przerywa cykle bez usuwania wierszy.
Zwraca korzenie, widoczną kolejność preorder, głębokość, zwinięcie, liczbę potomków
(i ukrytych wierszy), żywych potomków Stopu, ID biegów Stopu, czas `m:ss` i klucze
podpisów i18n. Liczniki całego drzewa nie maleją po zwinięciu. Odpowiadanie rodzica
wynika z otwartego pytania do jego żywego biegu; własne pytanie rodzica ma pierwszeństwo.
Zakończony rodzic z żywymi potomkami nadal pozwala zatrzymać poddrzewo przez P3.
`StripTreeLabel`, `StripTreeNode`, `StripTreeModel` wychodzą przez barrel.
Model nie przechowuje stanu widoku i nie zna DOM, CSS ani bieżącego języka.
Testy literalne: `subTaskPanelModel.tree.test.ts` (w tym PL/EN, sieroty i cykle).

## 2.4.5 P1 - źródło rozmowy rodzica (jeszcze bez trybu w schemacie)

Publiczne `ParentConversationProjection`, `freezeParentConversation`, `captureSubParentConversation`
i typy `ParentConversationContext`, `ParentConversationSnapshot`, `ConversationEntry` mieszkają
w `ParentConversation.ts`. Projekcja zachowuje 8 niepustych user/assistant w całości; narzędzia
nie zużywają tej ósemki. Starsze wpisy stają się ekstrakcyjnym skrótem: pierwsze zdanie,
max 160 znaków, rola i numer; łącznie max 4096 znaków (najstarsze wpisy wypadają).
Narzędzia są tekstowymi podglądami max 240 znaków, parowanymi po ID; brak pary jest jawny.
Filtr zna tekstowe pola wyników read/search/list/web, pomija argumenty, reasoning, obrazy
oraz binaria; nieznane struktury i ucięty/uszkodzony JSON oznacza jako pominięte.
Podgląd narzędzia nie ustawia `truncated`; flaga oznacza pominięcie lub skrócenie rozmowy
przez projekcję albo dopasowanie do budżetu. Powiadomienia subów i wiadomości maszynowe (`origin: 'machine'`, znaczniki wtyczki albo rozpoznany nagłówek PL/EN przez `isKnownMachineMessageText` z `core`) zachowują treść i etykietę
`subagent.parent_conversation.plugin_notification` z `tm()` (po angielsku przy domyślnym języku instrukcji),
aby raporty i pytania nie udawały słów użytkownika (`origin: 'human'` zawsze zostaje `user`). `ParentConversationBudget` liczy streszczone linie po strukturze
(`[numer rola]`, bez `tool`), nie po słowach ról. Notka metadanych o pominięciu zostaje w języku interfejsu
(`t()`, bo widzi ją użytkownik). Znane tagi think/reasoning
w tekstowych wynikach także są usuwane.
Snapshot zawiera zamrożone wpisy, skrót, liczniki oraz `truncated`; nie zawiera protokołu tools.
`keptMessages`/`summarizedMessages` liczą user/assistant; `omittedMessages` liczy nierozdzielalne
wiadomości user i wyparte wpisy skrótu (także podglądy narzędzi).

Runner zamraża źródło synchronicznie przed awaitem delegate, z aktywnego `ArrayMessageStore`,
po `getDelegationAncestors`; brak lub nieaktualny rodzic daje brak źródła, nigdy główny czat.
Runtime niesie source=lead/sub, owner, turnId (dla suba runId), rzeczywisty providerId i snapshot.
Wiadomości z wewnętrznym `parentConversationInherited: true` są pomijane nawet po endRun
oraz sklonowaniu transkryptu przy kontynuacji. Ten znacznik ustawi przyszły builder P2.
Kanał MCP i fallback podają snapshot tylko built-in delegate. Budżet, zgoda i integracja
są opisane poniżej; publikacja `context_mode` i UI należą do P5.
Testy: `ParentConversation.test.ts`, `SubAgentRunner.parentConversation.test.ts` i testy
`parentConversation` w agent-loop/chat/tools. Używają literalnych oczekiwań, deferred i QuestionTestClock.

### Opcjonalny budżet rozmowy rodzica (P2)

`SubAgentRunner.runTask` przyjmuje wewnętrzną opcję `parentConversation` i callback
`onParentConversationPrepared`; wynik może zawierać publiczny typ `ParentConversationPreparation`.
Tylko nowy wątek dostaje osobną wiadomość user z `fenceUntrusted` i wewnętrzną proweniencją
`parentConversationInherited`, zachowaną w transkrypcie, lecz pomijaną przy projekcji wnuka.
Bez opcji wiadomości i limit wyjścia pozostają jak dotąd; kontynuacja nie wstrzykuje snapshotu
ponownie i zachowuje dotychczasową odmowę zbyt długiego wątku.

`ParentConversationBudget.ts` rozlicza bazowy prompt, zadanie z ręcznym kontekstem, definicje
narzędzi, rezerwę wyjścia `min(16384, floor(okno/4))` i margines `256 + ceil(5% okna)`.
Najpierw usuwa najstarsze wyciągi, potem pełne wiadomości, w końcu jawnie przycina ostatnią;
przy braku miejsca uruchamia zadanie bazowe i zgłasza `status: omitted` z opisem. Metadane
odpowiadają wysłanej treści, a estymata i nieznane okno nie gwarantują dopasowania u providera.
Testy: `ParentConversationBudget.test.ts`, `SubAgentRunner.contextBudget.test.ts`.

### Metadane rozmowy rodzica (P4)

Rezerwacja przenosi wyłącznie `parentConversation` ze statusem `pending`. Po końcowym
budżetowaniu `task:context` zapisuje faktyczne liczniki, okno i status, a wynik biegu
powtarza te same metadane. Zapis P6 i restore przyjmują także stare rekordy bez pola;
rekord nie zawiera snapshotu ani decyzji zgody. Model paska udostępnia metadane osobno
per bieg i dla kolejki, bez zmian w interfejsie użytkownika (P5).

### 2.4.5 F4 — odwołanie wpisu projekcji

`ParentConversationProjection.remove(message)` usuwa tekst i starszy wyciąg po tożsamości
wiadomości z `append`, bez przechowywania jej surowej treści. `RollingWindow` przekazuje
projekcji ten sam obiekt, który przechowuje w oknie. Usunięcie nie przebudowuje projekcji
z okna po kompresji i nie pobiera skażonego `conversationSummary`; zamrożone kopie pozostają
niezmienne. Nierozdzielalne wiadomości legacy nadal są pomijane.

### 2.4.5 F5 — redakcja przed wyciągami

`ParentConversationProjection` trzyma pełne tekstowe źródła zachowanych wpisów także
przy starszych wyciągach i wynikach narzędzi. Snapshot ma tylko dotychczasowy publiczny
kształt; prywatny WeakMap wiąże go z zamrożonym źródłem do ponownej redakcji pełnych wartości.
`redactParentConversationSnapshot(snapshot, knownSecrets?)` redaguje PRZED limitami 160/240
znaków; DelegateTool wywołuje go przed structuredClone, zgoda przed podglądem i budżetem.
Dopasowanie sk- bez granicy słowa jest lokalne dla eksportu. Globalny SensitiveDataGuard
pozostaje bez zmian. Surowe źródła nie są serializowane ani przekazywane dziecku.
Testy F5-3 w `../tools/DelegateTool.parentConversation.test.ts`: podgląd i realny payload.

### 2.4.5 F7 — kształt sklejonego klucza

Eksport bez granicy słowa rozpoznaje jawne prefiksy `sk-ant-`, `sk-proj-`, `sk-or-v1-`
z długim korpusem klucza. Zwykły `sk-` wymaga co najmniej 20 znaków alfanumerycznych
lub `_`, w tym cyfry albo wielkiej litery. Dzięki temu `task-przygotowanie-dokumentacji`
i zwykłe `mask-...` pozostają czytelne. Globalny guard i redakcja znanych wartości
pozostają bez zmian. F7 sprawdza tekst i prefiksy; F5-3 nadal sprawdza zgodę i payload.

### 2.4.6 P4 — pasek, raport doręczenia i historia planu

`StripState` zawiera `waiting { dependencies }` i `blocked { causes }`; etykiety
zwracają też parametry interpolacji. Model pokazuje ID węzła przy nazwie suba,
nie buduje relacji drzewa z krawędzi DAG. Waiting nie zajmuje pozycji kolejki,
pozostaje zatrzymywalny; blocked wygrywa z closed/delivery i nie oferuje Stopu.
Opcjonalne `notStarted` na wierszu i biegu wyłącza czas oraz statystyki wykonania.
`summarizeStripRows` zachowuje dawny kształt dla zwykłych wierszy; przy waiting/blocked
zwraca też ich liczniki. Nie liczy oczekiwania na zależności jako kolejki slotów.

Publiczny `buildPlanNotice(task)` zwraca dla terminalnego węzła `plan`, `plan_report`,
`plan_complete` i tabelę `plan_summary` w języku instrukcji (`tm()`), a bez planu undefined.
`formatPlanSummary(report, translate)` buduje tę samą tabelę wybranym tłumaczem (UI używa `t()`),
`localizePlanSummary(summary, translate)` lokalizuje zapisaną tabelę po strukturze szablonów
obu języków, a `isPlanSummaryText` rozpoznaje akapit tabeli. Korzystają z nich czat (ekran) i
payload `Child notices` runnera (model). Tabela wszystkich węzłów
jest poza limitem dorobku. `plan_complete` pochodzi ze snapshotu ostatniej transakcji;
może oznaczać kilka wyników, gdy jedna awaria rozliczy również blokady. Nie powstaje
osobne zbiorcze powiadomienie ani ponowny wynik po późnym callbacku.

Historia v1 dopuszcza `plan`, `planReport`, `startedAt` i statusy waiting/blocked.
Schema waliduje ID, rozłączne stany, niepuste zależności/przyczyny i liczniki raportu.
`task:plan` zapisuje aktualizacje żywych węzłów; terminalne snapshoty zapisuje
`task:finished`. Restore zamienia waiting/queued/running na aborted ze stanem planu
failed/aborted i przerwaniem systemowym; blocked oraz raport transakcji pozostają.
Nie odtwarza grafu wykonawczego, modeli, pytań ani powiadomień.

Testy P4: `SubTaskHistory.test.ts` (round-trip przez AgentMemory, schemat),
`../chat/chat/planDelivery.test.ts` (notifier i rzeczywisty prompt rodzica),
`../chat/chat/subTaskStrip.test.ts` (prawdziwy rejestr, DOM PL/EN, Stop i izolacja).
Publiczne wykonanie planu przez delegate oraz bariera dzieci waiting należą do P5.


### 2.4.6 P5 — lifecycle wywołania planu

`requestStopPlan(planId, by = 'system')` zatrzymuje cały zakres DAG przez istniejącą
transakcję schedulera i Stopu; obejmuje także rzeczywiste dzieci węzłów. Autor Stopu
właściciela pozostaje własnością `requestStopForOwner`. `promoteToBackground` obejmuje
również aktywne placeholdery waiting. Koordynator zalicza waiting do żywych dzieci,
więc naturalne zakończenie rodzica czeka na ich doręczenia. Runner udostępnia pytania
rodzicowi planu także na starszej ścieżce z samą głębokością; prywatny rejestr fallbacku
odrzuca je bez oczekiwania. Zwykłe biegi zachowują dotychczasową regułę głębokości.
Testy przez publiczny delegate: `../tools/DelegateTool.plan.test.ts`.

### 2.4.6 P6 — tożsamość i życie planu

`planId` identyfikuje plan, `nodeId` to krótkie ID z `tasks[]`, `runId`
(`task_id` w pokwitowaniu) identyfikuje bieg, a `threadId` (`sub_id`) wątek
możliwy do kontynuacji. Krawędzie odnoszą się do `nodeId`; `parentId` do biegu
rzeczywistego rodzica, więc nie tworzą drzewa zależności.

Tylko naturalny sukces z odpowiedzią odblokowuje następników. Partial jest
dorobkiem dla prowadzącego, nie materiałem odblokowującym. Stop węzła blokuje
jego następców, niezależne gałęzie nadal pracują; pytanie blokującego planu
promuje niedokończone węzły do tła. Po pokwitowaniu pula i nasłuchy Stopu żyją
do rozliczenia planu. Historia zachowuje terminalne blokady, a `waiting`,
`queued` i `running` odtwarza jako przerwane: restart nie wznawia grafu.

### 2.4.7 P3 — kopia biegu i zamykanie

Barrel eksportuje `SubRunDrafts(store, persistence, vaultViewIO, allocateId)`. Wspólna
instancja jest opcjonalnym DI konstruktora runnera oraz `createDelegateTool(app, {drafts})`. Runtime tworzy ją przez `initializeVaultDrafts` w `src/main.ts`. Bieg bez DI zachowuje
starą ścieżkę; zwykły sub odczytowy także przy DI nie tworzy kopii ani lokalnego hosta.

`SubRunDrafts.ts` wiąże runId/wątek z właścicielem i zamrożonymi warstwami. Runner
wybiera własną kopię po przecięciu whitelist, gdy pozostał writer treści. Wymaga
pełnego właściciela (agent, sesja, epoka) i klienta z `supportsVaultDrafts: true`;
brak magazynu w tym komponencie, błąd otwarcia lub niezgodny klient nie uruchamiają
fallbacku live. ID kopii dostarcza wyłącznie wstrzyknięty allocator.

`RunOptions.draftDependencies` niesie ID bezpośrednich poprzedników obok tekstowego
materiału planu. Manager rozwiązuje je do zamkniętych widoków z kontrolą właściciela.
Warstwy zachowują przodków, również przez odczytowego pośrednika. Kontynuacja własnego
wątku otrzymuje poprzedni zamknięty widok i nową kopię; niezależni sąsiedzi go nie
otrzymują. Puste kopie nie tworzą dorobku ani zbędnych warstw.

Stop/timeout synchronicznie wywołują `seal`, odbierając prawo publikacji. Listener
żyje przez cały runner, także finalizację. Partial/błąd także zamykają kopię;
naturalny wynik czeka na trwałe seal PRZED stagingiem i `registry.finish`, zatem
plan nigdy nie odblokowuje następników przed zamknięciem wejścia. Awaria seal
powoduje błąd biegu i blokadę następników, a potwierdzone wcześniej zmiany pozostają.
Spóźnione narzędzie nie może opublikować nowej rewizji. Dotychczasowe zatrzaski
wyników i jednokrotne doręczanie planu 2.4.6 pozostają.

`SubRunResult`/`SubTaskResult` mogą mieć `draft: DraftRef`, także po przerwaniu.
Partial planu przekazuje referencję ostatniej potwierdzonej rewizji już przy Stopie;
referencja do przeglądu nie jest pozwoleniem na przyjęcie otwartego manifestu.
`RunEffect.location: {kind:'draft', draftId}` odróżnia propozycję od starego efektu
live (brak pola). Sprawdzenie celu i kontynuacja używają widoku kopii, a handoff
jawnie oznacza draft; `matches` nadal nie dowodzi przyjęcia do vaulta.

Testy: `../tools/runnerDrafts.test.ts` — rzeczywisty runner/MCP/narzędzia/magazyn,
sześć rodzin writerów, A/B→C i niejednoznaczność, odczytowy pośrednik, kontynuacja,
Stop/timeout/błąd/awaria seal i restart, spóźnione I/O, MCP i podrobione argumenty,
pamięć/todo/poczta oraz prowadzący ze zgodą i diffem. Dostawca obrazów i canvas są
kontrolowanymi granicami testu; nie ma sieci ani żywego Obsidiana.

P4 dostarcza przyjęcie plików, a P5 podłącza trwały adapter, historię, odtworzenie,
projekcję UI i retencję opisaną poniżej. Restart nie wznawia pracy.


### 2.4.7 P5 — podłączenie historii i retencji

Produkcyjny runtime wstrzykuje SubRunDrafts po restore. `setRetention`/`prune`
zwalniają zamrożone wejścia zakończonych planów i zamkniętych wątków; otwarty
następnik ma własną referencję do wszystkich warstw. `RunDraft.summary()` daje
projekcję decyzji niezależną od outcome; odczytowy bieg bez zmian jej nie dostaje.

`SubTaskRegistry.attachDraftStore` podpina draft:changed, sprawdza pełnego właściciela
i wiąże runId z opcjonalnym draft/draftSummary. `draftSummaries(owner, scope)`
nie zależy od retencji RAM. Import historii rekonstruuje projekcję z magazynu,
nie wznawia modeli, pytań ani dostarczania wyników. Dispose odpina listener.
F2o: attachDraftStore zwraca też idempotentne odpięcie konkretnego store. Runtime
kopii używa go przy zastąpieniu i unload; późne odpięcie starego store nie usuwa
następcy. Zwalnia referencję store i listener, zachowując historyczne projekcje
zadań. Testy ponowienia w src/main.mobile.test.ts sprawdzają projekcję następcy
i brak uruchomienia starego GC przez nowe zdarzenia.
SubTaskHistory zapisuje opcjonalny DraftRef, bez blobów/diffów/zgód; schemat
rozpoznaje też RunEffect.location. Zapis pierwszej mutacji nie czeka na unload.
Pasek otrzymuje opcjonalne draftSummary w StripRun; znaczenie StripState nie zmienia się.
Testy P5 runtime i UI wskazano w `../vault-drafts/CLAUDE.md`.

DI runnera i DelegateTool przyjmuje także `{kind:'unavailable'}`: runtime po błędzie
odtworzenia nie wraca na zapis live. Odmawia biegów wymagających zapisu/warstw,
ale zachowuje zwykły odczyt bez kopii. Test P5 w runnerDrafts.test.ts.


### 2.4.7 — kompletność DI produkcyjnego

Composition root przekazuje identyczny SubRunDrafts (lub unavailable) do obu fabryk:
`delegate` oraz `sub_agent`. Druga przekazuje DI do swojego wewnętrznego delegate,
więc kontynuacja widzi poprzednią kopię i tworzy nową. Harness 75 weryfikuje składanie
po pełnym boocie: read daje A, write C pozostaje w kopii, a vault nadal ma Baza.

### 2.4.7 P4 migracji — odmowa kopii z przyczyną

`SubTaskOrigin.sessionEpochFailure` niesie zamrożoną diagnostykę memory przy braku
epoki. Nie jest częścią klucza ownera ani manifestu. `SubRunDrafts.open` przepuszcza
odczyt bez warstw, a kopii odmawia z przyczyną w aktualnym języku UI (PL/EN).
Bez przyczyny używa odmowy ogólnej; brak fallbacku zapisu live. Warstwy poprzedników
nadal wymagają pełnego właściciela. Testy P4 w `../tools/runnerDrafts.test.ts`
sprawdzają realny odczyt, odmowę przez delegate, izolację A/B i kopię po ponowieniu.

## Mobile M1 P1 - odmowa przy niedostępnym magazynie kopii

Runner dostaje opcjonalne `isMobile` z composition root przez `DelegateTool` (także
kontynuacje `sub_agent`). Domyślne false zachowuje desktopowy kontrakt. Tylko dla
mobile i `drafts.kind === 'unavailable'` odmowa writera mówi PL/EN, że zapis przez
kopię roboczą jest niedostępny na tym urządzeniu mobilnym. Kod odmowy i brak fallbacku
do żywego vaulta pozostają bez zmian; zadania tylko do odczytu nadal działają.
Scenariusze mobile w `../tools/runnerDrafts.test.ts` wykonują publiczne delegate,
kontynuację sub_agent oraz rzeczywisty odczyt przez runner/MCP; sprawdzają literalne
teksty obu języków i niezmienioną treść pliku.


## Mobile M4 F2 - zapis przez dostępny runtime

Runner już rozróżnia dostępny `SubRunDrafts` i `{kind:'unavailable'}` przed wyborem
komunikatu platformowego, więc F2b nie zmienia jego logiki ani narzędzi delegacji.
Mobile otrzymuje teraz dostępny runtime z composition root; writer tworzy kopię,
kontynuacja dziedziczy warstwy, read-only bez warstw pozostaje live. Nowe testy
`../tools/runnerDrafts.test.ts` wykonują te drogi z adapterem w pamięci, MCP,
restartem i decyzjami, obok dotychczasowych odmów dla runtime niedostępnego.

## Mobile M4 F2m - przegląd kopii tylko u prowadzącego

Na obu platformach `_getTools` odcina `subagent_changes` obok `ask_user` i
`ask_parent` przed pobraniem definicji. To jedno miejsce decyzji dla workera,
`pkm-sub`, custom suba, szablonu, wnuka i kontynuacji, także przy jawnej nazwie
w YAML. Nie zmieniamy konfiguracji użytkownika ani listy narzędzi prowadzącego.
Whitelista `_executeTool`, `callerToolNames` kolejnego piętra i zapisywane przed
pierwszym żądaniem modelu `thread.config.toolNames` już pochodzą z przefiltrowanej
listy (z istniejącymi wyjątkami dla lokalnych narzędzi pytań i sterowania).
Kontynuacja ponownie przechodzi `_getTools`.

Ukrycie definicji porządkuje menu suba. Granicą bezpieczeństwa pozostaje odmowa
wykonania: whitelista runnera oraz niezmienione `draftReviewContext` i
`SubagentChangesTool`. Zgadnięta nazwa lub stary transkrypt nie pozwalają subowi
przyjąć ani odrzucić kopii. Rama promptu pozostaje edytowalna i bez zmian;
MCP dopisuje do sukcesu writera w kopii krótkie `draft_note` PL/EN o propozycji
czekającej na decyzję zleceniodawcy, której sub nie zatwierdza sam.

Testy F2m w `../tools/runnerDrafts.test.ts` używają publicznej delegacji,
rzeczywistego runnera, MCP i magazynu oraz sterowanego modelu: literalne listy
narzędzi i zamrożonych uprawnień, kontynuacje czterech wariantów suba na obu
platformach, whitelistę wnuka, notę PL/EN, odmowy bez zmiany pliku i manifestu
oraz zachowany przegląd prowadzącego. Nie wymagają żywego Obsidiana ani sieci.

Runner zamraża całą zlokalizowaną linię czasu na początku `runTask` i dodaje ją przy serializacji zadania dla modelu; rama otrzymuje stałą instrukcję czasu. Na mobile runner pobiera migawkę urządzenia raz na bieg i dołącza wspólny `renderMobileEnvironment`; na desktopie sekcji nie ma. `check_syntax` jest w domyślnej liście; jawna lista narzędzi istniejącego suba zachowuje pierwszeństwo.

### Poprawki odbioru narzędzi vaulta i dostawców

Sub-agent ma tekstowy tor narzędzi: każdy wynik kind:media (dowolna nazwa), a także generate_image, jest redagowany i otrzymuje informację, że sub nie widzi obrazu. Base64 nie trafia do modelu/transkryptu/handoff. Efekt move/copy wymienia oba cele; view_image ma brak skutków.

Przy runtime szkiców (gotowym lub unavailable) `_getTools` usuwa `move` przed
wyborem writera, alokacją szkicu i zapisaniem whitelisty wątku. Sama obecność nazwy
w konfiguracji nie odrzuca biegu, także dla workera dziedziczącego narzędzia rodzica.
Zgadnięte wywołanie/stary transkrypt dostaje z `_executeTool` lokalizowaną odmowę
pojedynczego wywołania; model może kontynuować. Odmowa obejmuje także fallback bez
MCP i odczytowy bieg bez własnej kopii. Bez DI szkiców kontrakt live pozostaje.
Pozostałe writery nadal odmawiają przy unavailable jak przed zmianą; nie mają fallbacku live.

Kontynuacja i węzły planu przechodzą przez ten sam filtr runnera. `agent_delegate`
przekazuje propozycję/pocztę i nie sprawdza listy narzędzi odbiorcy. Import historii
po restarcie nadal nie wznawia modeli: odtwarza zamknięte, niekontynuowalne wątki.
Testy R2/F6 w `../../tool_acceptance.test.ts` sprawdzają zwykłego workera, odmowę
move/copy PL/EN, odczyt przy unavailable, kontynuację starej whitelisty oraz zapis
i odczyt między zależnymi węzłami bez mutacji żywego vaulta.

### Zapis suba (2.6)

`SubAgentLoader` podmienia `SUB_AGENT.yaml` i `KNOWLEDGE.md` przez `replaceFile` (`core/CLAUDE.md`). Cudza zmiana w trakcie zapisu
formularza daje błąd, a pamięć podręczna bierze wersję z dysku; `SubAgentTemplateStore` robi to samo. Migracja przy wczytaniu czyta wtedy plik od nowa.

### Blok kontekstu zadania

Runner zamraża przy przyjęciu zadania blok kontekstu z datą i godziną. Dopiero
projekcja wiadomości dla modelu dokłada go przed treścią zadania. Rama sub-agenta
obywa się bez dawnej instrukcji o znaczniku czasu.
