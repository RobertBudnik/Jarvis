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

export function planMessage(dateLabel: string, events: { time: string | null; title: string }[]): string {
  if (!events.length) return `📅 <b>${esc(dateLabel)}</b>\nBrak wydarzeń w kalendarzu.`;
  const lines = [`📅 <b>Plan: ${esc(dateLabel)}</b>`];
  for (const e of events) lines.push(`• ${e.time ?? "cały dzień"} – ${esc(e.title)}`);
  return lines.join("\n");
}

export function reminderSavedMessage(o: { dateLabel: string; time: string; text: string; soon: boolean; duplicate: boolean }): string {
  const lines = [`✅ <b>Zapisane${o.duplicate ? " (już było)" : ""}:</b> ${esc(o.dateLabel)}, ${o.time}`, `⏰ ${esc(o.text)}`];
  if (o.soon) lines.push("", "<i>Uwaga: Google odświeża kalendarz z opóźnieniem – przypomnienie za mniej niż godzinę może nie dojść.</i>");
  return lines.join("\n");
}

export interface HelpConfig {
  voice: boolean; voiceName: string;
  calendarRead: boolean; remindersRead: boolean; calendarWrite: boolean; gemini: boolean; cleanup: boolean;
  briefTime: string; researchDay: number; researchTime: string; leadMinutes: number;
  /** „Jarvis dzwoni” (program na Macu): wyłączone / online / offline + ile minut temu był ping. */
  calls?: { state: "off" | "online" | "offline"; minutesAgo: number | null };
  /** Groq (zapas albo główny model AI). */
  groq?: boolean; aiPrimary?: "gemini" | "groq";
}

const DAYS_ACC = ["", "poniedziałki", "wtorki", "środy", "czwartki", "piątki", "soboty", "niedziele"];

export function helpMessage(c: HelpConfig): string {
  const ok = (b: boolean) => (b ? "✅" : "❌");
  return [
    "🤖 <b>Jarvis – pomoc</b>",
    "",
    "<b>Pisz normalnie – pamiętam ostatnie wiadomości (30 min)</b>",
    "• „przypomnij mi jutro o 10 o kolokwium” → zapis w kalendarzu + przycisk ↩️ Cofnij",
    "• „co mam w piątek?” · „daj brief” · „daj tematy na posty”",
    "• „jaka pogoda jutro?” · „cofnij to” · „wyczyść czat” · „brief o 7” · „wyłącz głosówki”",
    "• dowolne pytanie – na głos odpowiadam głosem, na tekst tekstem",
    "• kontekst: użyj <b>Odpowiedz</b> na mojej wiadomości (np. gdy pytam „o której?”)",
    "",
    "<b>Komendy</b> (działają nawet bez Gemini)",
    "/plan (/dziś) – plan na dziś · /jutro – plan na jutro",
    "/brief – brief teraz · /research (/tematy) – tematy tygodnia · /help (/pomoc) – ta pomoc",
    "/clear (/wyczyść) – czyści czat, zostaje poranny brief i przypięty research",
    "/szukaj temat – szybki research z internetu (3–5 punktów + źródła)",
    "/app – logowanie do aplikacji Jarvisa na telefonie",
    "Wpisz „/”, a Telegram pokaże menu komend.",
    "",
    "<b>Harmonogram</b>",
    `☀️ Brief: codziennie o ${esc(c.briefTime)}${c.cleanup ? " – i czyszczę czat: zostaje nowy brief i przypięty research" : ""}`,
    `⏰ Przypomnienia: ${c.leadMinutes} min przed wydarzeniem; „⏰” na początku tytułu = dokładnie o czasie`,
    `🧠 Research: ${DAYS_ACC[c.researchDay] ?? `dzień ${c.researchDay}`} o ${esc(c.researchTime)} (przypinam najnowszy)`,
    ...(c.cleanup ? ["🧹 Czyszczenie: znika wszystko sprzed briefu oprócz przypiętej wiadomości (max 48 h wstecz)"] : []),
    "",
    "<b>Status</b>",
    `${ok(c.voice)} Głosówki${c.voice ? ` (głos: ${esc(c.voiceName)})` : ""}`,
    `${ok(c.calendarRead)} Kalendarz w briefie · ${ok(c.remindersRead)} przypomnienia`,
    `${ok(c.calendarWrite)} Zapis przypomnień do kalendarza`,
    `${ok(c.gemini)} Gemini (rozmowa, research, głos)${c.aiPrimary === "groq" ? " – zapas" : c.groq ? " – główny" : ""}`,
    `${ok(!!c.groq)} Groq (${c.aiPrimary === "groq" ? "główny model rozmowy" : "zapas rozmowy i researchu"}, /szukaj)`,
    `${ok(c.cleanup)} Poranne czyszczenie czatu`,
    ...(c.calls && c.calls.state !== "off" ? [callsStatusLine(c.calls)] : []),
  ].join("\n");
}

