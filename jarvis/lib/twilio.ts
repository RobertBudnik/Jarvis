// Wysyłka SMS przez Twilio REST API (bez SDK).
// Planowanie (sendAt) wymaga Messaging Service (MG...) i terminu od 15 min do 35 dni w przód.
// Gdy termin jest bliżej niż 15 min albo brak Messaging Service – SMS idzie od razu.

export interface SmsOptions {
  accountSid: string;
  authToken: string;
  from?: string;
  messagingServiceSid?: string;
  to: string;
  body: string;
  sendAt?: string; // ISO UTC
}

const MIN_SCHEDULE_MS = 15 * 60_000 + 60_000; // 15 min + zapas na opóźnienie requestu

export function smsParams(o: SmsOptions, now: Date): { params: URLSearchParams; scheduled: boolean } {
  const p = new URLSearchParams({ To: o.to, Body: o.body });
  if (o.messagingServiceSid) p.set("MessagingServiceSid", o.messagingServiceSid);
  else if (o.from) p.set("From", o.from);
  else throw new Error("Podaj TWILIO_MESSAGING_SERVICE_SID albo TWILIO_SMS_FROM");
  const scheduled = !!(o.sendAt && o.messagingServiceSid && new Date(o.sendAt).getTime() - now.getTime() >= MIN_SCHEDULE_MS);
  if (scheduled) {
    p.set("ScheduleType", "fixed");
    p.set("SendAt", new Date(o.sendAt!).toISOString().replace(/\.\d{3}Z$/, "Z"));
  }
  return { params: p, scheduled };
}

export async function sendSms(o: SmsOptions): Promise<{ sid: string; scheduled: boolean }> {
  const { params, scheduled } = smsParams(o, new Date());
  const url = `https://api.twilio.com/2010-04-01/Accounts/${o.accountSid}/Messages.json`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Basic " + Buffer.from(`${o.accountSid}:${o.authToken}`).toString("base64"),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: params,
    signal: AbortSignal.timeout(10000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio: HTTP ${res.status} ${data?.message ?? ""}`);
  return { sid: data.sid, scheduled };
}
