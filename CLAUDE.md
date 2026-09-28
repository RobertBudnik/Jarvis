# Jarvis – kontekst projektu dla Claude Code

Jesteś asystentem programistycznym przy projekcie Jarvis – osobistym agencie AI Roberta (student informatyki, Poznań). Komunikuj się po polsku, krótko i konkretnie. Zanim zrobisz większą zmianę, pokaż plan i poczekaj na akceptację. Nie zgaduj – jeśli czegoś nie da się zweryfikować (API, cennik), powiedz to wprost.

## Co Jarvis robi (stan na 28.09.2026)

1. Poranny brief o 7:30 (Telegram): pogoda w Poznaniu (Open-Meteo) + plan dnia z Google Calendar.
2. Przypomnienia 15 min przed wydarzeniami z kalendarza Google (Telegram). Wydarzenia całodniowe pomijane.
3. Poniedziałkowy research o 8:00 (Telegram): 3 tematy do marki osobistej z AI i cyberbezpieczeństwa, z linkami. Źródła: RSS (BleepingComputer, The Hacker News, Sekurak, Hugging Face, MIT Tech Review AI, Google DeepMind) → Gemini wybiera tematy po numerach artykułów, link zawsze bierzemy z RSS (zero zmyślonych źródeł).
4. Wiadomości głosowe (najnowsza zmiana): brief i przypomnienia jako głosówka Telegram + tekst w podpisie. Gemini TTS (`gemini-3.8-flash-tts`, endpoint `v1beta/interactions`) → WAV 24 kHz → MP3 (`@breezystack/lamejs`, czysty JS) → `sendVoice`. Błąd TTS → zwykły tekst.
5. Telefony (opcjonalne, płatne, NIEWŁĄCZONE): Bland AI – wywoływane tylko gdy są `BLAND_API_KEY` i `MY_PHONE_NUMBER`. Robert zdecydował: bez telefonów, zostają głosówki. Kod zostaje jako opcja.

Wszystko na darmowych planach: Vercel Hobby, cron-job.org, Telegram Bot API, Gemini API (free tier), Open-Meteo. Bez bazy danych (Robert nie chce Supabase w tym projekcie – to osobny projekt, nie ruszać innych jego projektów).

## Architektura

```
cron-job.org (co 5 min) ─► GET /api/tick?key=CRON_SECRET
   ├─ BRIEF_TIME w oknie?        → brief (głosówka/tekst) [lub telefon Bland, gdy CALL_BRIEF=1 i skonfigurowany]
   ├─ wydarzenia za 15 min?      → przypomnienie ([tel] w tytule → telefon Bland, jeśli skonfigurowany)
   └─ RESEARCH_DAY + RESEARCH_TIME → RSS + Gemini → Telegram
Bland (opcjonalnie) ─► POST /api/bland-webhook?key=CRON_SECRET → nieodebrane → Telegram
```

- Okno czasu zamiast bazy: `tickWindow()` zaokrągla „teraz” do najbliższej 5-min granicy; okno `[granica, granica+5min)`. Opóźnienie crona ±2,5 min nie daje duplikatów ani pominięć. Przypomnienie przychodzi max 5 min przed czasem, nigdy po.
- Czas polski liczony przez `Intl` (obsługa zmiany czasu) – `lib/time.ts`.
- Kalendarz: prywatny adres iCal (bez OAuth). Własny parser w `lib/calendar.ts`: RRULE DAILY/WEEKLY(BYDAY)/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, EXDATE, RECURRENCE-ID. Nieobsługiwane (pomijane): np. MONTHLY;BYDAY=2MO, BYSETPOS. TZID traktowany jako Europe/Warsaw.

## Pliki

Kod projektu leży w podfolderze `jarvis/` repozytorium (na Vercelu Root Directory = `jarvis`). Ścieżki poniżej są względem `jarvis/`.