function callsStatusLine(c: { state: "off" | "online" | "offline"; minutesAgo: number | null }): string {
  const ago = c.minutesAgo === null ? "brak pingu" : `ping ${c.minutesAgo} min temu`;
  return c.state === "online"
    ? `✅ Dzwonienie (Mac online, ${ago})`
    : `❌ Dzwonienie – Mac offline (${ago}), przypomnienia idą jako głosówki`;
}

/** Fallback „Jarvis dzwoni”: nie odebrałeś albo połączenie się nie udało → przypomnienie na czacie. */
export function missedCallMessage(result: "noanswer" | "error", text: string): string {
  const head = result === "noanswer" ? "📵 <i>Dzwoniłem 2 razy – nie odebrałeś.</i>" : "📵 <i>Nie udało mi się zadzwonić.</i>";
  return text ? `${head}\n${esc(text)}` : head;
}

export function helpConfigFromEnv(e: Record<string, string | undefined>): HelpConfig {
  return {
    voice: e.VOICE_MESSAGES !== "0",
    voiceName: e.TTS_VOICE || "Charon",
    calendarRead: !!e.CALENDAR_ICS_URL,
    remindersRead: !!e.REMINDERS_ICS_URL,
    calendarWrite: (!!e.APPS_SCRIPT_URL && !!e.APPS_SCRIPT_SECRET) || (!!e.GOOGLE_SERVICE_ACCOUNT_JSON && !!e.GOOGLE_CALENDAR_ID),
    gemini: !!e.GEMINI_API_KEY,
    cleanup: e.CLEANUP !== "0",
    briefTime: e.BRIEF_TIME || "07:30",
    researchDay: Number(e.RESEARCH_DAY || 1),
    researchTime: e.RESEARCH_TIME || "08:00",
    leadMinutes: Number(e.REMINDER_LEAD_MINUTES || 15),
    groq: !!e.GROQ_API_KEY?.trim(),
    aiPrimary: e.AI_PRIMARY === "groq" ? "groq" : "gemini",
  };
}

export function unknownCommandMessage(raw: string): string {
  return `❓ Nie znam komendy /${esc(raw.slice(0, 40))}.\nDostępne: /plan, /jutro, /brief, /research, /szukaj, /clear, /help`;
}

/** Odpowiedź, gdy Gemini zawiedzie. 503/429 (przeciążenie, limit) → ludzki komunikat zamiast surowego błędu. */
export function geminiErrorMessage(e: unknown, alsoGroq = false): string {
  const status = (e as { status?: number } | null)?.status;
  const commands = "Komendy działają zawsze: /plan, /jutro, /brief, /research";
  if (status === 503 || status === 429) return `😵 ${alsoGroq ? "Gemini i Groq są teraz przeciążone" : "Gemini jest teraz przeciążony"} – spróbuj za chwilę.\n${commands}`;
  const detail = e instanceof Error ? e.message : String(e);
  return `⚠️ Nie udało mi się teraz zrozumieć wiadomości (Gemini: ${esc(detail).slice(0, 200)}).\n${commands}`;
}

/** Pierwsza linijka odpowiedzi na głosówkę: co Jarvis usłyszał. */
export function heardMessage(heard: string): string {
  const h = heard.length > 300 ? heard.slice(0, 299) + "…" : heard;
  return `🎙 <i>Usłyszałem: „${esc(h)}”</i>\n\n`;
}

/** HTML Telegrama → zwykły tekst (dla aplikacji): bez znaczników, z odkodowanymi &amp; &lt; &gt;. */
export function htmlToText(html: string): string {
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
}

export function appLoginMessage(link: string, code: string): string {
  return [
    "📱 <b>Logowanie do aplikacji Jarvisa</b>",
    `<a href="${esc(link)}">Otwórz aplikację i zaloguj się</a>`,
    `Albo wpisz w aplikacji kod: <code>${esc(code)}</code>`,
    "<i>Link i kod są ważne ok. 10 minut.</i>",
  ].join("\n");
}

/** Dopisek pod odpowiedzią, gdy odpowiedział Groq (tylko w tekście – głos go nie czyta). */
export const GROQ_TAG = "\n\n<i>⚡ Groq</i>";

// ---------- /szukaj: czytelny wynik z modelu z wyszukiwarką ----------
// GPT-OSS często zwraca markdown, tabele i znaczniki cytowań „【…】” – Telegram ich nie renderuje,
// więc tekst czyścimy i składamy sami: krótkie punkty „nagłówek – zdanie”, odstęp, źródła jako domeny.

export interface WebPoint { head: string | null; body: string }

const POINT_MAX = 220;

