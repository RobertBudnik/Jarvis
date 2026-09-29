import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { addViaScript, deleteViaScript, pingScript, scriptConfig } from "../lib/appscript.ts";
import { helpConfigFromEnv } from "../lib/messages.ts";

const C = { url: "https://script.google.com/macros/s/ABC/exec", secret: "S3cret" };

async function withFetch(handler: (u: URL) => Response, fn: () => Promise<void>): Promise<URL[]> {
  const orig = globalThis.fetch;
  const urls: URL[] = [];
  globalThis.fetch = (async (u: URL | string) => { const url = new URL(String(u)); urls.push(url); return handler(url); }) as typeof fetch;
  try { await fn(); } finally { globalThis.fetch = orig; }
  return urls;
}

test("scriptConfig: obie zmienne wymagane, obcina spacje; /help pokazuje ✅", () => {
  assert.equal(scriptConfig({ APPS_SCRIPT_URL: "x" }), null);
  assert.deepEqual(scriptConfig({ APPS_SCRIPT_URL: " https://u ", APPS_SCRIPT_SECRET: " s \n" }), { url: "https://u", secret: "s" });
  assert.equal(helpConfigFromEnv({ APPS_SCRIPT_URL: "u", APPS_SCRIPT_SECRET: "s" }).calendarWrite, true);
  assert.equal(helpConfigFromEnv({ APPS_SCRIPT_URL: "u" }).calendarWrite, false);
});

test("add / delete / ping: parametry i odpowiedzi", async () => {
  const start = new Date("2026-09-30T08:00:00Z");
  const urls = await withFetch((u) => Response.json(
    u.searchParams.get("action") === "ping" ? { ok: true, calendar: "Robert" } : { ok: true, duplicate: u.searchParams.get("id") === "jarvisdup" },
  ), async () => {
    assert.deepEqual(await addViaScript(C, { id: "jarvisabc", title: "⏰ Kolokwium & <x>", start }), { duplicate: false });
    assert.deepEqual(await addViaScript(C, { id: "jarvisdup", title: "⏰ X", start }), { duplicate: true });
    await deleteViaScript(C, { id: "jarvisabc", start });
    assert.equal(await pingScript(C), "Robert");
  });
  const add = urls[0].searchParams;
  assert.equal(add.get("secret"), "S3cret");
  assert.equal(add.get("action"), "add");
  assert.equal(add.get("title"), "⏰ Kolokwium & <x>");
  assert.equal(add.get("start"), String(start.getTime()));
  assert.equal(add.get("minutes"), "15");
  assert.equal(urls[2].searchParams.get("action"), "delete");
});

test("błędy: zły sekret, strona HTML zamiast JSON", async () => {
  await withFetch(() => Response.json({ ok: false, error: "unauthorized" }), async () => {
    await assert.rejects(pingScript(C), /Apps Script: unauthorized/);
  });
  await withFetch(() => new Response("<html>Sign in</html>", { status: 200 }), async () => {
    await assert.rejects(pingScript(C), /nieoczekiwana odpowiedź.*Kto ma dostęp: Każdy/);
  });
});

// ---------- sam Code.gs uruchomiony z udawanym CalendarApp ----------

function loadScript(secret: string) {
  const events: any[] = [];
  const cal = {
    getName: () => "Robert",
    getEvents: (from: Date, to: Date) => events.filter((e) => !e.deleted && e.start < to && e.end > from),
    createEvent: (title: string, start: Date, end: Date, opts: any) => {
      const ev: any = { title, start, end, opts, tags: {} as Record<string, string>, deleted: false };
      ev.setTag = (k: string, v: string) => { ev.tags[k] = v; };
      ev.getTag = (k: string) => ev.tags[k] ?? null;
      ev.deleteEvent = () => { ev.deleted = true; };
      events.push(ev);
      return ev;
    },
  };
  const ctx: any = {
    CalendarApp: { getDefaultCalendar: () => cal },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (t: string) => ({ setMimeType: () => JSON.parse(t) }) },
  };
  const code = readFileSync(new URL("../apps-script/Code.gs", import.meta.url), "utf8").replace("WKLEJ_TUTAJ_APPS_SCRIPT_SECRET", secret);
  runInNewContext(code, ctx);
  return { get: (p: Record<string, string>) => ctx.doGet({ parameter: p }), events };
}

test("Code.gs: bez wpisanego sekretu wszystko odrzucone", () => {
  const s = loadScript("WKLEJ_TUTAJ_APPS_SCRIPT_SECRET");
  assert.deepEqual(s.get({ secret: "WKLEJ_TUTAJ_APPS_SCRIPT_SECRET", action: "ping" }), { ok: false, error: "unauthorized" });
});

test("Code.gs: ping, dodanie, duplikat, usunięcie tylko własnych wydarzeń", () => {
  const s = loadScript("abc");
  const start = String(Date.UTC(2026, 8, 30, 8, 0));
  assert.deepEqual(s.get({ secret: "zle", action: "ping" }), { ok: false, error: "unauthorized" });
  assert.deepEqual(s.get({ secret: "abc", action: "ping" }), { ok: true, calendar: "Robert" });
  assert.deepEqual(s.get({ secret: "abc", action: "add", id: "jarvisq1", title: "⏰ Kolokwium", start, minutes: "15" }), { ok: true, duplicate: false });
  assert.deepEqual(s.get({ secret: "abc", action: "add", id: "jarvisq1", title: "⏰ Kolokwium", start }), { ok: true, duplicate: true });
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].end.getTime() - s.events[0].start.getTime(), 15 * 60000);
  // cudze wydarzenie o tej samej porze nie może zniknąć
  s.events.push({ start: new Date(Number(start)), end: new Date(Number(start) + 3600000), deleted: false, getTag: () => null, deleteEvent() { this.deleted = true; } });
  assert.deepEqual(s.get({ secret: "abc", action: "delete", id: "jarvisq1", start }), { ok: true, deleted: 1 });
  assert.equal(s.events[0].deleted, true);
  assert.equal(s.events[1].deleted, false);
  assert.deepEqual(s.get({ secret: "abc", action: "add", id: "../x", start }), { ok: false, error: "bad request" });
  assert.deepEqual(s.get({ secret: "abc", action: "add", id: "jarvisq2", start: "nie-data" }), { ok: false, error: "bad request" });
});
