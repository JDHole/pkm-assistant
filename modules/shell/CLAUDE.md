# modules/shell/

**Obudowa pluginu - UI framework.** Settings tab, sidebar nawigacja, custom workspace views, misc modale. To jest „zlew" na UI - wszystko co nie pasuje do dedykowanego modułu (chat/agents/artifacts/onboarding/komunikator) ląduje tu.

---

## Zawartość - co jest w shell

### Settings tab (shell rama + rejestry; kontrolki sekcji u ownerów przez `SettingsContent.ts`)

| Plik | Rola |
|------|------|
| `pkm_settings_tab.ts` | `PkmSettingsTab` - shell ustawień: header/main layout, `SettingsRegistry` wiring, `buildSectionContext()`. Kontrolki sekcji są w ownerach `SettingsContent.ts`. Shell rejestruje 2 własne sekcje **Vault** i **Prompt** przez `renderVaultSection`/`renderPromptSection`. |
| `vault_settings.ts` | `renderVaultSection(container, ctx)`: grupy folderów (`settings.pkmAssistant.vaultGroups`, edycja wiersza czyta na żywo ścieżkę i select dostępu — POP-UI-03, `vault_settings.test.ts`; handlery pracują na referencjach obiektów grupy i wiersza ustalanych przez `indexOf` w chwili wywołania zamiast zapamiętanych indeksów, a po mutacjach struktury DOM przerysowuje się zawsze w `try/finally`) + opisy stref vaulta (globalny `VaultMap`). Zapisy grup idą sekwencyjnie z migawką stanu sprzed operacji: po odrzuconym zapisie `pkm.vaultGroups`, `AccessGuard` i ekran cofają się do migawki, a użytkownik dostaje `Notice` (`settings.save_failed`). Dla znanych folderów z kropką wymagających ukośnika (`Projekt.Alfa`, `v2.0`) UI dopisuje `/`, odświeża pole w DOM po zapisie wiersza i przy ponownym dodaniu zastępuje stary wpis bez `/` z zachowaniem poziomu dostępu. |
| `prompt_settings.ts` | `renderPromptSection(container, ctx)`: Ustawienia → Prompt. Pole `promptDefaults.user_rules` (reguły dla wszystkich agentów), blok „Twoje dawne wersje” (tylko gdy są dawne teksty albo wyłączone martwe reguły), edytowalne teksty w tle z ostrzeżeniem o zmianie fabrycznej i dwoma wyborami, zwinięty podgląd instrukcji fabrycznych. Wspólny kod z profilem agenta: `modules/agents/profile/prompt_rules_ui.ts` (eksport z barrela agents). |
| `PluginSettingsTab.ts` | Baza rozszerzająca Obsidian `PluginSettingTab`. Szkielet dwóch kontenerów (`headerContainer` / `mainContainer`, klasy CSS `pkm-settings-header` / `pkm-settings-main`) i dwa stany ekranu: ładowanie (render czeka na `runtime.whenLoaded()`) albo gotowe. |
| `SettingsRegistry.ts` | Framework rejestracji sekcji Settings: plug-in registration, hash routing `#settings/<id>`, sort po `order`, sub-fields. |
| `BackstageRegistry.ts` | Framework rejestracji zakładek Backstage: moduły rejestrują tab przez `<module>/BackstageTab.ts`. |

### Sidebar

```
AgentSidebar.ts          # ItemView extends, registered as 'pkm-agent-sidebar'
AgentSidebar.css         # stylesheet
sidebar/
├── SidebarNav.ts        # stack-based nav controller (push/pop/replace, scroll preservation, cleanup hooks)
├── HomeView.ts          # agent grid + komunikator + zaplecze sections
├── BackstageViews.ts    # zakładki Zaplecza: Skille + Sub-Agenci, Crystal Soul dual color system
├── DetailViews.ts       # skill / sub-agent detail views
├── TriggersView.ts      # zakładka Triggery - klikalne sub-agenty/skille/tools
├── triggers_collectors.ts # zbieranie dostępnych triggerów per agent
├── backstage_rows.ts    # czysta definicja wierszy sekcji „Zaplecze" na Home + liczniki
├── findActiveChatView.ts # helper: znajdź aktywny widok czatu w workspace
└── SidebarViews.css     # stylesheet
```

`AgentSidebar` subskrybuje `agentManager.on(...)` z 200ms debounce dla komunikator events. Sprzątanie widoku idzie przez `SidebarNav.dispose()` (patrz gotcha niżej).

**`agent:renamed` ma konsumenta (2.2.5).** Wpisy stosu nawigacji trzymają `{ agentName }` z chwili `push()`, więc po zmianie nazwy agenta zwykłe `refresh()` (leci i tak, z obserwatora plików jako `agents:reloaded`) rysowało profil po STAREJ nazwie i user widział „Nie znaleziono agenta" aż do ręcznego cofnięcia się do listy. `AgentSidebar` łapie teraz `agent:renamed` (`{ from, to }`), woła `nav.updateParams(p => p.agentName === from, { agentName: to })` - czystą operację na tablicy stosu, obejmującą TAKŻE wpisy pod wierzchem (profil i komunikator) - i dopiero potem odświeża widok.

### Modale

Każdy `extends Modal` z Obsidiana (onOpen/onClose lifecycle). Promise-based result pattern.

