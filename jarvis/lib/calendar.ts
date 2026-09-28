// Kalendarz przez prywatny adres iCal (Google Calendar → Ustawienia kalendarza →
// "Tajny adres w formacie iCal"). Bez OAuth i bez bazy danych.
//
// Obsługiwane powtórzenia (RRULE): DAILY, WEEKLY (z BYDAY), MONTHLY (ten sam dzień miesiąca),
// YEARLY, INTERVAL, COUNT, UNTIL, EXDATE oraz pojedyncze zmiany/odwołania wystąpień (RECURRENCE-ID).
// Nieobsługiwane (wydarzenie jest pomijane): np. "drugi poniedziałek miesiąca" (MONTHLY;BYDAY=2MO), BYSETPOS.
// Czasy z TZID traktujemy jako czas polski (Europe/Warsaw).

export interface CalendarEvent {
  time: string | null; // "HH:MM" czasu polskiego albo null dla całodniowych
  title: string;
}

interface Local { date: string; time: string | null }

interface RawEvent {
  uid: string;
  start: Local | null;
  title: string;
  cancelled: boolean;
  rrule: Record<string, string> | null;
  exdates: Set<string>;
  recurrenceId: string | null; // lokalna data zmienionego wystąpienia
}

function unfold(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
}

function unescapeText(s: string): string {
  return s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
}

function warsawParts(d: Date): Local & { time: string } {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(d);
  const g = (t: string) => f.find((p) => p.type === t)!.value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, time: `${g("hour")}:${g("minute")}` };
}

/** Wartość DATE / DATE-TIME z iCal → lokalna (polska) data i godzina. */
function parseIcsDate(key: string, value: string): Local | null {
  if (/^\d{8}$/.test(value) || /VALUE=DATE(?!-)/.test(key)) {
    return { date: `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`, time: null };
  }
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return null;
  if (m[7] === "Z") return warsawParts(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])));
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` };
}

function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
function weekday(date: string): string {
  return WEEKDAYS[new Date(dayNumber(date) * 86_400_000).getUTCDay()];
}
/** Numer dnia poniedziałku tygodnia, w którym leży data (WKST=MO). */
function mondayOf(date: string): number {
  const n = dayNumber(date);
  const dow = (new Date(n * 86_400_000).getUTCDay() + 6) % 7; // pon=0
  return n - dow;
}

/** Czy reguła (bez COUNT/UNTIL/EXDATE) generuje wystąpienie w danym dniu. null = reguła nieobsługiwana. */
function ruleMatches(rule: Record<string, string>, start: string, day: string): boolean | null {
  if (rule.BYSETPOS || rule.BYYEARDAY || rule.BYWEEKNO || rule.BYHOUR) return null;
  const interval = Math.max(1, Number(rule.INTERVAL ?? 1));
  const [sy, sm, sd] = start.split("-").map(Number);
  const [y, m, d] = day.split("-").map(Number);
  switch (rule.FREQ) {
    case "DAILY":
      return (dayNumber(day) - dayNumber(start)) % interval === 0;
    case "WEEKLY": {
      const days = rule.BYDAY ? rule.BYDAY.split(",") : [weekday(start)];
      if (days.some((x) => !/^(SU|MO|TU|WE|TH|FR|SA)$/.test(x))) return null;
      if (!days.includes(weekday(day))) return false;
      return ((mondayOf(day) - mondayOf(start)) / 7) % interval === 0;
    }
    case "MONTHLY":
      if (rule.BYDAY) return null;
      if (rule.BYMONTHDAY && rule.BYMONTHDAY !== String(sd)) return null;
      return d === sd && ((y - sy) * 12 + (m - sm)) % interval === 0;
    case "YEARLY":
      if (rule.BYDAY || (rule.BYMONTH && rule.BYMONTH !== String(sm))) return null;
      return m === sm && d === sd && (y - sy) % interval === 0;
    default:
      return null;
  }
}

function occursOn(ev: RawEvent, day: string): boolean {
  const start = ev.start!.date;
  if (!ev.rrule) return start === day;
  if (dayNumber(day) < dayNumber(start) || ev.exdates.has(day)) return false;
  const rule = ev.rrule;
  if (rule.UNTIL) {
    const until = parseIcsDate(/T/.test(rule.UNTIL) ? "UNTIL" : "UNTIL;VALUE=DATE", rule.UNTIL);
    if (until && dayNumber(day) > dayNumber(until.date)) return false;
  }
  if (!ruleMatches(rule, start, day)) return false;
  if (rule.COUNT) {
    // Liczymy wystąpienia od początku (EXDATE też zużywa licznik, zgodnie z RFC 5545).
    const limit = Number(rule.COUNT);
    let n = 0;
    for (let k = dayNumber(start); k <= dayNumber(day); k++) {
      const dt = new Date(k * 86_400_000).toISOString().slice(0, 10);
      if (ruleMatches(rule, start, dt)) n++;
      if (n > limit) return false;
    }
  }
  return true;
}

export function parseEvents(ics: string): RawEvent[] {
  const events: RawEvent[] = [];
  let cur: RawEvent | null = null;
  for (const line of unfold(ics)) {
    if (line === "BEGIN:VEVENT") {
      cur = { uid: "", start: null, title: "", cancelled: false, rrule: null, exdates: new Set(), recurrenceId: null };
      continue;
    }
    if (line === "END:VEVENT") { if (cur?.start) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx);
    const name = key.split(";")[0];
    const value = line.slice(idx + 1);
    if (name === "UID") cur.uid = value;
    else if (name === "DTSTART") cur.start = parseIcsDate(key, value);
    else if (name === "SUMMARY") cur.title = unescapeText(value);
    else if (name === "STATUS" && value === "CANCELLED") cur.cancelled = true;
    else if (name === "RRULE") cur.rrule = Object.fromEntries(value.split(";").map((p) => p.split("=") as [string, string]));
    else if (name === "EXDATE") for (const v of value.split(",")) { const p = parseIcsDate(key, v); if (p) cur.exdates.add(p.date); }
    else if (name === "RECURRENCE-ID") cur.recurrenceId = parseIcsDate(key, value)?.date ?? null;
  }
  return events;
}

/** Zwraca wydarzenia z danego dnia ("YYYY-MM-DD", czas polski), posortowane po godzinie. */
export function eventsForDay(ics: string, day: string): CalendarEvent[] {
  const events = parseEvents(ics);
  // Wystąpienia nadpisane przez osobny VEVENT z RECURRENCE-ID (przesunięte lub odwołane).
  const overridden = new Set(events.filter((e) => e.recurrenceId).map((e) => `${e.uid}|${e.recurrenceId}`));
  const out: CalendarEvent[] = [];
  for (const ev of events) {
    if (ev.cancelled) continue;
    if (!ev.recurrenceId && ev.rrule && overridden.has(`${ev.uid}|${day}`)) continue;
    if (occursOn(ev, day)) out.push({ time: ev.start!.time, title: ev.title || "(bez tytułu)" });
  }
  return out.sort((a, b) => (a.time ?? "00:00").localeCompare(b.time ?? "00:00"));
}

export async function fetchEvents(icsUrl: string, day: string): Promise<CalendarEvent[]> {
  const res = await fetch(icsUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Kalendarz: HTTP ${res.status}`);
  return eventsForDay(await res.text(), day);
}

