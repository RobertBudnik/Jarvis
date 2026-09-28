import { test } from "node:test";
import assert from "node:assert/strict";
import { warsawToUtc, warsawDate, warsawWeekday } from "../lib/time.ts";
import { eventsForDay } from "../lib/calendar.ts";
import { parseForecast } from "../lib/weather.ts";
import { safeEqual } from "../lib/auth.ts";

test("7:30 w Polsce latem = 5:30 UTC, zimą = 6:30 UTC", () => {
  assert.equal(warsawToUtc("2026-09-27", "07:30").toISOString(), "2026-09-27T05:30:00.000Z");
  assert.equal(warsawToUtc("2026-12-01", "07:30").toISOString(), "2026-12-01T06:30:00.000Z");
});

test("dzień zmiany czasu (25.10.2026) – 7:30 już czasu zimowego", () => {
  assert.equal(warsawToUtc("2026-10-25", "07:30").toISOString(), "2026-10-25T06:30:00.000Z");
});

test("warsawDate – tuż po północy w Polsce to już następny dzień", () => {
  assert.equal(warsawDate(new Date("2026-09-26T22:30:00Z")), "2026-09-27");
});

const ICS = [
  "BEGIN:VCALENDAR",
  "BEGIN:VEVENT", "DTSTART:20260927T080000Z", "SUMMARY:Wykład\\, AI", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTART;TZID=Europe/Warsaw:20260927T090000", "SUMMARY:Standup", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20260927", "SUMMARY:Urodziny Ani", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTART:20260928T080000Z", "SUMMARY:Jutro", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTART:20260927T120000Z", "STATUS:CANCELLED", "SUMMARY:Odwołane", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("kalendarz: tylko dzisiejsze, bez odwołanych, UTC przeliczone na czas polski", () => {
  assert.deepEqual(eventsForDay(ICS, "2026-09-27"), [
    { time: null, title: "Urodziny Ani" },
    { time: "09:00", title: "Standup" },
    { time: "10:00", title: "Wykład, AI" },
  ]);
});

test("pogoda z Open-Meteo", () => {
  const w = parseForecast({ daily: { weather_code: [61], temperature_2m_max: [14.6], temperature_2m_min: [7.2], precipitation_probability_max: [80] } });
  assert.deepEqual(w, { description: "lekki deszcz", tempMin: 7, tempMax: 15, rainChance: 80 });
});

test("safeEqual", () => {
  assert.ok(safeEqual("abc", "abc"));
  assert.ok(!safeEqual("abc", "abd"));
  assert.ok(!safeEqual(null, "abc"));
  assert.ok(!safeEqual("", ""));
});

// ---------- wydarzenia cykliczne ----------
const cal = (...events: string[][]) => ["BEGIN:VCALENDAR", ...events.flatMap((e) => ["BEGIN:VEVENT", ...e, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");
const titles = (ics: string, day: string) => eventsForDay(ics, day).map((e) => `${e.time ?? "all"} ${e.title}`);

test("RRULE WEEKLY z BYDAY, INTERVAL i EXDATE", () => {
  // Pon i śr, co 2 tygodnie od pon 2026-09-07, bez 2026-09-23
  const ics = cal(["UID:a", "DTSTART;TZID=Europe/Warsaw:20260907T101500", "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE", "EXDATE;TZID=Europe/Warsaw:20260923T101500", "SUMMARY:Siłownia"]);
  assert.deepEqual(titles(ics, "2026-09-07"), ["10:15 Siłownia"]);
  assert.deepEqual(titles(ics, "2026-09-09"), ["10:15 Siłownia"]);
  assert.deepEqual(titles(ics, "2026-09-14"), []); // tydzień przerwy
  assert.deepEqual(titles(ics, "2026-09-21"), ["10:15 Siłownia"]);
  assert.deepEqual(titles(ics, "2026-09-23"), []); // EXDATE
  assert.deepEqual(titles(ics, "2026-09-01"), []); // przed startem
});

test("RRULE DAILY z COUNT i UNTIL", () => {
  const count = cal(["UID:b", "DTSTART;TZID=Europe/Warsaw:20260926T200000", "RRULE:FREQ=DAILY;COUNT=3", "SUMMARY:Tabletka"]);
  assert.deepEqual(titles(count, "2026-09-28"), ["20:00 Tabletka"]);
  assert.deepEqual(titles(count, "2026-09-29"), []);
  const until = cal(["UID:c", "DTSTART;TZID=Europe/Warsaw:20260926T080000", "RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20261001T215959Z", "SUMMARY:Podlać"]);
  assert.deepEqual(titles(until, "2026-09-30"), ["08:00 Podlać"]);
  assert.deepEqual(titles(until, "2026-09-29"), []);
  assert.deepEqual(titles(until, "2026-10-02"), []);
});

test("RRULE MONTHLY / YEARLY, nieobsługiwane reguły pomijane", () => {
  const ics = cal(
    ["UID:d", "DTSTART;VALUE=DATE:20260110", "RRULE:FREQ=MONTHLY", "SUMMARY:Czynsz"],
    ["UID:e", "DTSTART;VALUE=DATE:20200315", "RRULE:FREQ=YEARLY", "SUMMARY:Urodziny mamy"],
    ["UID:f", "DTSTART;TZID=Europe/Warsaw:20260914T090000", "RRULE:FREQ=MONTHLY;BYDAY=2MO", "SUMMARY:Nieobsługiwane"],
  );
  assert.deepEqual(titles(ics, "2026-10-10"), ["all Czynsz"]);
  assert.deepEqual(titles(ics, "2027-03-15"), ["all Urodziny mamy"]);
  assert.deepEqual(titles(ics, "2026-10-12"), []);
});

test("RECURRENCE-ID: przesunięte wystąpienie zastępuje oryginał", () => {
  const ics = cal(
    ["UID:g", "DTSTART;TZID=Europe/Warsaw:20260901T090000", "RRULE:FREQ=DAILY", "SUMMARY:Standup"],
    ["UID:g", "RECURRENCE-ID;TZID=Europe/Warsaw:20260927T090000", "DTSTART;TZID=Europe/Warsaw:20260927T110000", "SUMMARY:Standup"],
  );
  assert.deepEqual(titles(ics, "2026-09-27"), ["11:00 Standup"]);
  assert.deepEqual(titles(ics, "2026-09-28"), ["09:00 Standup"]);
});

// ---------- przypomnienia ----------
test("weekday w Polsce (pon = 1)", () => {
  assert.equal(warsawWeekday(new Date("2026-09-28T04:00:00Z")), 1);
  assert.equal(warsawWeekday(new Date("2026-09-27T22:30:00Z")), 1); // niedziela 22:30 UTC = pon 0:30 w PL
});

// ---------- research ----------
