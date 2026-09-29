import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { readUpdate, parseIntent, checkWhen, replyMode, intentPrompt } from "../lib/assistant.ts";
import { signJwt, parseServiceAccount, eventIdFor, addMinutesLocal, eventBody, insertEvent, deleteEvent } from "../lib/google.ts";
import { dueReminders, splitExactMark } from "../lib/calendar.ts";
import { warsawToUtc, warsawDate, tickWindow } from "../lib/time.ts";
import { planMessage, reminderSavedMessage } from "../lib/messages.ts";

const ME = "12345";

test("readUpdate: tylko czat Roberta, typy wiadomości", () => {
  assert.equal(readUpdate({ update_id: 1, message: { message_id: 5, chat: { id: 999 }, text: "hej" } }, ME).kind, "ignore");
  assert.equal(readUpdate({ message: { chat: { id: 12345 }, text: "hej" } }, ME).kind, "ignore"); // brak update_id
  assert.deepEqual(readUpdate({ update_id: 2, message: { message_id: 6, chat: { id: 12345 }, text: " co mam jutro? " } }, ME),
    { kind: "text", updateId: 2, messageId: 6, text: "co mam jutro?", context: null });
  const voice = readUpdate({ update_id: 3, message: { message_id: 7, chat: { id: 12345 }, voice: { file_id: "F", duration: 4 },
    reply_to_message: { caption: "O której mam przypomnieć?" } } }, ME);
  assert.deepEqual(voice, { kind: "voice", updateId: 3, messageId: 7, fileId: "F", duration: 4, context: "O której mam przypomnieć?" });
  assert.deepEqual(readUpdate({ update_id: 4, message: { message_id: 8, chat: { id: 12345 }, text: "/Jutro@JarvisBot" } }, ME),
    { kind: "command", updateId: 4, messageId: 8, command: "jutro", raw: "Jutro", args: "" });
  assert.equal(readUpdate({ update_id: 5, message: { message_id: 9, chat: { id: 12345 }, sticker: {} } }, ME).kind, "ignore");
});

test("readUpdate: przycisk Cofnij – tylko poprawne id i nasz czat", () => {
  const cq = (data: string, chat = 12345) => ({ update_id: 9, callback_query: { id: "cb", data, message: { message_id: 50, chat: { id: chat } } } });
  assert.deepEqual(readUpdate(cq("undo:jarvis1a2b"), ME), { kind: "undo", updateId: 9, callbackId: "cb", messageId: 50, eventId: "jarvis1a2b", start: null });
  assert.deepEqual(readUpdate(cq("undo:jarvis1a2b:1790668800"), ME), { kind: "undo", updateId: 9, callbackId: "cb", messageId: 50, eventId: "jarvis1a2b", start: new Date(1790668800000) });
  assert.equal(readUpdate(cq("undo:jarvis1a2b:12ab"), ME).kind, "ignore");
  assert.equal(readUpdate(cq("undo:jarvis1a2b", 777), ME).kind, "ignore");
  assert.equal(readUpdate(cq("undo:../../calendars"), ME).kind, "ignore");
  assert.equal(readUpdate(cq("coś"), ME).kind, "ignore");
});

test("parseIntent: przypomnienie, brak godziny, śmieci", () => {
  assert.deepEqual(parseIntent('{"intent":"reminder","date":"2026-09-29","time":"9:05","text":"Kolokwium"}'),
    { intent: "reminder", date: "2026-09-29", time: "09:05", text: "Kolokwium" });
  assert.equal(parseIntent('{"intent":"reminder","date":"2026-02-30","time":"10:00","text":"X"}').intent, "ask_time");
  assert.equal(parseIntent('{"intent":"reminder","date":"2026-09-29","time":"25:00","text":"X"}').intent, "ask_time");
  assert.equal(parseIntent('{"intent":"reminder","date":"2026-09-29","time":"10:00","text":""}').intent, "chat");
  assert.deepEqual(parseIntent('{"intent":"ask_time","reply":"O której?"}'), { intent: "ask_time", reply: "O której?" });
  assert.deepEqual(parseIntent('{"intent":"plan","date":"2026-10-02"}'), { intent: "plan", date: "2026-10-02" });
  assert.equal(parseIntent('{"intent":"plan","date":"piątek"}').intent, "chat");
  assert.equal(parseIntent("nie json").intent, "chat");
  assert.equal(parseIntent('{"intent":"hack"}').intent, "chat");
});

test("checkWhen: przeszłość, bliski termin, zbyt daleko", () => {
  const now = new Date("2026-09-28T10:00:00Z");
  assert.equal(checkWhen(new Date("2026-09-28T09:59:00Z"), now).ok, false);
  assert.deepEqual(checkWhen(new Date("2026-09-28T10:30:00Z"), now), { ok: true, soon: true });
  assert.deepEqual(checkWhen(new Date("2026-09-29T10:00:00Z"), now), { ok: true, soon: false });
  assert.equal(checkWhen(new Date("2028-01-01T10:00:00Z"), now).ok, false);
});

test("replyMode i prompt", () => {
  assert.equal(replyMode("voice"), "voice");
  assert.equal(replyMode("text"), "text");
  assert.equal(replyMode("command"), "text");
  const p = intentPrompt({ nowLabel: "10:00", today: "2026-09-28", weekday: "poniedziałek", context: "O której?", text: "o 14" });
  assert.match(p, /2026-09-28/);
  assert.match(p, /O której\?/);
  assert.match(p, /o 14/);
  assert.match(intentPrompt({ nowLabel: "1", today: "d", weekday: "w", context: null, text: null }), /nagraniu głosowym/);
});

