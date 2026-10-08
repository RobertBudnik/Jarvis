// Aplikacja Jarvisa na telefon (jarvis/app/ – strona dodawana do ekranu początkowego iPhone'a).
// Jeden endpoint na wszystko (limit funkcji na darmowym Vercelu), akcja w parametrze `a`:
//   GET  ?a=login&t=…   – link z Telegrama (/app) → ciasteczko sesji → przekierowanie do /app/
//   POST {a:"login",code} – logowanie 8-znakowym kodem z tej samej wiadomości
//   POST {a:"logout"}
//   GET  ?a=dashboard   – pogoda, plan dnia, przypięty research, status konfiguracji
//   POST {a:"talk", text? | audio?:{base64,mime}, context?} – rozmowa: Gemini → odpowiedź (+ głos na głos)
//   POST {a:"action", what:"brief"|"tomorrow"}
//   POST {a:"undo", undo:"<id>:<start>"}
//   GET  ?a=live[&check=1] – rozmowa na żywo: model + jednorazowy token + konfiguracja · POST {a:"tool", name, args}
//   GET  ?a=settings · POST {a:"saveSettings", changes:{…}} · POST {a:"voiceSample", voice} · POST {a:"clear"}
// Dostęp tylko z ważną sesją (HMAC z CRON_SECRET) – aplikacja widzi kalendarz Roberta.
// Wyjątek: program „Jarvis dzwoni” na Macu (etap B) – tylko live i tool, nagłówek X-Jarvis-Caller = CALLER_SECRET;
// GET ?a=live&call=<treść przypomnienia> = tryb połączenia (Jarvis zaczyna od przypomnienia, ma narzędzie end_call).
import { env } from "../lib/env.js";
import { checkLoginCode, checkLoginToken, checkSession, LOGOUT_COOKIE, readCookie, sessionCookie, sessionToken } from "../lib/session.js";
import { polishDateLabel, warsawDate } from "../lib/time.js";
import { getPinnedMessage, parsePinnedResearch } from "../lib/telegram.js";
import { helpConfigFromEnv, htmlToText } from "../lib/messages.js";
import { cleanForSpeech } from "../lib/spoken.js";
import { synthesize } from "../lib/tts.js";
import { gatherBrief } from "../lib/gather.js";
import { analyzeMessage, loadMemory, remember, undoLastReminder, weatherFor, webResearch, briefParts, clearChat, loadSettings, planFor, researchParts, saveReminder, storeSettings, telegram, undoReminder } from "./_jarvis.js";
import { currentSettings, SETTINGS, validateSetting, VOICES } from "../lib/settings.js";
import { fetchWeather, geocodeCity } from "../lib/weather.js";
import { createLiveToken, listModels, liveSetup, liveSystemPrompt, LIVE_WS, pickLiveModel } from "../lib/live.js";
import { callerAccess } from "../lib/caller.js";

const MAX_AUDIO_BASE64 = 4_000_000; // ~3 MB nagrania (limit żądania Vercela to 4,5 MB)

function reply(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
}

