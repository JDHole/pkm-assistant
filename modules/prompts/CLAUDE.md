# modules/prompts/

`PromptBuilder` składa prompt systemowy agenta. Tekst fabryczny dla modelu pochodzi z
`tm()`, etykiety inspektora z `t()`. Układ sekcji:

1. Rdzeń `core` z nazwą agenta i regułą odpowiedzi. Język `pl` albo `en` z profilu wygrywa z regułą domyślną.
2. Instrukcje pamięci, delegacji, planów, skilli i poczty. Bramki to odpowiednio
   `memory_save`, `delegate`, `artifact_create`, co najmniej jeden skill oraz jednocześnie
   `kom_send` i `kom_list`. Brak listy narzędzi oznacza podgląd wszystkich instrukcji.
   Wybór suba po opisie jest dopisywany przy niepustej ekipie, a odpowiedzi na pytania
   suba są opisane przy dostępnym `sub_agent`.
3. Wstawki `behavior_inject` aktywnych pomocników, persona, reguły użytkownika.
4. Obszar roboczy i środowisko telefonu/tabletu. Obszar zawsze zawiera opis
   dostępu, rozwinięte grupy folderów i opisy z mapy vaulta. Pusta whitelista oznacza
   brak dostępu do folderów zgodnie z `AccessGuard`. Dawny tekst
   `environment` jest dziś regułą użytkownika.
5. Dane, w kolejności `skills`, `artifacts` (przy `artifact_create`), `team` (przy `delegate`),
   `mail_agents` (przy `kom_send`),
   `memory`, `previous_conversation`. Każdy blok używa `fenceUntrusted`, który escapuje
   wewnętrzne znaczniki. Nazwy i opisy, dane pamięci i przekazanie pozostają w języku źródła.

Prompt zależy od konfiguracji, dostępnych narzędzi, urządzenia i danych zapisanych
przez agenta. Data, otwarta notatka, ping skrzynki i wybrany aktywny artefakt należą
do bloku wiadomości. Wykonanie skilla od markera `@@skill:` nadal dokłada pełny przepis
w czacie. `buildActiveArtifactBlock` jest publicznym formatowaniem bloku artefaktu dla czatu.

## Zapisane wyłączenia

| Klucz zapisany | Sekcja dzisiaj |
| --- | --- |
| `delegate_guide` | `delegation` (alias w `LEGACY_SECTION_NAMES`, wspólny z ekranami) |
| `artifacts` | `artifacts` (indeks) |
| `memory` | `memory` (dane) i przekazanie z poprzedniej rozmowy |
| `previous_conversation` | `previous_conversation` |
| `personality` | `personality` |
| `mobile_environment` | `mobile_environment` (opis urządzenia) |
| `delegate_behavior_*` | ta sama wstawka pomocnika |

Pozostałe dawne klucze są ignorowane. Rdzeń i obszar roboczy są obowiązkowe.
`LEGACY_SECTION_NAMES`, `sectionAliases`, `findDisabledSectionKey` i
`isSectionDisabled` (eksport z barrela) to jedna mapa dawnych nazw: silnik
(`PromptBuilder.toggleSection`) i ekrany (`profile_prompt.ts`) traktują stary
klucz jak dzisiejszą sekcję, a przełączanie sekcji czyści też jej stare nazwy.
Przełącznik `mem_proactive = false` usuwa z fabrycznej sekcji pamięci instrukcje
zapisu z inicjatywy agenta, w tym aktualizowanie istniejących wpisów. Nagłówek
„Na teraz” lub „Right now” pochodzi z języka indeksu pamięci, z językiem interfejsu
jako wartością dla nowego indeksu.

## Reguły użytkownika i odcisk fabryki

`collectUserRules(agentOverrides, globalDefaults, options)` zwraca bloki
`{source, key, text}`. Najpierw globalne `promptDefaults.user_rules`, dalej dawne
nadpisania sekcji i teksty drzewa, w tym `custom_*`. Tekst pod ID, którego 2.7 już nie renderowała, zostaje nieczynny.
Nadpisanie agenta ma pierwszeństwo, a `false` usuwa tekst reguły. Powiązania
ze skillami i narzędziami odtwarzają bramki dawnych tekstów. Własny
`mobile_environment` jest dodawany na telefonie i tablecie.

Dawny tekst nie ożywa, gdy w 2.7.1 nie trafiłby do promptu: `options.disabledSections`
(efektywne złączenie globalnych `disabledPromptSections` i agentowych
`disabledSections`, przekazane z `Agent`/`AgentManager`) ukrywa teksty z wyłączonej
sekcji (`rules`, `environment`, `mobile_environment`, `delegate_guide`, całe
`decision_tree` z `custom_*`, a `permissions` ukrywa `agent_rules` z profilu).
`delegate_guide` dodatkowo wymaga samej ekipy (`hasTeam`, tak jak w 2.7.1, niezależnie
od obecności narzędzia `delegate`), a 8 dawnych „rozszerzonych” ID z `LEGACY_DT_RULE_META`
ma `extended: true` i wchodzi tylko przy `context.extendedPromptRules === true`
(czytane z `pkmAssistant.extendedPromptRules` w `AgentManager._buildBaseContext`;
to jedyne miejsce, które dziś czyta to pole). `prompt_rules_ui.ts` podaje silnikowi
prawdziwe `hasTeam` i `extendedPromptRules`, dzięki czemu nieczynny tekst pokazuje
ludzki powód bez pytania „Zostaw moje”.

Przy składaniu reguł użytkownika `fillSectionNames` podstawia nazwy z rejestru
artefaktów w języku zachowanego szablonu planu. Gdy plan nie rozstrzyga języka,
obowiązuje język interfejsu. Nieznane placeholdery przechodzą bez zmian.
`collectUserRules` zachowuje placeholdery w zwracanych blokach, aby można było je edytować.
Silnik czyta istniejące pola bez zapisywania lub migrowania plików ustawień i YAML-i.

`factoryPromptFingerprint(key, factoryText?)` daje stały odcisk angielskiej wersji
fabrycznej. Dawne klucze sekcji wskazują rdzeń, rozpoznane reguły narzędziowe
wskazują odpowiednią nową sekcję. Wołacz podaje `factoryText` dla promptów roboczych.
Ekran Ustawienia → Prompt i profilu agenta zapisuje zaakceptowany odcisk w
`promptDefaults.factoryPromptFingerprints` (globalnie) albo
`prompt_overrides.factoryPromptFingerprints` (per agent); brak wpisu oznacza zmianę.
