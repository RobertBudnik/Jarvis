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
