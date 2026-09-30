import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { applySettings, currentSettings, envDefaults, validateSetting, VOICES } from "../lib/settings.ts";
import { idsToDelete } from "../lib/cleanup.ts";
import { readUpdate } from "../lib/assistant.ts";
import { spokenBrief } from "../lib/spoken.ts";

test("walidacja: godziny, dni, minuty, głos, tekst, przełączniki", () => {
  assert.deepEqual(validateSetting("briefTime", "06:45"), { ok: true, value: "06:45" });
  assert.equal(validateSetting("briefTime", "6:45").ok, false);
  assert.equal(validateSetting("briefTime", "24:00").ok, false);
  assert.deepEqual(validateSetting("allDayTime", ""), { ok: true, value: "" });
  assert.deepEqual(validateSetting("researchDay", 7), { ok: true, value: "7" });
  assert.equal(validateSetting("researchDay", 8).ok, false);
  assert.deepEqual(validateSetting("leadMinutes", 0), { ok: true, value: "0" });
  assert.equal(validateSetting("leadMinutes", 500).ok, false);
  assert.deepEqual(validateSetting("voice", "Kore"), { ok: true, value: "Kore" });
  assert.equal(validateSetting("voice", "Siri").ok, false);
  assert.deepEqual(validateSetting("cleanup", false), { ok: true, value: "0" });
  assert.equal(validateSetting("cleanup", "tak").ok, false);
  assert.deepEqual(validateSetting("userName", "  Robciu<b>  "), { ok: true, value: "Robciub" });
  assert.equal(validateSetting("userName", "   ").ok, false);
  assert.equal(validateSetting("CRON_SECRET", "x").ok, false); // sekrety nie są ustawieniami
  assert.ok(VOICES.includes("Charon"));
});

test("nakładanie: nadpisanie > zmienna z Vercela > brak; złe wartości pomijane; reset wraca do Vercela", () => {
  const env: Record<string, string | undefined> = { BRIEF_TIME: "07:30", TTS_VOICE: "Charon", CRON_SECRET: "tajne" };
  const defaults = envDefaults(env);
  applySettings(env, defaults, { briefTime: "06:15", voice: "Kore", cleanup: false, leadMinutes: 999 });
  assert.equal(env.BRIEF_TIME, "06:15");
  assert.equal(env.TTS_VOICE, "Kore");
  assert.equal(env.CLEANUP, "0");
  assert.equal(env.REMINDER_LEAD_MINUTES, undefined); // 999 odrzucone → brak zmiennej → domyślne 15
  assert.equal(env.CRON_SECRET, "tajne");
  const s = currentSettings(env);
  assert.equal(s.briefTime, "06:15"); assert.equal(s.cleanup, false); assert.equal(s.leadMinutes, 15); assert.equal(s.city, "Poznań");
  applySettings(env, defaults, {}); // usunięte nadpisania
  assert.equal(env.BRIEF_TIME, "07:30");
  assert.equal(env.TTS_VOICE, "Charon");
  assert.equal(env.CLEANUP, undefined);
});

function loadScript() {
  const props: Record<string, string> = {};
  const ctx: any = {
    CalendarApp: { getDefaultCalendar: () => ({ getName: () => "Robert", getEvents: () => [] }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { props[k] = v; } }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (t: string) => ({ setMimeType: () => JSON.parse(t) }) },
  };
  runInNewContext(readFileSync(new URL("../apps-script/Code.gs", import.meta.url), "utf8").replace("WKLEJ_TUTAJ_APPS_SCRIPT_SECRET", "abc"), ctx);
  return (p: Record<string, string>) => ctx.doGet({ parameter: { secret: "abc", ...p } });
}

test("Code.gs: schowek ustawień i stanu (zapis, scalanie, usuwanie, zły sekret)", () => {
  const get = loadScript();
  assert.deepEqual(get({ action: "store" }), { ok: true, store: { settings: {}, state: {} } });
  get({ action: "savesettings", data: JSON.stringify({ briefTime: "06:15", voice: "Kore" }) });
  get({ action: "savestate", data: JSON.stringify({ lastBriefId: 1234 }) });
  const r = get({ action: "savesettings", data: JSON.stringify({ voice: null, cleanup: false }) });
  assert.deepEqual(r.store, { settings: { briefTime: "06:15", cleanup: false }, state: { lastBriefId: 1234 } });
  assert.equal(get({ action: "savesettings", data: "[1]" }).ok, false);
  assert.deepEqual(get({ action: "store", secret: "zly" }), { ok: false, error: "unauthorized" });
});

test("/clear: komenda i aliasy; zakres zostawia brief i przypięty research, usuwa też samą komendę", () => {
  const cmd = (t: string) => { const r = readUpdate({ update_id: 1, message: { message_id: 1, chat: { id: 1 }, text: t } }, "1"); return r.kind === "command" ? r.command : r.kind; };
  assert.equal(cmd("/clear"), "clear");
  assert.equal(cmd("/wyczyść"), "clear");
  assert.equal(cmd("/czysc"), "clear");
  // komenda ma numer 500 → clearChat woła cleanupBefore(501, [brief]) + przypięta
  const ids = idsToDelete(501, [480, 470], 500).flat();
  assert.ok(ids.includes(500) && ids.includes(481) && ids.includes(1));
  assert.ok(!ids.includes(480) && !ids.includes(470));
});

test("brief mówiony: miasto z ustawień", () => {
  const b = { userName: "Robercie", dateLabel: "środa", weather: { description: "słońce", tempMin: 5, tempMax: 10, rainChance: 0 }, events: null };
  assert.match(spokenBrief(b), /Pogoda w Poznaniu/);
  assert.match(spokenBrief({ ...b, city: "Gdańsk" }), /Pogoda – Gdańsk:/);
});
