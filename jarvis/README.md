# Jarvis

Osobisty agent AI na Telegramie, **w 100% na darmowych planach**:
- ☀️ **poranny brief** o 7:30: pogoda w Poznaniu + plan dnia z Twojego kalendarza,
- ⏰ **przypomnienia** 15 min przed wydarzeniami z kalendarza Google,
- 🔊 **głosówki**: brief i przypomnienia jako wiadomość głosowa (Gemini TTS) z tekstem w podpisie,
- 💬 **rozmowa**: piszesz albo nagrywasz „przypomnij mi jutro o 10 o kolokwium”, „co mam w piątek?” albo dowolne pytanie,
- 🧠 **co poniedziałek 3 tematy z AI i cyberbezpieczeństwa** do marki osobistej, z linkami do artykułów.

Stack (wszystko free): Vercel Hobby · cron-job.org · Telegram Bot API · Google Calendar (iCal) · Open-Meteo · RSS + Gemini API (plan darmowy, także TTS) · lamejs (MP3, czysty JS).

## Jak to działa

```
cron-job.org (co 5 min) ─► /api/tick
   ├─ czy teraz BRIEF_TIME?          → pogoda + kalendarz → głosówka (lub tekst) → Telegram → czyszczenie czatu sprzed briefu
   ├─ wydarzenie za 15 min?          → kalendarz → głosówka (lub tekst) → Telegram
   ├─ wydarzenie z „⏰” teraz?        → przypomnienie dokładnie o czasie
   └─ poniedziałek, RESEARCH_TIME?   → RSS (6 źródeł) → Gemini wybiera 3 tematy → Telegram
Telegram (Twoja wiadomość) ─► /api/telegram-webhook → Gemini → odpowiedź / wydarzenie w Google Calendar
```

Bez bazy danych. Każde wywołanie obsługuje swoje 5-minutowe „okno” czasu, więc nic się nie dubluje.
Przypomnienie przychodzi **15 minut przed** wydarzeniem (`REMINDER_LEAD_MINUTES`), z dokładnością do 5 minut – nigdy po czasie.

**Głosówki:** tekst do czytania (`lib/spoken.ts`) → Gemini TTS (`gemini-3.8-flash-tts`) → PCM 24 kHz → MP3
(`@breezystack/lamejs`) → `sendVoice`. Pełny tekst jest w podpisie. Jeśli TTS zawiedzie, idzie zwykła wiadomość tekstowa
(w odpowiedzi `/api/tick` pole `ttsError` mówi dlaczego). `VOICE_MESSAGES=0` wyłącza głos.

**Research jest odporny na zmyślanie:** Gemini dostaje ponumerowaną listę prawdziwych artykułów z RSS
i odpowiada numerami. Link zawsze bierzemy z RSS, nie od modelu.
Źródła: BleepingComputer, The Hacker News, Sekurak (cyber) oraz Hugging Face, MIT Technology Review, Google DeepMind (AI).

## Przypomnienia

Każde wydarzenie z kalendarza `REMINDERS_ICS_URL` = przypomnienie `REMINDER_LEAD_MINUTES` (domyślnie 15) min przed startem.
Wydarzenia całodniowe są pomijane, chyba że ustawisz `REMINDER_ALLDAY_TIME` (np. `09:00`).
Działają powtórzenia (codziennie, co tydzień w wybrane dni, co miesiąc, co rok, wyjątki, przesunięte wystąpienia).
Nie działa „drugi poniedziałek miesiąca” – takie wydarzenie jest pomijane.

Google odświeża tajny adres iCal z opóźnieniem (zwykle kilka–kilkanaście minut, bywa dłużej),
więc przypomnienie dodane „na za 5 minut” może nie zdążyć. Dodawaj z wyprzedzeniem.

## Rozmowa z Jarvisem (Telegram)

Piszesz albo nagrywasz do bota:
- „przypomnij mi jutro o 10 o kolokwium” → wydarzenie **„⏰ Kolokwium”** w Twoim kalendarzu Google + przycisk **↩️ Cofnij**,
- „przypomnij mi w piątek o projekcie” (bez godziny) → Jarvis dopyta „O której…?” – odpowiedz przez **Odpowiedz** na jego wiadomość,
- „co mam jutro?” → plan dnia z kalendarza, „daj brief” → brief teraz,
- dowolne pytanie → odpowiedź Gemini (bez pamięci; kontekstem jest wiadomość, na którą odpowiadasz przez **Odpowiedz**).

Głosem odpowiada tylko na głos. Komendy bez AI (działają nawet przy awarii Gemini): `/plan` (też `/dziś`, `/plan jutro`), `/jutro`, `/brief`,
`/research` (też `/tematy`), `/help` (też `/pomoc`, `/start`). Po wpisaniu „/” Telegram pokazuje menu komend (ustawiane przez `send=setwebhook`).
`/help` pokazuje komendy z przykładami, harmonogram i status konfiguracji (✅/❌, bez kluczy).

