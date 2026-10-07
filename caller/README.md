# Jarvis dzwoni – program na Maca

Przypomnienia z kalendarza przychodzą jako **połączenie na Telegramie**, a nie jako głosówka. Dzwoni osobne konto Telegram („Jarvis”). Po odebraniu słyszysz przypomnienie, potem Jarvis się rozłącza.

- Nie odbierzesz → po 2 min drugi telefon. Dalej nic → zwykła głosówka na czacie z botem.
- Mac wyłączony lub uśpiony → przypomnienia idą głosówką jak dotąd. Vercel sprawdza „puls”: program co 2 min wysyła botowi `ping`.
- Koszt: 0 zł (Telegram, Twój Mac). Jedyny wydatek to karta SIM dla konta Jarvisa.

> ⚠️ Konto Jarvisa loguje się nieoficjalnym klientem (MTProto). Telegram takie konta obserwuje, a za spam banuje. Twojego konta to nie dotyczy. Konto Jarvisa nie powinno pisać do nikogo poza Tobą i botem.

## Jak to działa

```
cron → /api/tick → przypomnienie, Mac online?
   ├─ nie → głosówka do Ciebie (jak dotąd)
   └─ tak → bot wysyła do konta Jarvisa głosówkę z podpisem „📞 CALL <id> <ważne do>”
              → caller.py dzwoni do Ciebie i odtwarza nagranie
              → odpowiada botowi „call <id> ok | noanswer | error”
              → noanswer/error: bot wysyła Ci tę głosówkę na czat
```

## Instalacja (macOS, jednorazowo)

1. **Konto Jarvisa.** Włóż nową kartę SIM do jakiegokolwiek telefonu i załóż na tym numerze konto Telegram (np. imię „Jarvis”). W **swoim** Telegramie dodaj je do kontaktów i napisz do niego „cześć”. Dzięki temu Jarvis zna Twoje konto i może dzwonić. Jeśli w ustawieniach prywatności połączeń masz „Moje kontakty”, Jarvis musi być w kontaktach.
2. **api_id i api_hash.** Wejdź na <https://my.telegram.org>, zaloguj się **numerem Jarvisa** → *API development tools* → utwórz aplikację (nazwa dowolna). Skopiuj `api_id` i `api_hash`.
3. **Narzędzia** (Terminal):
   ```bash
   brew install python ffmpeg          # Homebrew: https://brew.sh
   cd ~/…/Jarvis/caller                # folder z repo
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   cp .env.example .env                # uzupełnij .env (opis w pliku)
   ```
4. **Pierwsze uruchomienie:**
   ```bash
   .venv/bin/python caller.py
   ```
   Program poprosi o numer Jarvisa i kod z Telegrama. Sesja zapisze się w `caller/jarvis.session`. Ten plik to klucz do konta: nie wysyłaj go nikomu, a `.gitignore` trzyma go poza repo. Na końcu program wypisze `CALLER_CHAT_ID dla Vercela: …`.
5. **Vercel** → Settings → Environment Variables: dodaj `CALLER_CHAT_ID` = ta liczba → Redeploy.
6. **Test:** otwórz `/api/tick?key=KEY&send=call`. Telefon powinien zadzwonić z konta Jarvisa. W odpowiedzi `online: true` oznacza, że puls działa. W bocie `/help` pokazuje „✅ Dzwonienie (Mac online…)”.

## Etap B: rozmowa na żywo (opcjonalnie)

Po odebraniu Jarvis nie puszcza nagrania, tylko rozmawia (Gemini Live, jak kula w aplikacji). Mówi przypomnienie i słucha. Możesz powiedzieć:
- „przypomnij mi za 10 minut” → nowe przypomnienie w kalendarzu;
- „co mam potem?”, „jaka pogoda?”, „jakie tematy w tym tygodniu?”;
- „dzięki, to wszystko” → Jarvis się żegna i rozłącza.

