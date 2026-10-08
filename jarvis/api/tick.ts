// WERSJA DARMOWA. Wołane co 5 minut przez cron-job.org (darmowy).
// Przy każdym wywołaniu sprawdza, czy w bieżącym 5-minutowym oknie wypada:
//   • poranny brief (BRIEF_TIME), a zaraz po nim czyszczenie czatu (wszystko sprzed briefu oprócz przypiętego researchu; CLEANUP=0 wyłącza),
//   • przypomnienie REMINDER_LEAD_MINUTES (15) min przed wydarzeniem z kalendarza
//     (tytuł zaczynający się od „⏰” = przypomnienie dokładnie o godzinie wydarzenia),
//   • poniedziałkowy research AI + cyberbezpieczeństwo (RESEARCH_DAY, RESEARCH_TIME),
// i wysyła to na Telegram. Bez bazy danych: okno jest liczone z zegara, więc nic się nie dubluje.
//
// Autoryzacja: nagłówek "Authorization: Bearer CRON_SECRET" albo parametr ?key=CRON_SECRET.
// Testy:
//   /api/tick?key=...&dry=1              – pokaż, co by poszło teraz (nic nie wysyła)
//   /api/tick?key=...&send=brief         – wyślij brief teraz
//   /api/tick?key=...&send=research      – research teraz (&dry=1 = tylko podgląd)
//   /api/tick?key=...&send=test          – testowa wiadomość (sprawdzenie bota)
//   /api/tick?key=...&send=voice&voice=Kore – próbka głosu (głos opcjonalny, domyślnie TTS_VOICE)
//   /api/tick?key=...&send=cleanup       – wyczyść czat teraz (wysyła „🧹” i usuwa wszystko przed nim oprócz przypiętej)
//   /api/tick?key=...&send=setwebhook    – jednorazowo: podłącz rozmowę z Jarvisem (Telegram → /api/telegram-webhook)
//   /api/tick?key=...&send=call          – „Jarvis dzwoni”: testowe połączenie z Maca (&dry=1 = podgląd)
//   /api/tick?key=...&send=groq          – test Groq: przykładowa wiadomość → intencja (bez wysyłania; &text=… własna)
//   /api/tick?key=...&send=groq&web=temat – test wyszukiwania w internecie (Groq browser_search), bez wysyłania
//
// „Jarvis dzwoni” (CALLER_CHAT_ID, program caller/ na Macu): gdy Mac wysłał ping w ciągu 3 min,
// przypomnienia idą jako polecenie „zadzwoń” do konta Jarvisa; inaczej – głosówka jak zwykle.
//
// Brief i przypomnienia idą jako głosówka (Gemini TTS) z tekstem w podpisie.
// Błąd TTS albo VOICE_MESSAGES=0 → zwykła wiadomość tekstowa.
import { env, json } from "../lib/env.js";
import { safeEqual } from "../lib/auth.js";
import { inWindow, tickWindow, warsawDate, warsawToUtc, warsawWeekday } from "../lib/time.js";
import { dueReminders } from "../lib/calendar.js";
import { reminderMessage } from "../lib/messages.js";
import { setMyCommands, setWebhook } from "../lib/telegram.js";
import { MENU_COMMANDS } from "../lib/assistant.js";
import { spokenReminder } from "../lib/spoken.js";
import { briefParts, callerReady, callOrVoice, cleanupBefore, loadSettings, sendResearch, storeState, telegram, testGroqIntent, voiceOrText, webResearch } from "./_jarvis.js";
import { groqConfigured } from "../lib/groq.js";
import { htmlToText } from "../lib/messages.js";
import { callsEnabled } from "../lib/caller.js";

async function brief(now: Date, dry: boolean) {
  const b = await briefParts(now);
  return voiceOrText(b.html, b.spoken, dry);
}

