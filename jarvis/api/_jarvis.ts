// Wspólne kroki dla /api/tick (cron) i /api/telegram-webhook (rozmowa).
// Plik zaczyna się od „_”, więc Vercel nie wystawia go jako endpointu.
import { env } from "../lib/env.js";
import { gatherBrief } from "../lib/gather.js";
import { fetchEvents } from "../lib/calendar.js";
import { polishDateLabel, warsawToUtc } from "../lib/time.js";
import { fetchNews, parseFeedList } from "../lib/news.js";
import { pickTopics } from "../lib/gemini.js";
import { briefMessage, planMessage, researchMessage } from "../lib/messages.js";
import { deleteMessages, getPinnedId, pinOnly, sendTelegram, sendVoice, type InlineKeyboard } from "../lib/telegram.js";
import { idsToDelete } from "../lib/cleanup.js";
import { spokenBrief } from "../lib/spoken.js";
import { synthesize } from "../lib/tts.js";

export const geminiModel = () => env("GEMINI_MODEL", "gemini-3.5-flash");
/** Model do rozmowy (może być szybszy/lżejszy niż do researchu); domyślnie ten sam co GEMINI_MODEL. */
export const chatModel = () => process.env.GEMINI_CHAT_MODEL?.trim() || geminiModel();

type Extra = { replyTo?: number; keyboard?: InlineKeyboard };

export function telegram(html: string, dry: boolean, extra: Extra = {}) {
  if (dry) return Promise.resolve({ dry: true, html });
  return sendTelegram({ token: env("TELEGRAM_BOT_TOKEN"), chatId: env("TELEGRAM_CHAT_ID"), html, ...extra }).then((id) => ({ sent: id }));
}

const voiceEnabled = () => process.env.VOICE_MESSAGES !== "0";

/** Głosówka z tekstem w podpisie; przy błędzie TTS/sendVoice – zwykły tekst. */
export async function voiceOrText(html: string, spoken: string, dry: boolean, voice?: string, extra: Extra = {}) {
  if (!voiceEnabled()) return { mode: "text", ...(await telegram(html, dry, extra)) };
  if (dry) return { mode: "voice", dry: true, html, spoken };
  try {
    const tts = await synthesize({
      apiKey: env("GEMINI_API_KEY"),
      text: spoken,
      voice: voice || process.env.TTS_VOICE,
      style: process.env.TTS_STYLE,
      model: process.env.TTS_MODEL,
    });
    const sent = await sendVoice({ token: env("TELEGRAM_BOT_TOKEN"), chatId: env("TELEGRAM_CHAT_ID"), mp3: tts.mp3, html, seconds: tts.seconds, ...extra });
    return { mode: "voice", via: tts.via, seconds: tts.seconds, sent };
  } catch (e) {
    console.error(e);
    return { mode: "text", ttsError: String(e instanceof Error ? e.message : e), ...(await telegram(html, dry, extra)) };
  }
}

export async function briefParts(now: Date): Promise<{ html: string; spoken: string }> {
  const b = await gatherBrief(now);
  return { html: briefMessage(b), spoken: spokenBrief(b) };
}

export async function researchParts(now: Date, today: string) {
  const { items, failed } = await fetchNews(parseFeedList(process.env.NEWS_FEEDS), now);
  const topics = await pickTopics({ apiKey: env("GEMINI_API_KEY"), model: geminiModel(), items, today });
  return { articles: items.length, topics, html: researchMessage(topics, failed) };
}

/** Plan dnia z CALENDAR_ICS_URL dla dowolnej daty ("YYYY-MM-DD"). */
export async function planFor(date: string): Promise<string> {
  const icsUrl = process.env.CALENDAR_ICS_URL;
  if (!icsUrl) return "📅 Kalendarz nie jest podłączony (brak CALENDAR_ICS_URL).";
  const events = await fetchEvents(icsUrl, date);
  return planMessage(polishDateLabel(warsawToUtc(date, "12:00")), events);
}

/** Research z przypięciem (najnowszy research zawsze przypięty – czyszczenie go omija). */
export async function sendResearch(now: Date, today: string, dry: boolean, replyTo?: number) {
  const r = await researchParts(now, today);
  const sent = await telegram(r.html, dry, { replyTo });
  let pinned: boolean | string = false;
  if (!dry && "sent" in sent && sent.sent && r.topics.length) {
    try { await pinOnly({ token: env("TELEGRAM_BOT_TOKEN"), chatId: env("TELEGRAM_CHAT_ID"), messageId: sent.sent }); pinned = true; }
    catch (e) { console.error(e); pinned = `błąd przypięcia: ${e instanceof Error ? e.message : e}`; }
  }
  return { articles: r.articles, topics: r.topics, pinned, ...sent };
}

/** Usuwa wiadomości sprzed `beforeId` (oprócz przypiętej), maks. CLEANUP_DEPTH wstecz. */
export async function cleanupBefore(beforeId: number) {
  const token = env("TELEGRAM_BOT_TOKEN"), chatId = env("TELEGRAM_CHAT_ID");
  const pinned = await getPinnedId({ token, chatId }).catch(() => null);
  const depth = Math.min(2000, Math.max(1, Number(env("CLEANUP_DEPTH", "500"))));
  const batches = idsToDelete(beforeId, [pinned], depth);
  const started = Date.now();
  const modes: string[] = [];
  let done = 0;
  for (const ids of batches) {
    if (Date.now() - started > 20_000) break; // limit czasu funkcji (brief też go zużywa)
    modes.push(await deleteMessages({ token, chatId, ids }));
    done++;
  }
  return { before: beforeId, depth, kept: pinned, batches: `${done}/${batches.length}`, modes: [...new Set(modes)] };
}
