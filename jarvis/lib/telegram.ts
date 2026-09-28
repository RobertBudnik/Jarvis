// Wiadomości przez bota Telegram (Bot API – darmowe).

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const MAX = 4096;

export async function sendTelegram(opts: { token: string; chatId: string; html: string }): Promise<number> {
  const text = opts.html.length > MAX ? opts.html.slice(0, MAX - 1) + "…" : opts.html;
  const res = await fetch(`https://api.telegram.org/bot${opts.token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: opts.chatId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(`Telegram: HTTP ${res.status} ${data?.description ?? ""}`);
  return data.result?.message_id;
}

const CAPTION_MAX = 1024;

/**
 * Głosówka (MP3) z tekstem w podpisie. Telegram przyjmuje w sendVoice OGG/Opus, MP3 i M4A.
 * Podpis ma limit 1024 znaków – dłuższy tekst idzie osobną wiadomością zaraz po głosówce.
 */
export async function sendVoice(opts: { token: string; chatId: string; mp3: Uint8Array; html: string; seconds?: number }): Promise<number> {
  const fitsCaption = opts.html.length <= CAPTION_MAX;
  const form = new FormData();
  form.set("chat_id", opts.chatId);
  form.set("voice", new Blob([new Uint8Array(opts.mp3)], { type: "audio/mpeg" }), "jarvis.mp3");
  if (opts.seconds) form.set("duration", String(opts.seconds));
  if (fitsCaption) {
    form.set("caption", opts.html);
    form.set("parse_mode", "HTML");
  }
  const res = await fetch(`https://api.telegram.org/bot${opts.token}/sendVoice`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(`Telegram sendVoice: HTTP ${res.status} ${data?.description ?? ""}`);
  if (!fitsCaption) await sendTelegram({ token: opts.token, chatId: opts.chatId, html: opts.html });
  return data.result?.message_id;
}
