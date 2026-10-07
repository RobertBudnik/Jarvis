// Rozmowa na żywo (Gemini Live): telefon łączy się z Google WebSocketem, a my dajemy mu tylko
// jednorazowy, krótko żyjący token (klucz API zostaje na serwerze) i gotową konfigurację sesji.
// UWAGA: format Live API (tokeny, setup, nazwy modeli) odtworzony z dokumentacji z 2025 r. – niezweryfikowany
// dla modeli z 2026 r. Stąd: model wybieramy z listy modeli Google (obsługa bidiGenerateContent), a każdy błąd
// wraca do aplikacji jako czytelny powód.

const API = "https://generativelanguage.googleapis.com";
export const LIVE_WS = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained";

/** Z listy modeli wybiera model do rozmowy na żywo: wymuszony, albo „native-audio”, albo „live”, albo pierwszy obsługujący Live. */
export function pickLiveModel(models: { name?: string; supportedGenerationMethods?: string[] }[], preferred?: string): string | null {
  const live = models
    .filter((m) => m.name && (m.supportedGenerationMethods ?? []).includes("bidiGenerateContent"))
    .map((m) => String(m.name).replace(/^models\//, ""));
  if (preferred) return preferred; // wymuszony w GEMINI_LIVE_MODEL – ufamy ustawieniu
  const score = (n: string) => (/native-audio/.test(n) ? 3 : 0) + (/live/.test(n) ? 2 : 0) + (/flash/.test(n) ? 1 : 0) - (/preview|exp/.test(n) ? 0.5 : 0);
  return live.sort((a, b) => score(b) - score(a))[0] ?? null;
}

export async function listModels(apiKey: string): Promise<{ name?: string; supportedGenerationMethods?: string[] }[]> {
  const res = await fetch(`${API}/v1beta/models?pageSize=1000`, { headers: { "x-goog-api-key": apiKey }, signal: AbortSignal.timeout(10_000) });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini (lista modeli): HTTP ${res.status} ${data?.error?.message ?? ""}`.trim());
  return data.models ?? [];
}

/** Jednorazowy token do jednej sesji Live (ważny kilka minut). */
export async function createLiveToken(apiKey: string, now = Date.now()): Promise<string> {
  const res = await fetch(`${API}/v1alpha/auth_tokens`, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + 30 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 2 * 60_000).toISOString(),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.name) throw new Error(`Gemini (token rozmowy): HTTP ${res.status} ${data?.error?.message ?? "brak tokenu"}`.trim());
  return String(data.name);
}

/** Narzędzia, których Jarvis może użyć w trakcie rozmowy (wykonuje je /api/app?a=tool). */
export const LIVE_TOOLS = [
  {
    name: "save_reminder",
    description: "Zapisuje przypomnienie w kalendarzu Roberta. Używaj, gdy prosi o przypomnienie i podał dzień oraz godzinę.",
    parameters: {
      type: "OBJECT",
      properties: {
        date: { type: "STRING", description: "YYYY-MM-DD (czas polski)" },
        time: { type: "STRING", description: "HH:MM, 24h" },
        text: { type: "STRING", description: "krótka treść, bez daty i godziny" },
      },
      required: ["date", "time", "text"],
    },
  },
  {
    name: "undo_reminder",
    description: "Cofa (usuwa) przypomnienie zapisane wcześniej w tej rozmowie. Podaj pole undo z wyniku save_reminder.",
    parameters: { type: "OBJECT", properties: { undo: { type: "STRING" } }, required: ["undo"] },
  },
  {
    name: "day_plan",
    description: "Plan dnia z kalendarza Roberta na podaną datę.",
    parameters: { type: "OBJECT", properties: { date: { type: "STRING", description: "YYYY-MM-DD" } }, required: ["date"] },
  },
  { name: "weather", description: "Dzisiejsza pogoda w mieście Roberta.", parameters: { type: "OBJECT", properties: {} } },
  { name: "research", description: "Tematy tygodnia z AI i cyberbezpieczeństwa (przypięty research).", parameters: { type: "OBJECT", properties: {} } },
];

/** Tylko w połączeniu telefonicznym („Jarvis dzwoni”, etap B) – wykonuje je program na Macu, nie Vercel. */
export const END_CALL_TOOL = {
  name: "end_call",
  description: "Kończy połączenie telefoniczne. Użyj, gdy Robert się żegna, dziękuje na koniec albo mówi, że to wszystko.",
  parameters: { type: "OBJECT", properties: {} },
};

export function liveSystemPrompt(o: { userName: string; nowLabel: string; weekday: string; today: string; city: string; call?: string | null }): string {
  return `Jesteś Jarvis – osobisty asystent głosowy Roberta (student informatyki). Rozmawiacie na żywo, głosem.
Mów po polsku, krótko i naturalnie, z lekką kamerdynerską ironią; bez list i markdownu. Zwracaj się: ${o.userName}.
Teraz jest ${o.nowLabel}, ${o.weekday} ${o.today} (strefa Europe/Warsaw). Miasto pogody: ${o.city}.
Masz narzędzia: save_reminder, undo_reminder, day_plan, weather, research. Gdy Robert pyta o kalendarz, pogodę albo tematy,
użyj narzędzia – nie zgaduj. Przypomnienie zapisuj dopiero, gdy znasz dzień i konkretną godzinę; jeśli brakuje godziny, dopytaj.
Daty względne licz od dziś („jutro”, „w piątek” = najbliższy piątek). Godziny potocznie: „o dziesiątej” = 10:00, „wpół do ósmej” = 7:30.
Po zapisaniu przypomnienia powiedz krótko, co zapisałeś. Jeśli nie wiesz – powiedz to wprost.${o.call ? phoneCallPrompt(o.call) : ""}`;
}

/** Tryb połączenia: Jarvis sam zadzwonił z przypomnieniem – zaczyna od niego, potem słucha. */
function phoneCallPrompt(reminder: string): string {
  return `

To jest połączenie telefoniczne: zadzwoniłeś do Roberta z przypomnieniem. Treść przypomnienia: „${reminder.replace(/\s+/g, " ").slice(0, 500)}”.
Gdy dostaniesz sygnał startu, przywitaj się jednym słowem i powiedz przypomnienie (bez emotek, godziny mów słownie), potem zapytaj krótko, czy coś jeszcze.
Robert może poprosić o przesunięcie („przypomnij za 10 minut”) – zapisz wtedy nowe przypomnienie przez save_reminder, licząc od teraz.
Gdy Robert się żegna albo mówi, że to wszystko – pożegnaj się krótko i użyj end_call.`;
}

/** Wiadomość „setup” otwierająca sesję Live. */
export function liveSetup(o: { model: string; voice: string; system: string; phone?: boolean }) {
  return {
    setup: {
      model: `models/${o.model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: o.voice } } },
      },
      systemInstruction: { parts: [{ text: o.system }] },
      tools: [{ functionDeclarations: o.phone ? [...LIVE_TOOLS, END_CALL_TOOL] : LIVE_TOOLS }],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}
