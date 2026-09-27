// Cotygodniowy research tematów do marki osobistej: rozwój AI i cyberbezpieczeństwo
// przez Claude API z narzędziem web search. Linki są weryfikowane: zostają tylko URL-e,
// które faktycznie padły w wynikach wyszukiwania – model nie może podać zmyślonego źródła.

export interface Topic { title: string; angle: string; url: string }

export function researchPrompt(today: string): string {
  return `Dzisiaj jest ${today}. Jestem studentem informatyki i buduję markę osobistą (posty na LinkedIn).
Moja marka dotyczy dwóch obszarów: ROZWOJU SZTUCZNEJ INTELIGENCJI i CYBERBEZPIECZEŃSTWA.
Wyszukaj w sieci i wybierz 3 tematy z ostatnich 7 dni: co najmniej jeden z AI (nowe modele, badania, narzędzia, regulacje),
co najmniej jeden z cyberbezpieczeństwa (podatności, incydenty, ataki, nowe techniki obrony), a trzeci z dowolnego
z tych obszarów – najchętniej z ich styku (bezpieczeństwo AI, AI w atakach lub obronie). Każdy temat musi dotyczyć innego wydarzenia.
Wybieraj rzeczy konkretne i sprawdzalne (premiera, badanie, incydent, wydanie wersji), a nie ogólne trendy.
Do każdego tematu podaj kąt na post: co student może z tego wyciągnąć lub o czym napisać własne zdanie.
Każdy temat MUSI opierać się na źródle znalezionym w wyszukiwaniu – podaj dokładny URL tego źródła.
Odpowiedz WYŁĄCZNIE poprawnym JSON-em, bez komentarzy:
{"topics":[{"title":"krótki tytuł po polsku","angle":"jedno zdanie po polsku","url":"https://..."}]}`;
}

/** Wszystkie URL-e zwrócone przez wyszukiwarkę lub zacytowane w odpowiedzi. */
export function collectUrls(content: any[]): Set<string> {
  const urls = new Set<string>();
  for (const block of content ?? []) {
    if (block?.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content) if (r?.url) urls.add(normalizeUrl(r.url));
    }
    if (block?.type === "text" && Array.isArray(block.citations)) {
      for (const c of block.citations) if (c?.url) urls.add(normalizeUrl(c.url));
    }
  }
  return urls;
}

function normalizeUrl(u: string): string {
  return u.trim().replace(/#.*$/, "").replace(/\/$/, "");
}

/** Wyciąga tematy z odpowiedzi i odrzuca te z niezweryfikowanym URL-em. */
export function extractTopics(content: any[], urlSource: any[] = content): { topics: Topic[]; rejected: number } {
  const text = (content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join("");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return { topics: [], rejected: 0 };
  let parsed: any;
  try { parsed = JSON.parse(text.slice(start, end + 1)); } catch { return { topics: [], rejected: 0 }; }
  const all: Topic[] = (parsed?.topics ?? []).filter((t: any) => t?.title && t?.url);
  const known = collectUrls(urlSource);
  const topics = all.filter((t) => known.has(normalizeUrl(t.url))).slice(0, 3);
  return { topics, rejected: all.length - topics.length };
}

export function researchSms(topics: Topic[]): string {
  if (!topics.length) return "Jarvis: w tym tygodniu nie udalo sie znalezc tematow ze zweryfikowanymi zrodlami. Sprobuje za tydzien.";
  const lines = ["Jarvis - tematy tygodnia do marki osobistej:"];
  topics.forEach((t, i) => lines.push(`${i + 1}. ${t.title} - ${t.angle}\n${t.url}`));
  return lines.join("\n");
}

export async function runResearch(opts: { apiKey: string; model: string; today: string }): Promise<Topic[]> {
  const messages: any[] = [{ role: "user", content: researchPrompt(opts.today) }];
  const collected: any[] = [];
  let last: any[] = [];
  // pause_turn: długie wyszukiwanie może zostać wstrzymane – odsyłamy odpowiedź bez zmian, maks. 3 razy.
  for (let i = 0; i < 3; i++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": opts.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: 2000,
        messages,
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 8 }],
      }),
      signal: AbortSignal.timeout(50_000),
    });
    const data: any = await res.json();
    if (!res.ok) throw new Error(`Claude API: HTTP ${res.status} ${data?.error?.message ?? ""}`);
    collected.push(...data.content);
    last = data.content;
    if (data.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: data.content });
  }
  const { topics, rejected } = extractTopics(last, collected);
  if (rejected) console.warn(`Research: odrzucono ${rejected} temat(y) z niezweryfikowanym URL-em`);
  return topics;
}
