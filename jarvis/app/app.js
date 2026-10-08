// Aplikacja Jarvisa (etap 1): pulpit dnia, rozmowa „trzymaj i mów”, ustawienia.
// Cała logika po stronie serwera – /api/app. Treści wstawiamy przez textContent (bez innerHTML).

import { LiveSession } from "./live.js";

const $ = (id) => document.getElementById(id);
const API = "/api/app";
const MAX_RECORD_MS = 60_000;

async function api(method, params) {
  const res = method === "GET"
    ? await fetch(`${API}?${new URLSearchParams(params)}`, { credentials: "same-origin" })
    : await fetch(API, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(params) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && params.a !== "login") { show("login"); throw new Error("unauthorized"); }
  if (!res.ok) throw new Error(data.error || `Błąd ${res.status}`);
  return data;
}

// ---------- nawigacja ----------
const views = ["login", "home", "talk", "settings"];
function show(name) {
  for (const v of views) $(v).hidden = v !== name;
  $("tabs").hidden = name === "login";
  for (const b of document.querySelectorAll("#tabs button")) {
    if (b.dataset.go === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
  if (name !== "login") history.replaceState(null, "", `#${name}`);
  if (name === "home") loadDashboard();
  if (name === "settings") loadSettings();
}
document.addEventListener("click", (e) => {
  const go = e.target.closest("[data-go]");
  if (go) show(go.dataset.go);
});

// ---------- logowanie ----------
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").hidden = true;
  try {
    await api("POST", { a: "login", code: $("code").value });
    show("home");
  } catch (err) {
    $("login-error").textContent = err.message;
    $("login-error").hidden = false;
  }
});
$("logout").addEventListener("click", async () => { await api("POST", { a: "logout" }).catch(() => {}); show("login"); });

// ---------- pulpit ----------
let dash = null;
/** Polska odmiana: 1 wydarzenie, 2–4 wydarzenia (poza 12–14), reszta wydarzeń. */
function plural(n, one, few, many) {
  if (n === 1) return one;
  const d = n % 10, dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

async function loadDashboard() {
  try { dash = await api("GET", { a: "dashboard" }); } catch { return; }
  const hour = new Date().getHours();
  $("date").textContent = dash.dateLabel || "";
  $("greeting").textContent = `${hour < 12 ? "Dzień dobry" : hour < 18 ? "Cześć" : "Dobry wieczór"}, ${dash.userName || "Robercie"}`;
  const w = dash.weather;
  $("w-main").textContent = w ? `${dash.city || "Poznań"} · ${w.description}` : "Pogoda: brak danych";
  $("w-sub").textContent = w ? `${w.tempMin}–${w.tempMax}°C · opady ${w.rainChance}%${w.rainChance >= 50 ? " · weź parasol" : ""}` : "";
  $("w-temp").textContent = w ? `${w.tempMax}°` : "";
  const list = $("events");
  list.replaceChildren();
  const events = dash.events;
  if (events === null) list.append(el("li", "muted", "Kalendarz nie jest podłączony."));
  else if (!events.length) list.append(el("li", "muted", "Dziś brak wydarzeń."));
  for (const ev of events || []) {
    const li = el("li");
    const exact = ev.title.startsWith("⏰");
    li.append(el("span", "time", ev.time || "cały dzień"), el("span", "grow", ev.title.replace(/^⏰️?\s*/, "")));
    if (exact) li.append(el("span", "badge", "o czasie"));
    list.append(li);
  }
  $("ev-count").textContent = events ? `${events.length} ${plural(events.length, "wydarzenie", "wydarzenia", "wydarzeń")}` : "";
  const r = dash.research;
  $("research-card").hidden = !r;
  const ol = $("research");
  ol.replaceChildren();
  for (const t of r?.topics || []) {
    const li = el("li");
    li.append(el("div", "strong", t.title));
    if (t.angle) li.append(el("div", "muted", t.angle));
    if (t.url) { const a = el("a", null, `${t.source || "Źródło"} →`); a.href = t.url; a.target = "_blank"; a.rel = "noopener"; li.append(a); }
    ol.append(li);
  }
}

let actionAudio = null;
async function runAction(what, title) {
  $("action-result").hidden = false;
  $("action-title").textContent = title;
  $("action-text").textContent = "Chwileczkę…";
  $("action-play").hidden = true;
  try {
    const d = await api("POST", { a: "action", what });
    $("action-text").textContent = d.text;
    actionAudio = d.audio ? audioFrom(d.audio) : null;
    if (actionAudio) { $("action-play").hidden = false; actionAudio.play().catch(() => {}); }
  } catch (err) { $("action-text").textContent = err.message; }
}
$("act-brief").addEventListener("click", () => runAction("brief", "Brief"));
$("act-tomorrow").addEventListener("click", () => runAction("tomorrow", "Plan na jutro"));
$("action-close").addEventListener("click", () => { $("action-result").hidden = true; actionAudio?.pause(); });
$("action-play").addEventListener("click", () => { if (actionAudio) { actionAudio.currentTime = 0; actionAudio.play().catch(() => {}); } });

// ---------- ustawienia ----------
let settings = null;

function toast(text, isError = false) {
  const t = $("toast");
  t.textContent = text;
  t.classList.toggle("err", isError);
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, isError ? 4000 : 1600);
}

