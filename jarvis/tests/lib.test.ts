import { test } from "node:test";
import assert from "node:assert/strict";
import { warsawToUtc, todaysCallTime, warsawDate, warsawWeekday } from "../lib/time.ts";
import { parseTag, planReminders, reminderSms } from "../lib/reminders.ts";
import { smsParams } from "../lib/twilio.ts";
import { extractTopics, researchPrompt, researchSms } from "../lib/research.ts";
import { eventsForDay } from "../lib/calendar.ts";
import { parseForecast } from "../lib/weather.ts";
import { smsText, systemPrompt, stripPolish } from "../lib/brief.ts";
import { buildCallPayload, isMissedCall, readWebhook, webhookUrl } from "../lib/vapi.ts";
import { safeEqual } from "../lib/auth.ts";

test("7:30 w Polsce latem = 5:30 UTC, zimą = 6:30 UTC", () => {
  assert.equal(warsawToUtc("2026-09-27", "07:30").toISOString(), "2026-09-27T05:30:00.000Z");
  assert.equal(warsawToUtc("2026-12-01", "07:30").toISOString(), "2026-12-01T06:30:00.000Z");
});

test("dzień zmiany czasu (25.10.2026) – 7:30 już czasu zimowego", () => {
  assert.equal(warsawToUtc("2026-10-25", "07:30").toISOString(), "2026-10-25T06:30:00.000Z");
});

