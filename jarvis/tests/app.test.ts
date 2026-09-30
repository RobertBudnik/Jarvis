import { test } from "node:test";
import assert from "node:assert/strict";
import { checkLoginCode, checkLoginToken, checkSession, loginCode, loginToken, readCookie, sessionCookie, sessionToken, LOGIN_TTL_MS } from "../lib/session.ts";
import { parsePinnedResearch } from "../lib/telegram.ts";
import { appLoginMessage, htmlToText, researchMessage } from "../lib/messages.ts";
import { readUpdate, MENU_COMMANDS } from "../lib/assistant.ts";

const S = "cron-secret-123";
const T0 = Date.UTC(2026, 8, 30, 10, 3, 0);

test("link logowania: ważny 10 min, podpis, rodzaj", () => {
  const t = loginToken(S, T0);
  assert.ok(checkLoginToken(S, t, T0 + 9 * 60_000));
  assert.ok(!checkLoginToken(S, t, T0 + LOGIN_TTL_MS + 1));
  assert.ok(!checkLoginToken("inny-sekret", t, T0));
  assert.ok(!checkLoginToken(S, t.replace(/.$/, (c) => (c === "A" ? "B" : "A")), T0));
  assert.ok(!checkSession(S, t, T0)); // token logowania nie jest sesją
  assert.ok(!checkLoginToken(S, null, T0));
  assert.ok(!checkLoginToken(S, "login.99999999999999.x", T0));
});

test("sesja: 90 dni, ciasteczko HttpOnly/Secure", () => {
  const s = sessionToken(S, T0);
  assert.ok(checkSession(S, s, T0 + 89 * 86_400_000));
  assert.ok(!checkSession(S, s, T0 + 91 * 86_400_000));
  const c = sessionCookie(s);
  assert.match(c, /HttpOnly; Secure; SameSite=Lax/);
  assert.equal(readCookie(`a=1; jarvis_session=${encodeURIComponent(s)}; b=2`), s);
  assert.equal(readCookie(null), null);
});

test("kod: 8 znaków bez mylących liter, ważny w bieżącym i poprzednim oknie", () => {
  const code = loginCode(S, T0);
  assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.ok(checkLoginCode(S, code, T0));
  assert.ok(checkLoginCode(S, code.toLowerCase().replace(/(....)/, "$1-"), T0 + 5 * 60_000)); // wielkość liter i myślnik bez znaczenia
  assert.ok(checkLoginCode(S, code, T0 + LOGIN_TTL_MS)); // następne okno – jeszcze ważny
  assert.ok(!checkLoginCode(S, code, T0 + 3 * LOGIN_TTL_MS));
  assert.ok(!checkLoginCode("inny", code, T0));
  assert.ok(!checkLoginCode(S, "ABC", T0));
});

test("przypięty research: tematy, kąty, źródła i linki z encji", () => {
  const html = researchMessage([
    { title: "Nowy model & <test>", angle: "Co to znaczy dla studentów.", url: "https://a.example/1", source: "Hugging Face" },
    { title: "Luka w routerach", angle: "Jak się chronić.", url: "https://b.example/2", source: "Sekurak" },
  ]);
  // symulacja tego, co Telegram zwraca w pinned_message: czysty tekst + encje text_link
  const text = htmlToText(html);
  const entities: any[] = [];
  for (const [src, url] of [["Hugging Face →", "https://a.example/1"], ["Sekurak →", "https://b.example/2"]]) {
    entities.push({ type: "text_link", offset: text.indexOf(src), length: src.length, url });
  }
  entities.unshift({ type: "bold", offset: 0, length: 5 });
  const r = parsePinnedResearch({ text, entities });
  assert.ok(r);
  assert.equal(r!.topics.length, 2);
  assert.deepEqual(r!.topics[0], { title: "Nowy model & <test>", angle: "Co to znaczy dla studentów.", source: "Hugging Face", url: "https://a.example/1" });
  assert.equal(r!.topics[1].url, "https://b.example/2");
  assert.equal(parsePinnedResearch({ text: "coś innego" }), null);
  assert.equal(parsePinnedResearch(null), null);
});

test("/app: komenda, menu, wiadomość z linkiem i kodem (escapowanie)", () => {
  const r = readUpdate({ update_id: 1, message: { message_id: 1, chat: { id: 1 }, text: "/aplikacja" } }, "1");
  assert.equal(r.kind === "command" && r.command, "app");
  assert.ok(MENU_COMMANDS.some((c) => c.command === "app"));
  const m = appLoginMessage("https://x/api/app?a=login&t=abc", "ABCD2345");
  assert.match(m, /href="https:\/\/x\/api\/app\?a=login&amp;t=abc"/);
  assert.match(m, /<code>ABCD2345<\/code>/);
  assert.equal(htmlToText("<b>A</b> &amp; &lt;b&gt;<br>C"), "A & <b>\nC");
});
