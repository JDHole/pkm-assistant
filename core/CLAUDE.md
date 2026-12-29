# core/

Secure Storage: operacje na sejfie i zapis pliku ustawień (`PluginRuntime.saveSettings`)
dzielą jedną kolejkę sekcji krytycznej (`SecretsStorage.runSerialized`), a odczyt wartości
następuje wewnątrz kolejki. Włączenie (`enableWithPassword`/`migratePlainSettings`) jest
atomowe, zaczyna od czystych `refs`/`encrypted` (na błędzie zapisu cofa mutację w pamięci) i zapisuje
trwały weryfikator hasła (`verifier`) niezależny od liczby sekretów. Przy `enableWithPassword` na
pozostałościach starszego wyłączonego sejfu lub `secureStorage.legacy` odzyskuje klucze odszyfrowane
podanym hasłem i jego starą solą (jawna bieżąca wartość wygrywa), a nieodszyfrowane lub pozbawione
odwołania w `refs` wpisuje do addytywnego `secureStorage.legacy` (`{ masterSalt, refs, encrypted }`),
zwracając liczniki `recovered`/`unrecovered`; `unlockForSettings`, `hydrateSettings`, `disable` i
czyszczenie kopii nie czytają ani nie kasują `legacy`, dopóki nie zostanie opróżnione przy kolejnym
włączeniu. Gdy istnieje `verifier`, o poprawności
hasła w `unlockForSettings` rozstrzyga wyłącznie on (pojedynczy uszkodzony szyfrogram trafia do
`status.errors`/`missing` bez usuwania go z pliku); starszy sejf bez weryfikatora akceptuje hasło,
jeśli odszyfrowuje co najmniej jeden szyfrogram (lub przy pustym sejfie przyjmuje pierwsze hasło)
i dopisuje weryfikator. Klucz wyprowadzony z hasła staje się aktywny dopiero po pozytywnej weryfikacji.
Przy włączonym sejfie zapis główny oraz nowo tworzone kopie (`settings.last-good.json`,
kopia dzienna, `settings.pre-migration.json`) oczyszczają jawne pola przez `sanitizeSettingsForSave`.
Sejf obejmuje klucze API dostawców, a sekrety serwerów MCP nie są nim objęte.
Testy przepływu: `secureSettings.test.ts`, start: `src/main.mobile.test.ts`.

Reguła delegacji instruuje prowadzącego, aby przy przekazaniu pytania suba przez `ask_user` podał `question_id`.

Tłumaczenia i18n obejmują komunikaty odpowiedzi na pytanie suba, wygaśnięcia
pytania oraz niedostępnego kanału do prowadzącego.

`core/i18n` udostępnia `pluralCategory` do wyboru form liczby mnogiej PL i EN.

**Fundament pluginu.** Wszystko co KAŻDY moduł potrzebuje żeby w ogóle wystartować: klasa pluginu, runtime, tryby pracy, security, i18n, utilities.

Jak moduł = pojedyncza funkcjonalność (memory, chat, mcp…), to `core/` jest podłogą na której te moduły stoją. Nie ma tu żadnej "feature" - sama infrastruktura.

---

## Threat model

Pełny opis jest w [`core/SECURITY.md`](SECURITY.md). Skrót dla agenta:

- **Spoofing:** agent/tool nie może udawać innego kontekstu uprawnień; publiczne wejścia przechodzą przez jawny mapping akcji.
- **Tampering:** vault path idzie przez `sanitizePath`, `isProtectedPath`, `AccessGuard` i approval flow zanim dotknie pliku.
- **Repudiation:** `ApprovalManager` zapisuje decyzje i always-approved rules, żeby user widział co jest zapamiętane.
- **Information disclosure:** `SensitiveDataGuard`, `SecretsStorage` i `Logger` maskują albo chowają API keys.
- **Denial of service / Elevation of privilege:** MCP ma timeouts, unknown actions fail-closed, a tryb autonomii `yolo` znosi tylko pytania - nie omija No-Go, protected paths, whitelisty ani uprawnień agenta.

---

## Kryterium wstępu

P2 wersji 2.4.7 udostępnia host kopii przez barrel tools, więc pliki vault-drafts
są już osiągalne statycznie. Usunięto pięć nieaktualnych wyjątków P1 z
`ZNANE_SIEROTY`; dokładne asercje strażnika pozostały. Nie oznacza to aktywacji
kopii w runtime. i18n ma dwa komunikaty `mcp.search.draft_auto/draft_semantic`.

Do `core/` trafia TYLKO plik który spełnia **wszystkie 3 warunki**:

1. **Używany przez ≥3 moduły** (1-2 → idzie do modułu który go najbardziej używa)
2. **Nie jest samodzielną funkcjonalnością** (to infrastruktura, nie feature)
3. **Zmienia się rzadko** (zmiana `core/` dotyka wszystkich modułów = self-enforcing brake na pokusę ciągłego dolewania)

Jak coś nie spełnia - idzie do odpowiedniego `modules/<nazwa>/`.

---

## Publiczne API - `core/index.js`

Poza `core/` wolno importować TYLKO z `core/index.js` (zasada jedynych drzwi, tak jak dla każdego modułu). Bebechy `core/utils/…` / `core/security/…` - prywatne. Pilnuje tego ESLint (`no-restricted-imports` na `modules/**`, `src/**`, `config/**`, `utils/**`), nie sama konwencja.

### Barrel jest NODE-SAFE

`core/index.js` musi wstawać w Node bez Obsidiana. Cały `core/` jest w TypeScripcie (pliki `.ts`, specifiery importów kończą się na `.js` i wskazują fizyczne pliki `.ts`), więc goły `node --input-type=module` nie wystarcza: strippuje typy, ale nie podmienia `.js`→`.ts` w specifierach. Sprawdzianem node-safe jest `npm test` (AVA biegnie przez tsx, bez mocka `obsidian`) albo ręcznie:

```bash
node --import=tsx --input-type=module -e "await import('./core/index.js').then(()=>console.log('OK'))"
```

Powód: AVA nie ma mocka `obsidian` (`"ava".require: []`), a testuje pliki produkcyjne, które importują ten barrel. Wciągnięcie `obsidian` do barrela wywala pół zestawu testów. **Dlatego cztery obsidianowe pliki core NIE są eksportowane z barrela** - `PluginBase.js`, `runtime/PluginRuntime.js`, `utils/obsidianNav.js`, `security/MasterPasswordModal.js`. Deep-importuje je wyłącznie `src/main.js` jako **composition root** (ma na to per-file wyjątek w `eslint.config.js`). Konsekwencja: `SettingsContent.js` ładuje `MasterPasswordModal` leniwie (`await import(...)` w handlerze), bo wisi na barrelu przez `registerSettings`.

**Oficjalne wyjątki deep-importu (globalne narzędzia, wolno wszędzie):** `core/i18n/index.js` i `core/utils/Logger.js` - wyłącznie te dwa, reszta idzie przez barrel.

**Entry point:** ⛔ `PluginBase`, `runtime/PluginRuntime` - **NIE przez barrel** (obsidian), tylko deep z `src/main.js`

**Autonomia:** `AUTONOMY_MODES`, `DEFAULT_AUTONOMY`, `normalizeAutonomy`, `classifyToolRisk` (z `security/autonomy.js`). Autonomia = własność CZATU (czy PYTAĆ), niezależna od uprawnień (co WOLNO). Narzędzia = uprawnienia agenta, nie osobny "tryb pracy".

**Security:**
- `AccessGuard` - sanityzacja ścieżek, No-Go zones, focusFolders, whitelist
- `PermissionSystem`, `APPROVAL_DEFAULTS`
- `ApprovalManager` - modal do zatwierdzania akcji, reguły „Zawsze zezwalaj” wiązane zakresem `<zakres:[toolName,riskLevel]>` (osobno per narzędzie, akcja i poziom ryzyka; dla `write`/`vault_write` i `todo` zakres ma trzeci element `mode`: `<zakres:[toolName,riskLevel,mode]>`, żeby zgoda na `patch` nie zatwierdzała `append`/`prepend`, a zgoda na `todo(create)` nie zatwierdzała `todo(finish)`; niejednoznaczne legacy reguły traktowane jako brak zgody; `memory_delete` per `JSON.stringify([path, fact])`; `sub_agent` per `JSON.stringify([action, sub_id])`). `parseApprovalRule` rozkłada klucz na `{actionType,toolName,risk,mode,target,legacy}`, a `canApprovalRuleMatch` odpowiada, czy zapisany klucz może jeszcze cokolwiek dopasować - korzysta z niej ekran reguł, ostrzeżenie `loadApprovals` i samo dopasowanie.
- `SessionWriteConsent` - zgoda "Nie pytaj więcej w tej sesji o zapisy do tego pliku" (per plik,
  per sesja czatu, wyłącznie RAM, bez TTL). Jedyny wołacz: `modules/tools/MCPClient.ts`
- `SecretsStorage` - sejf na klucze API
- `sanitizePath`, `isProtectedPath`, `VAULT_GITIGNORE_ENTRIES`
- `maskSensitiveData`, `maskSensitiveDeep`, `warnIfSensitive`
- `expandFocusEntries` - grupy folderów vaulta; konsument: `modules/prompts/PromptBuilder.js`
- `globPatternToRegex` - konwersja glob→regex, jedyny żywy wołacz `AccessGuard`
- `fenceUntrusted` - jedno ogrodzenie niezaufanej treści w system prompcie dla wszystkich kanałów
- `HUMAN_MESSAGE_META`, `MACHINE_MESSAGE_META`, `machineMeta`, `resolveMessageOrigin`, `isHumanMessage` (`security/messageOrigin.js`) - proweniencja wiadomości czatu
- `isInlineCommentText`, `isKnownMachineMessageText` (`security/machineMessageText.js`) - rozpoznawanie nagłówków wiadomości wtyczki (PL/EN) dla `modules/sub-agents` i `modules/chat`

**i18n:** `t`, `tm`, `setLocale`, `getLocale`, `getDateLocale`, `setInstructionLanguage`, `getInstructionLocale` (`InstructionLanguage`)

**Utils:**
- `log` - centralny logger (debug/info/warn/error/tool/model/timing)
- `resolveWorkPrompt`, `WORK_PROMPT_KEYS` - resolver promptów roboczych agent>global>factory (pure, node-safe)
- `normalizeError` - normalizacja błędów API modeli do `{message, code, details, http_status}`. Pure, zero importów; 5 adapterów w `modules/models/` bierze go z barrela. Nie mylić z celowo odrębną wersją w `modules/embedding/embed_adapter_base.js`.
- `redactSecretValues` - redakcja `NormalizedError.message`/`details` PO WARTOŚCI znanego sekretu (`ctx.apiKey`), druga niezależna warstwa obok maski po kształcie/nazwie pola. Pure, ten sam plik co `normalizeError`. Szczegóły i pułapka kolejności z `maskSensitiveData` - gotcha 4e niżej.
- `redactSecretsDeep` - sama redakcja co `redactSecretValues`, ale na DOWOLNEJ wartości (`unknown`) i PRZED normalizacją - dla wołacza, który ma surowy obiekt błędu sprzed `normalizeError`. Ochrona przed cyklami (`WeakSet`). Pure, ten sam plik. Gotcha 4e.
- `toolResultStatus`, `shouldLinkWrittenFile` - jedna reguła "co jest porażką narzędzia", czytana przez tools, chat i sub-agents
- `ensureAdapterFolder` - adapterowy `mkdir -p` po segmentach ścieżki. Pure, duck-typuje adapter `{exists, mkdir}` (brak metod = no-op). Wariant **app-aware** (Vault API dla zwykłych ścieżek, adapter dla dot-folderów) zostaje osobno w `modules/tools/vault_binary_io.js`.
- `removeFolderIfEmpty` - sprawdza listing plików i folderów, zachowuje niepusty folder i zwraca `missing`, `not-empty` z listą ścieżek albo `removed`. Obsidian 1.14.5 odrzuca nierekurencyjne `rmdir` nawet dla pustego folderu, więc po sprawdzeniu pustego listingu używa `rmdir(path, true)`; rekurencja jest bezpieczna tylko po tym sprawdzeniu.
- `probeFile` - "czy plik jest?" w trzech stanach (`'exists'|'missing'|'unknown'`), bo `exists()` kłamie na dyskach sieciowych (gotcha "boot nie pisze ustawień" niżej)
- `readIfExists` - odczyt-najpierw WŁASNEGO pliku przed dopisaniem nowego wpisu; siostrzana wada `probeFile`
- `migrateOldPluginFolder` - migrator plikowy, czysty/node-safe
- `registerSettings` (`SettingsSection.js`) - rejestracja sekcji ustawień core (etykiety nawigacji przez `t('settings.nav.*')` - sekcje rejestrują się po `setLocale()` z `onload`, więc `t()` w polu `label` daje właściwy język; napis na sztywno = polska etykieta u anglojęzycznego usera, wtopa z 2.2.3)
- `parseYaml`, `stringifyYaml`, `parseFrontmatter`, `validateAgentSchema`, `setYamlEngine` + typ `YamlEngine` - silnik YAML wstrzykiwany (patrz sekcja "Zależności" niżej)
- `slugify`, `getAgentSafeName` (slug tożsamości agenta, format zamrożony, jeden wspólny helper zamiast wielu kopii), `countTokens`, `countTokensSimple`, `getTokenCount`, `calibrate` (lekki estymator tokenów, bez zależności zewnętrznych)
- `EventEmitter`, `StreamWatchdog`, `TraceLog`, `LogFileSink`
- `TokenTracker` - licznik tokenów per rola. Test obok pliku (`utils/TokenTracker.test.js`).
- `arrayBufferToBase64`, `blobToBase64`
- Transport HTTP (`core/http/`): `ObsidianHttpClient`, `FetchHttpClient`, `FetchStreamTransport`, `NodeStreamTransport`, `BufferedStreamTransport`, `SseFrames`, `NdjsonFrames`, `STREAM_TRANSPORT_TIMEOUT_MS`, `HttpStreamActivity` - **w barrelu**, bo korzystają z niego DWA moduły (`models` i `embedding`), a moduł nie sięga po bebechy drugiego modułu. `FetchStreamTransport` obserwuje status, liczbę surowych bajtów i porcji oraz wynik/czas zakończenia; wartości bajtów i treść porcji nie trafiają do obserwatora. Stop wywołany z obserwatora surowej porcji zachowuje jej liczniki, ale blokuje oddanie jej tekstu do `onChunk`; wyjątek obserwatora pozostaje izolowany. Strażnik: `http/streamTransport.test.ts`. `ObsidianHttpClient` dostaje `requestUrl` KONSTRUKTOREM, więc cały ten transport wstaje w gołym Node (harness podstawia własny router).
- ⛔ Nawigacja obsidianowa (`openNote`, `openSource`, `openNoteInMainTab` - `core/utils/obsidianNav.ts`) - **poza barrelem** (plik wciąga `obsidian`). Jedyny konsument, `src/main.ts`, deep-importuje ją jako composition root.

