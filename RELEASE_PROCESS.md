# Release process

> Ten plik opisuje, co skrypty i workflow repo robią dziś - sprawdzone czytaniem `release.mjs`, `utils/releaseNotes.ts`, `esbuild.js` i [`.github/workflows/release.yml`](.github/workflows/release.yml) na HEAD, nie z pamięci.
>
> Wydanie publikuje GitHub Actions, nie lokalna maszyna. `release.mjs` (`npm run release`) jest skryptem PRZYGOTOWANIA: sprawdza spójność wersji, gotuje notatki, robi lokalny rebuild kontrolny. Publikację (build na czystym Linuksie, atestacja provenance, `gh release create` z DOKŁADNIE trzema plikami) robi workflow "Release" po pushu taga.

## Zasada: wersja i tag idą z plików, nigdy ze sztywnego zapisu

Źródło prawdy to `package.json` (`version`), `manifest.json` (`version` + `minAppVersion`), `package-lock.json` (`version`) i `versions.json` (mapa wersja→minAppVersion). `release.mjs` twardo sprawdza `package.json.version === manifest.json.version` i przerywa (`exit 1`) na niezgodności - nie ma żadnego automatu, który to za ciebie naprawi.

**Tag release'u = `manifest.json.version`, znak w znak, BEZ litery `v`.** To wymóg katalogu społeczności Obsidiana: katalog szuka release'u o tagu równym wersji z manifestu i dopiero z niego bierze `main.js`, `manifest.json` i `styles.css`.

## Wymagania maszyny releasującej

Do `npm run release` (Krok 5, samo PRZYGOTOWANIE) wystarczy Node w wersji z `engines.node` w `package.json`. Skrypt nie łączy się z siecią, nie potrzebuje żadnego tokena ani binarki `curl` - publikacja (build, atestacja, wydanie na GitHubie) dzieje się osobno, w chmurze, na maszynie GitHuba, po pushu taga (Krok 6-7).

Na maszynie releasującej przydaje się jeszcze `gh` CLI (GitHub CLI) - nie do wydania samego w sobie, tylko do wygodnej weryfikacji PO fakcie (Krok 7): `gh run watch`, `gh release view`, `gh attestation verify`. Bez `gh` też się obejdzie - wszystko widać w przeglądarce, na zakładce Actions i na stronie wydania.

---

## Krok 1 - branch od main

```bash
git checkout main
git pull origin main
git checkout -b release/<wersja>
```

Gałąź wydania jest krótka: zbiera tylko bump wersji, przypięcie harnessu i notatki. `main` nie dostaje numeru przyszłej wersji na początku pracy - bump trafia tuż przed tagiem.

## Krok 2 - bump wersji

- `package.json` → pole `version` (to jest właściwe źródło prawdy - czyta je i `esbuild.js`, i `release.mjs`).
- `package-lock.json` → pole `version` w dwóch miejscach (root + `packages[""]`).
- `versions.json` → dopisz nowy wpis `"<wersja>": "<minAppVersion>"`, gdzie `<minAppVersion>` to aktualna wartość `manifest.json.minAppVersion`.
- `manifest.json` → pole `version` podbij ręcznie razem z `package.json`. `npm run build` i tak nadpisuje je wartością z `package.json` (stemplowanie manifestu w `esbuild.js` - dzieje się przy KAŻDYM buildzie), ale build jest OSTATNIĄ bramką kroku 3, a `npm test` pierwszą: strażnik w `build_kontrakt.test.ts` (`package.json.version === manifest.json.version`) obleje testy, jeśli manifest czeka na stempel z builda (tak było przy 2.2.7).
- `releases/<wersja>.md` → napisz notatkę wydania JUŻ TERAZ (kształt: Krok 5.3). Ten sam plik testów wymaga notatki dla każdego wpisu w `versions.json`, więc bez niej `npm test` z kroku 3 też jest czerwony.

⚠️ **Pułapka:** ten auto-zapis `manifest.json` przez `npm run build` zostawia zmianę w working tree. Zanim zrobisz commit release prep, sprawdź `git status` - `manifest.json` MUSI wejść do tego samego commita, inaczej `release.mjs` odbije się o guard niezgodności wersji.

Commituj bump (i przebudowany `manifest.json`) na branchu roboczym.

