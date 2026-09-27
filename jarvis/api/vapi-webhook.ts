// Vapi wysyła tu "end-of-call-report" po każdym połączeniu.
// Jeśli nie odebrałeś (brak odpowiedzi, zajęte, poczta głosowa) – Jarvis wysyła SMS:
//   kind=brief    → skrót porannego briefu,
//   kind=reminder → treść przypomnienia.
import { env, json } from "../lib/env.js";
import { safeEqual } from "../lib/auth.js";
import { gatherBrief } from "../lib/gather.js";
import { smsText } from "../lib/brief.js";
import { isMissedCall, readWebhook } from "../lib/vapi.js";
import { reminderSms } from "../lib/reminders.js";
import { sendSms } from "../lib/twilio.js";

export async function POST(request: Request): Promise<Response> {
  if (!safeEqual(request.headers.get("x-jarvis-secret"), env("WEBHOOK_SECRET"))) {
    return json(401, { error: "unauthorized" });
  }

  const q = new URL(request.url).searchParams;
  const body = await request.json().catch(() => null);
  const { type, endedReason, callId } = readWebhook(body);
  if (type !== "end-of-call-report") return json(200, { ignored: type ?? "unknown" });

  console.log(`Połączenie ${callId} (${q.get("kind")}) zakończone: ${endedReason}`);
  if (!isMissedCall(endedReason)) return json(200, { ok: true, sms: false, endedReason });

  try {
    const text = q.get("kind") === "reminder"
      ? reminderSms(q.get("text") ?? "(brak treści)", q.get("time") ?? "")
      : smsText(await gatherBrief(new Date()));
    const sms = await sendSms({
      accountSid: env("TWILIO_ACCOUNT_SID"),
      authToken: env("TWILIO_AUTH_TOKEN"),
      from: process.env.TWILIO_SMS_FROM || undefined,
      messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID || undefined,
      to: env("MY_PHONE_NUMBER"),
      body: text,
    });
    return json(200, { ok: true, sms: true, ...sms, endedReason });
  } catch (e) {
    console.error(e);
    // 200, żeby Vapi nie ponawiał w kółko – błąd widać w logach Vercela.
    return json(200, { ok: false, error: String(e instanceof Error ? e.message : e) });
  }
}