async function voiceSample(voice: string | null, dry: boolean) {
  const name = (voice || process.env.TTS_VOICE || "Charon").replace(/[^A-Za-z-]/g, "").slice(0, 40) || "Charon";
  const html = `🔊 Próbka głosu: <b>${name}</b>`;
  return voiceOrText(html, "Dzień dobry, tu Jarvis. Tak brzmi mój głos. Jeśli Ci odpowiada, ustaw go w zmiennej TTS_VOICE.", dry, name);
}

async function research(now: Date, dry: boolean) {
  return sendResearch(now, warsawDate(now), dry);
}

const cleanupEnabled = () => process.env.CLEANUP !== "0";

/** Poranne czyszczenie: wszystko sprzed briefu (oprócz przypiętego researchu) znika. */
async function cleanup(briefId: number | null, dry: boolean) {
  if (dry) return { dry: true, note: "usunę wiadomości sprzed briefu (oprócz przypiętej), max CLEANUP_DEPTH wstecz" };
  if (!briefId) return { skipped: "brief nie został wysłany – nie czyszczę, żeby nie zostawić pustego czatu" };
  return cleanupBefore(briefId);
}

/** Ręczne czyszczenie (send=cleanup): wysyła „🧹”, żeby poznać bieżący numer wiadomości, i czyści wszystko przed nim. */
async function cleanupNow(dry: boolean) {
  if (dry) return cleanup(null, true);
  const sent = await telegram("🧹 Czat wyczyszczony.", false);
  if (!("sent" in sent)) throw new Error("nie udało się wysłać wiadomości 🧹");
  return cleanupBefore(sent.sent);
}

/** Jednorazowa rejestracja webhooka rozmowy (Telegram → /api/telegram-webhook) i menu komend. */
async function registerWebhook(origin: string, dry: boolean) {
  const url = `${origin}/api/telegram-webhook`;
  if (dry) return { dry: true, url };
  const info = await setWebhook({ token: env("TELEGRAM_BOT_TOKEN"), url, secret: env("TELEGRAM_WEBHOOK_SECRET") });
  // Menu komend to dodatek – jego błąd nie psuje podłączenia webhooka.
  const menu = await setMyCommands({ token: env("TELEGRAM_BOT_TOKEN"), commands: MENU_COMMANDS })
    .then(() => MENU_COMMANDS.map((c) => `/${c.command}`))
    .catch((e) => `błąd menu: ${e instanceof Error ? e.message : e}`);
  return { url, info, menu };
}

