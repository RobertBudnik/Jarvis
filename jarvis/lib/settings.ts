// Ustawienia zmieniane przez Roberta w aplikacji. Wartości domyślne = zmienne z Vercela;
// nadpisania trzymamy w schowku Apps Script i nakładamy na process.env (reszta kodu czyta env jak dotąd).

export const VOICES = ["Charon", "Kore", "Puck", "Zephyr", "Fenrir", "Leda", "Orus", "Aoede"] as const;

type Kind = "time" | "timeOrEmpty" | "day" | "minutes" | "bool" | "voice" | "text" | "coord" | "provider";

/** Klucz ustawienia → zmienna środowiskowa, typ i domyślna wartość (gdy zmiennej też brak). */
export const SETTINGS: Record<string, { env: string; kind: Kind; fallback: string; max?: number }> = {
  voice: { env: "TTS_VOICE", kind: "voice", fallback: "Charon" },
  style: { env: "TTS_STYLE", kind: "text", fallback: "", max: 200 },
  voiceMessages: { env: "VOICE_MESSAGES", kind: "bool", fallback: "1" },
  briefTime: { env: "BRIEF_TIME", kind: "time", fallback: "07:30" },
  researchDay: { env: "RESEARCH_DAY", kind: "day", fallback: "1" },
  researchTime: { env: "RESEARCH_TIME", kind: "time", fallback: "08:00" },
  leadMinutes: { env: "REMINDER_LEAD_MINUTES", kind: "minutes", fallback: "15" },
  allDayTime: { env: "REMINDER_ALLDAY_TIME", kind: "timeOrEmpty", fallback: "" },
  cleanup: { env: "CLEANUP", kind: "bool", fallback: "1" },
  userName: { env: "USER_NAME", kind: "text", fallback: "Robercie", max: 40 },
  city: { env: "WEATHER_CITY", kind: "text", fallback: "Poznań", max: 60 },
  lat: { env: "WEATHER_LAT", kind: "coord", fallback: "52.4064" },
  lon: { env: "WEATHER_LON", kind: "coord", fallback: "16.9252" },
  aiPrimary: { env: "AI_PRIMARY", kind: "provider", fallback: "gemini" },
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Sprawdza jedno pole; zwraca wartość jako tekst do env albo błąd po polsku. */
export function validateSetting(key: string, value: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const def = SETTINGS[key];
  if (!def) return { ok: false, error: `nieznane ustawienie: ${key}` };
  const v = typeof value === "string" ? value.trim() : value;
  switch (def.kind) {
    case "time": return typeof v === "string" && TIME.test(v) ? { ok: true, value: v } : { ok: false, error: "godzina w formacie GG:MM" };
    case "timeOrEmpty": return v === "" || (typeof v === "string" && TIME.test(v)) ? { ok: true, value: v as string } : { ok: false, error: "godzina GG:MM albo puste" };
    case "day": return Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 7 ? { ok: true, value: String(Number(v)) } : { ok: false, error: "dzień 1–7" };
    case "minutes": return Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 120 ? { ok: true, value: String(Number(v)) } : { ok: false, error: "minuty 0–120" };
    case "bool": return typeof v === "boolean" ? { ok: true, value: v ? "1" : "0" } : { ok: false, error: "tak/nie" };
    case "voice": return (VOICES as readonly string[]).includes(String(v)) ? { ok: true, value: String(v) } : { ok: false, error: "nieznany głos" };
    case "provider": return v === "gemini" || v === "groq" ? { ok: true, value: v } : { ok: false, error: "Gemini albo Groq" };
    case "coord": return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 180 ? { ok: true, value: v.toFixed(4) } : { ok: false, error: "zła współrzędna" };
    case "text": {
      if (typeof v !== "string") return { ok: false, error: "tekst" };
      const clean = v.replace(/[\u0000-\u001f<>]/g, "").slice(0, def.max ?? 100);
      return key === "userName" || key === "city" ? (clean ? { ok: true, value: clean } : { ok: false, error: "nie może być puste" }) : { ok: true, value: clean };
    }
  }
}

/** Zmienne z Vercela dla wszystkich ustawień (zapamiętane na starcie instancji). */
export function envDefaults(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const def of Object.values(SETTINGS)) out[def.env] = env[def.env];
  return out;
}

/** Nakłada nadpisania z aplikacji na env: nadpisanie > zmienna z Vercela > brak. Złe wartości pomija. */
export function applySettings(env: Record<string, string | undefined>, defaults: Record<string, string | undefined>, overrides: Record<string, unknown>): void {
  for (const [key, def] of Object.entries(SETTINGS)) {
    const o = overrides[key];
    const valid = o === undefined || o === null ? null : validateSetting(key, o);
    const value = valid && valid.ok ? valid.value : defaults[def.env];
    if (value === undefined) delete env[def.env]; else env[def.env] = value;
  }
}

/** Bieżące ustawienia dla aplikacji (z env po nałożeniu). */
export function currentSettings(env: Record<string, string | undefined>) {
  const get = (k: string) => env[SETTINGS[k].env] ?? SETTINGS[k].fallback;
  return {
    voice: get("voice"), style: get("style"), voiceMessages: get("voiceMessages") !== "0",
    briefTime: get("briefTime"), researchDay: Number(get("researchDay")), researchTime: get("researchTime"),
    leadMinutes: Number(get("leadMinutes")), allDayTime: get("allDayTime"), cleanup: get("cleanup") !== "0",
    userName: get("userName"), city: get("city"), aiPrimary: get("aiPrimary") === "groq" ? "groq" : "gemini",
  };
}

/** Wartość ustawienia ze słów (on/off, „30”, „7” → 07:00) → typ, który przyjmuje validateSetting. */
export function wordSettingValue(key: string, value: string): unknown {
  const v = value.trim().toLowerCase();
  if (key === "voiceMessages" || key === "cleanup") return /^(on|1|tak|true|włącz|wlacz)/.test(v) ? true : /^(off|0|nie|false|wyłącz|wylacz)/.test(v) ? false : null;
  if (key === "leadMinutes") return Number(v.replace(/[^\d]/g, "")) || (v.includes("0") ? 0 : NaN);
  if (key === "briefTime" || key === "researchTime") {
    const m = v.match(/^(\d{1,2})(?:[:.](\d{2}))?$/);
    return m ? `${m[1].padStart(2, "0")}:${m[2] ?? "00"}` : v;
  }
  if (key === "voice") return value.trim().charAt(0).toUpperCase() + value.trim().slice(1).toLowerCase();
  return v;
}
