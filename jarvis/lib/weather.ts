// Pogoda z Open-Meteo (darmowe, bez klucza API).

export interface Weather {
  description: string;
  tempMin: number;
  tempMax: number;
  rainChance: number; // %
}

const CODES: Record<number, string> = {
  0: "bezchmurnie", 1: "przeważnie słonecznie", 2: "częściowe zachmurzenie", 3: "pochmurno",
  45: "mgła", 48: "mgła z szadzią",
  51: "lekka mżawka", 53: "mżawka", 55: "gęsta mżawka",
  61: "lekki deszcz", 63: "deszcz", 65: "ulewa",
  66: "marznący deszcz", 67: "silny marznący deszcz",
  71: "lekki śnieg", 73: "śnieg", 75: "intensywny śnieg", 77: "ziarnisty śnieg",
  80: "przelotne opady", 81: "przelotny deszcz", 82: "gwałtowne ulewy",
  85: "przelotny śnieg", 86: "intensywne opady śniegu",
  95: "burza", 96: "burza z gradem", 99: "silna burza z gradem",
};

export function describeWeatherCode(code: number): string {
  return CODES[code] ?? "zmienna pogoda";
}

/** Parsuje odpowiedź /v1/forecast (daily) – wydzielone, żeby dało się testować bez sieci. */
export function parseForecast(data: any, day = 0): Weather {
  const d = data?.daily;
  if (!(d?.weather_code?.length > day)) throw new Error("Nieoczekiwana odpowiedź Open-Meteo");
  return {
    description: describeWeatherCode(d.weather_code[day]),
    tempMin: Math.round(d.temperature_2m_min[day]),
    tempMax: Math.round(d.temperature_2m_max[day]),
    rainChance: Math.round(d.precipitation_probability_max?.[day] ?? 0),
  };
}

/** Prognoza dzienna: day = 0 dziś, 1 jutro. */
export async function fetchWeather(lat: string, lon: string, day = 0): Promise<Weather> {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", lat);
  url.searchParams.set("longitude", lon);
  url.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max");
  url.searchParams.set("timezone", "Europe/Warsaw");
  url.searchParams.set("forecast_days", String(day + 1));
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Open-Meteo: HTTP ${res.status}`);
  return parseForecast(await res.json(), day);
}

/** Miasto → współrzędne (darmowe geokodowanie Open-Meteo, bez klucza). */
export async function geocodeCity(name: string): Promise<{ name: string; lat: number; lon: number } | null> {
  const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.searchParams.set("name", name);
  url.searchParams.set("count", "1");
  url.searchParams.set("language", "pl");
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Open-Meteo geokodowanie: HTTP ${res.status}`);
  const r = (await res.json())?.results?.[0];
  return r && Number.isFinite(r.latitude) && Number.isFinite(r.longitude) ? { name: String(r.name), lat: r.latitude, lon: r.longitude } : null;
}