**Poranne czyszczenie czatu:** zaraz po porannym briefie Jarvis usuwa z czatu wszystko sprzed briefu (Twoje wiadomości też),
oprócz **przypiętej** wiadomości. Każdy research (poniedziałkowy i na żądanie) jest automatycznie przypinany, więc tematy tygodnia zostają.
Chcesz coś zachować? Przypnij to ręcznie – ale uwaga: przypięta jest zawsze tylko jedna wiadomość, a kolejny research ją zastąpi.
Telegram pozwala botom usuwać wiadomości tylko do 48 h wstecz. Wyłączenie: `CLEANUP=0`. Jeśli brief się nie wyśle, czat nie jest czyszczony.

**Szybkość:** czasy każdej wiadomości są w logach Vercela (projekt → Logs, szukaj `"jarvis":"timing"`): `gemini` = czekanie na model,
`total` = cała odpowiedź. Jeśli rozmowa jest wolna, można ustawić lżejszy model tylko do rozmowy w `GEMINI_CHAT_MODEL`.

**⏰ na początku tytułu** = przypomnienie dokładnie o godzinie wydarzenia (zamiast 15 min przed). Działa też dla wydarzeń dodanych ręcznie.
Uwaga: Google odświeża tajny adres iCal z opóźnieniem, więc przypomnienie na „za 10 minut” może nie dojść – Jarvis ostrzega w potwierdzeniu.

### Zapis do kalendarza – Apps Script (zalecane, ~3 min)