function cutWords(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max * 0.6)).replace(/[\s,;:–-]+$/, "")}…`;
}

/** Tekst z modelu → max 5 krótkich punktów (nagłówek opcjonalny). Odporne na markdown, tabele, jeden blok tekstu. */
export function webPoints(text: string, max = 5): WebPoint[] {
  const clean = text
    .replace(/【[^】]*】/g, "")                                  // cytowania GPT-OSS
    .replace(/\[([^\]]+)\]\((?:https?:)?[^)]*\)/g, "$1")        // [tekst](link) → tekst
    .replace(/https?:\/\/\S+/g, "")                             // gołe adresy (źródła dajemy osobno)
    .replace(/\*\*|__|`/g, "");
  const lines: string[] = [];
  for (const raw of clean.split("\n")) {
    let l = raw.trim();
    if (!l || /^#{1,6}\s/.test(l) || /^\|?[\s:|-]+\|?$/.test(l)) continue;   // nagłówki markdown, separatory tabel
    if (l.startsWith("|")) l = l.split("|").map((c) => c.trim()).filter(Boolean).join(" – ");  // wiersz tabeli
    lines.push(l);
  }
  const bulletRe = /^(?:[•\-*·]|\d+[.)])\s+/;
  const bullets = lines.filter((l) => bulletRe.test(l));
  const items = bullets.length >= 2
    ? bullets.map((l) => l.replace(bulletRe, ""))
    : lines.join(" ").split(/(?<=[.!?])\s+(?=[A-ZĄĆĘŁŃÓŚŹŻ0-9„"])/);
  const out: WebPoint[] = [];
  for (const item of items) {
    const t = item.replace(/\s+/g, " ").replace(/^[•\-*·]\s*/, "").trim();
    if (t.length < 3) continue;
    const m = t.match(/^(.{2,60}?)\s+[–—-]\s+(.+)$/) ?? t.match(/^([^:]{2,60}):\s+(.+)$/);
    const head = m ? m[1].trim().replace(/[.:]$/, "") : null;
    const body = m ? m[2].trim() : t;
    out.push({ head, body: cutWords(body, POINT_MAX - (head?.length ?? 0)) });
    if (out.length >= max) break;
  }
  return out;
}

/** To samo do przeczytania głosem. */
export function webSpoken(text: string): string {
  return webPoints(text).map((p) => (p.head ? `${p.head}: ${p.body}` : p.body)).join(" ") || "Nie znalazłem konkretnych informacji.";
}

function domainOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

/** Research z internetu na żądanie: czytelne punkty + źródła (domeny) wyłącznie z wyników wyszukiwarki. */
export function webResearchMessage(query: string, text: string, sources: { title: string; url: string }[]): string {
  const points = webPoints(text);
  const body = points.length
    ? points.map((p) => `• ${p.head ? `<b>${esc(p.head)}</b> – ` : ""}${esc(p.body)}`).join("\n\n")
    : "• Nie znalazłem konkretnych informacji.";
  const seen = new Set<string>();
  const links: string[] = [];
  for (const src of sources) {
    const d = domainOf(src.url);
    if (!d || seen.has(d)) continue;
    seen.add(d);
    links.push(`<a href="${esc(src.url)}">${esc(d)}</a>`);
    if (links.length >= 4) break;
  }
  const footer = links.length ? `🔗 <b>Źródła:</b> ${links.join(" · ")}` : "<i>Brak źródeł z wyszukiwarki – traktuj to ostrożnie.</i>";
  return `🔎 <b>${esc(query.slice(0, 120))}</b>\n\n${body}\n\n${footer}`;
}

export function webUsageMessage(): string {
  return "🔎 Napisz, czego szukać, np. <code>/szukaj nowości w Gemini</code>.";
}

// ---------- rozmowa „po ludzku”: pogoda, potwierdzenia ----------

export function weatherMessage(o: { label: string; city: string; w: { description: string; tempMin: number; tempMax: number; rainChance: number } }): string {
  const rain = o.w.rainChance >= 50 ? " – weź parasol ☂️" : "";
  return `🌤 <b>${esc(o.label)} w mieście ${esc(o.city)}</b>\n${esc(o.w.description)}, ${o.w.tempMin}…${o.w.tempMax}°C, szansa opadów ${o.w.rainChance}%${rain}`;
}

const SETTING_LABELS: Record<string, string> = {
  briefTime: "godzinę porannego briefu", researchTime: "godzinę researchu", leadMinutes: "wyprzedzenie przypomnień",
  voiceMessages: "głosówki", cleanup: "poranne czyszczenie czatu", voice: "głos Jarvisa", aiPrimary: "główny model AI",
};

/** Ludzki opis wartości ustawienia („włączone”, „30 min”, „Groq”…). */
export function settingValueLabel(key: string, value: string): string {
  if (key === "voiceMessages" || key === "cleanup") return value === "1" ? "włączone" : "wyłączone";
  if (key === "leadMinutes") return value === "0" ? "o czasie" : `${value} min wcześniej`;
  if (key === "aiPrimary") return value === "groq" ? "Groq" : "Gemini";
  return value;
}

export function settingConfirmMessage(key: string, value: string): string {
  return `⚙️ Zmienić ${esc(SETTING_LABELS[key] ?? key)} na <b>${esc(settingValueLabel(key, value))}</b>?`;
}

export function settingDoneMessage(key: string, value: string): string {
  const label = SETTING_LABELS[key] ?? key;
  return `✅ Zmienione: ${esc(label.charAt(0).toUpperCase() + label.slice(1))} – ${esc(settingValueLabel(key, value))}.`;
}
