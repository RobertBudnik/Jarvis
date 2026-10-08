// Krótka pamięć rozmowy (wspólna dla Telegrama i aplikacji): ostatnie wiadomości Roberta i Jarvisa,
// trzymane w schowku Apps Script (state.chat) – bez bazy danych. Dzięki niej „a jutro?”, „o 18”,
// „cofnij to” działają bez „Odpowiedz”. Wygasa po 30 min, /clear i „wyczyść czat” ją kasują.
// Bez importów z innych plików lib/ (testy działają na --experimental-strip-types).

export interface Turn { at: number; who: "r" | "j"; text: string }

export const MEMORY_TURNS = 6;               // 3 wymiany
export const MEMORY_TTL_MS = 30 * 60_000;    // 30 min
const TURN_MAX = 300;

/** Bezpieczny odczyt z schowka (śmieci → pusta pamięć) bez wpisów przeterminowanych. */
export function readMemory(raw: unknown, now: number): Turn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is Turn => !!t && typeof t === "object" && (t.who === "r" || t.who === "j") && typeof t.text === "string" && Number.isFinite(t.at))
    .filter((t) => now - t.at <= MEMORY_TTL_MS && t.at <= now + 60_000)
    .slice(-MEMORY_TURNS);
}

/** Dopisuje wymianę (Robert → Jarvis) i obcina do ostatnich MEMORY_TURNS. */
export function pushTurns(history: Turn[], add: { who: "r" | "j"; text: string }[], now: number): Turn[] {
  const fresh = add
    .map((t) => ({ at: now, who: t.who, text: t.text.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, TURN_MAX) }))
    .filter((t) => t.text);
  return [...readMemory(history, now), ...fresh].slice(-MEMORY_TURNS);
}

/** Historia do promptu (najstarsza pierwsza) z przybliżonym czasem. */
export function memoryPrompt(history: Turn[], now: number): string {
  if (!history.length) return "";
  const lines = history.map((t) => {
    const min = Math.max(0, Math.round((now - t.at) / 60_000));
    return `[${min === 0 ? "teraz" : `${min} min temu`}] ${t.who === "r" ? "Robert" : "Jarvis"}: ${t.text}`;
  });
  return lines.join("\n");
}

/** Ostatnie przypomnienie zapisane przez Jarvisa – do „cofnij to” (ważne tak długo jak pamięć). */
export interface LastReminder { undo: string; text: string; at: number }

export function readLastReminder(raw: unknown, now: number): LastReminder | null {
  const r = raw as LastReminder | null;
  if (!r || typeof r.undo !== "string" || typeof r.text !== "string" || !Number.isFinite(r.at)) return null;
  if (!/^[a-v0-9]{5,60}(?::\d{9,11})?$/.test(r.undo)) return null;
  return now - r.at <= MEMORY_TTL_MS ? r : null;
}
