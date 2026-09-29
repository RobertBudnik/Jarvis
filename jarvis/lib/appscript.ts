// Zapis przypomnień przez Google Apps Script (apps-script/Code.gs) – skrypt działa jako Robert,
// więc pisze wprost do jego głównego kalendarza, bez Google Cloud i konta serwisowego.
// Żądania GET z sekretem; Apps Script odpowiada przekierowaniem 302 – fetch podąża za nim sam.

export interface ScriptConfig { url: string; secret: string }

export function scriptConfig(e: Record<string, string | undefined>): ScriptConfig | null {
  const url = e.APPS_SCRIPT_URL?.trim(), secret = e.APPS_SCRIPT_SECRET?.trim();
  return url && secret ? { url, secret } : null;
}

async function call(c: ScriptConfig, params: Record<string, string>): Promise<any> {
  const u = new URL(c.url);
  for (const [k, v] of Object.entries({ ...params, secret: c.secret })) u.searchParams.set(k, v);
  const res = await fetch(u, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  let data: any;
  try { data = JSON.parse(text); }
  catch { throw new Error(`Apps Script: nieoczekiwana odpowiedź (HTTP ${res.status}) – sprawdź wdrożenie i „Kto ma dostęp: Każdy”`); }
  if (!data?.ok) throw new Error(`Apps Script: ${data?.error ?? "błąd"}`);
  return data;
}

export async function addViaScript(c: ScriptConfig, o: { id: string; title: string; start: Date; minutes?: number }): Promise<{ duplicate: boolean }> {
  const d = await call(c, { action: "add", id: o.id, title: o.title, start: String(o.start.getTime()), minutes: String(o.minutes ?? 15) });
  return { duplicate: !!d.duplicate };
}

export async function deleteViaScript(c: ScriptConfig, o: { id: string; start: Date }): Promise<void> {
  await call(c, { action: "delete", id: o.id, start: String(o.start.getTime()) });
}

export async function pingScript(c: ScriptConfig): Promise<string> {
  return String((await call(c, { action: "ping" })).calendar ?? "");
}