**Silnik ustawień + zdarzeń (własny, w całości):** `SettingsStore` (`core/runtime/SettingsStore.ts` - worek ustawień: `settings` przez proxy, `raw` bez proxy, `save()`, `scheduleSave()` z debounce, `onChange()`) + `EventEmitter` (`core/utils/EventEmitter.ts` - on/once/off/emit). Scalanie konfiguracji (`deepMergeMissing`, `cloneConfig`, `isPlainObject`) mieszka wewnątrz `core/runtime/configMerge.ts` i NIE wychodzi na barrel - konsument jest jeden (runtime).

---

## Struktura fizyczna

```
core/
├── index.js                    ← jedyne drzwi publiczne (barrel)
├── CLAUDE.md                   ← ten plik
├── SettingsContent.js          ← render No-Go / Zaawansowane / Połączenie z AI (nagłówek i klucze) / Informacje
├── SettingsSection.js          ← rejestracja sekcji core w SettingsRegistry
├── PluginBase.js               ← klasa główna (extends Obsidian.Plugin); poza barrelem
├── runtime/                    ← podłoga runtime'u
│   ├── contracts.js            ← JEDYNE źródło nazw i sygnatur runtime'u
│   ├── PluginRuntime.js        ← cykl życia: boot / whenLoaded / reload / dispose
│   ├── SettingsStore.js        ← worek ustawień: `settings` (proxy) vs `raw`
│   ├── settingsArmor.js        ← pancerz + `readUiLanguage` (NIGDY `exists()`)
│   ├── legacySettingsMigration.js ← KWARANTANNA starych nazw kluczy (migrator ustawień z poprzedniej wersji namespace'u)
│   ├── NoticeCenter.js         ← powiadomienia (wyciszanie per id, guziki akcji); `Notice` podaje `PluginRuntime`, od pierwszego wywołania
│   ├── StatusBar.js            ← pasek statusu
│   └── configMerge.js          ← deepMergeMissing / cloneConfig / isPlainObject
├── http/                       ← transport HTTP wspólny dla models i embedding
│   ├── contracts.js            ← HttpClient / StreamTransport / FrameParser
│   ├── ObsidianHttpClient.js   ← `requestUrl` WSTRZYKIWANY konstruktorem (node-safe)
│   ├── FetchHttpClient.js · FetchStreamTransport.js
│   ├── NodeStreamTransport.ts · BufferedStreamTransport.ts ← serwery bez CORS: komputer i telefon
│   └── SseFrames.js · NdjsonFrames.js
├── ui/safeHtml.js              ← fragmentFromHtml (sanityzacja) + clearElement
├── layoutReady.js               ← czysta `waitForLayoutReady(workspace?)` (zero importów, node-safe); woła ją `PluginRuntime.boot()`
├── waitForLoaded.js              ← czysta `waitForLoaded(getEnv, pollMs?)` (zero importów, node-safe); woła ją `PluginRuntime.whenLoaded()`
├── layoutReady.test.js · waitForLoaded.test.js ← behawioralne testy startu
├── security/
│   ├── AccessGuard.js          ← główny strażnik dostępu (`setVaultGroups` + rozwijanie `{group}` w focus)
│   ├── autonomy.js             ← 3 tryby autonomii (yolo/edge/all) + definicja krawędzi
│   ├── vaultGroups.js          ← pure `expandFocusEntries({group} → foldery)`; `vaultGroups.test.js` obok
│   ├── PermissionSystem.js     ← permissions model + `ACTION_PERMISSIONS` mapa + gate autonomii
│   ├── ApprovalManager.js      ← approval flow (modal + always-approved + ścieżka "przekieruj")
│   ├── SessionWriteConsent.js  ← zgoda "nie pytaj więcej w tej sesji" (per plik+sesja, RAM)
│   ├── SessionWriteConsent.test.js
│   ├── SecretsStorage.js       ← sejf na klucze API (`SECRET_FIELD_PATHS`)
│   ├── SensitiveDataGuard.js   ← wykrywanie/maskowanie API keys
│   ├── SensitiveDataGuard.test.js
│   ├── keySanitizer.js         ← sanitizePath, isProtectedPath, maskKey
│   ├── keySanitizer.test.js
│   ├── messageOrigin.js        ← proweniencja wiadomości czatu (`meta.origin`: 'human' | 'machine'; brak = machine, fail-closed). Bramkuje rejestr URL dla `web_read`, markery `@@skill:` i komendy `/`. Nie mylić z `_invocationOrigin` (adres zwrotny delegacji).
│   └── messageOrigin.test.js
├── utils/
│   ├── Logger.js               ← log.debug/info/warn/error/tool/model/timing; maska na KAŻDYM poziomie argumentu (`cause`/pola błędu też); test obok
│   ├── workPromptResolver.js   ← resolveWorkPrompt (agent>global>factory) + WORK_PROMPT_KEYS; test obok
│   ├── errorUtils.js           ← normalize_error (pure, zero importów); gałąź JSON.stringify bez pól-sekretów + limit 4000 zn.; test obok
│   ├── vaultFs.js              ← ensureAdapterFolder (mkdir -p na DataAdapterze); test obok
│   ├── replaceFile.ts          ← podmiana całego pliku odporna na zabicie procesu; test obok
│   ├── TokenTracker.js         ← licznik tokenów per rola; test obok
│   ├── binaryUtils.js          ← arrayBufferToBase64 / blobToBase64
│   ├── httpLogSummary.js       ← bezpieczna linia logu żądania (bez `request_params`); test obok
│   ├── obsidianNav.js          ← openNote / openSource / openNoteInMainTab; ⛔ importuje `obsidian`, poza barrelem
│   ├── yamlParser.js           ← parseYaml/stringifyYaml/parseFrontmatter
│   ├── slugify.js              ← filename-safe slug generator
│   ├── tokenCounter.js         ← lekki estymator tokenów + kalibracja (bez zależności)
│   ├── EventEmitter.js         ← własny emiter zdarzeń (on/once/off/emit); test obok
│   └── settingsNamespaceMigration.js ← migracja nazw przestrzeni ustawień; test obok
└── i18n/
    ├── index.js                ← t(), tm(), setLocale(), getLocale(), getDateLocale(), setInstructionLanguage(), getInstructionLocale()
    ├── en.js                   ← EN translations
    └── pl.js                   ← PL translations
```

✅ **Brak monolitu >800 LOC w logice core.** Największy plik logiki to `runtime/contracts.ts` (typy). Słowniki `i18n/pl.ts` i `i18n/en.ts` to tabele tłumaczeń, nie logika - nie liczą się do tej reguły.

---

## Zależności

**`core/` importuje z:**
- `obsidian` (API pluginu, zewnętrzne)
- `../config/default_env_config.js` (config pluginu)

> `yamlParser.ts` nie importuje żadnego silnika YAML statycznie. Silnik jest wstrzykiwany przez `setYamlEngine()` (eksport barrela): composition root (`src/main.ts`) wstawia wbudowany `parseYaml`/`stringifyYaml` z modułu `obsidian`, testy AVA i harness wstawiają pakiet `yaml` (devDependency) przez preload/atrapę. Patrz nagłówek `core/utils/yamlParser.ts`.

**`core/` NIE importuje z żadnego modułu** - poza dwoma udokumentowanymi wyjątkami, oba **przez barrel** (`index.js`), nigdy w bebechy:
1. `security/ApprovalManager.js` → `modules/shell/index.js` (modal approvalu),
2. `PKMEnv.js` → `modules/memory/index.js` - pasek statusu ma drugi kanał ("Puls pamięci": `memoryOpsCenter`, `OPS_EVENT`, `statusBarLine`). Bezpieczne, bo `modules/memory` nie importuje ani `obsidian`, ani `core/index.js` - nie ma jak zrobić cyklu. Wersja przez `modules/shell` byłaby cyklem (shell → chat → core).

Reguła bez zmian dla nowego kodu: core jest u podłogi, moduły stoją na nim.

**Kto importuje z `core/`:** wszystko inne w `modules/` i `src/`.

---

## Gotchas (miny)

- Dynamiczny import `obsidian` nie działa w paczce CommonJS pluginu; symbole hosta importujemy statycznie, a strażnik AST w `modules/ui-components/hostImports.test.ts` zabrania dynamicznych importów `obsidian` i `electron` w źródłach produkcyjnych.

### 1. Dependency injection obowiązuje

`log`, `AccessGuard`, `PermissionSystem` to singletony (lub quasi-singletony). Nie instancjonuj ich ponownie w modułach. Importuj z `core/index.js` i używaj tego samego obiektu.

### 2. Kolejność ładowania i18n

Status nierozstrzygniętego narzędzia po Stopie ma opisowe tłumaczenia PL i EN;
zmiana tekstu nie zmienia semantyki wyniku.

`t()` czyta aktualny język interfejsu z `setLocale()`. `tm()` czyta język tekstów dla modelu z `getInstructionLocale()` (tryb `setInstructionLanguage('en' | 'interface')`, domyślnie `'en'`; nieznana wartość spada na `'en'`), wyliczany przy każdym wywołaniu. Trzeba wywołać `setLocale()` i `setInstructionLanguage()` w `src/main.ts` (`onload()` i `initialize()`), nie ruszając kolejności.

### 3. Autonomia to nie uprawnienie

`security/autonomy.js` trzyma 3 tryby autonomii (`yolo`/`edge`/`all`) - polityka CZATU "czy pytać", NIE uprawnienie agenta. `PermissionSystem.requiresApproval` bierze tryb i decyduje o pytaniu; `checkPermission` egzekwuje No-Go/protected/whitelistę/uprawnienia **przed** bramką approvalu, więc `yolo` znosi tylko pytania. Definicja krawędzi jest **fail-closed**: bezpieczne są tylko `read_notes` i `thinking`, każde inne (także przyszłe) uprawnienie = krawędź (pyta w `edge`).

### 4. Kanonizacja ścieżek - jedna forma dla bramki i dla zlewu

KAŻDY MCP tool który dotyka vault (`VaultReadTool`, `VaultWriteTool`, etc.) ma wzór: `sanitizePath(path)` → `isProtectedPath(path)` → `AccessGuard` → operacja. Nie wolno przestawić kolejności - `sanitizePath` dekoduje `%2e%2e` i zero-width unicode, i jak tego nie zrobisz PIERWSZE, reszta guardów da się oszukać.

