# Kakao – kurs i prognoza (aplikacja na iPhone'a)

Aplikacja webowa (PWA) instalowana na ekranie początkowym iPhone'a. Pokazuje sygnał modelu **KUP / SPRZEDAJ / CZEKAJ**, notowania kontraktów na kakao (ICE US, USD/t), prognozę na 3 i 7 sesji z przedziałami 80% i 95%, pozycje funduszy (CFTC), opady w regionach upraw i indeks dolara. Przy zmianie sygnału może wysłać powiadomienie na iPhone'a.

> Sygnały pochodzą z modelu statystycznego i nie są rekomendacją inwestycyjną. Wyniki testu historycznego nie gwarantują przyszłych wyników. Dane odświeżają się automatycznie w dni robocze po zamknięciu sesji; aplikacja działa też bez internetu (pokazuje ostatnie pobrane dane).

Całość działa bezpłatnie na GitHubie: **GitHub Pages** udostępnia aplikację, a **GitHub Actions** codziennie pobiera dane i przelicza prognozę. Nie jest potrzebny Mac, konto Apple ani własny serwer.

## Instalacja (ok. 10 minut, jednorazowo)

1. **Konto GitHub.** Wejdź na https://github.com i załóż darmowe konto (jeśli go nie masz).
2. **Nowe repozytorium.** Kliknij „+” → *New repository*. Nazwa: `kakao`. Widoczność: **Public** (darmowe GitHub Pages wymagają repozytorium publicznego – zawiera tylko publiczne dane rynkowe). Kliknij *Create repository*.
3. **Wgraj pliki.** Na stronie nowego repozytorium kliknij *uploading an existing file*. Rozpakuj archiwum i przeciągnij do okna przeglądarki **całą zawartość** folderu `kakao-pwa` (razem z folderami `.github`, `data`, `icons`, `scripts`). Kliknij *Commit changes*.
   - Sprawdź, czy w repozytorium jest plik `.github/workflows/update.yml`. Jeśli przeglądarka go pominęła: *Add file → Create new file*, wpisz nazwę `.github/workflows/update.yml` i wklej zawartość pliku z archiwum.
4. **Włącz stronę.** *Settings → Pages*. W sekcji *Build and deployment* wybierz *Source: Deploy from a branch*, gałąź `main`, folder `/ (root)` → *Save*. Po 1–2 minutach pojawi się adres w stylu `https://TWOJ-LOGIN.github.io/kakao/`.
5. **Zezwól na zapis danych.** *Settings → Actions → General → Workflow permissions* → zaznacz *Read and write permissions* → *Save*.
6. **Pierwsza aktualizacja.** Zakładka *Actions* → *Aktualizacja danych* → *Run workflow*. Po ok. minucie przy przebiegu powinien pojawić się zielony znacznik.
7. **iPhone.** Otwórz adres z punktu 4 w **Safari** → przycisk *Udostępnij* (kwadrat ze strzałką) → *Do ekranu początkowego* → *Dodaj*. Aplikacja „Kakao” pojawi się na ekranie jak zwykła aplikacja.

## Powiadomienia o zmianie sygnału (opcjonalnie, ok. 5 minut)

Wymagany iPhone z iOS 16.4 lub nowszym i aplikacja dodana do ekranu początkowego.

1. **Klucz prywatny.** W GitHubie: repozytorium → *Settings → Secrets and variables → Actions → New repository secret*. Nazwa: `VAPID_PRIVATE_KEY`, wartość: zawartość pliku `VAPID_PRIVATE_KEY.txt` (dostarczony osobno – **nie wgrywaj go do repozytorium**). *Add secret*.
2. **Włącz powiadomienia w aplikacji.** Otwórz aplikację z ikony na iPhonie → sekcja *Powiadomienia o zmianie sygnału* → *Włącz powiadomienia* → zezwól.
3. **Subskrypcja.** Aplikacja pokaże tekst zaczynający się od `{"endpoint":`. Stuknij *Kopiuj* i zapisz go w GitHubie jako drugi sekret o nazwie `PUSH_SUBSCRIPTION` (najwygodniej: otwórz github.com w Safari na iPhonie i wklej).
4. **Test.** Zakładka *Actions* → *Aktualizacja danych* → *Run workflow* → zaznacz *Wyślij testowe powiadomienie na iPhone* → *Run workflow*. Po ok. minucie na telefonie pojawi się „Kakao: test powiadomień”.

Od tej chwili powiadomienie przyjdzie tylko wtedy, gdy model zmieni sygnał. Jeśli wyłączysz i włączysz powiadomienia ponownie, podmień sekret `PUSH_SUBSCRIPTION`.

