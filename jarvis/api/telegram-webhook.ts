// Rozmowa z Jarvisem: Telegram wysyła tu każdą wiadomość do bota (webhook ustawiasz raz: /api/tick?key=...&send=setwebhook).
//   • tekst / głosówka → Gemini rozpoznaje intencję: przypomnienie, dopytanie o godzinę, plan dnia, brief, research albo rozmowa,
//   • przypomnienie → wydarzenie „⏰ …” w Google Calendar (konto serwisowe) + przycisk „Cofnij”,
//   • komendy bez AI: /plan (/dziś, „/plan jutro”), /jutro, /brief, /research (/tematy), /help (/start, /pomoc);
//     /szukaj temat (/wyszukaj, /web) – research z internetu przez Groq (browser_search) (też intencja „web”);
//   • AI: główny dostawca z ustawień (Gemini albo Groq), drugi jako zapas; odpowiedź Groq ma dopisek „⚡ Groq”;
//     nieznana komenda → krótka lista dostępnych.
//   • research (komenda albo prośba) jest przypinany – poranne czyszczenie czatu go omija.
// Głosem odpowiadamy tylko na głos. Odpowiadamy wyłącznie na czat TELEGRAM_CHAT_ID.
// Wyjątek: czat z kontem Jarvisa (CALLER_CHAT_ID, „Jarvis dzwoni”) – stamtąd przyjmujemy tylko „ping”
// (puls Maca → schowek Apps Script) i raporty połączeń („nie odebrał” → przypomnienie na czacie Roberta).
// Zawsze zwracamy 200 (poza złym sekretem), żeby Telegram nie ponawiał w kółko tej samej wiadomości.
import { env, json } from "../lib/env.js";
import { safeEqual } from "../lib/auth.js";
import { loginCode, loginToken } from "../lib/session.js";
import { warsawDate } from "../lib/time.js";
import { readUpdate, replyMode, type Analysis, type Incoming, type Intent } from "../lib/assistant.js";
import { answerCallback, downloadFile, escapeHtml, removeKeyboard, sendTyping, type InlineKeyboard } from "../lib/telegram.js";
import { appLoginMessage, geminiErrorMessage, GROQ_TAG, heardMessage, helpConfigFromEnv, helpMessage, reminderSavedMessage, unknownCommandMessage, webUsageMessage } from "../lib/messages.js";
import { cleanForSpeech } from "../lib/spoken.js";
import { analyzeMessage, webResearch, briefParts, calendarBackend, clearChat, loadSettings, missedCall, NOT_CONFIGURED, planFor, saveReminder, sendResearch, storeState, telegram, undoReminder, voiceOrText } from "./_jarvis.js";
import { callerStatus, readCallerUpdate } from "../lib/caller.js";
import { providerOrder } from "../lib/groq.js";

const token = () => env("TELEGRAM_BOT_TOKEN");
const chatId = () => env("TELEGRAM_CHAT_ID");

const UNDO_LABEL = "↩️ Cofnij";
const MAX_VOICE_SECONDS = 120;

