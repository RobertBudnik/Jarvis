// Rozmowa z Jarvisem: Telegram wysyła tu każdą wiadomość do bota (webhook ustawiasz raz: /api/tick?key=...&send=setwebhook).
//   • tekst / głosówka → Gemini rozpoznaje intencję: przypomnienie, dopytanie o godzinę, plan dnia, brief, research albo rozmowa,
//   • przypomnienie → wydarzenie „⏰ …” w Google Calendar (konto serwisowe) + przycisk „Cofnij”,
//   • komendy bez AI: /plan (/dziś, „/plan jutro”), /jutro, /brief, /research (/tematy), /help (/start, /pomoc);
//     nieznana komenda → krótka lista dostępnych.
//   • research (komenda albo prośba) jest przypinany – poranne czyszczenie czatu go omija.
// Głosem odpowiadamy tylko na głos. Odpowiadamy wyłącznie na czat TELEGRAM_CHAT_ID.
// Zawsze zwracamy 200 (poza złym sekretem), żeby Telegram nie ponawiał w kółko tej samej wiadomości.
import { env, json } from "../lib/env.js";
import { safeEqual } from "../lib/auth.js";
import { polishDateLabel, warsawDate, warsawToUtc } from "../lib/time.js";
import { checkWhen, detectIntent, intentPrompt, readUpdate, replyMode, type Analysis, type Incoming, type Intent } from "../lib/assistant.js";
import { deleteEvent, eventIdFor, insertEvent, parseServiceAccount } from "../lib/google.js";
import { addViaScript, deleteViaScript, scriptConfig } from "../lib/appscript.js";
import { answerCallback, downloadFile, escapeHtml, removeKeyboard, sendTyping, type InlineKeyboard } from "../lib/telegram.js";
import { EXACT_MARK } from "../lib/calendar.js";
import { geminiErrorMessage, heardMessage, helpConfigFromEnv, helpMessage, reminderSavedMessage, unknownCommandMessage } from "../lib/messages.js";
import { cleanForSpeech } from "../lib/spoken.js";
import { briefParts, chatModel, planFor, sendResearch, telegram, voiceOrText } from "./_jarvis.js";

const token = () => env("TELEGRAM_BOT_TOKEN");
const chatId = () => env("TELEGRAM_CHAT_ID");

const UNDO_LABEL = "↩️ Cofnij";
const MAX_VOICE_SECONDS = 120;

