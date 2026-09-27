import { test } from "node:test";
import assert from "node:assert/strict";
import { tickWindow, inWindow, warsawToUtc } from "../lib/time.ts";
import { parseFeed, recentItems, parseFeedList, DEFAULT_FEEDS } from "../lib/news.ts";
import { mapTopics, topicsPrompt } from "../lib/gemini.ts";
import { briefMessage, reminderMessage, researchMessage } from "../lib/messages.ts";
import { escapeHtml } from "../lib/telegram.ts";

test("okno crona: opóźnienie ±2 min trafia w to samo okno, bez duplikatów", () => {
  const a = tickWindow(new Date("2026-09-28T05:30:04Z"), 5);
  const b = tickWindow(new Date("2026-09-28T05:28:40Z"), 5);
  assert.equal(a.start.toISOString(), "2026-09-28T05:30:00.000Z");
  assert.equal(b.start.toISOString(), a.start.toISOString());
  const next = tickWindow(new Date("2026-09-28T05:35:10Z"), 5);
  assert.equal(next.start.toISOString(), a.end.toISOString()); // okna stykają się
});

test("brief o 7:30 czasu polskiego wpada w okno crona 5:30 UTC", () => {
  const w = tickWindow(new Date("2026-09-28T05:30:04Z"), 5);
  assert.ok(inWindow(warsawToUtc("2026-09-28", "07:30"), w));
  assert.ok(inWindow(warsawToUtc("2026-09-28", "07:34"), w));
  assert.ok(!inWindow(warsawToUtc("2026-09-28", "07:35"), w));
  assert.ok(!inWindow(warsawToUtc("2026-09-28", "07:29"), w));
});

const RSS = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[Zero-day w Citrix &amp; NetScaler]]></title><link>https://example.com/a</link>
<pubDate>Sun, 27 Sep 2026 13:17:57 +0530</pubDate><description><![CDATA[<p>Opis &lt;b&gt;</p>]]></description></item>
<item><title>Stary artykuł</title><link>https://example.com/old</link><pubDate>Mon, 01 Sep 2026 10:00:00 +0000</pubDate></item>
<item><title>Bez linku</title><pubDate>Sun, 27 Sep 2026 10:00:00 +0000</pubDate></item>
</channel></rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom">
<entry><title>New model release</title><link rel="alternate" href="https://example.org/m"/>
<updated>2026-09-26T09:00:00Z</updated><summary>Summary</summary></entry></feed>`;

test("RSS i Atom: tytuły, linki, daty, dekodowanie encji", () => {
  const r = parseFeed(RSS, "THN");
  assert.equal(r.length, 2); // bez linku odrzucony
  assert.equal(r[0].title, "Zero-day w Citrix & NetScaler");
  assert.equal(r[0].url, "https://example.com/a");
  assert.equal(r[0].date, "2026-09-27T07:47:57.000Z");
  const a = parseFeed(ATOM, "HF");
  assert.deepEqual([a[0].title, a[0].url], ["New model release", "https://example.org/m"]);
});

test("tylko ostatnie 7 dni, numerowane od 1, najnowsze pierwsze", () => {
  const now = new Date("2026-09-28T06:00:00Z");
  const items = recentItems([...parseFeed(RSS, "THN"), ...parseFeed(ATOM, "HF")], now);
  assert.deepEqual(items.map((i) => [i.id, i.title]), [[1, "Zero-day w Citrix & NetScaler"], [2, "New model release"]]);
});

test("lista kanałów: domyślna albo z NEWS_FEEDS", () => {
  assert.equal(parseFeedList(undefined), DEFAULT_FEEDS);
  assert.deepEqual(parseFeedList("Krebs|https://krebsonsecurity.com/feed/, https://x.dev/rss"), [
    ["Krebs", "https://krebsonsecurity.com/feed/"], ["x.dev", "https://x.dev/rss"],
  ]);
});

const ITEMS = [
  { id: 1, source: "THN", title: "Zero-day", url: "https://example.com/a", date: "2026-09-27T00:00:00Z", summary: "" },
  { id: 2, source: "HF", title: "Model", url: "https://example.org/m", date: "2026-09-26T00:00:00Z", summary: "" },
];

test("Gemini: linki zawsze z RSS, zły id i duplikaty odrzucone", () => {
  const raw = JSON.stringify({ topics: [
    { id: 1, title: "Zero-day w Citrix", angle: "kąt 1" },
    { id: 99, title: "Zmyślony", angle: "x" },
    { id: 1, title: "Duplikat", angle: "x" },
    { id: 2, title: "Nowy model", angle: "kąt 2" },
  ] });
  assert.deepEqual(mapTopics(raw, ITEMS), [
    { title: "Zero-day w Citrix", angle: "kąt 1", url: "https://example.com/a", source: "THN" },
    { title: "Nowy model", angle: "kąt 2", url: "https://example.org/m", source: "HF" },
  ]);
  assert.deepEqual(mapTopics("to nie JSON", ITEMS), []);
  assert.match(topicsPrompt(ITEMS, "2026-09-28"), /\[1\] \(THN, 2026-09-27\) Zero-day/);
});

test("wiadomości: HTML jest escapowany, parasol przy deszczu", () => {
  assert.equal(escapeHtml("a<b>&c"), "a&lt;b&gt;&amp;c");
  const m = briefMessage({ userName: "Robercie", dateLabel: "poniedziałek, 28 września",
    weather: { description: "deszcz", tempMin: 8, tempMax: 13, rainChance: 80 },
    events: [{ time: "09:00", title: "Kolokwium <AI>" }] });
  assert.match(m, /weź parasol/);
  assert.match(m, /Kolokwium &lt;AI&gt;/);
  assert.equal(reminderMessage("Oddać <projekt>", "14:00"), "⏰ <b>Przypomnienie</b> (14:00)\nOddać &lt;projekt&gt;");
  const r = researchMessage([{ title: "T", angle: "A", url: "https://e.com/?a=1&b=2", source: "THN" }], ["Sekurak"]);
  assert.match(r, /href="https:\/\/e.com\/\?a=1&amp;b=2"/);
  assert.match(r, /Niedostępne źródła: Sekurak/);
  assert.match(researchMessage([]), /nie udało się/);
});
