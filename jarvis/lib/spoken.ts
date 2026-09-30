// Teksty do przeczytania na głos (Gemini TTS). Bez HTML i emoji, krótkie zdania.
// Czyste funkcje – łatwe do testowania.

interface SpokenBrief {
  userName: string;
  city?: string;
  dateLabel: string;
  weather: { description: string; tempMin: number; tempMax: number; rainChance: number } | null;
  events: { time: string | null; title: string }[] | null;
}

/** Usuwa emoji i znaczniki, które lektor przeczytałby dziwnie. */
export function cleanForSpeech(s: string): string {
  return s
    .replace(/<[^>]+>/g, " ")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** "07:30" → "7:30", "10:00" → "10:00" (bez wiodącego zera, lepiej brzmi). */
export function spokenTime(t: string): string {
  return t.replace(/^0(\d)/, "$1");
}

function degrees(n: number): string {
  const a = Math.abs(n);
  if (a === 1) return `${n} stopień`;
  const last = a % 10, lastTwo = a % 100;
  return last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? `${n} stopnie` : `${n} stopni`;
}

export function spokenBrief(b: SpokenBrief): string {
  const parts = [`Dzień dobry, ${b.userName}. Dziś ${b.dateLabel}.`];
  if (b.weather) {
    const w = b.weather;
    parts.push(`Pogoda${!b.city || b.city === "Poznań" ? " w Poznaniu" : ` – ${b.city}`}: ${w.description}, od ${w.tempMin} do ${degrees(w.tempMax)}, szansa opadów ${w.rainChance} procent.`);
    if (w.rainChance >= 50) parts.push("Weź parasol.");
  } else {
    parts.push("Nie udało mi się sprawdzić pogody.");
  }
  if (b.events !== null) {
    if (!b.events.length) {
      parts.push("W kalendarzu nie masz dziś żadnych wydarzeń.");
    } else {
      parts.push(b.events.length === 1 ? "Masz dziś jedno wydarzenie." : "Plan dnia.");
      for (const e of b.events) {
        const title = cleanForSpeech(e.title);
        parts.push(e.time ? `O ${spokenTime(e.time)}: ${title}.` : `Przez cały dzień: ${title}.`);
      }
    }
  }
  parts.push("Miłego dnia.");
  return parts.join(" ");
}

export function spokenReminder(text: string, localTime: string, leadMinutes = 0): string {
  const what = cleanForSpeech(text);
  if (leadMinutes > 0) return `Przypomnienie. Za ${leadMinutes} minut, o ${spokenTime(localTime)}: ${what}.`;
  return `Przypomnienie na dziś: ${what}.`;
}
