// Budowa i wysłanie połączenia wychodzącego w Vapi (POST https://api.vapi.ai/call).

export interface CallConfig {
  phoneNumberId: string;
  customerNumber: string;
  systemPrompt: string;
  firstMessage: string;
  modelProvider: string;
  model: string;
  voiceProvider: string;
  voiceId: string;
  webhookUrl: string; // z parametrami ?kind=... – webhook wie, jaki SMS wysłać przy nieodebraniu
  webhookSecret: string;
  earliestAt: string | null;
  maxDurationSeconds?: number;
}

export function buildCallPayload(c: CallConfig): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    phoneNumberId: c.phoneNumberId,
    customer: { number: c.customerNumber },
    assistant: {
      name: "Jarvis",
      firstMessage: c.firstMessage,
      model: {
        provider: c.modelProvider,
        model: c.model,
        temperature: 0.4,
        messages: [{ role: "system", content: c.systemPrompt }],
        tools: [{ type: "endCall" }], // Jarvis może sam się rozłączyć po pożegnaniu
      },
      voice: { provider: c.voiceProvider, voiceId: c.voiceId },
      transcriber: { provider: "deepgram", model: "nova-2", language: "pl" },
      // Poczta głosowa → rozłączamy się bez nagrywania wiadomości; webhook wyśle SMS.
      voicemailDetection: { provider: "vapi" },
      maxDurationSeconds: c.maxDurationSeconds ?? 300, // twardy limit kosztów
      // Asystent przekazany w requeście (transient) – Vapi nie dołącza wtedy poświadczeń z dashboardu,
      // więc sekret wysyłamy sami w nagłówku i weryfikujemy go w /api/vapi-webhook.
      server: { url: c.webhookUrl, headers: { "x-jarvis-secret": c.webhookSecret } },
      serverMessages: ["end-of-call-report"],
    },
  };
  if (c.earliestAt) payload.schedulePlan = { earliestAt: c.earliestAt };
  return payload;
}

export function reminderPrompt(text: string, userName: string): string {
  return `Jesteś Jarvis – osobisty asystent głosowy użytkownika o imieniu ${userName}. Mówisz po polsku, krótko i uprzejmie.
Dzwonisz wyłącznie z jednym przypomnieniem: "${text}". Przekazałeś je już na powitanie.
Jeśli użytkownik potwierdzi albo podziękuje – pożegnaj się jednym zdaniem i zakończ rozmowę.
Jeśli dopyta o szczegóły, powiedz, że znasz tylko treść przypomnienia z kalendarza. Niczego nie zmyślaj.`;
}

export function webhookUrl(base: string, params: Record<string, string>): string {
  const u = new URL("/api/vapi-webhook", base);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export async function createCall(apiKey: string, payload: Record<string, unknown>): Promise<{ id?: string }> {
  const res = await fetch("https://api.vapi.ai/call", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Vapi: HTTP ${res.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}

/** endedReason oznaczające, że nie doszło do rozmowy → wysyłamy SMS. */
const MISSED = new Set([
  "customer-did-not-answer",
  "customer-busy",
  "voicemail",
  "twilio-failed-to-connect-call",
  "call.in-progress.error-providerfault-outbound-sip-408-request-timeout",
  "call.in-progress.error-providerfault-outbound-sip-480-temporarily-unavailable",
]);

export function isMissedCall(endedReason: string | undefined): boolean {
  return !!endedReason && MISSED.has(endedReason);
}

/** Wyciąga typ wiadomości i endedReason z webhooka Vapi. */
export function readWebhook(body: any): { type?: string; endedReason?: string; callId?: string } {
  const m = body?.message ?? {};
  return {
    type: m.type,
    endedReason: m.endedReason ?? m.call?.endedReason,
    callId: m.call?.id,
  };
}