function tomorrow(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Głos odpowiedzi – błąd TTS nie psuje odpowiedzi (aplikacja pokaże sam tekst). */
async function speak(text: string, voice?: string, force = false): Promise<string | null> {
  if ((!force && process.env.VOICE_MESSAGES === "0") || !text.trim()) return null;
  try {
    const tts = await synthesize({ apiKey: env("GEMINI_API_KEY"), text, voice: voice || process.env.TTS_VOICE, style: process.env.TTS_STYLE, model: process.env.TTS_MODEL });
    return Buffer.from(tts.mp3).toString("base64");
  } catch (e) {
    console.error(e);
    return null;
  }
}

async function dashboard(now: Date) {
  const [brief, pinned] = await Promise.all([
    gatherBrief(now),
    getPinnedMessage({ token: env("TELEGRAM_BOT_TOKEN"), chatId: env("TELEGRAM_CHAT_ID") }).catch(() => null),
  ]);
  return { ...brief, research: parsePinnedResearch(pinned), config: helpConfigFromEnv(process.env) };
}

async function talk(body: any, now: Date, tm: Record<string, string | number>) {
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 2000) : "";
  const audio = body.audio && typeof body.audio.base64 === "string" && typeof body.audio.mime === "string"
    ? { base64: body.audio.base64, mime: body.audio.mime.split(";")[0] } : undefined;
  if (!text && !audio) return reply(400, { error: "pusta wiadomość" });
  if (audio && audio.base64.length > MAX_AUDIO_BASE64) return reply(413, { error: "Nagranie jest za długie – spróbuj krócej." });
  const context = typeof body.context === "string" && body.context.trim() ? body.context.slice(0, 1500) : null;

  const mem = await loadMemory(now);
  const analysis = await analyzeMessage({ text: audio ? null : text, audio, context, now, tm, memory: mem.memory });
  const intent = analysis.intent;
  let out: { text: string; spoken?: string; undo?: string } = { text: "" };
  let extra: Record<string, unknown> = {};
  switch (intent.intent) {
    case "reminder": {
      const saved = await saveReminder({ key: now.getTime(), date: intent.date, time: intent.time, text: intent.text, now });
      if (!saved.ok) { out = { text: htmlToText(saved.reason) }; break; }
      const when = `${saved.dateLabel}, ${intent.time}`;
      out = {
        text: `Zapisane${saved.duplicate ? " (już było)" : ""}: ${when} – ${intent.text}.${saved.soon ? " Uwaga: Google odświeża kalendarz z opóźnieniem – przypomnienie za mniej niż godzinę może nie dojść." : ""}`,
        spoken: `Zapisane. ${saved.dateLabel}, o ${intent.time.replace(/^0/, "")}: ${intent.text}.`,
        undo: saved.undo,
      };
      extra = { lastReminder: { undo: saved.undo, text: intent.text, at: now.getTime() } };
      break;
    }
    case "ask_time": case "chat": out = { text: intent.reply }; break;
    case "plan": out = { text: htmlToText(await planFor(intent.date)) }; break;
    case "brief": { const b = await briefParts(now); out = { text: htmlToText(b.html), spoken: b.spoken }; break; }
    case "research": out = { text: htmlToText((await researchParts(now, warsawDate(now))).html) }; break;
    case "web": { const w = await webResearch(intent.query, now); out = { text: htmlToText(w.html), spoken: w.spoken }; break; }
    case "weather": out = { text: htmlToText(await weatherFor(intent.date, now)) }; break;
    case "undo": out = { text: await undoLastReminder(mem.lastReminder) }; break;
    case "help": out = { text: "Pisz albo mów normalnie: przypomnienia, plan dnia, pogoda, brief, tematy tygodnia, wyszukiwanie w internecie. Pamiętam ostatnie wiadomości przez 30 minut." }; break;
    case "app": out = { text: "Już jesteś w aplikacji 🙂" }; break;
    case "clear": out = { text: "Czat Telegrama wyczyścisz w Ustawieniach → „Wyczyść czat teraz”." }; break;
    case "setting": out = { text: "To ustawienie zmienisz w zakładce Ustawienia (albo napisz to samo do mnie na Telegramie – tam potwierdzisz przyciskiem)." }; break;
  }
  await remember(mem.memory, analysis.heard || text || "(nagranie)", out.text, now, extra).catch((e) => console.error("pamięć:", e));
  const voice = audio || body.voice === true ? await speak(out.spoken ?? cleanForSpeech(out.text)) : null;
  return reply(200, { heard: analysis.heard, intent: intent.intent, text: out.text, undo: out.undo ?? null, audio: voice, via: analysis.via ?? null });
}

// ---------- rozmowa na żywo (Gemini Live) ----------

const LIVE_SILENCE_MS = 45_000;
let liveModelCache: { at: number; model: string | null } | null = null;

async function liveModel(): Promise<string | null> {
  if (process.env.GEMINI_LIVE_MODEL?.trim()) return process.env.GEMINI_LIVE_MODEL.trim();
  if (!liveModelCache || Date.now() - liveModelCache.at > 10 * 60_000) {
    liveModelCache = { at: Date.now(), model: pickLiveModel(await listModels(env("GEMINI_API_KEY"))) };
  }
  return liveModelCache.model;
}

/** Konfiguracja + jednorazowy token dla jednej rozmowy. `check` = tylko czy Live jest dostępne (bez tokenu). */
async function live(check: boolean, now: Date, call: string | null = null) {
  let model: string | null;
  try { model = await liveModel(); }
  catch (e) { return reply(200, { available: false, reason: e instanceof Error ? e.message : String(e) }); }
  if (!model) return reply(200, { available: false, reason: "Twój klucz Gemini nie ma modelu do rozmowy na żywo." });
  if (check) return reply(200, { available: true, model });
  let token: string;
  try { token = await createLiveToken(env("GEMINI_API_KEY"), now.getTime()); }
  catch (e) { return reply(200, { available: false, model, reason: e instanceof Error ? e.message : String(e) }); }
  const tz = { timeZone: "Europe/Warsaw" } as const;
  const s = currentSettings(process.env);
  const system = liveSystemPrompt({
    userName: s.userName, city: s.city,
    nowLabel: new Intl.DateTimeFormat("pl-PL", { ...tz, hour: "2-digit", minute: "2-digit" }).format(now),
    weekday: new Intl.DateTimeFormat("pl-PL", { ...tz, weekday: "long" }).format(now),
    today: warsawDate(now),
    call,
  });
  return reply(200, {
    available: true, model,
    wsUrl: `${LIVE_WS}?access_token=${encodeURIComponent(token)}`,
    setup: liveSetup({ model, voice: s.voice, system, phone: !!call }),
    silenceMs: LIVE_SILENCE_MS,
  });
}

