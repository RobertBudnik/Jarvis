// Groq (darmowy plan) – drugi „mózg” Jarvisa obok Gemini: rozmowa (Llama), głosówki (Whisper),
// research z internetu (GPT-OSS z wbudowanym narzędziem browser_search). API zgodne z OpenAI.
// Uwaga: Groq wyłączył Compound (groq/compound) 21.09.2026 – następca: openai/gpt-oss-120b + browser_search.
// Limity darmowego planu (z zestawień 2026, niesprawdzone oficjalnie): llama-3.3-70b ok. 1000/dzień,
// llama-3.1-8b-instant ok. 14 400/dzień – faktyczne w console.groq.com.
// Bez importów z innych plików lib/ (testy działają na --experimental-strip-types).

const API = "https://api.groq.com/openai/v1";
export const DEFAULT_CHAT_MODELS = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"];
export const DEFAULT_SEARCH_MODEL = "openai/gpt-oss-120b";
export const DEFAULT_STT_MODEL = "whisper-large-v3-turbo";

export type Provider = "gemini" | "groq";

/** Błąd Groq z kodem HTTP (429 = limit, 503 = przeciążenie). */
export class GroqError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.name = "GroqError"; this.status = status; }
}

export function groqConfigured(e: Record<string, string | undefined>): boolean {
  return !!e.GROQ_API_KEY?.trim();
}

export function chatModels(e: Record<string, string | undefined>): string[] {
  const list = (e.GROQ_CHAT_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_CHAT_MODELS;
}

/** Kolejność dostawców: główny z ustawień (AI_PRIMARY), potem drugi – tylko skonfigurowani. */
export function providerOrder(e: Record<string, string | undefined>): Provider[] {
  const all: Provider[] = e.AI_PRIMARY === "groq" ? ["groq", "gemini"] : ["gemini", "groq"];
  return all.filter((p) => (p === "groq" ? groqConfigured(e) : !!e.GEMINI_API_KEY?.trim()));
}

async function post(apiKey: string, path: string, body: unknown, timeoutMs: number): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new GroqError(res.status, `Groq: HTTP ${res.status} ${data?.error?.message ?? ""}`.trim());
  return data;
}

/**
 * Czat z kolejką modeli: limit (429) albo przeciążenie (503/500) jednego → następny model.
 * `json` = odpowiedź jako obiekt JSON (tryb json_object; schemat opisujemy w prompcie).
 */
export async function groqChat(o: {
  apiKey: string; models: string[]; prompt: string; system?: string; json?: boolean; temperature?: number; timeoutMs?: number;
}): Promise<{ text: string; model: string }> {
  let last: unknown = null;
  for (const model of o.models) {
    try {
      const data = await post(o.apiKey, "/chat/completions", {
        model,
        messages: [...(o.system ? [{ role: "system", content: o.system }] : []), { role: "user", content: o.prompt }],
        temperature: o.temperature ?? 0.3,
        ...(o.json ? { response_format: { type: "json_object" } } : {}),
      }, o.timeoutMs ?? 20_000);
      return { text: String(data?.choices?.[0]?.message?.content ?? ""), model };
    } catch (e) {
      last = e;
      const status = (e as { status?: number })?.status;
      if (status !== 429 && status !== 500 && status !== 503) throw e; // inny błąd (np. zły klucz) – kolejny model nic nie da
    }
  }
  throw last ?? new GroqError(0, "Groq: brak modeli (GROQ_CHAT_MODELS)");
}

