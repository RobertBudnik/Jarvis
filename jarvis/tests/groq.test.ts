import { test } from "node:test";
import assert from "node:assert/strict";
import { chatModels, extractSources, groqChat, groqTranscribe, groqWebSearch, providerOrder, searchRequestExtras, DEFAULT_CHAT_MODELS } from "../lib/groq.ts";
import { analyzeIntent, parseIntent, resolveCommand } from "../lib/assistant.ts";
import { helpConfigFromEnv, helpMessage, webResearchMessage, geminiErrorMessage } from "../lib/messages.ts";
import { validateSetting, currentSettings } from "../lib/settings.ts";

type Call = { url: string; init: RequestInit };
async function withFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>, run: (calls: Call[]) => Promise<void>) {
  const orig = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return handler(String(url), init); }) as typeof fetch;
  try { await run(calls); } finally { globalThis.fetch = orig; }
}
const ok = (content: string, extra: Record<string, unknown> = {}) => Response.json({ choices: [{ message: { content, ...extra } }] });

test("kolejność dostawców: z ustawień, tylko skonfigurowani", () => {
  assert.deepEqual(providerOrder({ GEMINI_API_KEY: "g", GROQ_API_KEY: "q" }), ["gemini", "groq"]);
  assert.deepEqual(providerOrder({ GEMINI_API_KEY: "g", GROQ_API_KEY: "q", AI_PRIMARY: "groq" }), ["groq", "gemini"]);
  assert.deepEqual(providerOrder({ GEMINI_API_KEY: "g" }), ["gemini"]);                     // bez Groq – jak dawniej
  assert.deepEqual(providerOrder({ GROQ_API_KEY: "q", AI_PRIMARY: "gemini" }), ["groq"]);
  assert.deepEqual(providerOrder({ GROQ_API_KEY: " " }), []);
  assert.deepEqual(chatModels({}), DEFAULT_CHAT_MODELS);
  assert.deepEqual(chatModels({ GROQ_CHAT_MODELS: " a , b ," }), ["a", "b"]);
});

test("groqChat: JSON, klucz w nagłówku, limit 70B → 8B", async () => {
  await withFetch((url, init) => {
    const body = JSON.parse(String(init.body));
    return body.model === "big" ? Response.json({ error: { message: "rate limit" } }, { status: 429 }) : ok('{"intent":"brief"}');
  }, async (calls) => {
    const r = await groqChat({ apiKey: "K", models: ["big", "small"], prompt: "Zwróć JSON", json: true });
    assert.deepEqual(r, { text: '{"intent":"brief"}', model: "small" });
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /api\.groq\.com\/openai\/v1\/chat\/completions$/);
    assert.equal((calls[0].init.headers as Record<string, string>).authorization, "Bearer K");
    const body = JSON.parse(String(calls[1].init.body));
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.deepEqual(body.messages, [{ role: "user", content: "Zwróć JSON" }]);
  });
});

test("groqChat: zły klucz (401) – bez próbowania kolejnych modeli", async () => {
  await withFetch(() => Response.json({ error: { message: "Invalid API Key" } }, { status: 401 }), async (calls) => {
    await assert.rejects(groqChat({ apiKey: "zly", models: ["a", "b"], prompt: "x" }), (e: any) => e.status === 401 && /Invalid API Key/.test(e.message));
    assert.equal(calls.length, 1);
  });
});

test("groqTranscribe: Whisper po polsku, plik z właściwym rozszerzeniem", async () => {
  await withFetch(() => Response.json({ text: " przypomnij mi jutro o dziesiątej " }), async (calls) => {
    const text = await groqTranscribe({ apiKey: "K", audio: { base64: Buffer.from("OggS").toString("base64"), mime: "audio/ogg" } });
    assert.equal(text, "przypomnij mi jutro o dziesiątej");
    assert.match(calls[0].url, /\/audio\/transcriptions$/);
    const form = calls[0].init.body as FormData;
    assert.equal(form.get("model"), "whisper-large-v3-turbo");
    assert.equal(form.get("language"), "pl");
    assert.equal((form.get("file") as File).name, "voice.ogg");
  });
});

test("źródła tylko z wyników wyszukiwarki: odpornie, bez duplikatów i dziwnych linków", () => {
  const message = {
    content: "• coś https://zmyslony.example/link",
    executed_tools: [
      { type: "search", search_results: { results: [
        { title: "Artykuł A", url: "https://a.example/1", content: "…" },
        { title: "Artykuł A (kopia)", url: "https://a.example/1" },
        { title: "Zły", url: "javascript:alert(1)" },
        { name: "B bez title", url: "https://b.example/2" },
      ] } },
      { type: "search", search_results: [{ title: "C", url: "http://c.example/3" }] },
    ],
  };
  assert.deepEqual(extractSources(message), [
    { title: "Artykuł A", url: "https://a.example/1" },
    { title: "B bez title", url: "https://b.example/2" },
    { title: "C", url: "http://c.example/3" },
  ]);
  assert.deepEqual(extractSources({ content: "https://zmyslony.example" }), []); // link z treści nigdy nie jest źródłem
  assert.equal(extractSources({ executed_tools: [{ search_results: Array.from({ length: 9 }, (_, i) => ({ title: `${i}`, url: `https://x.example/${i}` })) }] }).length, 5);
});

