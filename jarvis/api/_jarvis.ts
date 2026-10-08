// Wspólne kroki dla /api/tick (cron) i /api/telegram-webhook (rozmowa).
// Plik zaczyna się od „_”, więc Vercel nie wystawia go jako endpointu.
import { env } from "../lib/env.js";
import { gatherBrief } from "../lib/gather.js";
import { fetchEvents } from "../lib/calendar.js";
import { polishDateLabel, warsawDate, warsawToUtc } from "../lib/time.js";
import { fetchNews, parseFeedList } from "../lib/news.js";
import { mapTopics, pickTopics, topicsPrompt } from "../lib/gemini.js";
import { briefMessage, missedCallMessage, planMessage, researchMessage, weatherMessage, webResearchMessage, webSpoken } from "../lib/messages.js";
import { copyMessage, deleteMessages, escapeHtml, getPinnedId, pinOnly, sendTelegram, sendVoice, type InlineKeyboard } from "../lib/telegram.js";
import { idsToDelete } from "../lib/cleanup.js";
import { spokenBrief } from "../lib/spoken.js";
import { synthesize } from "../lib/tts.js";
import { deleteEvent, eventIdFor, insertEvent, parseServiceAccount } from "../lib/google.js";
import { addViaScript, deleteViaScript, readStore, saveToStore, scriptConfig } from "../lib/appscript.js";
import { applySettings, envDefaults } from "../lib/settings.js";
import { EXACT_MARK } from "../lib/calendar.js";
import { analyzeIntent, checkWhen, detectIntent, intentPrompt, type Analysis } from "../lib/assistant.js";
import { memoryPrompt, pushTurns, readLastReminder, readMemory, type LastReminder, type Turn } from "../lib/memory.js";
import { fetchWeather } from "../lib/weather.js";
import { chatModels, groqChat, groqConfigured, groqTranscribe, groqWebSearch, providerOrder, type Provider } from "../lib/groq.js";
import { callCaption, callerOnline, callId, callsEnabled, CALL_VALID_MS } from "../lib/caller.js";

export const geminiModel = () => env("GEMINI_MODEL", "gemini-3.8-flash");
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

// ---------- „Jarvis dzwoni” (program na Macu, folder caller/) ----------

const CAPTION_MAX = 1024;

/** Czy dzwonić zamiast wysyłać głosówkę: włączone (CALLER_CHAT_ID) i Mac wysłał ping w ciągu 3 min. */
export async function callerReady(now: Date): Promise<boolean> {
  if (!callsEnabled(process.env)) return false;
  const { state } = await loadSettings(true); // świeży puls, nie z 60-sekundowego cache
  return callerOnline(state.callerSeen, now);
}

/**
 * Polecenie „zadzwoń” na czat z kontem Jarvisa: głosówka (Gemini TTS) z podpisem „📞 CALL …”.
 * Błąd TTS → samo polecenie tekstem (Mac przeczyta je głosem systemowym).
 * Błąd wysyłki → zwykłe przypomnienie do Roberta (głosówka/tekst), jak bez dzwonienia.
 */
export async function callOrVoice(html: string, spoken: string, now: Date, index: number, dry: boolean) {
  const id = callId(now, index);
  const caption = callCaption({ id, until: new Date(now.getTime() + CALL_VALID_MS), html });
  if (dry) return { mode: "call", dry: true, id, caption, spoken };
  const token = env("TELEGRAM_BOT_TOKEN"), callerChat = env("CALLER_CHAT_ID");
  try {
    if (voiceEnabled() && caption.length <= CAPTION_MAX) {
      try {
        const tts = await synthesize({ apiKey: env("GEMINI_API_KEY"), text: spoken, voice: process.env.TTS_VOICE, style: process.env.TTS_STYLE, model: process.env.TTS_MODEL });
        const sent = await sendVoice({ token, chatId: callerChat, mp3: tts.mp3, html: caption, seconds: tts.seconds });
        return { mode: "call", id, via: tts.via, sent };
      } catch (e) { console.error("dzwonienie: TTS/sendVoice nieudane – polecenie tekstem", e); }
    }
    const sent = await sendTelegram({ token, chatId: callerChat, html: caption });
    return { mode: "call", id, via: "text", sent };
  } catch (e) {
    console.error(e);
    return { call: "failed", callError: String(e instanceof Error ? e.message : e), ...(await voiceOrText(html, spoken, false)) };
  }
}