Mały skrypt Google działa jako Ty i dopisuje przypomnienia do Twojego głównego kalendarza. Bez Google Cloud i bez udostępniania.
1. Wymyśl losowy sekret (litery i cyfry) → Vercel: `APPS_SCRIPT_SECRET`.
2. [script.google.com](https://script.google.com) → **Nowy projekt** → zastąp całą zawartość plikiem `apps-script/Code.gs` →
   w linii `const SECRET = "…"` wpisz ten sam sekret → 💾 Zapisz.
3. **Wdróż → Nowe wdrożenie** → ⚙️ typ **Aplikacja internetowa** → *Wykonaj jako:* **Ja**, *Kto ma dostęp:* **Każdy** → **Wdróż**.
4. **Autoryzuj dostęp** → wybierz konto → „Google nie zweryfikował tej aplikacji” (to Twój własny skrypt) → **Zaawansowane → Przejdź do projektu** → **Zezwól**.
5. Skopiuj **adres aplikacji internetowej** (kończy się na `/exec`) → Vercel: `APPS_SCRIPT_URL` → **Redeploy**.
6. Sprawdzenie w przeglądarce: `ADRES_SKRYPTU?secret=SEKRET&action=ping` → `{"ok":true,"calendar":"…"}`. Potem `/help` do bota → ✅ przy zapisie.

Po zmianie kodu skryptu: **Wdróż → Zarządzaj wdrożeniami → ✏️ → Wersja: nowa → Wdróż** (adres się nie zmienia).

### Konfiguracja przez Google Cloud (alternatywa)

1. **Google Cloud** (za darmo): [console.cloud.google.com](https://console.cloud.google.com) → nowy projekt → *APIs & Services → Library* → włącz **Google Calendar API**.
2. *IAM & Admin → Service Accounts* → **Create service account** (bez ról) → wejdź w konto → *Keys → Add key → JSON* → pobierz plik.
3. **Google Calendar** → ustawienia Twojego kalendarza → *Udostępnij określonym osobom* → dodaj `client_email` z pliku JSON
   z uprawnieniem **„Wprowadzanie zmian w wydarzeniach”**.
4. **Vercel → Environment Variables**:
   - `GOOGLE_SERVICE_ACCOUNT_JSON` = cała treść pobranego pliku JSON,
   - `GOOGLE_CALENDAR_ID` = ID kalendarza (dla głównego: Twój adres Gmail),
   - `TELEGRAM_WEBHOOK_SECRET` = nowy losowy ciąg (litery, cyfry, `_`, `-`).
   Potem **Redeploy**, żeby zmienne weszły.
5. W przeglądarce: `ADRES/api/tick?key=SEKRET&send=setwebhook` – w odpowiedzi `info.url` powinien wskazywać `/api/telegram-webhook`.
6. Napisz do bota `/help`.

Klucz JSON daje dostęp do Twojego kalendarza – trzymaj go tylko w Vercelu. Wiadomości i nagrania trafiają do Gemini
(plan darmowy – Google może ich używać do ulepszania modeli).

## Aplikacja na telefon (etap 1)

`https://jarvis-yr5y.vercel.app/app/` – pulpit dnia (pogoda, plan, przypięty research, „Brief teraz”, „Plan na jutro”),
rozmowa „trzymaj kulę i mów” (albo pisz) z odpowiedzią głosem, zapis przypomnień z „Cofnij”, ustawienia. Jasny/czarny motyw z iPhone'a.

1. Napisz do bota `/app` → link logowania + 8-znakowy kod (ważne ok. 10 min).
2. Otwórz link w Safari → **Udostępnij → Dodaj do ekranu początkowego**.
3. Jeśli aplikacja z ekranu początkowego poprosi o logowanie – wpisz kod (albo napisz `/app` po nowy).

Sesja trwa 90 dni (ciasteczko podpisane kluczem z `CRON_SECRET` – zmiana `CRON_SECRET` wylogowuje). Bez nowych zmiennych.
Kod: `app/` (HTML/CSS/JS bez budowania), `api/app.ts` (jeden endpoint), `lib/session.ts`.

### Rozmowa na żywo (etap 2)

W zakładce Rozmowa **dotknij kuli** – rozmawiasz na żywo (Gemini Live), możesz przerwać Jarvisowi w pół zdania; napisy na bieżąco,
koniec przyciskiem albo po 45 s ciszy. **Przytrzymaj kulę** – stare „nagraj wiadomość”. W trakcie rozmowy Jarvis może zapisać/cofnąć
przypomnienie, sprawdzić plan dnia, pogodę i research. Telefon łączy się z Google bezpośrednio, z jednorazowym tokenem od `/api/app?a=live`
(klucz API zostaje w Vercelu). Status „Rozmowa na żywo ✓/—” (z nazwą modelu albo powodem) jest w Ustawieniach.

### Ustawienia w aplikacji

Głos (z „Odsłuchaj”), styl mówienia, głosówki, godzina briefu, dzień i godzina researchu, wyprzedzenie przypomnień,
wydarzenia całodniowe, poranne czyszczenie, imię, miasto pogody i motyw (tylko ten telefon). Zmiany zapisują się od razu
w schowku Twojego skryptu Apps Script (`PropertiesService`) – zmienne w Vercelu są wartościami domyślnymi.
**Wymaga aktualnej wersji `apps-script/Code.gs`**: wklej ją (z Twoim SECRET) i **Wdróż → Zarządzaj wdrożeniami → ✏️ → Nowa wersja → Wdróż**.

`/clear` (albo „Wyczyść czat teraz” w ustawieniach) czyści czat od razu – zostaje ostatni poranny brief i przypięty research.

## Testy po wdrożeniu (w przeglądarce)

Zamień `ADRES` na adres z Vercela, a `SEKRET` na swój `CRON_SECRET`:

| Link | Co robi |
|---|---|
| `ADRES/api/tick?key=SEKRET&send=test` | testowa wiadomość na Telegram |
| `ADRES/api/tick?key=SEKRET&send=brief` | brief teraz (`&dry=1` = podgląd tekstu i wersji mówionej) |
| `ADRES/api/tick?key=SEKRET&send=voice&voice=Kore` | próbka głosu (nazwa głosu opcjonalna) |
| `ADRES/api/tick?key=SEKRET&send=research&dry=1` | podgląd researchu (pokazuje JSON, nic nie wysyła) |
| `ADRES/api/tick?key=SEKRET&send=research` | research teraz, na Telegram |
| `ADRES/api/tick?key=SEKRET&send=cleanup` | wyczyść czat teraz (wysyła „🧹” i usuwa wszystko przed nim oprócz przypiętej) |
| `ADRES/api/tick?key=SEKRET&send=setwebhook` | podłącza rozmowę z Jarvisem i menu komend (jednorazowo, po każdej zmianie tokenu) |
| `ADRES/api/tick?key=SEKRET&dry=1` | co wypada w bieżącym oknie 5 min |

## Ograniczenia (świadome)

- Brak telefonów – głosówki i wiadomości Telegram (dźwięk powiadomienia ustawisz w czacie z botem).
- Format żądania Gemini TTS przez `v1beta/interactions` nie był sprawdzony z dokumentacją – gdy nie zadziała,
  kod próbuje `generateContent`, a w ostateczności wysyła tekst. Sprawdź `send=voice` po wdrożeniu.
- Jeśli cron-job.org pominie jedno wywołanie, przypomnienie z tego 5-minutowego okna przepadnie (rzadkie).
- Darmowy plan Gemini: Google może używać zapytań do ulepszania modeli – wysyłamy tylko publiczne nagłówki newsów.
- Klucz `?key=` w adresie trafia do logów cron-job.org i Vercela – to Twoje konta, ale nie udostępniaj tego linku.


## Rozwój

```bash
npm install
npm run typecheck
npm test
```