## Krok 2b - przypnij harness

Workflow wydania bierze harness z commita zapisanego w `.github/harness-sha` (jedna linia, pełny 40-znakowy SHA), nie z ruchomego `main` repo harnessu. Dzięki temu ten sam tag zawsze przechodzi te same scenariusze, a podsumowanie biegu "Release" mówi, które. Zwykłe CI (`ci.yml`) zostaje na `main` harnessu.

Wpisz tam SHA harnessu, na którym przeszły bramki z Kroku 3 (klon obok, zsynchronizowany z GitHubem - commit musi być wypchnięty, bo Actions pobiera go z GitHuba):

```bash
git -C ../pkm-assistant-harness rev-parse HEAD > .github/harness-sha
```

## Krok 3 - bramki, wszystkie zielone

```bash
npm run audit
npm test
npm run typecheck
npm run lint
npm run lint:obsidian
npm run lint:css
npm run build
npm run build:determinism
```

Co pilnują bramki dodane po przeglądzie katalogu 2.5.0 ("Review: Caution"):

- `npm run audit` - `npm audit --audit-level=info`: zero podatności na każdym poziomie, w całym lockfile (także zależności deweloperskie). Przegląd katalogu wytyka każde advisory. Kolejność naprawy: odświeżenie w zakresach (`npm update <paczka>`), podbicie paczki nadrzędnej, a dopiero na końcu `overrides` z wpisem w sekcji "Zależności i overrides" niżej.
- `npm run lint:obsidian` - reguły z `eslint.obsidian.config.js` na zakresie skanera katalogu: całe repo (pliki śledzone + nieśledzone nieignorowane) bez listy wykluczeń skanera z FAQ katalogu, próg zero błędów i zero ostrzeżeń. Zakres trzyma `.github/scripts/lint-obsidian.mjs` (globalne `ignores` configu są tam zastępowane listą skanera), reguły i ich poziomy zostają w `eslint.obsidian.config.js`.
- `npm run lint:css` - stylelint (`stylelint.config.mjs`) na wszystkich `*.css` repo: zakaz `:has` oraz cechy CSS nie w pełni wspierane przez Chromium 138 (Obsidian 1.9.12 = Electron 37.3.1 = Chromium 138; źródła w nagłówku configu). Częściowe wsparcie też jest błędem, bo przegląd tak liczy (np. `column-gap` w flex/grid jako `multicolumn`).
- `npm run build:determinism` - `.github/scripts/build-determinism.mjs`: dwie czyste kopie źródeł (z `.git` i bez, różne ścieżki, inny czas i strefa czasowa, obcy `.env`), w każdej `npm ci` + `npm run build`, porównanie sha256 `main.js`, `manifest.json`, `styles.css` między kopiami oraz z `dist/` checkoutu (to je publikuje wydanie; wymaga wcześniejszego `npm run build`, bez `dist/` lokalnie porównanie jest pominięte z komunikatem, a w CI `--wymagaj-dist` robi z tego błąd). Różnica = czerwono. Lokalnie kopie lądują w `TMPDIR` (domyślnie katalog tymczasowy systemu), sprzątane po sukcesie.

