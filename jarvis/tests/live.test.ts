import { test } from "node:test";
import assert from "node:assert/strict";
import { createLiveToken, liveSetup, liveSystemPrompt, LIVE_TOOLS, pickLiveModel } from "../lib/live.ts";

const M = (name: string, methods: string[]) => ({ name: `models/${name}`, supportedGenerationMethods: methods });

test("wybór modelu Live: tylko bidiGenerateContent, preferuje native-audio / live", () => {
  const models = [
    M("gemini-3.8-flash", ["generateContent"]),
    M("gemini-3.8-flash-tts", ["generateContent"]),
    M("gemini-live-3.5-flash", ["bidiGenerateContent"]),
    M("gemini-3.8-flash-native-audio", ["bidiGenerateContent", "generateContent"]),
  ];
  assert.equal(pickLiveModel(models), "gemini-3.8-flash-native-audio");
  assert.equal(pickLiveModel(models.slice(0, 3)), "gemini-live-3.5-flash");
  assert.equal(pickLiveModel(models.slice(0, 2)), null);
  assert.equal(pickLiveModel([], "moj-model"), "moj-model");
});

test("setup sesji: model, głos, instrukcja, narzędzia, napisy", () => {
  const sys = liveSystemPrompt({ userName: "Robercie", nowLabel: "10:00", weekday: "środa", today: "2026-09-30", city: "Gdańsk" });
  assert.match(sys, /2026-09-30/); assert.match(sys, /Gdańsk/); assert.match(sys, /save_reminder/);
  const s = liveSetup({ model: "gemini-x", voice: "Kore", system: sys }).setup;
  assert.equal(s.model, "models/gemini-x");
  assert.deepEqual(s.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.deepEqual(s.inputAudioTranscription, {}); assert.deepEqual(s.outputAudioTranscription, {});
  assert.deepEqual(s.tools[0].functionDeclarations.map((t) => t.name), ["save_reminder", "undo_reminder", "day_plan", "weather", "research"]);
  assert.deepEqual(LIVE_TOOLS[0].parameters.required, ["date", "time", "text"]);
});

test("token rozmowy: jednorazowy, klucz w nagłówku, czytelny błąd", async () => {
  const orig = globalThis.fetch;
  let seen: any = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen = { url, headers: init.headers, body: JSON.parse(String(init.body)) };
    return Response.json({ name: "auth_tokens/abc" });
  }) as typeof fetch;
  try {
    assert.equal(await createLiveToken("KEY", Date.UTC(2026, 8, 30, 8)), "auth_tokens/abc");
    assert.match(seen.url, /v1alpha\/auth_tokens$/);
    assert.equal((seen.headers as any)["x-goog-api-key"], "KEY");
    assert.equal(seen.body.uses, 1);
    assert.equal(seen.body.newSessionExpireTime, "2026-09-30T08:02:00.000Z");
    globalThis.fetch = (async () => Response.json({ error: { message: "Live not available on free tier" } }, { status: 403 })) as typeof fetch;
    await assert.rejects(createLiveToken("KEY"), /HTTP 403 Live not available/);
  } finally { globalThis.fetch = orig; }
});

test("tryb połączenia (Jarvis dzwoni, etap B): prompt z przypomnieniem i narzędzie end_call tylko w telefonie", async () => {
  const { END_CALL_TOOL } = await import("../lib/live.ts");
  const base = { userName: "Robercie", nowLabel: "10:00", weekday: "środa", today: "2026-10-07", city: "Poznań" };
  const app = liveSystemPrompt(base);
  assert.doesNotMatch(app, /połączenie telefoniczne|end_call\b.*żegna/);
  const phone = liveSystemPrompt({ ...base, call: "⏰ Przypomnienie (za 15 min, o 10:15)\nKolokwium z sieci" });
  assert.match(phone, /połączenie telefoniczne/);
  assert.match(phone, /Kolokwium z sieci/);
  assert.match(phone, /end_call/);
  const names = (s: ReturnType<typeof liveSetup>) => s.setup.tools[0].functionDeclarations.map((t: { name: string }) => t.name);
  assert.ok(!names(liveSetup({ model: "m", voice: "Kore", system: app })).includes("end_call"));
  assert.deepEqual(names(liveSetup({ model: "m", voice: "Kore", system: phone, phone: true })), [...LIVE_TOOLS.map((t) => t.name), END_CALL_TOOL.name]);
});
