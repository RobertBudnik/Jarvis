process.env.GEMINI_RETRY_MS = "1";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spokenBrief, spokenReminder, cleanForSpeech, spokenTime } from "../lib/spoken.ts";
import { findAudio, decodeAudio, pcmToMp3, interactionsBody, generateContentBody, synthesize } from "../lib/tts.ts";

test("spokenBrief: bez HTML i emoji, godziny bez wiodącego zera", () => {
  const s = spokenBrief({
    userName: "Robercie",
    dateLabel: "poniedziałek, 28 września",
    weather: { description: "deszcz", tempMin: 9, tempMax: 14, rainChance: 80 },
    events: [{ time: "08:15", title: "Wykład 🎓 <b>AI</b>" }, { time: null, title: "Urodziny Ani" }],
  });
  assert.match(s, /Dzień dobry, Robercie\. Dziś poniedziałek, 28 września\./);
  assert.match(s, /od 9 do 14 stopni/);
  assert.match(s, /Weź parasol/);
  assert.match(s, /O 8:15: Wykład AI\./);
  assert.match(s, /Przez cały dzień: Urodziny Ani\./);
  assert.doesNotMatch(s, /[<>🎓]/u);
});

test("spokenBrief: brak pogody i pusty kalendarz", () => {
  const s = spokenBrief({ userName: "Robercie", dateLabel: "wtorek", weather: null, events: [] });
  assert.match(s, /Nie udało mi się sprawdzić pogody/);
  assert.match(s, /nie masz dziś żadnych wydarzeń/);
  assert.equal(spokenBrief({ userName: "R", dateLabel: "x", weather: { description: "słońce", tempMin: 1, tempMax: 3, rainChance: 0 }, events: null }).includes("stopnie"), true);
});

test("spokenReminder i pomocnicze", () => {
  assert.equal(spokenReminder("Kolokwium ⏰", "09:00", 15), "Przypomnienie. Za 15 minut, o 9:00: Kolokwium.");
  assert.equal(spokenReminder("Zapłać czynsz", "cały dzień", 0), "Przypomnienie na dziś: Zapłać czynsz.");
  assert.equal(spokenTime("10:30"), "10:30");
  assert.equal(cleanForSpeech("a <i>b</i> 👍 c"), "a b c");
});

const B64 = Buffer.from(new Uint8Array(4800)).toString("base64");

test("findAudio: różne kształty odpowiedzi", () => {
  const gc = { candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: B64 } }] } }] };
  assert.equal(findAudio(gc)?.mime, "audio/L16;codec=pcm;rate=24000");
  const inter = { id: "x", outputs: [{ type: "text", text: "ok" }, { type: "audio", mime_type: "audio/wav", data: B64 }] };
  assert.deepEqual(findAudio(inter), { data: B64, mime: "audio/wav" });
  assert.equal(findAudio({ outputs: [{ type: "text", text: "nic" }] }), null);
  assert.equal(findAudio({ error: { message: "x".repeat(200) } }), null);
});

function wav(samples: Int16Array, rate: number): Uint8Array {
  const b = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(b.buffer);
  const w = (at: number, s: string) => [...s].forEach((c, i) => (b[at + i] = c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, "data"); v.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, s, true));
  return b;
}

test("decodeAudio: PCM L16 i WAV z nagłówkiem", () => {
  const s = new Int16Array([1, -2, 300, -32768]);
  const pcm = new Uint8Array(s.buffer);
  assert.deepEqual([...decodeAudio(pcm, "audio/L16;rate=16000").samples], [1, -2, 300, -32768]);
  assert.equal(decodeAudio(pcm, "audio/L16;rate=16000").rate, 16000);
  const d = decodeAudio(wav(s, 22050), "audio/wav");
  assert.equal(d.rate, 22050);
  assert.deepEqual([...d.samples], [1, -2, 300, -32768]);
  assert.throws(() => decodeAudio(pcm, "audio/mpeg"));
});

test("pcmToMp3: poprawna ramka MP3", () => {
  const samples = new Int16Array(24000).map((_, i) => Math.round(8000 * Math.sin(i / 10)));
  const mp3 = pcmToMp3(samples, 24000);
  assert.ok(mp3.length > 1000);
  assert.equal(mp3[0], 0xff);
  assert.equal(mp3[1] & 0xe0, 0xe0); // synchronizacja ramki
});

test("body żądań TTS", () => {
  const i = interactionsBody({ model: "m", text: "t", voice: "Kore", style: "spokojnie" });
  assert.equal(i.model, "m");
  assert.equal(i.input[0].text, "t");
  assert.equal((i.input[0] as any).annotations[0].type, "speech_metadata");
  assert.equal(generateContentBody({ text: "t", voice: "Kore" }).generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
});

test("synthesize: błąd interactions → fallback na generateContent", async () => {
  const orig = globalThis.fetch;
  const urls: string[] = [];
  const pcm = Buffer.from(new Int16Array(24000).map((_, i) => (i % 100) * 50).buffer).toString("base64");
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    if (url.endsWith("/interactions")) return new Response(JSON.stringify({ error: { message: "bad" } }), { status: 400 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;rate=24000", data: pcm } }] } }] }));
  }) as typeof fetch;
  try {
    const r = await synthesize({ apiKey: "k", text: "Cześć" });
    assert.equal(r.via, "generateContent");
    assert.equal(r.seconds, 1);
    assert.equal(r.mp3[0], 0xff);
    assert.equal(urls.length, 2);
  } finally {
    globalThis.fetch = orig;
  }
});

test("synthesize: oba błędy → wyjątek z opisem obu", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 500 })) as typeof fetch;
  try {
    await assert.rejects(synthesize({ apiKey: "k", text: "x" }), /interactions → HTTP 500.*generateContent → HTTP 500/);
  } finally {
    globalThis.fetch = orig;
  }
});
