# modules/agents/

**Infrastruktura agentów.** `AgentManager` (CRUD per agent, profil, przełączanie aktywnego agenta), `AgentLoader` (ładowanie z vault + wbudowanego agenta), `AgentProfileView` (panel profilu, 8 zakładek), `toolAxis.ts` (jedna oś narzędziowa `disabled_tools`).

**Agent = Persona (osobowość) + Umiejętności (skille + konektory) + Uprawnienia + Ekipa (suby) + Pamięć.** Sterowanie wbudowanymi narzędziami idzie przez negatywną oś `disabled_tools`, nie przez `enabled_tools`/`permissions`; `mcp_servers[]` jest dodatkowym opt-inem wyłącznie dla serwerów userowych. Grupa `delegation` obejmuje `delegate`, `sub_agent`, `agent_delegate` i `subagent_changes`, więc jej wyłączenie ukrywa i blokuje sterowanie wątkami subów.

**W kodzie pluginu jest tylko jeden wbudowany agent: Jaskier** (systemowy agent onboardingowy, `archetypes/HumanVibe.ts` / `createJaskier`). Pozostali agenci to agenci użytkownika (własne pliki YAML) i żyją poza kodem pluginu. Plugin daje im runtime + UI do produkcji.

Kod fizycznie w `modules/agents/`. Pomocnicze modale (Delete/Presentation/SendTo/AgentSidebar) są w `modules/shell/`.

---

## Co tu jest

```
modules/agents/
├── Agent.ts                        # base klasa Agent (disabled_tools + language/default_autonomy/*_prompt/memory_rescue)
├── AgentLoader.ts                  # load wbudowanego agenta + scan vault YAML (+ zapis po migracji osi narzędziowej)
├── AgentManager.ts                 # CRUD, switch active, lifecycle, _buildBaseContext
├── accessPolicy.ts                 # migracja polityki dostępu (focus_folders/guidance_mode)
├── renameAgentFlow.ts              # dyskowa logika zmiany nazwy agenta (kolizja/YAML/folder pamięci), czysta (zero obsidian), testowalna; renameAgentOnDisk() wołane z AgentManager.renameAgent
├── renameAgentFlow.test.ts
├── toolAxis.ts                     # JEDNA oś: BUILTIN_TOOL_GROUPS + disabled_tools + migracja + etykiety (pure, testowalny) + helpery przełączników uprawnień (eksportowane też z barrela)
├── toolAxis.test.ts
├── permission_switches.test.ts
├── VaultMap.ts                     # globalna mapa vaulta (klasa) + migracja legacy ścieżki pliku
├── VaultMap.test.ts
├── AgentProfileView.ts             # hub panelu - 8 zakładek
├── MigrationModal.ts               # migracja Memory v2→v3 + starego komunikatora → Komunikator; WEWNĘTRZNY (nie w barrelu), jedyny wołacz to AgentManager
├── migrationReviewFlow.ts          # czysta logika decyzji modala migracji (testowalna bez obsidiana); Cancel/X = zero migracji, migracja wraca przy następnym starcie
├── migrationReviewFlow.test.ts
├── factoryTemplates.ts             # seeduje fabryczne szablony (sub-agent + skille Deep Research); pure, DI, testowalny
├── factoryTemplates.test.ts
├── agent_yaml_roundtrip.test.ts
├── AgentAccessPolicy.test.ts
├── archetypes/
│   ├── HumanVibe.ts                # config Jaskra (HUMAN_VIBE_CONFIG) + persona PL/EN - config wbudowanego agenta, nie osobny byt-archetyp
│   ├── HumanVibe.test.ts
│   └── index.ts                    # barrel: createJaskier
├── profile/                        # 8 zakładek panelu + helpery
│   ├── HiddenFileEditorModal.ts
│   ├── profile_overview.ts         # Przegląd (hero: nazwa/opis inline, kryształ+kolor, statsy)
│   ├── profile_persona.ts          # Persona (jedno okienko: personality)
│   ├── profile_skills.ts           # Umiejętności (skille per kategoria + badge dodatki + konektory)
│   ├── profile_skills_overrides.ts # override'y skilli per agent
│   ├── profile_permissions.ts      # Uprawnienia (jedna oś narzędziowa + miejsce pracy + kiedy pyta)
│   ├── profile_team.ts             # Ekipa (kafelki subów, edycja przez SubAgentEditorModal)
│   ├── profile_memory.ts           # Pamięć (Brain notatki + Na teraz + Sesje + Streszczenia; Memory v3); progi podsumowań z `resolveConsolidationThresholds`, nigdy z tekstu)
│   ├── profile_prompt.ts           # Prompt (Inspektor + Edytor: reguły agenta, dawne wersje, teksty w tle)
│   ├── prompt_rules_ui.ts          # wspólny UI reguł użytkownika i tekstów w tle (Ustawienia→Prompt i profil); odciski fabryki
│   ├── profile_advanced.ts         # Zaawansowane (model / temperatura / język / automaty pamięci / akcje serwisowe) + handleSave
│   ├── profile_approval_toggles.test.ts # zapis profilu z dowolnej zakładki zachowuje approval_toggles (POP-AGENTS-01)
│   ├── profile_artifacts.ts
│   ├── profile_helpers.ts          # renderShard, openHiddenFile, renderToggle
│   ├── agentExportYaml.ts          # buildAgentExportYaml (guzik „Eksportuj" -> schowek) - czysty, testowalny obok profile_advanced.ts
│   ├── agentExportYaml.test.ts
│   ├── modelFieldSync.ts           # kanon `models.main` (patrz „Rozstrzyganie modelu" niżej)
│   ├── modelFieldSync.test.ts
│   ├── modelFieldSync.wiring.test.ts
│   ├── startPromptGenerator.ts     # generator promptu startowego (pure: buildStartPrompt + TONE_OPTIONS)
│   ├── startPromptGenerator.test.ts
│   └── StartPromptGeneratorModal.ts
├── index.ts                        # Public API barrel
└── CLAUDE.md
```

⚠️ **`AgentManager.ts` jest monolitem >1000 linii.** Świadomie nierozbity; zmiana w nim wymaga przeczytania całości przed edycją.

**Pomocnicze modale ZOSTAJĄ w `modules/shell/`:**
- `AgentDeleteModal.ts` (guard Jaskra - nie da się go usunąć)
- `AgentPresentationModal.ts`
- `SendToAgentModal.ts`
- `AgentSidebar.ts` + `AgentSidebar.css`
- `SubAgentEditorModal.ts` mieszka w `modules/sub-agents/` - zakładka Ekipa bierze go leniwym `loadSubAgentEditorModal()` z barrela subów (kierunek zależności agents→sub-agents, w dół, legalny)
- `MigrationModal.ts` mieszka TUTAJ (nie w shell) - jedyny wołacz to `AgentManager`

---

## Public API (`modules/agents/index.ts`)

