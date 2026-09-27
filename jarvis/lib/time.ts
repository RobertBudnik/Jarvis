// Czas polski (Europe/Warsaw) bez zewnętrznych bibliotek – obsługuje zmianę czasu letni/zimowy.

const TZ = "Europe/Warsaw";

/** Data "YYYY-MM-DD" w Polsce dla podanej chwili. */
export function warsawDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Przesunięcie Warszawy względem UTC w minutach dla podanej chwili (60 zimą, 120 latem). */
function warsawOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** Zamienia polski czas lokalny ("YYYY-MM-DD" + "HH:MM") na moment UTC. */
export function warsawToUtc(date: string, time: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  // Dwa przebiegi, żeby trafić w poprawny offset także w dniu zmiany czasu.
  let guess = new Date(naive - warsawOffsetMinutes(new Date(naive)) * 60000);
  guess = new Date(naive - warsawOffsetMinutes(guess) * 60000);
  return guess;
}

/**
 * Kiedy Jarvis ma zadzwonić dziś. Zwraca ISO (do schedulePlan.earliestAt),
 * albo null, jeśli ta godzina już minęła – wtedy dzwonimy od razu.
 */
export function todaysCallTime(now: Date, callTime: string): string | null {
  const target = warsawToUtc(warsawDate(now), callTime);
  return target.getTime() > now.getTime() + 60_000 ? target.toISOString() : null;
}

/** "sobota, 26 września" */
export function polishDateLabel(now: Date): string {
  return new Intl.DateTimeFormat("pl-PL", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(now);
}

/** Dzień tygodnia w Polsce: 1 = poniedziałek … 7 = niedziela. */
export function warsawWeekday(now: Date): number {
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(now);
  return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(wd) + 1;
}

/**
 * Okno bieżącego uruchomienia crona (co `minutes` min). Zaokrąglamy do najbliższej granicy,
 * więc opóźnienie crona do ±połowy interwału nie powoduje ani pominięć, ani duplikatów.
 * Okno = [granica, granica + minutes) – przypomnienie przychodzi najwyżej `minutes` min przed czasem, nigdy po.
 */
export function tickWindow(now: Date, minutes: number): { start: Date; end: Date } {
  const step = minutes * 60_000;
  const start = Math.round(now.getTime() / step) * step;
  return { start: new Date(start), end: new Date(start + step) };
}

export function inWindow(at: Date, w: { start: Date; end: Date }): boolean {
  return at.getTime() >= w.start.getTime() && at.getTime() < w.end.getTime();
}
