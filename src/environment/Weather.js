/**
 * A terminal's temperature for the app (the current hour's forecast) with the day's high and low, from the
 * US National Weather Service (US terminals only). Each terminal is fetched at most every 10 minutes and
 * shared by every request. Ported from the app's former NWSRouteWeatherClient.
 */
import fetch from 'node-fetch';

const CACHE_SECONDS = 10 * 60;
const HEADERS = {'Accept': 'application/geo+json', 'User-Agent': 'FerryTempo (https://ferrytempo.com)'};
const cache = new Map();
const inFlight = new Map();

async function getJson(url) {
  const response = await fetch(url, {headers: HEADERS, signal: AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error(`NWS ${response.status} for ${url}`);
  return response.json();
}

const fahrenheit = (value, unit) => /degc/i.test(unit || '') || /^c$/i.test(unit || '') ?
  Math.round((value * 9 / 5) + 32) : Math.round(value);

/** An ISO 8601 duration ("PT1H", "P1DT6H") in seconds. */
function durationSeconds(text) {
  const match = /^P(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(text || '');
  if (!match) return 0;
  return [86400, 3600, 60, 1].reduce((sum, multiplier, index) => sum + ((Number(match[index + 1]) || 0) * multiplier), 0);
}

/** The grid value whose interval covers `now` (marine points have grids but no hourly forecast). */
function currentMeasurement(layer, now) {
  for (const entry of layer?.values || []) {
    if (entry.value === null || entry.value === undefined) continue;
    const [startText, durationText] = String(entry.validTime).split('/');
    const start = Date.parse(startText) / 1000;
    const duration = durationSeconds(durationText);
    if (duration > 0 && now >= start && now < start + duration) return {value: entry.value, start};
  }
  return null;
}

function firstMeasurement(layer) {
  const entry = (layer?.values || []).find((candidate) => candidate.value !== null && candidate.value !== undefined);
  return entry ? fahrenheit(entry.value, layer.uom) : null;
}

/**
 * Fetch a place's temperature from NWS.
 * @param {number} latitude - Latitude.
 * @param {number} longitude - Longitude.
 * @param {Function} getJsonFn - (url) => JSON (tests).
 * @param {number} now - Epoch seconds.
 * @return {Promise<object>} {temperatureFahrenheit, highFahrenheit, lowFahrenheit, observedAt}.
 */
export async function fetchTemperature(latitude, longitude, getJsonFn = getJson, now = Date.now() / 1000) {
  const points = await getJsonFn(`https://api.weather.gov/points/${latitude.toFixed(4)},${longitude.toFixed(4)}`);
  const [hourly, grid] = await Promise.all([
    getJsonFn(points.properties.forecastHourly).catch(() => null),
    getJsonFn(points.properties.forecastGridData).catch(() => null),
  ]);
  let temperature;
  let observedAt;
  const period = hourly?.properties?.periods?.[0];
  const gridNow = currentMeasurement(grid?.properties?.temperature, now);
  if (period) {
    temperature = fahrenheit(period.temperature, period.temperatureUnit);
    observedAt = period.startTime ? Date.parse(period.startTime) / 1000 : now;
  } else if (gridNow) {
    temperature = fahrenheit(gridNow.value, grid.properties.temperature.uom);
    observedAt = gridNow.start;
  } else {
    throw new Error('NWS has no forecast here');
  }
  return {
    temperatureFahrenheit: temperature,
    highFahrenheit: firstMeasurement(grid?.properties?.maxTemperature),
    lowFahrenheit: firstMeasurement(grid?.properties?.minTemperature),
    observedAt: Math.floor(observedAt),
  };
}

/** A terminal's temperature, cached for 10 minutes per place. */
export async function getTemperature(latitude, longitude, now = Date.now() / 1000) {
  const key = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
  const cached = cache.get(key);
  if (cached && now - cached.fetchedAt < CACHE_SECONDS) return cached.reading;
  if (inFlight.has(key)) return inFlight.get(key);
  const promise = fetchTemperature(latitude, longitude)
      .then((reading) => {
        cache.set(key, {reading, fetchedAt: now});
        return reading;
      })
      .finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}
