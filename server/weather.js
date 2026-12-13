import { requestJson } from './http.js';

// Wetter für das Widget in der Kopfzeile. Ergebnis immer in Home-Assistant-Zuständen
// (sunny, partlycloudy, …), damit die eigenen Wetter-Icons direkt passen.
// Quelle: Home Assistant (Station + Wetter-Entität) oder Open-Meteo als Rückfall.

// Voreinstellung der Wetterseite = Entitäten aus der weather-page-card (Tablet/TV)
export const WEATHER_PAGE_DEFAULTS = {
  enabled: true,
  name: 'Garten',
  weather_entity: 'weather.forecast_home_2',
  entities: {
    temperature: 'sensor.garten_sbws_90cm_9412_temperatur',
    temperature_wp: 'sensor.technikraum_vaillant_gateway_vr_940_outdoor_temperature',
    humidity: 'sensor.garten_sbws_90cm_9412_luftfeuchtigkeit',
    dewpoint: 'sensor.garten_sbws_90cm_9412_taupunkt',
    direction: 'sensor.garten_sbws_90cm_9412_richtung',
    uv: 'sensor.garten_sbws_90cm_9412_uv_index',
    lux: 'sensor.garten_sbws_90cm_9412_beleuchtungsstarke',
    raining: 'binary_sensor.garten_sbws_90cm_9412_feuchte',
    wind: 'sensor.wetterstation_wind',
    gust: 'sensor.wetterstation_boen',
    pressure: 'sensor.wetterstation_luftdruck',
    rain_today: 'sensor.wetterstation_regen_heute',
    feels_like: 'sensor.wetterstation_gefuhlt',
    sun: 'sensor.sonne_am_haus',
    sunshine_today: 'sensor.sonnenschein_heute',
    pv_east_power: 'sensor.pv_string_2_leistung',
    pv_west_power: 'sensor.pv_string_1_leistung',
    pv_today: 'sensor.pv_ertrag_heute',
    pv_east_energy: 'sensor.pv_ost_energie',
    pv_west_energy: 'sensor.pv_west_energie',
    warnings: 'sensor.unwetter_warnungen'
  }
};

// Freigegebene Entitäten der Wetterseite
export function weatherEntities(page) {
  return [page.weather_entity, ...Object.values(page.entities || {})].filter(Boolean);
}

// Open-Meteo-Wettercodes -> Home-Assistant-Zustände
const CODES = [
  [[0], 'sunny'],
  [[1, 2], 'partlycloudy'],
  [[3], 'cloudy'],
  [[45, 48], 'fog'],
  [[51, 53, 55, 61, 63, 80, 81], 'rainy'],
  [[65, 82], 'pouring'],
  [[56, 57, 66, 67], 'snowy-rainy'],
  [[71, 73, 75, 77, 85, 86], 'snowy'],
  [[95], 'lightning-rainy'],
  [[96, 99], 'hail']
];

function codeToState(code, wind = 0, isDay = true) {
  let state = CODES.find(([codes]) => codes.includes(Number(code)))?.[1] || 'exceptional';
  if (Number(wind) >= 50 && ['sunny', 'partlycloudy', 'cloudy'].includes(state)) state = state === 'cloudy' ? 'windy-variant' : 'windy';
  if (!isDay && state === 'sunny') state = 'clear-night';
  return state;
}

export async function fromOpenMeteo(lat, lon, name, count = 3) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
    + '&current=temperature_2m,weather_code,is_day,wind_speed_10m'
    + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
    + `&timezone=auto&forecast_days=${count + 1}`;
  const d = await requestJson(url, { timeout: 8000 });
  const isDay = !!d.current?.is_day;
  return {
    source: 'open-meteo',
    name,
    current: { temp: d.current?.temperature_2m, state: codeToState(d.current?.weather_code, d.current?.wind_speed_10m, isDay), isDay },
    days: (d.daily?.time || []).slice(1, count + 1).map((date, i) => ({
      date,
      state: codeToState(d.daily.weather_code[i + 1]),
      max: d.daily.temperature_2m_max[i + 1],
      min: d.daily.temperature_2m_min[i + 1],
      rain: d.daily.precipitation_probability_max?.[i + 1]
    }))
  };
}

export async function fromHomeAssistant(ha, page, name, count = 3) {
  const ids = [page.weather_entity, page.entities?.temperature, 'sun.sun'].filter(Boolean);
  const st = await ha.states(ids);
  const weather = st[page.weather_entity];
  if (!weather) throw new Error(`${page.weather_entity} nicht gefunden`);
  const station = Number(st[page.entities?.temperature]?.state);
  const isDay = st['sun.sun'] ? st['sun.sun'].state === 'above_horizon' : true;
  let state = weather.state;
  if (!isDay && state === 'sunny') state = 'clear-night';

  const fc = await ha.weatherWs(
    { type: 'call_service', domain: 'weather', service: 'get_forecasts', service_data: { type: 'daily' }, target: { entity_id: page.weather_entity }, return_response: true },
    new Set(), page.weather_entity
  ).catch(() => null);
  const list = fc?.response?.[page.weather_entity]?.forecast || [];
  // Datum in Ortszeit (Vorhersagen kommen oft als UTC, z. B. 23:00 am Vortag)
  const localDate = v => new Date(v).toLocaleDateString('sv-SE');
  const today = localDate(Date.now());
  const days = list
    .map(f => ({ date: localDate(f.datetime), state: f.condition, max: f.temperature, min: f.templow, rain: f.precipitation_probability }))
    .filter(f => f.date > today)
    .slice(0, count);

  return {
    source: 'homeassistant',
    name,
    current: { temp: Number.isFinite(station) ? station : weather.attributes?.temperature, state, isDay },
    days
  };
}
