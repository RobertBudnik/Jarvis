// Jarvis – zapis przypomnień do Twojego GŁÓWNEGO Kalendarza Google (Google Apps Script).
// Skrypt działa jako Ty – bez Google Cloud, konta serwisowego i udostępniania kalendarza.
//
// Instalacja (instrukcja w README, sekcja „Zapis do kalendarza – Apps Script”):
//   1. script.google.com → Nowy projekt → wklej ten plik (zastąp całą zawartość).
//   2. W linii SECRET wpisz ten sam losowy ciąg co APPS_SCRIPT_SECRET w Vercelu.
//   3. Wdróż → Nowe wdrożenie → typ: Aplikacja internetowa → Wykonaj jako: Ja, Kto ma dostęp: Każdy → Wdróż.
//   4. Zezwól na dostęp do kalendarza, skopiuj adres aplikacji (…/exec) do APPS_SCRIPT_URL w Vercelu.
//
// Adres jest publiczny, ale bez poprawnego SECRET skrypt nic nie robi.
// Usuwa wyłącznie wydarzenia, które sam dodał (oznaczone tagiem jarvisId).
// Trzyma też ustawienia Jarvisa zmieniane w aplikacji (PropertiesService – darmowy schowek skryptu).

const SECRET = "WKLEJ_TUTAJ_APPS_SCRIPT_SECRET";
const TAG = "jarvisId";

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (!SECRET || SECRET.indexOf("WKLEJ") === 0 || p.secret !== SECRET) return out({ ok: false, error: "unauthorized" });
    const cal = CalendarApp.getDefaultCalendar();
    if (p.action === "ping") return out({ ok: true, calendar: cal.getName() });

    // Ustawienia Jarvisa (zmieniane w aplikacji) i jego mały stan (np. numer porannego briefu) – w schowku skryptu.
    if (p.action === "store") return out({ ok: true, store: readStore() });
    if (p.action === "savesettings" || p.action === "savestate") {
      const data = JSON.parse(String(p.data || "{}"));
      if (!data || typeof data !== "object" || Array.isArray(data)) return out({ ok: false, error: "bad data" });
      const store = readStore();
      const key = p.action === "savesettings" ? "settings" : "state";
      Object.keys(data).forEach(function (k) {
        if (data[k] === null) delete store[key][k]; else store[key][k] = data[k];
      });
      PropertiesService.getScriptProperties().setProperty("jarvis", JSON.stringify(store));
      return out({ ok: true, store: store });
    }

    const id = String(p.id || "");
    const start = new Date(Number(p.start)); // dokładny moment (ms od 1970, UTC) – strefa skryptu nie ma znaczenia
    if (!/^[a-v0-9]{5,60}$/.test(id) || isNaN(start.getTime())) return out({ ok: false, error: "bad request" });

    // Wydarzenia Jarvisa z tym id w okolicy startu (±1 min).
    const found = cal.getEvents(new Date(start.getTime() - 60000), new Date(start.getTime() + 60000))
      .filter(function (ev) { return ev.getTag(TAG) === id; });

    if (p.action === "add") {
      if (found.length) return out({ ok: true, duplicate: true }); // ponowne doręczenie tej samej wiadomości
      const minutes = Math.min(240, Math.max(5, Number(p.minutes) || 15));
      const ev = cal.createEvent(
        String(p.title || "⏰ Przypomnienie").slice(0, 200),
        start,
        new Date(start.getTime() + minutes * 60000),
        { description: "Dodane przez Jarvisa (Telegram)." }
      );
      ev.setTag(TAG, id);
      return out({ ok: true, duplicate: false });
    }

    if (p.action === "delete") {
      found.forEach(function (ev) { ev.deleteEvent(); });
      return out({ ok: true, deleted: found.length });
    }

    return out({ ok: false, error: "unknown action" });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function readStore() {
  let s = null;
  try { s = JSON.parse(PropertiesService.getScriptProperties().getProperty("jarvis") || "null"); } catch (e) { s = null; }
  if (!s || typeof s !== "object") s = {};
  if (!s.settings || typeof s.settings !== "object") s.settings = {};
  if (!s.state || typeof s.state !== "object") s.state = {};
  return s;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
