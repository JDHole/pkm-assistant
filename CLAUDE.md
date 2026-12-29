# PKM Assistant

**What this is:** A plugin for Obsidian. AI agents living inside your vault, with hierarchical memory, skills, and tools (MCP). License: GPL-3.0. Repo: https://github.com/JDHole/pkm-assistant

**Who it's for:** People who want their own AI assistant inside Obsidian - local (Ollama), cloud (OpenAI/Anthropic/xAI/other), or a mix. Non-programmer users manage agents through the UI, not code.

**Authorship:** This project is built entirely with Claude Code (JDHole: vision, prompt engineering, testing; Claude Code sessions: implementation). See `QUICK_START.md`.

## Priorities (in this order)

1. **Zero regressions.** Something breaks - stop, fix it, then continue. The plugin is in production and people use it daily.
2. **Git hygiene** - a commit per meaningful change, tests pass before every commit, a clean history so someone new can land and understand what is going on.

Stability comes before new features - the plugin is headed for the public Obsidian community directory and has to stay predictable.

## Main rule - how this project is organized

**Every module is a physical folder** in `modules/<name>/` with:
- `index.ts` - the only public door, a physical file (import specifiers in code end in `.js` but point at this same physical `.ts` file). It exports whatever the module makes available to the rest of the codebase.
- `CLAUDE.md` - module documentation: what it does, how, and its gotchas.
- Everything else - private internals.

Dynamiczny import `obsidian` nie działa w paczce CommonJS pluginu; używamy importów statycznych, a `modules/ui-components/hostImports.test.ts` pilnuje źródeł przed dynamicznym importem `obsidian` lub `electron`.

**Golden rule:** outside a module, you may only import from `modules/<name>/index.js`. Never from its internals. Inside a module, files may import each other freely.

**The golden rule also covers `core/`** - its door is `core/index.ts`. Official exceptions, allowed to be deep-imported from anywhere: `core/i18n/index.ts` and `core/utils/Logger.ts` (global utilities with a very large number of importers). The second exception is a single file: `src/main.ts`, the composition root, deep-imports a handful of core Obsidian-facing files (`PluginBase.ts`, `runtime/PluginRuntime.ts`, `runtime/settingsArmor.ts`, `utils/obsidianNav.ts`, `security/MasterPasswordModal.ts`) because they cannot be added to the barrel: `core/index.ts` has to load in plain Node, and the AVA tests have no mock for `obsidian`. Import specifiers still deliberately end in `.js` and point at the physical `.ts` files.

**ESLint enforces this**, not "convention plus review": `no-restricted-imports` in `eslint.config.js` covers `modules/**`, `src/**`, `config/**`, and `utils/**` (tests excluded), and `npm run lint` runs across all four trees. A deep import is a lint error, not a review comment. (`test-support/` dropped out of this scope on 2026-09-11: it now holds only a locator script, not module source with a barrel to enforce - see "Commands and gates" below for what replaced it.)

**Why:** (a) a session working inside a single folder saves tokens, (b) it keeps changes scoped module by module instead of to the whole codebase at once, (c) changes to internals cannot break the plugin from the outside.

## Module map

All modular code lives in `modules/<name>/`. `src/` holds only two files: `src/main.ts` (composition root) and `src/styles.css`.

