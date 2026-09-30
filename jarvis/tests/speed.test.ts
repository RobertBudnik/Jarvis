import { test } from "node:test";
import assert from "node:assert/strict";
import { detectIntent, intentGenerationConfig, resetThinkingSupport } from "../lib/assistant.ts";

const ok = (intent: object) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(intent) }] } }] });

test("generationConfig: thinkingConfig tylko gdy wyłączamy myślenie", () => {
  assert.deepEqual(intentGenerationConfig(true).thinkingConfig, { thinkingBudget: 0 });
  assert.equal("thinkingConfig" in intentGenerationConfig(false), false);
  assert.equal(intentGenerationConfig(true).responseMimeType, "application/json");
});

test("detectIntent: model przyjmuje thinkingConfig → jedno zapytanie", async () => {
  resetThinkingSupport();
  const orig = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return ok({ intent: "brief" }); }) as typeof fetch;
  try {
    assert.deepEqual((await detectIntent({ apiKey: "k", model: "m", prompt: "p" })).intent, { intent: "brief" });
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0].generationConfig.thinkingConfig, { thinkingBudget: 0 });
  } finally { globalThis.fetch = orig; }
});

test("detectIntent: 400 na thinkingConfig → ponowienie bez niego i zapamiętanie", async () => {
  resetThinkingSupport();
  const orig = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)); bodies.push(b);
    if (b.generationConfig.thinkingConfig) return Response.json({ error: { message: "Unknown name thinkingConfig" } }, { status: 400 });
    return ok({ intent: "research" });
  }) as typeof fetch;
  try {
    assert.deepEqual((await detectIntent({ apiKey: "k", model: "m", prompt: "p" })).intent, { intent: "research" });
    assert.equal(bodies.length, 2);
    // kolejna wiadomość na tej samej instancji: od razu bez thinkingConfig
    await detectIntent({ apiKey: "k", model: "m", prompt: "p" });
    assert.equal(bodies.length, 3);
    assert.equal("thinkingConfig" in bodies[2].generationConfig, false);
  } finally { globalThis.fetch = orig; resetThinkingSupport(); }
});

test("detectIntent: inne błędy nie są ponawiane w kółko", async () => {
  resetThinkingSupport();
  const orig = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return Response.json({ error: { message: "forbidden" } }, { status: 403 }); }) as typeof fetch;
  try {
    await assert.rejects(detectIntent({ apiKey: "k", model: "m", prompt: "p" }), /HTTP 403 forbidden/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = orig; }
});