/** Głosówka → tekst (Whisper na Groq, język polski). */
export async function groqTranscribe(o: { apiKey: string; audio: { base64: string; mime: string }; model?: string }): Promise<string> {
  const ext = /ogg|opus/.test(o.audio.mime) ? "ogg" : /mp4|m4a|aac/.test(o.audio.mime) ? "m4a" : /webm/.test(o.audio.mime) ? "webm" : /wav/.test(o.audio.mime) ? "wav" : "mp3";
  const form = new FormData();
  form.set("file", new Blob([Buffer.from(o.audio.base64, "base64")], { type: o.audio.mime }), `voice.${ext}`);
  form.set("model", o.model || DEFAULT_STT_MODEL);
  form.set("language", "pl");
  form.set("response_format", "json");
  const res = await fetch(`${API}/audio/transcriptions`, {
    method: "POST",
    headers: { authorization: `Bearer ${o.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(20_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new GroqError(res.status, `Groq Whisper: HTTP ${res.status} ${data?.error?.message ?? ""}`.trim());
  return String(data?.text ?? "").trim();
}

export interface WebSource { title: string; url: string }

/**
 * Źródła – TYLKO z wyników wyszukiwarki (executed_tools[].search_results; dla browser_search wg zgłoszeń
 * użytkowników: search_results.results[{title,url}]), nigdy z treści odpowiedzi (zero zmyślonych linków).
 * Dokładny kształt pola niesprawdzony z dokumentacją,
 * więc szukamy odpornie: obiekty z polem url (http/https) i title gdziekolwiek w search_results.
 */
export function extractSources(message: any, max = 5): WebSource[] {
  const out: WebSource[] = [];
  const seen = new Set<string>();
  const visit = (v: any, depth: number): void => {
    if (!v || depth > 5 || out.length >= max) return;
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
    if (typeof v !== "object") return;
    const url = typeof v.url === "string" ? v.url.trim() : "";
    if (/^https?:\/\/[^\s"<>]+$/i.test(url) && !seen.has(url)) {
      seen.add(url);
      out.push({ title: String(v.title ?? v.name ?? url).replace(/\s+/g, " ").trim().slice(0, 140) || url, url });
      return;
    }
    for (const k of Object.keys(v)) visit(v[k], depth + 1);
  };
  for (const tool of message?.executed_tools ?? []) visit(tool?.search_results, 0);
  return out;
}

export function webSearchSystem(today: string): string {
  return `Jesteś Jarvis – asystent Roberta (student informatyki, Poznań). Dziś jest ${today}.
Wyszukaj w internecie aktualne informacje na zadany temat i odpowiedz PO POLSKU w 3–5 krótkich punktach.
FORMAT (ściśle): każdy punkt w osobnej linii, dokładnie tak:
• Krótki nagłówek (2–5 słów) – jedno zdanie konkretu (do 25 słów: co, kto, kiedy).
Bez wstępu i podsumowania. Bez markdownu, gwiazdek, tabel, nagłówków, cytowań w nawiasach i linków (źródła dołączę sam).
Jeśli nie znalazłeś wiarygodnych informacji – napisz to wprost w jednym punkcie.`;
}

/**
 * Wyszukiwarka po stronie Groq: modele GPT-OSS – narzędzie browser_search (wymuszone); systemy groq/*
 * (np. dawny Compound, gdyby wrócił w GROQ_SEARCH_MODEL) szukają same, bez parametru tools.
 */
export function searchRequestExtras(model: string): Record<string, unknown> {
  return model.startsWith("groq/") ? {} : { tools: [{ type: "browser_search" }], tool_choice: "required" };
}

/** Research z internetu na żądanie: model z wyszukiwarką Groq; zwraca punkty i źródła z wyszukiwarki. */
export async function groqWebSearch(o: { apiKey: string; query: string; today: string; model?: string }): Promise<{ text: string; sources: WebSource[]; model: string }> {
  const model = o.model || DEFAULT_SEARCH_MODEL;
  const data = await post(o.apiKey, "/chat/completions", {
    model,
    messages: [{ role: "system", content: webSearchSystem(o.today) }, { role: "user", content: o.query.slice(0, 500) }],
    temperature: 0.2,
    ...searchRequestExtras(model),
  }, 45_000);
  const message = data?.choices?.[0]?.message ?? {};
  return { text: String(message.content ?? "").trim(), sources: extractSources(message), model };
}