test("groqWebSearch: GPT-OSS z narzędziem browser_search, źródła z search_results.results", async () => {
  await withFetch(() => ok("• Punkt pierwszy\n• Punkt drugi", { executed_tools: [{ type: "search", search_results: { results: [{ title: "Źródło", url: "https://s.example" }] } }] }), async (calls) => {
    const r = await groqWebSearch({ apiKey: "K", query: "nowości w Gemini", today: "2026-10-08" });
    assert.equal(r.model, "openai/gpt-oss-120b");
    assert.deepEqual(r.sources, [{ title: "Źródło", url: "https://s.example" }]);
    const body = JSON.parse(String(calls[0].init.body));
    assert.equal(body.model, "openai/gpt-oss-120b");
    assert.deepEqual(body.tools, [{ type: "browser_search" }]);
    assert.equal(body.tool_choice, "required");
    assert.match(body.messages[0].content, /PO POLSKU w 3–5 krótkich punktach/);
    assert.equal(body.messages[1].content, "nowości w Gemini");
  });
});

test("wyszukiwarka: systemy groq/* bez parametru tools (Compound wyłączony 21.09.2026)", () => {
  assert.deepEqual(searchRequestExtras("groq/compound"), {});
  assert.deepEqual(searchRequestExtras("openai/gpt-oss-20b"), { tools: [{ type: "browser_search" }], tool_choice: "required" });
});

test("intencja web i komenda /szukaj", () => {
  assert.deepEqual(parseIntent('{"intent":"web","text":"Llama 5 – nowości","reply":""}'), { intent: "web", query: "Llama 5 – nowości" });
  assert.equal(parseIntent('{"intent":"web","text":""}').intent, "chat");
  assert.equal(analyzeIntent('{"heard":"","intent":"web","date":"","time":"","text":"","reply":""}').incomplete, "wyszukiwanie bez tematu (text)");
  assert.equal(analyzeIntent('{"heard":"","intent":"web","date":"","time":"","text":"ransomware","reply":""}').incomplete, null);
  assert.equal(resolveCommand("szukaj", "x"), "szukaj");
  assert.equal(resolveCommand("Wyszukaj", "x"), "szukaj");
  assert.equal(resolveCommand("web", ""), "szukaj");
});

test("wiadomości: wyniki wyszukiwania, /help, przeciążenie obu", () => {
  const m = webResearchMessage("AI <i>", "• Pierwszy & drugi – opis\n- trzeci punkt\n\n", [{ title: "T <b>", url: "https://www.x.example/?a=1&b=2" }]);
  assert.match(m, /^🔎 <b>AI &lt;i&gt;<\/b>\n\n/);
  assert.match(m, /• <b>Pierwszy &amp; drugi<\/b> – opis\n\n• trzeci punkt/);
  assert.match(m, /🔗 <b>Źródła:<\/b> <a href="https:\/\/www\.x\.example\/\?a=1&amp;b=2">x\.example<\/a>$/);
  assert.match(webResearchMessage("x", "", []), /Brak źródeł z wyszukiwarki/);
  assert.match(helpMessage(helpConfigFromEnv({ GEMINI_API_KEY: "g" })), /❌ Groq \(zapas rozmowy i researchu, \/szukaj\)/);
  const both = helpMessage(helpConfigFromEnv({ GEMINI_API_KEY: "g", GROQ_API_KEY: "q", AI_PRIMARY: "groq" }));
  assert.match(both, /✅ Groq \(główny model rozmowy, \/szukaj\)/);
  assert.match(both, /Gemini \(rozmowa, research, głos\) – zapas/);
  assert.match(helpMessage(helpConfigFromEnv({})), /\/szukaj temat/);
  assert.match(geminiErrorMessage(Object.assign(new Error("x"), { status: 503 }), true), /Gemini i Groq są teraz przeciążone/);
});

test("ustawienie: główny model AI", () => {
  assert.deepEqual(validateSetting("aiPrimary", "groq"), { ok: true, value: "groq" });
  assert.equal(validateSetting("aiPrimary", "openai").ok, false);
  assert.equal(currentSettings({}).aiPrimary, "gemini");
  assert.equal(currentSettings({ AI_PRIMARY: "groq" }).aiPrimary, "groq");
});

test("/szukaj czytelnie: markdown, tabele, cytowania i jeden blok tekstu → krótkie punkty", async () => {
  const { webPoints, webSpoken } = await import("../lib/messages.ts");
  const md = "### Najważniejsze\n\n1. **Gemini 4** – Google pokazał nowy model【3†L10-L12】 ([źródło](https://x.example)).\n2. **Atak na X**: wyciekły dane 2 mln kont https://y.example/a\n\n| Firma | Co |\n|---|---|\n| Meta | Llama 5 |";
  assert.deepEqual(webPoints(md), [
    { head: "Gemini 4", body: "Google pokazał nowy model (źródło)." },
    { head: "Atak na X", body: "wyciekły dane 2 mln kont" },
  ]);
  const blob = "Google wydał Gemini 4. Microsoft potwierdził atak na Azure. Trzecie zdanie o AI. Czwarte. Piąte zdanie tutaj. Szóste zdanie odpada.";
  assert.equal(webPoints(blob).length, 5);
  const long = webPoints(`• Długi – ${"słowo ".repeat(80)}`)[0];
  assert.ok(long.body.length <= 220 && long.body.endsWith("…"));
  assert.equal(webSpoken("• Alfa – jeden.\n• Beta – dwa."), "Alfa: jeden. Beta: dwa.");
  assert.equal(webSpoken(""), "Nie znalazłem konkretnych informacji.");
});

test("/szukaj: źródła jako domeny, bez powtórzeń, max 4", () => {
  const src = ["https://www.a.pl/1", "https://a.pl/2", "https://b.com/x", "https://c.org", "https://d.net", "https://e.io", "zły adres"].map((url) => ({ title: "t", url }));
  const m = webResearchMessage("q", "• a – b\n• c – d", src);
  assert.deepEqual([...m.matchAll(/>([^<]+)<\/a>/g)].map((x) => x[1]), ["a.pl", "b.com", "c.org", "d.net"]);
});
