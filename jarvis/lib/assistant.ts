// Rozmowa z Jarvisem na Telegramie: odczyt update'ów, rozpoznanie intencji przez Gemini, walidacja.
// Bez pamięci między wiadomościami – kontekstem jest wiadomość, na którą Robert odpowiada („Odpowiedz”).

// ---------- update z Telegrama ----------

export type Command = "plan" | "jutro" | "brief" | "research" | "help" | "unknown";

/** Komendy w menu Telegrama (po wpisaniu „/”). Nazwy tylko a–z, 0–9, _ – wymóg Telegrama. */
export const MENU_COMMANDS: { command: string; description: string }[] = [
  { command: "plan", description: "Plan na dziś (też /dziś, „/plan jutro”)" },
  { command: "jutro", description: "Plan na jutro" },
  { command: "brief", description: "Brief teraz: pogoda + plan dnia" },
  { command: "research", description: "Tematy tygodnia z AI i cyberbezpieczeństwa (też /tematy)" },
  { command: "help", description: "Pomoc, harmonogram i status (też /pomoc)" },
];

const ALIASES: Record<string, Command> = {
  plan: "plan", dzis: "plan", dzisiaj: "plan",
  jutro: "jutro",
  brief: "brief",
  research: "research", tematy: "research",
  help: "help", start: "help", pomoc: "help",
};

/** „Dziś” → „dzis”: małe litery, bez polskich znaków. */
function fold(s: string): string {
  return s.toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/\p{M}/gu, "");
}

/** Nazwa komendy (+ argumenty) → komenda Jarvisa. „/plan jutro” = /jutro. */
export function resolveCommand(name: string, args: string): Command {
  const cmd = ALIASES[fold(name)] ?? "unknown";
  if (cmd === "plan" && /^jutro\b/.test(fold(args))) return "jutro";
  return cmd;
}

export type Incoming =
  | { kind: "text"; updateId: number; messageId: number; text: string; context: string | null }
  | { kind: "voice"; updateId: number; messageId: number; fileId: string; duration: number; context: string | null }
  | { kind: "command"; updateId: number; messageId: number; command: Command; raw: string; args: string }
  | { kind: "undo"; updateId: number; callbackId: string; messageId: number; eventId: string; start: Date | null }
  | { kind: "ignore"; reason: string };

