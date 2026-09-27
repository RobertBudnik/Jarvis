// Newsy z kanałów RSS/Atom – darmowe źródło do researchu. Każdy link pochodzi prosto z kanału,
// więc nie da się "zmyślić" źródła.

export interface NewsItem {
  id: number;
  source: string;
  title: string;
  url: string;
  date: string; // ISO
  summary: string;
}

// Sprawdzone kanały (wrzesień 2026). Można nadpisać zmienną NEWS_FEEDS: "Nazwa|url,Nazwa|url".
export const DEFAULT_FEEDS: [string, string][] = [
  ["BleepingComputer", "https://www.bleepingcomputer.com/feed/"],
  ["The Hacker News", "https://feeds.feedburner.com/TheHackersNews"],
  ["Sekurak", "https://sekurak.pl/feed/"],
  ["Hugging Face", "https://huggingface.co/blog/feed.xml"],
  ["MIT Technology Review AI", "https://www.technologyreview.com/topic/artificial-intelligence/feed"],
  ["Google DeepMind", "https://deepmind.google/blog/rss.xml"],
];

export function parseFeedList(value: string | undefined): [string, string][] {
  if (!value?.trim()) return DEFAULT_FEEDS;
  return value.split(",").map((p) => p.trim()).filter(Boolean).map((p) => {
    const [name, url] = p.includes("|") ? p.split("|") : [new URL(p).hostname, p];
    return [name.trim(), url.trim()] as [string, string];
  });
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ") // HTML w opisach
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : null;
}

/** Parsuje RSS 2.0 (<item>) i Atom (<entry>). */
export function parseFeed(xml: string, source: string): Omit<NewsItem, "id">[] {
  const out: Omit<NewsItem, "id">[] = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  for (const b of blocks) {
    const title = decode(tag(b, "title") ?? "");
    let url = decode(tag(b, "link") ?? "");
    if (!url) url = b.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? ""; // Atom
    const rawDate = tag(b, "pubDate") ?? tag(b, "published") ?? tag(b, "updated") ?? tag(b, "dc:date") ?? "";
    const d = new Date(decode(rawDate));
    if (!title || !/^https?:\/\//.test(url) || isNaN(d.getTime())) continue;
    const summary = decode(tag(b, "description") ?? tag(b, "summary") ?? "").slice(0, 300);
    out.push({ source, title, url, date: d.toISOString(), summary });
  }
  return out;
}

/** Artykuły z ostatnich `days` dni, najnowsze pierwsze, max `perSource` z jednego źródła. */
export function recentItems(items: Omit<NewsItem, "id">[], now: Date, days = 7, perSource = 12): NewsItem[] {
  const since = now.getTime() - days * 86_400_000;
  const count: Record<string, number> = {};
  return items
    .filter((i) => { const t = new Date(i.date).getTime(); return t >= since && t <= now.getTime() + 3_600_000; })
    .sort((a, b) => b.date.localeCompare(a.date))
    .filter((i) => (count[i.source] = (count[i.source] ?? 0) + 1) <= perSource)
    .map((i, idx) => ({ ...i, id: idx + 1 }));
}

export async function fetchNews(feeds: [string, string][], now: Date): Promise<{ items: NewsItem[]; failed: string[] }> {
  const failed: string[] = [];
  const all = await Promise.all(feeds.map(async ([name, url]) => {
    try {
      const res = await fetch(url, { headers: { "user-agent": "Jarvis/1.0 (personal RSS reader)" }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parseFeed(await res.text(), name);
    } catch (e) {
      console.error(`RSS ${name}:`, e);
      failed.push(name);
      return [];
    }
  }));
  return { items: recentItems(all.flat(), now), failed };
}
