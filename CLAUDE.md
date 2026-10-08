# Jarvis – kontekst projektu dla Claude Code

Jesteś asystentem programistycznym przy projekcie Jarvis – osobistym agencie AI Roberta (student informatyki, Poznań). Komunikuj się po polsku, krótko i konkretnie. **Przed każdym zadaniem użyj skilla `zapytaj-najpierw`** (`.claude/skills/zapytaj-najpierw/`): pytania → plan → wyraźna akceptacja Roberta → dopiero wtedy zmiany. Nie zgaduj – jeśli czegoś nie da się zweryfikować (API, cennik), powiedz to wprost.

## Co Jarvis robi (stan na 07.10.2026)

1. Poranny brief o 7:30 (Telegram): pogoda w Poznaniu (Open-Meteo) + plan dnia z Google Calendar.
2. Przypomnienia 15 min przed wydarzeniami z kalendarza Google (Telegram). Wydarzenia całodniowe pomijane.
3. Poniedziałkowy research o 8:00 (Telegram): 3 tematy do marki osobistej z AI i cyberbezpieczeństwa, z linkami. Źródła: RSS (BleepingComputer, The Hacker News, Sekurak, Hugging Face, MIT Tech Review AI, Google DeepMind) → Gemini wybiera tematy po numerach artykułów, link zawsze bierzemy z RSS (zero zmyślonych źródeł).
4. Wiadomości głosowe (najnowsza zmiana): brief i przypomnienia jako głosówka Telegram + tekst w podpisie. Gemini TTS (`gemini-3.8-flash-tts`, endpoint `v1beta/interactions`) → WAV 24 kHz → MP3 (`@breezystack/lamejs`, czysty JS) → `sendVoice`. Błąd TTS → zwykły tekst.
5. Rozmowa na Telegramie (webhook bota): tekst/głos → Gemini rozpoznaje intencję (przypomnienie, dopytanie o godzinę, plan dnia, brief, research, wolna rozmowa). Przypomnienie → wydarzenie „⏰ …” w głównym kalendarzu Google przez Google Apps Script (`apps-script/Code.gs`, działa jako Robert; `APPS_SCRIPT_URL` + `APPS_SCRIPT_SECRET`) albo – gdy skryptu brak – konto serwisowe (JWT przez `node:crypto`) + przycisk „Cofnij” (`undo:<id>:<start w s>`). Głos na głos, tekst na tekst. Pamięć rozmowy – pkt 14 (plus kontekst z „Odpowiedz”). Komendy bez AI: /plan (/dziś, „/plan jutro”), /jutro, /brief, /research (/tematy), /szukaj (Groq, pkt 13), /clear (/wyczyść), /app, /help (/start, /pomoc); nieznana komenda → krótka lista. Menu komend (setMyCommands) ustawia `send=setwebhook`.
6. Poranne czyszczenie czatu: zaraz po briefie usuwane jest wszystko sprzed briefu (zakres numerów wiadomości, `deleteMessages` po 100, fallback pojedynczo, limit 20 s) oprócz przypiętej wiadomości. Research (cron i na żądanie) jest automatycznie przypinany. Brak briefu = brak czyszczenia. `CLEANUP=0` wyłącza. `/help` = komendy, harmonogram, status konfiguracji.
7. Aplikacja na telefon (etap 1, PWA): `/app/` – pulpit (pogoda, plan, przypięty research z `getChat`), rozmowa „trzymaj i mów”/pisz (ta sama analiza co Telegram – `analyzeMessage` w `api/_jarvis.ts`, głos na głos), przypomnienia + Cofnij, ustawienia. Logowanie: `/app` w Telegramie → link (10 min) + 8-znakowy kod; sesja 90 dni w ciasteczku HttpOnly (HMAC z `CRON_SECRET`, `lib/session.ts`). Etap 2: rozmowa na żywo (Gemini Live), etap 3: „Jarvis dzwoni” (Web Push). Projekt ekranów: artefakt „Jarvis – aplikacja iPhone”.
8. Ustawienia z aplikacji: głos, styl, głosówki, godziny briefu/researchu, wyprzedzenie, całodniowe, czyszczenie, imię, miasto (geokodowanie Open-Meteo), motyw (localStorage). Zapis w schowku Apps Script (`action=store/savesettings/savestate`), odczyt `loadSettings()` w `api/_jarvis.ts` (cache 60 s) na początku każdego endpointu – nakłada nadpisania na `process.env` (`lib/settings.ts`: `SETTINGS`, `validateSetting`, `applySettings`); zmienne z Vercela = wartości domyślne. `/clear` (i przycisk w aplikacji) czyści czat, zostawia ostatni brief (`state.lastBriefId` zapisywany przez cron) i przypięty research. Opcje „Jarvis dzwoni” widoczne jako „wkrótce”.
9. Rozmowa na żywo (etap 2): dotknięcie kuli w aplikacji → `GET /api/app?a=live` (model z listy modeli z `bidiGenerateContent` albo `GEMINI_LIVE_MODEL`, jednorazowy token `v1alpha/auth_tokens`, setup z głosem, instrukcją, narzędziami i napisami) → telefon łączy się WebSocketem z Google (`app/live.js`, `app/capture-worklet.js`: PCM 16 kHz w górę, 24 kHz w dół, przerywanie, koniec po 45 s ciszy). Narzędzia: `POST /api/app {a:"tool"}` – save_reminder, undo_reminder, day_plan, weather, research. Przytrzymanie kuli = nagranie wiadomości (etap 1). Format Live API odtworzony z dokumentacji 2025 – przetestowany tylko na udawanym serwerze.
10. Płatne połączenia telefoniczne (Bland AI, Vapi, Twilio) – Robert zrezygnował z powodu kosztów; świadomie nie są zaimplementowane.
11. „Jarvis dzwoni” (etap A, PR #15) – darmowe połączenie przez Telegram: program `caller/` (Python, `py-tgcalls` 3.0 + `pyrogrammod`) na Macu Roberta, zalogowany na osobne konto Telegram „Jarvis” (drugi numer). Puls: `ping` do bota co 2 min → `state.callerSeen` w schowku Apps Script. Przypomnienie + puls ≤ 3 min → bot wysyła na czat konta Jarvisa głosówkę z podpisem `📞 CALL <id> <ważne do>` → Mac dzwoni, odtwarza nagranie, rozłącza się; brak odbioru → druga próba po 2 min → raport `call <id> ok|noanswer|error` (odpowiedź na polecenie) → przy noanswer/error webhook kopiuje głosówkę (`copyMessage`) na czat Roberta. Mac offline → głosówka jak dawniej. Błąd TTS → polecenie tekstem, Mac czyta `say` (Zosia). Polecenie starsze niż 10 min → raport `error`, bez dzwonienia. Z czatu `CALLER_CHAT_ID` webhook przyjmuje tylko ping i raporty. Etap B – patrz punkt 12.
12. „Jarvis dzwoni” etap B (PR #17) – rozmowa na żywo w połączeniu, domyślnie wyłączona (`LIVE_CALLS=1` w `caller/.env`). Po odebraniu Mac (`caller/live_call.py`) pobiera konfigurację z `GET /api/app?a=live&call=<treść przypomnienia>` (jednorazowy token, prompt trybu połączenia, narzędzia + `end_call`) z nagłówkiem `X-Jarvis-Caller: CALLER_SECRET` (min. 16 znaków; otwiera TYLKO `a=live` i `a=tool` – `callerAccess` w `lib/caller.ts`), łączy się WebSocketem z Gemini Live (aiohttp) i mostkuje dźwięk: połączenie 48 kHz → 16 kHz do Gemini, 24 kHz → 48 kHz ramkami po 10 ms (`caller/audio.py`, numpy; wg przykładów py-tgcalls `frame_sending`/`bridged_calls`: `ExternalMedia.AUDIO` + `send_frame`, `RecordStream(True)` + `stream_frame(INCOMING, MICROPHONE)`). Jarvis zaczyna od przypomnienia, potem słucha (np. „przypomnij za 10 minut” → save_reminder). Narzędzia wykonuje Vercel (`POST /api/app {a:"tool"}`), `end_call` – Mac. Koniec: end_call, rozłączenie, 45 s ciszy, 10 min. Błąd Live przed rozmową → nagranie TTS jak w etapie A. Przetestowane tylko na udawanym Vercelu/Gemini (`caller/tests/test_live_call.py`).
13. Groq (darmowy) jako drugi „mózg” (`lib/groq.ts`, API zgodne z OpenAI). Główny model rozmowy wybierany w aplikacji („Model AI”, ustawienie `aiPrimary` → `AI_PRIMARY`, domyślnie Gemini); drugi = zapas przy dowolnym błędzie (`withProviders` w `api/_jarvis.ts`, kolejność `providerOrder`). Groq w rozmowie: głosówka → Whisper (`whisper-large-v3-turbo`, pl) → Llama (`llama-3.3-70b-versatile`, przy 429/503 → `llama-3.1-8b-instant`; `GROQ_CHAT_MODELS`) → ten sam JSON intencji (tryb `json_object`). Odpowiedź z Groq ma dopisek „⚡ Groq” (tylko tekst; w aplikacji pole `via`). Tygodniowy research: zapas Groq (te same numery artykułów, linki z RSS). Nowa intencja `web` + komenda `/szukaj` (`/wyszukaj`, `/web`): research z internetu zawsze przez Groq: `openai/gpt-oss-120b` + wbudowane narzędzie `browser_search` (`tool_choice: required`; Compound `groq/compound` Groq wyłączył 21.09.2026; `GROQ_SEARCH_MODEL`) → 3–5 punktów + źródła WYŁĄCZNIE z `executed_tools[].search_results(.results)` (`extractSources`, kształt pola niesprawdzony z dokumentacją); błąd → „🔎 Nie udało się wyszukać (Groq: …)”. TTS i Gemini Live bez zmian (tylko Gemini). Brak `GROQ_API_KEY` = wszystko jak dawniej. Limity darmowe Groq (ok. 1000/dzień 70B, 14 400/dzień 8B) – z zestawień, niezweryfikowane.
14. Rozmowa „po ludzku” (Telegram + aplikacja): pamięć ostatnich 6 wiadomości (3 wymiany, 30 min, `lib/memory.ts`) w schowku Apps Script (`state.chat`, świeży odczyt przy każdej wiadomości – `loadMemory`, zapis po odpowiedzi – `remember`; `/clear` i „wyczyść czat” kasują – `forgetMemory`), wstawiana do promptu („a jutro?”, „o 18”). Nowe intencje: `weather` (dziś/jutro, `fetchWeather(…, day)`), `undo` („cofnij to” – `state.lastReminder`, 30 min), `clear` (pytanie + przyciski `clear:<id>`/`no`), `help`, `app`, `setting` (pola schematu `setting`+`value`; tylko `WORD_SETTINGS`: briefTime, researchTime, leadMinutes, voiceMessages, cleanup, voice, aiPrimary; `wordSettingValue` → `validateSetting` → pytanie z przyciskami `set:<klucz>:<wartość>`/`no` → `storeSettings`). W aplikacji pogoda i cofanie działają, ustawienia/czyszczenie → odesłanie do Ustawień. Komendy zostają jako skróty.

Wszystko na darmowych planach: Vercel Hobby, cron-job.org, Telegram Bot API, Gemini API (free tier), Open-Meteo. Bez bazy danych (Robert nie chce Supabase w tym projekcie – to osobny projekt, nie ruszać innych jego projektów).

## Architektura

```
cron-job.org (co 5 min) ─► GET /api/tick?key=CRON_SECRET
   ├─ BRIEF_TIME w oknie?        → brief (głosówka, fallback: tekst) → czyszczenie czatu sprzed briefu
   ├─ wydarzenia za 15 min?      → przypomnienie (głosówka, fallback: tekst)
   └─ RESEARCH_DAY + RESEARCH_TIME → RSS + Gemini → Telegram (tekst)
Telegram ─► POST /api/telegram-webhook (nagłówek X-Telegram-Bot-Api-Secret-Token) → Gemini → odpowiedź / Google Calendar
```

- „⏰” na początku tytułu wydarzenia = przypomnienie dokładnie o godzinie (bez 15-min wyprzedzenia) – `dueReminders()` w `lib/calendar.ts`.
- Szybkość rozmowy: Gemini bez „myślenia” (`thinkingConfig.thinkingBudget: 0`; przy HTTP 400 ponowienie bez niego, zapamiętane w instancji), „pisze…” równolegle z Gemini, region funkcji `fra1` (Frankfurt), opcjonalny `GEMINI_CHAT_MODEL`. Każda wiadomość loguje linię `{"jarvis":"timing",…}` z czasami kroków (Vercel → Logs).
- Rozumienie: schemat intencji ma wszystkie pola wymagane (`heard` pierwsze), prompt z regułami polszczyzny potocznej (godziny, daty, treść) i przykładami; sama pora dnia bez godziny → dopytanie. Niepełna odpowiedź (`analyzeIntent().incomplete`) → druga analiza TEJ SAMEJ wiadomości/głosówki z „myśleniem” (`tm.retry`, `tm.gemini2` w logach). Przy głosówce odpowiedź zaczyna się od „🎙 Usłyszałem: …”.
- Przeciążenie Gemini (503/429/500): jedno ponowienie po ~1,5 s w rozmowie, researchu i TTS (`fetchRetry` – osobna kopia w każdym pliku `lib/`, bez importów między nimi). Gdy dalej 503/429 → „😵 Gemini jest teraz przeciążony” (`geminiErrorMessage`).
- ID wydarzenia z Telegrama = `eventIdFor(update_id)` → ponowne doręczenie tej samej wiadomości nie tworzy duplikatu (409).

- Okno czasu zamiast bazy: `tickWindow()` zaokrągla „teraz” do najbliższej 5-min granicy; okno `[granica, granica+5min)`. Opóźnienie crona ±2,5 min nie daje duplikatów ani pominięć. Przypomnienie przychodzi max 5 min przed czasem, nigdy po.
- Czas polski liczony przez `Intl` (obsługa zmiany czasu) – `lib/time.ts`.
- Kalendarz: prywatny adres iCal (bez OAuth). Własny parser w `lib/calendar.ts`: RRULE DAILY/WEEKLY(BYDAY)/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, EXDATE, RECURRENCE-ID. Nieobsługiwane (pomijane): np. MONTHLY;BYDAY=2MO, BYSETPOS. TZID traktowany jako Europe/Warsaw.

## Pliki

Kod projektu leży w podfolderze `jarvis/` repozytorium (na Vercelu Root Directory = `jarvis`). Ścieżki poniżej są względem `jarvis/`.

- `api/tick.ts` – cron (brief, przypomnienia, research, testy `send=`, `send=setwebhook`).
- `api/telegram-webhook.ts` – rozmowa z Jarvisem.
- `api/app.ts` – aplikacja (jeden endpoint, akcja w `a`: login, dashboard, talk, action, undo, logout).
- `app/` – frontend aplikacji (index.html, app.css, app.js, manifest, ikona), serwowany pod `/app/`.
- `api/_jarvis.ts` – wspólne kroki (głos/tekst, brief, research, plan); „_” = Vercel nie robi z tego endpointu.
- `lib/`: `time`, `calendar`, `weather`, `gather` (zbiera brief), `messages` (HTML Telegram), `spoken` (tekst do czytania), `tts` (Gemini TTS + MP3), `telegram` (sendMessage/sendVoice), `news` (RSS), `gemini` (wybór tematów), `assistant` (update'y Telegrama, intencje, walidacja), `google` (Calendar API, konto serwisowe), `appscript` (zapis przez Apps Script), `cleanup` (zakres numerów do usunięcia), `session` (logowanie do aplikacji), `settings` (ustawienia z aplikacji), `live` (Gemini Live: model, token, setup, narzędzia), `groq` (Groq: czat, Whisper, wyszukiwanie browser_search, kolejność dostawców), `auth` (porównanie sekretów), `env`. Stara wersja płatna (Vapi + Twilio) została usunięta – jest w historii gita.
- `lib/caller.ts` – „Jarvis dzwoni”: format poleceń/raportów, świeżość pulsu, status do `/help`.
- `../caller/` (poza `jarvis/`, Vercel go nie buduje) – program na Maca: `caller.py`, `protocol.py`, `live_call.py` + `audio.py` (etap B), `README.md` (instalacja macOS, `launchd`), `tests/` (`.venv/bin/python -m unittest discover -s tests` – wymaga numpy/aiohttp z `requirements.txt`). `caller/.env` i `*.session` są w `.gitignore` – nigdy nie commituj.
- `apps-script/Code.gs` – skrypt Google do zapisu przypomnień (Robert wkleja go na script.google.com; sekret wpisuje tylko tam i w Vercelu, nie w repo).
- `.env.example` – wszystkie zmienne z opisami (bez wartości).
- `tests/*.test.ts` – `npm test` (node --experimental-strip-types), `npm run typecheck`.

## Konwencje (ważne)

- ESM, TypeScript. W `api/*` importy z `../lib/x.js`. W testach importy `../lib/x.ts`.
- Pliki w `lib/` nie importują się nawzajem w runtime (poza `gather.ts` i `tts.ts`→lamejs), bo testy działają na `--experimental-strip-types`, a Vercel kompiluje `.js`. Wspólne typy definiuj lokalnie albo `import type`.
- Handlery Vercel: `export async function GET/POST(request: Request): Promise<Response>`.
- Każdy krok w `tick.ts` łapie swoje błędy – awaria researchu nie może zablokować briefu. Zawsze fallback na tekst.
- Teksty dla użytkownika po polsku. HTML w Telegramie escapuj (`&`, `<`, `>`).

## Wdrożenie

- Repo: `github.com/RobertBudnik/Jarvis` (prywatne). Vercel: projekt `jarvis-yr5y` (Root Directory `jarvis`), adres `https://jarvis-yr5y.vercel.app`. Drugi projekt `jarvis` (pusty Root Directory) to zbędny duplikat do usunięcia przez Roberta.
- Zmiany idą przez PR (osobny PR i gałąź `claude/...` na każdą funkcję) → Robert merguje → Vercel buduje automatycznie.
- Zmienne środowiskowe na Vercelu (wartości są TYLKO tam – nigdy nie wpisuj sekretów do repo ani do odpowiedzi): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CRON_SECRET`, `CALENDAR_ICS_URL`, `REMINDERS_ICS_URL` (oba = główny kalendarz), `GEMINI_API_KEY`, opcjonalnie `TTS_VOICE` (domyślnie Charon), `TTS_STYLE`, `VOICE_MESSAGES=0` (wyłącza głos), `REMINDER_LEAD_MINUTES` (15), `REMINDER_ALLDAY_TIME`, `BRIEF_TIME` (07:30), `RESEARCH_DAY` (1), `RESEARCH_TIME` (08:00), `NEWS_FEEDS`, `TTS_MODEL`, `GEMINI_CHAT_MODEL`, rozmowa: `TELEGRAM_WEBHOOK_SECRET`, `APPS_SCRIPT_URL`, `APPS_SCRIPT_SECRET` (albo `GOOGLE_SERVICE_ACCOUNT_JSON`, `GOOGLE_CALENDAR_ID`); czyszczenie: `CLEANUP` (0 = wyłącz), `CLEANUP_DEPTH` (500); dzwonienie: `CALLER_CHAT_ID` (id konta Jarvisa; puste = bez dzwonienia), `CALLS=0` (wyłącza), `CALLER_SECRET` (etap B: dostęp Maca do `a=live`/`a=tool`, ten sam w `caller/.env`); Groq: `GROQ_API_KEY`, opcjonalnie `AI_PRIMARY` (gemini|groq), `GROQ_CHAT_MODELS`, `GROQ_SEARCH_MODEL`, `GROQ_STT_MODEL`. Pełna lista z opisami: `.env.example`.

## Testy na żywo (w przeglądarce, `KEY` = CRON_SECRET z Vercela)

- `/api/tick?key=KEY&send=test` – wiadomość testowa
- `/api/tick?key=KEY&send=brief` (`&dry=1` = podgląd bez wysyłania)
- `/api/tick?key=KEY&send=voice&voice=Kore` – próbka głosu
- `/api/tick?key=KEY&send=research&dry=1` – podgląd researchu (sprawdź `articles` > 0)
- `/api/tick?key=KEY&dry=1` – co wypada w bieżącym oknie
- `/api/tick?key=KEY&send=cleanup` – wyczyść czat teraz (oprócz przypiętej)
- `/api/tick?key=KEY&send=setwebhook` – jednorazowo podłącza webhook rozmowy; potem `/help` do bota
- `/api/tick?key=KEY&send=groq` – test Groq: przykładowa wiadomość → intencja i model (`&text=…` własna); `&web=temat` – test wyszukiwania; nic nie wysyła
- `/api/tick?key=KEY&send=call` – testowe połączenie „Jarvis dzwoni” (`online` w odpowiedzi = puls z Maca; `&dry=1` = podgląd)

## Status weryfikacji

- ✅ Na produkcji potwierdzone: wysyłka Telegram (test, brief), odczyt kalendarza (brief + przypomnienia bez błędów), webhook rozmowy (setwebhook, /help, odpowiedzi Gemini na tekst), model `gemini-3.8-flash` (domyślny; `gemini-3.5-flash` dawał ciągłe 503 „high demand”).
- ⏳ Niezweryfikowane na żywo: głosówki (Gemini TTS przez `interactions` – format żądania niesprawdzony z dokumentacją; odpowiedź szukana odpornie w `findAudio`, fallback na `generateContent`, potem tekst; w odpowiedzi `/api/tick` pola `mode`, `via`, `ttsError`), czy Telegram pokazuje MP3 jako głosówkę, research (RSS + Gemini), przypomnienia przez cron-job.org, rozmowa głosem (Gemini z audio OGG), zapis do Google Calendar (Apps Script – wymaga wdrożenia skryptu; `Code.gs` testowany w Node z udawanym CalendarApp), czyszczenie czatu i przypinanie (`deleteMessages` na nieistniejących numerach, pin w prywatnym czacie) – przetestowane tylko na mockach. „Jarvis dzwoni”: prawdziwe połączenie (napisane wg źródeł `py-tgcalls` 3.0.0; sprawdzone tylko importy i rejestracja handlerów), instalacja na macOS, ewentualne ograniczenia połączeń z nowych kont Telegram; etap B: rozmowa w prawdziwym połączeniu (echo, opóźnienie, przerywanie), limity darmowego Gemini Live; Groq (pkt 13): całość tylko na mockach (potwierdzone: klucz działa; format wyników `browser_search`, jakość polszczyzny Llamy, faktyczne limity – niesprawdzone).
- Do zrobienia przez Roberta: przetestować głosówki na produkcji (PR z głosówkami zmergowany), sprawdzić `GEMINI_API_KEY`, ustawić cron-job.org co 5 min na `/api/tick?key=...`, wybrać głos; „Jarvis dzwoni”: karta SIM + konto Telegram „Jarvis”, `api_id`/`api_hash` z my.telegram.org, uruchomienie `caller/caller.py` na Macu (kod SMS), `CALLER_CHAT_ID` w Vercelu, test `send=call` (kroki w `caller/README.md`); etap B: `CALLER_SECRET` w Vercelu + `LIVE_CALLS=1`, `JARVIS_URL`, `CALLER_SECRET` w `caller/.env`; Groq: konto na console.groq.com → `GROQ_API_KEY` w Vercelu → Redeploy → test `send=groq` i `send=groq&web=…`.
- Bezpieczeństwo: token bota i CRON_SECRET padły w rozmowie na czacie – zasugeruj ich wymianę (BotFather `/revoke`, nowy losowy CRON_SECRET w Vercelu i cron-job.org).

## Pomysły na dalszy rozwój (tylko za zgodą)

- Czytanie maili (Gmail) w porannym briefie.
- Głosowy research (krótkie streszczenie tematów tygodnia).
