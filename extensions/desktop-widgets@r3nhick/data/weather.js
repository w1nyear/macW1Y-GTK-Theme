// SPDX-License-Identifier: GPL-3.0-or-later
// Weather from open-meteo.com (no account needed).
import {shared, poll, fetchJson} from '../lib/source.js';
import {tr} from '../lib/i18n.js';

const KIND = c => c === 0 || c === 1 ? 'clear' : c === 2 ? 'partly' : c === 3 ? 'cloudy' : c === 45 || c === 48 ? 'fog' : c >= 51 && c <= 55 ? 'drizzle' : c === 56 || c === 57 || c === 66 || c === 67 ? 'sleet'
    : c === 65 || c === 82 ? 'heavy' : c >= 61 && c <= 81 && c < 71 || c === 80 || c === 81 ? 'rain' : c >= 71 && c <= 77 || c === 85 || c === 86 ? 'snow' : c >= 95 ? 'thunder' : 'cloudy';
const NAME = {
    clear: night => night ? tr('Clear', 'Ясно', 'Ясно') : tr('Sunny', 'Солнечно', 'Сонячно'), mostly: night => night ? tr('Mostly Clear', 'В основном ясно', 'Переважно ясно') : tr('Mostly Sunny', 'В основном солнечно', 'Переважно сонячно'),
    partly: () => tr('Partly Cloudy', 'Переменная облачность', 'Мінлива хмарність'), cloudy: () => tr('Cloudy', 'Облачно', 'Хмарно'), fog: () => tr('Fog', 'Туман', 'Туман'),
    drizzle: () => tr('Drizzle', 'Морось', 'Мряка'), rain: () => tr('Rain', 'Дождь', 'Дощ'), heavy: () => tr('Heavy Rain', 'Сильный дождь', 'Сильний дощ'), sleet: () => tr('Sleet', 'Дождь со снегом', 'Дощ зі снігом'),
    snow: () => tr('Snow', 'Снег', 'Сніг'), thunder: () => tr('Thunderstorms', 'Гроза', 'Гроза'),
};
export const condition = (code, night) => NAME[code === 1 ? 'mostly' : KIND(code)](night);
export const kindOf = KIND;

const URL = p => `https://api.open-meteo.com/v1/forecast?latitude=${p.lat.toFixed(2)}&longitude=${p.lon.toFixed(2)}&timezone=auto&timeformat=unixtime&forecast_days=11` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,is_day,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure,precipitation' +
    '&hourly=temperature_2m,weather_code,is_day,precipitation_probability,visibility,uv_index' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,precipitation_sum,uv_index_max';

// temperatures in Celsius, speeds in km/h, times in ms
export function forecast(place) {
    if (!place) return null;
    return shared(`weather:${place.lat.toFixed(2)},${place.lon.toFixed(2)}`, s => {
        let fails = 0;
        const get = async () => {
            try {
                const d = await fetchJson(URL(place)), c = d.current, h = d.hourly, y = d.daily;
                fails = 0;
                s.set({
                    tz: d.timezone, off: d.utc_offset_seconds, at: Date.now(),
                    now: {t: c.temperature_2m, feels: c.apparent_temperature, hum: c.relative_humidity_2m, night: !c.is_day, code: c.weather_code, kind: KIND(c.weather_code), wind: c.wind_speed_10m, dir: c.wind_direction_10m, gust: c.wind_gusts_10m, press: c.surface_pressure, rain: c.precipitation},
                    hours: h.time.map((t, i) => ({at: t * 1000, t: h.temperature_2m[i], kind: KIND(h.weather_code[i]), night: !h.is_day[i], pop: h.precipitation_probability[i] ?? 0, vis: h.visibility[i], uv: h.uv_index[i]})),
                    days: y.time.map((t, i) => ({at: t * 1000, kind: KIND(y.weather_code[i]), hi: y.temperature_2m_max[i], lo: y.temperature_2m_min[i], rise: y.sunrise[i] * 1000, set: y.sunset[i] * 1000, pop: y.precipitation_probability_max[i] ?? 0, sum: y.precipitation_sum[i] ?? 0, uv: y.uv_index_max[i]})),
                });
            } catch (e) { fails++; console.debug(`[widgets] weather: ${e}`); if (!s.value) s.set({failed: true}); }
        };
        return poll(900, get);
    });
}

// an example for the gallery
export function example() {
    const hour = 3600000, h0 = Math.floor(Date.now() / hour) * hour, day = new Date().setHours(0, 0, 0, 0);
    const k = ['partly', 'clear', 'clear', 'partly', 'cloudy', 'rain', 'cloudy', 'partly', 'clear', 'clear', 'partly'];
    return {
        off: -new Date().getTimezoneOffset() * 60, at: Date.now(),
        now: {t: 24, feels: 25, hum: 54, night: false, code: 2, kind: 'partly', wind: 11, dir: 250, gust: 19, press: 1016, rain: 0},
        hours: Array.from({length: 48}, (_x, i) => ({at: h0 + i * hour, t: 24 + 4 * Math.sin(i / 3.6), kind: k[(i >> 1) % 11], night: false, pop: k[(i >> 1) % 11] === 'rain' ? 60 : 0, vis: 16000, uv: 4})),
        days: k.map((q, i) => ({at: day + i * 24 * hour, kind: q, hi: 26 + (i * 5) % 4, lo: 14 + (i * 3) % 5, rise: day + i * 24 * hour + 6.2 * hour, set: day + i * 24 * hour + 19.8 * hour, pop: q === 'rain' ? 70 : 0, sum: q === 'rain' ? 4 : 0, uv: 6})),
    };
}