/** Raport „nie odebrał / błąd” z Maca → przypomnienie na czacie Roberta (kopia głosówki albo tekst). */
export async function missedCall(result: "noanswer" | "error", command: { messageId: number; voice: boolean; text: string } | null) {
  const token = env("TELEGRAM_BOT_TOKEN"), chatId = env("TELEGRAM_CHAT_ID");
  const html = missedCallMessage(result, command?.text ?? "");
  if (command?.voice) {
    try { return { copied: await copyMessage({ token, fromChatId: env("CALLER_CHAT_ID"), messageId: command.messageId, chatId, captionHtml: html }) }; }
    catch (e) { console.error("dzwonienie: kopia głosówki nieudana – tekst", e); }
  }
  return telegram(html, false);
}

export async function briefParts(now: Date): Promise<{ html: string; spoken: string }> {
  const b = await gatherBrief(now);
  return { html: briefMessage(b), spoken: spokenBrief(b) };
}

export async function researchParts(now: Date, today: string) {
  const { items, failed } = await fetchNews(parseFeedList(process.env.NEWS_FEEDS), now);
  const { result: topics, via } = await withProviders("research", {
    gemini: () => pickTopics({ apiKey: env("GEMINI_API_KEY"), model: geminiModel(), items, today }),
    groq: async () => {
      if (!items.length) return [];
      const r = await groqChat({
        apiKey: env("GROQ_API_KEY"), models: chatModels(process.env), json: true, timeoutMs: 40_000,
        prompt: `${topicsPrompt(items, today)}\n\nOdpowiedz wyłącznie JSON-em: {"topics":[{"id":liczba,"title":"…","angle":"…"}]}`,
      });
      return mapTopics(r.text, items);
    },
  });
  return { articles: items.length, topics, via, html: researchMessage(topics, failed) };
}

// ---------- dostawcy AI: Gemini i Groq (kolejność z ustawień, drugi = zapas) ----------

/**
 * Wykonuje zadanie u głównego dostawcy (AI_PRIMARY), a przy jego błędzie (limit, przeciążenie, timeout…)
 * u drugiego. Brak klucza Groq = tylko Gemini, jak dawniej. Błąd obu → błąd głównego.
 */
export async function withProviders<T>(label: string, run: Record<Provider, () => Promise<T>>): Promise<{ result: T; via: Provider }> {
  const order = providerOrder(process.env);
  if (!order.length) throw new Error("Brak klucza AI (GEMINI_API_KEY albo GROQ_API_KEY)");
  let first: unknown = null;
  for (const p of order) {
    try { return { result: await run[p](), via: p }; }
    catch (e) {
      console.error(`${label}: ${p} zawiódł${order.length > 1 && p === order[0] ? " – próbuję drugiego dostawcy" : ""}`, e);
      first ??= e;
    }
  }
  throw first;
}

