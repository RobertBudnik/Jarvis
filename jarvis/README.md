# Jarvis

Osobisty agent AI na Telegramie, **w 100% na darmowych planach**:
- ☀️ **poranny brief** o 7:30: pogoda w Poznaniu + plan dnia z Twojego kalendarza,
- ⏰ **przypomnienia** z osobnego kalendarza Google „Jarvis”, o właściwej godzinie,
- 🧠 **co poniedziałek 3 tematy z AI i cyberbezpieczeństwa** do marki osobistej, z linkami do artykułów.

Stack (wszystko free): Vercel Hobby · cron-job.org · Telegram Bot API · Google Calendar (iCal) · Open-Meteo · RSS + Gemini API (plan darmowy).

## Jak to działa

```
cron-job.org (co 5 min) ─► /api/tick
   ├─ czy teraz BRIEF_TIME?          → pogoda + kalendarz → Telegram
   ├─ czy teraz jakieś przypomnienie? → kalendarz „Jarvis” → Telegram
   └─ poniedziałek, RESEARCH_TIME?   → RSS (6 źródeł) → Gemini wybiera 3 tematy → Telegram
```

Bez bazy danych. Każde wywołanie obsługuje swoje 5-minutowe „okno” czasu, więc nic się nie dubluje.
Przypomnienie przychodzi **do 5 minut przed** godziną wydarzenia, nigdy po.

**Research jest odporny na zmyślanie:** Gemini dostaje ponumerowaną listę prawdziwych artykułów z RSS
i odpowiada numerami. Link zawsze bierzemy z RSS, nie od modelu.
Źródła: BleepingComputer, The Hacker News, Sekurak (cyber) oraz Hugging Face, MIT Technology Review, Google DeepMind (AI).

## Przypomnienia

W kalendarzu Google **„Jarvis”** każde wydarzenie = przypomnienie o godzinie startu.
Wydarzenie całodniowe → przypomnienie o `REMINDER_ALLDAY_TIME` (domyślnie 9:00).
Działają powtórzenia (codziennie, co tydzień w wybrane dni, co miesiąc, co rok, wyjątki, przesunięte wystąpienia).
Nie działa „drugi poniedziałek miesiąca” – takie wydarzenie jest pomijane.

Google odświeża tajny adres iCal z opóźnieniem (zwykle kilka–kilkanaście minut, bywa dłużej),
więc przypomnienie dodane „na za 5 minut” może nie zdążyć. Dodawaj z wyprzedzeniem.

## Testy po wdrożeniu (w przeglądarce)

Zamień `ADRES` na adres z Vercela, a `SEKRET` na swój `CRON_SECRET`:

| Link | Co robi |
|---|---|
| `ADRES/api/tick?key=SEKRET&send=test` | testowa wiadomość na Telegram |
| `ADRES/api/tick?key=SEKRET&send=brief` | brief teraz |
| `ADRES/api/tick?key=SEKRET&send=research&dry=1` | podgląd researchu (pokazuje JSON, nic nie wysyła) |
| `ADRES/api/tick?key=SEKRET&send=research` | research teraz, na Telegram |
| `ADRES/api/tick?key=SEKRET&dry=1` | co wypada w bieżącym oknie 5 min |

## Ograniczenia (świadome)

- Brak głosu i telefonów – to wiadomości Telegram (z powiadomieniem; dźwięk ustawisz w czacie z botem).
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