| Eksport | Rola |
|---|---|
| `Agent` | Base klasa. Pola: `disabled_tools[]` (jedna oś wbudowanych narzędzi), `mcp_servers[]` (opt-in serwerów userowych), `access_policy_version`, `admin_access`, `language` (`'auto'`/`'pl'`/`'en'`), `default_autonomy`, `compression_prompt`/`save_session_prompt`/`archive_prompt`/`summary_prompt`/`subagent_frame_prompt` (puste = resolver global/factory), `memory_rescue`, `komunikator_visible`. Pola-widma (`archetype`/`role`/`persona_drift`/`can_message`/`playbook_overrides`/`enabled_tools`/`type`/`minion*`/`master*`/`default_mode`/`sub_agent_enabled`/`default_permissions.mcp`) są celowo czytane ze starych YAML-i i ignorowane - nie sterują niczym; silnik nie robi generycznego passthrough nieznanych pól (patrz „Kluczowe decyzje"). |
| `AgentManager` | CRUD + switch active + owner loaderów/magazynów szablonów + bramka widoczności komunikatora + `getInboxPing`. |
| `PERMISSION_PRESET_SWITCHES`, `isPermissionSwitchOn`, `applyPermissionSwitch`, `applyPermissionPreset` | Cztery pure helpery osi uprawnień z `toolAxis.ts`, w barrelu bo konsument (okienko zgód w czacie) jest poza modułem. Mapują cztery etykiety („Odczyt notatek"/„Modyfikacja notatek"/„Tworzenie plików"/„Usuwanie plików") i trzy presety (Bezpieczny/Standard/Pełny) na `disabled_tools` - jedyną oś, którą ktokolwiek egzekwuje. |
| `BUILTIN_TOOL_GROUPS`, `getGroupLabel`, `getPermissionToolLabel` | Grupy narzędzi i ich nazwy dla człowieka; te same widać w profilu agenta i na liście narzędzi pod plusem w czacie. |
| `renderAgentProfileView(container, plugin, nav, params)` | Hub `profile_*` (panel, 8 zakładek). |
| `resolveMainModelForForm` | Kanon „model główny" (`agent.models.main`, legacy `agent.model` gaśnie po migracji) - dla czytelników poza modułem (`modules/shell/AgentPresentationModal.ts`). |

Reszta wewnętrznych symboli (loadery, `VaultMap`, fabryki szablonów, archetypy, `HiddenFileEditorModal`...) świadomie NIE jest w barrelu - zero konsumentów spoza modułu. Definicje żyją w bebechach: `AgentManager` instancjuje `AgentLoader`/`VaultMap`, woła `ensureFactoryTemplates()` w `initialize()`, `AgentLoader` woła `createJaskier()`, `HiddenFileEditorModal` otwiera `profile_helpers.openHiddenFile`. Chcesz coś z tej listy na zewnątrz? Dopisz eksport razem z realnym konsumentem.

**Oś narzędziowa (`toolAxis.ts`, import wewnątrz-modułowy):** `BUILTIN_TOOL_GROUPS`, `ALL_BUILTIN_TOOLS`, `DEFAULT_DISABLED_GROUPS`, `defaultDisabledTools`, `computeDisabledToolsFromLegacy` (migracja), `normalizeDisabledTools`, `hasLegacyToolAxis`, `getPermissionToolLabel`/`getGroupLabel`.

> Uwaga nazewnicza: `getPermissionToolLabel` (tu, czyta `tools.label.*`, przestrzeń osi uprawnień) i `getToolCallLabel` w `modules/ui-components/ToolCallDisplay.ts` (etykieta chipa tool-calla, i18n `tool.*`) to dwie różne funkcje o podobnej nazwie - nie mylić.

---

## Model osobowości agenta

Agent to 5 filarów, każdy = zakładka panelu:

| Filar | Zakładka | Co to |
|---|---|---|
| **Persona** | Persona | `personality` (jedno pole tekstowe), czytane wprost - bez mechanizmu dryfu w czasie. |
| **Umiejętności** | Umiejętności | skille (przepisy, per kategoria) + konektory (userowe serwery MCP przypięte) |
| **Uprawnienia** | Uprawnienia | jedna oś `disabled_tools` (co może) + miejsce pracy (`guidance_mode`/focus) + kiedy pyta (autonomia + approval per-tool) |
| **Ekipa** | Ekipa | custom sub-agenci (rola = etykieta); edycja przez `SubAgentEditorModal` |
| **Pamięć** | Pamięć | Memory v3: brain notatki + Na teraz + sesje + streszczenia |

Archetyp i Rola nie istnieją jako osobne byty - nie sterują niczym, nawet jeśli stare YAML-e wciąż niosą te pola.

---

## Zależności

**Importuje z:**
- `core` (Logger, AccessGuard, i18n, sanitizePath)
- `modules/prompts/` (PromptBuilder dla system prompta)
- `modules/memory/` (AgentMemory per agent)
- `modules/skills/` (SkillLoader per agent)
- `modules/tools/` (`ToolRegistry.filterByAgent` po osi `disabled_tools`)
- `modules/sub-agents/` (`SubAgentLoader` per agent - nowy agent startuje z pustą Ekipą, zero auto-tworzonego suba)
- `obsidian` (Vault.adapter dla scan agentów)

**Importowany przez:**
- `main.ts` (rejestracja, restore active agent)
- `ChatView` (active agent dispatch)
- Większość MCP tools (np. `memory_save` dostaje nazwę agenta)
- `KomunikatorManager` (otrzymuje `agentManager` w konstruktorze dla emit `communicator:project_updated`)

---

## Kluczowe decyzje

- **Tylko Jaskier jest wbudowany.** Onboarding wymaga, żeby nowy user od razu dostał gotowego agenta; reszta agentów to produktywność usera. Trzyma plugin szczupłym.
- **Jaskier startuje z PUSTĄ listą skilli.** Plugin nie dostarcza żadnych fabrycznych skilli (decyzja właściciela 2026-09, historia w `modules/skills/CLAUDE.md`), więc `HUMAN_VIBE_CONFIG.skills` to `[]` - inaczej profil pokazywałby baner brakujących skilli każdemu nowemu userowi. U istniejących userów własna lista z `jaskier_overrides.yaml` działa bez zmian; kto nigdy nie zapisał profilu Jaskra, ma po aktualizacji pustą listę, a pliki skilli dalej leżą w bibliotece i da się je przypisać z powrotem. Persona mówi „pomogę zaprojektować" agentów i skille, nie „mogę stworzyć": zapis pod `.pkm-assistant/**` jest dla agenta bez `admin_access` chroniony (`modules/tools/vault_path_validator.ts`), więc obietnica tworzenia kończyłaby się odmową narzędzia.
- **Panel = 8 zakładek `AgentProfileView`.** Przegląd / Persona / Umiejętności / Ekipa / Uprawnienia / Pamięć / Prompt / Zaawansowane. Guzik „+" tworzy agenta od razu (czysta kartka) i otwiera panel w normalnym trybie edycji - nie ma osobnego trybu tworzenia.
- **`AgentLoader` skanuje `.pkm-assistant/agents/*.yaml`.** Scan na starcie + watch (live update przy edycji YAML z zewnątrz). Przy pierwszym załadowaniu starego YAML-a migruje oś narzędziową (`computeDisabledToolsFromLegacy`) i zapisuje `disabled_tools` raz.
- **Persona to jedno pole.** `personality` czytane wprost, bez mechanizmu dryfu w czasie.
- **Persona Jaskra idzie za językiem interfejsu.** `archetypes/HumanVibe.ts` trzyma DWA warianty (`PERSONALITY_PL`/`PERSONALITY_EN`, oba blisko configu - to prompt systemowy, nie napis UI, więc świadomie poza słownikiem `t()`); wybiera `createJaskier()` przez `getLocale()` **przy każdym wywołaniu**, nie przy imporcie modułu (`setLocale()` leci w `src/main.ts` już po imporcie). Nadpisania usera działają bez zmian: `BUILT_IN_BASELINES['Jaskier']` woła tę samą fabrykę, więc diff liczy się względem baseline'u w aktualnym języku. Starter globalnej mapy vaulta (`VaultMap.ts`) idzie tą samą drogą, tyle że przez klucz `starter.vault_map.global` - i **tylko przy pierwszym zasiewie**: istniejącego `vault_map.md` zmiana języka nie rusza (to dokument, który agenci dopisują od pierwszej sesji).
- **Jedna oś narzędziowa (`toolAxis.ts`).** `disabled_tools` to negatywna lista; grupy wbudowane opisane jako manifesty; migracja `computeDisabledToolsFromLegacy` ze starych `mcp_servers`×`enabled_tools`×`permissions`. `DEFAULT_PERMISSIONS` ma dziś tylko 2 żywe pola (`memory`+`guidance_mode`) - reszta jest odfiltrowywana. Grupa `artifacts` (`artifact_create/read/update/list` + `todo`) jest domyślnie wyłączona, ale `DEFAULT_ENABLED_EXCEPTIONS = ['todo']` odfiltrowuje z niej `todo` - świeży agent ma więc `todo` włączone (pisze tylko do ukrytego magazynu pluginu), a `artifact_*` wyłączone konserwatywnie (piszą widoczne notatki).
- **`AgentManager` owneruje dwa magazyny szablonów** (`skillTemplateStore`, `subAgentTemplateStore`), ładowane równolegle w `initialize()`. Przypięcie szablonu do agenta (skill albo sub-agent, „+ z szablonu" w profilu) zawsze tworzy NIEZALEŻNĄ kopię - edycja szablonu w magazynie nie zmienia bytów już odlanych u agentów, którzy z niego skorzystali.
- **Silnik nie robi generycznego passthrough nieznanych pól YAML.** Pola świadomie skasowanych bytów (`can_message`, `playbook_overrides`, `archetype`/`role`, `enabled_tools`, `type`, `minion*`/`master*`, `persona_drift`, `default_mode`, `sub_agent_enabled`...) są celowo czytane-i-porzucane albo usuwane w migracji, nie zachowywane jako „extra". Generyczne „zachowaj wszystko nieznane" wskrzesiłoby je z każdego starego YAML-a, który jeszcze je niesie - sprzeczne z kontraktem pól-widm. Nowe pole = jawna gałąź w konstruktorze/serialize/allowedFields, ze strażnikiem testowym, jak każde inne.
- **Prompty robocze idą przez resolver.** `save_session_prompt`/`archive_prompt`/`summary_prompt`/`compression_prompt`/`subagent_frame_prompt` mają domyślnie `''` - konsument rozstrzyga agent→global→factory. Świeży agent ma więc działającą ścieżkę LLM od razu (np. `/save session`), bez pustych promptów.

### Polityka dostępu (`accessPolicy.ts`, `access_policy_version`)

- `Agent` niesie `access_policy_version` (aktualnie `2`) i `admin_access` (boolean, domyślnie `false`; serializowany tylko gdy `true`). Przełącznik jest w profilu → Zaawansowane → Dostęp administracyjny → Totalna wolność, z ostrzeżeniem o możliwym uszkodzeniu konfiguracji i wycieku danych.
- `accessPolicy.ts` robi jednorazową migrację starszych profili: puste `focus_folders` dostają `guidance_mode:true` (bo wcześniej efektywnie widziały cały vault). Od wersji 2 tryb przypisany + pusta lista znaczy zero dostępu.
- Jaskier ma jawne `access_policy_version:2` i `guidance_mode:true`, ale `admin_access` zostaje OFF - admina włącza user konkretnemu agentowi ręcznie.
- `mcp_servers[]` jest jedynym realnym opt-inem serwerów userowych per agent.
- Zakładka Uprawnienia pokazuje światła ryzyka: toggle są tylko dla żółtych; czerwone (nadpisanie, delete, wysyłka, zewnętrzny serwer) nie mają wyłącznika w UI.

### Rozstrzyganie modelu (`models.main`)

Kanon to `agent.models.main`; legacy top-level `agent.model` istnieje wyłącznie dla wstecznej kompatybilności i nigdy nie jest kopiowany z powrotem z `models.main`.

- `modelFieldSync.ts` (`resolveMainModelForForm`/`applyMainModelChange`) jest jedynym miejscem, które wolno mu ruszać w warstwie UI: gdy `models.main` istnieje, select go pokazuje i `model` zostaje nietknięty; gdy jest tylko legacy `model` (bez `models.main`), jednorazowa migracja przenosi wartość i gasi `model` (`null`) - trafia na dysk przy najbliższym zapisie profilu.
- `Agent._modelFromSource` bramkuje `serialize()`: legacy `model:` jest pisane do YAML-a tylko wtedy, gdy wartość faktycznie przyszła z zewnątrz (konstruktor czytający YAML z dysku, albo `update()` z jawnym kluczem `model`) - nie przy każdym truthy `this.model`. Bezpośrednie przypisanie `agent.model = x` z pominięciem `update()` nie ustawia flagi i `serialize()` takiej wartości nie wypisze.
- `modules/models/modelResolver.ts` (Step 4b) zna oba pola dla roli `main`; dla ról sub (researcher/strategist) próbuje najpierw legacy `agent.model`, potem znormalizowany `agent.models.main` jako ostatnią deskę ratunku - `models` nie importuje z `agents` (odwrotny kierunek by się zapętlił), więc normalizacja `{platform,model}`→`"platforma/model"` jest lokalną kopią w `modelResolver.ts`, nie importem współdzielonego helpera.
- `Agent._normalizeModelOverrides` kopiuje legacy `models.minion`→`researcher` i `models.master`→`strategist` i kasuje stare klucze - żywy most dla starego YAML-a, wołany w konstruktorze i `update()`.

### Zapis nadpisań wbudowanego agenta (`AgentLoader.saveBuiltInOverrides`)

Zapis do `<nazwa>_overrides.yaml` jest **diffem** względem fabrycznej konfiguracji agenta, nie pełną serializacją - inaczej każdy zapis profilu (dowolnej zakładki) dopisywałby do pliku całą konfigurację, nawet pola nietknięte przez usera.

- `diffAgentConfig(current, baseline)` (pure, deep-equal order-independent dla obiektów / order-sensitive dla tablic) liczy różnicę dla **sumy kluczy obu stron** (`current` ∪ `baseline`), podstawiając domyślne wartości serializacji (oraz scalając `DEFAULT_PERMISSIONS` dla `default_permissions`) gdy pole obecne w baseline'ie znikło z `serialize()` po przestawieniu na wartość domyślną (np. `guidance_mode: false` na Jaskrze, `preferred_servers: []`, `emoji: null`). Dzięki temu zwężenie uprawnień wbudowanego agenta nie znika po przeładowaniu. Odczyt (`_mergeBuiltInOverrides` → `agent.update(data)` na świeżej instancji) jest z natury kompatybilny - pominięte pole zostaje na wartości fabrycznej.
- `ALWAYS_WRITTEN_META_FIELDS` (dziś: `access_policy_version`) omijają diff i są dopisywane zawsze - bo `Agent.serialize()` pisze je bezwarunkowo z bieżącą wartością, więc baseline i agent mają zawsze tę samą wartość i diff by je wyciął jako „bez zmiany"; bez tej listy plik nadpisań nigdy nie niósłby wersji polityki dostępu, a każdy load próbowałby migrować ją od nowa.
- `BUILT_IN_BASELINES: Record<string, () => Agent>` (dziś: `{ Jaskier: createJaskier }`) mapuje nazwę wbudowanego agenta na jego fabrykę - diff liczy się względem WŁASNEGO baseline'u agenta, nie jednego hardcode'owanego. Wbudowany agent bez wpisu w rejestrze dostaje fallback na pełny `serialize()` (bez diffowania) + ostrzeżenie w logu - bezpieczniej niż zgadywać cudzy baseline. Dopisz nowego wbudowanego agenta do tego rejestru razem z jego fabryką.

### Zmiana nazwy agenta (`AgentManager.renameAgent`)

`renameAgent(oldName, newName)` jest jedynym właścicielem operacji; dyskowa logika (kolizja/kopiowanie/zapis/rollback) żyje w czystym `renameAgentFlow.ts` (`renameAgentOnDisk`, zero `obsidian`, testowalny w izolacji - `AgentManager.ts` importuje `Notice` i transytywnie ciągnie `obsidian`, więc test runnera go nie wstawia).

- **Kolizja = twarda odmowa, zero zapisu.** Nazwa zajęta w pamięci (wbudowany LUB custom agent) albo plik/folder pamięci pod nowym slugiem już istnieje na dysku (nawet po dawno skasowanym agencie) - obie sprawdzane, obie blokują.
- **Zmiana wyłącznie wielkości liter** (slug się nie zmienia) jest osobną gałęzią: zapis YAML pod niezmienioną ścieżką, zero ruszania folderu pamięci, zero sprawdzania kolizji - inaczej `newFilePath`/`newMemoryDir` wyszłyby identyczne ze starymi i kolizja fałszywie odmawiałaby własnego pliku.
- **Fail-closed na błędach dysku.** Pad sprawdzenia `exists()` (dysk niedostępny, timeout) na pliku YAML lub folderze pamięci = twarda odmowa, nie ciche przepuszczenie.
- **Folder pamięci i skrzynka komunikatora** przenoszą się create-before-delete (kopia → kasacja starego), przed zapisem YAML-a; pad kopiowania przerywa cały rename, agent/dysk/mapy zostają nietknięte. Przenosiny skrzynki są best-effort po potwierdzonym sukcesie YAML+pamięci - pad nie cofa rename'u (agent i pamięć są już bezpieczne), zwrotka niesie `inboxMoveFailed: true`.
- **Po sukcesie:** przekluczowanie map runtime (`agents`/`agentMemories`) + reinicjalizacja `AgentMemory` pod nowym kluczem + event `agent:renamed` (`{ from, to }`; konsument: `AgentSidebar`, przepisuje nazwę w stosie nawigacji).
- **Stary YAML kasuje się po `agent.filePath`**, a gdy ten jest pusty - po ścieżce odtworzonej ze slugu starej nazwy. Druga warstwa jest po incydencie 2.2.5: `createAgent` gubił zwrotkę `saveAgent`, więc agent utworzony guzikiem „+" chodził z `filePath: null` do końca sesji i rename zostawiał `agent1.yaml` obok `atlas.yaml` (ten sam brak psuł `AgentLoader.deleteAgent`, który bez `filePath` wraca `false`). Dziś `createAgent` przypisuje ścieżkę od razu.
- **Świadomie nie przenosi się:** prefiksy sub-agentów (suby z prefiksem starego slugu - np. odlane z szablonu, albo `<stary-slug>-prep` utworzony automatycznie przez wersje <= 2.2.6 - zostają w Ekipie i na dysku pod starą nazwą; przeniesienie wymagałoby `renameSubAgent` w `modules/sub-agents` i ruszania folderu wiedzy suba, czego się świadomie nie robi), reguły „Zawsze zezwalaj" w `ApprovalManager` (kluczowane starą nazwą). Zakładki otwarte w czacie idą z agentem same (`agent:renamed`, `modules/chat/CLAUDE.md`).
- `updateAgent(name, updates)` wydziela `updates.name` przed resztą pól: gdy nazwa się zmienia, najpierw woła `renameAgent` - odmowa/pad przerywa cały zapis (żadne inne pole z tego samego „Zapisz profil" też nie ląduje), nie tylko pomija `name`.

---

## Gotchas

- Karta dziennika audytu w zakładce pamięci renderuje Markdown przez `renderUntrustedMarkdown`, który filtruje zdalne zasoby w tekście przed renderem. Archiwa i streszczenia otwiera osobny `HiddenFileEditorModal`, który też renderuje przez `renderUntrustedMarkdown` (zgoda na obrazy żyje tyle, co otwarte okno).

- Dynamiczny import `obsidian` nie działa w paczce CommonJS pluginu; symbole hosta importujemy statycznie, a strażnik AST w `modules/ui-components/hostImports.test.ts` zabrania dynamicznych importów `obsidian` i `electron` w źródłach produkcyjnych.

- ⚠️ **Jaskier nie może być usunięty** (systemowy). UI ukrywa „delete agent" dla niego.
- ⚠️ **Obsidian nie zgłasza zmian w ukrytym `.pkm-assistant/`** (zmierzone 23.12.2026 na 1.15.1), więc `watchAgents` w praktyce
  milczy. O agencie usuniętym na innym urządzeniu mówi `AgentManager.checkAgentFiles()`: jeden listing folderu, a brakujący plik
  pytany dwa razy w odstępie sekundy (synchronizacja podmienia przez usunięcie). Woła je czat: przed wysłaniem i co 15 s. Po zniknięciu
  agenta wczytuje też nowe pliki, więc agent może wrócić albo przyjść pod nową nazwą. Pusty lub nieosiągalny folder niczego nie usuwa.
  Zmiany `name:` wpisanej ręcznie w istniejącym pliku nie wykrywa: agent działa pod starą nazwą do restartu.
- **`isAgentGone(name)`** to pytanie rozmowy o jej agenta. `reload()` podmienia listę dopiero po odczycie, a `renameAgent` przekluczowuje
  mapy bez `await` aż do `agent:renamed`, żeby istniejący agent ani na chwilę nie wyglądał na usuniętego.
- ⚠️ **`AgentLoader` watch może triggerować podwójne load** - jest debounce, ale uważaj przy zmianach w tej ścieżce.
- ⚠️ **`activeAgent` w `agentManager` musi być persistowany** - restart Obsidiana = restore z `data.json`.
- ⚠️ **Sub-agents 20 max per agent** - nie zmieniaj bez powodu (UI nie skaluje się dobrze powyżej).
- ⚠️ **`AgentManager.dispose()` musi być wołane przy demontażu pluginu.** `AgentLoader.watchAgents` wiesza trzy nasłuchy na vaulcie (`modify`/`create`/`delete`) poza `plugin.registerEvent`; jeśli uchwyt `_unwatchAgents` nie ma wołacza, po `onunload` każdy zapis YAML-a agenta odpala `reload()` → `initialize()` martwej instancji, która dopisuje pliki do vaulta i emituje `agents:reloaded`. Wołacz stoi w `main.ts:onunload`; dokładasz nowy nasłuch w managerze → odpinasz go w `dispose()`.
- ⚠️ **Konstruktor `AgentManager` woła `komunikatorManager?.attachVaultEvents?.(...)` zaraz PO utworzeniu `komunikatorManager`, zanim cokolwiek inne go dotknie.** Kesz nagłówków skrzynki w `KomunikatorManager` widzi tylko mutacje przez metody managera - zapisy z zewnątrz (proces piszący wprost na dysk, synchronizacja, `git pull`) go omijają. `KomunikatorManager` sam nie ma dostępu do `plugin.registerEvent` (potrzebnego do sprzątania nasłuchu przy unload) - `AgentManager` jest jedynym miejscem w łańcuchu konstrukcji, które go ma. Bez `this.plugin` (np. testy konstruujące `AgentManager` bez pełnego pluginu) `attachVaultEvents` dostaje `undefined` i po prostu nie podpina zewnętrznego sprzątania - TTL wewnętrzny w `KomunikatorManager` zostaje jedyną siatką. Nie przenoś tego wołania przed przypisanie `this.komunikatorManager` - trafiłoby w `undefined`.
- ⚠️ **Kontekst pamięci w prompcie ma jedno ogrodzenie, nie dwa.** Sekcja `memory` idzie przez `addDynamicSection` → `fenceUntrusted` → `<vault_content source="memory">`, które escapuje treść - nie da się zamknąć go od środka. Nie owijaj tego dodatkowym ręcznym markerem tekstowym (`---`/`===`) - to tworzy drugi, podrabialny płot wewnątrz prawdziwego, dokładnie ten kształt, którym złośliwy ładunek w danych vaulta mógłby udawać koniec sekcji pamięci.
- **Przekazanie z poprzedniej rozmowy (`context.previousHandoff`) jest częścią pamięci agenta.** Podaje je okno czatu. `AgentManager.receivesHandoff(agent)` jest jedynym miejscem reguły dla okna zapisu (nie pokazuje i nie zapisuje, P-05), gdy pamięć nie idzie do promptu (Ustawienia albo uprawnienie `memory`) lub sekcja `memory`/`previous_conversation` jest wyłączona globalnie albo u agenta. W budowie promptu to samo odsiewają `_loadPromptMemory` (`memoryEnabled = false`) i `PromptBuilder` (sekcja `memory`/`previous_conversation`); `Agent._buildConfiguredPromptBuilder` zeruje przekazanie przy wyłączonej sekcji `memory`. Inspektor promptu go nie pokazuje, bo zależy od rozmowy, nie od agenta.
- ⚠️ **Prompt tury jest budowany dla PODANEGO agenta, nie dla `activeAgent` w locie.** `getActiveSystemPromptWithMemory(context, agent?)` przyjmuje agenta drugim argumentem; czat go podaje zawsze (właściciel tury zamrożony przed pierwszym awaitem). Budowa promptu potrafi trwać sekundy (pamięć, mapa vaulta) - w tym oknie user może przełączyć zakładkę czatu i przestawić `activeAgent`; bez tego parametru tura zaczęta u agenta A kończyłaby się promptem złożonym częściowo z persony/pamięci agenta B. W środku wszystkie odczyty idą przez lokalny `target`, nie `this.activeAgent` - łącznie z pamięcią, którą `_loadPromptMemory` adresuje po nazwie podanego agenta, fail-closed zamiast `getActiveMemory()`. Wyjątek: `getVaultMapDescriptions()` jest globalne (jedna mapa vaulta na plugin) i celowo nie zależy od agenta - bramkuje je `target.focusFolders`.
- ⚠️ **Lista agentów wstrzykiwana do promptu (`agentList`) idzie przez `listKomunikatorAgents()`, nie `getAllAgents()`.** Blok poczty w prompcie jest bramkowany po `kom_send` (dane nadawców) oraz `kom_send` + `kom_list` (instrukcja); bez tego filtra agent z `komunikator_visible:false` pokazywałby swoją nazwę i opis każdemu agentowi z pocztą, mimo że wysyłka do niego i tak się odbija.
- ⚠️ **Przełącznik uprawnień w popoverze: stan mieszany = OFF.** Przełącznik świeci tylko wtedy, gdy żadne z jego narzędzi nie jest wyłączone (np. `search` wyłączony w profilu → „Odczyt notatek" pokazuje OFF, mimo że reszta grupy jest ON) - UI nie ma prawa obiecywać więcej, niż agent faktycznie ma.
- ⚠️ **`profile_advanced.ts` (i `AgentProfileView.ts`) ciągną transytywnie `.css` przez `profile_helpers.js` → `HiddenFileEditorModal.js` → `import ... with { type: 'css' }` na `HiddenFileEditorModal.css`**, więc goły import w AVA bez loadera pada `ERR_UNKNOWN_FILE_EXTENSION`. Da się je jednak uruchomić w AVA z lokalnym loaderem `.css` przez `node:module` `register` (wzór: `profile/profile_approval_toggles.test.ts`) + stub `obsidian` z `pkm-assistant-harness`. Czystą logikę bez łańcucha UI/DOM nadal warto trzymać w czystych plikach OBOK (wzór `modules/chat/`, patrz `modules/chat/CLAUDE.md` „Pattern: prototype mixin") - np. `agentExportYaml.ts` (`buildAgentExportYaml`, eksport profilu do schowka). Eksport agenta MUSI iść przez `stringifyYaml` (`core/index.js`, ten sam silnik, którym `AgentLoader` pisze pliki YAML) - dawny `as unknown as string` na `agent.serialize()` (obiekt) wynosił do schowka `[object Object]`, bo rzutowanie zdejmuje typ, nie serializuje wartość.
- ⚠️ **Popover uprawnień musi zapisywać przez `agentManager.updateAgent`, nigdy bezpośrednio przez loader.** `AgentLoader.saveAgent` ma guard: dla wbudowanego agenta zapis idzie zawsze do `<nazwa>_overrides.yaml`, niezależnie od wołacza - pisanie wprost do `<nazwa>.yaml` dla wbudowanego agenta tworzy plik, który loader odfiltrowuje przy starcie (custom agent o nazwie wbudowanego), więc ustawienie znika po restarcie bez ostrzeżenia.
- ⚠️ **Przełącznik „Narzędzia MCP" nie istnieje w presetach uprawnień.** Dostęp do serwera zewnętrznego to opt-in per serwer (`mcp_servers[]`, zakładka Umiejętności → Konektory) - jeden globalny boolean nie miałby czego włączać.
- ⚠️ **`agent_delegate` (delegacja do INNEGO AGENTA, nie sub-agentów) jest UŚPIONE od 2.3.0**
  (werdykt właściciela, spec E "Czat bez ścian": mechanizm "stary i niepotrzebny", wraca jako
  inicjatywa 2.4+). Uśpienie żyje w `modules/tools/ToolRegistry.ts` (`DORMANT_TOOLS`, odcięte w
  `filterByAgent` - WIDOCZNOŚĆ, czyli co model dostaje w definicjach narzędzi; świadomie NIE w
  `checkToolAxis` - EGZEKUCJA, wywołanie po dokładnej nazwie zostaje możliwe bez zmian, żeby nie
  wywrócić istniejących testów integracyjnych `AgentDelegateTool.test.ts`) - **nie tutaj**, w
  `toolAxis.ts`: `BUILTIN_TOOL_GROUPS.delegation` niesie `['delegate', 'sub_agent', 'agent_delegate']`,
  bo ta lista karmi migrację starych YAML-i (`computeDisabledToolsFromLegacy`) i
  etykiety UI, nie decyduje o tym, co model DOSTAJE. Efekt: `agent.disabled_tools` starego
  profilu może dalej NIE zawierać `agent_delegate` (agent "miał" delegację włączoną) - to
  normalne i bez znaczenia, bo `ToolRegistry.filterByAgent` i tak odmawia niezależnie od tej
  listy. `delegate` (sub-agenci, `modules/sub-agents/`) NIE jest uśpione - zero zmian.
  Przy migracji legacy `mcp:false` wyłącza wszystkie trzy narzędzia delegacji. Kod
  przycisku "Przejdź do agenta X" (`modules/chat/chat/chat_artifacts.ts`'s
  `_renderDelegationButton`) i klucze i18n (`mcp.agent_delegate.*`, `tool.agent_delegate`,
  `tools.label.agent_delegate`, `chat.tool_status.agent_delegate`) ZOSTAJĄ - `chat_streaming.ts`
  ma tylko guard, który nie woła renderu guzika. Testy: `modules/tools/ToolRegistry.test.ts`
  (oś: `agent_delegate` odmówione w `filterByAgent` dla KAŻDEGO agenta, `delegate` bez zmian,
  `checkToolAxis` świadomie NIETKNIĘTE),
  `modules/agents/Agent.test.ts` (stary profil z `agent_delegate` w konfiguracji ładuje się bez
  błędu - Agent sam nic o uśpieniu nie wie), `modules/prompts/decisionTree.test.ts` (wyrenderowany
  prompt nie zawiera literału `agent_delegate`, gdy narzędzie jest niedostępne).
- ⚠️ `ServerManager.getActiveToolDefinitions` filtruje serwery, a `preferred_servers[]` nadal służy do auto-connect. Dawna preferencja narzędzi nie działała: `AgentLoader` pomija tylko jej klucz przy wczytywaniu nadpisań wbudowanego agenta. Pozostałe nieznane klucze nadal wywołują ostrzeżenie z `Agent.update()`. Stare YAML-e przechodzą walidację, lecz usunięte pole nie trafia do zapisu profilu.
- ⚠️ **Indeks artefaktów „w toku" w prompcie (`_buildBaseContext`) domyka przez `isClosedStatus`, nie przez literał PL na sztywno.** `isClosedStatus(status, statusy)` (`modules/artifacts/artifactButtons.ts`, reeksportowany z barrela `modules/artifacts/index.js` WYŁĄCZNIE dla tego wołacza) rozpoznaje domknięcie w OBU językach (`'zamkniety'`/`'closed'`) plus fallback pozycyjny dla typu WŁASNEGO (ostatni status listy). Stare porównanie `a.status !== 'zamkniety'` zostawiałoby artefakty typu EN (status `'closed'`, bo `ensureBuiltinTypes` reseeduje NIETKNIĘTY plik typu do jawnie wybranego języka UI przy starcie) i typu własnego (np. `'done'`) w indeksie "w toku" na zawsze, mimo że są domknięte.

---

## TODO

- 🟡 Per-agent kolejność w `AgentSidebar` - sortowanie/grupowanie.

## Powiązane

- `modules/sub-agents/CLAUDE.md` - agenci dziedziczą konfigurację sub-agents
- `modules/memory/CLAUDE.md` - każdy agent ma swój `AgentMemory`
- `modules/komunikator/CLAUDE.md` - widoczność agenta w komunikatorze, kesz nagłówków skrzynki


P5 2.4.7: grupa delegation obejmuje również subagent_changes. Wyłączenie grupy
blokuje przegląd kopii; samo włączenie nadal nie przyznaje prawa do źródłowego
writera ani ścieżki. Te kontrole wykonuje narzędzie przeglądu.

The `app` tool group contains `obsidian_app` and is disabled for fresh agents. The plugin-level switch separately controls registration and defaults off.


M1 R2: `AgentManager.initialize()` przekazuje do `ensureBuiltinTypes` surowe pole
`settings.pkmAssistant.language`, bez domyślnego `en`. Brak wyboru oznacza dosiewanie
brakujących typów, bez przepisywania istniejących. `AgentManager.startup.test.ts`
sprawdza start, zapis klucza API i restart z rzeczywistym pancerzem/defaultami oraz
jawny wybór EN. Pozostałe seedy i migracje zachowują własne markery w plikach vaulta.


## Mobile M2 D2/D2b - identyfikator i lista sesji

`AgentManager` przyjmuje opcjonalny branded `DeviceId | null` z composition root
jako czwarty argument i przekazuje go przez `_initializeMemoryForAgent` do każdej
pamięci (także przy reload/rename). Manager nie odczytuje hostowego storage.

Aktywne sesje są w zakładce Persona (`profile_persona.ts`), a Pamięć/Sesje pokazuje
wspólne archiwum. Lista oznacza `foreign` etykietą PL/EN "na innym urządzeniu"
i przyciskiem "Przejmij rozmowę" (telefon: min. 44 px). Przycisk zatrzymuje propagację,
ładuje publiczne `openProfileSession` przez barrel czatu i otwiera istniejący modal
potwierdzenia. Podczas operacji jest wyłączony; błędy trafiają do Loggera i Notice.
Po zamknięciu okna lista czyta sesje od nowa: po przejęciu przycisk i etykieta znikają, po
anulowaniu przycisk wraca aktywny (R-04).
Kliknięcie pozostałej części wiersza nadal otwiera podgląd `readOnly: true`.
`ambiguous` ma etykietę "wymaga naprawy po synchronizacji" i NIE ma przycisku,
podobnie jak własna sesja i sesja bez właściciela. Naprawa konfliktów należy do D7.

`profile/profile_persona.ownership.test.ts` sprawdza literalne etykiety czterech
stanów PL/EN oraz przycisk wyłącznie przy `foreign`. Produkcyjny przepływ kliknięcia,
anulowania i przejęcia z otwarciem czatu sprawdza `chat/chat/sessionActions.flow.test.ts`.
`src/main.mobile.test.ts` nadal sprawdza wstrzyknięcie lokalnego id.

M2 D3: panel Pamięć przepuszcza już odczytany `brain.md` przez `readBrainContent`
z barrela memory przed parsowaniem "Na teraz". Odczyt nie zapisuje naprawy ani kopii;
zdrowy plik zachowuje dotychczasowe `exists` + `read`.

## Mobile M4 S1a - podetapy inicjalizacji

`AgentManager.startupTimings` zwraca niezależną migawkę tylko do odczytu z liczbami
ostatniego przebiegu `initialize()`. Piąty, opcjonalny argument konstruktora to
zegar `() => number`, domyślnie `performance.now()` jak w fazach U11. Dotychczasowy
`log.timing` nadal używa Date.now. Pomiar nie dodaje I/O, await ani logów i nie
przestawia zależności na żadnej platformie; obserwator komunikatora/mapy zwraca
oryginalną obietnicę do Promise.all, bez dodatkowego kroku oczekiwania.

- `loadMs`: loadAllAgents; `memoryMs`: cały równoległy blok pamięci.
- `memoryMaxMs`: największy czas od wejścia w blok pamięci do udanego zakończenia
  inicjalizacji jednej pamięci, bez tożsamości agenta; brak sukcesów = brak wartości.
- `memoryCount` / `memoryFailed`: poprawnie zainicjalizowane pamięci / błędy,
  zerowane po wejściu w blok. Błąd pojedynczego agenta nadal jest logowany i nie
  blokuje pozostałych agentów ani dalszego startu.
- `resourcesMs`: cały Promise.all zasobów; `skillsMs`, `subAgentsMs`, `templatesMs`,
  `artifactTypesMs`, `komunikatorMs`, `vaultMapMs`: od wspólnego początku bloku do
  końca danej gałęzi. templates obejmuje oba magazyny i ensureFactoryTemplates.
  Wyłączony komunikator nie ma czasu. Suma równoległych gałęzi nie jest czasem bloku.
- `playbooksMs`: ensureStarterFiles, bez czasu rejestracji watchera.

Czasy są zaokrąglone do nieujemnych ms. Niezakończona albo rzucająca gałąź nie
ustawia liczby. Dotychczasowy zewnętrzny catch w initialize nadal loguje tę samą
wartość wyjątku i kończy metodę bez odrzucenia obietnicy; po awarii zasobów nie
uruchamia watchera/playbooków. Inne już uruchomione gałęzie nadal mogą się zakończyć
i uzupełnić pomiar tego przebiegu. Każde initialize od razu zastępuje cały obiekt;
spóźnione gałęzie poprzedniego przebiegu nie dotykają nowego. `reload()` wywołuje
initialize, więc również zastępuje pomiar (to ostatnia próba, nie trwała historia
pierwszego startu). reloadSkills/reloadSubAgents nie zmieniają tych liczb.

`AgentManager.timings.test.ts` wykonuje produkcyjne initialize/reload z zegarem
sterowanym zakończeniami zależności: pełne czasy, różne końce równoległych gałęzi,
częściowy błąd pamięci, ta sama wartość błędu zasobów w istniejącym catch, wyłączony
komunikator, pusty reload, jeden watcher i izolacja migawki. Literalny ślad wywołań
jest jednakowy z odczytywaniem pomiaru i bez niego. Dotychczasowy test startu
`AgentManager.startup.test.ts` pozostaje bez zmian.


### M4 S1b - awaria zegara nie zmienia startu

Każdy odczyt wstrzykniętego zegara oraz zapis pomiaru jest osłonięty przed wyjątkiem.
Wyjątek, NaN, Infinity lub -Infinity pozostawia nieustawione tylko zależne czasy;
nie zmienia pamięci, liczników sukcesów/błędów, logów ani wykonania watchera i
playbooków. Nieskończona różnica dwóch skończonych odczytów również jest odrzucana.
Brak początku bloku unieważnia wszystkie jego czasy, ale nie kolejne bloki.
Brak choć jednej próbki udanej pamięci unieważnia całe `memoryMaxMs` do końca
przebiegu (także usuwa wcześniejsze maksimum), bo częściowe maksimum mogłoby
zaniżać wynik. Liczniki pamięci pozostają niezależne od pomiaru czasu.

Oba callbacki obserwatorów komunikatora/mapy nie rzucają; pochodna obietnica
kończy się poprawnie również przy awarii zegara. Promise.all nadal oczekuje na
oryginalne obietnice, więc błąd inicjalizacji zachowuje tożsamość i dotychczasową
obsługę. Zmiana obowiązuje obie platformy, jak cała diagnostyka S1a.

Dodatkowe testy w `AgentManager.timings.test.ts` przechodzą przez każdy z 17
odczytów z wyjątkiem oraz NaN/Infinity/-Infinity: sprawdzają literalne czasy,
pełny stan pamięci, ślad zależności z watcherem/playbookami, logi i nasłuch
`unhandledRejection`. Osobne przypadki stale rzucającego zegara sprawdzają
rzeczywiste błędy pamięci, skilli, komunikatora, mapy, ładowania agentów i playbooków.
Dotychczasowe asercje S1a pozostają bez zmian.

## Mobile T1 - możliwości urządzenia

`AgentManager.getMobileEnvironment()` pobiera migawkę z composition root dla inspektora i edytora promptu; żywe okno czatu zamraża własną migawkę. Sekcja urządzenia jest widoczna w inspektorze tylko na mobile; jej ewentualne dawne nadpisanie użytkownika siedzi w „Twoich dawnych wersjach” (2.8). `check_syntax` należy do grupy vault i przełącznika `read_notes`; istniejący agent z listą `disabled_tools` dostaje je, o ile nie jest na niej wyłączone. Nowy fabryczny researcher ma je na liście, a istniejące jawne listy subów nie są przepisywane.

`move` należy do grupy vault i przełącznika zapisu; egzekucja sprawdza dodatkowo źródło jako odczyt lub usunięcie.

P2: `profile/profile_skills.ts` dokłada `toolProviders.list()` do konektorów MCP,
również gdy manager MCP jest niedostępny. Pozycja podaje nazwę, id, liczbę narzędzi
i pochodzenie z innej wtyczki; klik zapisuje ten sam id do mcp_servers oraz
preferred_servers. Żaden provider nie jest automatycznie przypinany. Dostawca
zajmuje pełny wiersz istniejącej siatki, z widocznym opisem i celem dotyku 44 px.
Przy konfiguracji MCP dodanej poza UI pod tym samym id profil pokazuje żywego
dostawcę raz; kolidujący serwer nie zastępuje jego etykiety.
Test renderowania i kliknięć PL/EN: `modules/tools/ToolProviderUi.test.ts`.

### Poprawki odbioru narzędzi vaulta i dostawców

view_image należy do vault i read_notes (również migracja dawnych uprawnień). move/copy egzekwuje write oraz delete/read, a przy brakującym folderze także create_folder. write(create) w obecnym modelu nie zależy od create_files; przełącznik ten steruje create_folder.

### Zachowanie `approval_toggles` przy zapisie profilu (POP-AGENTS-01)

`AgentProfileView.ts` kopiuje `agent.approvalToggles` do `formData.approval_toggles` od razu przy otwarciu profilu, a `handleSave` w `profile/profile_advanced.ts` używa kopii `{ ...(formData.approval_toggles ?? agent.approvalToggles ?? {}) }` i po udanym zapisie odświeża w `formData` własne kopie obiektów/tablic (także `prompt_overrides`, `preferred_servers`, `sub_agents`, `models`, `focus_folders`, `disabled_tools`, `mcp_servers`, `permissions`, `skills`, `artifact_types`). `Agent.update()` (oraz konstruktor `Agent`) zapisuje osobne kopie przełączników i obiektów zagnieżdżonych, dzięki czemu formularz przy otwartym profilu nigdy nie współdzieli referencji z żywym agentem (zmiana + „Anuluj” po zapisie nie mutuje agenta w RAM). Zapis z dowolnej zakładki (bez otwierania Uprawnień ani Zaawansowanych) zachowuje wszystkie przełączniki zgody, w tym klucze nie-renderowane w UI; weryfikacja przez roundtrip YAML w `profile/profile_approval_toggles.test.ts`.

### Wyłączone sekcje promptu per agent (POP-AGENTS-03)


Prompt systemowy jest składany wspólnie dla tury i inspektora. Menedżer podaje
dostępne narzędzia z rejestru, stan urządzenia, mapę folderów i pamięć wskazanego
agenta. `injectMemoryToPrompt` i uprawnienie `memory` decydują o wczytaniu pamięci.
Wiadomości z poczty i wybór aktywnego artefaktu należą do kontekstu wiadomości.
`getInboxPing(agent)` pozostaje metodą publiczną czatu.

`AgentManager._buildBaseContext` i `Agent._buildConfiguredPromptBuilder` łączą (przez `mergeDisabledPromptSections`) globalne `pkmAssistant.disabledPromptSections` z `agent.promptOverrides.disabledSections`, dzięki czemu tura czatu i bezpośrednie wywołania `Agent.getSystemPrompt()` / `getPromptSections()` wyłączają te same sekcje co Inspektor. `Agent._buildConfiguredPromptBuilder` nakłada `applyDisabledSections` po zbudowaniu wszystkich sekcji, żeby jej wyłączenie działało w czacie, `getSystemPrompt()` i Inspektorze. `AgentManager.getPromptInspectorDataForAgent` przy jawnym `context.disabledPromptSections` ustawia `overrideDisabledPromptSections: true`, a `profile/profile_prompt.ts` przelicza listę przez `mergeDisabledPromptSections` przy renderze oraz przy każdym kliknięciu „Podgląd promptu” / „Kopiuj” (weryfikacja: `AgentManager.promptSections.test.ts`, `profile/profile_prompt.test.ts`).

### 2.5.1 - klasy stanu dla CSS telefonu (bez `:has`)

`renderAgentProfileView` woła `nav.markProfileView(container)` zaraz po utworzeniu
`.cs-profile__header`; atrapy `nav` w testach profilu muszą mieć tę metodę. Kafle z akcjami
dostają `cs-shard--has-actions` przy tworzeniu akcji (`profile_skills.ts` skille i konektory,
`profile_team.ts`, `profile_artifacts.ts`), a wiersze pamięci `cs-mem-item--has-icon` /
`cs-mem-item--has-size` w `createDiv` (`profile_persona.ts`, `profile_memory.ts`). Nowy kafel
z akcją albo wiersz pamięci z ikoną/rozmiarem musi dostać tę samą klasę, inaczej na telefonie
dostanie układ wiersza bez ikony. Kontrakt CSS: `modules/shell/CLAUDE.md`, sekcja 2.5.1.

### Zapis plików agenta i pamięci (2.6)

`updateAgent` po cudzej zmianie YAML-a w trakcie zapisu woła `AgentLoader.refreshAgent` i nakłada decyzję usera na nowszą wersję.
`HiddenFileEditorModal` zapisuje przez `opts.save(treść, treść z otwarcia)`: pliki pamięci idą kolejką
`AgentMemory.saveEditedFile`. Mapa vaulta oraz kopia folderu agenta (archiwum, zmiana nazwy) też idą przez `replaceFile`. Nieudana kopia do `archive/` znika razem ze swoim folderem, a agent zostaje. Plik zmieniony od otwarcia nie jest nadpisywany, a tekst zostaje w oknie. Test: `changedDuringWrite.test.ts`.


## 2.8 - ekran własnych reguł w profilu

Zakładka Prompt ma w Edytorze pole reguł agenta (`agent_rules`, bez zmian), pod nim wspólny blok „Twoje dawne wersje” z `profile/prompt_rules_ui.ts` i teksty w tle per agent (kompresja, zapis, scalanie, podsumowania, rama pomocnika). Stary edytor sekcji (`environment`, `rules`, `mobile_environment`, `delegate_guide`) i drzewa reguł zniknął razem z kluczami i18n. Reguły z `prompt_overrides.decisionTreeInstructions`, których dzisiejszy silnik nie czyta, są pokazane jako nieczynne z przyciskiem „Usuń”; tekst w wyłączonej przez użytkownika sekcji jest pokazany jako „Wyłączone przez Ciebie” z „Włącz” (usuwa tylko jeden klucz wyłączenia tej rzeczy) i „Usuń”. `mem_proactive: false` zostaje własnością przełącznika „agent sam zapamiętuje” w Zaawansowanych. Odcisk wybranej wersji fabrycznej trafia do `prompt_overrides.factoryPromptFingerprints`, więc zapis profilu niesie go dalej razem z resztą worka `prompt_overrides` (pola niepokazywane na ekranie zostają nietknięte). Inspektor dalej dostaje sekcje z `PromptBuilder.getSections()` (nowa mapa), używa `editable` do plakietek i podpowiedzi „Edytuj w zakładce Edytor” tylko przy `user_rules`, a rdzenia nie da się wyłączyć. Przełączanie sekcji czyści także stare nazwy tej samej sekcji (`sectionAliases` z barrela `prompts`; np. `delegate_guide` przy `delegation`), więc sekcji wyłączonej dawnym kluczem można znów włączyć. Gdy `disabledSections` agenta zawiera `permissions`, pod polem `agent_rules` stoi zdanie o wyłączonych regułach i „Włącz” (usuwa klucz wyłącznie z listy tego agenta, zapis z profilem). Gdy sekcja jest wyłączona globalnie (`pkmAssistant.disabledPromptSections`), profil nie oferuje „Włącz” ani nie zmienia ustawień globalnych, tylko wskazuje Ustawienia → Prompt. Testy: `profile/profile_prompt_legacy.test.ts`, `profile/profile_prompt.test.ts`, `profile/profile_approval_toggles.test.ts`. Czynny dawny tekst pokazuje się raz, w polu do edycji; własna reguła (`custom_*`) nie ma wersji fabrycznej, więc ma tylko „Usuń”. Każde usunięcie (także tekstu nieczynnego i wyłączonego) najpierw pokazuje znikający tekst z przyciskiem kopiowania, a puste pole kasuje klucz, bo pusty wpis zasłaniałby regułę dla wszystkich agentów.
