// „Jarvis dzwoni” – most między Vercelem a programem na Macu Roberta (folder caller/ w repo).
// Program loguje się na osobne konto Telegram („Jarvis”) i dzwoni z niego do Roberta.
//   • bot → konto Jarvisa: głosówka z podpisem „📞 CALL <id> <ważne do, s>” + tekst przypomnienia,
//   • konto Jarvisa → bot: „ping” co 2 min (puls – czy Mac działa) i raport „call <id> ok|noanswer|error”
//     wysłany jako odpowiedź na polecenie (z niego webhook odtwarza przypomnienie przy fallbacku).
// Bez importów z innych plików lib/ (testy działają na --experimental-strip-types).
import { timingSafeEqual } from "node:crypto";

/** Mac uznajemy za działający, gdy ostatni ping był najwyżej 3 min temu (ping co 2 min). */
export const CALLER_ONLINE_MS = 3 * 60_000;
/** Polecenie jest ważne 10 min – Mac wybudzony później nie dzwoni z opóźnieniem. */
export const CALL_VALID_MS = 10 * 60_000;

export type CallResult = "ok" | "noanswer" | "error";

export const callsEnabled = (e: Record<string, string | undefined>) => !!e.CALLER_CHAT_ID?.trim() && e.CALLS !== "0";

export function callerOnline(lastSeen: unknown, now: Date): boolean {
  const t = Number(lastSeen);
  return Number.isFinite(t) && t > 0 && now.getTime() - t <= CALLER_ONLINE_MS && t <= now.getTime() + 60_000;
}

/** Status do /help: wyłączone / online / offline (z wiekiem ostatniego pingu). */
export function callerStatus(e: Record<string, string | undefined>, lastSeen: unknown, now: Date): { state: "off" | "online" | "offline"; minutesAgo: number | null } {
  if (!callsEnabled(e)) return { state: "off", minutesAgo: null };
  const t = Number(lastSeen);
  const minutesAgo = Number.isFinite(t) && t > 0 ? Math.max(0, Math.round((now.getTime() - t) / 60_000)) : null;
  return { state: callerOnline(lastSeen, now) ? "online" : "offline", minutesAgo };
}

/** Krótki, unikalny w praktyce numer połączenia (litery a–z i cyfry). */
export function callId(now: Date, index = 0): string {
  return `${Math.floor(now.getTime() / 1000).toString(36)}${index.toString(36)}`;
}

const HEADER = /^📞 CALL ([a-z0-9]{4,20}) (\d{9,11})$/;

/** Podpis polecenia (HTML Telegrama): pierwsza linia dla programu, dalej treść przypomnienia. */
export function callCaption(o: { id: string; until: Date; html: string }): string {
  return `📞 CALL ${o.id} ${Math.floor(o.until.getTime() / 1000)}\n${o.html}`;
}

/** Odczyt polecenia z podpisu (Telegram oddaje podpis jako zwykły tekst – bez znaczników). */
export function parseCallCaption(caption: string | null | undefined): { id: string; until: Date; text: string } | null {
  const [first, ...rest] = String(caption ?? "").split("\n");
  const m = first.trim().match(HEADER);
  if (!m) return null;
  return { id: m[1], until: new Date(Number(m[2]) * 1000), text: rest.join("\n").trim() };
}

export type CallerUpdate =
  | { kind: "ping" }
  | { kind: "report"; id: string; result: CallResult; detail: string; command: { messageId: number; voice: boolean; text: string } | null }
  | { kind: "ignore"; reason: string };

/** Wiadomość z czatu konta Jarvisa → ping / raport. Wszystko inne ignorujemy. */
export function readCallerUpdate(u: any, callerChatId: string): CallerUpdate {
  const msg = u?.message;
  if (!msg || String(msg.chat?.id) !== callerChatId) return { kind: "ignore", reason: "nie z konta Jarvisa" };
  const text = String(msg.text ?? "").trim();
  if (/^\/?ping$/i.test(text)) return { kind: "ping" };
  const m = text.match(/^call ([a-z0-9]{4,20}) (ok|noanswer|error)\b\s*([\s\S]*)$/i);
  if (!m) return { kind: "ignore", reason: "nieznana wiadomość od konta Jarvisa" };
  const reply = msg.reply_to_message;
  const parsed = reply ? parseCallCaption(reply.caption ?? reply.text) : null;
  const command = reply && parsed && parsed.id === m[1].toLowerCase()
    ? { messageId: Number(reply.message_id), voice: !!reply.voice, text: parsed.text }
    : null;
  return { kind: "report", id: m[1].toLowerCase(), result: m[2].toLowerCase() as CallResult, detail: m[3].trim().slice(0, 200), command };
}

/**
 * Etap B (rozmowa w połączeniu): Mac pobiera konfigurację Gemini Live i wykonuje narzędzia przez /api/app,
 * uwierzytelniony nagłówkiem X-Jarvis-Caller = CALLER_SECRET. Tylko te dwie akcje – reszta aplikacji wymaga sesji.
 */
export function callerAccess(action: unknown, header: string | null | undefined, secret: string | undefined): boolean {
  if (action !== "live" && action !== "tool") return false;
  const s = secret?.trim();
  if (!s || s.length < 16 || !header) return false;
  const a = Buffer.from(header), b = Buffer.from(s);
  return a.length === b.length && timingSafeEqual(a, b);
}
