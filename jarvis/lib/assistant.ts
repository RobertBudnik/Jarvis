// Rozmowa z Jarvisem na Telegramie: odczyt update'ów, rozpoznanie intencji przez Gemini, walidacja.
// Bez pamięci między wiadomościami – kontekstem jest wiadomość, na którą Robert odpowiada („Odpowiedz”).

// ---------- update z Telegrama ----------

export type Command = "plan" | "jutro" | "brief" | "research" | "szukaj" | "help" | "app" | "clear" | "unknown";

/** Komendy w menu Telegrama (po wpisaniu „/”). Nazwy tylko a–z, 0–9, _ – wymóg Telegrama. */
export const MENU_COMMANDS: { command: string; description: string }[] = [
  { command: "plan", description: "Plan na dziś (też /dziś, „/plan jutro”)" },
  { command: "jutro", description: "Plan na jutro" },
  { command: "brief", description: "Brief teraz: pogoda + plan dnia" },
  { command: "research", description: "Tematy tygodnia z AI i cyberbezpieczeństwa (też /tematy)" },
  { command: "szukaj", description: "Szukaj w internecie: /szukaj temat (Groq)" },
  { command: "clear", description: "Wyczyść czat – zostaje poranny brief i przypięty research" },
  { command: "app", description: "Zaloguj się do aplikacji Jarvisa na telefonie" },
  { command: "help", description: "Pomoc, harmonogram i status (też /pomoc)" },
];

