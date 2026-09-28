// Gemini TTS (plan darmowy) → PCM 24 kHz → MP3 (lamejs, czysty JS) → głosówka Telegram.
//
// UWAGA: dokładny format żądania/odpowiedzi endpointu v1beta/interactions dla TTS nie był
// zweryfikowany (brak dostępu do dokumentacji przy pisaniu). Dlatego:
//   • body żądania budują osobne funkcje (łatwo poprawić w jednym miejscu),
//   • audio w odpowiedzi szuka findAudio() – rekurencyjnie, niezależnie od kształtu JSON,
//   • gdy interactions zwróci błąd HTTP albo brak audio → drugi strzał w klasyczne generateContent.
// Każdy błąd wyrzucamy dalej – tick.ts łapie go i wysyła zwykły tekst.
import { Mp3Encoder } from "@breezystack/lamejs";

const API = "https://generativelanguage.googleapis.com/v1beta";
export const DEFAULT_TTS_MODEL = "gemini-3.8-flash-tts";
export const DEFAULT_VOICE = "Charon";

export function interactionsBody(o: { model: string; text: string; voice: string; style?: string }) {
  return {
    model: o.model,
    input: [{
      type: "text",
      text: o.text,
      ...(o.style ? { annotations: [{ type: "speech_metadata", speaker: "Jarvis", style: o.style }] } : {}),
    }],
    response_modalities: ["AUDIO"],
    generation_config: { speech_config: { voice: o.voice } },
  };
}

export function generateContentBody(o: { text: string; voice: string; style?: string }) {
  return {
    contents: [{ parts: [{ text: o.style ? `${o.style}:\n${o.text}` : o.text }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: o.voice } } },
    },
  };
}

/** Szuka w dowolnym JSON-ie pierwszego bloku audio w base64 (inlineData / inline_data / audio / data). */
export function findAudio(node: unknown, depth = 0): { data: string; mime: string } | null {
  if (!node || typeof node !== "object" || depth > 12) return null;
  if (Array.isArray(node)) {
    for (const x of node) { const r = findAudio(x, depth + 1); if (r) return r; }
    return null;
  }
  const o = node as Record<string, unknown>;
  const mime = String(o.mimeType ?? o.mime_type ?? o.mimetype ?? "");
  const data = o.data ?? o.audio ?? o.audioContent ?? o.audio_content;
  if (typeof data === "string" && data.length > 64 && /^[A-Za-z0-9+/=_-]+$/.test(data.slice(0, 64))) {
    if (/audio/i.test(mime) || /audio/i.test(String(o.type ?? "")) || !mime) return { data, mime: mime || "audio/pcm" };
  }
  for (const v of Object.values(o)) { const r = findAudio(v, depth + 1); if (r) return r; }
  return null;
}

/** Surowe bajty z Gemini → próbki 16-bit mono + częstotliwość. Obsługuje PCM (L16) i WAV z nagłówkiem. */
export function decodeAudio(bytes: Uint8Array, mime: string): { samples: Int16Array; rate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  let rate = Number(mime.match(/rate=(\d+)/i)?.[1] ?? 24000);
  let channels = 1;
  let pcm = bytes;
  if (bytes.length >= 12 && ascii(0) === "RIFF" && ascii(8) === "WAVE") {
    let pos = 12;
    pcm = new Uint8Array(0);
    while (pos + 8 <= bytes.length) {
      const id = ascii(pos), size = view.getUint32(pos + 4, true);
      if (id === "fmt ") { channels = view.getUint16(pos + 10, true); rate = view.getUint32(pos + 12, true); }
      if (id === "data") { pcm = bytes.subarray(pos + 8, Math.min(bytes.length, pos + 8 + size)); break; }
      pos += 8 + size + (size % 2);
    }
  } else if (/mpeg|mp3|ogg|opus/i.test(mime)) {
    throw new Error(`TTS: nieobsługiwany format audio ${mime}`);
  }
  const frames = Math.floor(pcm.length / (2 * channels));
  const pv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = new Int16Array(frames);
  for (let i = 0; i < frames; i++) samples[i] = pv.getInt16(i * 2 * channels, true); // stereo → lewy kanał
  return { samples, rate };
}

export function pcmToMp3(samples: Int16Array, rate: number, kbps = 48): Uint8Array {
  const enc = new Mp3Encoder(1, rate, kbps);
  const chunks: Uint8Array[] = [];
  const push = (b: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }) => {
    if (b.byteLength) chunks.push(new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice());
  };
  for (let i = 0; i < samples.length; i += 1152) push(enc.encodeBuffer(samples.subarray(i, i + 1152)));
  push(enc.flush());
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

// Chwilowe przeciążenie/limit Google (503, 429, 500) → jedno ponowienie po ok. 1,5 s.
// Timeoutów nie ponawiamy (limit czasu funkcji). GEMINI_RETRY_MS tylko do testów.
const RETRY_STATUSES = new Set([429, 500, 503]);
async function fetchRetry(make: () => Promise<Response>): Promise<Response> {
  const res = await make();
  if (!RETRY_STATUSES.has(res.status)) return res;
  await res.body?.cancel().catch(() => undefined);
  await new Promise((r) => setTimeout(r, Number(process.env.GEMINI_RETRY_MS ?? 1500)));
  return make();
}

async function call(url: string, apiKey: string, body: unknown): Promise<{ data: string; mime: string }> {
  const res = await fetchRetry(() => fetch(url, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }));
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`HTTP ${res.status} ${json?.error?.message ?? ""}`.trim());
  const audio = findAudio(json);
  if (!audio) throw new Error("brak audio w odpowiedzi");
  return audio;
}

/** Tekst → MP3. Zwraca też, którą ścieżką się udało (do diagnostyki w odpowiedzi /api/tick). */
export async function synthesize(o: { apiKey: string; text: string; voice?: string; style?: string; model?: string }):
  Promise<{ mp3: Uint8Array; seconds: number; via: "interactions" | "generateContent" }> {
  const model = o.model || DEFAULT_TTS_MODEL;
  const voice = o.voice || DEFAULT_VOICE;
  const style = o.style?.trim() || undefined;
  let audio: { data: string; mime: string };
  let via: "interactions" | "generateContent" = "interactions";
  try {
    audio = await call(`${API}/interactions`, o.apiKey, interactionsBody({ model, text: o.text, voice, style }));
  } catch (e) {
    // Timeout = nie próbujemy drugi raz (limit czasu funkcji na Vercelu).
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new Error(`TTS interactions: timeout`);
    const first = e instanceof Error ? e.message : String(e);
    via = "generateContent";
    try {
      audio = await call(`${API}/models/${encodeURIComponent(model)}:generateContent`, o.apiKey, generateContentBody({ text: o.text, voice, style }));
    } catch (e2) {
      throw new Error(`TTS: interactions → ${first}; generateContent → ${e2 instanceof Error ? e2.message : e2}`);
    }
  }
  const { samples, rate } = decodeAudio(Buffer.from(audio.data, "base64"), audio.mime);
  if (samples.length < rate / 10) throw new Error("TTS: za krótkie audio");
  return { mp3: pcmToMp3(samples, rate), seconds: Math.round(samples.length / rate), via };
}