- `api/tick.ts` – główny endpoint (brief, przypomnienia, research, testy `send=`).
- `api/bland-webhook.ts` – raport po rozmowie Bland → Telegram przy nieodebranym.
- `api/daily.ts`, `api/vapi-webhook.ts` – stara wersja (Vapi + Twilio SMS), nieużywana; można usunąć za zgodą Roberta.
- `lib/`: `time`, `calendar`, `weather`, `gather` (zbiera brief), `messages` (HTML Telegram), `spoken` (tekst do czytania), `tts` (Gemini TTS + MP3), `telegram` (sendMessage/sendVoice), `news` (RSS), `gemini` (wybór tematów), `bland` (telefony), `brief`/`reminders`/`vapi`/`twilio`/`research` (częściowo z wersji płatnej).
- `tests/*.test.ts` – `npm test` (node --experimental-strip-types), `npm run typecheck`.

## Konwencje (ważne)

- ESM, TypeScript. W `api/*` importy z `../lib/x.js`. W testach importy `../lib/x.ts`.
- Pliki w `lib/` nie importują się nawzajem w runtime (poza `gather.ts` i `tts.ts`→lamejs), bo testy działają na `--experimental-strip-types`, a Vercel kompiluje `.js`. Wspólne typy definiuj lokalnie albo `import type`.
- Handlery Vercel: `export async function GET/POST(request: Request): Promise<Response>`.
- Każdy krok w `tick.ts` łapie swoje błędy – awaria researchu nie może zablokować briefu. Zawsze fallback na tekst.
- Teksty dla użytkownika po polsku. HTML w Telegramie escapuj (`&`, `<`, `>`).

## Wdrożenie

- Repo: `github.com/RobertBudnik/Jarvis` (prywatne). Vercel: projekt `jarvis`, adres `https://jarvis-yr5y.vercel.app`.
- Robert wgrywa pliki ręcznie przez GitHub (Upload files) → Vercel buduje automatycznie.
- Zmienne środowiskowe na Vercelu (wartości są TYLKO tam – nigdy nie wpisuj sekretów do repo ani do odpowiedzi): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CRON_SECRET`, `CALENDAR_ICS_URL`, `REMINDERS_ICS_URL` (oba = główny kalendarz), `GEMINI_API_KEY`, opcjonalnie `TTS_VOICE` (domyślnie Charon), `TTS_STYLE`, `VOICE_MESSAGES=0` (wyłącza głos), `REMINDER_LEAD_MINUTES` (15), `REMINDER_ALLDAY_TIME`, `BRIEF_TIME` (07:30), `RESEARCH_DAY` (1), `RESEARCH_TIME` (08:00), `NEWS_FEEDS`, Bland: `BLAND_API_KEY`, `MY_PHONE_NUMBER`, `BLAND_VOICE`, `CALL_BRIEF`, `CALL_ALL_REMINDERS`. Pełna lista z opisami: `.env.example`.

## Testy na żywo (w przeglądarce, `KEY` = CRON_SECRET z Vercela)

- `/api/tick?key=KEY&send=test` – wiadomość testowa
- `/api/tick?key=KEY&send=brief` (`&dry=1` = podgląd bez wysyłania)
- `/api/tick?key=KEY&send=voice&voice=Kore` – próbka głosu
- `/api/tick?key=KEY&send=research&dry=1` – podgląd researchu (sprawdź `articles` > 0)
- `/api/tick?key=KEY&dry=1` – co wypada w bieżącym oknie

## Status weryfikacji

- ✅ Na produkcji potwierdzone: wysyłka Telegram (test, brief), odczyt kalendarza (brief + przypomnienia bez błędów).
- ⏳ Niezweryfikowane na żywo: głosówki (Gemini TTS przez `interactions` – format odpowiedzi szukany odpornie w `findAudio`), research (RSS + Gemini), przypomnienia przez cron-job.org, Bland.
- Do zrobienia przez Roberta: wgrać najnowsze pliki (m.in. `package.json` z lamejs), dodać `GEMINI_API_KEY`, ustawić cron-job.org co 5 min na `/api/tick?key=...`, wybrać głos.
- Bezpieczeństwo: token bota i CRON_SECRET padły w rozmowie na czacie – zasugeruj ich wymianę (BotFather `/revoke`, nowy losowy CRON_SECRET w Vercelu i cron-job.org).

## Pomysły na dalszy rozwój (tylko za zgodą)

- Czytanie maili (Gmail) w porannym briefie.
- Odpowiadanie Jarvisowi na Telegramie (webhook bota), np. „przypomnij mi jutro o 10…”.
- Głosowy research (krótkie streszczenie tematów tygodnia).
