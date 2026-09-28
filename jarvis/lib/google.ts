// Zapis do Google Calendar przez konto serwisowe (darmowe, bez bazy danych).
// Konfiguracja: Google Cloud → projekt → włącz „Google Calendar API” → konto serwisowe → klucz JSON
// (cała treść pliku do GOOGLE_SERVICE_ACCOUNT_JSON). Kalendarz udostępnij adresowi client_email
// z uprawnieniem „Wprowadzanie zmian w wydarzeniach”. GOOGLE_CALENDAR_ID = ID kalendarza (dla głównego: Twój adres Gmail).
// JWT podpisujemy sami (RS256, node:crypto) – bez bibliotek Google.
import { createSign } from "node:crypto";

export interface ServiceAccount { client_email: string; private_key: string }

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/calendar.events";
const API = "https://www.googleapis.com/calendar/v3";

export function parseServiceAccount(raw: string): ServiceAccount {
  let sa: any;
  try { sa = JSON.parse(raw); }
  catch { sa = JSON.parse(raw.replace(/\r?\n/g, "\\n")); } // klucz wklejony z prawdziwymi enterami
  if (!sa?.client_email || !sa?.private_key) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON: brak client_email albo private_key");
  return { client_email: sa.client_email, private_key: String(sa.private_key).replace(/\\n/g, "\n") };
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** Podpisany JWT do wymiany na token OAuth (RFC 7523). */
export function signJwt(sa: ServiceAccount, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(sa.private_key);
  return `${header}.${claims}.${b64url(signature)}`;
}

export async function accessToken(sa: ServiceAccount): Promise<string> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signJwt(sa) }),
    signal: AbortSignal.timeout(10_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Google OAuth: HTTP ${res.status} ${data?.error_description ?? data?.error ?? ""}`.trim());
  return data.access_token;
}

/**
 * ID wydarzenia wyliczone z update_id Telegrama (base32hex: a–v, 0–9). Dzięki temu ponowne
 * doręczenie tej samej wiadomości przez Telegram nie tworzy duplikatu (Google zwraca 409).
 */
export function eventIdFor(updateId: number): string {
  return `jarvis${updateId.toString(32)}`;
}

/** "2026-09-29" + "23:50" + 15 min → "2026-09-30T00:05:00" (czas lokalny, strefę podajemy osobno). */
export function addMinutesLocal(date: string, time: string, minutes: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm + minutes)).toISOString().slice(0, 19);
}

export function eventBody(o: { id: string; title: string; date: string; time: string }) {
  return {
    id: o.id,
    summary: o.title,
    description: "Dodane przez Jarvisa (Telegram).",
    start: { dateTime: `${o.date}T${o.time}:00`, timeZone: "Europe/Warsaw" },
    end: { dateTime: addMinutesLocal(o.date, o.time, 15), timeZone: "Europe/Warsaw" },
  };
}

export async function insertEvent(o: { sa: ServiceAccount; calendarId: string; id: string; title: string; date: string; time: string }): Promise<{ id: string; duplicate: boolean }> {
  const token = await accessToken(o.sa);
  const res = await fetch(`${API}/calendars/${encodeURIComponent(o.calendarId)}/events`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(eventBody(o)),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 409) return { id: o.id, duplicate: true };
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google Calendar: HTTP ${res.status} ${data?.error?.message ?? ""}`.trim());
  return { id: data.id ?? o.id, duplicate: false };
}

export async function deleteEvent(o: { sa: ServiceAccount; calendarId: string; id: string }): Promise<void> {
  const token = await accessToken(o.sa);
  const res = await fetch(`${API}/calendars/${encodeURIComponent(o.calendarId)}/events/${encodeURIComponent(o.id)}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  // 410/404 = już usunięte – dla „Cofnij” to też sukces.
  if (!res.ok && res.status !== 410 && res.status !== 404) {
    const data: any = await res.json().catch(() => ({}));
    throw new Error(`Google Calendar: HTTP ${res.status} ${data?.error?.message ?? ""}`.trim());
  }
}