/** Normalizuje update i odrzuca wszystko, co nie pochodzi z czatu Roberta. */
export function readUpdate(u: any, allowedChatId: string): Incoming {
  const updateId = Number(u?.update_id);
  if (!Number.isFinite(updateId)) return { kind: "ignore", reason: "brak update_id" };

  if (u.callback_query) {
    const cq = u.callback_query;
    if (String(cq.message?.chat?.id) !== allowedChatId) return { kind: "ignore", reason: "obcy czat" };
    // "undo:<id>" albo "undo:<id>:<start w sekundach>" (start potrzebny Apps Scriptowi do znalezienia wydarzenia).
    const m = String(cq.data ?? "").match(/^undo:([a-v0-9]{5,60})(?::(\d{9,11}))?$/);
    if (!m) return { kind: "ignore", reason: "nieznany przycisk" };
    return { kind: "undo", updateId, callbackId: String(cq.id), messageId: Number(cq.message?.message_id), eventId: m[1], start: m[2] ? new Date(Number(m[2]) * 1000) : null };
  }

  const msg = u.message;
  if (!msg) return { kind: "ignore", reason: "nieobsługiwany typ update'u" };
  if (String(msg.chat?.id) !== allowedChatId) return { kind: "ignore", reason: "obcy czat" };
  const messageId = Number(msg.message_id);
  const reply = msg.reply_to_message;
  const context = reply ? String(reply.text ?? reply.caption ?? "").trim() || null : null;

  if (msg.voice?.file_id) {
    return { kind: "voice", updateId, messageId, fileId: String(msg.voice.file_id), duration: Number(msg.voice.duration ?? 0), context };
  }
  const text = String(msg.text ?? "").trim();
  if (!text) return { kind: "ignore", reason: "wiadomość bez tekstu i głosu" };
  const cmd = text.match(/^\/([\p{L}\d_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/u);
  if (cmd) {
    const args = (cmd[2] ?? "").trim();
    return { kind: "command", updateId, messageId, command: resolveCommand(cmd[1], args), raw: cmd[1], args };
  }
  return { kind: "text", updateId, messageId, text, context };
}

// ---------- intencja (Gemini) ----------

export type Intent =
  | { intent: "reminder"; date: string; time: string; text: string }
  | { intent: "ask_time"; reply: string }
  | { intent: "plan"; date: string }
  | { intent: "brief" }
  | { intent: "research" }
  | { intent: "chat"; reply: string };

export const INTENT_SCHEMA = {
  type: "OBJECT",
  properties: {
    intent: { type: "STRING", enum: ["reminder", "ask_time", "plan", "brief", "research", "chat"] },
    date: { type: "STRING", description: "YYYY-MM-DD, czas polski" },
    time: { type: "STRING", description: "HH:MM, 24h" },
    text: { type: "STRING", description: "treść przypomnienia, krótko, bez daty i godziny" },
    reply: { type: "STRING", description: "odpowiedź dla użytkownika po polsku" },
  },
  required: ["intent"],
};

export function intentPrompt(o: { nowLabel: string; today: string; weekday: string; context: string | null; text: string | null }): string {
  return `Jesteś Jarvis – osobisty asystent Roberta (student informatyki, Poznań). Mówisz po polsku, krótko, uprzejmie, z lekką kamerdynerską ironią.
Teraz jest ${o.nowLabel} (strefa Europe/Warsaw), dziś ${o.weekday} ${o.today}.

Rozpoznaj, czego chce Robert, i zwróć JSON:
- "reminder" – chce przypomnienia/wydarzenia w kalendarzu: podaj date (YYYY-MM-DD), time (HH:MM, 24h) i text (sama treść, np. "Kolokwium z sieci").
  Daty względne licz od dziś („jutro”, „w piątek” = najbliższy nadchodzący piątek, „za tydzień”). „o 5 po południu” = 17:00.
- "ask_time" – chce przypomnienia, ale nie podał konkretnej godziny (albo daty): w reply dopytaj, np. „O której mam przypomnieć o kolokwium w piątek 2.10?”.
  Zawsze powtórz w pytaniu treść i dzień, bo nie pamiętasz rozmowy – Robert odpowie na Twoje pytanie.
- "plan" – pyta, co ma w kalendarzu danego dnia: podaj date.
- "brief" – chce porannego briefu (pogoda + plan dnia) teraz.
- "research" – chce tematów tygodnia z AI i cyberbezpieczeństwa.
- "chat" – wszystko inne: odpowiedz w reply (max ok. 600 znaków, bez markdownu). Nie wymyślaj faktów; jeśli nie wiesz, powiedz to.
  Nie masz dostępu do internetu, maili ani kalendarza w tej odpowiedzi – do planu dnia służy intencja "plan".
${o.context ? `\nRobert odpowiada na tę wcześniejszą wiadomość (to jedyny kontekst rozmowy):\n"""${o.context.slice(0, 1500)}"""\n` : ""}
${o.text !== null ? `Wiadomość Roberta:\n"""${o.text.slice(0, 3000)}"""` : "Wiadomość Roberta jest w załączonym nagraniu głosowym."}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function realDate(d: string): boolean {
  if (!DATE_RE.test(d)) return false;
  const [y, m, day] = d.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, day));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
}

/** "7:05" → "07:05"; inne formaty bez zmian (i odpadną w walidacji). */
function normTime(t: unknown): string {
  const s = String(t ?? "").trim().replace(".", ":");
  return /^\d:\d{2}$/.test(s) ? `0${s}` : s;
}

/** JSON z Gemini → bezpieczna intencja. Błędne dane zamieniamy na pytanie albo uczciwą odpowiedź. */
export function parseIntent(raw: string): Intent {
  let p: any;
  try { p = JSON.parse(raw); } catch { return { intent: "chat", reply: "Nie zrozumiałem – możesz napisać to inaczej?" }; }
  const reply = String(p?.reply ?? "").trim();
  switch (p?.intent) {
    case "reminder": {
      const date = String(p.date ?? "").trim(), time = normTime(p.time), text = String(p.text ?? "").trim();
      if (!text) return { intent: "chat", reply: "O czym mam przypomnieć?" };
      if (!realDate(date) || !TIME_RE.test(time)) {
        return { intent: "ask_time", reply: reply || `Kiedy dokładnie mam przypomnieć: „${text}”? Podaj dzień i godzinę.` };
      }
      return { intent: "reminder", date, time, text: text.slice(0, 200) };
    }
    case "ask_time":
      return { intent: "ask_time", reply: reply || "O której mam przypomnieć?" };
    case "plan":
      return realDate(String(p.date ?? "")) ? { intent: "plan", date: p.date } : { intent: "chat", reply: "Na który dzień sprawdzić plan?" };
    case "brief":
      return { intent: "brief" };
    case "research":
      return { intent: "research" };
    default:
      return { intent: "chat", reply: reply || "Nie zrozumiałem – możesz napisać to inaczej?" };
  }
}

/** Sprawdza, czy termin nie minął; zwraca też, czy jest bliski (opóźnienie iCal Google). */
export function checkWhen(at: Date, now: Date): { ok: true; soon: boolean } | { ok: false; reason: string } {
  const diff = at.getTime() - now.getTime();
  if (diff <= 0) return { ok: false, reason: "Ten termin już minął." };
  if (diff > 400 * 86_400_000) return { ok: false, reason: "To ponad rok do przodu – podaj bliższy termin." };
  return { ok: true, soon: diff < 60 * 60_000 };
}

/** Głosem odpowiadamy tylko na głos. */
export function replyMode(kind: Incoming["kind"]): "voice" | "text" {
  return kind === "voice" ? "voice" : "text";
}

// Modele Flash domyślnie „myślą” przed odpowiedzią – to najdłuższa część czekania, a do rozpoznania
// intencji niepotrzebna. Wyłączamy to; jeśli model odrzuci parametr (HTTP 400), ponawiamy bez niego
// i pamiętamy to do końca życia instancji funkcji. (Parametr niezweryfikowany z dokumentacją dla tego modelu.)
let thinkingOffSupported = true;

// Chwilowe przeciążenie/limit Google (503, 429, 500) → jedno ponowienie po ok. 1,5 s.
// Timeoutów nie ponawiamy (limit czasu funkcji). GEMINI_RETRY_MS tylko do testów.
const RETRY_STATUSES = new Set([429, 500, 503]);
async function fetchRetry(make: () => Promise<Response>): Promise<Response> {
  const res = await make();
  if (!RETRY_STATUSES.has(res.status)) return res;
  await res.body?.cancel().catch(() => undefined);
  await new Promise((r) => setTimeout(r, Number(process.env.GEMINI_RETRY_MS ?? 1500)));
  return make();
}

/** Błąd Gemini z kodem HTTP – webhook rozpoznaje po nim przeciążenie (503/429). */
export class GeminiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.name = "GeminiError"; this.status = status; }
}

export function intentGenerationConfig(thinkingOff: boolean) {
  return {
    responseMimeType: "application/json",
    responseSchema: INTENT_SCHEMA,
    temperature: 0.4,
    ...(thinkingOff ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
  };
}

/** Tylko do testów. */
export function resetThinkingSupport(): void { thinkingOffSupported = true; }

export async function detectIntent(o: {
  apiKey: string; model: string; prompt: string; audio?: { base64: string; mime: string };
}): Promise<Intent> {
  const parts: any[] = [{ text: o.prompt }];
  if (o.audio) parts.push({ inline_data: { mime_type: o.audio.mime, data: o.audio.base64 } });
  const call = (thinkingOff: boolean) => fetchRetry(() => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(o.model)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": o.apiKey, "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: intentGenerationConfig(thinkingOff) }),
    signal: AbortSignal.timeout(25_000),
  }));
  let res = await call(thinkingOffSupported);
  let data: any = await res.json().catch(() => ({}));
  if (res.status === 400 && thinkingOffSupported) {
    console.warn("Gemini odrzucił thinkingConfig – ponawiam bez niego:", data?.error?.message);
    thinkingOffSupported = false;
    res = await call(false);
    data = await res.json().catch(() => ({}));
  }
  if (!res.ok) throw new GeminiError(res.status, `HTTP ${res.status} ${data?.error?.message ?? ""}`.trim());
  const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
  return parseIntent(text);
}