/** Narzędzia wywoływane przez Jarvisa w trakcie rozmowy na żywo. Wynik wraca do modelu jako JSON. */
async function tool(name: string, args: any, now: Date): Promise<Record<string, unknown>> {
  switch (name) {
    case "save_reminder": {
      const date = String(args?.date ?? ""), time = String(args?.time ?? "").replace(/^(\d):/, "0$1:"), text = String(args?.text ?? "").trim().slice(0, 200);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !text) return { ok: false, reason: "Potrzebuję dnia (YYYY-MM-DD), godziny (HH:MM) i treści." };
      const saved = await saveReminder({ key: now.getTime(), date, time, text, now });
      if (!saved.ok) return { ok: false, reason: htmlToText(saved.reason) };
      return { ok: true, saved: `${saved.dateLabel}, ${time} – ${text}`, undo: saved.undo, duplicate: saved.duplicate };
    }
    case "undo_reminder": {
      const m = String(args?.undo ?? "").match(/^([a-v0-9]{5,60})(?::(\d{9,11}))?$/);
      if (!m) return { ok: false, reason: "Nieznane przypomnienie." };
      await undoReminder({ id: m[1], start: m[2] ? new Date(Number(m[2]) * 1000) : null });
      return { ok: true };
    }
    case "day_plan": {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(args?.date)) ? String(args.date) : warsawDate(now);
      return { plan: htmlToText(await planFor(date)) };
    }
    case "weather": {
      const w = await fetchWeather(process.env.WEATHER_LAT || "52.4064", process.env.WEATHER_LON || "16.9252");
      return { city: process.env.WEATHER_CITY || "Poznań", ...w };
    }
    case "research": {
      const pinned = await getPinnedMessage({ token: env("TELEGRAM_BOT_TOKEN"), chatId: env("TELEGRAM_CHAT_ID") }).catch(() => null);
      return { research: parsePinnedResearch(pinned) ?? "Brak przypiętego researchu." };
    }
    default:
      return { ok: false, reason: `nieznane narzędzie ${name}` };
  }
}

/** Zapis zmian z ekranu ustawień: walidacja każdego pola, miasto → współrzędne, zapis w skrypcie. */
async function saveSettingsChanges(changes: unknown) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) return reply(400, { error: "brak zmian" });
  const clean: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [key, value] of Object.entries(changes as Record<string, unknown>)) {
    if (key === "lat" || key === "lon" || !SETTINGS[key]) { errors[key] = "nie można zmienić"; continue; }
    if (value === null) { clean[key] = null; if (key === "city") { clean.lat = null; clean.lon = null; } continue; } // powrót do wartości z Vercela
    const v = validateSetting(key, value);
    if (!v.ok) { errors[key] = v.error; continue; }
    if (key === "city") {
      const place = await geocodeCity(v.value).catch(() => null);
      if (!place) { errors.city = "nie znalazłem takiego miasta"; continue; }
      clean.city = place.name; clean.lat = Number(place.lat.toFixed(4)); clean.lon = Number(place.lon.toFixed(4));
      continue;
    }
    clean[key] = key === "voiceMessages" || key === "cleanup" ? v.value === "1" : ["researchDay", "leadMinutes"].includes(key) ? Number(v.value) : v.value;
  }
  if (Object.keys(errors).length) return reply(400, { error: Object.values(errors)[0], errors });
  await storeSettings(clean);
  return reply(200, { ok: true, settings: currentSettings(process.env) });
}

