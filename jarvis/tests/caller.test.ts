import { test } from "node:test";
import assert from "node:assert/strict";
import { callCaption, callerOnline, callerStatus, callId, callsEnabled, parseCallCaption, readCallerUpdate } from "../lib/caller.ts";
import { helpConfigFromEnv, helpMessage, missedCallMessage, reminderMessage } from "../lib/messages.ts";
import { readUpdate } from "../lib/assistant.ts";

const now = new Date("2026-10-07T10:00:00Z");
const ago = (min: number) => now.getTime() - min * 60_000;

test("dzwonienie: włączone tylko z CALLER_CHAT_ID, CALLS=0 wyłącza", () => {
  assert.equal(callsEnabled({}), false);
  assert.equal(callsEnabled({ CALLER_CHAT_ID: " " }), false);
  assert.equal(callsEnabled({ CALLER_CHAT_ID: "123" }), true);
  assert.equal(callsEnabled({ CALLER_CHAT_ID: "123", CALLS: "0" }), false);
});

test("puls: Mac online, gdy ping był najwyżej 3 min temu", () => {
  assert.equal(callerOnline(ago(1), now), true);
  assert.equal(callerOnline(ago(3), now), true);
  assert.equal(callerOnline(ago(3.5), now), false);
  assert.equal(callerOnline(undefined, now), false);
  assert.equal(callerOnline("abc", now), false);
  assert.equal(callerOnline(now.getTime() + 10 * 60_000, now), false); // czas z przyszłości = podejrzany
  assert.deepEqual(callerStatus({ CALLER_CHAT_ID: "1" }, ago(2), now), { state: "online", minutesAgo: 2 });
  assert.deepEqual(callerStatus({ CALLER_CHAT_ID: "1" }, ago(42), now), { state: "offline", minutesAgo: 42 });
  assert.deepEqual(callerStatus({ CALLER_CHAT_ID: "1" }, undefined, now), { state: "offline", minutesAgo: null });
  assert.deepEqual(callerStatus({}, ago(1), now), { state: "off", minutesAgo: null });
});

test("polecenie: podpis ↔ odczyt (Telegram oddaje podpis bez znaczników HTML)", () => {
  const id = callId(now, 1);
  assert.match(id, /^[a-z0-9]{4,20}$/);
  assert.notEqual(callId(now, 0), callId(now, 1));
  const until = new Date(now.getTime() + 600_000);
  const caption = callCaption({ id, until, html: reminderMessage("Kolokwium <sieci>", "10:15", 15) });
  assert.ok(caption.startsWith(`📞 CALL ${id} ${until.getTime() / 1000}\n`));
  const plain = caption.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const p = parseCallCaption(plain);
  assert.ok(p);
  assert.equal(p.id, id);
  assert.equal(p.until.getTime(), until.getTime());
  assert.match(p.text, /Kolokwium <sieci>/);
  assert.equal(parseCallCaption("⏰ Przypomnienie"), null);
  assert.equal(parseCallCaption(null), null);
});

const fromCaller = (message: Record<string, unknown>) => ({ update_id: 5, message: { message_id: 9, chat: { id: 777 }, ...message } });

test("czat konta Jarvisa: ping, raporty, reszta ignorowana", () => {
  assert.deepEqual(readCallerUpdate(fromCaller({ text: "ping" }), "777"), { kind: "ping" });
  assert.deepEqual(readCallerUpdate(fromCaller({ text: "/ping" }), "777"), { kind: "ping" });
  assert.equal(readCallerUpdate(fromCaller({ text: "ping" }), "778").kind, "ignore"); // inny czat
  assert.equal(readCallerUpdate(fromCaller({ text: "zadzwoń do mnie" }), "777").kind, "ignore");

  const command = { message_id: 3, voice: { file_id: "x" }, caption: "📞 CALL abc123 1791367200\n⏰ Przypomnienie (10:15)\nKolokwium" };
  const r = readCallerUpdate(fromCaller({ text: "call abc123 noanswer 2 próby", reply_to_message: command }), "777");
  assert.deepEqual(r, { kind: "report", id: "abc123", result: "noanswer", detail: "2 próby", command: { messageId: 3, voice: true, text: "⏰ Przypomnienie (10:15)\nKolokwium" } });

  // Raport bez odpowiedzi na polecenie (albo na inne polecenie) – wynik jest, treści brak.
  const bare = readCallerUpdate(fromCaller({ text: "call abc123 error TimedOut" }), "777");
  assert.equal(bare.kind === "report" && bare.command, null);
  const other = readCallerUpdate(fromCaller({ text: "call abc123 ok", reply_to_message: { ...command, caption: "📞 CALL zzz999 1791367200\nx" } }), "777");
  assert.equal(other.kind === "report" && other.command, null);
});

test("czat konta Jarvisa nie trafia do rozmowy z Robertem", () => {
  assert.equal(readUpdate(fromCaller({ text: "ping" }), "42").kind, "ignore");
});

test("komunikaty: nieodebrane połączenie i status w /help", () => {
  assert.match(missedCallMessage("noanswer", "Kolokwium <x>"), /nie odebrałeś[\s\S]*Kolokwium &lt;x&gt;/);
  assert.match(missedCallMessage("error", ""), /Nie udało mi się zadzwonić/);
  const base = helpConfigFromEnv({});
  assert.doesNotMatch(helpMessage(base), /Dzwonienie/);
  assert.doesNotMatch(helpMessage({ ...base, calls: { state: "off", minutesAgo: null } }), /Dzwonienie/);
  assert.match(helpMessage({ ...base, calls: { state: "online", minutesAgo: 1 } }), /✅ Dzwonienie \(Mac online, ping 1 min temu\)/);
  assert.match(helpMessage({ ...base, calls: { state: "offline", minutesAgo: null } }), /❌ Dzwonienie – Mac offline \(brak pingu\)/);
});

test("copyMessage: kopia głosówki na czat Roberta z nowym podpisem HTML", async () => {
  const { copyMessage } = await import("../lib/telegram.ts");
  const orig = globalThis.fetch;
  const calls: { url: string; body: any }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }));
  }) as typeof fetch;
  try {
    const id = await copyMessage({ token: "T", fromChatId: "777", messageId: 3, chatId: "42", captionHtml: "📵 <i>x</i>" });
    assert.equal(id, 77);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/botT\/copyMessage$/);
    assert.deepEqual(calls[0].body, { chat_id: "42", from_chat_id: "777", message_id: 3, caption: "📵 <i>x</i>", parse_mode: "HTML" });
  } finally { globalThis.fetch = orig; }
});

test("etap B: dostęp Maca nagłówkiem tylko do live i tool, z długim sekretem", async () => {
  const { callerAccess } = await import("../lib/caller.ts");
  const S = "s3cret-0123456789abcdef";
  assert.equal(callerAccess("live", S, S), true);
  assert.equal(callerAccess("tool", S, S), true);
  assert.equal(callerAccess("talk", S, S), false);        // reszta aplikacji – tylko z sesją
  assert.equal(callerAccess("settings", S, S), false);
  assert.equal(callerAccess("live", S + "x", S), false);
  assert.equal(callerAccess("live", null, S), false);
  assert.equal(callerAccess("live", "", ""), false);
  assert.equal(callerAccess("live", "krotki", "krotki"), false); // za krótki sekret = wyłączone
  assert.equal(callerAccess("live", S, undefined), false);
});
