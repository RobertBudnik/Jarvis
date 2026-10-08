import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryPrompt, pushTurns, readLastReminder, readMemory, MEMORY_TURNS } from "../lib/memory.ts";
import { analyzeIntent, intentPrompt, parseIntent, readUpdate } from "../lib/assistant.ts";
import { validateSetting, wordSettingValue } from "../lib/settings.ts";
import { parseForecast } from "../lib/weather.ts";
import { helpConfigFromEnv, helpMessage, settingConfirmMessage, settingDoneMessage, weatherMessage } from "../lib/messages.ts";

const T0 = Date.UTC(2026, 9, 8, 12, 0);
const min = (m: number) => T0 + m * 60_000;

test("pamięć: max 6 wpisów, wygasa po 30 min, przycina i czyści HTML", () => {
  let h = pushTurns([], [{ who: "r", text: "przypomnij mi jutro o bieganiu" }, { who: "j", text: "O której <b>rano</b>?" }], T0);
  assert.deepEqual(h.map((t) => t.text), ["przypomnij mi jutro o bieganiu", "O której rano?"]);
  for (let i = 0; i < 5; i++) h = pushTurns(h, [{ who: "r", text: `r${i}` }, { who: "j", text: `j${i}` }], min(i + 1));
  assert.equal(h.length, MEMORY_TURNS);
  assert.deepEqual(h.slice(-2).map((t) => t.text), ["r4", "j4"]);
  assert.equal(readMemory(h, min(5 + 31)).length, 0);           // po 30 min ciszy – pusto
  assert.equal(pushTurns([], [{ who: "r", text: "x".repeat(1000) }], T0)[0].text.length, 300);
  assert.deepEqual(readMemory("śmieci", T0), []);
  assert.deepEqual(readMemory([{ at: T0, who: "x", text: "a" }, null], T0), []);
});

test("pamięć w prompcie: kolejność, kto, ile minut temu", () => {
  const h = pushTurns([], [{ who: "r", text: "co mam dziś?" }, { who: "j", text: "Plan: 10:00 Wykład" }], T0);
  assert.equal(memoryPrompt(h, min(3)), "[3 min temu] Robert: co mam dziś?\n[3 min temu] Jarvis: Plan: 10:00 Wykład");
  const p = intentPrompt({ nowLabel: "12:03", today: "2026-10-08", weekday: "czwartek", context: null, text: "a jutro?", history: memoryPrompt(h, min(3)) });
  assert.match(p, /OSTATNIE WIADOMOŚCI[\s\S]*Robert: co mam dziś\?[\s\S]*Wiadomość Roberta:\n"""a jutro\?"""/);
  assert.doesNotMatch(intentPrompt({ nowLabel: "x", today: "x", weekday: "x", context: null, text: "hej" }), /OSTATNIE WIADOMOŚCI/);
});

test("ostatnie przypomnienie do „cofnij to”: ważne 30 min, poprawny format", () => {
  const r = { undo: "jarvis1a2b:1791460000", text: "Bieganie", at: T0 };
  assert.deepEqual(readLastReminder(r, min(10)), r);
  assert.equal(readLastReminder(r, min(31)), null);
  assert.equal(readLastReminder({ ...r, undo: "../x" }, T0), null);
  assert.equal(readLastReminder(null, T0), null);
});

const j = (o: Record<string, string>) => JSON.stringify({ heard: "", date: "", time: "", text: "", reply: "", setting: "", value: "", ...o });

