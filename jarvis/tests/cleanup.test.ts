import { test } from "node:test";
import assert from "node:assert/strict";
import { idsToDelete } from "../lib/cleanup.ts";
import { helpMessage, helpConfigFromEnv } from "../lib/messages.ts";
import { deleteMessages } from "../lib/telegram.ts";

test("idsToDelete: od briefu w dół, bez przypiętej, w paczkach po 100", () => {
  const b = idsToDelete(1000, [950, null], 250);
  assert.equal(b.length, 3);
  assert.equal(b[0][0], 999);
  assert.equal(b[0].length, 100);
  const all = b.flat();
  assert.equal(all.length, 249);
  assert.ok(!all.includes(950));
  assert.ok(!all.includes(1000));
  assert.equal(Math.min(...all), 750);
});

test("idsToDelete: nie schodzi poniżej 1 i nic nie robi dla pierwszej wiadomości", () => {
  assert.deepEqual(idsToDelete(5, [], 500), [[4, 3, 2, 1]]);
  assert.deepEqual(idsToDelete(1, [], 500), []);
});

test("deleteMessages: odrzucona paczka → pojedyncze usuwanie z ignorowaniem błędów", async () => {
  const orig = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const method = String(url).split("/").pop()!;
    const body = JSON.parse(String(init.body));
    calls.push(method === "deleteMessage" ? `one:${body.message_id}` : method);
    if (method === "deleteMessages") return Response.json({ ok: false, description: "Bad Request: message to delete not found" }, { status: 400 });
    if (body.message_id === 2) return Response.json({ ok: false, description: "not found" }, { status: 400 });
    return Response.json({ ok: true, result: true });
  }) as typeof fetch;
  try {
    assert.equal(await deleteMessages({ token: "T", chatId: "1", ids: [3, 2, 1] }), "single");
    assert.deepEqual(calls.sort(), ["deleteMessages", "one:1", "one:2", "one:3"]);
    calls.length = 0;
    assert.equal(await deleteMessages({ token: "T", chatId: "1", ids: [] }), "batch");
    assert.deepEqual(calls, []);
  } finally {
    globalThis.fetch = orig;
  }
});

test("/help: komendy, harmonogram, status bez sekretów", () => {
  const cfg = helpConfigFromEnv({ GEMINI_API_KEY: "tajny-klucz", CALENDAR_ICS_URL: "https://tajny", TTS_VOICE: "Kore", RESEARCH_DAY: "3" });
  const h = helpMessage(cfg);
  for (const s of ["/plan", "/jutro", "/brief", "/research", "Odpowiedz", "07:30", "15 min", "środy o 08:00", "Kore"]) assert.ok(h.includes(s), s);
  assert.match(h, /✅ Gemini/);
  assert.match(h, /❌ Zapis przypomnień/);
  assert.match(h, /czyszczę czat: zostaje nowy brief/);
  assert.ok(!h.includes("tajny"));
  const off = helpMessage(helpConfigFromEnv({ VOICE_MESSAGES: "0", CLEANUP: "0" }));
  assert.match(off, /❌ Głosówki/);
  assert.match(off, /❌ Poranne czyszczenie/);
  assert.ok(!off.includes("czyszczę czat"));
});
