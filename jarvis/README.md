# Jarvis

Osobisty agent AI na Telegramie, **w 100% na darmowych planach**:
- ☀️ **poranny brief** o 7:30: pogoda w Poznaniu + plan dnia z Twojego kalendarza,
- ⏰ **przypomnienia** 15 min przed wydarzeniami z kalendarza Google,
- 🔊 **głosówki**: brief i przypomnienia jako wiadomość głosowa (Gemini TTS) z tekstem w podpisie,
- 🧠 **co poniedziałek 3 tematy z AI i cyberbezpieczeństwa** do marki osobistej, z linkami do artykułów.

Stack (wszystko free): Vercel Hobby · cron-job.org · Telegram Bot API · Google Calendar (iCal) · Open-Meteo · RSS + Gemini API (plan darmowy, także TTS) · lamejs (MP3, czysty JS).

## Jak to działa

```
cron-job.org (co 5 min) ─► /api/tick
   ├─ czy teraz BRIEF_TIME?          → pogoda + kalendarz → głosówka (lub tekst) → Telegram
   ├─ wydarzenie za 15 min?          → kalendarz → głosówka (lub tekst) → Telegram
   └─ poniedziałek, RESEARCH_TIME?   → RSS (6 źródeł) → Gemini wybiera 3 tematy → Telegram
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

## Testy po wdrożeniu (w przeglądarce)

Zamień `ADRES` na adres z Vercela, a `SEKRET` na swój `CRON_SECRET`:

| Link | Co robi |
|---|---|
| `ADRES/api/tick?key=SEKRET&send=test` | testowa wiadomość na Telegram |
| `ADRES/api/tick?key=SEKRET&send=brief` | brief teraz (`&dry=1` = podgląd tekstu i wersji mówionej) |
| `ADRES/api/tick?key=SEKRET&send=voice&voice=Kore` | próbka głosu (nazwa głosu opcjonalna) |
| `ADRES/api/tick?key=SEKRET&send=research&dry=1` | podgląd researchu (pokazuje JSON, nic nie wysyła) |
| `ADRES/api/tick?key=SEKRET&send=research` | research teraz, na Telegram |
| `ADRES/api/tick?key=SEKRET&dry=1` | co wypada w bieżącym oknie 5 min |

## Ograniczenia (świadome)

- Brak telefonów – głosówki i wiadomości Telegram (dźwięk powiadomienia ustawisz w czacie z botem).
- Format żądania Gemini TTS przez `v1beta/interactions` nie był sprawdzony z dokumentacją – gdy nie zadziała,
  kod próbuje `generateContent`, a w ostateczności wysyła tekst. Sprawdź `send=voice` po wdrożeniu.
- Jeśli cron-job.org pominie jedno wywołanie, przypomnienie z tego 5-minutowego okna przepadnie (rzadkie).
- Darmowy plan Gemini: Google może używać zapytań do ulepszania modeli – wysyłamy tylko publiczne nagłówki newsów.
- Klucz `?key=` w adresie trafia do logów cron-job.org i Vercela – to Twoje konta, ale nie udostępniaj tego linku.

## Wersja z telefonami (opcja płatna)

Kod telefonów (Vapi) i SMS-ów (Twilio) nadal jest w projekcie: endpoint `/api/daily` i `/api/vapi-webhook`,
zmienne w dolnej części `.env.example`. Nie jest wywoływany w wersji darmowej.

## Rozwój

```bash
npm install
npm run typecheck
npm test
```
