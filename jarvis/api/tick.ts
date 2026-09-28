// WERSJA DARMOWA. Wołane co 5 minut przez cron-job.org (darmowy).
// Przy każdym wywołaniu sprawdza, czy w bieżącym 5-minutowym oknie wypada:
//   • poranny brief (BRIEF_TIME),
//   • przypomnienie z kalendarza „Jarvis”,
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
//
// Brief i przypomnienia idą jako głosówka (Gemini TTS) z tekstem w podpisie.
// Błąd TTS albo VOICE_MESSAGES=0 → zwykła wiadomość tekstowa.
import { env, json } from "../lib/env.js";
import { safeEqual } from "../lib/auth.js";
import { gatherBrief } from "../lib/gather.js";
import { inWindow, tickWindow, warsawDate, warsawToUtc, warsawWeekday } from "../lib/time.js";
import { eventsForDay } from "../lib/calendar.js";
import { parseTag } from "../lib/reminders.js";
import { fetchNews, parseFeedList } from "../lib/news.js";
import { pickTopics } from "../lib/gemini.js";
import { briefMessage, reminderMessage, researchMessage } from "../lib/messages.js";
import { sendTelegram, sendVoice } from "../lib/telegram.js";
import { spokenBrief, spokenReminder } from "../lib/spoken.js";
import { synthesize } from "../lib/tts.js";

function telegram(html: string, dry: boolean) {
  if (dry) return Promise.resolve({ dry: true, html });
  return sendTelegram({ token: env("TELEGRAM_BOT_TOKEN"), chatId: env("TELEGRAM_CHAT_ID"), html }).then((id) => ({ sent: id }));
}

const voiceEnabled = () => process.env.VOICE_MESSAGES !== "0";

/** Głosówka z tekstem w podpisie; przy błędzie TTS/sendVoice – zwykły tekst. */
async function voiceOrText(html: string, spoken: string, dry: boolean, voice?: string) {
  if (!voiceEnabled()) return { mode: "text", ...(await telegram(html, dry)) };
  if (dry) return { mode: "voice", dry: true, html, spoken };
  try {
    const tts = await synthesize({
      apiKey: env("GEMINI_API_KEY"),
      text: spoken,
      voice: voice || process.env.TTS_VOICE,
      style: process.env.TTS_STYLE,
      model: process.env.TTS_MODEL,
    });
    const sent = await sendVoice({ token: env("TELEGRAM_BOT_TOKEN"), chatId: env("TELEGRAM_CHAT_ID"), mp3: tts.mp3, html, seconds: tts.seconds });
    return { mode: "voice", via: tts.via, seconds: tts.seconds, sent };
  } catch (e) {
    console.error(e);
    return { mode: "text", ttsError: String(e instanceof Error ? e.message : e), ...(await telegram(html, dry)) };
  }
}

async function brief(now: Date, dry: boolean) {
  const b = await gatherBrief(now);
  return voiceOrText(briefMessage(b), spokenBrief(b), dry);
}

async function voiceSample(voice: string | null, dry: boolean) {
  const name = (voice || process.env.TTS_VOICE || "Charon").replace(/[^A-Za-z-]/g, "").slice(0, 40) || "Charon";
  const html = `🔊 Próbka głosu: <b>${name}</b>`;
  return voiceOrText(html, "Dzień dobry, tu Jarvis. Tak brzmi mój głos. Jeśli Ci odpowiada, ustaw go w zmiennej TTS_VOICE.", dry, name);
}

async function research(now: Date, dry: boolean) {
  const { items, failed } = await fetchNews(parseFeedList(process.env.NEWS_FEEDS), now);
  const topics = await pickTopics({
    apiKey: env("GEMINI_API_KEY"),
    model: env("GEMINI_MODEL", "gemini-3.5-flash"),
    items,
    today: warsawDate(now),
  });
  return { articles: items.length, topics, ...(await telegram(researchMessage(topics, failed), dry)) };
}

async function reminders(w: { start: Date; end: Date }, dry: boolean) {
  const icsUrl = process.env.REMINDERS_ICS_URL;
  if (!icsUrl) return { skipped: "brak REMINDERS_ICS_URL" };
  const res = await fetch(icsUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Kalendarz: HTTP ${res.status}`);
  const ics = await res.text();
  // Ile minut przed wydarzeniem przypominać (domyślnie 15).
  const leadMs = Number(env("REMINDER_LEAD_MINUTES", "15")) * 60_000;
  // Wydarzenia całodniowe: przypomnienie o tej godzinie; puste = pomijaj (np. święta, urodziny).
  const allDay = process.env.REMINDER_ALLDAY_TIME?.trim() || null;
  // Szukamy wydarzeń, których START wypada w oknie przesuniętym o czas wyprzedzenia.
  // Okno może przechodzić przez północ – sprawdzamy oba dni.
  const shifted = { start: new Date(w.start.getTime() + leadMs), end: new Date(w.end.getTime() + leadMs) };
  const days = [...new Set([warsawDate(shifted.start), warsawDate(new Date(shifted.end.getTime() - 1))])];
  const due = [];
  for (const day of days) {
    for (const e of eventsForDay(ics, day)) {
      if (e.time) {
        if (inWindow(warsawToUtc(day, e.time), shifted)) due.push({ localTime: e.time, lead: leadMs / 60_000, text: parseTag(e.title).text });
      } else if (allDay && inWindow(warsawToUtc(day, allDay), w)) {
        due.push({ localTime: "cały dzień", lead: 0, text: parseTag(e.title).text });
      }
    }
  }
  const results = [];
  for (const r of due) {
    results.push({ ...r, ...(await voiceOrText(reminderMessage(r.text, r.localTime, r.lead), spokenReminder(r.text, r.localTime, r.lead), dry)) });
  }
  return results;
}

export async function GET(request: Request): Promise<Response> {
  const q = new URL(request.url).searchParams;
  const secret = env("CRON_SECRET");
  const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!safeEqual(bearer, secret) && !safeEqual(q.get("key"), secret)) return json(401, { error: "unauthorized" });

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
  else {
    if (inWindow(warsawToUtc(today, env("BRIEF_TIME", "07:30")), w)) tasks.push(["brief", () => brief(now, dry)]);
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