| Module | Role |
|---|---|
| `core/` | Foundation: `PluginBase`, runtime (`runtime/PluginRuntime` + `SettingsStore` + `NoticeCenter` + `StatusBar`), HTTP transport (`core/http/`), security, i18n, utils. Details: `core/CLAUDE.md` |
| `modules/memory/` | Agent memory: `brain.md` short index + `brain/` persistent notes + `sessions/active` + `sessions/archive` + L1-L3 summaries, create-only `memory_save`, LLM-driven consolidation, isolation between agents |
| `modules/embedding/` | Vectorization (Orama): `EmbeddingModel` + `EmbeddingRegistry` + `providers/` (OpenAI/Ollama/Gemini/LM Studio and others) + `VaultIndexer` |
| `modules/prompts/` | `PromptBuilder` + user rules - the agent's instructions, sections added only for the tools the agent has |
| `modules/sub-agents/` | `SubAgentLoader` + `Runner` (delegation) + system roles loaded via `loadSystemRoles()` + custom YAML scope (folders / frontmatter / sections / pinned_notes) + DelegateTool DI + parallel execution + per-task timeout |
| `modules/tools/` | Agent tools: built-in (vault, artifacts, communication, media...) + external MCP client (stdio/HTTP); `check_syntax` supports JS/JSON and is enabled |
| `modules/skills/` | Skill engine (recipes for agents) |
| `modules/chat/` | `ChatView` + mixins + `InlineChipPlugin` + `StreamingManager` + `RollingWindow`/`Summarizer` + `TriggerPopup` (inline `/` trigger; `@` = MentionAutocomplete) |
| `modules/models/` | `ChatModel` + providers in `providers/` (many platforms: DeepSeek, Anthropic, OpenAI, Google, Groq, OpenRouter, Ollama, LM Studio, xAI...) + `registry.ts`; DI from `config/runtimeConfig.ts` |
| `modules/artifacts/` | Plans and notes (user-facing, with an approval flow) - agent-internal todos live in `tools/` |
| `modules/agents/` | `AgentManager`, `AgentProfile`, the built-in onboarding agent, agent personality model (Persona + Skills + Permissions + Team + Memory) |
| `modules/multimodal/` | Audio STT + image generation + vision + active-note awareness |
| `modules/onboarding/` | Wizard + `PlaybookManager` |
| `modules/obsidian-app/` | Opt-in workspace state and navigation; `render_check` defaults off and has an experimental user switch |
| `modules/komunikator/` | Inter-agent mail: one file per message, `kom_send`/`kom_list`/`kom_read` primitives, per-agent invisibility, semi-automatic cleanup |
| `modules/crystal-soul/` | UI generators (icons, crystals, colors) + `SkinManager` |
| `modules/shell/` | Settings tab, sidebar, modals |
| `modules/agent-loop/` | **The core tool loop, no UI.** `runAgentLoop()`, `ArrayMessageStore`, canonical `parseToolCalls()` (handles several response shapes) + `splitConcatenatedToolCalls()` (anti-merging for model output) + `sanitizeToolTranscript()`. Consumers: sub-agents, chat, `tools/MCPClient` |
| `modules/ui-components/` | Shared UI primitives: `ToolCallDisplay`, `ThinkingBlock`, `SubAgentBlock`, `AttachmentManager`, `MentionAutocomplete` |
| `modules/vault-drafts/` | 2.4.7 draft storage, review and layered view: immutable first-touch bases, durable blobs/manifests, predecessor provenance and restart recovery; injected I/O only |
| `modules/diagnostics/` | M1 P3: komenda diagnostyki urządzenia, raport przez adapter vaulta, test kryptografii i opcjonalny pomiar strumienia, build marker |
| `modules/web/` | Web access layer: `WebSearchProvider` (several providers), `urlRegistry` (URL provenance), search settings |

## Commands and gates

```bash
npm test                 # AVA - unit tests, free, offline
npm run typecheck        # tsc --noEmit - strict TypeScript gate (noUnusedLocals + noUnusedParameters)
npm run lint              # ESLint over modules/ + src/ + config/ + utils/
npm run lint:obsidian     # ESLint with the Obsidian community-directory ruleset, over core + modules + src + config + utils
npm run build             # Production build -> dist/main.js
```

`npm run build` also deploys to every vault listed in `DESTINATION_VAULTS` in `.env`. For the owner that includes their live, daily-use vault - treat that as the last gate, not a work step. The deploy also needs `DESTINATION_CONFIG_DIR` (the name of the Obsidian configuration folder in those vaults): a build in plain Node has no `Vault#configDir` and never guesses the name, so with vaults listed and that variable empty the build prints one warning and skips the deploy. See `.env.example`.

