// Przypomnienia = wydarzenia w osobnym kalendarzu "Jarvis".
// Tag w tytule wybiera kanał: "[tel] Zadzwoń do promotora" → telefon, "[sms] Oddać projekt" → SMS.
// Bez tagu → SMS. Wydarzenia całodniowe → SMS o REMINDER_ALLDAY_TIME.

export type Channel = "call" | "sms";

export interface Reminder {
  channel: Channel;
  text: string;
  at: string; // ISO UTC
  localTime: string; // "HH:MM" czasu polskiego
}

export function parseTag(title: string): { channel: Channel; text: string } {
  const m = title.match(/^\s*\[(tel|telefon|call|sms)\]\s*/i);
  if (!m) return { channel: "sms", text: title.trim() };
  return { channel: /sms/i.test(m[1]) ? "sms" : "call", text: title.slice(m[0].length).trim() };
}

/**
 * Plan przypomnień na dany dzień. Pomija te, których godzina już minęła.
 * toUtc przekazywane z zewnątrz (lib/time.ts), żeby moduł nie miał zależności runtime.
 */
export function planReminders(
  events: { time: string | null; title: string }[],
  day: string,
  now: Date,
  allDayTime: string,
  toUtc: (date: string, time: string) => Date,
): Reminder[] {
  const out: Reminder[] = [];
  for (const e of events) {
    const localTime = e.time ?? allDayTime;
    const at = toUtc(day, localTime);
    if (at.getTime() <= now.getTime()) continue;
    const { channel, text } = parseTag(e.title);
    out.push({ channel: e.time ? channel : "sms", text, at: at.toISOString(), localTime });
  }
  return out;
}

export function reminderSms(text: string, localTime: string): string {
  return `Jarvis: przypomnienie (${localTime}): ${text}`;
}