test("cron o 04:00 UTC planuje dzisiejsze 7:30; po 7:30 dzwoni od razu", () => {
  assert.equal(todaysCallTime(new Date("2026-09-27T04:00:00Z"), "07:30"), "2026-09-27T05:30:00.000Z");
  assert.equal(todaysCallTime(new Date("2026-09-27T06:00:00Z"), "07:30"), null);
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

const brief = {
  dateLabel: "niedziela, 27 września",
  weather: { description: "lekki deszcz", tempMin: 7, tempMax: 15, rainChance: 80 },
  events: [{ time: "09:00", title: "Spotkanie zespołu" }],
  userName: "Robercie",
};

test("SMS mieści się w jednym segmencie GSM-7 i nie ma polskich znaków", () => {
  const sms = smsText(brief);
  assert.ok(sms.length <= 160, `za długi: ${sms.length}`);
  assert.equal(sms, stripPolish(sms));
  assert.match(sms, /Spotkanie zespolu/);
});

test("prompt zawiera fakty i zakaz zmyślania", () => {
  const p = systemPrompt(brief);
  assert.match(p, /Spotkanie zespołu/);
  assert.match(p, /niczego nie zmyślaj/);
});

test("payload Vapi: schedulePlan tylko gdy jest termin, sekret w nagłówku webhooka", () => {
  const base = {
    phoneNumberId: "pn", customerNumber: "+48111222333", systemPrompt: "x", firstMessage: "Dzień dobry",
    modelProvider: "openai", model: "gpt-4o", voiceProvider: "11labs", voiceId: "v",
    webhookUrl: "https://x/api/vapi-webhook", webhookSecret: "s3cret",
  };
  const later: any = buildCallPayload({ ...base, earliestAt: "2026-09-27T05:30:00.000Z" });
  assert.deepEqual(later.schedulePlan, { earliestAt: "2026-09-27T05:30:00.000Z" });
  assert.equal(later.assistant.server.headers["x-jarvis-secret"], "s3cret");
  assert.equal(later.customer.number, "+48111222333");
  assert.equal(buildCallPayload({ ...base, earliestAt: null }).schedulePlan, undefined);
});

test("SMS tylko przy nieodebranym połączeniu", () => {
  assert.ok(isMissedCall("customer-did-not-answer"));
  assert.ok(isMissedCall("voicemail"));
  assert.ok(isMissedCall("customer-busy"));
  assert.ok(!isMissedCall("customer-ended-call"));
  assert.ok(!isMissedCall("assistant-ended-call"));
  assert.ok(!isMissedCall(undefined));
});

test("webhook: endedReason z message albo z message.call", () => {
  assert.equal(readWebhook({ message: { type: "end-of-call-report", endedReason: "voicemail" } }).endedReason, "voicemail");
  assert.equal(readWebhook({ message: { type: "end-of-call-report", call: { endedReason: "customer-busy" } } }).endedReason, "customer-busy");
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
test("tagi kanału w tytule", () => {
  assert.deepEqual(parseTag("[tel] Zadzwoń do promotora"), { channel: "call", text: "Zadzwoń do promotora" });
  assert.deepEqual(parseTag("[SMS] Oddać projekt"), { channel: "sms", text: "Oddać projekt" });
  assert.deepEqual(parseTag("Kupić mleko"), { channel: "sms", text: "Kupić mleko" });
});

test("plan przypomnień: pomija minione, całodniowe → SMS o 09:00", () => {
  const now = new Date("2026-09-27T04:00:00Z"); // 6:00 w Polsce
  const plan = planReminders([
    { time: "05:30", title: "[tel] Już minęło" },
    { time: "14:00", title: "[tel] Zadzwoń do promotora" },
    { time: null, title: "[tel] Oddać książki" },
  ], "2026-09-27", now, "09:00", warsawToUtc);
  assert.deepEqual(plan, [
    { channel: "call", text: "Zadzwoń do promotora", at: "2026-09-27T12:00:00.000Z", localTime: "14:00" },
    { channel: "sms", text: "Oddać książki", at: "2026-09-27T07:00:00.000Z", localTime: "09:00" },
  ]);
  assert.equal(reminderSms("Oddać książki", "09:00"), "Jarvis: przypomnienie (09:00): Oddać książki");
});

test("Twilio: planuje tylko z Messaging Service i ≥15 min do przodu", () => {
  const now = new Date("2026-09-27T04:00:00Z");
  const base = { accountSid: "AC", authToken: "t", to: "+48111", body: "x", messagingServiceSid: "MG1" };
  const far = smsParams({ ...base, sendAt: "2026-09-27T12:00:00.000Z" }, now);
  assert.ok(far.scheduled);
  assert.equal(far.params.get("ScheduleType"), "fixed");
  assert.equal(far.params.get("SendAt"), "2026-09-27T12:00:00Z");
  assert.ok(!smsParams({ ...base, sendAt: "2026-09-27T04:10:00.000Z" }, now).scheduled);
  const noService = smsParams({ ...base, messagingServiceSid: undefined, from: "+1555", sendAt: "2026-09-27T12:00:00.000Z" }, now);
  assert.ok(!noService.scheduled);
  assert.equal(noService.params.get("From"), "+1555");
});

test("webhookUrl przenosi rodzaj i treść przypomnienia", () => {
  const u = new URL(webhookUrl("https://jarvis.vercel.app/", { kind: "reminder", text: "Zadzwoń & oddaj", time: "14:00" }));
  assert.equal(u.pathname, "/api/vapi-webhook");
  assert.equal(u.searchParams.get("text"), "Zadzwoń & oddaj");
});

test("weekday w Polsce (pon = 1)", () => {
  assert.equal(warsawWeekday(new Date("2026-09-28T04:00:00Z")), 1);
  assert.equal(warsawWeekday(new Date("2026-09-27T22:30:00Z")), 1); // niedziela 22:30 UTC = pon 0:30 w PL
});

// ---------- research ----------
test("research: odrzuca tematy z URL-em, którego nie było w wynikach wyszukiwania", () => {
  const content = [
    { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://example.com/a/", title: "A" }] },
    { type: "text", text: "Proszę:", citations: [{ type: "web_search_result_location", url: "https://example.org/b" }] },
    { type: "text", text: JSON.stringify({ topics: [
      { title: "Temat A", angle: "kąt A", url: "https://example.com/a" },
      { title: "Temat B", angle: "kąt B", url: "https://example.org/b" },
      { title: "Zmyślony", angle: "x", url: "https://fake.example/zzz" },
    ] }) },
  ];
  const { topics, rejected } = extractTopics(content);
  assert.deepEqual(topics.map((t) => t.title), ["Temat A", "Temat B"]);
  assert.equal(rejected, 1);
  assert.match(researchSms(topics), /1\. Temat A - kąt A\nhttps:\/\/example.com\/a/);
});

test("research: prompt skupia się na AI i cyberbezpieczeństwie", () => {
  const p = researchPrompt("2026-09-28");
  assert.match(p, /SZTUCZNEJ INTELIGENCJI/);
  assert.match(p, /CYBERBEZPIECZEŃSTWA/);
});

test("research: niepoprawny JSON → brak tematów i uczciwy SMS", () => {
  assert.deepEqual(extractTopics([{ type: "text", text: "nie wiem" }]).topics, []);
  assert.match(researchSms([]), /nie udalo sie/);
});