test("nowe intencje: pogoda, cofnij, wyczyść, pomoc, aplikacja, ustawienie", () => {
  assert.deepEqual(parseIntent(j({ intent: "weather", date: "2026-10-09" })), { intent: "weather", date: "2026-10-09" });
  assert.deepEqual(parseIntent(j({ intent: "weather", date: "jutro" })), { intent: "weather", date: "" });
  for (const i of ["undo", "clear", "help", "app"]) assert.deepEqual(parseIntent(j({ intent: i })), { intent: i });
  assert.deepEqual(parseIntent(j({ intent: "setting", setting: "briefTime", value: "07:00" })), { intent: "setting", key: "briefTime", value: "07:00" });
  assert.equal(parseIntent(j({ intent: "setting", setting: "city", value: "Gdańsk" })).intent, "chat"); // nie w rozmowie
  assert.equal(analyzeIntent(j({ intent: "setting", setting: "", value: "" })).incomplete, "zmiana ustawienia bez nazwy albo wartości");
  assert.equal(analyzeIntent(j({ intent: "undo" })).incomplete, null);
});

test("ustawienia ze słów → walidacja jak w aplikacji", () => {
  const ok = (k: string, v: string) => validateSetting(k, wordSettingValue(k, v));
  assert.deepEqual(ok("briefTime", "7"), { ok: true, value: "07:00" });
  assert.deepEqual(ok("researchTime", "8.30"), { ok: true, value: "08:30" });
  assert.deepEqual(ok("voiceMessages", "off"), { ok: true, value: "0" });
  assert.deepEqual(ok("voiceMessages", "1"), { ok: true, value: "1" });   // wartość z przycisku
  assert.deepEqual(ok("cleanup", "włącz"), { ok: true, value: "1" });
  assert.deepEqual(ok("leadMinutes", "30 min"), { ok: true, value: "30" });
  assert.deepEqual(ok("voice", "kore"), { ok: true, value: "Kore" });
  assert.deepEqual(ok("aiPrimary", "Groq"), { ok: true, value: "groq" });
  assert.equal(ok("briefTime", "25:00").ok, false);
  assert.equal(ok("voiceMessages", "może").ok, false);
  assert.equal(ok("leadMinutes", "500").ok, false);
});

test("przyciski potwierdzeń: set / clear / no, tylko z czatu Roberta", () => {
  const cq = (data: string, chat = 42) => ({ update_id: 1, callback_query: { id: "cb", data, message: { message_id: 77, chat: { id: chat } } } });
  assert.deepEqual(readUpdate(cq("set:briefTime:07:00"), "42"), { kind: "confirm", updateId: 1, callbackId: "cb", messageId: 77, action: "set", key: "briefTime", value: "07:00" });
  assert.deepEqual(readUpdate(cq("clear:123"), "42"), { kind: "confirm", updateId: 1, callbackId: "cb", messageId: 77, action: "clear", fromId: 123 });
  assert.deepEqual(readUpdate(cq("no"), "42"), { kind: "confirm", updateId: 1, callbackId: "cb", messageId: 77, action: "cancel" });
  assert.equal(readUpdate(cq("set:briefTime:07:00", 9), "42").kind, "ignore");
  assert.equal(readUpdate(cq("set:x:a b"), "42").kind, "ignore");
  assert.equal(readUpdate(cq("undo:jarvis1a2b"), "42").kind, "undo");     // stary przycisk działa dalej
});

test("pogoda na jutro i komunikaty", () => {
  const data = { daily: { weather_code: [0, 61], temperature_2m_min: [5, 7.4], temperature_2m_max: [12, 9.6], precipitation_probability_max: [10, 80] } };
  assert.deepEqual(parseForecast(data, 1), { description: "lekki deszcz", tempMin: 7, tempMax: 10, rainChance: 80 });
  assert.throws(() => parseForecast(data, 2));
  assert.match(weatherMessage({ label: "Jutro", city: "Poznań", w: parseForecast(data, 1) }), /Jutro w mieście Poznań[\s\S]*lekki deszcz, 7…10°C, szansa opadów 80% – weź parasol/);
  assert.equal(settingConfirmMessage("briefTime", "07:00"), "⚙️ Zmienić godzinę porannego briefu na <b>07:00</b>?");
  assert.equal(settingDoneMessage("voiceMessages", "0"), "✅ Zmienione: Głosówki – wyłączone.");
  assert.match(helpMessage(helpConfigFromEnv({})), /Pisz normalnie – pamiętam ostatnie wiadomości/);
});