async function action(what: string, now: Date) {
  if (what === "brief") {
    const b = await briefParts(now);
    return reply(200, { text: htmlToText(b.html), audio: await speak(b.spoken) });
  }
  if (what === "tomorrow") {
    const day = tomorrow(warsawDate(now));
    return reply(200, { text: htmlToText(await planFor(day)), label: polishDateLabel(new Date(now.getTime() + 86_400_000)) });
  }
  return reply(400, { error: "nieznana akcja" });
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const secret = env("CRON_SECRET");
  const a = url.searchParams.get("a");
  if (a === "login") {
    if (!checkLoginToken(secret, url.searchParams.get("t"))) {
      return new Response(null, { status: 302, headers: { location: "/app/?login=expired", "cache-control": "no-store" } });
    }
    return new Response(null, { status: 302, headers: { location: "/app/", "set-cookie": sessionCookie(sessionToken(secret)), "cache-control": "no-store" } });
  }
  const viaCaller = callerAccess(a, request.headers.get("x-jarvis-caller"), process.env.CALLER_SECRET);
  if (!viaCaller && !checkSession(secret, readCookie(request.headers.get("cookie")))) return reply(401, { error: "unauthorized" });
  await loadSettings();
  if (viaCaller) return await live(false, new Date(), url.searchParams.get("call")?.trim().slice(0, 500) || null);
  if (a === "session") return reply(200, { ok: true });
  if (a === "settings") {
    const { stored } = await loadSettings();
    return reply(200, { settings: currentSettings(process.env), voices: VOICES, stored });
  }
  if (a === "dashboard") return reply(200, await dashboard(new Date()));
  if (a === "live") return await live(url.searchParams.get("check") === "1", new Date());
  return reply(400, { error: "nieznana akcja" });
}

export async function POST(request: Request): Promise<Response> {
  const secret = env("CRON_SECRET");
  const body: any = await request.json().catch(() => ({}));
  if (body.a === "login") {
    if (!checkLoginCode(secret, body.code)) return reply(401, { error: "Zły albo wygasły kod – napisz /app do bota po nowy." });
    return reply(200, { ok: true }, { "set-cookie": sessionCookie(sessionToken(secret)) });
  }
  if (body.a === "logout") return reply(200, { ok: true }, { "set-cookie": LOGOUT_COOKIE });
  const viaCaller = callerAccess(body.a, request.headers.get("x-jarvis-caller"), process.env.CALLER_SECRET);
  if (!viaCaller && !checkSession(secret, readCookie(request.headers.get("cookie")))) return reply(401, { error: "unauthorized" });

  await loadSettings();
  const now = new Date();
  const started = Date.now();
  const tm: Record<string, string | number> = { jarvis: "timing", kind: `app-${body.a}` };
  try {
    if (body.a === "talk") return await talk(body, now, tm);
    if (body.a === "action") return await action(String(body.what), now);
    if (body.a === "saveSettings") return await saveSettingsChanges(body.changes);
    if (body.a === "tool") { tm.tool = String(body.name); return reply(200, { result: await tool(String(body.name), body.args, now) }); }
    if (body.a === "voiceSample") {
      const voice = (VOICES as readonly string[]).includes(String(body.voice)) ? String(body.voice) : undefined;
      const audio = await speak(`Dzień dobry, tu Jarvis. Tak brzmi głos ${voice ?? "domyślny"}.`, voice, true);
      return audio ? reply(200, { audio }) : reply(502, { error: "Nie udało się wygenerować próbki głosu." });
    }
    if (body.a === "clear") {
      const sent = await telegram("🧹", false);
      if (!("sent" in sent)) throw new Error("nie udało się wysłać wiadomości do Telegrama");
      const r = await clearChat(sent.sent);
      return reply(200, { ok: true, text: r.keptBrief ? "Czat wyczyszczony – został poranny brief i przypięty research." : "Czat wyczyszczony – został przypięty research (brief zapamiętam od następnego poranka)." });
    }
    if (body.a === "undo") {
      const m = String(body.undo ?? "").match(/^([a-v0-9]{5,60})(?::(\d{9,11}))?$/);
      if (!m) return reply(400, { error: "zły identyfikator" });
      await undoReminder({ id: m[1], start: m[2] ? new Date(Number(m[2]) * 1000) : null });
      return reply(200, { ok: true, text: "Cofnięte – usunąłem to przypomnienie z kalendarza." });
    }
    return reply(400, { error: "nieznana akcja" });
  } catch (e) {
    console.error(e);
    const status = (e as { status?: number })?.status;
    const msg = status === 503 || status === 429 ? "Gemini jest teraz przeciążony – spróbuj za chwilę." : `Coś poszło nie tak: ${e instanceof Error ? e.message : e}`;
    return reply(502, { error: msg });
  } finally {
    tm.total = Date.now() - started;
    console.log(JSON.stringify(tm));
  }
}

