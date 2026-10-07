// Wiadomości przez bota Telegram (Bot API – darmowe).

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const MAX = 4096;

export type InlineKeyboard = { inline_keyboard: { text: string; callback_data: string }[][] };

async function api(token: string, method: string, body: unknown, timeoutMs = 10_000): Promise<any> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(`Telegram ${method}: HTTP ${res.status} ${data?.description ?? ""}`);
  return data.result;
}

export async function sendTelegram(opts: { token: string; chatId: string; html: string; replyTo?: number; keyboard?: InlineKeyboard }): Promise<number> {
  const text = opts.html.length > MAX ? opts.html.slice(0, MAX - 1) + "…" : opts.html;
  const result = await api(opts.token, "sendMessage", {
    chat_id: opts.chatId,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
    ...(opts.keyboard ? { reply_markup: opts.keyboard } : {}),
  });
  return result?.message_id;
}

/** Kopia wiadomości (np. głosówki) do innego czatu, z nowym podpisem – bez ponownego TTS. */
export async function copyMessage(opts: { token: string; fromChatId: string; messageId: number; chatId: string; captionHtml?: string }): Promise<number> {
  const result = await api(opts.token, "copyMessage", {
    chat_id: opts.chatId,
    from_chat_id: opts.fromChatId,
    message_id: opts.messageId,
    ...(opts.captionHtml !== undefined ? { caption: opts.captionHtml.slice(0, 1024), parse_mode: "HTML" } : {}),
  });
  return result?.message_id;
}

/** Usuwa przyciski spod wiadomości (działa też dla głosówek z podpisem). */
export async function removeKeyboard(opts: { token: string; chatId: string; messageId: number }): Promise<void> {
  await api(opts.token, "editMessageReplyMarkup", { chat_id: opts.chatId, message_id: opts.messageId, reply_markup: { inline_keyboard: [] } });
}

/**
 * Usuwa wiadomości (paczka ≤ 100). Bot może usuwać w prywatnym czacie swoje i Twoje wiadomości, max 48 h wstecz.
 * Gdy deleteMessages odrzuci paczkę (np. przez nieistniejące numery), próbujemy po jednej i ignorujemy błędy.
 */
export async function deleteMessages(opts: { token: string; chatId: string; ids: number[] }): Promise<"batch" | "single"> {
  if (!opts.ids.length) return "batch";
  try {
    await api(opts.token, "deleteMessages", { chat_id: opts.chatId, message_ids: opts.ids }, 15_000);
    return "batch";
  } catch {
    // Po 10 naraz – żeby zmieścić się w limicie czasu funkcji.
    for (let i = 0; i < opts.ids.length; i += 10) {
      await Promise.all(opts.ids.slice(i, i + 10).map((id) =>
        api(opts.token, "deleteMessage", { chat_id: opts.chatId, message_id: id }, 5_000).catch(() => undefined)));
    }
    return "single";
  }
}

export interface PinnedResearch { title: string; topics: { title: string; angle: string; source: string; url: string }[] }

/**
 * Research z przypiętej wiadomości (format researchMessage): bloki „N. tytuł / kąt / źródło →”,
 * link bierzemy z encji text_link nad „źródło →”. Offsety encji to jednostki UTF-16 – jak indeksy w JS.
 */
export function parsePinnedResearch(msg: { text?: string; entities?: { type: string; offset: number; length: number; url?: string }[] } | null | undefined): PinnedResearch | null {
  const text = msg?.text ?? "";
  if (!text.includes("Tematy tygodnia")) return null;
  const links = (msg?.entities ?? []).filter((e) => e.type === "text_link" && e.url);
  const topics: PinnedResearch["topics"] = [];
  let pos = 0;
  for (const block of text.split("\n\n")) {
    const start = text.indexOf(block, pos);
    pos = start + block.length;
    const lines = block.split("\n");
    const m = lines[0].match(/^\d+\.\s+(.*)$/);
    if (!m) continue;
    const linkLine = lines.length > 1 ? lines[lines.length - 1] : "";
    const linkStart = start + block.lastIndexOf(linkLine);
    const link = links.find((e) => e.offset >= start && e.offset <= linkStart + linkLine.length);
    topics.push({
      title: m[1].trim(),
      angle: lines.slice(1, link ? -1 : undefined).join(" ").trim(),
      source: link ? linkLine.replace(/\s*→\s*$/, "").trim() : "",
      url: link?.url ?? "",
    });
  }
  return topics.length ? { title: text.split("\n")[0].replace(/^\S+\s*/, "").trim(), topics } : null;
}