function tomorrow(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Zapis do kalendarza: Apps Script (prostsza konfiguracja) albo konto serwisowe Google Cloud. */
function calendarBackend() {
  const script = scriptConfig(process.env);
  if (script) return { kind: "script" as const, script };
  const saRaw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON, calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (saRaw && calendarId) return { kind: "sa" as const, sa: parseServiceAccount(saRaw), calendarId };
  return null;
}

const NOT_CONFIGURED = "⚠️ Zapis do kalendarza nie jest skonfigurowany (APPS_SCRIPT_URL + APPS_SCRIPT_SECRET – instrukcja w README).";

/** Odpowiedź w tym samym trybie co wiadomość Roberta (głos na głos, tekst na tekst). */
async function answer(html: string, mode: "voice" | "text", replyTo?: number, spoken?: string, keyboard?: InlineKeyboard) {
  if (mode === "voice") return voiceOrText(html, spoken ?? cleanForSpeech(html), false, undefined, { replyTo, keyboard });
  return telegram(html, false, { replyTo, keyboard });
}

/** Czasy kroków jednej wiadomości (ms) – trafiają jedną linią do logów Vercela. */
type Timing = Record<string, string | number>;

async function handle(inc: Exclude<Incoming, { kind: "ignore" }>, tm: Timing): Promise<unknown> {
  const now = new Date();
  const today = warsawDate(now);

  if (inc.kind === "undo") {
    const cal = calendarBackend();
    if (!cal) return answerCallback({ token: token(), callbackId: inc.callbackId, text: "Brak konfiguracji kalendarza" });
    if (cal.kind === "script") {
      if (!inc.start) throw new Error("brak godziny wydarzenia w przycisku – usuń je ręcznie w kalendarzu");
      await deleteViaScript(cal.script, { id: inc.eventId, start: inc.start });
    } else {
      await deleteEvent({ sa: cal.sa, calendarId: cal.calendarId, id: inc.eventId });
    }
    await answerCallback({ token: token(), callbackId: inc.callbackId, text: "Cofnięte" });
    await removeKeyboard({ token: token(), chatId: chatId(), messageId: inc.messageId }).catch(() => undefined);
    return telegram("↩️ Cofnięte – usunąłem to przypomnienie z kalendarza.", false, { replyTo: inc.messageId });
  }

  if (inc.kind === "command") {
    switch (inc.command) {
      case "plan": return telegram(await planFor(today), false, { replyTo: inc.messageId });
      case "jutro": return telegram(await planFor(tomorrow(today)), false, { replyTo: inc.messageId });
      case "brief": { const b = await briefParts(now); return telegram(b.html, false, { replyTo: inc.messageId }); }
      case "research": {
        await sendTyping({ token: token(), chatId: chatId() });
        return sendResearch(now, today, false, inc.messageId);
      }
      case "help": return telegram(helpMessage(helpConfigFromEnv(process.env)), false, { replyTo: inc.messageId });
      case "unknown": return telegram(unknownCommandMessage(inc.raw), false, { replyTo: inc.messageId });
    }
  }

  // Tekst albo głos → Gemini.
  const mode = replyMode(inc.kind);
  if (inc.kind === "voice" && inc.duration > MAX_VOICE_SECONDS) {
    return answer(`⚠️ Nagranie jest za długie (max ${MAX_VOICE_SECONDS / 60} min). Spróbuj krócej.`, "text", inc.messageId);
  }
  // „pisze…” wysyłamy równolegle z pracą (bez czekania) – sendTyping nigdy nie rzuca błędem.
  const typing = sendTyping({ token: token(), chatId: chatId(), action: mode === "voice" ? "record_voice" : "typing" });
  const nowLabel = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit" }).format(now);
  const weekday = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", weekday: "long" }).format(now);
  const promptFor = (hint?: string) =>
    intentPrompt({ nowLabel, today, weekday, context: inc.context, text: inc.kind === "text" ? inc.text : null, hint });
  let t = Date.now();
  const audio = inc.kind === "voice" ? await downloadFile({ token: token(), fileId: inc.fileId }) : undefined;
  if (audio) tm.download = Date.now() - t;

  let analysis: Analysis;
  t = Date.now();
  try {
    analysis = await detectIntent({ apiKey: env("GEMINI_API_KEY"), model: chatModel(), prompt: promptFor(), audio });
    tm.gemini = Date.now() - t;
    // Niepełna odpowiedź → druga, dokładniejsza analiza TEJ SAMEJ wiadomości/głosówki (z „myśleniem”),
    // zamiast prosić Roberta o powtórzenie.
    if (analysis.incomplete) {
      tm.retry = analysis.incomplete;
      t = Date.now();
      const second = await detectIntent({ apiKey: env("GEMINI_API_KEY"), model: chatModel(), prompt: promptFor(analysis.incomplete), audio, thinking: true })
        .catch((e) => { console.error(e); return null; });
      tm.gemini2 = Date.now() - t;
      if (second && (!second.incomplete || !analysis.heard)) analysis = { ...second, heard: second.heard || analysis.heard };
    }
    tm.intent = analysis.intent.intent;
    await typing;
  } catch (e) {
    tm.gemini = Date.now() - t;
    tm.intent = "error";
    console.error(e);
    return telegram(geminiErrorMessage(e), false, { replyTo: inc.messageId });
  }
  const intent: Intent = analysis.intent;
  // Przy głosówce pokazujemy, co Jarvis usłyszał – od razu widać, czy błąd jest w rozpoznaniu mowy.
  // Linijka idzie tylko do tekstu; głosówka czyta samą odpowiedź.
  const heard = inc.kind === "voice" && analysis.heard ? heardMessage(analysis.heard) : "";
  const reply = (html: string, m: "voice" | "text", replyTo?: number, spoken?: string, keyboard?: InlineKeyboard) =>
    answer(heard + html, m, replyTo, spoken ?? cleanForSpeech(html), keyboard);

  switch (intent.intent) {
    case "reminder": {
      const at = warsawToUtc(intent.date, intent.time);
      const when = checkWhen(at, now);
      if (!when.ok) return reply(`⚠️ ${escapeHtml(when.reason)}`, mode, inc.messageId);
      const cal = calendarBackend();
      if (!cal) return reply(NOT_CONFIGURED, "text", inc.messageId);
      const id = eventIdFor(inc.updateId), title = `${EXACT_MARK} ${intent.text}`;
      const saved = cal.kind === "script"
        ? { id, ...(await addViaScript(cal.script, { id, title, start: at })) }
        : await insertEvent({ sa: cal.sa, calendarId: cal.calendarId, id, title, date: intent.date, time: intent.time });
      const dateLabel = polishDateLabel(at);
      const html = reminderSavedMessage({ dateLabel, time: intent.time, text: intent.text, soon: when.soon, duplicate: saved.duplicate });
      const keyboard = { inline_keyboard: [[{ text: UNDO_LABEL, callback_data: `undo:${saved.id}:${Math.round(at.getTime() / 1000)}` }]] };
      const spoken = `Zapisane. ${dateLabel}, o ${intent.time.replace(/^0/, "")}: ${intent.text}.`;
      return { saved, ...(await reply(html, mode, inc.messageId, spoken, keyboard)) };
    }
    case "ask_time": return reply(escapeHtml(intent.reply), mode, inc.messageId);
    case "plan": {
      const html = await planFor(intent.date);
      return reply(html, mode, inc.messageId);
    }
    case "brief": {
      const b = await briefParts(now);
      return reply(b.html, mode, inc.messageId, b.spoken);
    }
    case "research": return sendResearch(now, today, false, inc.messageId);
    case "chat": return reply(escapeHtml(intent.reply), mode, inc.messageId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || !safeEqual(request.headers.get("x-telegram-bot-api-secret-token"), secret)) {
    return json(401, { error: "unauthorized" });
  }
  const update = await request.json().catch(() => null);
  const inc = readUpdate(update, env("TELEGRAM_CHAT_ID"));
  if (inc.kind === "ignore") return json(200, { ignored: inc.reason });
  const started = Date.now();
  const tm: Timing = { jarvis: "timing", kind: inc.kind };
  try {
    return json(200, { ok: true, kind: inc.kind, detail: await handle(inc, tm) });
  } catch (e) {
    tm.error = 1;
    console.error(e);
    const msg = e instanceof Error ? e.message : String(e);
    if (inc.kind === "undo") {
      await answerCallback({ token: token(), callbackId: inc.callbackId, text: "Nie udało się cofnąć" }).catch(() => undefined);
    } else {
      await telegram(`⚠️ Coś poszło nie tak: ${escapeHtml(msg).slice(0, 300)}\nKomendy: /plan, /jutro, /brief, /research`, false, { replyTo: inc.messageId }).catch(() => undefined);
    }
    return json(200, { ok: false, kind: inc.kind, error: msg });
  } finally {
    tm.total = Date.now() - started;
    console.log(JSON.stringify(tm));
  }
}