**Bramka i zlew oglądają JEDEN ciąg.** `sanitizePath` zwraca dziś FORMĘ KANONICZNĄ (bez `./`, `..`, wiodącego/końcowego `/`, `\`, `%XX`). Kanonizacja dzieje się **raz, u wołacza** - `MCPClient._extractToolContext` sprowadza ścieżkę do postaci kanonicznej i **podmienia ją w argumentach**, więc `execute` dostaje dokładnie to, co oceniła bramka. `PermissionSystem.checkPermission` powtarza to jako obrona w głąb (wołaczy jest więcej niż jeden); ścieżka nie do uratowania = `Invalid path`, fail-closed, bez pytania usera. `AccessGuard._normalizeForCompare` trzyma wpisy No-Go i cel w tej samej lekkiej normalizacji. **Nie dokładaj własnej normalizacji w narzędziach** - druga warstwa "poprawek" to znowu dwa różne ciągi.

**Obrona w głąb obejmuje `vault.*` ORAZ `image.*`.** `generate_image` oddaje bramce FOLDER ZAPISU, a `add_text_to_image` CEL ZAPISU (`output_path` albo WYLICZONE `<źródło>_text.<ext>`). Cel wyliczany nie jest dosłownie wartością żadnego pola argumentów, więc kanonizacja u wołacza go pomija - bramka jest dla niego JEDYNĄ warstwą. **Dokładasz akcję dotykającą pliku → sprawdź, czy łapie ją ten warunek**, inaczej ta sama ścieżka może dostać dwie różne decyzje w zależności od akcji, która ją niesie.

**Kanonizacja jest liczona do PUNKTU STAŁEGO, warstwy są trzy.** Jeden przebieg kanonizacji nie jest z natury idempotentny: `trim()` na całym ciągu i `decodeURIComponent` zdejmujący jedną warstwę kodowania mogłyby oddać inny tekst przy drugim przebiegu (`'./ A/B.md'` → `' A/B.md'` → `'A/B.md'`; `'a%252e%252e/x'` → `'a%2e%2e/x'` → `'a../x'`) - a to łamie kontrakt "jeden ciąg dla bramki i zlewu": wołacz podmienia w argumentach formę po JEDNYM przebiegu, bramka mogłaby ocenić formę po DWÓCH, i user w oknie zgody widziałby inną ścieżkę niż tę, którą faktycznie oceniła bramka. Dziś `sanitizePath` iteruje aż wynik przestanie się zmieniać (maks. 5 przebiegów, potem `null` - fail-closed), więc `sanitizePath(sanitizePath(x)) === sanitizePath(x)` Z KONSTRUKCJI. Semantyka: `'%252e%252e/x'` → `null` (nie przechodzi jako plik `%2e%2e`), `'a%252e%252e/x'` → `'a../x'` (segment `a..` to legalna nazwa, nie traversal).

Dzięki temu **`AccessGuard.checkAccess` kanonizuje cel SAM, na wejściu** (przed barierą suba), a cel bez formy kanonicznej odbija się jako `Invalid path`. Trzecia warstwa "poprawek" nie może już oddać innego ciągu.

**`*` nie jest nazwą pliku.** `sanitizePath` odrzuca ścieżkę z gwiazdką (`'*'`, `'Notes/*.md'`, także zakodowaną `'%2A'`): to w tym kodzie znak STERUJĄCY - `AccessGuard._matchesEntry` czyta go jako globa whitelisty, a klucz reguły "Zawsze zezwalaj" jako "dowolny cel". Cel od modelu ma znaczyć JEDEN plik. Windows i Obsidian i tak zabraniają `*` w nazwach. ⚠️ Świadomie **wyłącznie** `*`: `?`, `[`, `]`, `%` nie mają tu znaczenia sterującego, a w tytułach notatek ("Czy to działa?.md") są pospolite na macOS i Linuksie - odrzucanie ich byłoby regresją, nie obroną.

Ma to znaczenie, bo granica `.pkm-assistant/` w strażniku stoi na `startsWith`: jedno wiodące `./` wystarczało, żeby ją minąć, gdy wołacz zapomniał skanonizować. **Wyjątek:** `opts.targetIsVaultPath: false` - `PermissionSystem` podaje je dla akcji nie-vaultowych (`web.search`, `web.read`, `agent.message`, `delegate`, `external.call`), których "cel" to zapytanie, adres albo adresat. Przepuszczenie ich przez `sanitizePath` odrzuciłoby frazę zaczynającą się od `C:\...`, adres z długim query (segment > 255 znaków) albo zapytanie mieszające alfabety - agent straciłby wyszukiwarkę. Kontraktu pilnują `core/security/path_canonical.test.ts` i `core/security/path_canonical_image.test.ts`.

**Whitelista folderów mierzy WYŁĄCZNIE cele-ścieżki.** No-Go, pliki chronione, whitelista `focusFolders` i bariera `scope.folders` suba muszą mierzyć wyłącznie ścieżki, nigdy zapytanie do wyszukiwarki, adres strony czy adresata wiadomości - inaczej agent w trybie "Tylko przypisane" (`guidance_mode:false`) z whitelistą `['A/']` traciłby wyszukiwarkę, pobieranie stron, pocztę i delegację W CAŁOŚCI (odmowa "poza obszarem roboczym agenta"). `AccessGuard.checkAccess` przy `targetIsVaultPath === false` wraca NATYCHMIAST z `{ allowed: true, reason: 'non-vault-target' }`, przed każdą bramką ścieżkową. `PermissionSystem` nie zmienia przez to niczego dalej - ryzyko, zgody i `disabled_tools` bramkują te akcje jak dotąd, a ich realne granice pilnują właściwe im warstwy: rejestr znanych adresów + zgoda usera (`web.*`), widoczność adresata i limity skrzynki (`agent.message`), przecięcie zakresów + głębokość z runtime (`delegate`), RED + opt-in serwera (`external.call`). Domyślka `targetIsVaultPath: true` zostaje (fail-closed dla nowych wołaczy); strażnik: `core/security/non_vault_targets.test.ts`.

**Folder z kropką a pojedynczy plik w whiteliście (`AccessGuard._matchesEntry` / `intersectScopeFolders`).** Po przycięciu białych znaków wpis bez `*` zakończony `/` albo `\` (`1. Projekty/`, `Projekt.Alfa/`, `v2.0/`) jest zawsze folderem, a w `intersectScopeFolders` zachowuje końcowy `/`, jeśli bez niego wyglądałby jak plik. Bez końcowego ukośnika folderem jest wyłącznie wpis bez kropki w ostatnim segmencie albo taki, w którym segment nie zaczyna się od `.` i bezpośrednio po ostatniej kropce stoi biały znak oraz co najmniej jeden znak niebiały (`1. Projekty`, `01. Inbox`). Wszystko inne z kropką bez `/` (`lista.md`, `raport.2024`, `a.1`, `v2.0`, `Projekt.Alfa`, `.env.1`, `notatka.`) pozostaje dosłownym plikiem (fail-closed). Stary wpis folderu typu `v2.0` albo `Projekt.Alfa` bez ukośnika działa dopiero po ponownym dodaniu w ustawieniach (UI profilu i grup vaulta dopisuje `/` znanym folderom wymagającym ukośnika i zastępuje stary wpis z zachowaniem poziomu dostępu). Strażnik: `core/security/folder_dot_whitelist.test.ts` i `core/security/matchesEntry_file_literal.test.ts`.

**ZAKAZ składa litery, ZEZWOLENIE nie.** Jedna reguła, dwa kierunki:

| bramka | co robi | wielkość liter | dlaczego |
|---|---|---|---|
| No-Go, `SYSTEM_NO_GO`, `isProtectedPath` | ZAKAZUJE | **składa** (`toLowerCase`) | ma łapać za dużo, nie za mało |
| whitelista `focusFolders`, `scope.folders` suba | ZEZWALA | **rozróżnia** | ma wpuszczać za mało, nie za dużo |

Na Windows i macOS system plików wielkości liter NIE rozróżnia - porównanie bajt w bajt przepuszczałoby `Projekty/prywatne/tajne.md` na zielono, choć `Projekty/Prywatne/tajne.md` byłby odrzucany, a to JEDEN I TEN SAM PLIK; tak samo dla `.TRASH/x.md` wobec `SYSTEM_NO_GO` i `.Obsidian/workspace.json` wobec folderu konfiguracji. Normalizacja zakazu mieszka w `AccessGuard._normalizeForDenyCompare` (`\`→`/`, `NFC`, `toLowerCase`, puste segmenty i `.` won) i jest wołana z `_isNoGo` ORAZ z `setNoGoFolders` - wpisy lądują w `_noGoFolders` złożone, więc `Prywatne/` i `prywatne` to jeden wpis. `_normalizeForCompare` zostaje jako czysta normalizacja KSZTAŁTU (baza tamtej, bez ruszania liter).

**Sama strefa No-Go dla agenta: `AccessGuard.isNoGoFor(agent, path, hasScope)`** - `_isNoGo` plus wyjątek `admin_access` (z zakresem suba wyjątek nie działa). Korzysta z niej `PermissionSystem.checkPermission` i Oczko w czacie (otwarty plik), które celowo nie pyta o nic więcej: `sanitizePath` odrzuca zwykłe nazwy notatek (`Con.md`, mieszane alfabety, emoji ZWJ), więc ścieżka z vaulta idzie tu wprost, a NFC i małe litery robi `_isNoGo` po obu stronach. Strażnik: `core/security/nogo_for_agent.test.ts`. Dla treści bez znanej ścieżki pyta się `mayBeNoGoFor(agent)`: tak, gdy user ma jakąkolwiek własną strefę (albo ustawień jeszcze nie wczytano), a agent nie ma `admin_access`.

**Cena, świadomie zaakceptowana:** na vaultcie naprawdę case-sensitive (Linux) zakaz obejmie też "sąsiada" różniącego się literą - `prywatne/` obok zakazanego `Prywatne/` przestanie być dostępny. Lepiej zakazać za dużo niż wypuścić plik, który miał być zakazany.

**Dokładasz bramkę ZAKAZU dotyczącą ścieżek → składaj litery.** Ta sama reguła obowiązuje poza `core/`: wykluczenia indeksu semantycznego (`modules/embedding/VaultIndexer._isExcluded`) liczą ją u siebie lokalnie, bo indekser trzyma zero zależności od `core/`. Strażnik: `core/security/nogo_case.test.ts`.

**Nazwa folderu konfiguracji nie jest nigdzie wpisana na sztywno - i nieznana znaczy ZAKAZ.** `SYSTEM_NO_GO` to wyłącznie `['.trash']` (jedyny wpis bez odpowiednika w API Obsidiana). Folder konfiguracji user może przemianować, więc jego nazwa przychodzi z żywego `Vault#configDir` przez `AccessGuard.setConfigDir` (`src/main.ts`, PRZED `setNoGoFolders` - migawka `_noGoFolders` liczy się w chwili wywołania) i dopiero stamtąd trafia do strefy zakazanej. Dopóki `_configDir === null` (przed inicjalizacją, harness, testy), `_isNoGo` idzie **fail-closed: zakazany jest KAŻDY ukryty folder** (pierwszy segment od kropki), bo nie wiadomo, który z nich jest konfiguracją. Jedyny wyjątek to `.pkm-assistant/**` - bebechy pluginu mają własną bramkę `_checkPkmPath`, sprawdzaną PO No-Go, więc bez wyjątku agent straciłby własną pamięć. Ten sam wzorzec (żywy `configDir` + fail-closed na ukrytych folderach) powtarza `modules/embedding/VaultIndexer._hardExcludes`. Strażnik: `core/security/configDir_nogo.test.ts`.

### 4b. Maska sekretów ma DWA filtry: kształt i NAZWĘ pola

`maskSensitiveData` maskuje nie tylko znane prefiksy kluczy (`sk-`, `gsk_`, `xai-`, `AIza`…), ale też **wartość pola o wrażliwej nazwie** (`Authorization`, `api_key`, `apiKey`, `x-api-key`, `*_key`, `token`, `secret`, `password`, `cookie`/`set-cookie`) - w JSON-ie, w nagłówku i w gołym tekście. Filtr po kształcie zawsze będzie spóźniony o kolejnego dostawcę; filtr po nazwie łapie także tych, których nie znamy. Próg 8 znaków chroni zwykły tekst notatek (`RetrievalEngine` też przepuszcza snippety przez maskę). Nie loguj obiektów żądań w całości - `core/utils/http_request.ts` wypisuje jedną linię z `httpLogSummary.ts` (metoda, adres bez query, status, czas, NAZWY nagłówków), a nie `JSON.stringify(request_params)`.

**`cookie`/`set-cookie` (bug B1, 2026-09-17):** proxy potrafi odbić nagłówek `Set-Cookie` w treści błędu dostawcy modelu. `normalizeError` (`core/utils/errorUtils.ts`) zostawia `details` CELOWO surowym obiektem (kontrakt adapterów - `t.is(details, err)`, patrz `errorUtils.test.ts`), więc jedyną warstwą osłaniającą taki nagłówek jest właśnie ta maska po nazwie pola, gdy `Logger.maskLogValue` przepuszcza `details` przez `JSON.stringify` → `maskSensitiveData` przed zapisem do `.pkm-assistant/logs/`. `SENSITIVE_KEY_RE` (goła nazwa/nagłówek: `cookie`, `set-cookie`) I `SENSITIVE_CAMEL_RE` (camelCase: `setCookie`) muszą znać `cookie`/`Cookie` tak samo jak `token`/`secret` - inaczej token sesji ląduje jawny w logu, limitowany wyłącznie capem długości linii w `LogFileSink` (500/200 znaków), nie maską. Dopasowanie jest po SUFIKSIE, świadomie: `cookie_consent`/`cookiePolicy` (pole OPISUJE ciasteczka, nie niesie ich wartości) zostają czytelne, tak samo jak `monkey`/`keyboard` nie łapią się pod `key`. **Nie dokładaj stripowania `SECRET_BEARING_FIELDS` do `details`** - to złamałoby udokumentowany kontrakt tożsamości (`normalizeError(err).details === err`) i podwoiłoby warstwę maskowania zamiast naprawić lukę w niej. Strażnik: `core/security/SensitiveDataGuard.test.ts` (sekcja „cookie / set-cookie w nazwie pola") + `core/utils/Logger.test.ts` (droga PLIKU logu przez `details`, nie tylko konsoli).

**Struktury obiektowe bez round-tripu JSON (`maskSensitiveDeep`):** do maskowania zagnieżdżonych snapshotów (np. partiali pętli w `sub-agents` i `chat`) używaj `maskSensitiveDeep(value, { redactUrlCredentials })` z `core/index.js` zamiast `JSON.parse(maskSensitiveData(JSON.stringify(...)))`, które łamało JSON na wartościach z `\n`/`"`. Funkcja przechodzi rekurencyjnie po wartościach tekstowych (z ochroną przed cyklami/DAG i limitem głębokości 64, bezpiecznym zapisem własnego klucza `__proto__`, `Date` → ISO string/`null`, `undefined` w tablicy → `null`, `bigint` → string), stosując `maskSensitiveData` oraz te same reguły wrażliwych nazw pól (`_isSensitiveKeyName` + `_maskSecretValue`) na wartościach pod wrażliwym kluczem. Strażnik: `core/security/SensitiveDataGuard.deep.test.ts`.

### 4c. Klucz API nie ma prawa wejść do `message` - trzy warstwy

Obiekt błędu potrafi wpaść jako TEKST do pola `message`, a to pole przechodzi przez `JSON.stringify` w Loggerze - wtedy nazwa nagłówka jest zaescapowana (`\"api-key\":\"…\"`) i filtr po nazwie pola się nie dopasuje, jeśli patrzy tylko na strukturę obiektu. Klucz mógłby wtedy wylądować jawny w `.pkm-assistant/logs/pkm-assistant.log` i w komunikacie na ekranie usera. Naprawa stoi na trzech niezależnych warstwach - **każda musi zostać**:

1. **Źródło (`modules/models/adapters/chat_adapter_base.ts`).** Zdarzenie streamera nie niesie streamera. `event.source` to sam OPIS (`{url, method, readyState}`), bez `headers` i bez ciała rozmowy, a słuchacz błędu podaje do `normalize_error` wyłącznie bezpieczny wycinek - nigdy całe zdarzenie. Szczegóły w `modules/models/CLAUDE.md`.
2. **`core/utils/errorUtils.ts`.** Gałąź `JSON.stringify` budująca `message` wycina pola, które z definicji niosą kontekst żądania (`SECRET_BEARING_FIELDS`: `headers`, `source`, `request`, `request_params`, `xhr`, `config`, `options`), radzi sobie z cyklami i tnie wynik do 4000 znaków. Plik ZOSTAJE czysty (zero importów) - filtr jest po nazwie pola, bez maski. ⚠️ `details` celowo zostaje surowym obiektem: to kontrakt adapterów wielu platform, a obiekt i tak idzie do logu przez maskę.
3. **`core/security/SensitiveDataGuard.ts`.** Trzeci przebieg `ESCAPED_FIELD_RE` łapie tę samą parę `pole: wartość` w JSON-ie zaescapowanym raz albo dwa razy. Świadomie OSOBNY regex, nie rozluźnienie dwóch poprzednich. Przed przebiegiem stoi tani pre-check (`\"` w tekście), więc gorąca ścieżka logu nic nie traci. Maska jest idempotentna (maska maski = maska) także w tej formie.

Do kompletu `core/utils/Logger.ts` przepuszcza przez maskę KAŻDY poziom argumentu: klon `Error` zabiera ze sobą `cause` (ES2022) i pola doklejone przez adaptery (`response`, `data`, `details`) - zamaskowane, zamiast po cichu znikać. Kopia danych (`logSnapshot`) ma limit głębokości (`MASK_MAX_DEPTH`) i wykrywa cykle przez `WeakSet`; nie uruchamia cudzych `toJSON` ani `toString`.

**Dokładasz nowe pole niosące transport (klient HTTP, socket, kolejka)?** Dopisz jego nazwę do `SECRET_BEARING_FIELDS` - inaczej pierwszy błąd bez ciała odpowiedzi powtórzy tę samą drogę.

### 4d. Brak celu to ODMOWA, nie przepustka

Wszystkie bramki w `checkPermission` (No-Go, pliki chronione, whitelista `focusFolders`, `scope.folders` suba) stoją za `if (targetPath)`. Akcja z pustym celem przeskakiwałaby je wszystkie - tak `artifact_*` mogłyby pisać do vaulta bez ani jednego strażnika. Zestaw `TARGET_REQUIRED_ACTIONS` (`vault.write/create/create_folder/delete`, `artifact.create/update/read`, `image.generate`) wymaga celu i odmawia fail-closed; `admin_access` NIE zwalnia. `vault.read` jest poza zestawem **świadomie**: tą samą akcją chodzą `ask_user`, `todo`, `kom_list`/`kom_read` i `scope:'memory'`, które celu nie mają z definicji (root listingu to `'/'`). **Dodajesz akcję, która dotyka pliku → dopisz ją do zestawu**, inaczej pierwsze narzędzie bez pola `path` powtórzy tę samą lukę.

W `ApprovalManager` "brak celu" ma własny token (`akcja::<bez-celu>`) i nie zapada w wieloznacznik `akcja::*` - jedno kliknięcie "Zawsze zezwalaj" na akcji bez ścieżki nie otwiera wszystkich przyszłych zapisów agenta.

**Cel od WOŁACZA nigdy nie jest wieloznacznikiem.** Dosłowna gwiazdka z argumentu pisanego przez model (`delete {path:"*"}`, `kom_send {to:"*"}`) nie ma prawa zapisać się jako trwała reguła `akcja::*`. `createPatternKey` przepuszcza cel przez `literalTarget()`: podwaja `<` (żeby cel nie udawał tokenów `<bez-celu>` / `<gwiazdka>`) i zamienia każdą gwiazdkę na `<gwiazdka>`. **`akcja::*` nie ma jak powstać z celu podanego przez wołacza** - a innej drogi zapisu reguły nie ma, bo ekran reguł (Ustawienia → Bezpieczeństwo → "Approved actions") tylko listuje i kasuje. Gałąź wieloznaczna w `isAlwaysApproved` ZOSTAJE dla reguł zastanych z ustawień usera sprzed tej naprawy (nie kasujemy po cichu cudzych decyzji), ale **tylko dla typów z `UNAMBIGUOUS_LEGACY_RULES`** - `vault.write::*`, `memory.write::*`, `vault.read::*` i `delegate::*` nie dopasowują już niczego. `canApprovalRuleMatch` jest jednym źródłem tej odpowiedzi: `isAlwaysApproved` nie zatwierdzi martwej reguły, `loadApprovals` ostrzega wyłącznie o wieloznaczniku, który naprawdę może dopasować, a ekran reguł pokazuje martwe wpisy w osobnej grupie „Reguły ze starszej wersji” z usuwaniem pojedynczym i zbiorczym. `parseApprovalRule` daje ekranowi czytelne części (narzędzie, tryb, ryzyko, cel); cel zapisany jako tablica JSON jest łączony separatorem ` → `, bez nawiasów i cudzysłowów.

**Dokładasz JAWNĄ drogę "zezwalaj na wszystko"?** Ma prowadzić z ekranu reguł, nigdy z modala - modal opisuje JEDNO konkretne wywołanie i user ocenia właśnie je.

Druga warstwa: `sanitizePath` odrzuca `*` w ścieżce (gotcha #4 wyżej), więc `path:"*"` nie dochodzi nawet do okna zgody. Ale to TYLKO warstwa - cele nie-vaultowe (`web.*`, `agent.message`) przez `sanitizePath` nie idą, naprawa siedzi w `ApprovalManager`. Strażnicy: `ApprovalManager.test.ts` + `keySanitizer.test.ts`.

### 4e. Redakcja PO WARTOŚCI - druga warstwa obok masek gotchy 4c

`maskSensitiveData` maskuje po KSZTAŁCIE (prefiksy `sk-`/`gsk_`/…) i po NAZWIE pola - klucz API NIESTANDARDOWY (bez znanego prefiksu, albo krótszy niż próg wzorca), który wypłynie w WOLNYM TEKŚCIE bez rozpoznawalnej nazwy pola obok (nie `key:`/`token:`/`api_key=`…), przechodzi przez oba sitka bez zmian, jeśli dostawca albo proxy odbije go w treści błędu (`payload.error`/`raw.error` w `modules/models/providers/*.ts`). Filtr po nazwie pola łapie klucz pod wrażliwą nazwą niezależnie od kształtu - luka jest węższa niż "każdy nieznany klucz", dotyczy właśnie tego przypadku bez żadnej nazwy w pobliżu. `redactSecretValues(err: NormalizedError, secrets: readonly string[])` i `redactSecretsDeep(value: unknown, secrets: readonly string[])` (`core/utils/errorUtils.ts`, eksport z barrela) łatają TĘ lukę: zamieniają w tekście/obiekcie KAŻDE dosłowne wystąpienie sekretu NAPRAWDĘ użytego w żądaniu (`ctx.apiKey`) na `[REDACTED]` - w trzech wariantach (goły sekret, `encodeURIComponent(sekret)`, `Bearer <sekret>`, od najdłuższego, żeby forma opakowana nie zostawiła "Bearer [REDACTED]"). Próg 8 znaków jak w `maskSensitiveData` - chroni przypadkowe krótkie stringi. `redactSecretsDeep` różni się od `redactSecretValues` wyłącznie kształtem wejścia/wyjścia (`unknown` zamiast `NormalizedError`) - ta sama logika, ta sama ochrona cykli (`WeakSet` odwiedzonych obiektów, cykl → `'[cycle]'`).

**Kolejność jest zawsze ta sama, wszędzie: redakcja PO WARTOŚCI NAJPIERW, `maskSensitiveData` PO NIEJ - a jeśli wołacz ma SUROWĄ wartość sprzed `normalizeError`, redakcja idzie PRZED normalizacją, nie po niej.** `normalizeError` tnie `message` do `MAX_ERROR_MESSAGE_LENGTH` (4000 znaków) - klucz siedzący dokładnie na granicy cięcia wyszedłby przecięty na pół, gdyby redakcja czekała na gotowy `NormalizedError` (dopasowanie CAŁEGO sekretu już by go nie złapało). Stąd `redactSecretsDeep(raw, secrets)` PRZED `normalizeError(...)` wszędzie, gdzie wołacz zaczyna od surowego obiektu (`ChatModel.errorFromBody` gałąź JSON, `secureProviderError`/`secureAnthropicError`/`secureGeminiError` w providerach); `redactSecretValues` na WYNIKU `normalizeError` zostaje jako obrona w głąb (idempotentna - sekret już zniknął z tekstu). Redakcja po wartości zna dokładnie ten jeden sekret (klucz z TEGO żądania) i zamienia go na `[REDACTED]`; maska po kształcie/nazwie pola łapie wtedy inne, nieznane jej sekrety w tym, co zostało. `_maskValue` (`core/security/SensitiveDataGuard.ts`) zostawia bez zmian wartość, która JEST dokładnie tokenem `[REDACTED]` (dopasowanie DOKŁADNE po przycięciu białych znaków, nie podciąg), więc maska idąca po redakcji nie zjada go drugi raz - bez tego guarda `"bad key: [REDACTED]"` stałoby się `"bad key: [RED***CTED]"`, bo `key:` samo jest rozpoznawane jako wrażliwe pole. Guard jest świadomie WĄSKI: wartość, która token tylko NIESIE obok czegoś innego (`"[REDACTED] hunter2hunter2"`, `"[REDACTED]hunter2hunter2"` sklejone bez separatora) NIE jest samym tokenem i dostaje zwykłą maskę - inaczej prawdziwy sekret doklejony obok już zredagowanego tokenu przechodziłby jawny na plecach guarda. `OpenAiCompatibleProvider.ts`, `anthropic.ts`, `gemini.ts` (przy `ctx.apiKey`/`event.error`/`payload.error`) i `ChatModel.errorFromBody` (ciało HTTP błędu, obie gałęzie - JSON i nieparsowalny tekst) stosują ten sam łańcuch warstw. `ollama.ts` nie dostaje tej warstwy - `needsApiKey:false` w rejestrze, żaden nagłówek klucza nie idzie w żądaniu, więc `ctx.apiKey` nie niesie tam żadnej wartości do redagowania.

### 5. `SensitiveDataGuard.lastIndex`

`maskSensitiveData()` używa regex globalnego (`/.../g`). Regexy globalne w JS trzymają stan `lastIndex` między wywołaniami - jak nie zresetujesz, drugie wywołanie na tym samym tekście zwróci `null`. Wewnątrz funkcji jest reset, ale jeśli wyciągasz regex gdzie indziej - pamiętaj.

### 6. `Logger` jest blisko-bezszumny gdy `debugMode=false`

Domyślnie tylko `warn`/`error` lecą do konsoli. Jak chcesz zobaczyć `log.debug()` / `log.tool()` / `log.model()` - włącz `pkmAssistant.debugMode` w settings. To nie bug, to by default silent.

`Logger` toleruje także nie-napis przekazany w runtime jako komunikat lub etykieta:
`maskLogText` tworzy tekst z bezpiecznej kopii danych, redaguje obrazy, potem sekrety,
zawsze przed skracaniem. Obiekt zachowuje czytelne pola; cykle, limit głębokości
oraz nieczytelne wartości/gettery/proxy dostają stały znacznik. Konsola i sink nie
otrzymują oryginalnego obiektu. `tool`, `model`, `timing` i `group` używają tej samej
konwersji, a nieprawidłowy czas nie uruchamia konwersji arytmetycznej obiektu.
Wyjątek konsoli lub sinka jest ignorowany. Sygnatury komunikatów pozostają tekstowe:
wołający podaje moduł/zdarzenie, napis i dopiero potem dane.
Testy: `Logger.media.test.ts` (macierz typów, cykle, Error, base64/data-URL, sekrety,
gettery/hooki/proxy i rzeczywisty flush sinka) oraz
`modules/models/providerCollision.test.ts` (produkcyjny logger przy wycięciu obrazu).

### 6a. Sink plikowy Loggera zamyka się przez `log.disposeFileSink()`

`initFileSink()` (z `src/main.ts`) trzyma prywatny `LogFileSink` na `.pkm-assistant/logs/pkm-assistant.log`, a hot-path tylko buforuje i planuje flush (debounce 1000 ms). `disposeFileSink()` (flush + dispose + wyzerowanie, fail-soft) leci **na samym końcu `onunload`** - kroki wyżej jeszcze logują, więc nie przestawiaj go wyżej. To OSOBNY obiekt niż `plugin.traceLog`.

### 6b. Boot NIE PISZE ustawień - provisioning idzie do SUROWEGO worka

`env.settings` to **obserwowane proxy** (`SettingsStore`): każda mutacja planuje zapis CAŁEGO pliku `.pkm-assistant/settings.json` (debounce ~1 s) - a tam mieszkają klucze API. Gdyby `load_settings` kiedykolwiek zdegradował się do defaultów (dysk sieciowy potrafi skłamać o istnieniu pliku), taki bootowy zapis utrwaliłby defaulty i skasował plik usera.

**Reguła:** stan, który nie jest decyzją usera (dosztukowanie pustych kontenerów, migracje w RAM, klucze efemeryczne), zapisuj w `env.settingsStore.raw` - SUROWYM worku z pominięciem proxy. Na dysk trafi przy pierwszym REALNYM zapisie. Wzorce w `load()` i `init_collections`. Domknięci pisarze bootowi: bezwarunkowy `save()` w `load`, migracja `modelLibrary`, provisioning defaultów/kolekcji, `pkmAssistant.security` dla `ApprovalManager` (`src/main.ts`), wyciszenia powiadomień (`pkmAssistant.notices.muted`, `core/runtime/NoticeCenter.ts`) oraz domyślny model embeddingu (`modules/embedding/`).

**Ta sama lekcja dla PLIKÓW: `probeFile` (`core/utils/vaultFs.ts`, eksport z barrela).** `adapter.exists()` odpowiada boolem, więc wołacz MUSI wybrać jedną z dwóch odpowiedzi - a jedno skłamane `false` mogłoby nadpisać `brain.md` / plik sesji / `.state.json` domyślną treścią. `probeFile(adapter, path)` daje `'exists' | 'missing' | 'unknown'` (`false` potwierdzane próbą `read`). Piszemy WYŁĄCZNIE na `'missing'`; `'unknown'` jest fail-closed. Wołaj to na ścieżkach zapisu, nie w pętlach listujących (kosztuje jeden `read`).

⚠️ `PKMNotices.settings` **prowizjonuje w worku, ale zwraca gałąź Z PROXY** - wyciszenie notice'a przez usera (`settings.muted[id] = true`) to prawdziwa decyzja i MA planować zapis. Ta sama zasada dotyczy każdego podobnego gettera: nie kasuj obserwowania, przenieś sam provisioning.

Strażnik: scenariusz harnessa `boot_nie_pisze` (zdrowy `settings.json` przeżywa boot co do bajta, `settingsManager.save_timeout` nie wisi po turze).

### 6c. Sekwencja startu: ZDARZENIA, nie zegary

Ścieżka bootu wygląda tak i ma tak zostać:

```
src/main.ts onload()
  ├─ app.workspace.onLayoutReady(initialize)   ← initialize czeka na env: wait_for({loaded:true}), poll 100 ms
  ├─ PluginRuntime.create()
  │     └─ setTimeout(…, env_start_wait_time = 0)   ← debounce jednej tury, nie okno czekania
  │           └─ PluginRuntime.load()
  │                 ├─ gałąź mobile-defer (bez zmian)
  │                 ├─ await wait_for_layout_ready()      ← ZDARZENIE workspace.onLayoutReady
  │                 ├─ register_status_bar()
  │                 ├─ fs.load_files() + settings.json + init_collections()   ← cały realny I/O
  │                 ├─ await ready_to_load_collections()  ← JUŻ TYLKO wait_for_obsidian_sync()
  │                 ├─ await load_collections()
  │                 └─ state = 'loaded'
  └─ await read_ui_language() → setLocale() → register_commands() + register_ribbon_icons()
        ↑ JEDYNY `await` w `onload()` - odczyt jednego pola z `.pkm-assistant/settings.json`.
          Komendy i wstążka NIE MOGĄ zależeć od bootu env (pad `PluginRuntime.load()` = zero
          komend u usera), ale język musi być znany przed `addCommand` - Obsidian zapamiętuje
          nazwę w chwili rejestracji. `initialize()` woła `setLocale()` powtórnie, już z pełnych
          ustawień.
```

⚠️ **Komendy „otwórz widok" (`itemViews`) też idą przez `registerCommands()`** - nie przez
`registerItemViews()`. Same TYPY widoków muszą być zarejestrowane wcześniej (Obsidian odtwarza
zapisane zakładki przy `onLayoutReady`, a odczyt języka to `await`), ale ich NAZWY powstają
dopiero po `setLocale()`. Stąd rozbicie w `modules/ui-components/PluginItemView.ts`:
`register(plugin)` = sam typ widoku, `registerOpenCommand(plugin)` = komenda palety;
`PluginBase.registerCommands()` przelatuje `this.itemViews` i woła to drugie. Do 2.2.5 komenda
szła razem z typem - czyli PRZED `setLocale()` - więc paleta miała nazwy widoków po angielsku
niezależnie od ustawienia języka.

Start jest lekki: żadnego stałego opóźnienia startowego, żadnego ślepego snu przed ładowaniem danych - każdy krok czeka na konkretne zdarzenie (layout ready, sync Obsidiana jeśli jest aktywny), nie na zegar.

⚠️ **Gotcha:** jeśli ktoś kiedyś doda kolekcję z `process_load_queue`, która potrzebuje gotowego indeksu Obsidiana - **ta kolekcja ma zadbać o własną gotowość** (np. `metadataCache.on('resolved')`), a nie przywracać tu zegar. Start jest sprawdzany behawioralnie (`core/layoutReady.test.ts`, `core/waitForLoaded.test.ts`), nie regexem po źródle.

`PluginRuntime.whenLoaded()` (wołacz drugiej strony - `initialize()` na starcie ORAZ zakładka Ustawień przy KAŻDYM otwarciu) sprawdza stan NATYCHMIAST, a jak nie jest gotowy - rozwiązuje się na zdarzenie `'loaded'` (emitowane przez `boot()` zaraz po `state = 'loaded'`), z siatką 250 ms jako czystą asekuracją (re-oceniana na każdym ticku - łapie też env powstały PO wywołaniu i podmianę instancji przy `reload()`). Logika mieszka w czystym `core/waitForLoaded.ts` (testowalne bez mocka `obsidian`), `whenLoaded()` jest cienką otoczką.

⚠️ **`'unloading'` (emitowane przez `dispose()`) nie tylko kasuje siatkę - PORZUCA oczekujący `whenLoaded` na zawsze: zwrócona promise już się NIE rozwiąże**, nawet jeśli env później zostanie załadowany ponownie. Celowo: po demontażu (`restart_plugin`) nie ma na co dalej czekać - kontynuacja byłaby zombie-`initialize()` na cudzym, kolejnym środowisku. Wołacz, który naprawdę potrzebuje gotowego env po restarcie, ma wywołać `whenLoaded()` PONOWNIE.

### 7. Autonomia per-agent

`Agent.default_autonomy` (`null` = użyj globalnego `settings.pkmAssistant.defaultAutonomy`) jest punktem startowym nowej rozmowy. `chat_model._getDefaultAutonomy(agent)` czyta `agent?.default_autonomy || settings.pkmAssistant.defaultAutonomy || DEFAULT_AUTONOMY`. Autonomia to polityka CZATU (czy pytać), nie uprawnienie - per-czat override w locie działa dalej (patrz `modules/chat`).

### 8. Jedyny escape hatch chronionych ścieżek to `agent.admin_access === true`

`AccessGuard` i `PermissionSystem` przepuszczają wtedy No-Go, protected files, `.pkm-assistant`, folder konfiguracji Obsidiana (`Vault#configDir`) i `.trash`, ale wyłącznie wewnątrz vaulta. `sanitizePath` nadal odrzuca ścieżki absolutne, UNC i traversal. Admin nie włącza narzędzi i nie zmienia autonomii.

Pod-agent z niepustym zakresem (`scopeFolders`) NIGDY nie jest traktowany jak admin w żadnej z bramek: `PermissionSystem.checkPermission` egzekwuje wtedy `isProtectedPath` (m.in. `memory/sessions/`) i `No-Go`, `AccessGuard` kieruje ścieżki `.pkm-assistant/**` przez `_checkPkmPath` i blokuje `No-Go`, a `invocationHasAdminAccess` w `modules/tools` zwraca `false` (więc walidatory `read`/`write`/`delete`/`list`/`search`/`create_folder`/`check_syntax`/`add_text_to_image` blokują `.pkm-assistant/**` i ukryte ścieżki tak jak dla zwykłego agenta, poza przepisami `skills/` do odczytu). `komunikator/` jest dla narzędzi plikowych niedostępny (poczta idzie wyłącznie przez `kom_*`), `admin_access` nie zwalnia z bariery `scope.folders`, a odczyt pamięci rodzica przez `read`/`list`/`search` z `scope: 'memory'` nadal działa przez `AgentMemory`.

Zwykły agent (bez `admin_access`) nie zapisuje wewnętrznych obszarów pluginu zwykłym `write`. Przez bramkę uprawnień (`AccessGuard._checkPkmPath` i współdzieloną definicję `AccessGuard.isAllowedPkmWritePath`) wolno mu zapisać wyłącznie własny katalog `.pkm-assistant/agents/<agent>/**` oraz współdzielone `.pkm-assistant/artifacts/**` (artefakty, `todo`, w tym akceptacja szkiców artefaktów w `subagent_changes`). Konfiguracja (`.pkm-assistant/config.yaml`, `settings.json`), `sub-agents/`, `skills/`, cudze katalogi agentów, `memory/sessions/` i `komunikator/` są do zapisu odmawiane. Odczyt ma osobne wyjątki: własny katalog (w tym pamięć rodzica przez `scope=memory`), współdzielone obszary wewnętrznymi narzędziami (artefakty) oraz przepisy `skills/` jawnym wyjątkiem walidatora `read`. Osobne walidatory narzędzi mogą dodatkowo ograniczać dostęp (`write`/`delete`/`read` na ścieżkach vaultowych do `.pkm-assistant` poza `skills/` nadal blokuje `validateVaultPath`, także dla pod-agenta z zakresem pod adminem).

**Zasięg agenta ma jedną odpowiedź:** `AccessGuard.seesWholeVault(agent)` (`admin_access` albo `guidance_mode`). Pyta o nią strażnik, profil i zgody w czacie.

**Workspace v2:** `guidance_mode:true` = cały zwykły vault; `guidance_mode:false` + puste `focusFolders` = zero zwykłego vaulta. Jednorazowa migracja zachowująca zachowanie starych agentów żyje w `modules/agents/accessPolicy.js`.

**Światła approvalu:** `classifyToolRisk()` jest publiczne przez `core/index.js`. GREEN = odczyt/myślenie/pytanie; YELLOW = kontrolowane lub odwracalne akcje z toggle; RED = nadpisanie/kasowanie/wysyłka/zewnętrzny serwer, obowiązkowe w `edge`. Nieznane narzędzie = RED.

**`create_folder` wymaga poziomu write.** AccessGuard wylicza poziom z `ACTION_PERMISSIONS` (wewnętrzna mapa `PermissionSystem.ts`).

**`sub_agent` używa akcji `delegate` w `ACTION_PERMISSIONS` i wspólnego przełącznika zgody `delegate`.** Ryzyko zależy od `action`: `task` i `message` są YELLOW, a `stop`, `close` i `list` GREEN. `MCPClient` przekazuje akcję jako `operationMode` i trzyma treść oraz `sub_id` w `approvalContext`, przy pustym `targetPath` i `approvalTarget: JSON.stringify([action, sub_id])` (więc reguła trwała nie przenosi się między różnymi akcjami ani do `delegate`). Kontynuacja wątku (`action: 'task'`) jest dozwolona wyłącznie dla prowadzącego bez `subRunContext` lub zleceniodawcy w drzewie delegacji, który dany wątek utworzył (`thread.parentId`).

Pełna swoboda to przecięcie trzech osi: narzędzie włączone + `admin_access` + autonomia `yolo`. Żadna z nich sama nie zastępuje pozostałych.

### 9. Scope sub-agenta tnie też WYNIKI, nie tylko dostęp

`AccessGuard.filterResults(agent, results, pathExtractor, opts)` ma parametr `opts.scopeFolders`. Bez niego sub ze `scope.folders` nie otworzy pliku spoza swojego kąta, ale `search`/`list` i tak oddawałyby mu ścieżki i excerpty z całego obszaru rodzica - istnienie pliku i jego fragment mogłyby wyciec, nawet gdy sam plik jest nieotwieralny.

- Wspólny predykat `AccessGuard._isInSubScope(path, scopeFolders)` obsługuje oba wejścia: pojedyncze `checkAccess` i hurtowe `filterResults`. Zakres roboczy nie obejmuje `.pkm-assistant/**`: tam działa osobna bramka `_checkPkmPath`, dopuszczająca odczyt własnego katalogu (w tym pamięci rodzica) i współdzielonych obszarów; wyjątkiem jest `komunikator/`, którego scoped sub nie otwiera plikowo ani nie widzi w wynikach `search`/`list`. `admin_access` NIE zwalnia z tych ograniczeń.
- Wołacz: `MCPClient.executeToolCall` (post-filtr `list`/`search`, scope=vault).
- Brak / pusta lista `scopeFolders` = zachowanie identyczne jak dla agenta bez zawężenia.

### 10. Przecięcie zakresów suba i whitelisty dziecka delegacji

`AccessGuard.intersectScopeFolders(caller, child)` zbija powtórzone i wszystkie końcowe ukośniki oraz zachowuje węższy wpis wyłącznie przy wykazanym zawieraniu (`_matchesEntry` oraz tokenowe porównanie globów `globSubsumes` włącznie z `**` i `*`). Wynik nigdy nie może dopuszczać ścieżki spoza zakresu któregokolwiek wejścia, a poprawny, węższy zakres nie jest odrzucany. `null` oznacza brak ograniczenia, niepusta lista bezpieczne przecięcie, a `[]` zakresy rozłączne albo takie, których zawierania nie dało się wykazać - wołacz odmawia fail-closed. Niepusta tablica wejściowa, z której po normalizacji nie zostaje żaden wpis (np. `['/']`, `['///']`, `['   ']`), zamyka dostęp wynikiem `[]` zamiast otwierać go jako brak zakresu. Reguła obowiązuje także przy dalszej delegacji.

### 11. `web.read` jako osobna akcja od `web.search`

`ACTION_PERMISSIONS` ma `web.read` obok `web.search`, a `APPROVAL_DEFAULTS` - klucz `web_read: true` (domyślnie PYTAJ). `_getApprovalToggleKey('web_read')` oddaje `'web_read'`, nie `'web_search'`. Powód: `web_read` to jedyne narzędzie, które wyprowadza na sieć adres WYBRANY PRZEZ MODEL - dzielenie przełącznika z wyszukiwarką znaczyłoby, że jedno odklikanie "Wyszukiwanie w internecie" zdejmuje pytanie z obu. Typ uprawnienia zostaje wspólny (`WEB_SEARCH`), bo `checkPermission` o niego nie bramkuje (o dostępności narzędzia decyduje `disabled_tools`). Reguły "Zawsze zezwalaj" zapadają osobno per akcja, więc zgoda na `web.search::…` nie otwiera `web.read`.

### 12. `SettingsStore.scheduleSave` łapie pad zapisu

⚠️ Callback debounce'u woła `save()` przez `void … .catch(log.error)`. `save()` jest ASYNC, a timer nie ma komu oddać odrzucenia: pad zapisu (dysk sieciowy, pełny dysk, plik zajęty) wychodziłby jako unhandled rejection, którego nikt się nie dowie. **Nie wołaj tu `save()` gołym wywołaniem** - to druga, cicha droga tej samej klasy błędu co gołe handlery Ustawień. Testy: `core/utils/SettingsManager.test.ts`.

---

## Testy

- `core/security/SensitiveDataGuard.test.js` - wykrywanie/maskowanie API keys (OpenAI/Anthropic/Google/etc.), w tym zaescapowany JSON, dwie warstwy zaescapowania, `Bearer <token bez znanego kształtu>`, idempotencja maski
- `core/security/ApprovalManager.test.js` - reguła per narzędzie external, cel `*` od wołacza nie daje wieloznacznika (`vault.delete`, `agent.message`, gwiazdka wewnątrz celu), reguła zastana `akcja::*` działa jak dotąd ale ostrzega przy wczytaniu, ekran reguł ją kasuje, reguła dla konkretnego celu bez zmian; tryb w kluczu (`patch` nie zatwierdza `append`/`prepend`/`replace`/`create`, `todo(create)` nie zatwierdza `finish`), `parseApprovalRule` (w tym cel JSON), `canApprovalRuleMatch` dla martwych i aktywnych starych kluczy oraz usuwanie po pełnym zapisanym kluczu
- `core/security/SessionWriteConsent.test.js` - `grant`+`has` per plik i per sesja, izolacja między ścieżkami i między sesjami, `clearSession` kasuje TYLKO jedną sesję, pusty klucz sesji/ścieżka = `grant` zwraca `false` i nie zapisuje nic, `clear()` kasuje wszystko
- `core/security/keySanitizer.test.js` - `sanitizePath` (`../`, `%2e%2e`, null byte, zero-width unicode, UNC, `*` odrzucone, `?`/`[`/`%` nadal legalne, ścieżki absolutne, idempotencja do punktu stałego z testem własnościowym na wielu wygenerowanych ciągach z deterministycznego LCG) i `isProtectedPath` (`.pkm-assistant/settings.json`, `settings.last-good.json`, kopie, logi, `.env`, `data.json`)
- `core/security/path_canonical.test.js` - równoważność zapisu ścieżki + pełny łańcuch wołacz→bramka→zlew (`MCPClient` + `WriteTool` + `PermissionSystem`, bez mocka `obsidian`)
- `core/security/path_canonical_image.test.js` - kanonizacja dla akcji `image.*` i to, że `AccessGuard` prostuje cel sam z siebie
- `core/security/non_vault_targets.test.js` - cele nie-vaultowe (`web.*`, `agent.message`, `delegate`) omijają whitelistę folderów i zakres suba, a whitelista NADAL tnie prawdziwe ścieżki; brak flagi `targetIsVaultPath` = pełna ocena ścieżkowa (fail-closed)
- `core/security/nogo_case.test.js` - No-Go i `SYSTEM_NO_GO` łapią mimo innej wielkości liter (`checkPermission` + `checkAccess` + `filterResults`), wpisy z ustawień zwijają się do jednego, a whitelista i zakres suba NADAL rozróżniają wielkość liter

Odpalane przez `npm test` (AVA pattern `core/security/*.test.js` w `package.json`).

Rdzeń `core/` (pattern `core/*.test.js`): strażnik startu czyta zarówno źródło `PluginRuntime.ts` regexami (bo plik importuje `obsidian` i nie wstaje w AVA), jak i testuje naprawdę `waitForLayoutReady` z `layoutReady.js` (brak workspace / callback synchroniczny / callback z opóźnieniem).

Utils (pattern `core/utils/*.test.js`): `errorUtils.test.js` (null/string/`error.code`/zagnieżdżony `error.error.type`/`http_status`/JSON.stringify; pola-sekrety poza `message`, limit długości, cykle, `details` bez zmian) · `errorUtils.redactSecretValues.test.js` (redakcja po wartości - `message`/`details` zagnieżdżone, próg 8 znaków, warianty `encodeURIComponent`/`Bearer`, pusta lista sekretów = bez zmian, `redactSecretsDeep` na dowolnej wartości i ochrona przed cyklem) · `Logger.test.js` (maska na każdym poziomie - zaescapowany JSON w polu `message`, `cause`/`response` błędu, `debug`/`info`/`warn` do sinku, zwykły log nietknięty) · `vaultFs.test.js` (kolejność mkdir rodziców, istniejące = zero mkdir, brak metod adaptera = no-op, pusta ścieżka, normalizacja backslashy) · `workPromptResolver.test.js` · `TokenTracker.test.js`.

---

## Kluczowe decyzje

- **`core/index.js` barrel zamiast deep imports** - konsystentne z regułą "jedyne drzwi" dla modułów. ESLint `no-restricted-imports` wymusza "poza core importuj tylko z `core/index.js`" (wyjątki: `i18n/index.js`, `utils/Logger.js`, oraz composition root `src/main.js` na cztery obsidianowe pliki).
- **Test pliki razem z kodem** (`core/security/keySanitizer.test.js` obok `keySanitizer.js`) - nie w `__tests__/` ani `test/`.

---

## Dla Claude Code

Otwieraj `core/` jako kontekst gdy pracujesz nad:
- Entry pointem pluginu (`PluginBase`, `runtime/PluginRuntime`)
- Security (AccessGuard, permissions, approval flow)
- Utils używanymi wszędzie (logger, yaml, hash, slugify, tokens, i18n)

NIE otwieraj gdy pracujesz nad konkretnym modułem - wtedy otwórz `modules/<nazwa>/`. Core jest cicho w tle, jego publiczne API siedzi w `index.js` i to wystarczy zobaczyć.

`PkmAssistantSettings.model_context_limits` przechowuje opcjonalne limity okna wejściowego
według dokładnego identyfikatora dostawcy i modelu; ich interpretacja i fallback należą do
`modules/models/contextBudget.ts` (publiczny resolver przez barrel models).

## 2.4.5 P3 - jednorazowa zgoda na rozmowę rodzica

`ApprovalManager.requestApproval` rozpoznaje wewnętrzną akcję `delegate.share_conversation`.
Ta akcja zawsze pyta handler, pomija zastane reguły „zawsze” i odrzuca wynik `always`.
Zwraca tylko approve/deny/redirect, bez zgody sesyjnej i bez zapisu reguły. Autonomia
nie uczestniczy w tej bramce (wołacz nie używa `PermissionSystem.requiresApproval`).
`ApprovalAction.signal` anuluje oczekiwanie i przez lokalny sygnał zamyka modal.
Brak/awaria handlera daje `deny/handler_unavailable`; Stop lub `dispose()` daje
`deny/cancelled`, również przy późnym approve. `src/main.ts.onunload` woła `dispose()`.
Historia RAM nie zawiera podglądu ani snapshotu; nowe komunikaty mają warianty PL/EN.
Pozostałe akcje zachowują dotychczasowe reguły i wyniki. Testy: `ApprovalManager.oneTime.test.ts`
oraz istniejący `ApprovalManager.test.ts`.

## 2.4.5 P5 - teksty kontekstu delegacji

Klucze i18n `chat.parent_conversation.*` opisują pending/included/truncated/omitted,
źródło, zakres i szacunek w UI. `mcp.delegate.param.context_mode` oraz opisy delegate
PL/EN publikują wybór kontekstu po ukończeniu UI P5. Zgody i wykonanie bez zmian.


## 2.4.7 P4 — komunikaty przeglądu kopii

PL/EN mają równoległe klucze `mcp.subagent_changes.*` (opis, parametry, odmowy,
konflikt, rewizja, seal/recovery), `subagent.draft.*`, `chat.subdraft.*` i nowe
warianty `modal.diff.*`. Klucze paska są przygotowane dla integracji P5;
P4 nie zmienia istniejących tekstów, modeli uprawnień ani inicjalizacji runtime.


P5 2.4.7 dodaje PL/EN dla liczników, sekcji, zaległych kopii, błędów recovery
i instrukcji subagent_changes w powiadomieniu. Główne API core pozostaje bez zmian.


### 2.4.7 — prywatna przestrzeń kopii

`isPrivateDraftPath` kanonizuje ścieżkę i rozpoznaje namespace
`.pkm-assistant/subagent-drafts/` niezależnie od wielkości liter. PermissionSystem
oraz AccessGuard odmawiają przed wyjątkiem admin_access. Narzędzia treści, ich
listingi i skany pamięci używają tego samego helpera; runtime review ma własne I/O.
Test behawioralny publicznego MCP: `modules/tools/AdminVaultTools.test.ts` (F4).

The optional `pkmAssistant.obsidianAppEnabled` and experimental `pkmAssistant.obsidianAppRenderCheck` settings default off and accept only literal `true` on load. Both require a plugin reload; render checking also requires navigation to be enabled. The settings UI hides the experimental switch when navigation is off. Permission actions `app.state` and `app.open` are read-level, with `app.open` checked against its vault target.

## Mobile M1 P1

Platforma pozostaje rozpoznawana w composition root przez Obsidian `Platform`.
Kontrakt `PluginApi.openChatView` dopuszcza Promise, ponieważ widok trzeba najpierw
zainicjalizować, a potem odsłonić. I18n PL/EN zawiera odmowy zapisu subagentów,
stdio i zrzutu ekranu na telefonie oraz komunikat błędu otwierania czatu. Desktopowe
odmowy magazynu i zrzutu zachowują dotychczasowe teksty. Testy zachowania są w
`src/main.mobile.test.ts`, `modules/tools/runnerDrafts.test.ts`,
`ExternalMcpManager.test.ts` i `ObsidianAppTool.test.ts` w module tools.

## Mobile M1 P2 - ustawienie modeli urządzenia

`PkmAssistantSettings.useDeviceModels?: boolean` ma fabryczny default false w
`config/defaultSettings.ts`. `settingsArmor` akceptuje wyłącznie boolean true;
brak, null, liczba i string oznaczają false. Walidacja działa w RAM po wczytaniu
primary/last-good, bez migracji i bez zapisu do głównego settings.json. Kopie
zachowują oryginalne bajty. Testy nowych wariantów: `runtime/settingsArmor.test.ts`.
I18n PL/EN dodaje przełącznik, opis, etykietę faktycznego modelu i podpowiedź błędu.

## Mobile M1 P3 - diagnostyka w Informacjach

`SettingsPluginLike` w `SettingsContent.ts` dopuszcza `diagnosticBuildMarker` i
`runDeviceDiagnostics` wstrzykiwane przez composition root. Informacje pokazują
znacznik obok wersji i przycisk komendy; core nie importuje modułu diagnostics.
I18n PL/EN obejmuje komendę, zgodę, wyniki, kopiowanie i komunikaty błędów.

R1 diagnostyki dodaje w obu słownikach `diagnostics.invalid_stream`: odpowiedź
HTTP 200 bez zdarzenia modelu jest błędem z czytelnym szczegółem. Sam transport
HTTP pozostaje bez zmian.

D1 diagnostyki dodaje parzyste teksty PL/EN dla klas/kodów błędów, zastępczego
identyfikatora i stałych objaśnień połączenia (status HTTP/rodzaj). Komunikaty
zewnętrzne nie są już interpolowane w raport. Kontrakt zamkniętego słownika jest
w `modules/diagnostics/CLAUDE.md`; transport i logowanie zwykłego czatu bez zmian.

D2 dodaje `diagnostics.provider_error_other`: stałe `inny` / `other` dla typu
błędu spoza jawnego słownika diagnostics. Brak typu nadal nie dodaje etykiety;
reguły transportu i normalizacji błędów w core pozostają bez zmian.

M3 U11 dodaje `diagnostics.startup_explanation` w PL/EN: stałe objaśnienie,
że layoutWaitMs obejmuje oczekiwanie na Obsidiana, a dalsze fazy sam plugin.

M3 U1 dodaje `chat.send` i `chat.stop` w PL/EN jako dostępne nazwy przycisków czatu
na obu platformach. Test rzeczywistego renderu: `modules/chat/chat/chat_ui.mobile.test.ts`.

`chat.session_menu` w PL/EN to dostępna nazwa przycisku menu rozmowy. Test renderu obu języków:
`modules/chat/chat/sessionActions.flow.test.ts`.

M3 U19 dodaje `chat.trigger_popup.phone_hint` i `phone_filter` w PL/EN dla
nagłówka popupu `/` bez podpowiedzi klawiszy. Czat wybiera je tylko na telefonie;
desktop/tablet zachowują stare napisy. Test renderu: `modules/chat/chat/TriggerPopup.phone.test.ts`.

## Mobile M2 D5 - lokalna kopia brain.md

`VAULT_GITIGNORE_ENTRIES` zawiera w kolejności `.pkm-assistant/settings.json`,
`.pkm-assistant/settings.last-good.json`, `.pkm-assistant/backups/`,
`.pkm-assistant/logs/`, `.pkm-assistant/agents/*/memory/brain.md.bak`
oraz (od F2b) `.pkm-assistant/subagent-drafts/`.
Wzorzec kopii brain obejmuje jeden katalog agenta i dokładną nazwę kopii indeksu.
Start używa istniejącego `PluginBase.ensureGitignoreEntries`: dopisuje brakujące
wiersze sekwencyjnie przez adapter, zachowuje starą treść, nie tworzy `.gitignore`
przy jego braku. Ponowny start nie pisze niczego. Reguła nie usuwa pliku już
śledzonego z indeksu gita - to zadanie właściciela vaulta; plugin nie wykonuje gita.
`.pkm-assistant/diagnostics/` celowo nie jest ignorowane: raporty mają unikalne nazwy,
a synchronizacja pozwala odebrać raport telefonu na innym urządzeniu.
Testy: `PluginBase.test.ts` (bajty i operacje adaptera z append i bez niego) oraz
`security/keySanitizer.test.ts` (pełna lista i dopasowanie przez prawdziwy `git check-ignore -v`
w izolowanym katalogu tymczasowym; Git wymagany wyłącznie przez test).

M2 D6 dodaje PL/EN dla sekcji śladów konfliktu pamięci, limitów i niepełnego wyniku.
D6b przywraca zgodę wyłącznie na test połączenia, a o lokalnym przeglądzie
informuje osobnym akapitem `diagnostics.memory_notice`;
reguły prywatności i zgody należą do `modules/diagnostics/CLAUDE.md`.


## Mobile M4 F2 - lokalny namespace kopii

`VAULT_GITIGNORE_ENTRIES` dopisuje `.pkm-assistant/subagent-drafts/` na obu
platformach, ponieważ namespace wymaga jednego aktywnego właściciela i nie może
być współdzielonym magazynem urządzeń. Zachowane są wcześniejsze wpisy, bajty
użytkownika, idempotencja i brak tworzenia nieistniejącego `.gitignore`.
Już śledzone kopie i synchronizatory inne niż git wymagają wyłączenia przez
właściciela vaulta; plugin nie zmienia ich konfiguracji ani indeksu gita.
Testy listy i rzeczywistego `git check-ignore` rozszerzono w keySanitizer.test.ts;
PluginBase.test.ts obejmuje append/fallback, a main.mobile.test.ts pełny start
obu platform. I18n odmowy mobile mówi teraz o niedostępności magazynu na tym
urządzeniu, zamiast o niewdrożonej funkcji; oba języki sprawdza runnerDrafts.test.ts.

M4 F2e dodaje PL/EN sekcji diagnostyki magazynu kopii. Nazwa istniejącej komendy
`diagnostics.run` jest współdzielona w słowniku z nową odmową mobile, żeby wskazanie
komendy nie rozjechało się z paletą. Tekst odmowy desktopowej pozostaje bez zmian.

M4 F2f dobiera objaśnienie magazynu z dostępności i etapu ostatniej próby startu;
PL/EN mają osobny stały tekst dla niespójnego lub niepełnego wyniku. Teksty odmów
z F2e i istniejąca nazwa komendy pozostają bez zmian.

M4 F2m dodaje PL/EN `subagent.draft.proposal_note`: wynik writera w kopii
informuje o propozycji do decyzji agenta zlecającego i zakazie samodzielnego
zatwierdzania przez suba. Tekst trafia przez MCP do modelu po udanym zapisie;
kontrakt i testy zachowania są w `modules/tools/CLAUDE.md`.

`core/contextBlock.ts` (eksport przez barrel: `buildContextBlock`, `extractLastContextSnapshots`, `fenceContextPayload`, `formatContextNow`, `sanitizeContextInline`) zastępuje dawne `core/messageTime.ts`. Renderuje zamrożony blok `<context>`/`<kontekst>` przez `tm()` przy utworzeniu wiadomości: zawsze `Now`/`Teraz` (strefa czasowa tylko po zmianie), opcjonalna ścieżka i ogrodzona treść otwartej notatki, nieprzeczytana poczta oraz ogrodzony aktywny artefakt; ścieżki i nazwy nadawców czyści jednoliniowo, a w treściach neutralizuje znaczniki `<context>`/`<kontekst>` i `<vault_content>`. `sanitizeContextInline` zamienia tylko `<` i `>` na encje; ampersand zostaje bajt w bajt, więc `R&D/Q&A.md` jest prawdziwą ścieżką (do ochrony znacznika nie potrzeba `&amp;`). Porównanie „notatka lub artefakt już dołączone” zestawia surowe teksty bez maskowania, dzięki czemu zmiana samego hasła trafia do modelu (po wczytaniu rozmowy notatka z sekretem dołącza się raz ponownie; notatka bez sekretu nie). Nie jest to metadana pochodzenia bezpieczeństwa. PL/EN opisują także klucz wyszukiwania Jina, status wspólnych kluczy mediów i skrót do sekcji Połączenie z AI.

`check_syntax` jest włączone i używa akcji `vault.read` z ryzykiem GREEN, kanonizacją i No-Go jak przy odczycie. Opis `obsidian_app` domyślnie obejmuje `state` i `open`; opis `render_check`, w tym znaczenie `counts_match` i ograniczenia maskowania, jest dołączany po jawnym włączeniu.

`SettingsContent.ts` ukrywa przełącznik render_check klasą `is-hidden`, aktualizowaną przy zmianie nawigacji; reguła `.pkm-render-check-setting.is-hidden` w `src/styles.css` przebija bazowe `display: flex` Obsidiana.

`move` klasyfikowane jest jako RED; MCP osobno sprawdza źródło jako delete/read i cel jako write.

### Poprawki odbioru narzędzi vaulta i dostawców

Logger używa wspólnej imageRedaction przed maskowaniem sekretów i skracaniem; obejmuje obiekty mediów, JSON tekstowy i data-URL na konsoli oraz w LogFileSink. view_image ma GREEN jak read, move RED jak write/delete (katalog ryzyka przypina oba).

## Przekierowania HTTP (audyt 2026-12, K4-01)

`FetchStreamTransport` i `FetchHttpClient` nie podążają za przekierowaniami dla żądań pod adres inny niż ten komputer (`core/http/redirectGuard.ts`): żądanie idzie z `redirect: 'manual'`, a każde `301`/`302`/`303`/`307`/`308` z `Location` oraz każda odpowiedź `opaqueredirect` kończy się błędem transportu z tekstem `http.redirect_blocked` (PL/EN), bez drugiego żądania. Powód: w Electronie i mobilnym WebView cel przekierowania jest dla kodu niewidoczny, a klucz API może być w nagłówku, w query albo w ciele, więc nie da się bezpiecznie przepuszczać "dobrych" przekierowań. Żądania pod `localhost`, `*.localhost`, `127.0.0.0/8` i `[::1]` (lokalne Ollama, LM Studio) mają niezmieniony kształt wywołania `fetch`. Zmiana zachowania: własny host dostawcy za pośrednikiem przekierowującym (np. `http` na `https`) daje błąd, dopóki użytkownik nie wpisze adresu docelowego.

Ograniczenie, świadomie otwarte: żądania przez `requestUrl` Obsidiana (`ObsidianHttpClient`, a także bezpośrednie wywołania w `modules/web`, `modules/multimodal`, `modules/onboarding`) same podążają za przekierowaniami i API Obsidiana nie daje nad tym kontroli; transport HTTP zewnętrznych serwerów MCP (`modules/tools/ExternalMcpManager.ts`) używa `fetch` z nagłówkami użytkownika bez tej blokady. Testy: `core/http/redirectSecurity.test.ts`.

### 2.5.1 - MasterPasswordModal bez `:has` w CSS telefonu

`onOpen` po utworzeniu przycisków dodaje `pkm-master-password` na `.modal-content`,
`pkm-master-password-host` na `.modal` i `pkm-phone-dialog-container` na `.modal-container`;
`onClose` zdejmuje je razem z czyszczeniem treści. Reguły: `src/styles.css` (M3 U4/U7).

## Dokumenty okien (`utils/hostDocument.ts`)

Obsidian ma okna wyskakujące (popout), każde z własnym `document`; reguła katalogu `obsidianmd/prefer-active-doc` zabrania gołego globalnego `document` (to zawsze okno główne). Kod pluginu woła więc trzy helpery z barrela `core`:

- `docOf(node)` - dokument, w którym leży węzeł (nasłuchy na dokumencie, nakładki w `body`, `hasFocus`). Liczysz go RAZ i trzymasz do sprzątania (`TriggerPopup._docMouseDoc`, `AttachmentManager.dragDoc`, `ChatView.handleGlobalKeydownDoc`): nasłuch dodany na jednym dokumencie zdejmujesz z tego samego. Atrapy DOM w testach (Proxy harnessu zwraca funkcję zamiast `ownerDocument`) schodzą do `activeDoc()`.
- `activeDoc()` - `activeDocument`, a bez niego (Node, testy) dokument okna głównego; dla elementów odłączonych.
- `mainWindowDoc()` - dokument okna głównego albo `null` bez okna; dla stanu, który plugin świadomie trzyma tylko tam: zmienne i klasy na `body` (kolor usera, skin) oraz arkusze `adoptedStyleSheets`. Osobne okna dostają ich kopię z `modules/crystal-soul/popoutSheets.ts`.

## Podmiana całego pliku (`utils/replaceFile.ts`, 2.6)

`adapter.write` i `adapter.process` Obsidiana to `fs.writeFile`: plik najpierw ma 0 bajtów, potem dostaje treść. Proces zabity
między tymi krokami zostawia pustkę. `adapter.rename` odmawia, gdy cel istnieje (komputer i telefon), a `adapter.append`
pisze za końcem i niczego nie czyści. Sprawdzone w kodzie Obsidiana 1.15.1.

- **`replaceFile(adapter, ścieżka, treść)`** to jedyna droga dla plików wtyczki przepisywanych w całości. Na dysku jest zawsze cała
  stara albo cała nowa treść. Kolejne zapisy tej samej ścieżki idą po kolei. Tylko pliki w folderze z kropką: zapis omija
  indeks Obsidiana, więc notatek użytkownika tędy nie pisz.
- **Komputer:** pełna treść w `.pkm-assistant/pending-writes/`, `fsync`, systemowe `rename` na cel. Dowiązanie i uprawnienia zostają.
  Gdy inny program trzyma plik (Windows), kilka krótkich prób, a potem droga telefonu.
- **Cudza zmiana w trakcie zapisu.** Kto trzyma plik na komputerze, ten często właśnie wstawia nowszą wersję. Przed każdą próbą
  porównujemy `mtime` i rozmiar celu ze stanem z początku zapisu, a różnica rzuca `FileChangedError`: nic nie nadpisano.
  Wołacz, który liczy treść z pliku, owija CAŁY odczyt i zapis w `rereadOnChange(run)`: najwyżej trzy próby, inne błędy lecą
  od razu, zagnieżdżenie nie mnoży prób. `run` musi czytać plik od nowa (albo szukać wolnej nazwy), bo powtórka samego zapisu
  nadpisałaby cudzą zmianę. Kto zapisuje cały dokument z ręki użytkownika (`write` w trybie `replace`, formularz), ten nie
  powtarza, tylko oddaje błąd; jego tekst mówi o zmianie pliku, a nie o dysku. Ustawienia dokładają cudze zmiany do swoich
  (`saveSettingsFile`, `mergeExternalChanges`), bez sejfu. Telefon czeka krócej i tego nie sprawdza.
- **Ustawienia na dwóch urządzeniach mogą się nadpisać.** Plik czytamy raz, przy starcie, a zwykły zapis wstawia cały stan z pamięci
  tego urządzenia. Nie scalaj całego pliku bez dowodu, z której wersji powstał cudzy: brak klucza albo zakazanego folderu w starszym
  pliku wyglądałby jak celowe usunięcie. Jedyny wyjątek to dokładanie modeli (`modules/models/chatgpt/sharedLibrary.ts`).
- **Usuwaj przez `removeFile(adapter, ścieżka)`**, a kosz przez jego trzeci argument. Zapis nie stoi już w kolejce adaptera, więc
  `adapter.remove` potrafi wejść przed podmianę, a ta odtwarza plik. `removeFile` czeka w tej samej kolejce i kasuje też dziennik.
- **Telefon:** dziennik z pełną treścią, zwykły zapis celu, skasowanie dziennika. Przerwany zapis kończy przy starcie
  `finishPendingWrites`: tylko wtedy, gdy cel jest pusty albo jest początkiem treści z dziennika. Telefon nie ma `fsync`, więc
  po zaniku zasilania gwarancji nie ma.
- **Dziennik bywa jedyną pełną kopią**, więc nosi zwykłą nazwę `pkm-<urządzenie>-<ścieżka>-<numer>.json`. Nazwa z początkiem
  `~syncthing~` nie dotarłaby na inne urządzenia, ale Syncthing kasuje takie pliki po dobie także tam, gdzie powstały. Skutek:
  po przerwanym zapisie jeden ukryty plik dociera na inne urządzenia. One go pomijają, a gdy właściciel wstanie, skończy zapis
  i go skasuje, zniknie też u nich. Nie niesie nic nowego: to treść pliku, który i tak się synchronizuje. Git go pomija.
- **Dziennik znika dopiero, gdy cel jest potwierdzony** jako cały albo nieobecny, albo gdy sam dziennik dał się przeczytać i jest
  ucięty. Błąd odczytu zostawia go do następnego startu. Każdy udany zapis kasuje dzienniki swojej ścieżki, także na komputerze:
  start wziąłby stary za nowszą treść. Do tego czasu nowsza treść też leży w dzienniku, z wyższym numerem, a liczy się najwyższy
  cały numer.
- **Treść, której nie wolno wpisać, zostaje obok** jako `backups/unfinished-<czas>-<ścieżka>-<nazwa>.bak`: plik zmienił się po
  przerwanym zapisie, zniknął albo ktoś go skrócił później niż 10 minut po dzienniku, a także gdy następny zapis powstał
  z uciętego pliku. Najwyżej 20 kopii i 90 dni, sprząta start. Ustawień nie odkładamy.
- **Ustawienia nie mają dziennika**, bo niosą klucze. Rolę dziennika gra `settings.last-good.json`: ta kopia i tak powstaje przy
  każdym starcie z tą samą treścią, jest chroniona i pomijana przez git. Zapis idzie najpierw do niej, potem do `settings.json`.
  Pozostałe kopie ustawień i pliki spoza `.pkm-assistant/` (`.obsidian/`, pisze tam tylko agent administratora) na tej drodze
  idą zwykłym zapisem: nie wiemy, co niosą.
- **Plik podmiany na komputerze** (`~syncthing~pkm-*.tmp`) zachowuje nazwę, której Syncthing nie wysyła: cel jest wtedy cały.
  Start sprząta tylko starsze niż 10 minut, bo na wspólnym dysku drugi komputer może właśnie kończyć podmianę.
- Folder jest na liście chronionych.
- Drogę wybiera `installFileReplacement` w `src/main.ts`, a `finishPendingWrites` biegnie przed pierwszym odczytem ustawień.
  Adapter bez tej instalacji (testy, harness) pisze zwyczajnie.

Używają jej: pliki rozmów, `.state.json`, `brain.md` z kopią, notatki (także ręczna edycja w profilu) i podsumowania pamięci,
dzienniki pamięci, lista zadań agenta, plik YAML agenta, skille, sub-agenci, ich szablony, mapy vaulta, kopia folderu agenta
(archiwum i zmiana nazwy), poczta agentów, `write` na ukrytych plikach oraz
ustawienia. Testy: `utils/replaceFile.test.ts` (zabicie w każdym kroku, na prawdziwym dysku)
i `modules/memory/interruptedWrites.test.ts`.

## Transporty dla serwerów bez CORS (2.7)

Oba spełniają kontrakt `StreamTransport` i dziś używa ich tylko konto ChatGPT (`config/chatGptAccount.ts`).

- `NodeStreamTransport` dostaje moduł `https` w konstruktorze (na telefonie go nie ma, testy podają `http`). Nie idzie za żadnym
  przekierowaniem, także pod adresem lokalnym. Node nie zna proxy ani certyfikatów systemu, więc błąd sprzed połączenia (DNS, odmowa,
  certyfikat, uzgodnienie TLS, 20 s samego łączenia) rozpoznaje `failedBeforeSending(error)`: tylko wtedy wolno powtórzyć żądanie inną
  drogą. `failedOnCertificate(error)` wyróżnia certyfikat, bo ta porażka nie minie sama. Gniazdo z puli
  (`keepAlive`) jest już połączone, więc jego zerwanie się nie liczy.
- `BufferedStreamTransport` oddaje całe ciało z `HttpClient` jedną porcją i ma `buffered: true`. `requestUrl` nie daje się przerwać, więc
  Stop odrzuca obietnicę od razu, a żądanie dobiega w tle i jego ciało przepada. Nowy strażnik ciszy musi pytać o `buffered`
  w chwili, gdy ma zadziałać, bo konto na komputerze potrafi przejść na tę drogę w trakcie żądania.

`SensitiveDataGuard` maskuje też JWT (`eyJ...`), bo taki kształt mają tokeny konta. Testy: `http/accountTransports.test.ts`.

## Napisy modelu na ekranie (`i18n/screenText.ts`, 2.8)

`screenText(text)`, `screenExactText(text)` i `screenLines(text)` (eksport z `core/index.js`) rozpoznają całe angielskie komunikaty z `en.ts` z zamkniętej listy 15 rodzin (`mcp.`, `security.`, `perm.`, `komunikator.`, `communicator.`, `websearch.`, `agentLoop.`, `subagent.`, `chat.subagent_notification.`, `chat.subagent_question.`, `chat.subdraft.`, `chat.substrip.`, `chat.streaming.`, `artifact.`, `chat.artifact.`, bez opisów narzędzi `mcp.*.desc` i `mcp.*.param.*`) i odtwarzają je w bieżącym języku interfejsu (`screenExactText` tłumaczy wyłącznie dokładne dopasowanie całego napisu do wzorca bez parametrów, więc nie rusza surowych błędów modelu). Pomijane są wzorce o stałej części krótszej niż 6 znaków; przy wielu dopasowaniach wygrywa najdłuższa stała część, a remis ze sprzecznymi tłumaczeniami zostawia tekst bez zmian. Wartości parametrów wchodzą dosłownie (bez interpretacji `$&` ani ponownego rozwijania `{{...}}`), a rozpoznawalne wartości zagnieżdżone tłumaczą się do 2 poziomów w głąb. Indeks z `en.ts` buduje się raz przy pierwszym użyciu dla języka innego niż angielski (bez odbudowy przy zmianie locale), dopasowanie jest liniowe bez cofania, a napisy dłuższe niż 4000 znaków wracają od razu bez zmian; dla angielskiego interfejsu obie funkcje są no-opem i nigdy nie rzucają. Testy: `core/i18n/screenText.test.ts`.

## Język komunikatów

`AccessGuard` i `PermissionSystem` zwracają powód odmowy w języku instrukcji. Pole `allowed` steruje dostępem, a tekst powodu można wyświetlić przez `screenText()`.
