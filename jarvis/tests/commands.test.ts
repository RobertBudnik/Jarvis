import { test } from "node:test";
import assert from "node:assert/strict";
import { readUpdate, resolveCommand, MENU_COMMANDS } from "../lib/assistant.ts";
import { unknownCommandMessage, helpMessage, helpConfigFromEnv } from "../lib/messages.ts";
import { setMyCommands } from "../lib/telegram.ts";

const cmd = (text: string) => {
  const r = readUpdate({ update_id: 1, message: { message_id: 1, chat: { id: 42 }, text } }, "42");
  return r.kind === "command" ? `${r.command}|${r.raw}|${r.args}` : r.kind;
};

test("komendy: polskie litery, wielkość liter, @bot, aliasy", () => {
  assert.equal(cmd("/dziś"), "plan|dziś|");
  assert.equal(cmd("/DZIŚ"), "plan|DZIŚ|");
  assert.equal(cmd("/dzis"), "plan|dzis|");
  assert.equal(cmd("/dzisiaj"), "plan|dzisiaj|");
  assert.equal(cmd("/jutro@JarvisBot"), "jutro|jutro|");
  assert.equal(cmd("/pomoc"), "help|pomoc|");
  assert.equal(cmd("/start"), "help|start|");
  assert.equal(cmd("/tematy"), "research|tematy|");
  assert.equal(cmd("/brief"), "brief|brief|");
});

test("komendy: /plan jutro = jutro, nieznane, nie-komendy", () => {
  assert.equal(cmd("/plan jutro"), "jutro|plan|jutro");
  assert.equal(cmd("/plan Jutro rano"), "jutro|plan|Jutro rano");
  assert.equal(cmd("/plan dziś"), "plan|plan|dziś");
  assert.equal(cmd("/pogoda"), "unknown|pogoda|");
  assert.equal(cmd("/przypomnij mi jutro o 10"), "unknown|przypomnij|mi jutro o 10");
  assert.equal(cmd("/ jutro"), "text"); // ukośnik ze spacją to zwykły tekst
  assert.equal(cmd("25/10 kolokwium"), "text");
  assert.equal(resolveCommand("Łódź", ""), "unknown");
});

test("nieznana komenda: krótka odpowiedź z escapowaniem", () => {
  const m = unknownCommandMessage("<b>x");
  assert.match(m, /Nie znam komendy \/&lt;b&gt;x/);
  assert.match(m, /\/plan, \/jutro, \/brief, \/research, \/szukaj, \/clear, \/help/);
  assert.ok(m.split("\n").length <= 2);
  assert.match(helpMessage(helpConfigFromEnv({})), /\/dziś/);
});

test("menu komend: nazwy zgodne z wymogami Telegrama, wysyłka setMyCommands", async () => {
  for (const c of MENU_COMMANDS) {
    assert.match(c.command, /^[a-z0-9_]{1,32}$/);
    assert.ok(c.description.length >= 3 && c.description.length <= 256);
  }
  const orig = globalThis.fetch;
  let sent: any = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent = { method: String(url).split("/").pop(), body: JSON.parse(String(init.body)) };
    return Response.json({ ok: true, result: true });
  }) as typeof fetch;
  try {
    await setMyCommands({ token: "T", commands: MENU_COMMANDS });
    assert.equal(sent.method, "setMyCommands");
    assert.deepEqual(sent.body.commands.map((c: any) => c.command), ["plan", "jutro", "brief", "research", "szukaj", "clear", "app", "help"]);
  } finally {
    globalThis.fetch = orig;
  }
});