export async function getPinnedMessage(opts: { token: string; chatId: string }): Promise<any | null> {
  const chat = await api(opts.token, "getChat", { chat_id: opts.chatId });
  return chat?.pinned_message ?? null;
}

export async function getPinnedId(opts: { token: string; chatId: string }): Promise<number | null> {
  const chat = await api(opts.token, "getChat", { chat_id: opts.chatId });
  return chat?.pinned_message?.message_id ?? null;
}

/** Przypina wiadomość jako jedyną (poprzednie odpina), bez powiadomienia. */
export async function pinOnly(opts: { token: string; chatId: string; messageId: number }): Promise<void> {
  await api(opts.token, "unpinAllChatMessages", { chat_id: opts.chatId }).catch(() => undefined);
  await api(opts.token, "pinChatMessage", { chat_id: opts.chatId, message_id: opts.messageId, disable_notification: true });
}

export async function answerCallback(opts: { token: string; callbackId: string; text?: string }): Promise<void> {
  await api(opts.token, "answerCallbackQuery", { callback_query_id: opts.callbackId, ...(opts.text ? { text: opts.text } : {}) });
}

export async function sendTyping(opts: { token: string; chatId: string; action?: "typing" | "record_voice" }): Promise<void> {
  await api(opts.token, "sendChatAction", { chat_id: opts.chatId, action: opts.action ?? "typing" }).catch(() => undefined);
}

/** Pobiera głosówkę (OGG/Opus) z serwerów Telegrama. */
export async function downloadFile(opts: { token: string; fileId: string }): Promise<{ base64: string; mime: string }> {
  const file = await api(opts.token, "getFile", { file_id: opts.fileId });
  if (!file?.file_path) throw new Error("Telegram getFile: brak file_path");
  const res = await fetch(`https://api.telegram.org/file/bot${opts.token}/${file.file_path}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Telegram plik: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { base64: buf.toString("base64"), mime: /\.(oga|ogg)$/i.test(file.file_path) || !/\./.test(file.file_path) ? "audio/ogg" : "audio/mpeg" };
}

/** Menu komend widoczne po wpisaniu „/” w czacie z botem. */
export async function setMyCommands(opts: { token: string; commands: { command: string; description: string }[] }): Promise<void> {
  await api(opts.token, "setMyCommands", { commands: opts.commands });
}

export async function setWebhook(opts: { token: string; url: string; secret: string }): Promise<unknown> {
  await api(opts.token, "setWebhook", {
    url: opts.url,
    secret_token: opts.secret,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  });
  return api(opts.token, "getWebhookInfo", {});
}

const CAPTION_MAX = 1024;

/**
 * Głosówka (MP3) z tekstem w podpisie. Telegram przyjmuje w sendVoice OGG/Opus, MP3 i M4A.
 * Podpis ma limit 1024 znaków – dłuższy tekst idzie osobną wiadomością zaraz po głosówce.
 */
export async function sendVoice(opts: { token: string; chatId: string; mp3: Uint8Array; html: string; seconds?: number; replyTo?: number; keyboard?: InlineKeyboard }): Promise<number> {
  const fitsCaption = opts.html.length <= CAPTION_MAX;
  const form = new FormData();
  form.set("chat_id", opts.chatId);
  form.set("voice", new Blob([new Uint8Array(opts.mp3)], { type: "audio/mpeg" }), "jarvis.mp3");
  if (opts.seconds) form.set("duration", String(opts.seconds));
  if (opts.replyTo) form.set("reply_parameters", JSON.stringify({ message_id: opts.replyTo, allow_sending_without_reply: true }));
  if (opts.keyboard && fitsCaption) form.set("reply_markup", JSON.stringify(opts.keyboard));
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
  if (!fitsCaption) await sendTelegram({ token: opts.token, chatId: opts.chatId, html: opts.html, keyboard: opts.keyboard });
  return data.result?.message_id;
}
