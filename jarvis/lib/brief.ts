// Składa poranny brief: tekst dla agenta głosowego i skrót na SMS.

export interface BriefInput {
  dateLabel: string; // "sobota, 26 września"
  weather: { description: string; tempMin: number; tempMax: number; rainChance: number } | null;
  events: { time: string | null; title: string }[] | null; // null = kalendarz niepodpięty/niedostępny
  userName: string;
}

export function briefFacts(b: BriefInput): string {
  const lines = [`Dzisiaj jest ${b.dateLabel}.`];
  if (b.weather) {
    const w = b.weather;
    lines.push(`Pogoda: ${w.description}, od ${w.tempMin} do ${w.tempMax} stopni, szansa opadów ${w.rainChance}%.`);
  } else {
    lines.push("Pogoda: brak danych (serwis pogodowy nie odpowiedział).");
  }
  if (b.events === null) {
    lines.push("Kalendarz: niepodłączony.");
  } else if (b.events.length === 0) {
    lines.push("Kalendarz: dziś brak wydarzeń.");
  } else {
    lines.push("Kalendarz na dziś:");
    for (const e of b.events) lines.push(`- ${e.time ?? "cały dzień"}: ${e.title}`);
  }
  return lines.join("\n");
}

export function systemPrompt(b: BriefInput): string {
  return `Jesteś Jarvis – osobisty asystent głosowy użytkownika o imieniu ${b.userName}. Mówisz po polsku, uprzejmie, z lekką, kamerdynerską ironią. To rozmowa telefoniczna: krótkie zdania, bez list, bez emoji, bez markdownu, liczby mów słownie.

Twoje zadanie: przekaż poranny brief w maksymalnie 40 sekund – najpierw pogoda i czy wziąć parasol, potem plan dnia (najważniejsze punkty, godziny). Potem zapytaj, czy coś jeszcze. Odpowiadaj tylko na podstawie faktów poniżej; jeśli czegoś nie wiesz, powiedz to wprost i niczego nie zmyślaj. Nie możesz niczego zmieniać w kalendarzu. Gdy użytkownik się żegna albo nie ma więcej pytań, pożegnaj się jednym zdaniem i zakończ rozmowę.

FAKTY:
${briefFacts(b)}`;
}

/** Krótki SMS, gdy telefon nie został odebrany. Bez polskich znaków – GSM-7 mieści 160 znaków w jednym segmencie zamiast 70. */
export function smsText(b: BriefInput): string {
  const parts = [`Jarvis: nie odebrales, wiec krotko.`];
  if (b.weather) parts.push(`${b.weather.description} ${b.weather.tempMin}-${b.weather.tempMax}C, opady ${b.weather.rainChance}%.`);
  if (b.events && b.events.length) {
    const ev = b.events.slice(0, 3).map((e) => `${e.time ?? "caly dzien"} ${e.title}`).join("; ");
    parts.push(`Dzis: ${ev}${b.events.length > 3 ? ` (+${b.events.length - 3})` : ""}.`);
  } else if (b.events) {
    parts.push("Dzis bez wydarzen w kalendarzu.");
  }
  return stripPolish(parts.join(" "));
}

export function stripPolish(s: string): string {
  const map: Record<string, string> = { ą: "a", ć: "c", ę: "e", ł: "l", ń: "n", ó: "o", ś: "s", ź: "z", ż: "z", Ą: "A", Ć: "C", Ę: "E", Ł: "L", Ń: "N", Ó: "O", Ś: "S", Ź: "Z", Ż: "Z" };
  return s.replace(/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g, (c) => map[c]);
}