Full verification order: tests -> typecheck -> lint -> lint:obsidian -> build -> harness (`npm run selftest` + `npm run scenarios`). The harness runs the real plugin in Node without Obsidian and lives in a separate repo (`pkm-assistant-harness`, https://github.com/JDHole/pkm-assistant-harness) because the community-directory linter scans the whole plugin repo, and the test harness is not part of the plugin. Clone it next to this repo; see its own README for details.

`test-support/` (root-level, one file: `register-obsidian-for-ava.mjs`) is a **locator**, not source: since 2026-09-11 the `obsidian` module stub, its DOM shim, and the actual AVA preload live in the harness repo (same reason as above - the directory validator flagged things the stub needs by definition, like `globalThis` and bare timers). This means `npm test` itself now also needs that harness clone next to this repo (or a `PKM_ASSISTANT_HARNESS` env var pointing at it, or CI's `.harness-ci` checkout) - without it, `npm test` fails immediately with an error naming exactly what to clone or set.

The same gates run automatically in CI (`.github/workflows/ci.yml`) on every push and pull request to `main` - a safety net, not a substitute for running them locally before you commit.

## Git flow

- One task, one branch. Do not commit code directly to `main` (small doc fixes are the only exception).
- Tests pass before every commit. Red - stop and fix, then commit.
- Commit titles follow Conventional Commits: `type(scope): subject`, for example `fix(memory): correct session index lookup`.
- Merge a finished branch into `main` with `git merge --no-ff`.
- Update the documentation touched by the change as part of the same piece of work, not as a follow-up.

## Documentation rule

Documentation that lies is treated as a bug in this project. After a change, update the affected module's `CLAUDE.md` if the public API changed, a gotcha was added, or a TODO was resolved.

Each module's `CLAUDE.md` keeps:
- **What lives here** (module structure)
- **Public API** (what `index.js` exports)
- **Gotchas / historical decisions** still relevant to today's behavior
- A link to module-specific findings or tests, if relevant

## Evidence, not claims

1. Every claim in a report carries its proof in the same sentence, or a label: `[measured]` - actually run or read, `[inferred]` - follows from code or logs but not run, `[guess]` - a guess (a prediction, or an unseen cause, is always a guess). Never hand back a check you could have run yourself.
2. Evidence means a real artifact: a function actually run, a value actually read, command output pasted verbatim, a diff. "It compiles", a green build, or green CI are not evidence by themselves. Match the type of evidence to the change: CLI - a real command; UI - walking the changed flow in Obsidian; parser/migration - replaying real input; storage - reading back the stored value.
3. "Inconclusive" is a valid answer; confidence without evidence is a red flag. Whoever verifies a change should not be the same person, or agent, who wrote it.

### PR description

Title: Conventional Commits `type(scope): subject`, imperative mood, no trailing period. The body is a briefing, not a log: sections in order Why / Scope / Tradeoffs / Blast Radius / Verification, only the non-empty ones, about 40 lines max. Verification lists what you ran and what it showed, using the labels from point 1. Prefer five narrow PRs over one large one.

## TypeScript and tests

| Rule | Instead of |
|---|---|
| Discriminated unions (`kind` as a literal discriminant) | a bag of optional fields |
| Branded types for semantic primitives, validated once at the boundary | bare `string` / `number` everywhere |
| A type shape that makes illegal state unrepresentable | a runtime guard that polices it at runtime |
| `unknown` for external data | `any` |
| Parsing at the boundary with a schema | a hand-written type guard field by field |
| `as` only after validation | an `as` cast on faith |
| Narrow in this order: discriminant switch, `in`, typeof/instanceof, guard, `as` last | reaching for `as` first |
| `satisfies` | `as` (widens the type and hides it) |
| Validate at the boundary (Obsidian API, vault files, network, LLM provider), trust the inside | guards scattered through the whole codebase |
| `Pick` / `Omit` / `Parameters` / `ReturnType` | a new interface from scratch |
| An exhaustive switch with `never` in the default branch | a switch with no exhaustiveness check |
| Logging through `core/utils/Logger.ts` | `console.log` |

### Tests: behavior, not implementation

A test calls the code the way its caller would, and checks the observable result against a literal expected value. Control test: would it still pass if every imported function returned undefined? If yes, rewrite the assertion or delete the test. Five patterns of a false test:

- Weak or missing assertion - just `t.pass()`, `t.truthy()`, or `t.notThrows()` with no check of a specific value.
- Checking only that a mock was called, or that something is absent - an empty array, `undefined`, comparing against a "wrong value" instead of the real result.
- A self-referential test - the expected value is computed by the same function under test.
- Pinning a constant - the assertion just repeats a hand-maintained constant, a default config, or prompt text.
- Fixture checks fixture - the assertion reads data built by the test itself, and the code under test never actually runs in the middle.

## Mobile M1 P1 - wejście na telefon

Manifest dopuszcza Obsidian Mobile (`isDesktopOnly: false`), ale obsługa telefonu jest
w budowie. Composition root używa istniejącego `Platform.isMobile`: pomija desktopowy
magazyn kopii roboczych i port Electron; od M4 F2 używa magazynu na adapterze vaulta
i przekazuje runtime oraz platformę do narzędzi delegacji.
`openChatView` czeka na `setViewState`, następnie odsłania liść; brak prawego liścia
kieruje do nowej karty. Ten kontrakt obowiązuje również na desktopie. Komentarz inline
czeka na otwarcie i zachowuje pochodzenie `machine`; zakończony runtime nie odsłania
widoku ani nie planuje wysłania po oczekiwaniu. Błąd hosta ma log i komunikat i18n.
Test `src/main.mobile.test.ts` wykonuje metody produkcyjne z kontrolowanym workspace,
sprawdza widoczność, komentarz, unload oraz cichy start mobile i rzeczywisty magazyn
desktopowy. AVA nie zastępuje testu klawiatury i szuflady na fizycznym telefonie.

## Mobile M1 P2 - modele tego urządzenia

Opcjonalne `pkmAssistant.useDeviceModels` zastępuje wybory YAML biblioteką modeli
ustawioną na danym urządzeniu. Default false, również desktop pozostaje bez zmian
zachowania do jawnego włączenia. Reguła i wyjątek kontynuacji suba: `modules/models/CLAUDE.md`.
`src/styles.css` układa opis nowego przełącznika nad kontrolką, bez stałej szerokości;
etykieta modelu w czacie zawija długie identyfikatory. Dane agentów nie są przepisywane.

## Mobile M1 D1 - diagnostyka z zamkniętego słownika

Composition root przekazuje flagi obecności kluczy jako boolean oraz strukturalny
wynik połączenia. Moduł diagnostics waliduje nazwy/kształty faktów i składa stałe
objaśnienia bez komunikatów adaptera lub dostawcy. Zmiana raportu dotyczy obu
platform zgodnie z D1; zachowanie rozmowy nie zmienia się. Szczegółowy kontrakt
prywatności i warunki rozszerzania raportu: `modules/diagnostics/CLAUDE.md`.
M3 U11 rozbija wspólny raport na siedem liczbowych faz startu, oddzielając
oczekiwanie na layout Obsidiana od inicjalizacji pluginu; kolejność startu bez zmian.

## Mobile M3 U1 - szuflada rozmowy

Wygląd telefonu jest ograniczony do `body.is-phone` / `Platform.isPhone` w module
chat. `_checkEmbeddingProviderConfigured` pomija notice na `Platform.isMobile`,
zgodnie z bezwarunkowym `disabled_mobile` w inicjalizacji VaultIndexer; desktopowy
komunikat pozostaje bez zmian. Test obu języków i platform: `src/main.mobile.test.ts`.

## Mobile M3 U4 - okna decyzji

`src/styles.css` zawiera reguły wyłącznie `body.is-phone` dla ApprovalModal i
DiffModal: przewijana treść ponad decyzjami, pełna szerokość przycisków i cele
48 px. Strukturę telefonu i zgodną z widokiem kolejność Tab opisują dokumentacje
shell i ui-components. Ten sam arkusz powiększa przyciski i pola `ask_user`,
MasterPasswordModal oraz pre-pytań skilla; pre-pytania mieszczą się w szerokości
kontenera czatu. Te trzy powierzchnie zachowują dotychczasową kolejność DOM.
Nie zmienia to obsługi decyzji, tekstów ani układu desktopu/tabletu.

## Mobile M3 U7 - klawiatura ekranowa

Tylko telefon kompensuje zasłoniętą część czatu przez CSS `--keyboard-height`
Obsidiana i geometrię widoku, z zapasem `visualViewport`; główna karta nie odejmuje
klawiatury drugi raz. Popupy i wskazane okna z polami tekstowymi mieszczą się nad
klawiaturą; mechanizm, ograniczenia testów i lista prób na urządzeniu są w `modules/chat/CLAUDE.md`.

## Mobile M3 U14 - profil i karta agenta

`modules/shell/sidebar/SidebarViews.css` pod `body.is-phone` powiększa tekst i cele dotyku profilu/karty, zawija zakładki, pamięć i model bez poziomego przewijania; lista agentów oraz desktop/tablet pozostają poza zakresem (decyzje i pomiary: `modules/shell/CLAUDE.md`).

## Telefon 2.6.1 - układ czatu

Telefon ma te same zakładki, rząd pod polem, akcje i okienka co komputer, a okienka pokazuje jako arkusze od dołu (`modules/chat/chat/sheet.ts`, na publicznym `Modal`, stąd systemowy Wstecz); jawne różnice, granice i testy opisuje `modules/chat/CLAUDE.md`, sekcja „Telefon 2.6.1”.

## Mobile M3 U18 - popup z klawiatury ekranowej

Na `Platform.isMobile` popup `/` otwiera się także z tekstowego `input` (w tym kompozycji IME), ponieważ klawiatura ekranowa może nie podać `e.key`; reguły, deduplikację z `keydown` i testy opisuje `modules/chat/CLAUDE.md`.

## Mobile M3 U19 - lista podpowiedzi pola czatu

Tylko na telefonie lista `@` w czacie ma zawijane nazwy i wiersze minimum 44 px, a nagłówek `/` pomija klawisze; zakres CSS, zachowany limit U7 i testy opisuje `modules/chat/CLAUDE.md`.

## Mobile M3 U20 - menu zaznaczenia na dotyk

Na `Platform.isMobile` telefon i tablet pokazują po `selectionchange` menu Cytuj / Dodaj jako kontekst pod zaznaczeniem, z ochroną kliknięcia i geometrią listy z U7; desktop zachowuje trzy akcje, a stałe odstępów i ograniczenia prób opisuje `modules/chat/CLAUDE.md`.

## Mobile M3 U22 - panel agentów

`modules/shell/sidebar/SidebarViews.css` pod `body.is-phone` powiększa tekst i cele dotyku listy agentów, komunikatora oraz zaplecza, zawija długie nazwy i ukrywa nakładane akcje kart dostępne przez prezentację i profil; zakres, pomiary oraz ograniczenia opisuje `modules/shell/CLAUDE.md`.

## Mobile M2 D1 - samonaprawa stanu po konflikcie gita

Na obu platformach memory scala pełne strony konfliktu `.state.json` po kopii oryginału, a czat tłumaczy nierozwiązywalny błąd; kontrakt odczytu, reguły scalania, zachowane I/O poprawnych plików i testy opisuje `modules/memory/CLAUDE.md`.


## Mobile M2 D2 - aktywna rozmowa należy do urządzenia

Lokalny identyfikator z API Obsidiana wyznacza własność `device` aktywnej sesji na obu platformach, z jawnym przejęciem w czacie i dawnym zachowaniem przy braku id. D2d przywraca wybór `last_used` -> `active_sessions` -> lokalny wskaźnik oraz adopcję starszych sesji dopiero przy zapisie metadanych; dopiski zachowują stare bajty. Kontrakty adopcji, odmów, P3 i zgodności I/O opisują `modules/memory/CLAUDE.md`, `modules/chat/CLAUDE.md` i `modules/agents/CLAUDE.md`.

## Mobile M4 F1 - załączniki na telefonie

Spinacz na `Platform.isPhone` udostępnia aparat, galerię i pliki, odrzuca HEIC/HEIF, a PDF na obu platformach ładuje bibliotekę przez API Obsidiana; kontrakt, testy i ograniczenia prób opisuje `modules/ui-components/CLAUDE.md`.

## Mobile M2 D7 - naprawa rozmowy ze znacznikami konfliktu

Memory odtwarza obie strony konfliktu sesji w RAM, naprawia plik przy pierwszym zapisie po zweryfikowanej kopii, a czat zgłasza nierozwiązywalny konflikt i zachowuje szkic; reguły oraz ograniczenia opisują `modules/memory/CLAUDE.md` i `modules/chat/CLAUDE.md`.

## Mobile M2 D4 - dziennik kosztów dopisywany natywnie

Memory kolejkuje natywne dopiski do `cost_log.jsonl`, zachowuje fallback dla starszych adapterów i odczytuje rekordy obu stron konfliktu oraz pełne sklejone obiekty bez zmiany pliku; kontrakt, testy i ograniczenia opisuje `modules/memory/CLAUDE.md`.

## Mobile M2 D5 - kopia awaryjna brain.md poza gitem vaulta

Start dopisuje do istniejącego `.gitignore` wyłącznie regułę kopii `brain.md.bak` każdego agenta, zachowując synchronizację diagnostyki i dotychczasowy zapis pamięci; pliki już śledzone musi wyłączyć ze śledzenia właściciel vaulta (kontrakt i testy: `core/CLAUDE.md`, `modules/memory/CLAUDE.md`).

## Mobile M2 D3 - brain.md po konflikcie gita

Memory scala odczyt indeksu w RAM, a jego przebudowa zachowuje obie strony i zapisuje naprawę po zweryfikowanej kopii oryginału; reguły, testy i ograniczenie legacy bez odczytu celu opisuje `modules/memory/CLAUDE.md`.

## Mobile M2 D6 - diagnostyka śladów konfliktu pamięci

Na obu platformach komenda diagnostyki przy zapisie lokalnego raportu zlicza ślady konfliktu przez ograniczony przegląd tylko do odczytu, bez pracy przy starcie; zamknięty słownik, limity i testy opisują `modules/memory/CLAUDE.md` oraz `modules/diagnostics/CLAUDE.md`.


## Mobile M4 F2a - magazyn kopii roboczych na adapterze vaulta

Port `AdapterDraftStorage` (podłączony w F2b) zachowuje format kopii i sprawdza integralność przez adapter vaulta, z jawnie słabszą trwałością mobilną, sprzątaniem stagingu przy restore i wspólnymi testami kontraktu desktop/mobile; gwarancje i ograniczenia opisuje `modules/vault-drafts/CLAUDE.md`.


## Mobile M4 F2 - sub-agent z zapisem na telefonie

`Platform.isMobile` wybiera magazyn na adapterze vaulta z przeglądem i odtwarzaniem po restarcie, pusty magazyn wymaga jednego `stat` bez zapisu, a lokalny namespace kopii jest pomijany przez git na obu platformach; desktop zachowuje port Node, szczegóły i ograniczenia są w `modules/tools/CLAUDE.md` i `modules/vault-drafts/CLAUDE.md`.

## Mobile M4 F2e - diagnostyka magazynu kopii

Raport urządzenia pokazuje etap startu magazynu, zwalidowane name/code błędu i liczbę problemów odzyskiwania, a próby adaptera obejmują binaria oraz przenoszenie między folderami bez dodatkowego I/O przy starcie. Kontrakt raportu i ograniczenia prób opisuje `modules/diagnostics/CLAUDE.md`, etapy oraz odmowę mobile `modules/tools/CLAUDE.md`.

## Mobile M4 F2f - korekta wyniku diagnostyki kopii

Start zapamiętuje referencję błędu bez odczytu pól, a ready oznacza też udaną
rejestrację narzędzi. Raport łączy etap z dostępnością runtime i liczy niegotowy
etap jako błąd; kontrakty i testy opisują dokumentacje diagnostics oraz tools.

## Mobile M4 F2g - host kopii bez przejścia vaulta

Host kopii na obu platformach od F2i odtwarza w RAM migawkę starego przejścia z indeksu Obsidiana i zmian kopii po każdym udanym zapisie/mkdir, przygotowuje ukryte cele leniwie, a listing nie wykonuje stat per dziecko; port, granicę świeżości i testy kosztu opisują `modules/tools/CLAUDE.md` oraz `modules/vault-drafts/CLAUDE.md`.

## Mobile M4 S1a - podetapy fazy agentów w diagnostyce

Raport obu platform pokazuje 13 liczbowych podetapów i liczników ostatniej inicjalizacji agentów bez zmiany kolejności startu; źródło, obsługę błędów i reload opisuje `modules/agents/CLAUDE.md`, a zamknięty słownik i równoległość zasobów `modules/diagnostics/CLAUDE.md`.

## Mobile M4 F2k - magazyn kopii: jeden skan i termin ważności pokwitowań

Obie platformy współdzielą jeden skan startu i scalają zgłoszenia GC, a niechronione pokwitowania starsze niż 30 dni wygasają wyłącznie przy starcie; warunki bezpieczeństwa, bezterminowy recoveryBlob i testy kosztu opisują `modules/vault-drafts/CLAUDE.md` oraz `modules/tools/CLAUDE.md`.

## Mobile M4 F2m - przegląd kopii tylko u prowadzącego

Na obu platformach runner ukrywa `subagent_changes` przed każdym sub-agentem,
a wynik zapisu w kopii wyjaśnia PL/EN, że propozycja czeka na decyzję zleceniodawcy.
Ukrycie definicji porządkuje menu; egzekucyjna odmowa pozostaje granicą bezpieczeństwa.
Kontrakt i testy opisują `modules/sub-agents/CLAUDE.md` oraz `modules/tools/CLAUDE.md`.


## Mobile M4 F2n - skan kopii po gotowości pluginu

Na obu platformach start wykonuje tylko istniejącą sondę obecności (mobile: 1 stat,
desktop: 0 I/O). Restore i pierwsze GC ruszają po `_ready`; wspólna bramka chroni
delegację i review, bez blokowania zwykłej rozmowy. Diagnostyka od F2o czeka najwyżej
5 s na rozpoczęty skan, bez oczekiwania przed jego startem, i zapisuje migawkę etapu.
Unload zwalnia oczekujących i odcina dalsze I/O; następca czeka na faktyczny koniec
I/O poprzednika. Subskrypcje przed pierwszym GC zachowują jego zdarzenia.
Mapa konsumentów, pomiary i ograniczenia prób
na urządzeniu są w `modules/tools/CLAUDE.md` i `modules/vault-drafts/CLAUDE.md`.

## P2 — lokalne narzędzia innych wtyczek

`src/main.ts` publikuje API v1 po gotowości rejestru i emituje
`pkm-assistant:api-ready`; unload usuwa API i dostawców. Jest to rejestracja gotowych
funkcji zainstalowanej wtyczki, bez sandboxa i bez ładowania kodu z vaulta.
Kontrakt, kolizje, wspólne bramki MCP i testy: `modules/tools/CLAUDE.md`;
przykład dla autorów: `docs/tool-providers.md`. UI pokazuje dostawców tylko do
odczytu i pozwala przypiąć id do profilu; diagnostyka podaje count/ids osobno od MCP.

## Tożsamość biegu startu

`onload()` przechwytuje tożsamość biegu (monotoniczna generacja `_loadGeneration` zwiększana w `onload()` i `onunload()` oraz przypisany `PluginRuntime`), a `initialize()` i wołane z niej kroki asynchroniczne sprawdzają ją na wejściu oraz po każdym `await`. Spóźniony bieg nie uruchamia dalszych zasobów ani nie czyści zasobów globalnych (`document.body`, arkuszy CSS, sinka loggera); sprząta wyłącznie lokalne obiekty utworzone przez siebie po wyładowaniu (`src/main.mobile.test.ts`).

## Podmiana plików (2.6)

`onload()` instaluje `replaceFile` i kończy zapisy przerwane zamknięciem, zanim wstanie runtime. Pliki wtyczki przepisywane w całości idą tą drogą, nie przez `adapter.write`, bo ten na chwilę je zeruje; kontrakt i ograniczenia telefonu: `core/CLAUDE.md`.

## Usunięty agent i zmiana nazwy (2.6)

`src/main.ts` na `agent:renamed` przepisuje niewysłane teksty odłożone na urządzeniu (`renameUnsentAgent` z czatu). Kontrakt rozmowy bez agenta i wykrywania brakującego pliku: `modules/chat/CLAUDE.md`, `modules/agents/CLAUDE.md`.

## Konto ChatGPT (2.7)

Dostawca `chatgpt` działa na logowaniu zamiast klucza. Composition root przekazuje do `buildRuntimeConfig` leniwe `https` i `http` Node'a (tylko komputer), a `onunload` zamyka konto. Po gotowości wtyczki `src/main.ts` pilnuje pierwszego logowania (`watchChatGptFirstSignIn`) i daje czatowi okno logowania (`openChatGptSignIn`). Wygląd: `modules/shell/CLAUDE.md` i `modules/chat/CLAUDE.md`. Składanie: `config/chatGptAccount.ts`; zasady tokenu i logowania: `modules/models/CLAUDE.md`, bezpieczeństwo: `core/SECURITY.md`.
