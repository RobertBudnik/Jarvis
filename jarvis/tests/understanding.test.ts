import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeIntent, intentPrompt, INTENT_SCHEMA, detectIntent, intentGenerationConfig, resetThinkingSupport } from "../lib/assistant.ts";
import { heardMessage } from "../lib/messages.ts";

const j = (o: object) => JSON.stringify({ heard: "", intent: "chat", date: "", time: "", text: "", reply: "", ...o });

test("schemat: wszystkie pola wymagane, najpierw heard", () => {
  assert.deepEqual(INTENT_SCHEMA.required, ["heard", "intent", "date", "time", "text", "reply", "setting", "value"]);
  assert.equal(INTENT_SCHEMA.propertyOrdering[0], "heard");
});

test("analyzeIntent: kompletne przypomnienie z głosówki", () => {
  const a = analyzeIntent(j({ heard: "przypomnij mi jutro o dziesiątej o teście Jarvis", intent: "reminder", date: "2026-10-01", time: "10:00", text: "Test Jarvisa" }), true);
  assert.deepEqual(a, { intent: { intent: "reminder", date: "2026-10-01", time: "10:00", text: "Test Jarvisa" }, heard: "przypomnij mi jutro o dziesiątej o teście Jarvis", incomplete: null });
});

test("analyzeIntent: wykrywa niepełne odpowiedzi (→ druga analiza)", () => {
  assert.match(analyzeIntent(j({ intent: "reminder", date: "2026-10-01", time: "10:00", text: "" })).incomplete!, /bez treści/);
  assert.match(analyzeIntent(j({ intent: "reminder", date: "2026-10-01", time: "dziesiąta", text: "X" })).incomplete!, /datą lub godziną/);
  assert.match(analyzeIntent(j({ intent: "plan", date: "piątek" })).incomplete!, /plan/);
  assert.match(analyzeIntent(j({ intent: "chat", reply: "" })).incomplete!, /pusta odpowiedź/);
  assert.match(analyzeIntent(j({ intent: "chat", reply: "Paryż." }), true).incomplete!, /transkrypcja/);
  assert.match(analyzeIntent("to nie json").incomplete!, /JSON/);
  // pytanie o godzinę to NIE błąd – Robert naprawdę jej nie podał
  assert.equal(analyzeIntent(j({ intent: "ask_time", reply: "O której rano?" })).incomplete, null);
  assert.equal(analyzeIntent(j({ intent: "brief" })).incomplete, null);
});

test("prompt: reguły mowy potocznej, przykłady, podpowiedź drugiej analizy", () => {
  const p = intentPrompt({ nowLabel: "10:00", today: "2026-09-30", weekday: "środa", context: null, text: "x" });
  for (const s of ["o dziesiątej", "wpół do ósmej", "za kwadrans dziewiąta", "za 20 minut", "pojutrze", "Test Jarvisa", "ask_time", "rano"]) assert.ok(p.includes(s), s);
  assert.doesNotMatch(p, /druga, dokładniejsza analiza/);
  const p2 = intentPrompt({ nowLabel: "10:00", today: "2026-09-30", weekday: "środa", context: null, text: null, hint: "przypomnienie bez treści (text)" });
  assert.match(p2, /druga, dokładniejsza analiza.*bez treści/s);
  assert.match(p2, /nagraniu głosowym – najpierw ją dokładnie przepisz/);
});

test("druga analiza z myśleniem: bez thinkingConfig, to samo audio", async () => {
  resetThinkingSupport();
  const orig = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ candidates: [{ content: { parts: [{ text: "myślę…", thought: true }, { text: j({ heard: "hej", intent: "chat", reply: "Cześć!" }) }] } }] });
  }) as typeof fetch;
  try {
    const a = await detectIntent({ apiKey: "k", model: "m", prompt: "p", audio: { base64: "QUJD", mime: "audio/ogg" }, thinking: true });
    assert.deepEqual(a, { intent: { intent: "chat", reply: "Cześć!" }, heard: "hej", incomplete: null }); // część „thought” pominięta
    assert.equal("thinkingConfig" in bodies[0].generationConfig, false);
    assert.equal(bodies[0].contents[0].parts[1].inline_data.data, "QUJD");
    assert.deepEqual(intentGenerationConfig(true).thinkingConfig, { thinkingBudget: 0 });
  } finally { globalThis.fetch = orig; }
});

test("heardMessage: kursywa, escapowanie, skracanie", () => {
  assert.equal(heardMessage("a <b> & c"), "🎙 <i>Usłyszałem: „a &lt;b&gt; &amp; c”</i>\n\n");
  assert.ok(heardMessage("x".repeat(500)).length < 340);
});
