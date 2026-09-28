// Darmowy research: Gemini (plan darmowy) wybiera 3 tematy spośród artykułów z RSS.
// Model odwołuje się do artykułów po numerze (id), a link bierzemy z naszej listy –
// więc każdy link jest prawdziwy, nawet jeśli model się pomyli (zły numer = temat odrzucony).

export interface NewsRef { id: number; source: string; title: string; url: string; date: string; summary: string }
export interface PickedTopic { title: string; angle: string; url: string; source: string }

export function topicsPrompt(items: NewsRef[], today: string): string {
  const list = items.map((i) => `[${i.id}] (${i.source}, ${i.date.slice(0, 10)}) ${i.title}${i.summary ? ` — ${i.summary.slice(0, 200)}` : ""}`).join("\n");
  return `Dzisiaj jest ${today}. Jestem studentem informatyki i buduję markę osobistą (LinkedIn) wokół dwóch tematów:
ROZWÓJ SZTUCZNEJ INTELIGENCJI oraz CYBERBEZPIECZEŃSTWO.

Poniżej lista artykułów z ostatnich 7 dni. Wybierz DOKŁADNIE 3 najciekawsze tematy na posty:
- co najmniej 1 o AI i co najmniej 1 o cyberbezpieczeństwie; trzeci dowolny, najlepiej ze styku obu,
- każdy o innym wydarzeniu, konkretne (premiera, badanie, incydent, podatność), bez ogólników i reklam.
Dla każdego podaj: id artykułu z listy, krótki tytuł po polsku i jedno zdanie po polsku – kąt na post
(co student może z tego wyciągnąć albo jaką własną opinię napisać). Korzystaj TYLKO z artykułów z listy.

ARTYKUŁY:
${list}`;
}

export const TOPICS_SCHEMA = {
  type: "OBJECT",
  properties: {
    topics: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { id: { type: "INTEGER" }, title: { type: "STRING" }, angle: { type: "STRING" } },
        required: ["id", "title", "angle"],
      },
    },
  },
  required: ["topics"],
};

/** Mapuje odpowiedź modelu na artykuły; odrzuca nieistniejące id i duplikaty. */
export function mapTopics(raw: string, items: NewsRef[]): PickedTopic[] {
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { return []; }
  const byId = new Map(items.map((i) => [i.id, i]));
  const seen = new Set<number>();
  const out: PickedTopic[] = [];
  for (const t of parsed?.topics ?? []) {
    const item = byId.get(Number(t?.id));
    if (!item || seen.has(item.id) || !t.title) continue;
    seen.add(item.id);
    out.push({ title: String(t.title), angle: String(t.angle ?? ""), url: item.url, source: item.source });
  }
  return out.slice(0, 3);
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

export async function pickTopics(opts: { apiKey: string; model: string; items: NewsRef[]; today: string }): Promise<PickedTopic[]> {
  if (!opts.items.length) return [];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(opts.model)}:generateContent`;
  const res = await fetchRetry(() => fetch(url, {
    method: "POST",
    headers: { "x-goog-api-key": opts.apiKey, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: topicsPrompt(opts.items, opts.today) }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: TOPICS_SCHEMA, temperature: 0.3 },
    }),
    signal: AbortSignal.timeout(40_000),
  }));
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini: HTTP ${res.status} ${data?.error?.message ?? ""}`);
  const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
  return mapTopics(text, opts.items);
}