// Motyw – tylko na tym telefonie (localStorage), bez serwera.
function getTheme() { try { return localStorage.getItem("jarvis-theme") || "auto"; } catch { return "auto"; } }
function setTheme(t) {
  try { if (t === "auto") localStorage.removeItem("jarvis-theme"); else localStorage.setItem("jarvis-theme", t); } catch {}
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  for (const b of document.querySelectorAll("[data-theme-choice]")) b.setAttribute("aria-pressed", String(b.dataset.themeChoice === t));
}
for (const b of document.querySelectorAll("[data-theme-choice]")) b.addEventListener("click", () => setTheme(b.dataset.themeChoice));

function fillSettings(s) {
  settings = s;
  $("s-voice").value = s.voice;
  $("s-style").value = s.style;
  $("s-voiceMessages").checked = s.voiceMessages;
  $("s-briefTime").value = s.briefTime;
  $("s-researchDay").value = String(s.researchDay);
  $("s-researchTime").value = s.researchTime;
  const lead = $("s-leadMinutes");
  if (![...lead.options].some((o) => o.value === String(s.leadMinutes))) lead.append(new Option(`${s.leadMinutes} min`, String(s.leadMinutes)));
  lead.value = String(s.leadMinutes);
  $("s-allDayOn").checked = !!s.allDayTime;
  $("s-allDayTime").value = s.allDayTime || "09:00";
  $("allday-row").hidden = !s.allDayTime;
  $("s-cleanup").checked = s.cleanup;
  $("s-userName").value = s.userName;
  $("s-city").value = s.city;
  $("s-aiPrimary").value = s.aiPrimary;
}

async function save(changes) {
  try {
    const d = await api("POST", { a: "saveSettings", changes });
    fillSettings(d.settings);
    dash = null; // pulpit pobierze świeże dane (np. nowe miasto)
    toast("Zapisano ✓");
    renderStatus();
  } catch (err) {
    if (settings) fillSettings(settings); // przywróć poprzednią wartość w formularzu
    toast(err.message, true);
  }
}

function valueOf(input) {
  if (input.type === "checkbox") return input.checked;
  if (input.dataset.key === "researchDay" || input.dataset.key === "leadMinutes") return Number(input.value);
  return input.value;
}
for (const input of document.querySelectorAll("#settings [data-key]")) {
  input.addEventListener("change", () => {
    const key = input.dataset.key;
    if (key === "allDayTime" && !$("s-allDayOn").checked) return;
    if (settings && String(settings[key]) === String(valueOf(input))) return;
    save({ [key]: valueOf(input) });
  });
}
$("s-allDayOn").addEventListener("change", () => {
  $("allday-row").hidden = !$("s-allDayOn").checked;
  save({ allDayTime: $("s-allDayOn").checked ? $("s-allDayTime").value || "09:00" : "" });
});
$("s-voice-test").addEventListener("click", async () => {
  const btn = $("s-voice-test");
  btn.disabled = true; btn.textContent = "Generuję…";
  try { const d = await api("POST", { a: "voiceSample", voice: $("s-voice").value }); audioFrom(d.audio).play().catch(() => toast("Dotknij jeszcze raz, by odtworzyć", true)); }
  catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = "Odsłuchaj"; }
});
$("clear-now").addEventListener("click", async () => {
  if (!confirm("Wyczyścić czat w Telegramie? Zostanie poranny brief i przypięty research.")) return;
  try { const d = await api("POST", { a: "clear" }); toast(d.text); } catch (err) { toast(err.message, true); }
});

