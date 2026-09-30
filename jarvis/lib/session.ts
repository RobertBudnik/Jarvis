// Logowanie do aplikacji Jarvisa bez bazy danych i bez nowych zmiennych:
// wszystko podpisane HMAC kluczem wyprowadzonym z CRON_SECRET.
//   • link z Telegrama (/app): token ważny 10 min,
//   • 8-znakowy kod z tej samej wiadomości (gdy aplikacja z ekranu początkowego nie widzi logowania z Safari),
//   • sesja: ciasteczko HttpOnly ważne 90 dni.
// Link nie jest ściśle jednorazowy (brak bazy) – dlatego krótko żyje.
import { createHmac, timingSafeEqual } from "node:crypto";

export const LOGIN_TTL_MS = 10 * 60_000;
export const SESSION_TTL_MS = 90 * 86_400_000;
export const COOKIE = "jarvis_session";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // bez 0/O i 1/I

function key(secret: string): Buffer {
  return createHmac("sha256", "jarvis-app-v1").update(secret).digest();
}

function sign(secret: string, payload: string): string {
  return createHmac("sha256", key(secret)).update(payload).digest("base64url");
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** "<kind>.<exp>.<podpis>" */
function makeToken(secret: string, kind: string, exp: number): string {
  return `${kind}.${exp}.${sign(secret, `${kind}.${exp}`)}`;
}

function checkToken(secret: string, kind: string, token: string | null | undefined, now: number): boolean {
  const m = String(token ?? "").match(/^([a-z]+)\.(\d{10,16})\.([A-Za-z0-9_-]{20,})$/);
  if (!m || m[1] !== kind) return false;
  if (Number(m[2]) < now) return false;
  return same(m[3], sign(secret, `${kind}.${m[2]}`));
}

export function loginToken(secret: string, now = Date.now()): string {
  return makeToken(secret, "login", now + LOGIN_TTL_MS);
}
export function checkLoginToken(secret: string, token: string | null | undefined, now = Date.now()): boolean {
  return checkToken(secret, "login", token, now);
}

export function sessionToken(secret: string, now = Date.now()): string {
  return makeToken(secret, "session", now + SESSION_TTL_MS);
}
export function checkSession(secret: string, token: string | null | undefined, now = Date.now()): boolean {
  return checkToken(secret, "session", token, now);
}

/** Kod dla okna 10-minutowego; ważny w bieżącym i poprzednim oknie (czyli 10–20 min). */
function codeFor(secret: string, window: number): string {
  const mac = createHmac("sha256", key(secret)).update(`code.${window}`).digest();
  let out = "";
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[mac[i] % CODE_ALPHABET.length];
  return out;
}
export function loginCode(secret: string, now = Date.now()): string {
  return codeFor(secret, Math.floor(now / LOGIN_TTL_MS));
}
export function checkLoginCode(secret: string, code: string | null | undefined, now = Date.now()): boolean {
  const c = String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (c.length !== 8) return false;
  const w = Math.floor(now / LOGIN_TTL_MS);
  return same(c, codeFor(secret, w)) || same(c, codeFor(secret, w - 1));
}

export function readCookie(header: string | null, name = COOKIE): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function sessionCookie(token: string): string {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; HttpOnly; Secure; SameSite=Lax`;
}
export const LOGOUT_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
