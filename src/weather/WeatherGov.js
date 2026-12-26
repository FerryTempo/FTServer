/**
 * The US National Weather Service (api.weather.gov): free, for any use, no key. The forecast grid covers the city
 * itself. It has no pressure, so that comes from the nearest airport's hourly report.
 */
import { request } from './Http.js';
import SourceCache from './SourceCache.js';
import { CONDITION, INHG_PER_HPA, MM_PER_INCH, celsiusToFahrenheit, cloudCondition } from './Conditions.js';

const HOUR = 3600;
const KM_PER_MILE = 1.609344;
const MAX_OBSERVATION_AGE = 2.5 * HOUR;
const TREND_PERIOD = 3 * HOUR;
// Forecasters reissue the grid several times a day. One this old means weather.gov has stopped updating.
const MAX_GRID_AGE = 24 * HOUR;

// Only weather the forecaster expects, not what merely might happen.
const UNLIKELY = new Set(['slight_chance', 'chance', 'isolated']);
const WEATHER_CONDITIONS = [
  [/thunder/, CONDITION.THUNDERSTORM],
  [/snow|sleet|ice_pellets/, CONDITION.SNOW],
  [/rain/, CONDITION.RAIN],
  [/drizzle/, CONDITION.DRIZZLE],
  [/fog/, CONDITION.FOG],
  [/smoke/, CONDITION.SMOKE],
];

/** [start, end) in epoch seconds of an ISO 8601 interval such as "2026-12-26T00:00:00+00:00/PT6H". */
function parseInterval(validTime) {
  const [startText, duration] = validTime.split('/');
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(duration);
  const start = Date.parse(startText) / 1000;
  if (!match || !Number.isFinite(start)) throw new Error(`Unreadable interval ${validTime}`);
  const [days, hours, minutes] = match.slice(1).map((part) => Number(part ?? 0));
  return [start, start + (days * 24 * HOUR) + (hours * HOUR) + (minutes * 60)];
}

/** The layer's value now, or null. */
function valueAt(layer, now) {
  const entry = (layer?.values ?? []).find(({validTime}) => {
    const [start, end] = parseInterval(validTime);
    return now >= start && now < end;
  });
  return entry?.value ?? null;
}

/** An amount over the next 24 hours, or null when the forecast doesn't cover them. */
function next24Hours(layer, now) {
  const end = now + (24 * HOUR);
  let covered = 0;
  let total = 0;
  for (const {validTime, value} of layer?.values ?? []) {
    const [from, to] = parseInterval(validTime);
    const overlap = Math.min(to, end) - Math.max(from, now);
    if (overlap <= 0 || value === null) continue;
    covered += overlap;
    total += value * overlap / (to - from);
  }
  return covered >= 23 * HOUR ? total : null;
}

function currentCondition(grid, now) {
  const expected = (valueAt(grid.weather, now) ?? [])
      .filter(({weather, coverage}) => weather && !UNLIKELY.has(coverage))
      .map(({weather}) => weather);
  const match = WEATHER_CONDITIONS.find(([pattern]) => expected.some((weather) => pattern.test(weather)));
  return match ? match[1] : cloudCondition(valueAt(grid.skyCover, now));
}

export default class WeatherGov {
  /** @param {Function} fetchJson - async (url) => JSON (tests). */
  constructor(fetchJson = async (url) => (await request(url, {Accept: 'application/geo+json'})).json()) {
    this.fetchJson = fetchJson;
    this.gridUrls = new SourceCache(24 * HOUR, 7 * 24 * HOUR);
    this.grids = new SourceCache(HOUR / 2, 3 * HOUR);
    this.observations = new SourceCache(10 * 60 - 30, HOUR);
  }

  async getConditions(city, now) {
    const gridUrl = await this.gridUrls.get(city.cityName, async () => {
      const points = await this.fetchJson(`https://api.weather.gov/points/${city.latitude.toFixed(4)},` +
        city.longitude.toFixed(4));
      return {value: points.properties.forecastGridData};
    }, now);
    const grid = await this.grids.get(gridUrl, async () => ({value: (await this.fetchJson(gridUrl)).properties}), now);
    if (!(now - (Date.parse(grid.updateTime) / 1000) < MAX_GRID_AGE)) {
      throw new Error(`weather.gov forecast is from ${grid.updateTime}`);
    }

    const cloudCover = valueAt(grid.skyCover, now);
    const temperature = valueAt(grid.temperature, now);
    const precipitation = next24Hours(grid.quantitativePrecipitation, now);
    const snowfall = next24Hours(grid.snowfallAmount, now);
    if ([cloudCover, temperature, precipitation, snowfall].includes(null)) {
      throw new Error('weather.gov forecast is incomplete');
    }
    const feelsLike = valueAt(grid.apparentTemperature, now);
    const windSpeed = valueAt(grid.windSpeed, now);
    return {
      temp: celsiusToFahrenheit(temperature),
      feels_like: feelsLike === null ? null : celsiusToFahrenheit(feelsLike),
      humidity: valueAt(grid.relativeHumidity, now),
      wind_speed: windSpeed === null ? null : windSpeed / KM_PER_MILE,
      condition: currentCondition(grid, now),
      cloudCover,
      precipitation: precipitation / MM_PER_INCH,
      snowIn24: snowfall > 0,
    };
  }

  /** The airport's pressure, and whether it rose (1) or fell (-1) over the past 3 hours. */
  async getPressure(city, now) {
    const reports = await this.observations.get(city.station, async () => {
      const start = new Date((now - (6 * HOUR)) * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
      const url = `https://api.weather.gov/stations/${city.station}/observations?start=${start}`;
      return {value: (await this.fetchJson(url)).features};
    }, now);
    const readings = reports
        .map(({properties}) => ({
          at: Date.parse(properties.timestamp) / 1000,
          pressure: properties.barometricPressure?.value,
        }))
        .filter(({at, pressure}) => Number.isFinite(at) && Number.isFinite(pressure))
        .sort((a, b) => b.at - a.at);
    const latest = readings[0];
    if (!latest || now - latest.at > MAX_OBSERVATION_AGE) {
      throw new Error(`No recent pressure from ${city.station}`);
    }
    const distance = ({at}) => Math.abs(latest.at - TREND_PERIOD - at);
    const earlier = readings.slice(1).sort((a, b) => distance(a) - distance(b))[0];
    if (!earlier || distance(earlier) > HOUR) {
      throw new Error(`No pressure from 3 hours earlier at ${city.station}`);
    }
    return {
      pressure: latest.pressure / 100 * INHG_PER_HPA,
      pressureTrend: Math.sign(latest.pressure - earlier.pressure),
    };
  }
}
