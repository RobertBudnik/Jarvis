// Jedyny cron (Vercel, raz dziennie o 04:00 UTC = 5:00/6:00 w Polsce). Planuje cały dzień z góry:
//   1. poranny telefon z briefem o CALL_TIME (Vapi schedulePlan),
//   2. przypomnienia z kalendarza "Jarvis" – telefony (Vapi) i SMS-y (Twilio, zaplanowana wysyłka),
//   3. w RESEARCH_DAY: research tematów z informatyki → SMS o RESEARCH_TIME.
// Dzięki planowaniu z góry wystarczy darmowy plan Vercela (cron 1×/dzień, niedokładny co do godziny).
//
// Testy ręczne (nagłówek: Authorization: Bearer $CRON_SECRET):
//   /api/daily?dry=1               – pokaż plan, nic nie wysyłaj
//   /api/daily?only=brief&now=1    – zadzwoń z briefem od razu
//   /api/daily?only=reminders      – tylko przypomnienia
//   /api/daily?only=research       – research teraz, niezależnie od dnia tygodnia
import { env, json } from "../lib/env.js";
import { safeEqual } from "../lib/auth.js";
import { gatherBrief } from "../lib/gather.js";
import { systemPrompt } from "../lib/brief.js";
import { todaysCallTime, warsawDate, warsawToUtc, warsawWeekday } from "../lib/time.js";
import { buildCallPayload, createCall, reminderPrompt, webhookUrl } from "../lib/vapi.js";
import { fetchEvents } from "../lib/calendar.js";
import { planReminders, reminderSms } from "../lib/reminders.js";
import { researchSms, runResearch } from "../lib/research.js";
import { sendSms } from "../lib/twilio.js";

type Step = { step: string; ok: boolean; detail: unknown };

function voiceBase() {
  return {
    phoneNumberId: env("VAPI_PHONE_NUMBER_ID"),
    customerNumber: env("MY_PHONE_NUMBER"),
    modelProvider: env("VAPI_MODEL_PROVIDER", "openai"),
    model: env("VAPI_MODEL", "gpt-4o"),
    voiceProvider: env("VAPI_VOICE_PROVIDER", "11labs"),
    voiceId: env("VAPI_VOICE_ID"),
    webhookSecret: env("WEBHOOK_SECRET"),
  };
}

function twilioBase() {
  return {
    accountSid: env("TWILIO_ACCOUNT_SID"),
    authToken: env("TWILIO_AUTH_TOKEN"),
    from: process.env.TWILIO_SMS_FROM || undefined,
    messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID || undefined,
    to: env("MY_PHONE_NUMBER"),
  };
}

async function brief(now: Date, dry: boolean, callNow: boolean) {
  const b = await gatherBrief(now);
  const earliestAt = callNow ? null : todaysCallTime(now, env("CALL_TIME", "07:30"));
  if (dry) return { scheduledFor: earliestAt ?? "now", weather: b.weather, events: b.events };
  const call = await createCall(env("VAPI_API_KEY"), buildCallPayload({
    ...voiceBase(),
    systemPrompt: systemPrompt(b),
    firstMessage: `Dzień dobry, ${b.userName}. Tu Jarvis z porannym briefem. Masz chwilę?`,
    webhookUrl: webhookUrl(env("PUBLIC_BASE_URL"), { kind: "brief" }),
    earliestAt,
  }));
  return { callId: call.id, scheduledFor: earliestAt ?? "now" };
}

async function reminders(now: Date, dry: boolean) {
  const icsUrl = process.env.REMINDERS_ICS_URL;
  if (!icsUrl) return { skipped: "brak REMINDERS_ICS_URL" };
  const day = warsawDate(now);
  const plan = planReminders(await fetchEvents(icsUrl, day), day, now, env("REMINDER_ALLDAY_TIME", "09:00"), warsawToUtc);
  if (dry) return plan;

  const results = [];
  for (const r of plan) {
    try {
      if (r.channel === "call") {
        const early = new Date(r.at).getTime() - now.getTime() > 60_000;
        const call = await createCall(env("VAPI_API_KEY"), buildCallPayload({
          ...voiceBase(),
          systemPrompt: reminderPrompt(r.text, process.env.USER_NAME || "Robercie"),
          firstMessage: `Tu Jarvis. Przypominam: ${r.text}.`,
          webhookUrl: webhookUrl(env("PUBLIC_BASE_URL"), { kind: "reminder", text: r.text, time: r.localTime }),
          earliestAt: early ? r.at : null,
          maxDurationSeconds: 90,
        }));
        results.push({ ...r, ok: true, callId: call.id });
      } else {
        // Bez Messaging Service każdy SMS poszedłby od razu, rano – dlatego tu jest wymagany.
        const base = twilioBase();
        if (!base.messagingServiceSid) throw new Error("SMS-y przypomnień wymagają TWILIO_MESSAGING_SERVICE_SID");
        const sms = await sendSms({ ...base, body: reminderSms(r.text, r.localTime), sendAt: r.at });
        results.push({ ...r, ok: true, ...sms });
      }
    } catch (e) {
      console.error(e);
      results.push({ ...r, ok: false, error: String(e instanceof Error ? e.message : e) });
    }
  }
  return results;
}

async function research(now: Date, dry: boolean) {
  const topics = await runResearch({
    apiKey: env("ANTHROPIC_API_KEY"),
    model: env("ANTHROPIC_MODEL", "claude-sonnet-5"),
    today: warsawDate(now),
  });
  const body = researchSms(topics);
  if (dry) return { topics, sms: body };
  const sendAt = warsawToUtc(warsawDate(now), env("RESEARCH_TIME", "08:00")).toISOString();
  const sms = await sendSms({ ...twilioBase(), body, sendAt });
  return { topics: topics.length, ...sms };
}

export async function GET(request: Request): Promise<Response> {
  const auth = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!safeEqual(auth, env("CRON_SECRET"))) return json(401, { error: "unauthorized" });

  const q = new URL(request.url).searchParams;
  const dry = q.get("dry") === "1";
  const only = q.get("only");
  const now = new Date();
  const isResearchDay = warsawWeekday(now) === Number(env("RESEARCH_DAY", "1"));

  const tasks: [string, () => Promise<unknown>][] = [];
  if (!only || only === "brief") tasks.push(["brief", () => brief(now, dry, q.get("now") === "1")]);
  if (!only || only === "reminders") tasks.push(["reminders", () => reminders(now, dry)]);
  if (only === "research" || (!only && isResearchDay)) tasks.push(["research", () => research(now, dry)]);

  // Każdy krok niezależnie – awaria researchu nie może zablokować porannego telefonu.
  const results: Step[] = [];
  for (const [step, run] of tasks) {
    try { results.push({ step, ok: true, detail: await run() }); }
    catch (e) { console.error(e); results.push({ step, ok: false, detail: String(e instanceof Error ? e.message : e) }); }
  }
  return json(results.every((r) => r.ok) ? 200 : 500, { dry, results });
}
