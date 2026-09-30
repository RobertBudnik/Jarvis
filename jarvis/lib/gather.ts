// Zbiera dane do briefu. Każde źródło może zawieść niezależnie – brief i tak wyjdzie.
import { fetchWeather } from "./weather.js";
import { fetchEvents } from "./calendar.js";
import { polishDateLabel, warsawDate } from "./time.js";

export interface BriefInput {
  dateLabel: string; // "sobota, 26 września"
  weather: { description: string; tempMin: number; tempMax: number; rainChance: number } | null;
  events: { time: string | null; title: string }[] | null; // null = kalendarz niepodpięty/niedostępny
  userName: string;
  city?: string;
}

export async function gatherBrief(now: Date): Promise<BriefInput> {
  const lat = process.env.WEATHER_LAT || "52.4064"; // Poznań
  const lon = process.env.WEATHER_LON || "16.9252";
  const icsUrl = process.env.CALENDAR_ICS_URL;

  const [weather, events] = await Promise.all([
    fetchWeather(lat, lon).catch((e) => { console.error(e); return null; }),
    icsUrl ? fetchEvents(icsUrl, warsawDate(now)).catch((e) => { console.error(e); return null; }) : Promise.resolve(null),
  ]);

  return {
    dateLabel: polishDateLabel(now),
    weather,
    events,
    userName: process.env.USER_NAME || "Robercie",
    city: process.env.WEATHER_CITY || "Poznań",
  };
}