/** Znacznik „⏰” na początku tytułu = przypomnienie dokładnie o godzinie wydarzenia (bez wyprzedzenia). */
export const EXACT_MARK = "⏰";

export function splitExactMark(title: string): { exact: boolean; text: string } {
  const t = title.trim();
  if (!t.startsWith(EXACT_MARK)) return { exact: false, text: t };
  return { exact: true, text: t.slice(EXACT_MARK.length).replace(/^️/, "").trim() || "(bez tytułu)" };
}

export interface DueReminder { localTime: string; lead: number; text: string }

/**
 * Które przypomnienia wypadają w oknie crona `w`.
 * Zwykłe wydarzenie: start w oknie przesuniętym o `leadMinutes`. Wydarzenie z „⏰”: start w samym oknie.
 * Całodniowe: o `allDayTime` (null = pomijane). Funkcje czasu wstrzykiwane (lib/time.ts), żeby moduł nie miał zależności runtime.
 */
export function dueReminders(o: {
  ics: string;
  w: { start: Date; end: Date };
  leadMinutes: number;
  allDayTime: string | null;
  toUtc: (date: string, time: string) => Date;
  dateOf: (at: Date) => string;
}): DueReminder[] {
  const leadMs = o.leadMinutes * 60_000;
  const shifted = { start: new Date(o.w.start.getTime() + leadMs), end: new Date(o.w.end.getTime() + leadMs) };
  const inside = (at: Date, win: { start: Date; end: Date }) => at.getTime() >= win.start.getTime() && at.getTime() < win.end.getTime();
  // Okna mogą przechodzić przez północ – sprawdzamy wszystkie dni, których dotykają.
  const days = [...new Set([o.w.start, new Date(o.w.end.getTime() - 1), shifted.start, new Date(shifted.end.getTime() - 1)].map(o.dateOf))];
  const due: DueReminder[] = [];
  for (const day of days) {
    for (const e of eventsForDay(o.ics, day)) {
      const { exact, text } = splitExactMark(e.title);
      if (e.time) {
        if (inside(o.toUtc(day, e.time), exact ? o.w : shifted)) due.push({ localTime: e.time, lead: exact ? 0 : o.leadMinutes, text });
      } else if (o.allDayTime && inside(o.toUtc(day, o.allDayTime), o.w)) {
        due.push({ localTime: "cały dzień", lead: 0, text });
      }
    }
  }
  return due;
}