const ALIASES: Record<string, Command> = {
  plan: "plan", dzis: "plan", dzisiaj: "plan",
  jutro: "jutro",
  brief: "brief",
  research: "research", tematy: "research",
  szukaj: "szukaj", wyszukaj: "szukaj", web: "szukaj",
  help: "help", start: "help", pomoc: "help",
  app: "app", aplikacja: "app", zaloguj: "app",
  clear: "clear", wyczysc: "clear", czysc: "clear",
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
  | { kind: "confirm"; updateId: number; callbackId: string; messageId: number; action: "set"; key: string; value: string }
  | { kind: "confirm"; updateId: number; callbackId: string; messageId: number; action: "clear"; fromId: number }
  | { kind: "confirm"; updateId: number; callbackId: string; messageId: number; action: "cancel" }
  | { kind: "ignore"; reason: string };

/** Normalizuje update i odrzuca wszystko, co nie pochodzi z czatu Roberta. */
export function readUpdate(u: any, allowedChatId: string): Incoming {
  const updateId = Number(u?.update_id);
  if (!Number.isFinite(updateId)) return { kind: "ignore", reason: "brak update_id" };

  if (u.callback_query) {
    const cq = u.callback_query;
    if (String(cq.message?.chat?.id) !== allowedChatId) return { kind: "ignore", reason: "obcy czat" };
    const data = String(cq.data ?? "");
    const base = { updateId, callbackId: String(cq.id), messageId: Number(cq.message?.message_id) };
    // Potwierdzenia z rozmowy: „set:<ustawienie>:<wartość>”, „clear:<od której wiadomości>”, „no”.
    const set = data.match(/^set:([a-zA-Z]{2,20}):([^\s]{1,40})$/);
    if (set) return { kind: "confirm", ...base, action: "set", key: set[1], value: set[2] };
    const clear = data.match(/^clear:(\d{1,12})$/);
    if (clear) return { kind: "confirm", ...base, action: "clear", fromId: Number(clear[1]) };
    if (data === "no") return { kind: "confirm", ...base, action: "cancel" };
    // "undo:<id>" albo "undo:<id>:<start w sekundach>" (start potrzebny Apps Scriptowi do znalezienia wydarzenia).
    const m = data.match(/^undo:([a-v0-9]{5,60})(?::(\d{9,11}))?$/);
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
  | { intent: "web"; query: string }
  | { intent: "weather"; date: string }
  | { intent: "undo" }
  | { intent: "clear" }
  | { intent: "help" }
  | { intent: "app" }
  | { intent: "setting"; key: WordSetting; value: string }
  | { intent: "chat"; reply: string };

/** Ustawienia, które Robert może zmienić słowami (zawsze z potwierdzeniem przyciskiem). */
export const WORD_SETTINGS = ["briefTime", "researchTime", "leadMinutes", "voiceMessages", "cleanup", "voice", "aiPrimary"] as const;
export type WordSetting = typeof WORD_SETTINGS[number];
const INTENTS = ["reminder", "ask_time", "plan", "brief", "research", "web", "weather", "undo", "clear", "help", "app", "setting", "chat"];

// Wszystkie pola wymagane (puste "" gdy nie dotyczą) – inaczej model w trybie bez „myślenia” potrafi pominąć
// np. treść przypomnienia. Kolejność: najpierw „heard” (co usłyszał/przeczytał), potem decyzja.
export const INTENT_SCHEMA = {
  type: "OBJECT",
  properties: {
    heard: { type: "STRING", description: "dla głosówki: dokładna transkrypcja po polsku; dla tekstu: \"\"" },
    intent: { type: "STRING", enum: INTENTS },
    date: { type: "STRING", description: "YYYY-MM-DD (czas polski) albo \"\"" },
    time: { type: "STRING", description: "HH:MM 24h albo \"\"" },
    text: { type: "STRING", description: "treść przypomnienia bez daty i godziny; dla web: temat wyszukiwania; albo \"\"" },
    reply: { type: "STRING", description: "odpowiedź/pytanie do Roberta po polsku albo \"\"" },
    setting: { type: "STRING", description: `dla setting: jedno z ${WORD_SETTINGS.join(", ")}; inaczej ""` },
    value: { type: "STRING", description: "dla setting: nowa wartość (HH:MM, liczba minut, on/off, nazwa głosu, gemini/groq), inaczej \"\"" },
  },
  required: ["heard", "intent", "date", "time", "text", "reply", "setting", "value"],
  propertyOrdering: ["heard", "intent", "date", "time", "text", "reply", "setting", "value"],
};

export function intentPrompt(o: { nowLabel: string; today: string; weekday: string; context: string | null; text: string | null; hint?: string; history?: string }): string {
  return `Jesteś Jarvis – osobisty asystent Roberta (student informatyki, Poznań). Mówisz po polsku, krótko, uprzejmie, z lekką kamerdynerską ironią.
Teraz jest ${o.nowLabel} (strefa Europe/Warsaw), dziś ${o.weekday} ${o.today}.
Robert mówi i pisze potocznie, czasem z literówkami albo bez polskich znaków – rozumiej sens, nie trzymaj się słów.

Zwróć JSON ze WSZYSTKIMI polami (puste "" gdy nie dotyczą):
- heard – dla nagrania: dokładnie to, co Robert powiedział (transkrypcja); dla tekstu: "".
- intent – jedno z:
  • "reminder" – chce przypomnienia/wydarzenia w kalendarzu i podał dzień (albo „dziś”) i konkretną godzinę → wypełnij date, time, text.
  • "ask_time" – chce przypomnienia, ale brakuje konkretnej godziny (np. „jutro rano”, „w piątek wieczorem”, samo „jutro”) → w reply dopytaj,
    powtarzając treść i dzień, np. „O której rano mam przypomnieć o kolokwium w piątek 2.10?” (odpowiedź Roberta zobaczysz w historii rozmowy).
  • "plan" – pyta, co ma w kalendarzu danego dnia → date.
  • "brief" – chce porannego briefu (pogoda + plan dnia) teraz.
  • "research" – chce tematów tygodnia z AI i cyberbezpieczeństwa.
  • "web" – chce sprawdzić coś w internecie albo aktualne informacje („sprawdź / wyszukaj / co nowego o …”, „jaki jest kurs…”, wydarzenia z ostatnich dni)
    → w text krótki temat wyszukiwania po polsku (np. „nowości w Gemini”, „atak ransomware na szpital”).
  • "weather" – pyta o pogodę („jaka pogoda?”, „będzie padać jutro?”) → date = dziś albo jutro.
  • "undo" – chce cofnąć/usunąć przypomnienie, które przed chwilą zapisałeś („cofnij to”, „jednak nie”, „usuń to przypomnienie”).
  • "clear" – chce wyczyścić czat („wyczyść czat”, „posprzątaj wiadomości”).
  • "help" – pyta, co umiesz / jak cię używać.
  • "app" – chce zalogować się do aplikacji Jarvisa / dostać link do aplikacji.
  • "setting" – chce zmienić ustawienie → setting + value:
    briefTime (godzina porannego briefu, value HH:MM) · researchTime (godzina researchu, HH:MM) · leadMinutes (ile minut przed wydarzeniem
    przypominać, liczba 0–120) · voiceMessages (głosówki, on/off) · cleanup (poranne czyszczenie czatu, on/off) ·
    voice (głos: Charon, Kore, Puck, Zephyr, Fenrir, Leda, Orus, Aoede) · aiPrimary (główny model: gemini/groq).
  • "chat" – wszystko inne → odpowiedz w reply (max ok. 600 znaków, bez markdownu), naturalnie, jak w rozmowie.
    Nie wymyślaj faktów ani aktualnych wydarzeń (od tego jest "web"); nie masz maili.

GODZINY (mowa potoczna, zawsze 24h):
„o dziesiątej”, „na dziesiątą” = 10:00 · „o piętnastej” = 15:00 · „o piątej po południu”, „o piątej wieczorem” = 17:00 · „o ósmej rano” = 08:00
„wpół do ósmej” = 07:30 · „kwadrans po piątej” = 05:15 · „za kwadrans dziewiąta” = 08:45 · „za dziesięć dwunasta” = 11:50 · „dziesięć po trzeciej” = 03:10
„w południe” = 12:00 · „o północy” = 00:00 · „za 20 minut”, „za godzinę”, „za pół godziny” = licz od teraz (${o.nowLabel}).
Godzina 1–7 bez dopisku (np. „o trzeciej”) prawie zawsze oznacza popołudnie/wieczór (15:00), chyba że Robert mówi „rano”/„w nocy”.
Sama pora dnia bez godziny („rano”, „po południu”, „wieczorem”, „w nocy”) → "ask_time".

DATY: „dziś”, „jutro”, „pojutrze”; „w piątek” = najbliższy nadchodzący piątek (jeśli dziś piątek i godzina minęła – za tydzień);
„w przyszły wtorek”, „za tydzień”, „za trzy dni”, „15 października”, „piętnastego”. Bez dnia, ale z godziną, która jeszcze nie minęła → dziś, inaczej jutro.

TREŚĆ (text): krótka, rzeczownikowa, bez dnia i godziny, z dużej litery:
„o teście Jarvis” → „Test Jarvisa” · „żebym zadzwonił do mamy” → „Zadzwonić do mamy” · „że mam kolosa z sieci” → „Kolokwium z sieci” · „o lekach” → „Leki”.

PRZYKŁADY (dziś ${o.weekday} ${o.today}):
„przypomnij mi jutro o dziesiątej o teście Jarvis” → reminder, date = jutro, time 10:00, text „Test Jarvisa”
„przypomnij mi pojutrze wpół do ósmej że mam dentystę” → reminder, date = pojutrze, time 07:30, text „Dentysta”
„za 20 minut przypomnij żebym wyjął pranie” → reminder, date/time = teraz + 20 min, text „Wyjąć pranie”
„przypomnij mi jutro rano o bieganiu” → ask_time, reply „O której rano mam przypomnieć o bieganiu jutro?”
„co mam w piątek” → plan, date = najbliższy piątek
„sprawdź co nowego w sprawie Llama 5” → web, text „Llama 5 – nowości”
„będzie jutro padać?” → weather, date = jutro · „ustaw brief na siódmą” → setting, setting briefTime, value 07:00 · „wyłącz głosówki” → setting voiceMessages, value off
Z HISTORIĄ: Jarvis zapytał „O której mam przypomnieć o bieganiu jutro?”, Robert: „o 18” → reminder, date = jutro, time 18:00, text „Bieganie”.
Jarvis pokazał plan na dziś, Robert: „a jutro?” → plan, date = jutro.
${o.history ? `\nOSTATNIE WIADOMOŚCI (rozmowa trwa – „to”, „a jutro?”, „o 18” odnoś do nich; starsze niż wiadomość Roberta):\n${o.history}\n` : ""}${o.hint ? `\nUWAGA: to druga, dokładniejsza analiza tej samej wiadomości – poprzednia była niepełna (${o.hint}). Przeanalizuj ją jeszcze raz starannie i uzupełnij wszystko, co da się z niej wywnioskować.\n` : ""}${o.context ? `\nRobert odpowiada na tę wcześniejszą wiadomość (to jedyny kontekst rozmowy):\n"""${o.context.slice(0, 1500)}"""\n` : ""}
${o.text !== null ? `Wiadomość Roberta:\n"""${o.text.slice(0, 3000)}"""` : "Wiadomość Roberta jest w załączonym nagraniu głosowym – najpierw ją dokładnie przepisz do „heard”."}`;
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
    case "weather":
      return { intent: "weather", date: realDate(String(p.date ?? "")) ? p.date : "" };
    case "undo": case "clear": case "help": case "app":
      return { intent: p.intent };
    case "setting": {
      const key = String(p.setting ?? ""), value = String(p.value ?? "").trim();
      if (!(WORD_SETTINGS as readonly string[]).includes(key) || !value) return { intent: "chat", reply: reply || "Które ustawienie mam zmienić i na co?" };
      return { intent: "setting", key: key as WordSetting, value: value.slice(0, 30) };
    }
    case "web": {
      const query = String(p.text ?? "").trim().slice(0, 300);
      return query ? { intent: "web", query } : { intent: "chat", reply: "Czego mam poszukać w internecie?" };
    }
    default:
      return { intent: "chat", reply: reply || "Nie zrozumiałem – możesz napisać to inaczej?" };
  }
}

/** Wynik analizy: intencja + co model usłyszał + czy odpowiedź była niepełna (→ druga, dokładniejsza analiza). */
export interface Analysis { intent: Intent; heard: string; incomplete: string | null; via?: "gemini" | "groq" }

export function analyzeIntent(raw: string, voice = false): Analysis {
  let p: any = null;
  try { p = JSON.parse(raw); } catch { /* niżej */ }
  const intent = parseIntent(raw);
  const heard = String(p?.heard ?? "").trim();
  let incomplete: string | null = null;
  if (!p || typeof p !== "object") incomplete = "odpowiedź nie była poprawnym JSON-em";
  else if (voice && !heard) incomplete = "pusta transkrypcja nagrania";
  else if (p.intent === "reminder" && !String(p.text ?? "").trim()) incomplete = "przypomnienie bez treści (text)";
  else if (p.intent === "reminder" && intent.intent !== "reminder") incomplete = "przypomnienie z niepoprawną datą lub godziną";
  else if (p.intent === "plan" && intent.intent !== "plan") incomplete = "plan bez poprawnej daty";
  else if ((p.intent === "chat" || p.intent === "ask_time") && !String(p.reply ?? "").trim()) incomplete = "pusta odpowiedź (reply)";
  else if (p.intent === "web" && !String(p.text ?? "").trim()) incomplete = "wyszukiwanie bez tematu (text)";
  else if (p.intent === "setting" && (!String(p.setting ?? "") || !String(p.value ?? "").trim())) incomplete = "zmiana ustawienia bez nazwy albo wartości";
  else if (!INTENTS.includes(p.intent)) incomplete = "nieznana intencja";
  return { intent, heard, incomplete };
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

/**
 * Rozpoznanie intencji. `thinking: false` (domyślnie) = szybko, bez „myślenia”;
 * `thinking: true` = druga, dokładniejsza analiza (model myśli jak zwykle).
 */
export async function detectIntent(o: {
  apiKey: string; model: string; prompt: string; audio?: { base64: string; mime: string }; thinking?: boolean;
}): Promise<Analysis> {
  const parts: any[] = [{ text: o.prompt }];
  if (o.audio) parts.push({ inline_data: { mime_type: o.audio.mime, data: o.audio.base64 } });
  const call = (thinkingOff: boolean) => fetchRetry(() => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(o.model)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": o.apiKey, "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: intentGenerationConfig(thinkingOff) }),
    signal: AbortSignal.timeout(25_000),
  }));
  const off = !o.thinking && thinkingOffSupported;
  let res = await call(off);
  let data: any = await res.json().catch(() => ({}));
  if (res.status === 400 && off) {
    console.warn("Gemini odrzucił thinkingConfig – ponawiam bez niego:", data?.error?.message);
    thinkingOffSupported = false;
    res = await call(false);
    data = await res.json().catch(() => ({}));
  }
  if (!res.ok) throw new GeminiError(res.status, `HTTP ${res.status} ${data?.error?.message ?? ""}`.trim());
  const text = data?.candidates?.[0]?.content?.parts?.filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("") ?? "";
  return analyzeIntent(text, !!o.audio);
}