| Plik | Co robi |
|------|---------|
| `ApprovalModal.ts` | Approval/deny modal dla AccessGuard. Action type badge, content preview, deny reason. Eksportuje `requestApproval(app, action)` używane przez `core/security/ApprovalManager`. Dla `external.call` renderuje `action.externalArgs` jako JSON (indent 2, pełne argumenty bez cięcia, „(bez argumentów)" gdy pusto) - user widzi, co dokładnie leci do cudzego serwera. Dla `vault.write` z `action.rememberAvailable:true` (wołacz: `MCPClient`, krok 6) renderuje checkbox „Nie pytaj więcej w tej sesji" - `rememberForSession` w wyniku jest `true` WYŁĄCZNIE po literalnym Zatwierdź z zaznaczonym checkboxem, nigdy po Odrzuć/Przekieruj/„Zawsze zezwalaj" (ta ma już własną, trwałą pamięć). |
| Delegacja | `MCPClient` usuwa znane wartości kluczy API z kopii tekstu dla zgody; `ApprovalModal` maskuje wzorce w pełnym tekście przed skróceniem opisu i podglądu, także dla `sub_agent`. Argumenty wykonania pozostają bez zmian. |
| `MCPServerEditorModal.ts` | Dodaj/edytuj ZEWNĘTRZNY serwer MCP (nazwa, id, transport stdio/http + pola, autostart, ostrzeżenie zaufania per transport). Zapis do ustawień pluginu (`data.json`), nie do vaulta - komenda/env/nagłówki niosą sekrety. Guzik „Sprawdź połączenie i pokaż narzędzia" (`ExternalMcpManager.previewTools` na configu z pól, bez zapisu; efemeryczne, nic nie rejestruje) + `enabled` zachowywane przy edycji (kill-switch usera nie odwraca się po edycji). Dostęp per agent żyje wyłącznie w `mcp_servers[]`. |
| `ClaudeImportModal.ts` | Potwierdzenie importu serwerów MCP z Claude Desktop. Modal jest GŁUPI: dostaje gotowe wiersze (`buildImportRows` z `modules/tools/claudeConfigImport.ts`) i callback `onConfirm` - nie parsuje pliku, nie zna ustawień, nie zapisuje; cała logika siedzi u wołającego (`modules/tools/SettingsContent.ts`). Serwer, którego `id` już mamy w ustawieniach, ma checkbox odznaczony i zablokowany - import NIGDY nie nadpisuje istniejącej konfiguracji. |
| `AgentPresentationModal.ts` | Karta prezentacji agenta - Crystal Soul styling, info read-only. Decyzja "czy shard jest wypełniony" (`isShardFilled`) mieszka w czystym `agentPresentationShards.ts` obok - wzór "prototype mixin" (patrz gotcha 8 niżej). |
| `SendToAgentModal.ts` | Selektor agenta + textarea do wysłania wiadomości. |
| `AgentDeleteModal.ts` | Confirmation modal usunięcia agenta z listą rzeczy do zniszczenia. Guard `agent.isBuiltIn` - dla wbudowanego agenta przycisk delete `disabled` (ochrona wielowarstwowa: modal + `HomeView` kosz ukryty + `AgentManager.deleteAgent` throw). |
| `InlineCommentModal.ts` | Komentarz z zaznaczenia w notatce do rozmowy z wierzchu. Zamyka się dopiero, gdy `sendInlineComment` odda `true`; po odmowie, w trakcie archiwizacji i przy czacie, który się wczytuje, zostaje z wpisanym tekstem. Na czas wysyłki guziki i pole są zablokowane („Anuluj" już by jej nie cofnęło), a po udanej zostają, bo na telefonie okno jeszcze zjeżdża. Esc, Wstecz i stuknięcie obok zamykają okno, a komentarz i tak idzie. |
| `noGoNote.ts` | Strefa No-Go dla obu okien wyżej: `open()` odmawia jednym zdaniem, zanim okno się pokaże, a wysłanie pyta drugi raz. Reguła to `AccessGuard.isNoGoFor` (jak dla otwartego pliku w czacie), liczona dla adresata, więc agent z `admin_access` dostaje notatkę, a „Wyślij do asystenta" pokazuje wtedy tylko takich agentów. `note` to żywy `TFile` (przeniesienie zmienia `path`); dla karty kanwy jest nim otwarta kanwa. Edytor bez pliku (okno innej wtyczki) daje `null`: nieznana notatka przechodzi do agenta z `admin_access` i wtedy, gdy user nie ma żadnej strefy (`AccessGuard.mayBeNoGoFor`), a poza tym dostaje osobne zdanie. Adresatem komentarza jest agent rozmowy z wierzchu (`commentRecipient` w `src/main.ts`), nigdy `getActiveAgent()`, bo po starcie to zawsze agent domyślny. Zna go dopiero czat z odtworzonymi zakładkami, więc przy notatce z No-Go i zamkniętym czacie okno najpierw go otwiera. To samo sprawdza `sendInlineComment` tuż przed wysłaniem. Testy: `src/main.mobile.test.ts`, nazwy od `No-Go selection`, i `modules/chat/chat/chatButtons.flow.test.ts`, nazwy od `komentarz`. |
| `CostTrackingModal.ts` | Wykres kosztów tokenów/dzień z `.pkm-assistant/cost_log.jsonl`. |

Modale Settings (`CostTrackingModal`/`MCPServerEditorModal`/`ClaudeImportModal`) idą przez DI z `pkm_settings_tab.ts` (wnętrze shella) - nie potrzebują barrela.

Modale sesji (`SessionCloseModal`, `SaveSessionModal`, `OpenSessionModal`) mieszkają w `modules/chat/` - jedyni wołacze (chat_session, `/save session`) są tam. `ConsolidationProgressModal` (nieblokujący modal przebiegu konsolidacji: checklista kroków + review w środku) razem z `archiveReviewRenders.ts` i `consolidationRunState.ts` mieszka w `modules/chat/` - jedyny wołacz (`consolidationRunner.ts`) jest tam. `MigrationModal` mieszka w `modules/agents/` (jedyny wołacz to `AgentManager`) - wewnętrzny szczegół agentów, NIE ma go w żadnym barrelu. `SkillEditorModal` mieszka w `modules/skills/`, `SubAgentEditorModal` w `modules/sub-agents/` - właściciele u siebie, konsumenci biorą je z barreli tych modułów, nie stąd. `DiffModal` mieszka w `modules/ui-components/` (wołacz: `modules/tools/MCPClient.ts`).

### Custom Workspace Views

| Plik | Co robi |
|------|---------|
| `ReleaseNotesView.ts` | `ReleaseNotesView` - viewType `pkm-release-notes-view`. Otwiera tab z markdown z `releases/latest_release.md`. Dziedziczy z `PluginItemView` (importowanego z `modules/ui-components/`); statyka `openForVersion(workspace, version)` woła bazowe `open(workspace, {version})` (jedna sygnatura `open` w całym repo). `displayText` to **getter** przez `t('release_notes.view_title')` („Co nowego"/„What's new"), nie pole: pole policzyłoby `t()` przy ładowaniu klasy, czyli przed `setLocale()`. Napis celowo NIE brzmi „PKM Assistant" - paleta dokleja nazwę pluginu sama, a oba widoki pluginu miały ten sam tytuł i dawały dwa nieodróżnialne wpisy. `renderView()` przepuszcza `this.notes` przez `withAuthorNote()` (`releaseNotesContent.ts`, czysty plik obok - ten plik ciągnie `obsidian`) przed malowaniem: pod treścią wydania ZAWSZE doklejana jest stała notka autora jako Obsidianowy callout `[!NOTE]`, w języku interfejsu, bez dopisywania jej do `releases/*.md`. |

Bazowa klasa widoku (`PluginItemView`) mieszka w `modules/ui-components/`, bo dziedziczą z niej dwa moduły (chat → `ChatView`, shell → `ReleaseNotesView`) - jej dom jest tam, gdzie klocki dla ≥2 modułów. Shell nie trzyma re-exportu tej bazy.

---

## Public API - `modules/shell/index.ts`

Poza shell wolno importować TYLKO przez `index.ts`. Wewnątrz shell pliki importują się swobodnie.

**Settings:**
- `PkmSettingsTab`

**Sidebar:**
- `registerAgentSidebar`, `openAgentSidebar`, `openAgentProfile` (panel od razu na profilu agenta; woła go menu „⋯" czatu przez `plugin.openAgentProfile`) (funkcje-fasady; klasa widoku zostaje wewnątrz)

**Custom views:**
- `ReleaseNotesView`

**Modale:**
- `openChatGptSignIn`, `watchChatGptFirstSignIn` (konto ChatGPT; sekcja na końcu)
- `requestApproval` (funkcja-fasada dla `core/security/ApprovalManager`)
- `InlineCommentModal`, `SendToAgentModal`, `refuseNoGoNote` + typ `SelectionNote` (strefa No-Go dla zaznaczenia z notatki)

Helpery kart Zaplecza (`renderFilterBar`, `getCategoryLabel`, `renderUseAtAgentButton`, `renderTemplateVersionBadge`, `renderCardAction`) NIE są w barrelu shella - wołają je stamtąd zakładki Zaplecza w `modules/skills` i `modules/sub-agents`; kto potrzebuje tych helperów spoza shella, importuje `modules/ui-components/index.ts`, nie stąd.

Reszta symboli modułu (rama i rejestry ustawień `PluginSettingsTab`, `SettingsRegistry`/`SettingsRegistryClass`, `BackstageRegistry`/`BackstageRegistryClass`, helpery Zaplecza `renderAgentLinks`/`agentHasSubAgent`, klasy `AgentSidebar`/`ApprovalModal`, modale Settings uzyskiwane przez DI) świadomie NIE jest w barrelu - zero konsumentów spoza modułu, albo wołacz i tak wchodzi inną drogą (funkcja-fasada, wstrzyknięcie przez `ctx`, import lokalny wewnątrz shella).

---

## Zależności

**Importuje z:**
- `core/i18n` (`t`, `setLocale`)
- `core/security/keySanitizer` (`maskKey`)
- `core/security/AccessGuard` (ApprovalModal / guardy w modalach)
- `core/utils/Logger` (`log`)
- `modules/agents` - `Agent`, `renderAgentProfileView`
- `modules/chat` - `insertInlineTriggerMarker` (leniwym `import()` z `TriggersView`)
- `config/default_prompts.ts` - `defaultCompressionPrompt()` (funkcja, nie stala - szkielet idzie za jezykiem interfejsu)
- `modules/crystal-soul` - `UiIcons`, `SkinManager`, `IconGenerator`, `SvgHelper`, `setSvg`, `setSvgLabel`, `getColorByHex`, `hexToRgbTriplet`, `registerSettings`
- `modules/komunikator` - `renderCommunicatorView`, `isKomunikatorEnabled`
- `modules/memory` - pakiet etykiet przebiegu konsolidacji (`stepLabel`/`stepDetail`/`stepStatusIcon`/`stepStatusLabel`/`stepDurationMs`/`isFallbackStep`/`formatDuration`/`formatUsageLine`/`buildRunSummary`/`summaryToText`) + `ConsolidationRun`/`STEP_KIND`/`STEP_STATUS`/`memoryOpsCenter` + `CostLog` + fabryczne prompty robocze + `registerSettings`
- `modules/models` - `getModelsForRole`, `registerSettings`
- `modules/prompts` - `FACTORY_DEFAULTS`
- `modules/skills` / `modules/sub-agents` / `modules/tools` / `modules/web` - `registerBackstage` / `registerSettings` (+ `getVisibleSubAgentsForAgent`, `defaultSubAgentFramePrompt()`, `ExternalMcpManager`)
- `modules/ui-components` - `TOOL_INFO`, `getToolIcon`

**Importowany przez:**
- `src/main.ts` - importy z barrel: `ReleaseNotesView`, `PkmSettingsTab`, `registerAgentSidebar`, `openAgentSidebar`, `SendToAgentModal`, `InlineCommentModal`, modale sesji/pamięci itd.
- `core/security/ApprovalManager.ts` - `requestApproval` przez barrel
- Żaden moduł niższy (`chat`, `skills`, `sub-agents`, `tools`) nie importuje z shella - ani statycznie, ani dynamicznie. Zostały wyłącznie adnotacje typów JSDoc w `SkillDetailView`/`SubAgentDetailView` - to nie jest import w runtime.

---

## Settings tab - sekcje rejestrowane przez ownerów

Shell trzyma tylko ramę + `SettingsRegistry`. Poszczególne sekcje są **u ownerów** jako `<module>/SettingsContent.ts` i rejestrują się przez `registerSettings(...)`. Hash routing `#settings/<id>`, sort po `order`, sub-fields. Rejestracja biegnie na KAŻDE otwarcie ustawień (`clear()` + `register…`, od 2.2.4 bez strażnika "już zarejestrowane") - etykiety nawigacji to `t(...)` liczone przy rejestracji, więc zmiana języka w sesji je odświeża.

| Sekcja | Owner (`SettingsContent.ts`) |
|---|---|
| Modele | `modules/models` |
| Pamięć i kontekst | `modules/memory` |
| **Vault** (grupy folderów + strefy) | `modules/shell` (`vault_settings.ts`, shell-owned - byt vaultowy, nie agents) |
| Web Search + Image Gen + STT + MCP Servers | `modules/tools` + `modules/web` (Web Search) |
| **Prompt** (reguły wszystkich agentów, dawne wersje, teksty w tle) | `modules/shell` (`prompt_settings.ts`, shell-owned) |
| Wygląd (Skiny) | `modules/crystal-soul` |
| **Połączenie z AI** (karta ChatGPT z shella, klucze z core) + NoGo + Zaawansowane + Informacje | `core` (`core/SettingsContent.ts`) |

Sekcja „Agenci / Role" nie istnieje w Settings - sterowanie agentem żyje w panelu `AgentProfileView`, nie w Settings. Vault + Prompt to jedyne sekcje rejestrowane **bezpośrednio przez shell** (nie przez owner-moduł), bo to byty globalne/vaultowe.

`pkm_settings_tab.ts` = shell + `buildSectionContext()`, **bez DOM-cutting** - sekcje mieszkają u ownerów (poza shell-owned Vault/Prompt).

---

## Kluczowe decyzje

- **Shell jako „zlew" na UI** - gdzie nie ma sensu osobnego modułu, tutaj. Świadomy kompromis.
- **`AgentSidebar` w shell, nie w `modules/agents/`** - bo to widget UI w Obsidianie (registered jako sidebar view), nie logic agentów. Logic w agents/.
- **`ApprovalManager` (core/security) → `ApprovalModal` (shell)** - pre-existing wyjątek od reguły „core nie importuje z modules". `core/security/ApprovalManager.ts` importuje przez barrel `modules/shell/index.ts`, nie deep - rozluźnia ścisłość reguły, ale szanuje zasadę „jedyne drzwi". UI modal jest fundamentem dla approval flow.
- **Baza widoków (`PluginItemView`) jako klasa cross-modułowa** - używana przez `ChatView` (modules/chat) jako baza. Skoro dziedziczą z niej dwa moduły, jej dom to `modules/ui-components/` (klocki dla ≥2 modułów); szczegóły klasy patrz `modules/ui-components/CLAUDE.md`.

---

## Gotchas

### 1. `pkm_settings_tab.ts`: shell, nie monolit

Sekcje Settings mieszkają w `SettingsContent.ts` u ownerów modułów. Shell trzyma tylko ramę, context i DI dla modali Settings.

### 2. `ApprovalModal` import z `core/security/ApprovalManager`

Cykliczny risk - `ApprovalManager` (w core) importuje z `modules/shell/index.ts` (przez barrel). Shell nie może importować z `ApprovalManager` (bo zrobiłby cykl). Trzymaj się reguły: shell → core OK, core → shell tylko przez barrel.

### 3. Modale CSS w plain `.css`

Nie używają Obsidian CSS variables konsekwentnie. Theming/accessibility ucierpi na tym w miejscach, które jeszcze nie przeszły na CSS vars.

### 4. Crystal Soul dual color system w `BackstageViews`

CSS vars `--cs-user-color` (UI accents) + `--cs-category-color-rgb` (per-card). 12 kategorii skilli (productivity, writing, analysis, system, creative, general, vault, memory, communication, planning, search, mixed) → mapowane na hex z palety Crystal Soul. Spójne z `modules/crystal-soul`.

### 5. Sprzątanie widoku sidebara idzie przez `SidebarNav.dispose()`

Widok wiesza swoje odpięcia na `nav._currentCleanup` (np. Komunikator: `agentManager.on(...)` + budzik renderu 150 ms). Jeśli ten uchwyt woła WYŁĄCZNIE `_render()` przy przełączeniu widoku, zamknięcie panelu zostawia nasłuch do końca sesji Obsidiana, a ponowne otwarcie buduje NOWY `SidebarNav` - powielone nasłuchy mielą pracę wielokrotnie na odpiętym DOM-ie. `AgentSidebar.onClose()` woła `this.nav?.dispose?.()` - idempotentne, fail-soft. **Nowy widok sidebara rejestruje sprzątanie tą samą drogą** - nie dokładaj własnej ścieżki zamykania.

### 6. Dead CSS jest pilnowane pin-listą, nie „każdy selektor ma wołacza"

`modules/shell/deadCssPins.test.ts` pilnuje, że raz skasowane martwe selektory nie wracają + że żywe sąsiadki zostały na miejscu. Pełny strażnik typu „każdy selektor ma wołacza" dawałby fałszywe alarmy - w arkuszach CSS tego modułu jest mnóstwo klas budowanych szablonem (np. `cs-agent-grid--${col}col`).

### 7. `SidebarNav._render()` łapie ODRZUCENIE async renderera, nie tylko synchroniczny throw

`ViewRenderer` dopuszcza `void | Promise<void>` (dwa renderery w repo są `async`). `_render()` woła `renderFn(...)` w `try/catch` synchronicznym - to łapie throw sprzed zwrotu promisy, ale NIE jej odrzucenie (inaczej unhandled rejection, mijając przyjazny komunikat `sidebar.render_error`). Naprawa: jeśli wynik jest thenable, doczepiony `.catch()` woła TĘ SAMĄ ścieżkę błędu (`showRenderError`) co throw synchroniczny - ale dopiero po sprawdzeniu, że render, którego dotyczy, jest wciąż BIEŻĄCY.

**Ta straż jest po TOŻSAMOŚCI `content` (`this._currentContentEl !== content`), NIE po wpisie stosu.** Pierwsza wersja porównywała `this.stack[this.stack.length - 1] === current` - działa dla zwykłej nawigacji (push/pop/replace zmieniają `this.stack`), ale `refresh()` re-renderuje TEN SAM wpis stosu (`this.stack` nietknięty), więc po `push() -> refresh()` spóźnione odrzucenie renderu SPRZED refresha widziałoby identyczny `current` i pisałoby do contentu, który drugi `_render()` już odpiął od kontenera (`containerEl.empty()`). `_currentContentEl` jest ustawiany na KAŻDE `_render()` (refresh czy nie), więc porównanie po tożsamości `content` odróżnia oba przypadki tam, gdzie wpis stosu tego nie robi. **Dokładając kolejny async renderer, nie zakładaj że rzucony wyjątek zawsze trafi do UI - to gwarantuje właśnie ten `.catch` plus straż po `content`, nie sam typ ani sam wpis stosu.**

### 8. `AgentPresentationModal` importuje `obsidian` → decyzje idą do plików czystych obok (wzór "prototype mixin")

`AgentPresentationModal.ts` (jak inne modale `extends Modal`) ciągnie `obsidian`, a transytywnie (przez `modules/komunikator/`) też `.css` - AVA (goły Node) nie potrafi go zaimportować (`ERR_UNKNOWN_FILE_EXTENSION` na pierwszym arkuszu stylów w łańcuchu). `isShardFilled` (`agentPresentationShards.ts`) - "czy shard info-grid jest wypełniony" - wyszła więc do czystego pliku obok, tym samym wzorem co `modules/chat` (patrz `modules/chat/CLAUDE.md`, sekcja "Pattern: prototype mixin"). Porównanie idzie po `String(value)`: historycznie `info.value` bywało liczbą (`stats.brainSize`) i `0 !== '0'` (liczba vs string) było zawsze `true`; dziś wszystkie cztery wartości info-grid są stringami, a gałąź liczbowa `isShardFilled` zostaje jako pas bezpieczeństwa. **Shard `Brain` pokazuje `brainNoteCount` (liczbę notatek w `brain/`) przez `brainShardValue`, nie `brainSize`:** `brainSize` to znaki `brain.md`, a nowy agent ma tam od razu szablon z nagłówkami (ponad 100 znaków, nigdy `0`) - smoke 2.2.6 pokazał świecący shard "116" u agenta bez żadnej wiedzy. **Dokładając kolejną decyzję do modala tego typu, sprawdź najpierw, czy się da wydzielić czysto - test na regexie po źródle nie odróżnia poprawnej gałęzi od takiej, która zachowuje kształt kodu, ale kasuje skutek.**

---

## Powiązane

- **Wszystkie moduły** - settings dotyka każdego (per-module settings w monolicie)
- `core/security/ApprovalManager.ts` - używa `requestApproval` z shell (przez barrel)
- `modules/chat` - nie importuje z shella; shell renderuje sidebar, z którego chat się otwiera
- `modules/agents` - sidebar renderuje agent grid + `AgentProfileView` (panel wielozakładkowy), modale `AgentDelete` (guard wbudowanego agenta) / `Presentation`
- `modules/crystal-soul` - sidebar i settings używają `UiIcons` / `CrystalGenerator` / `pickColor` / palety kolorów

### Okno zgody dla delegacji

Dla `delegate` opis zgody pokazuje aspekt sub-agenta albo ogólnego workera oraz zadanie skrócone do 80 znaków. Podgląd zawiera treść zadania do 500 znaków. Dla `sub_agent` akcje task i message wskazują sub-agenta i pokazują treść do 500 znaków. Pozostałe akcje mają ogólny opis z nazwą akcji.

## 2.4.5 P3 - modal przekazania rozmowy

`ApprovalModal` obsługuje `delegate.share_conversation`: opis rodzica, suba i dostawców,
zakres (ostatnie wiadomości i skrót starszych, bez załączników/myślenia, możliwe dalsze
skrócenie) oraz tekstowy, maskowany podgląd. Dostępne są wyłącznie Zatwierdź/Odrzuć/Przekieruj,
bez „zawsze” i checkboxa pamięci zgody. Sygnał `ApprovalAction.signal` zamyka modal
z odmową; zamknięcie bez decyzji również odmawia. Rozstrzygnięcie jest jednokrotne,
więc późne kliknięcie nie może zmienić odmowy. Testy DOM w `ApprovalModal.test.ts`
sprawdzają literalne treści, zestaw przycisków, maskowanie, zamknięcie i abort.
To UI bramki zgody P3; kafelek i pasek delegacji pozostają zakresem P5.

Screenshot approval describes the active note area and model provider; it has no persistent approval button.

## Mobile M1 R1 - ustawienia telefonu

`src/styles.css` pod `body.is-phone` ustawia nawigację nad pełną szerokością treści:
jeden poziomy, przewijany rząd przycisków o wysokości co najmniej 44 px. Desktop
i tablet zachowują dwie kolumny. `SettingsRegistry.render` odtwarza cały DOM przy
każdym kliknięciu, dlatego tylko przy `Platform.isPhone` przewija aktywny przycisk
do widoku (`nearest`). Sam CSS nie przywraca pozycji po wymianie elementu.

Test `SettingsRegistry.pkmSettingsV2.test.ts` sprawdza render aktywnej sekcji
i przewinięcie na telefonie oraz brak przewinięcia na desktopie. Pomiar R1 w Chrome
uruchomił produkcyjny rejestr z atrapą hosta i rozszerzeniami DOM Obsidiana,
przed/po CSS z bazy M1: 360 i 412 px, kliknięcie ostatniej zakładki, cele dotykowe
oraz desktop/tablet bez `is-phone`. Wynik R1: treść 78 -> 316 px i 130 -> 368 px (zewnętrzne paddingi po
22 px); bez `is-phone` wymiary bez zmian. Nie zastępuje testu Androida i klawiatury.

## Mobile M3 U4 - decyzje dotykowe

`ApprovalModal` przy `Platform.isPhone` umieszcza opis, ścieżki i podgląd w
`.pkm-decision-body`. Nagłówek, checkbox sesyjny, pola odmowy/przekierowania oraz
przyciski pozostają poza przewijaną treścią. Tylko telefon tworzy ten kontener.
Kolejność DOM na telefonie: Zatwierdź, Zawsze zezwalaj (jeśli dostępne), Przekieruj,
Odrzuć. Dzięki temu Tab odpowiada kolejności wizualnej, bez `order` ani `tabindex`.
Desktop/tablet zachowują poprzedni DOM i kolejność. Handlery i kontrakt zgód są wspólne.
Dotyczy to także zgody `delegate.share_conversation`, nadal bez trwałej zgody.

`src/styles.css` pod `body.is-phone` ustala pełną szerokość i minimum 48 px dla
przycisków, odstęp 10 px i 16 px przed odmową. Cała istniejąca etykieta checkboxa
ma minimum 44 px; zagnieżdżony input zapewnia natywne przełączanie etykietą.
Kontener modala ogranicza wysokość do viewportu, a długa treść przewija się ponad
decyzjami. Weryfikacja geometrii wymaga przeglądarki, atrapa DOM AVA jej nie mierzy.
`decisionModals.mobile.test.ts` sprawdza kolejność oraz wyniki wszystkich decyzji
na telefonie, tablecie i desktopie, także sesyjną zgodę oraz modal diffa.

## Mobile M3 U14/U16/U17 - profil i karta agenta

`sidebar/SidebarViews.css` ogranicza dostosowanie do `body.is-phone` oraz dwóch
powierzchni: `.sidebar-view-content.sidebar-view-content--profile` (treść
z bezpośrednim `.cs-profile__header`, klasa stanu opisana w sekcji 2.5.1 niżej) i
`.cs-agent-presentation-modal`. Lista agentów, komunikator i zaplecze nie są
objęte tym zakresem, mimo wspólnych klas shardów. Desktop/tablet zachowują CSS
bazowy. Nie zmienia się DOM, kolejność fokusu, obsługa akcji ani API modułów.

U17 zawęża oba odstępy `.cs-profile-content` do przodka edytora z bezpośrednim
`.cs-profile__header`: profil zachowuje 12 px po bokach i 0 px w zagnieżdżonej
treści, a trzy zakładki Zaplecza zachowują bazowe 16 px. Pozostałe reguły U14/U16
zaczynające się od `body.is-phone .cs-profile-content` wymagają potomków,
których renderery Zaplecza i ich helpery nie tworzą, więc pozostają bez zmian.
Przy współdzieleniu kolejnych klas z Zapleczem trzeba ponownie sprawdzić ich zasięg.

Profil ma trzy kolumny i trzy wiersze zakładek, z ikoną nad etykietą 13 px.
Podzakładki pamięci zajmują jeden wiersz trzech kolumn; Inspektor/Edytor zachowuje
jeden wiersz dwóch kolumn przez `.cs-profile-tabs--2col`. Etykiety PL/EN mogą
się zawijać, przyciski zachowują minimum 44 px wysokości.
Tekst główny ma 15 px, pomocniczy 12 px, pola i select 16 px; nagłówki i liczby
zachowują większy rozmiar. Kontrolki, także klikalne spany/divy, mają minimum
44x44 px. Natywny `.checkbox-container` Obsidiana zachowuje własną geometrię;
customowy `.cs-toggle` ma większy obszar trafienia z niepowiększonym torem.
Akcje skilli i pamięci są widoczne bez hovera. Kafelki skilli rezerwują osobny
pas na przyciski, aby powiększone cele nie zasłaniały nazwy ani siebie nawzajem.
Druga prawa akcja kafelka Ekipy jest odsunięta o 48 px od pierwszej.
Wpis pamięci ma kolumny: ikona, zawijana nazwa, akcje 44x44 po prawej.
Istniejące metadane rozmiaru są pod nazwą, a akcje obejmują oba wiersze.
Notatki brain mają samą nazwę, bez dodawania nieistniejącej daty/rozmiaru;
wiersze logu bez ikony używają dwóch kolumn. Wpisy „Na teraz” zachowują
tekst i obie akcje obok siebie. DOM i kolejność fokusu pozostają bez zmian.
Otwarte karty pamięci nie mają desktopowego limitu 600 px, który po
powiększeniu tekstu obcinałby ostatnie wpisy. W karcie agenta kafelki liczbowe
mają trzy kolumny, model pełny wiersz i zawijany identyfikator. Kryształ 56 px
mieści się obok informacji, bez osobnego pustego wiersza. Dzieci mobilnego
flex-kontenera modala nie kurczą się; stopka `sticky; bottom: 0` ma nieprzezroczyste
tło i utrzymuje oba przyciski przy dolnej krawędzi także przy długim opisie.
Treść można przewinąć ponad stopkę, bez dodatkowego kontenera DOM.

Weryfikacja U14: tymczasowe podanie CSS do działającego Obsidiana 360x804
(bez buildu) i pomiary dziewięciu zakładek, palety, nadpisania skilla,
rozwiniętych uprawnień, sesji/streszczeń, podglądu/edytora promptu oraz karty.
Brak poziomego overflow/scrolla i obciętych etykiet; badane cele co najmniej
44x44, tekst co najmniej 12 px. Prawa krawędź usuwania pamięci 313 px,
model `scrollWidth = clientWidth = 276 px`. Geometria listy agentów przed/po
identyczna po zatrzymaniu animacji kryształów. Statyczne snapshoty tego DOM
z produkcyjnym CSS w Chromium: 34 próby telefonu (360/412 px), 34 porównania
bez zmian desktop/tablet (960/768 px), dodatkowo polskie etykiety i długa nazwa
brain bez spacji, trafienie w trzy rozłączne akcje Ekipy i 20 wpisów pamięci
bez pionowego obcięcia. To pomiary geometrii, nie test Androida/iOS ani zapisu danych.
Nie dodano AVA dla samego CSS ani asercji na tekst arkusza. Na urządzeniu
pozostają do sprawdzenia klawiatura ekranowa, dotyk i przewijanie długiej karty.

Weryfikacja U16: podmiana arkusza w działającym Obsidianie 360x804, bez buildu,
oraz 52 próby geometrii na snapshotach produkcyjnego DOM w Chromium
(13 powierzchni, szerokości 360/412 px, etykiety z i18n PL/EN). Pasek główny
140-152 px, podzakładki pamięci w jednym wierszu 44-56 px, Inspektor/Edytor
44 px. Jednowierszowa nazwa brain: wpis 56 px, akcja 44x44 w tym samym wierszu;
sprawdzono także długą nazwę bez spacji. Brak poziomego overflow/scrolla,
obciętych etykiet, celów poniżej 40 px i tekstu poniżej 12 px na badanych
powierzchniach. Przy opisie 400 znaków i `scrollTop = 0` przyciski karty
kończą się na 754,5 px, przed dolną krawędzią modala 774,5 px (360x804);
sprawdzono trafienie w oba przyciski oraz przewinięcie ostatnich statystyk
ponad stopkę. 26 porównań geometrii i wybranych stylów bez `is-phone`
(768/960 px, te same snapshoty) dało identyczne wyniki przed/po.
Są to pomiary CSS, nie nowe testy AVA ani test fizycznego Androida.
Następne zmiany modala muszą zachować przewijanie `.modal-content`, bo ono
wyznacza obszar działania lepkiej stopki; dotyk, większa czcionka systemowa
i zachowanie konkretnego WebView pozostają do odbioru na urządzeniu.

## Mobile M3 U22 - panel agentów

Sam CSS w `sidebar/SidebarViews.css`: każda reguła wymaga `body.is-phone`,
przodka `[data-type="pkm-agent-sidebar"]` i treści bez bezpośredniego
`.cs-profile__header` (od 2.5.1: bez klasy `.sidebar-view-content--profile`). Obejmuje Home, komunikator, trzy zakładki Zaplecza,
wyzwalacze oraz szczegóły szablonów. Przycisk Wstecz dobiera zakres przez
bieżącą treść widoku. U14/U16/U17, DOM, handlery, desktop i tablet bez zmian.

Tekst i etykiety mają 14 px, tytuły sekcji oraz pomocnicze liczniki/plakietki
12 px, pola 16 px. Zweryfikowane przyciski, pola, karty i wiersze nawigacji
mają minimum 44 px wysokości, przyciski ikon również 44 px szerokości.
Znany wyjątek: liniowe linki w treści podglądu Markdown szablonu nie mają
gwarantowanych 44 px, bo `min-height` nie działa na zwykłym elemencie inline.
Ich wygląd pozostaje bez zmian. Siatka agentów ma dwie kolumny `minmax(0, 1fr)`,
aby długie nazwy mieściły się także w węższej szufladzie. Paski komunikatora
i filtrów zawijają się zamiast przewijać poziomo. Trzy zakładki Zaplecza
mają trzy kolumny z zawijanymi etykietami. Menu „Użyj u agenta” po otwarciu
zajmuje własny wiersz w układzie karty, żeby nie przykrywać innych akcji.
Wiadomość układa nadawcę i temat ponad datą oraz stale widocznym koszem.

Akcje nakładane na kartę agenta mają `display: none`, więc nie zajmują
miejsca ani nie przechwytują dotyku. Obie drogi istnieją: karta -> prezentacja
-> Edytuj profil -> przycisk usunięcia w dolnym pasku profilu -> potwierdzenie.
Wbudowany agent pozostaje chroniony dotychczasowymi warunkami. Nie dodano UI.

Weryfikacja U22 [measured]: tymczasowa podmiana arkusza w działającym Obsidianie,
bez buildu ani wdrożenia, przy 360x804 i 412x880. Liczby tekstów <12 px / celów
<44 px przed zmianą: Home 50/44, komunikator 139/13, skille 16/1, sub-agenci 29/5,
konektory 68/0, wyzwalacze 18/0; po zmianie każdy widok 0/0 przy obu szerokościach.
Pomiar uwzględnia także klikalne divy i niewidoczne przez opacity przyciski
przechwytujące dotyk; nie liczy SVG jako tekstu ani kontrolek. Po zmianie brak
wyjścia poza szerokość i poziomego scrolla. W tych sześciu widokach nie było
natywnych kontrolek wymagających wyjątku od minimum 44 px.

Dodatkowo 16 prób na produkcyjnych rendererach z syntetycznymi danymi w RAM:
osiem widoków przy dwóch szerokościach, długie nazwy bez spacji, rozwinięta
wiadomość, menu wyboru agenta, rozwinięte narzędzia konektora i oba szczegóły
szablonów. W badanych próbkach bez małego tekstu/celów, obcięcia tekstu i poziomego
overflow; wynik nie obejmuje liniowych linków Markdown ani pionowego obcięcia
kart w dużej skrzynce (naprawa U23 poniżej). Dotyk przez CDP przeszedł kartę,
prezentację, profil, potwierdzenie usunięcia i anulowanie, cztery wiersze zaplecza
oraz żeton komunikatora.
Nie wykonywano usuwania ani wysyłania. Po zatrzymaniu animacji 12 porównań
geometrii i stylów sześciu widoków dało identyczne wyniki: desktop bez emulacji
960 px oraz wariant CSS tabletu bez `is-phone` przy 768 px. Profil U14 również
zachował geometrię po podmianie arkusza. Nie dodano AVA dla samego CSS ani
asercji na tekst arkusza. To pomiary emulatora, nie test fizycznego Androida
lub iOS; dotyk, klawiatura, większa czcionka systemowa i przewijanie pozostają
do odbioru na urządzeniu. Nowe widoki/klasy kontrolek wymagają ponownego
pomiaru; szczególnie nie należy współdzielić ich z profilem bez sprawdzenia
zakresu istniejących reguł U14.

## M3 U23 - komunikator bez zgniatania kart na obu platformach

Zastana lista `.cs-comm-messages` jest kolumną flex z `max-height: 400px`.
Karty `.cs-comm-msg` miały domyślne `flex-shrink: 1` i `overflow: hidden`,
więc duża skrzynka kurczyła karty zamiast przewijać listę. Bazowe
`flex-shrink: 0` na karcie naprawia telefon i desktop, zgodnie z zakresem U23.
Limit listy, odstęp 3 px, kolory, DOM i handlery pozostają bez zmian.
Także rozwinięta karta wyższa niż 400 px zachowuje całą treść; przewija ją lista.

Weryfikacja U23 [measured]: podmiana arkusza przed/po w działającym Obsidianie,
produkcyjny renderer komunikatora z syntetycznymi wiadomościami wyłącznie w RAM,
bez buildu i zapisu wiadomości do vaulta. 18 porównań (36 pomiarów): telefon
360x804 i 412x880 oraz desktop 960x880 z wyłączoną emulacją mobile.
Przy 74 wiadomościach liczba kart z `scrollHeight > clientHeight + 1` spadła
z 74 do 0 na każdej platformie. `clientHeight` listy pozostało 400 px,
a `scrollHeight` wzrosło z 400 do odpowiednio 9289, 8616 i 3327 px.
Przewinięcie odsłoniło dół ostatniej karty w każdym wariancie.
Skrzynki po 1, 2 i 3 krótkie wiadomości: 0 obciętych kart przed/po, identyczne
wysokości kart (104,375 px na telefonie, 42 px na desktopie) i list.
Kliknięcie rozwijające ostatnią wiadomość z 30 wierszami treści sprawdzono
osobno przy 1 i 74 wiadomościach: po zmianie 0 obciętych kart i dostępny koniec treści.

Przegląd pozostałych limitów wysokości w arkuszu: podobny kontener flex ma
`.cs-picker__dropdown`, ale jego `.cs-picker__options` to przewijany blok,
więc opcje nie są kurczącymi się elementami flex. Dodatkowe 14 pomiarów
syntetycznego DOM z produkcyjnym CSS (7 wariantów po 74 pozycje, telefon/desktop)
objęło picker z wyszukiwaniem i bez, `.cs-focus-dropdown`, `.cs-mem-card__content`,
`.sidebar-detail-prompt`, `.cs-prompt-preview` i `.cs-template-use__menu`:
0 zgniecionych pozycji, listy przewijalne do końca. Nie wymagają zmian U23.
Nie dodano testów AVA ani asercji na tekst CSS. Pomiary geometrii nie zastępują
próby przewijania dotykiem na Androidzie/iOS i przy większej czcionce systemowej.

Telefon zawija wszystkie zakładki ustawień w wiersze z celami 44 px; aktywna zachowuje `mod-cta`. `openSection` przełącza sekcję przez ten sam hash co nawigacja.

2.8: edytor starych sekcji promptu zniknął. `mobile_environment` jest dziś dawną wersją użytkownika w „Twoich dawnych wersjach”; fabryczny opis urządzenia można obejrzeć w zwiniętych instrukcjach fabrycznych Ustawień → Prompt. Dawny tekst wyłączony przez użytkownika (`pkmAssistant.disabledPromptSections`, np. `rules`, `environment`, `decision_tree`) jest na tym ekranie widoczny jako „Wyłączone przez Ciebie” z „Włącz” (usuwa tylko ten jeden klucz i zapisuje ustawienia) oraz „Usuń”. Ekranu do ustawiania `disabledPromptSections` globalnie nie ma; stąd tylko podgląd i zdejmowanie starych kluczy.

Modal zgody `vault.move` pokazuje źródło, cel i tryb; trwała zgoda obejmuje konkretną parę ścieżek i tryb.

P2: `MCPServerEditorModal` odrzuca id żywego `toolProviders` przed zapisem.
`ApprovalModal` używa tej samej ścieżki external.call dla dostawców i MCP;
pełny JSON pozostaje przewijalny. Test integracyjny długich argumentów:
`modules/tools/ToolProviderRegistry.test.ts`; zapis kolidującego id i UI:
`modules/tools/ToolProviderUi.test.ts`.

## 2.5.1 - CSS bez `:has` (przegląd katalogu wtyczek)

Przegląd katalogu zgłosił `:has` (szeroka inwalidacja selektorów) i `column-gap`
(brany za multicolumn). W całym CSS repo nie ma już `:has(`; każdy warunek zastąpiła
klasa stanu ustawiana w kodzie renderującym, z tą samą specyficznością selektora
(wyjątek: menu "Użyj u agenta", niżej). Deklaracje bez zmian.

- Profil w sidebarze: `SidebarNav.markProfileView(content)` (eksportowane stałe
  `PROFILE_CONTENT_CLASS` = `sidebar-view-content--profile` na treści,
  `PROFILE_SIDEBAR_CLASS` = `agent-sidebar--profile` na kontenerze z przyciskiem
  Wstecz). Woła je `renderAgentProfileView` razem z utworzeniem nagłówka; spóźniona
  treść jest pomijana. Każde `_render()` zdejmuje klasę kontenera (nowa treść jej nie ma),
  a błąd renderu zdejmuje obie razem z nagłówkiem. Nowy widok z nagłówkiem profilu musi
  wołać tę metodę, sam nagłówek nie wystarcza. Reguła Wstecz celuje w
  `.agent-sidebar:not(.agent-sidebar--profile) > .sidebar-nav-back > .sidebar-back-btn`.
- Karta agenta: `AgentPresentationModal.onOpen` dodaje `cs-agent-presentation-modal-host` na `.modal`.
- Kafle profilu z akcjami (`cs-shard__action`/`__remove`/`__corner-toggle`) dostają
  `cs-shard--has-actions` przy tworzeniu akcji (Umiejętności, konektory, Ekipa, Artefakty).
- Wiersze pamięci: `cs-mem-item--has-icon` / `cs-mem-item--has-size` w `createDiv`, bo ikona
  i rozmiar są stałą zawartością wiersza (persona, brain, log wpisów, sesje, streszczenia).
- Menu "Użyj u agenta" (`modules/ui-components/backstage_helpers.ts`): `cs-template-use--open`
  na wrapperze, ustawiane w jedynym miejscu zmiany stanu menu. Specyficzność spadła z (0,3,0)
  do (0,2,0) dla tej części selektora; w arkuszach nie ma innej reguły `flex`/`flex-basis`
  dla `.cs-template-use`, więc nic z nią nie konkuruje.
- Wiersz pamięci na telefonie: `column-gap: 8px; row-gap: 0` -> `gap: 0 8px`.
- Okna z `src/styles.css`: patrz komentarz przy regułach M3 U7/U9 (klasy `-host` na `.modal`,
  `pkm-phone-dialog-container` na `.modal-container`).

Testy: `sidebar/SidebarNav.test.ts` (wejście/cofnięcie/refresh/błąd/spóźniona treść),
`modules/agents/profile/profile_approval_toggles.test.ts` (prawdziwy `SidebarNav` z
rendererem profilu, kafle Artefaktów po przerysowaniu), `modules/ui-components/backstage_helpers.test.ts`.
Wygląd na telefonie wymaga obejrzenia w Obsidianie; AVA nie liczy kaskady CSS.

## Konto ChatGPT (2.7)

Sekcja `api-keys` nazywa się "Połączenie z AI", stoi pierwsza i otwiera się domyślnie. Core rejestruje w niej sam nagłówek i pod-pole kluczy
(order 20), a shell pod-pole karty ChatGPT (order 10), więc core nie zna konta. Zdanie nad kluczami zależy od logowania i wchodzi przez
`ctx.describeApiKeys`. `_getAvailablePlatforms` dokłada `chatgpt` dopiero po zalogowaniu ze zgodą na plan.

- `chatgpt/AccountCard.ts`: karta (niezalogowany, logowanie w toku, plan wyłączony, wygasłe, zalogowany), modele konta i model dla subagentów.
  Przerysowuje się na zmianę konta. Oddaje odpięcie nasłuchu, a zakładka woła je w `sectionLeft` (przed każdym rysowaniem sekcji przez
  `SettingsRegistry.render`) i w `hide`. Zmiany wyboru idą przez
  `sharedLibraryOf(plugin).change` (`signIn.ts`, jedna kolejka z pierwszym logowaniem). Wybory zapisuje w bibliotece modeli
  (`modules/models/chatgpt/accountModels.ts`), tu nie ma żadnego stanu poza "pokaż wszystkie".
- `chatgpt/SignInModal.ts`: okno logowania i okno powitalne. Rysuje `session.view()`. Telefon (`account.needsPastedAddress`) dostaje dwa kroki,
  a przeglądarkę otwiera dopiero pierwszy; komputer bez nasłuchu też przechodzi na kroki. Zamknięcie okna nie przerywa logowania, robi to
  tylko "Anuluj": pierwsze kliknięcie po powrocie z przeglądarki potrafi trafić obok okna. Okno zamyka dopiero NOWE logowanie
  (`account.signInId`), nie sam stan `available`, i wyłączenie wtyczki (`account.onDispose`). Otwarte w trakcie kończenia poprzedniej próby
  (`busy`) nie zaczyna nowej, a bez trwającej próby (także anulowanej gdzie indziej) zawsze pokazuje guzik logowania. Rada po braku sieci zależy od miejsca (`FailurePlace`), bo karta i okno mają inne guziki. Schowek bywa niedostępny, wtedy zostaje pole.
- `chatgpt/signIn.ts`: wejście dla `src/main.ts` (`openChatGptSignIn`, `watchChatGptFirstSignIn`). Czat woła je przez `plugin.openChatGptSignIn`.
- Napis przycisku "Continue with ChatGPT" jest angielski w obu językach (wymóg OpenAI). Znaku ChatGPT w repo nie ma; miejsca na niego
  są opisane komentarzami w `continueButton`, `accountTile.ts`, `planLine.ts` i `modelPanel.ts` w czacie.

Testy: `chatgpt/accountUi.test.ts` (prawdziwa sesja na atrapie serwera OpenAI), kolejność sekcji w `SettingsRegistry.test.ts`.


## 2.8 - ekran własnych reguł (Ustawienia → Prompt)

`prompt_settings.ts` i zakładka Prompt profilu agenta (`modules/agents/profile/profile_prompt.ts`) korzystają z jednego pliku `modules/agents/profile/prompt_rules_ui.ts` (eksport z `modules/agents/index.js`): bloku dawnych wersji, pytania o fabryczną zmianę z przyciskami „Zostaw moje” / „Przejdź na fabryczne” (w tekstach w tle: „Wstaw fabryczny”) i edytora tekstów w tle. Odcisk zaakceptowanej fabrycznej wersji leży w tym samym worku co tekst: globalnie `promptDefaults.factoryPromptFingerprints`, u agenta `prompt_overrides.factoryPromptFingerprints` (mapa klucz → odcisk z `factoryPromptFingerprint`). Brak wpisu traktujemy jak zmianę (stare nadpisanie z 2.7). Teksty pod wycofanymi ID reguł są pokazane jako nieczynne z jednym przyciskiem „Usuń”; `false` bez dzisiejszego odpowiednika daje jedno zdanie bez przycisków (`mem_proactive: false` dalej należy do przełącznika w Zaawansowanych). Potwierdzenie „Przejdź na fabryczne” pokazuje tekst, który zniknie, i pozwala go skopiować; po potwierdzeniu usuwa wyłącznie jeden klucz (i jego odcisk). Zapis profilu zachowuje pozostałe pola `prompt_overrides`, także te, których ekran nie pokazuje.

Przyciski są natywnymi `button` (kolejność Tab z DOM), a `src/styles.css` pod `body.is-phone` daje im cele 44 px i zawijanie tekstu bez poziomego przewijania. Testy renderują prawdziwe funkcje na atrapie DOM: `prompt_settings.test.ts`, `modules/agents/profile/profile_prompt_legacy.test.ts`.