Plus bramka harnessu - żyje w osobnym repo (https://github.com/JDHole/pkm-assistant-harness), bo walidator katalogu lintuje CAŁE repo pluginu, a narzędzie testowe nie jest jego częścią. Sklonuj je obok katalogu pluginu, raz zainstaluj zależności (`npm install`) i puść:

```bash
cd ../pkm-assistant-harness
npm run selftest
npm run scenarios
```

`lint:obsidian` i `lint:css` nie mają żadnego wyjątku ani porównania z baseline - mają wyjść zielone (`exit 0`), tak jak reszta. Czerwone cokolwiek → STOP, napraw, dopiero potem dalej.

### Powtarzalny build

Katalog Obsidiana buduje wtyczkę sam ze źródeł (czysty klon, `npm ci`, pierwszy istniejący skrypt z `build` / `build:plugin` / `compile`) i porównuje wynik z assetem wydania. Dlatego `npm run build` nie może zależeć od godziny, `.git`, ścieżki repo ani `.env`:

- znacznik builda (`__PKM_BUILD__`, w diagnostyce `plugin.build` i w Ustawieniach obok wersji) w buildzie wydania to 12 znaków hex sha256 treści bundla (`utils/buildManifest.ts#stampContentMarker`), nie SHA gita i czas; tylko `npm run dev` (watch) ma SHA, czas i dopisek `watch`;
- osadzane pliki tekstowe mają końce linii LF niezależnie od checkoutu (`esbuild.js`);
- wersje narzędzi builda trzyma `package-lock.json` (`npm ci`, nigdy `npm install` w CI).

> Jeśli masz `DESTINATION_VAULTS` ustawione w swoim `.env` (auto-deploy pluginu do vaulta po buildzie, patrz `esbuild.js`), `npm run build` w tym kroku (i drugi raz wewnątrz `release.mjs` w kroku 5) wdroży bieżący build do tych vaultów jak przy zwykłej pracy deweloperskiej - to nie jest coś specjalnego dla release'u, ale warto wiedzieć, że się dzieje. Deploy wymaga też `DESTINATION_CONFIG_DIR` (nazwa folderu konfiguracji Obsidiana w tych vaultach) - bez niej build wypisuje jedno ostrzeżenie i pomija deploy, sam build przechodzi.

## Krok 3b - kandydat wydania i smoke

Kandydat to konkretny commit gałęzi `release/<wersja>` po zielonych bramkach - zapisz jego SHA. Kandydat musi już zawierać wygenerowany `releases/latest_release.md`: ten plik jest wbudowywany w bundle (widok "Co nowego", `modules/shell/ReleaseNotesView.ts`), więc build bez niego nie byłby tym, co dostaną użytkownicy. Dlatego przed buildem kandydata odpal `npm run release` (Krok 5) NA GAŁĘZI wydania i zacommituj oba pliki notatek; po merge do `main` Krok 5 odtwarza je bajt w bajt i `git diff releases/` jest pusty. Zbudowany z kandydata `dist/` instaluje się w vaulcie testowym (przez `DESTINATION_VAULTS` albo ręcznie trzy pliki do folderu pluginu). Smoke na kandydacie, zanim cokolwiek dostanie tag:

- aktualizacja z poprzedniej wersji zachowuje dane: agenci, pamięć, ustawienia i sesje są na miejscu;
- plugin startuje bez błędu, a zmienione w tym wydaniu ścieżki przechodzą ręcznie w Obsidianie.

Poprawka po smoke to nowy commit na tej samej gałęzi i ponowne bramki - kandydatem staje się nowy SHA. Między kandydatem a tagiem `main` nie może się ruszyć: scalenie gałęzi wydania ma wnieść dokładnie przetestowane drzewo. Jeśli na `main` w tym czasie coś weszło, przenieś gałąź wydania na aktualny `main` i zrób nowego kandydata.

## Krok 3c - podgląd przeglądu katalogu na gałęzi wydania

Zanim cokolwiek dostanie tag, gałąź wydania (wypchniętą na GitHuba) sprawdza ten sam automatyczny przegląd, który katalog robi po wydaniu:

1. Zaloguj się na <https://community.obsidian.md> i otwórz stronę zarządzania wpisem PKM Assistant.
2. Kliknij **Review branch**.
3. Wpisz nazwę gałęzi wydania (`release/<wersja>`).
4. Kliknij **Run preview scan** i poczekaj na wynik.

Wymóg: wynik bez ostrzeżeń i bez błędów (żadnego "Review: Caution"). Każda uwaga to STOP: poprawka na gałęzi wydania, ponowne bramki z Kroku 3 i ponowny podgląd. Bramki lokalne odwzorowują znane reguły przeglądu, ale nie zastępują tego kroku: przegląd ma własną konfigurację i może dostać nowe reguły.

> Nazwy przycisków opisują panel katalogu z grudnia 2026; publiczna dokumentacja Obsidiana ich nie opisuje. Jeśli panel się zmienił, popraw ten krok.

## Krok 4 - merge do main

```bash
git push origin release/<wersja>
git checkout main
git merge --no-ff release/<wersja>
git push origin main
```

## Krok 5 - `npm run release` (na czystym `main`) - TYLKO przygotowanie

Co skrypt (`release.mjs`, helpery w `utils/releaseNotes.ts`, `utils/releasePrep.ts`) robi krok po kroku - i tylko tyle, ŻADNEGO kontaktu z GitHubem:

1. **Walidacja wersji.** Czyta `version` z `package.json` i `manifest.json` - różnica = `exit 1`. Skrypt SAM niczego nie bumpuje, to musiało się stać w kroku 2.
2. **Potwierdzenie wersji - wciśnij ENTER.** Skrypt pyta na konsoli `Confirm release version (X.Y.Z): `. **Enter bierze GOŁĄ wartość z `package.json`, BEZ prefiksu `v` - i to jest zachowanie POPRAWNE.** To, co wpiszesz (albo zatwierdzisz Enterem), leci do nazwy pliku notatek `releases/<wersja>.md` i - dopiero w Kroku 6, ręcznie - do `git tag`.

   ⚠️ **Katalog społeczności Obsidiana wymaga, żeby tag release'u był DOKŁADNIE równy `manifest.json.version` - bez litery `v`.** Katalog pobiera `main.js`, `manifest.json` i `styles.css` z release'u o tagu równym wersji z manifestu; tag `v2.2.0` przy `"version": "2.2.0"` = plugin nie do zainstalowania z katalogu. Workflow `release.yml` sprawdza to jeszcze raz po pushu taga i obala bramkę na niezgodności, zanim cokolwiek zbuduje.

3. **Notatki wydania.** Jeśli `releases/<wersja>.md` już istnieje, bierze go 1:1. Jeśli nie - łączy najnowszy istniejący numerowany plik z `releases/` (jeśli jest) z opisem, o który zapyta na konsoli, i zapisuje wynik do `releases/<wersja>.md`. Ten plik jest też bramką w CI: `release.yml` sprawdza `releases/<tag>.md` po pushu taga i przerywa workflow (`exit 1`), jeśli go nie ma - zrób ten krok PRZED tagiem, nie po.
   **Kształt notatki (zasada właściciela, 2026-09-17, obowiązuje od wydania po 2.2.6):** notatka ZACZYNA SIĘ od wytłumaczenia po ludzku - co się działo i co się już nie dzieje - zrozumiałego dla osoby nietechnicznej (bez nazw plików, pól, formatów i żargonu). Dokładna specyfikacja techniczna może iść NIŻEJ, pod tym wstępem, nigdy zamiast niego. Notatka bez ludzkiego wstępu nie jest gotowa do taga.
4. **`releases/latest_release.md`.** Generuje sformatowaną wersję not (nagłówek + zwinięte starsze patch'e) pod widok w samym pluginie (`ReleaseNotesView` - ekran "co nowego" po starcie).
5. **Rebuild kontrolny.** Odpala build jeszcze raz - `node esbuild.js` wprost przez bieżącego Node'a (to samo, co `npm run build`) - świeży lokalny `dist/` dokładnie pod potwierdzoną wersję. Błąd builda przerywa skrypt PRZED commitem i tagiem - to jedyny cel tego kroku dzisiaj, bo `dist/` z tego przebiegu nigdy nie trafia na wydanie (asset builduje osobno, na czystym Linuksie, workflow z kroku 6).

Na końcu skrypt wypisuje na konsoli krótką listę dalszych kroków: commit notatek na gałęzi wydania (kandydat, Krok 3b), a na `main` sprawdzenie pustego `git diff releases/`, `git tag`, push i gdzie patrzeć (Kroki 6-7).

## Krok 6 - tag i push (ręcznie, na `main`; notatki są już zacommitowane na gałęzi wydania)

`release.mjs` NIE tworzy taga i NIE dotyka GitHuba - to w całości ręczne. Notatki są zwykle zacommitowane już na gałęzi wydania (Krok 3b), więc po Kroku 5 `git diff releases/` jest pusty i commit notatek odpada. Sprawdzaj `git diff`, nie `git status`: przy `core.autocrlf=true` (Windows) skrypt zapisuje notatki z końcami linii LF, checkout trzymał je z CRLF, więc `git status` pokazuje plik jako zmieniony mimo identycznej treści (tak było przy 2.3.2). Gdy `git diff` pokazuje zmianę treści, kandydat nie był tym, co idzie pod tag - wróć do Kroku 3b z nowym SHA zamiast commitować na `main`. Przy pustym `git diff` przywróć plik (`git checkout -- releases/`) i:

```bash
git diff --stat releases/
git tag <wersja>
git push origin main && git push origin <wersja>
```

`<wersja>` to gołe semver **BEZ litery `v`** (np. `2.2.0`) - patrz Krok 5.2. Push taga jest momentem, który uruchamia publikację: `.github/workflows/release.yml` reaguje na wzorzec tagów `[0-9]+.[0-9]+.[0-9]+` (bez `v`) i od tego momentu wszystko dzieje się w Actions, nie na lokalnej maszynie.

**Wypchniętego taga nie przesuwamy, a opublikowanego wydania nie podmieniamy.** Regułę trzyma jeden skrypt, `.github/scripts/release-state.mjs` (testy: `release_state.test.ts`), wołany na starcie workflow (zanim ruszą bramki) i tuż przed publikacją. Porównanie sum sha256 z buildem (`--porownaj dist`) działa dopiero przed publikacją i po niej, bo na starcie `dist/` jeszcze nie istnieje:

- opublikowane wydanie z kompletem `main.js`, `manifest.json`, `styles.css` (dodatkowe pliki nie zmieniają oceny) - odmowa: użytkownicy i katalog mogli je pobrać, a atestacja opisuje dokładnie te bajty; poprawka idzie w kolejnym numerze patch;
- wymagany plik wgrany do połowy, pusty albo z innego buildu (suma sha256 inna niż w `dist/` tego biegu) - odmowa; nic nie jest nadpisywane, taki plik usuwa człowiek na stronie wydania i uruchamia bieg ponownie;
- przerwana publikacja (brakuje części plików, obecne są całe i z tego buildu) - ponowny bieg dogrywa tylko brakujące, pod id tego wydania;
- błąd odczytu stanu z GitHuba inny niż "nie ma takiego wydania" - odmowa, bo bez znajomości stanu niczego nie publikujemy.

Wydań roboczych (draft) skrypt nie widzi i ich nie dotyka - GitHub zwraca po tagu tylko wydania opublikowane. Po publikacji ten sam skrypt (`--po-publikacji --porownaj dist`) sprawdza, że opublikowane wydanie ma komplet trzech plików identycznych z tym buildem, czyli z tym, co opisuje atestacja; inaczej bieg jest czerwony.

## Krok 7 - zweryfikuj wydanie

1. **Zakładka Actions → workflow "Release".** Bieg startuje w kilka sekund po pushu taga. Robi PONOWNIE wszystkie bramki z Kroku 3 (na czystym `checkout`, nie na working tree), potem build, potem atestację, potem wydanie. Czerwony krok = wydanie NIE powstało (albo powstało bez atestacji) - czytaj log kroku, który obleciał.
2. **Atestacja provenance.** Krok `actions/attest-build-provenance` podpisuje `dist/main.js`, `dist/manifest.json`, `dist/styles.css` - widoczne jako "Attestations" na stronie wydania. Zweryfikuj z linii poleceń (wymaga `gh` CLI i pobranego assetu):
   ```bash
   gh attestation verify dist/main.js --repo JDHole/pkm-assistant
   ```
3. **Strona wydania.** Tag jest **BEZ prefiksu `v`, znak w znak równy `manifest.json.version`** (czyli `2.2.0`, nie `v2.2.0`), `body` to treść `releases/<wersja>.md`, a assety to **DOKŁADNIE trzy pliki**: `main.js`, `manifest.json`, `styles.css`. Żadnego zipa, żadnego `THIRD-PARTY-LICENSES.md` - katalog społeczności pobiera właśnie te trzy pliki osobno i wytyka wszystko ponadto.
4. **Harness biegu.** Podsumowanie biegu "Release" ma linię `Harness: JDHole/pkm-assistant-harness@<sha>` - to ma być SHA z `.github/harness-sha` (Krok 2b).
5. **Katalog widzi nową wersję.** Katalog liczy pobrania osobno dla każdej wersji w `community-plugin-stats.json` repo `obsidianmd/obsidian-releases`. Gdy pod `pkm-assistant` pojawi się klucz nowej wersji, katalog ją wykrył i użytkownicy dostają aktualizację:
   ```bash
   curl -s https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugin-stats.json | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d)['pkm-assistant']))"
   ```
   Plik odświeża się raz na dobę (commit "Update plugin stats" ok. 00:25 UTC), więc klucz nowej wersji pojawia się najpóźniej następnego dnia; pole `updated` pokazuje czas publikacji ostatniej wykrytej wersji. Brak klucza zaraz po publikacji nie jest jeszcze błędem, brak po dwóch dobach już tak.
6. **Przegląd katalogu po wydaniu.** Na stronie zarządzania wpisem w <https://community.obsidian.md> wynik automatycznego przeglądu nowej wersji ma być bez uwag. Jeśli skan nowej wersji nie ruszył sam, kliknij tam **Request review**.

## Zależności i overrides

`package.json` nie ma komentarzy, więc powód każdego wpisu w `overrides` i każdego przypięcia wersji jest tutaj. Wpis bez powodu albo powód, który przestał być prawdą (np. rodzic wydał wersję z poprawką), to sygnał do usunięcia wpisu i ponownego `npm run audit`.

| Wpis | Powód |
| --- | --- |
| `overrides.ajv: 8.20.0` (+ `ajv: 6.15.0` pod `eslint` i `@eslint/eslintrc`) | Wpisy sprzed 2.5.1, bez zmian w tym wydaniu. |
| `overrides["@microsoft/eslint-plugin-sdl"]["eslint-plugin-n"]: ^17.24.0` | `eslint-plugin-obsidianmd` 0.6.0 (najnowsza) zależy od `@microsoft/eslint-plugin-sdl` 1.1.0 (najnowsza), a ta przypina dokładnie `eslint-plugin-n` 17.10.3, które ciągnie `minimatch` z advisory GHSA dla 7.0.0-11.0.7. 17.24.0 ma te same reguły w linii 17 i bezpieczny `minimatch`. Tylko lint, nic z tego nie trafia do `main.js`. |
| `overrides["@mapbox/node-pre-gyp"].tar: ^8.1.9` | `ava` 8 -> `@vercel/nft` 1.x -> `@mapbox/node-pre-gyp` 2.0.3 (najnowsza) wymaga `tar` ^7, a wszystkie 7.x mają advisory (m.in. ucieczka symlinków przy rozpakowaniu, poprawione w 8.x). `tar` jest tam używany tylko przy pobieraniu natywnych binariów, a `@vercel/nft` tylko w trybie watch AVA. 8.x ma wejście CommonJS, więc `require('tar')` działa. |
| `devDependencies.obsidian: 1.14.4` (dokładnie, zamiast `latest`) | Typy Obsidiana do 1.13.1 ciągną `moment` 2.29.4 z advisory; 1.14.4 ma `moment` 2.31.0. 1.16.0 zmienia `FileManager.trashFile` na `Promise<boolean>` i `npm run typecheck` pada w `src/main.ts` (typ `ArtifactStoreApp`). Podbicie do 1.16+ razem z poprawką tego typu. `latest` w `package.json` zmieniało typy przy każdym świeżym `npm install`. |
| `devDependencies.ava: ^8.6.0` (było ^6) | `ava` 6.4.1 (ostatnia 6.x) wymaga `@vercel/nft` ^0.29.4, a ta `glob` 10 z advisory; `ava` 8 bierze `@vercel/nft` 1.x z `glob` 14. Konfiguracja `ava.extensions` w `package.json` jest od 8.x tablicą (`["js", "ts"]`). |

### `eslint-plugin-obsidianmd` 0.4.1 -> 0.6.0: co zmienił `recommended`

Porównanie reguł z `configs.recommended` obu wersji (zbiór reguł i poziomów ze wszystkich bloków, 212 -> 217 reguł):

- nowe: `obsidianmd/no-await-chainable` (error), `obsidianmd/no-misused-promises` (error, zastępuje regułę typescript-eslint o tej nazwie), `obsidianmd/commands/check-callback-uses-checking` (warn), wyłączone `@typescript-eslint/no-generated-empty-object-type`, `no-unsafe-class-instance-assignment`, `no-unsafe-enum-assignment`;
- usunięta: `no-prototype-bultins` (literówka w 0.4.1, reguła i tak była `off`);
- zmieniony poziom: `obsidianmd/prefer-active-doc` off -> warn (61 ostrzeżeń w kodzie 2.5.0), `obsidianmd/ui/sentence-case` warn -> off w `recommended` (nasz `eslint.obsidian.config.js` włącza ją sam), `no-irregular-whitespace` error także w `package.json` (0.4.1 wyłączała ją tam), `@typescript-eslint/no-require-imports` wyłączona w bloku reguł wtyczki, bo `require()` sprawdza teraz `obsidianmd/no-nodejs-modules` (nasz `eslint.obsidian.config.js` i tak ustawia ją na warn dla `**/*.ts`);
- zmieniony zakres (od 0.5.1): reguły runtime Obsidiana (m.in. `no-nodejs-modules`, `rule-custom-message` z `no-console`, `prefer-active-doc`) nie obejmują plików testów i narzędzi: `**/test-support/**`, `**/test-helpers/**`, `**/*.test.*`, `**/scripts/**`, `**/esbuild.*`, `**/*.config.*` i podobnych.

Znana rozbieżność ze skanerem katalogu (stan 2026-12-17): przegląd 2.5.0 zgłosił `node:fs`/`node:crypto` w `modules/tools/test-support/vaultDraftFixture.ts`, czego 0.6.0 już nie zgłasza (wyjątek `test-support` z 0.5.1), oraz `no-unnecessary-type-assertion` w `modules/sub-agents/test-support/questionTestClock.ts:16`, które widać dopiero z TypeScriptem 5.6+ (`strictBuiltinIteratorReturn`; repo ma 5.4.5, a 5.9 łamie dziś `npm run typecheck`). Skaner działa więc na innej wersji wtyczki i nowszym TypeScripcie niż `npm run lint:obsidian`; podgląd "Review branch" z Kroku 3c pozostaje obowiązkowy.

Przy 2.7.0 (2026-12-24) podgląd zgłosił `no-nodejs-modules` dla `Platform.isMobile ? null : () => ({ https: require('https') … })`, które 0.6.0 przyjmuje. Wersje 0.4.0-0.5.0 tej reguły rozpoznają tylko dosłowne `Platform.isDesktop ? … : …`, `if (Platform.isDesktop)`, `Platform.isDesktop && …` i wczesne wyjście `if (!Platform.isDesktop)` jako pierwszą instrukcję funkcji. Moduły Node ładuj w jednej z tych form.

`obsidianmd/prefer-active-doc` (61 ostrzeżeń w 2.5.0) jest naprawione w kodzie, nie wyciszone: nasłuchy i nakładki widoków idą przez dokument okna widoku (`docOf(el)` z `core`), stan okna głównego (zmienne i klasy na `body`, arkusze) przez `mainWindowDoc()`, odłączone elementy przez `activeDoc()`; szczegóły w `core/CLAUDE.md`. Skrypt wydania to `release.mjs` (skaner katalogu pomija `*.mjs`).

## Krok 8 - zgłoszenie do katalogu społeczności

Tylko przy pierwszym wejściu do katalogu; kolejne wersje katalog podbiera sam z nowych release'ów, bez ponownego zgłaszania.

Instrukcja źródłowa: <https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin> (opisuje portal <https://community.obsidian.md> - logowanie kontem Obsidian, podpięcie konta GitHub, wskazanie repozytorium i automatyczna weryfikacja). **Sprawdź tę stronę w dniu zgłoszenia** - proces po stronie Obsidiana bywa aktualizowany.

Zanim klikniesz "zgłoś", w repo musi być:

- **`README.md`** - opis pluginu; to jest strona pluginu w katalogu.
- **`LICENSE`** - pełny tekst licencji (GPL-3.0).
- **`manifest.json` na HEAD domyślnego brancha** (`main`) - katalog czyta manifest właśnie stamtąd, nie z release'u. `id` = `pkm-assistant` (bez słowa "obsidian" w id i w nazwie - wymóg), `version` w formacie semver bez `v`, `minAppVersion` zgodne z rzeczywiście używanym API.
- **Release o tagu równym `manifest.version`** z assetami `main.js`, `manifest.json` i `styles.css` (Krok 7).

To jest krok właściciela repo, nie sesji roboczej: wymaga zalogowania się na konto Obsidian i konto GitHub. Sesja robocza przygotowuje repo do tego kroku i nic więcej.