## Sygnały – jak działają

- **KUP** – prognoza modelu na kolejny tydzień jest wyższa niż +1 odchylenie standardowe dotychczasowych prognoz (obecnie ok. +0,5%). **SPRZEDAJ** – niższa niż −1 odchylenie (pozycja na spadek). **CZEKAJ** – w pozostałych przypadkach.
- W teście pozycję otwierano na zamknięciu ostatniej sesji tygodnia i trzymano tydzień; koszt każdej zmiany 0,1%.
- Wynik testu 2018–2026 (bez zaglądania w przyszłość): średnio +14,0% rocznie (kup i trzymaj: +5,9%), największe obsunięcie −17,2%, trafne 61% tygodni w pozycji, w pozycji 32% czasu, 73 zmiany pozycji; zysk w 7 z 9 lat.
- Ograniczenia: test nie uwzględnia kosztu rolowania kontraktów ani poślizgu cen; próg wybrano spośród kilku sprawdzonych wariantów, co zwykle zawyża wynik; kontrakty terminowe i CFD działają z dźwignią – strata może przekroczyć depozyt. Aplikacja jest przeznaczona do użytku własnego – udostępnianie sygnałów innym osobom może podlegać przepisom o rekomendacjach inwestycyjnych (wymaga weryfikacji prawnej).

## Jak to działa

| Element | Plik | Opis |
|---|---|---|
| Aplikacja | `index.html`, `app.js` | Wykres, prognoza, wskaźniki, fundamenty. Model liczony w telefonie na podstawie `data/data.json`. |
| Tryb offline | `sw.js`, `manifest.webmanifest`, `icons/` | Instalacja na ekranie początkowym i działanie bez internetu. |
| Aktualizacja danych | `scripts/update.mjs` | Pobiera dane, przelicza model pozycji funduszy, sygnał i test wsteczny, zapisuje `data/data.json`. |
| Powiadomienia | `scripts/notify.mjs` | Wysyła powiadomienie push, gdy sygnał się zmieni (biblioteka web-push). |
| Harmonogram | `.github/workflows/update.yml` | Pn–pt 22:17 UTC (23:17 czasu polskiego zimą) i sobota 9:17 UTC. |

**Źródła danych:** Yahoo Finance (CC=F, DX-Y.NYB), CFTC Commitments of Traders – raport „disaggregated”, kod rynku 073732, Open-Meteo (archiwum i prognoza opadów dla 8 punktów w Wybrzeżu Kości Słoniowej i Ghanie).

**Model:** kierunek prognozy wynika z regresji grzbietowej na pozycjach funduszy (pozycja netto jako % otwartych kontraktów, jej zmiana w 4 tygodnie i odchylenie od średniej z 3 lat), uczonej na danych tygodniowych od 2013 r. Szerokość przedziałów – zmienność EWMA (λ = 0,94) skalowana tak, by w teście wstecznym przedział 80% obejmował ok. 80% wyników. Test 2018–2026: błąd prognozy tygodniowej 3,99% wobec 4,04% dla prognozy „bez zmian”, trafność kierunku 58%. Przewaga jest niewielka – prognoza ma charakter orientacyjny i nie stanowi rekomendacji inwestycyjnej.

## Gdy coś nie działa

- **W aplikacji widać „z poprzedniej aktualizacji: …”** – jedno ze źródeł nie odpowiedziało; reszta danych jest aktualna. Szczegóły są w polu `errors` pliku `data/data.json`. Zwykle następna aktualizacja to naprawia.
- **Czerwony znacznik w zakładce Actions** – kliknij przebieg i sprawdź log. Najczęstsza przyczyna: brak uprawnień zapisu (punkt 5 instalacji) albo chwilowa blokada Yahoo Finance – wtedy uruchom *Run workflow* ponownie po kilku godzinach.
- **Nieaktualne dane na telefonie** – w aplikacji naciśnij *Odśwież*.
- **Brak powiadomień** – sprawdź oba sekrety i log kroku *Powiadomienie o zmianie sygnału*. Komunikat „Subskrypcja wygasła” oznacza, że trzeba włączyć powiadomienia w aplikacji ponownie i podmienić `PUSH_SUBSCRIPTION`. Sprawdź też Ustawienia iPhone'a → Powiadomienia → Kakao.
- GitHub wyłącza harmonogram w repozytoriach bez aktywności przez 60 dni. Codzienne zapisy danych liczą się jako aktywność, więc nie powinno się to zdarzyć; gdyby jednak harmonogram stanął, włącz go ponownie w zakładce *Actions*.