function tomorrow(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Odpowiedź w tym samym trybie co wiadomość Roberta (głos na głos, tekst na tekst). */
async function answer(html: string, mode: "voice" | "text", replyTo?: number, spoken?: string, keyboard?: InlineKeyboard) {
  if (mode === "voice") return voiceOrText(html, spoken ?? cleanForSpeech(html), false, undefined, { replyTo, keyboard });
  return telegram(html, false, { replyTo, keyboard });
}

/** Czasy kroków jednej wiadomości (ms) – trafiają jedną linią do logów Vercela. */
type Timing = Record<string, string | number>;

async function handle(inc: Exclude<Incoming, { kind: "ignore" }>, tm: Timing, origin: string): Promise<unknown> {
  const now = new Date();
  const today = warsawDate(now);

  if (inc.kind === "undo") {
    if (!calendarBackend()) return answerCallback({ token: token(), callbackId: inc.callbackId, text: "Brak konfiguracji kalendarza" });
    await undoReminder({ id: inc.eventId, start: inc.start });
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
      case "szukaj": {
        if (!inc.args) return telegram(webUsageMessage(), false, { replyTo: inc.messageId });
        await sendTyping({ token: token(), chatId: chatId() });
        const w = await webResearch(inc.args, now);
        return telegram(w.html, false, { replyTo: inc.messageId });
      }
      case "help": {
        const { state } = await loadSettings();
        const calls = callerStatus(process.env, state.callerSeen, now);
        return telegram(helpMessage({ ...helpConfigFromEnv(process.env), calls }), false, { replyTo: inc.messageId });
      }
      case "clear": return clearChat(inc.messageId); // bez odpowiedzi – czat ma zostać czysty
      case "app": {
        const secret = env("CRON_SECRET");
        const link = `${origin}/api/app?a=login&t=${encodeURIComponent(loginToken(secret))}`;
        return telegram(appLoginMessage(link, loginCode(secret)), false, { replyTo: inc.messageId });
      }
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
  const t = Date.now();
  const audio = inc.kind === "voice" ? await downloadFile({ token: token(), fileId: inc.fileId }) : undefined;
  if (audio) tm.download = Date.now() - t;

  let analysis: Analysis;
  try {
    analysis = await analyzeMessage({ text: inc.kind === "text" ? inc.text : null, audio, context: inc.context, now, tm });
    await typing;
  } catch (e) {
    console.error(e);
    return telegram(geminiErrorMessage(e, providerOrder(process.env).length > 1), false, { replyTo: inc.messageId });
  }
  const intent: Intent = analysis.intent;
  // Przy głosówce pokazujemy, co Jarvis usłyszał – od razu widać, czy błąd jest w rozpoznaniu mowy.
  // Linijka idzie tylko do tekstu; głosówka czyta samą odpowiedź.
  const heard = inc.kind === "voice" && analysis.heard ? heardMessage(analysis.heard) : "";
  // Dopisek „⚡ Groq” tylko w tekście; głos czyta samą odpowiedź (spoken liczony z html bez dopisku).
  const tag = analysis.via === "groq" ? GROQ_TAG : "";
  const reply = (html: string, m: "voice" | "text", replyTo?: number, spoken?: string, keyboard?: InlineKeyboard) =>
    answer(heard + html + tag, m, replyTo, spoken ?? cleanForSpeech(html), keyboard);

  switch (intent.intent) {
    case "reminder": {
      const saved = await saveReminder({ key: inc.updateId, date: intent.date, time: intent.time, text: intent.text, now });
      if (!saved.ok) return reply(escapeHtml(saved.reason), saved.reason === NOT_CONFIGURED ? "text" : mode, inc.messageId);
      const html = reminderSavedMessage({ dateLabel: saved.dateLabel, time: intent.time, text: intent.text, soon: saved.soon, duplicate: saved.duplicate });
      const keyboard = { inline_keyboard: [[{ text: UNDO_LABEL, callback_data: `undo:${saved.undo}` }]] };
      const spoken = `Zapisane. ${saved.dateLabel}, o ${intent.time.replace(/^0/, "")}: ${intent.text}.`;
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
    case "web": {
      const w = await webResearch(intent.query, now);
      return reply(w.html, mode, inc.messageId, w.spoken);
    }
    case "chat": return reply(escapeHtml(intent.reply), mode, inc.messageId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || !safeEqual(request.headers.get("x-telegram-bot-api-secret-token"), secret)) {
    return json(401, { error: "unauthorized" });
  }
  const update = await request.json().catch(() => null);
  const callerChat = process.env.CALLER_CHAT_ID?.trim();
  if (callerChat && String(update?.message?.chat?.id) === callerChat) return handleCaller(update, callerChat);
  const inc = readUpdate(update, env("TELEGRAM_CHAT_ID"));
  if (inc.kind === "ignore") return json(200, { ignored: inc.reason });
  await loadSettings();
  const started = Date.now();
  const tm: Timing = { jarvis: "timing", kind: inc.kind };
  try {
    return json(200, { ok: true, kind: inc.kind, detail: await handle(inc, tm, new URL(request.url).origin) });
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

/** Wiadomości od konta Jarvisa (program na Macu): puls i raporty połączeń. Nigdy nie odpowiadamy na tym czacie. */
async function handleCaller(update: unknown, callerChat: string): Promise<Response> {
  const u = readCallerUpdate(update, callerChat);
  try {
    if (u.kind === "ping") { await storeState({ callerSeen: Date.now() }); return json(200, { ok: true, kind: "ping" }); }
    if (u.kind === "report") {
      console.log(JSON.stringify({ jarvis: "call", id: u.id, result: u.result, detail: u.detail }));
      if (u.result === "ok") return json(200, { ok: true, kind: "report", result: u.result });
      return json(200, { ok: true, kind: "report", result: u.result, detail: await missedCall(u.result, u.command) });
    }
    return json(200, { ignored: u.reason });
  } catch (e) {
    console.error(e);
    return json(200, { ok: false, kind: u.kind, error: e instanceof Error ? e.message : String(e) });
  }
}