async function reminders(w: { start: Date; end: Date }, dry: boolean) {
  const icsUrl = process.env.REMINDERS_ICS_URL;
  if (!icsUrl) return { skipped: "brak REMINDERS_ICS_URL" };
  const res = await fetch(icsUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Kalendarz: HTTP ${res.status}`);
  const ics = await res.text();
  // Ile minut przed wydarzeniem przypominać (domyślnie 15); „⏰” na początku tytułu = dokładnie o czasie.
  // Wydarzenia całodniowe: przypomnienie o REMINDER_ALLDAY_TIME; puste = pomijaj (np. święta, urodziny).
  const due = dueReminders({
    ics,
    w,
    leadMinutes: Number(env("REMINDER_LEAD_MINUTES", "15")),
    allDayTime: process.env.REMINDER_ALLDAY_TIME?.trim() || null,
    toUtc: warsawToUtc,
    dateOf: warsawDate,
  });
  // Mac z programem „Jarvis dzwoni” działa → dzwonimy (on ponawia i w razie czego zgłasza „nie odebrał”).
  const call = due.length > 0 && await callerReady(new Date()).catch((e) => { console.error(e); return false; });
  const results = [];
  for (const [i, r] of due.entries()) {
    const html = reminderMessage(r.text, r.localTime, r.lead), spoken = spokenReminder(r.text, r.localTime, r.lead);
    results.push({ ...r, ...(call ? await callOrVoice(html, spoken, new Date(), i, dry) : await voiceOrText(html, spoken, dry)) });
  }
  return results;
}

/** Testowe połączenie (send=call) – idzie do Maca nawet, gdy puls jest stary (wtedy w odpowiedzi online: false). */
async function testCall(dry: boolean) {
  if (!callsEnabled(process.env)) return { skipped: "dzwonienie wyłączone – ustaw CALLER_CHAT_ID (i nie ustawiaj CALLS=0)" };
  const online = await callerReady(new Date());
  const html = "📞 <b>Test połączenia</b>\nTak brzmi telefon od Jarvisa.";
  return { online, ...(await callOrVoice(html, "Cześć, tu Jarvis. To testowe połączenie. Jeśli mnie słyszysz, wszystko działa.", new Date(), 0, dry)) };
}

/** Test Groq (send=groq) – nic nie wysyła na Telegram. */
async function testGroq(now: Date, text: string | null, web: string | null) {
  if (!groqConfigured(process.env)) return { skipped: "brak GROQ_API_KEY w Vercelu" };
  const started = Date.now();
  if (web) {
    const w = await webResearch(web.slice(0, 300), now);
    return { web, model: w.model, sources: w.sources, ms: Date.now() - started, text: htmlToText(w.html) };
  }
  return testGroqIntent((text || "przypomnij mi jutro o wpół do ósmej o kolokwium z sieci").slice(0, 500), now);
}

export async function GET(request: Request): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const secret = env("CRON_SECRET");
  const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!safeEqual(bearer, secret) && !safeEqual(q.get("key"), secret)) return json(401, { error: "unauthorized" });

  await loadSettings(); // ustawienia z aplikacji (godziny, głos…) nałożone na zmienne z Vercela
  const dry = q.get("dry") === "1";
  const send = q.get("send");
  const now = new Date();
  const w = tickWindow(now, Number(env("TICK_MINUTES", "5")));
  const today = warsawDate(w.start);

  const tasks: [string, () => Promise<unknown>][] = [];
  if (send === "test") tasks.push(["test", () => telegram("✅ Jarvis działa. Tu Twój bot.", dry)]);
  else if (send === "brief") tasks.push(["brief", () => brief(now, dry)]);
  else if (send === "voice") tasks.push(["voice", () => voiceSample(q.get("voice"), dry)]);
  else if (send === "research") tasks.push(["research", () => research(now, dry)]);
  else if (send === "cleanup") tasks.push(["cleanup", () => cleanupNow(dry)]);
  else if (send === "call") tasks.push(["call", () => testCall(dry)]);
  else if (send === "groq") tasks.push(["groq", () => testGroq(now, q.get("text"), q.get("web"))]);
  else if (send === "setwebhook") tasks.push(["setwebhook", () => registerWebhook(new URL(request.url).origin, dry)]);
  else {
    if (inWindow(warsawToUtc(today, env("BRIEF_TIME", "07:30")), w)) {
      // Najpierw brief (poznajemy jego numer), potem czyszczenie wszystkiego sprzed niego.
      let briefId: number | null = null;
      tasks.push(["brief", async () => { const r: any = await brief(now, dry); briefId = typeof r?.sent === "number" ? r.sent : null; if (briefId) await storeState({ lastBriefId: briefId }); return r; }]);
      if (cleanupEnabled()) tasks.push(["cleanup", () => cleanup(briefId, dry)]);
    }
    tasks.push(["reminders", () => reminders(w, dry)]);
    const isResearchDay = warsawWeekday(w.start) === Number(env("RESEARCH_DAY", "1"));
    if (isResearchDay && inWindow(warsawToUtc(today, env("RESEARCH_TIME", "08:00")), w)) tasks.push(["research", () => research(now, dry)]);
  }

  const results = [];
  for (const [step, run] of tasks) {
    try { results.push({ step, ok: true, detail: await run() }); }
    catch (e) { console.error(e); results.push({ step, ok: false, detail: String(e instanceof Error ? e.message : e) }); }
  }
  return json(results.every((r) => r.ok) ? 200 : 500, { window: { start: w.start, end: w.end }, dry, results });
}
