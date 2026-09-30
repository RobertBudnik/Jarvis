import { test } from "node:test";
import assert from "node:assert/strict";
import { detectIntent, resetThinkingSupport } from "../lib/assistant.ts";
import { pickTopics } from "../lib/gemini.ts";
import { synthesize } from "../lib/tts.ts";
import { geminiErrorMessage } from "../lib/messages.ts";

process.env.GEMINI_RETRY_MS = "1";
const ok = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
const busy = () => Response.json({ error: { message: "This model is currently experiencing high demand." } }, { status: 503 });

async function withFetch(responses: (() => Response)[], fn: () => Promise<void>): Promise<number> {
  const orig = globalThis.fetch;
  let i = 0;
  globalThis.fetch = (async () => responses[Math.min(i++, responses.length - 1)]()) as typeof fetch;
  try { await fn(); } finally { globalThis.fetch = orig; }
  return i;
}

test("rozmowa: 503 → ponowienie → sukces", async () => {
  resetThinkingSupport();
  const calls = await withFetch([busy, () => ok('{"intent":"brief"}')], async () => {
    assert.deepEqual((await detectIntent({ apiKey: "k", model: "m", prompt: "p" })).intent, { intent: "brief" });
  });
  assert.equal(calls, 2);
});

test("rozmowa: 503 dwa razy → GeminiError ze statusem 503 i ludzki komunikat", async () => {
  resetThinkingSupport();
  const calls = await withFetch([busy], async () => {
    await assert.rejects(detectIntent({ apiKey: "k", model: "m", prompt: "p" }), (e: any) => {
      assert.equal(e.status, 503);
      const msg = geminiErrorMessage(e);
      assert.match(msg, /przeciążony – spróbuj za chwilę/);
      assert.doesNotMatch(msg, /Gemini: Gemini/);
      return true;
    });
  });
  assert.equal(calls, 2); // tylko jedno ponowienie
});

test("komunikat: 429 = przeciążenie, inne błędy krótko bez dublowania", () => {
  assert.match(geminiErrorMessage(Object.assign(new Error("HTTP 429 quota"), { status: 429 })), /przeciążony/);
  const other = geminiErrorMessage(Object.assign(new Error("HTTP 403 <zły klucz>"), { status: 403 }));
  assert.match(other, /\(Gemini: HTTP 403 &lt;zły klucz&gt;\)/);
  assert.doesNotMatch(other, /Gemini: Gemini/);
  assert.match(geminiErrorMessage("coś"), /Gemini: coś/);
});

test("research: 503 → ponowienie → tematy", async () => {
  const items = [{ id: 1, source: "S", title: "T", url: "https://x", date: "2026-09-28T00:00:00Z", summary: "" }];
  const calls = await withFetch([busy, () => ok('{"topics":[{"id":1,"title":"Temat","angle":"Kąt"}]}')], async () => {
    const t = await pickTopics({ apiKey: "k", model: "m", items, today: "2026-09-28" });
    assert.equal(t[0].url, "https://x");
  });
  assert.equal(calls, 2);
});

test("głos: 503 na interactions → ponowienie tego samego endpointu, bez przechodzenia na generateContent", async () => {
  const pcm = Buffer.from(new Int16Array(24000).buffer).toString("base64");
  const orig = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    if (urls.length === 1) return busy();
    return Response.json({ outputs: [{ type: "audio", mime_type: "audio/L16;rate=24000", data: pcm }] });
  }) as typeof fetch;
  try {
    const r = await synthesize({ apiKey: "k", text: "Cześć" });
    assert.equal(r.via, "interactions");
    assert.equal(urls.length, 2);
    assert.ok(urls.every((u) => u.endsWith("/interactions")));
  } finally { globalThis.fetch = orig; }
});
