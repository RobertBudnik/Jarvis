// Treści wiadomości Telegram (HTML). Czyste funkcje – łatwe do testowania.

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function briefMessage(b: {
  userName: string;
  dateLabel: string;
  weather: { description: string; tempMin: number; tempMax: number; rainChance: number } | null;
  events: { time: string | null; title: string }[] | null;
}): string {
  const lines = [`☀️ <b>Dzień dobry, ${esc(b.userName)}!</b>`, `Dziś ${esc(b.dateLabel)}.`, ""];
  if (b.weather) {
    const w = b.weather;
    lines.push(`🌤 ${esc(w.description)}, ${w.tempMin}–${w.tempMax}°C, opady ${w.rainChance}%${w.rainChance >= 50 ? " – weź parasol ☔" : ""}`);
  } else {
    lines.push("🌤 Pogoda: brak danych.");
  }
  if (b.events === null) {
    // kalendarz niepodpięty – nic nie piszemy
  } else if (!b.events.length) {
    lines.push("📅 Dziś brak wydarzeń w kalendarzu.");
  } else {
    lines.push("", "📅 <b>Plan dnia</b>");
    for (const e of b.events) lines.push(`• ${e.time ?? "cały dzień"} – ${esc(e.title)}`);
  }
  return lines.join("\n");
}

export function reminderMessage(text: string, localTime: string, leadMinutes = 0): string {
  const when = leadMinutes > 0 ? `za ${leadMinutes} min, o ${localTime}` : localTime;
  return `⏰ <b>Przypomnienie</b> (${when})\n${esc(text)}`;
}

export function researchMessage(topics: { title: string; angle: string; url: string; source: string }[], failedSources: string[] = []): string {
  if (!topics.length) {
    return "🧠 W tym tygodniu nie udało się wybrać tematów (brak artykułów albo błąd modelu). Spróbuję za tydzień.";
  }
  const lines = ["🧠 <b>Tematy tygodnia – AI i cyberbezpieczeństwo</b>", ""];
  topics.forEach((t, i) => {
    lines.push(`<b>${i + 1}. ${esc(t.title)}</b>`, esc(t.angle), `<a href="${esc(t.url)}">${esc(t.source)} →</a>`, "");
  });
  if (failedSources.length) lines.push(`<i>Niedostępne źródła: ${esc(failedSources.join(", "))}</i>`);
  return lines.join("\n").trim();
}