async function loadSettings() {
  setTheme(getTheme());
  try {
    const d = await api("GET", { a: "settings" });
    const sel = $("s-voice");
    if (!sel.options.length) for (const v of d.voices) sel.append(new Option(v, v));
    $("store-warn").hidden = d.stored;
    fillSettings(d.settings);
  } catch { return; }
  await renderStatus();
}

let liveInfo = null;
// Status konfiguracji. Głosówki i czyszczenie bierzemy z ustawień (świeże po zapisie),
// resztę z pulpitu. Wywoływane przy wejściu w Ustawienia i po każdym zapisie.
async function renderStatus() {
  try { dash = dash || await api("GET", { a: "dashboard" }); } catch { return; }
  const c = { ...dash.config };
  if (settings) { c.voice = settings.voiceMessages; c.voiceName = settings.voice; c.cleanup = settings.cleanup; }
  const rows = [
    [c.voice ? `Głosówki włączone · ${c.voiceName}` : "Głosówki wyłączone", c.voice],
    ["Kalendarz w briefie", c.calendarRead],
    ["Zapis przypomnień do kalendarza", c.calendarWrite],
    ["Gemini (rozmowa, research, głos)", c.gemini],
    [`Groq (${(settings?.aiPrimary ?? c.aiPrimary) === "groq" ? "główny model" : "zapas"}, /szukaj)`, c.groq],
    ["Poranne czyszczenie czatu", c.cleanup],
  ];
  const live = liveInfo || await api("GET", { a: "live", check: "1" }).catch(() => ({ available: false }));
  if (live.available) liveInfo = live; // działający model nie zmienia się co zapis – nie pytamy ponownie
  rows.push([live.available ? `Rozmowa na żywo · ${live.model}` : `Rozmowa na żywo${live.reason ? ` – ${live.reason}` : ""}`, live.available]);
  $("status").replaceChildren(...rows.map(([label, ok]) => { const li = el("li"); li.append(el("span", "grow", label), el("span", "muted", ok ? "✓" : "—")); return li; }));
}

// ---------- rozmowa ----------
let lastJarvis = null; // kontekst dla odpowiedzi typu „o której?” → „o siódmej”
function audioFrom(b64) { return new Audio(`data:audio/mpeg;base64,${b64}`); }

function addBubble(who, text, extra = {}) {
  const b = el("div", `bubble ${who}`);
  if (extra.heard) b.append(el("span", "heard", `Usłyszałem: „${extra.heard}”`));
  b.append(document.createTextNode(text));
  if (extra.via === "groq") b.append(el("small", "via", " ⚡ Groq"));
  if (extra.audio || extra.undo) {
    const tools = el("div", "tools");
    if (extra.audio) {
      const play = el("button", null, "Odtwórz"); play.type = "button";
      play.addEventListener("click", () => { extra.audio.currentTime = 0; extra.audio.play().catch(() => {}); });
      tools.append(play);
    }
    if (extra.undo) {
      const undo = el("button", null, "Cofnij"); undo.type = "button";
      undo.addEventListener("click", async () => {
        undo.disabled = true;
        try { const d = await api("POST", { a: "undo", undo: extra.undo }); undo.remove(); addBubble("jarvis", d.text); }
        catch (err) { undo.disabled = false; addBubble("err", err.message); }
      });
      tools.append(undo);
    }
    b.append(tools);
  }
  const log = $("log");
  log.append(b);
  log.scrollTop = log.scrollHeight;
  return b;
}

function status(text) { $("talk-status").textContent = text; }

async function send(payload, pending) {
  $("orb").classList.add("thinking");
  status("Myślę…");
  try {
    const d = await api("POST", { a: "talk", context: lastJarvis, ...payload });
    pending?.remove();
    if (payload.audio) addBubble("me", d.heard || "(nagranie)");
    const audio = d.audio ? audioFrom(d.audio) : null;
    addBubble("jarvis", d.text, { audio, undo: d.undo, via: d.via });
    lastJarvis = d.text;
    if (audio) audio.play().catch(() => status("Dotknij „Odtwórz”, by usłyszeć odpowiedź"));
    status("Dotknij kuli, by rozmawiać · przytrzymaj, by nagrać");
  } catch (err) {
    pending?.remove();
    addBubble("err", err.message);
    status("Dotknij kuli, by rozmawiać · przytrzymaj, by nagrać");
  } finally {
    $("orb").classList.remove("thinking");
  }
}

$("text-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  $("text").value = "";
  addBubble("me", text);
  send({ text });
});