Jak włączyć:
1. Wymyśl losowy ciąg (min. 16 znaków, np. z `openssl rand -hex 24`). Wpisz go jako `CALLER_SECRET` w Vercelu (Settings → Environment Variables), potem Redeploy.
2. W `caller/.env` ustaw `LIVE_CALLS=1`, `JARVIS_URL=https://jarvis-yr5y.vercel.app` i ten sam `CALLER_SECRET`.
3. `.venv/bin/pip install -r requirements.txt` (dochodzi `numpy`), potem uruchom program ponownie. Przy starcie wypisze „🗣 Rozmowa na żywo: włączona”.

Klucz Gemini zostaje w Vercelu: Mac dostaje tylko jednorazowy token na jedną rozmowę. Z `CALLER_SECRET` Mac ma dostęp wyłącznie do konfiguracji rozmowy i narzędzi (`/api/app` `a=live` i `a=tool`). Do reszty aplikacji nie wejdzie. Dźwięk rozmowy trafia do Google (Gemini Live), tak jak w aplikacji.

Rozmowa kończy się, gdy się pożegnasz, rozłączysz, po 45 s ciszy albo po 10 min. Jeśli Live nie ruszy (model, token, sieć), Jarvis puszcza nagranie jak w etapie A. W logu widać wtedy `rozmowa na żywo niedostępna (…)`, a w raporcie do bota `ok … nagranie (Live: …)`.

## Na co dzień

- Program musi działać: okno Terminala z `caller.py` otwarte, a Mac nieuśpiony. Uśpienie można wyłączyć w Ustawieniach → Ekran blokady / Energia albo uruchamiać program przez `caffeinate -i .venv/bin/python caller.py`.
- `CALLS=0` w Vercelu wyłącza dzwonienie bez wyłączania programu.
- Polecenia starsze niż 10 min (np. po wybudzeniu Maca) nie dzwonią. Program zgłasza je jako `error`, a bot wysyła głosówkę.

### Autostart (opcjonalnie, `launchd`)

Plik `~/Library/LaunchAgents/pl.jarvis.caller.plist` (podmień ścieżki):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>pl.jarvis.caller</string>
  <key>ProgramArguments</key><array>
    <string>/ŚCIEŻKA/Jarvis/caller/.venv/bin/python</string>
    <string>/ŚCIEŻKA/Jarvis/caller/caller.py</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>/tmp/jarvis-caller.log</string>
  <key>StandardOutPath</key><string>/tmp/jarvis-caller.log</string>
</dict></plist>
```

Włączenie: `launchctl load ~/Library/LaunchAgents/pl.jarvis.caller.plist`. Logi są w `/tmp/jarvis-caller.log`. **Pierwsze logowanie (krok 4) zrób ręcznie w Terminalu**, bo `launchd` nie zapyta o kod.

## Testy

```bash
.venv/bin/python -m unittest discover -s tests   # formaty, dźwięk i rozmowa na udawanym serwerze – bez Telegrama i Google
```

## Niezweryfikowane

- Etap B: most dźwięku jest zrobiony według oficjalnych przykładów `py-tgcalls` (`frame_sending`, `bridged_calls`: ramki 10 ms, 48 kHz). Rozmowa jest przetestowana tylko na udawanym serwerze. Format Gemini Live jest ten sam co w aplikacji (dokumentacja z 2025). Echo, opóźnienie i działanie przerywania sprawdzisz dopiero na żywo. Jeśli Jarvis „słyszy sam siebie”, napisz – dodamy wyciszanie mikrofonu, gdy Jarvis mówi.

- Prawdziwego połączenia nie dało się sprawdzić bez konta Jarvisa. Kod opiera się na źródłach `py-tgcalls` 3.0.0 (`play()` z `CallConfig` dla prywatnych połączeń, wyjątki `TimedOutAnswer`/`CallDeclined`/`CallBusy`). Importy i rejestracja handlerów działają, ale samo dzwonienie testujesz Ty.
- Nie wiem, czy Telegram ogranicza połączenia z bardzo nowych kont. Jeśli pierwsze testy nie dzwonią, warto dać kontu kilka dni „normalnego życia”.
- `ntgcalls` ma gotową paczkę dla Maca z Apple Silicon (sprawdzone dla Pythona 3.13), ale samej instalacji na Macu nie testowałem. Jeśli `pip install` się wyłoży, wklej błąd.