test("Google: JWT RS256 weryfikuje się kluczem publicznym", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const sa = parseServiceAccount(JSON.stringify({ client_email: "jarvis@x.iam.gserviceaccount.com", private_key: pem }));
  const jwt = signJwt(sa, 1_800_000_000);
  const [h, c, sig] = jwt.split(".");
  assert.ok(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url")));
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  assert.equal(claims.iss, "jarvis@x.iam.gserviceaccount.com");
  assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
  assert.equal(claims.exp - claims.iat, 3600);
  assert.match(claims.scope, /calendar\.events/);
  // klucz wklejony z prawdziwymi enterami też działa
  assert.equal(parseServiceAccount(`{"client_email":"a@b","private_key":"${pem.trim()}"}`).private_key, pem.trim());
  assert.throws(() => parseServiceAccount("{}"));
});

test("Google: id wydarzenia (base32hex), czas końca, body", () => {
  assert.match(eventIdFor(987654321), /^[a-v0-9]{5,}$/);
  assert.equal(eventIdFor(1), eventIdFor(1));
  assert.equal(addMinutesLocal("2026-09-29", "23:50", 15), "2026-09-30T00:05:00");
  assert.equal(addMinutesLocal("2026-12-31", "10:00", 15), "2026-12-31T10:15:00");
  const b = eventBody({ id: "jarvisx", title: "⏰ Test", date: "2026-09-29", time: "10:00" });
  assert.deepEqual(b.start, { dateTime: "2026-09-29T10:00:00", timeZone: "Europe/Warsaw" });
});

test("Google: insert (409 = duplikat) i delete (410 = już usunięte)", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const sa = { client_email: "a@b", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
  const orig = globalThis.fetch;
  const calls: string[] = [];
  let insertStatus = 200;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "T" }));
    if (init.method === "POST") return new Response(JSON.stringify({ id: "jarvisq" }), { status: insertStatus });
    return new Response(null, { status: 410 });
  }) as typeof fetch;
  try {
    const o = { sa, calendarId: "me@gmail.com", id: "jarvisq", title: "⏰ X", date: "2026-09-29", time: "10:00" };
    assert.deepEqual(await insertEvent(o), { id: "jarvisq", duplicate: false });
    insertStatus = 409;
    assert.deepEqual(await insertEvent(o), { id: "jarvisq", duplicate: true });
    await deleteEvent({ sa, calendarId: "me@gmail.com", id: "jarvisq" });
    assert.ok(calls.some((c) => c === "POST https://www.googleapis.com/calendar/v3/calendars/me%40gmail.com/events"));
    assert.ok(calls.some((c) => c === "DELETE https://www.googleapis.com/calendar/v3/calendars/me%40gmail.com/events/jarvisq"));
  } finally {
    globalThis.fetch = orig;
  }
});

const cal = (...events: string[][]) => ["BEGIN:VCALENDAR", ...events.flatMap((e) => ["BEGIN:VEVENT", ...e, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");

test("⏰ w tytule: przypomnienie dokładnie o czasie, zwykłe 15 min przed", () => {
  const ics = cal(
    ["UID:1", "DTSTART;TZID=Europe/Warsaw:20260929T100000", "SUMMARY:⏰ Kolokwium"],
    ["UID:2", "DTSTART;TZID=Europe/Warsaw:20260929T101500", "SUMMARY:Wykład"],
  );
  const run = (iso: string) => dueReminders({ ics, w: tickWindow(new Date(iso), 5), leadMinutes: 15, allDayTime: null, toUtc: warsawToUtc, dateOf: warsawDate });
  // 10:00 czasu polskiego = 08:00 UTC: ⏰ Kolokwium teraz, Wykład (10:15) 15 min przed
  assert.deepEqual(run("2026-09-29T08:00:30Z"), [
    { localTime: "10:00", lead: 0, text: "Kolokwium" },
    { localTime: "10:15", lead: 15, text: "Wykład" },
  ]);
  assert.deepEqual(run("2026-09-29T07:45:00Z"), []); // ⏰ nie przychodzi 15 min wcześniej
  assert.deepEqual(splitExactMark("⏰️ Test"), { exact: true, text: "Test" });
  assert.deepEqual(splitExactMark("Test ⏰"), { exact: false, text: "Test ⏰" });
});

test("⏰ tuż po północy: okno 23:55 łapie zwykłe z 00:10 i ⏰ z 23:55", () => {
  const ics = cal(
    ["UID:1", "DTSTART;TZID=Europe/Warsaw:20260929T235500", "SUMMARY:⏰ Leki"],
    ["UID:2", "DTSTART;TZID=Europe/Warsaw:20260930T001000", "SUMMARY:Nocny deploy"],
  );
  const due = dueReminders({ ics, w: tickWindow(new Date("2026-09-29T21:55:00Z"), 5), leadMinutes: 15, allDayTime: null, toUtc: warsawToUtc, dateOf: warsawDate });
  assert.deepEqual(due.map((d) => d.text).sort(), ["Leki", "Nocny deploy"]);
});

test("wiadomości: plan i potwierdzenie zapisu (escapowanie HTML)", () => {
  assert.match(planMessage("wtorek, 29 września", []), /Brak wydarzeń/);
  assert.match(planMessage("wtorek", [{ time: "10:00", title: "A <b>" }]), /10:00 – A &lt;b&gt;/);
  const m = reminderSavedMessage({ dateLabel: "wtorek, 29 września", time: "10:00", text: "Test & <x>", soon: true, duplicate: false });
  assert.match(m, /Test &amp; &lt;x&gt;/);
  assert.match(m, /mniej niż godzinę/);
});