// Nagrywanie: trzymasz kulę → nagrywa, puszczasz → wysyła.
let recorder = null, chunks = [], stopTimer = null, stream = null;
function pickMime() {
  for (const m of ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"]) if (window.MediaRecorder?.isTypeSupported?.(m)) return m;
  return "";
}
async function startRecording() {
  if (recorder) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { addBubble("err", "Ta przeglądarka nie nagrywa dźwięku – napisz wiadomość."); return; }
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { addBubble("err", "Brak dostępu do mikrofonu – zezwól w ustawieniach Safari."); return; }
  const mime = pickMime();
  recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = onRecorded;
  recorder.start();
  $("orb").classList.add("listening");
  status("Słucham… puść, gdy skończysz");
  stopTimer = setTimeout(stopRecording, MAX_RECORD_MS);
}
function stopRecording() {
  clearTimeout(stopTimer);
  if (recorder && recorder.state !== "inactive") recorder.stop();
  $("orb").classList.remove("listening");
}
async function onRecorded() {
  const type = recorder.mimeType || "audio/mp4";
  recorder = null;
  stream?.getTracks().forEach((t) => t.stop());
  const blob = new Blob(chunks, { type });
  if (blob.size < 2000) { status("Za krótko – przytrzymaj kulę dłużej"); return; }
  const pending = addBubble("me", "…");
  const base64 = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.readAsDataURL(blob); });
  send({ audio: { base64, mime: type } }, pending);
}
// ---------- kula: dotknięcie = rozmowa na żywo, przytrzymanie = nagranie wiadomości ----------
const orb = $("orb");
const HOLD_MS = 350;
let holdTimer = null, held = false, live = null;
const partial = { me: null, jarvis: null };

function liveCaption(who, text, final) {
  if (!partial[who]) partial[who] = addBubble(who, "");
  const b = partial[who];
  b.textContent = text;
  b.classList.toggle("partial", !final);
  $("log").scrollTop = $("log").scrollHeight;
  if (final) { partial[who] = null; if (who === "jarvis") lastJarvis = text; }
}

async function startLive() {
  // AudioContext w geście dotknięcia (Safari), potem dopiero sieć
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const session = new LiveSession(ctx, {
    onStatus: status,
    onCaption: liveCaption,
    onActivity: (level) => orb.style.setProperty("--level", Math.min(1, level * 8).toFixed(2)),
    onSpeaking: (on) => orb.classList.toggle("speaking", on),
    tool: async (name, args) => (await api("POST", { a: "tool", name, args })).result,
    onEnd: (reason) => {
      live = null;
      orb.classList.remove("live", "speaking");
      orb.style.removeProperty("--level");
      $("live-end").hidden = true;
      partial.me = partial.jarvis = null;
      status("Dotknij kuli, by rozmawiać · przytrzymaj, by nagrać");
      if (reason) addBubble(/ciszy/.test(reason) ? "jarvis" : "err", reason);
    },
  });
  live = session;
  orb.classList.add("live");
  $("live-end").hidden = false;
  status("Łączę…");
  try {
    const cfg = await api("GET", { a: "live" });
    if (!cfg.available) throw new Error(`Rozmowa na żywo niedostępna: ${cfg.reason || "brak modelu"}. Przytrzymaj kulę, by nagrać wiadomość.`);
    if (live !== session) return; // zakończona w międzyczasie
    await session.start(cfg);
  } catch (err) {
    session.end(err.message === "unauthorized" ? "" : (err.name === "NotAllowedError" ? "Brak dostępu do mikrofonu – zezwól w ustawieniach Safari." : err.message));
  }
}

orb.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  orb.setPointerCapture?.(e.pointerId);
  held = false;
  if (live) return; // w trakcie rozmowy dotknięcie kończy (obsługa w pointerup)
  holdTimer = setTimeout(() => { held = true; startRecording(); }, HOLD_MS);
});
orb.addEventListener("pointerup", () => {
  clearTimeout(holdTimer);
  if (held) { stopRecording(); return; }
  if (live) live.end(""); else startLive();
});
orb.addEventListener("pointercancel", () => { clearTimeout(holdTimer); if (held) stopRecording(); });
orb.addEventListener("contextmenu", (e) => e.preventDefault());
$("live-end").addEventListener("click", () => live?.end(""));

// ---------- start ----------
(async () => {
  const params = new URLSearchParams(location.search);
  if (params.get("login") === "expired") $("login-expired").hidden = false;
  try {
    await api("GET", { a: "session" });
    const want = location.hash.slice(1);
    show(views.includes(want) && want !== "login" ? want : "home");
  } catch {
    show("login");
  }
})();
