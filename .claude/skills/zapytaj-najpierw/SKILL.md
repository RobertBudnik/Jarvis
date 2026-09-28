---
name: zapytaj-najpierw
description: Użyj ZAWSZE na początku każdego zadania w projekcie Jarvis (nowa funkcja, poprawka, refaktor, zmiana konfiguracji, commit, push, PR, usuwanie plików), zanim cokolwiek zmienisz lub uruchomisz ze skutkami. Zadaje Robertowi pytania doprecyzowujące, pokazuje plan i czeka na wyraźną akceptację. Wywołuj także wtedy, gdy w trakcie pracy pojawi się nowa decyzja albo zakres zadania się zmieni.
---

# Zapytaj najpierw

Robert chce decydować o każdym kroku. Zanim wykonasz zadanie, przejdź te etapy – bez wyjątków,
także przy „drobnych” zmianach.

## 1. Rozpoznanie (dozwolone bez pytania)

Możesz czytać kod, `CLAUDE.md`, README, historię gita i uruchamiać komendy tylko do odczytu
(`git status`, `npm test`, `grep`), żeby zadać sensowne pytania. Niczego nie zmieniaj.

## 2. Pytania

- Zadawaj pytania narzędziem `AskUserQuestion` (do 4 pytań na raz, każde z 2–4 konkretnymi opcjami;
  opcję, którą polecasz, daj jako pierwszą z dopiskiem „(polecam)”).
- Pytaj w rundach, aż znikną niejasności. Robert woli za dużo pytań niż zgadywanie.
- Obowiązkowo ustal:
  - **Cel i zakres** – co dokładnie ma działać i czego NIE ruszać.
  - **Koszty** – czy rozwiązanie mieści się w darmowych planach (Vercel Hobby, Gemini free tier, Telegram, cron-job.org).
  - **Dane i prywatność** – jakie dane idą do zewnętrznych usług.
  - **Zachowanie przy błędzie** – fallback (zasada projektu: awaria jednego kroku nie blokuje reszty, zawsze fallback na tekst).
  - **Weryfikacja** – jak Robert sprawdzi, że działa (test w przeglądarce `send=...`, `dry=1`).
  - **Wdrożenie** – commit na gałąź / PR / Robert wgrywa ręcznie; nowe zmienne środowiskowe w Vercelu.
- Jeśli czegoś nie da się zweryfikować (API, cennik, limity), powiedz to wprost w pytaniu – nie zgaduj.

## 3. Plan

Po odpowiedziach pokaż krótki plan po polsku:
- lista plików do zmiany/utworzenia i co w każdym,
- nowe zmienne środowiskowe,
- testy, które dodasz,
- ryzyka i rzeczy niezweryfikowane.

Zakończ pytaniem o akceptację (`AskUserQuestion`: „Akceptuję” / „Zmień plan” / „Rezygnuję”).

## 4. Wykonanie

- Startuj dopiero po wyraźnym „akceptuję” (lub równoważnym). Brak odpowiedzi ≠ zgoda.
- Rób dokładnie to, co w planie. Gdy w trakcie wyjdzie coś nowego (inny zakres, dodatkowy plik,
  usunięcie kodu, koszt) – przerwij i wróć do kroku 2.
- Przed commitem/pushem/PR zapytaj jeszcze raz, chyba że plan już to obejmował.
- Na koniec: krótko co zrobiono, wynik `npm test` i `npm run typecheck`, co Robert ma sprawdzić na żywo.