/** Research z internetu na żądanie (/szukaj, intencja „web”) – zawsze Groq (GPT-OSS + browser_search). */
export async function webResearch(query: string, now: Date) {
  if (!groqConfigured(process.env)) {
    return { html: "🔎 Wyszukiwanie w internecie wymaga klucza Groq (GROQ_API_KEY w Vercelu).", spoken: "Wyszukiwanie w internecie wymaga klucza Groq.", sources: 0 };
  }
  let r: Awaited<ReturnType<typeof groqWebSearch>>;
  try {
    r = await groqWebSearch({ apiKey: env("GROQ_API_KEY"), query, today: warsawDate(now), model: process.env.GROQ_SEARCH_MODEL?.trim() || undefined });
  } catch (e) {
    console.error("wyszukiwanie Groq:", e);
    const status = (e as { status?: number })?.status;
    const why = status === 429 ? "dzienny limit wyszukiwań się skończył – spróbuj później" : e instanceof Error ? e.message.replace(/^Groq: /, "").slice(0, 200) : String(e);
    return { html: `🔎 Nie udało się wyszukać (Groq: ${escapeHtml(why)}).`, spoken: "Nie udało się teraz wyszukać w internecie.", sources: 0, model: undefined };
  }
  return { html: webResearchMessage(query, r.text, r.sources), spoken: webSpoken(r.text), sources: r.sources.length, model: r.model };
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

/** Usuwa wiadomości sprzed `beforeId` (oprócz przypiętej i `keep`), maks. CLEANUP_DEPTH wstecz. */
export async function cleanupBefore(beforeId: number, keep: (number | null)[] = []) {
  const token = env("TELEGRAM_BOT_TOKEN"), chatId = env("TELEGRAM_CHAT_ID");
  const pinned = await getPinnedId({ token, chatId }).catch(() => null);
  const depth = Math.min(2000, Math.max(1, Number(env("CLEANUP_DEPTH", "500"))));
  const batches = idsToDelete(beforeId, [pinned, ...keep], depth);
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

// ---------- przypomnienia w kalendarzu (Telegram i aplikacja) ----------

/** Zapis do kalendarza: Apps Script (prostsza konfiguracja) albo konto serwisowe Google Cloud. */
export function calendarBackend() {
  const script = scriptConfig(process.env);
  if (script) return { kind: "script" as const, script };
  const saRaw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON, calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (saRaw && calendarId) return { kind: "sa" as const, sa: parseServiceAccount(saRaw), calendarId };
  return null;
}

export const NOT_CONFIGURED = "⚠️ Zapis do kalendarza nie jest skonfigurowany (APPS_SCRIPT_URL + APPS_SCRIPT_SECRET – instrukcja w README).";

export type SaveResult =
  | { ok: true; id: string; duplicate: boolean; at: Date; soon: boolean; dateLabel: string; undo: string }
  | { ok: false; reason: string };

/** Zapisuje „⏰ treść” o danej porze. `key` = unikalny numer (update_id z Telegrama albo znacznik czasu z aplikacji). */
export async function saveReminder(o: { key: number; date: string; time: string; text: string; now?: Date }): Promise<SaveResult> {
  const at = warsawToUtc(o.date, o.time);
  const when = checkWhen(at, o.now ?? new Date());
  if (!when.ok) return { ok: false, reason: `⚠️ ${when.reason}` };
  const cal = calendarBackend();
  if (!cal) return { ok: false, reason: NOT_CONFIGURED };
  const id = eventIdFor(o.key), title = `${EXACT_MARK} ${o.text}`;
  const saved = cal.kind === "script"
    ? { id, ...(await addViaScript(cal.script, { id, title, start: at })) }
    : await insertEvent({ sa: cal.sa, calendarId: cal.calendarId, id, title, date: o.date, time: o.time });
  return { ok: true, id: saved.id, duplicate: saved.duplicate, at, soon: when.soon, dateLabel: polishDateLabel(at), undo: `${saved.id}:${Math.round(at.getTime() / 1000)}` };
}

/** Usuwa przypomnienie dodane przez Jarvisa (przycisk „Cofnij”). */
export async function undoReminder(o: { id: string; start: Date | null }): Promise<void> {
  const cal = calendarBackend();
  if (!cal) throw new Error("brak konfiguracji kalendarza");
  if (cal.kind === "script") {
    if (!o.start) throw new Error("brak godziny wydarzenia – usuń je ręcznie w kalendarzu");
    await deleteViaScript(cal.script, { id: o.id, start: o.start });
  } else {
    await deleteEvent({ sa: cal.sa, calendarId: cal.calendarId, id: o.id });
  }
}

// ---------- analiza wiadomości (Telegram i aplikacja) ----------

/**
 * Tekst albo nagranie → intencja. Niepełna odpowiedź → druga, dokładniejsza analiza TEJ SAMEJ
 * wiadomości (z „myśleniem”), zamiast prosić Roberta o powtórzenie. Czasy kroków trafiają do `tm`.
 */
export async function analyzeMessage(o: {
  text: string | null; audio?: { base64: string; mime: string }; context: string | null; now: Date; tm: Record<string, string | number>;
  memory?: Turn[];
}): Promise<Analysis> {
  const tz = { timeZone: "Europe/Warsaw" } as const;
  const history = o.memory?.length ? memoryPrompt(o.memory, o.now.getTime()) : undefined;
  const nowLabel = new Intl.DateTimeFormat("pl-PL", { ...tz, hour: "2-digit", minute: "2-digit" }).format(o.now);
  const weekday = new Intl.DateTimeFormat("pl-PL", { ...tz, weekday: "long" }).format(o.now);
  const today = new Intl.DateTimeFormat("en-CA", { ...tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(o.now);
  const promptFor = (hint?: string, text: string | null = o.text) => intentPrompt({ nowLabel, today, weekday, context: o.context, text, hint, history });
  try {
    const { result, via } = await withProviders("rozmowa", {
      gemini: () => analyzeWithGemini(o, promptFor),
      groq: () => analyzeWithGroq(o, promptFor),
    });
    o.tm.via = via;
    o.tm.intent = result.intent.intent;
    return { ...result, via };
  } catch (e) {
    o.tm.intent = "error";
    throw e;
  }
}

/** Test Groq z przeglądarki (send=groq): analiza przykładowej wiadomości tylko przez Groq, bez wysyłania. */
export async function testGroqIntent(text: string, now: Date) {
  const tm: Record<string, string | number> = {};
  const tz = { timeZone: "Europe/Warsaw" } as const;
  const promptFor: PromptFor = (hint, t = text) => intentPrompt({
    nowLabel: new Intl.DateTimeFormat("pl-PL", { ...tz, hour: "2-digit", minute: "2-digit" }).format(now),
    weekday: new Intl.DateTimeFormat("pl-PL", { ...tz, weekday: "long" }).format(now),
    today: warsawDate(now), context: null, text: t, hint,
  });
  const analysis = await analyzeWithGroq({ text, tm }, promptFor);
  return { text, intent: analysis.intent, incomplete: analysis.incomplete, model: tm.groqModel, ms: tm.groq, retry: tm.retry ?? null };
}

type PromptFor = (hint?: string, text?: string | null) => string;
type AnalyzeInput = { text: string | null; audio?: { base64: string; mime: string }; tm: Record<string, string | number> };

/** Groq: głosówka → Whisper → tekst; potem Llama (70B, przy limicie 8B) zwraca ten sam JSON co Gemini. */
async function analyzeWithGroq(o: AnalyzeInput, promptFor: PromptFor): Promise<Analysis> {
  const apiKey = env("GROQ_API_KEY");
  let t = Date.now();
  let heard = "";
  if (o.audio) {
    heard = await groqTranscribe({ apiKey, audio: o.audio, model: process.env.GROQ_STT_MODEL?.trim() || undefined });
    o.tm.whisper = Date.now() - t;
    if (!heard) throw new Error("Groq Whisper: pusta transkrypcja");
  }
  const text = o.audio ? heard : o.text;
  const ask = async (hint?: string) => {
    const r = await groqChat({ apiKey, models: chatModels(process.env), prompt: promptFor(hint, text), json: true });
    o.tm.groqModel = r.model;
    return analyzeIntent(r.text, false);
  };
  t = Date.now();
  let analysis = await ask();
  o.tm.groq = Date.now() - t;
  if (analysis.incomplete) {
    o.tm.retry = analysis.incomplete;
    t = Date.now();
    const second = await ask(analysis.incomplete).catch((e) => { console.error(e); return null; });
    o.tm.groq2 = Date.now() - t;
    if (second && !second.incomplete) analysis = second;
  }
  return { ...analysis, heard };
}

async function analyzeWithGemini(o: AnalyzeInput, promptFor: PromptFor): Promise<Analysis> {
  let t = Date.now();
  try {
    let analysis = await detectIntent({ apiKey: env("GEMINI_API_KEY"), model: chatModel(), prompt: promptFor(), audio: o.audio });
    o.tm.gemini = Date.now() - t;
    if (analysis.incomplete) {
      o.tm.retry = analysis.incomplete;
      t = Date.now();
      const second = await detectIntent({ apiKey: env("GEMINI_API_KEY"), model: chatModel(), prompt: promptFor(analysis.incomplete), audio: o.audio, thinking: true })
        .catch((e) => { console.error(e); return null; });
      o.tm.gemini2 = Date.now() - t;
      if (second && (!second.incomplete || !analysis.heard)) analysis = { ...second, heard: second.heard || analysis.heard };
    }
    return analysis;
  } catch (e) {
    if (o.tm.gemini === undefined) o.tm.gemini = Date.now() - t;
    throw e;
  }
}

// ---------- pamięć rozmowy (Telegram + aplikacja, schowek Apps Script) ----------

/** Świeży odczyt pamięci i ostatniego przypomnienia (nie z 60-sekundowego cache – rozmowa idzie szybko). */
export async function loadMemory(now: Date): Promise<{ memory: Turn[]; lastReminder: LastReminder | null }> {
  const { state } = await loadSettings(true).catch(() => ({ state: {} as Record<string, unknown> }));
  return { memory: readMemory(state.chat, now.getTime()), lastReminder: readLastReminder(state.lastReminder, now.getTime()) };
}

/** Zapisuje wymianę (Robert → Jarvis) i ewentualnie inne pola stanu (np. lastReminder). Błąd tylko logujemy. */
export async function remember(memory: Turn[], robert: string, jarvis: string, now: Date, extra: Record<string, unknown> = {}): Promise<void> {
  const chat = pushTurns(memory, [{ who: "r", text: robert }, { who: "j", text: jarvis }], now.getTime());
  await storeState({ chat, ...extra });
}

/** Czyści pamięć rozmowy (/clear, „wyczyść czat”). */
export async function forgetMemory(): Promise<void> {
  await storeState({ chat: null, lastReminder: null });
}

/** Pogoda słowami: dziś albo jutro (date YYYY-MM-DD; puste = dziś). */
export async function weatherFor(date: string, now: Date): Promise<string> {
  const today = warsawDate(now);
  const tomorrow = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10) + 1)).toISOString().slice(0, 10);
  const day = !date || date === today ? 0 : date === tomorrow ? 1 : -1;
  if (day < 0) return "🌤 Prognozę mam na dziś i jutro – zapytaj o jeden z tych dni.";
  const w = await fetchWeather(process.env.WEATHER_LAT || "52.4064", process.env.WEATHER_LON || "16.9252", day);
  return weatherMessage({ label: day ? "Jutro" : "Dziś", city: process.env.WEATHER_CITY || "Poznań", w });
}

/** „Cofnij to” – usuwa ostatnie przypomnienie zapisane przez Jarvisa (z pamięci, max 30 min). */
export async function undoLastReminder(last: LastReminder | null): Promise<string> {
  if (!last) return "Nie mam czego cofnąć – w ostatnich 30 minutach nie zapisywałem przypomnienia.";
  const m = last.undo.match(/^([a-v0-9]{5,60})(?::(\d{9,11}))?$/);
  if (!m) return "Nie mam czego cofnąć.";
  await undoReminder({ id: m[1], start: m[2] ? new Date(Number(m[2]) * 1000) : null });
  await storeState({ lastReminder: null });
  return `↩️ Cofnięte – usunąłem z kalendarza: „${last.text}”.`;
}

// ---------- ustawienia z aplikacji (schowek Apps Script) ----------

const DEFAULTS = envDefaults(process.env); // zmienne z Vercela – wartości domyślne
let cache: { at: number; settings: Record<string, unknown>; state: Record<string, unknown> } | null = null;
const CACHE_MS = 60_000;

/**
 * Nakłada ustawienia z aplikacji na process.env (cache 60 s). Wołane na początku każdego endpointu.
 * Brak skryptu albo błąd → zostają zmienne z Vercela; nic się nie psuje.
 */
export async function loadSettings(force = false): Promise<{ settings: Record<string, unknown>; state: Record<string, unknown>; stored: boolean }> {
  const script = scriptConfig(process.env);
  if (!script) { applySettings(process.env, DEFAULTS, {}); return { settings: {}, state: {}, stored: false }; }
  if (force || !cache || Date.now() - cache.at > CACHE_MS) {
    try {
      const store = await readStore(script);
      cache = { at: Date.now(), ...store };
    } catch (e) {
      console.error("ustawienia: nie udało się odczytać – zostają wartości z Vercela", e);
      if (!cache) cache = { at: Date.now() - CACHE_MS + 10_000, settings: {}, state: {} }; // spróbuj ponownie za ~10 s
    }
  }
  applySettings(process.env, DEFAULTS, cache.settings);
  return { settings: cache.settings, state: cache.state, stored: true };
}

/** Zapis ustawień z aplikacji (już zwalidowanych) + natychmiastowe nałożenie. */
export async function storeSettings(changes: Record<string, unknown>): Promise<void> {
  const script = scriptConfig(process.env);
  if (!script) throw new Error("Zapis ustawień wymaga skryptu Apps Script (APPS_SCRIPT_URL + APPS_SCRIPT_SECRET).");
  const store = await saveToStore(script, "settings", changes);
  cache = { at: Date.now(), ...store };
  applySettings(process.env, DEFAULTS, cache.settings);
}

/** Mały stan Jarvisa (np. numer porannego briefu dla /clear). Błąd tylko logujemy. */
export async function storeState(changes: Record<string, unknown>): Promise<void> {
  const script = scriptConfig(process.env);
  if (!script) return;
  try {
    const store = await saveToStore(script, "state", changes);
    cache = { at: Date.now(), ...store };
  } catch (e) { console.error("stan: zapis nieudany", e); }
}

/**
 * /clear: czyści czat od `fromId` w dół (łącznie z nim), zostawia ostatni poranny brief i przypięty research.
 */
export async function clearChat(fromId: number) {
  await forgetMemory();
  const { state } = await loadSettings(true);
  const brief = Number(state.lastBriefId) || null;
  return { keptBrief: brief, ...(await cleanupBefore(fromId + 1, [brief])) };
}
