/**
 * A year of tide heights (6-minute, feet above MLLW) for a NOAA station, from local midnight on 1 January:
 * NOAA's 6-minute predictions, or for subordinate stations (high/low only) the high/lows with cosine
 * interpolation. The format is the app's bundled `<tides>-tide-predictions-<year>.json`. Ported from the
 * app's Tools/fetch-route-sky-and-tides.py (`tides`), which it matches exactly.
 */
import fetch from 'node-fetch';

const NOAA = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';
const STEP_SECONDS = 360;

/** Epoch seconds of local midnight on 1 January in a zone. */
function localNewYear(year, timeZone) {
  const noonUtc = Date.UTC(year, 0, 1, 12) / 1000;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(noonUtc * 1000)).map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour), Number(parts.minute), Number(parts.second)) / 1000;
  const offset = asUtc - noonUtc;
  return Date.UTC(year, 0, 1) / 1000 - offset;
}

const gmt = (epochSeconds) => new Date(epochSeconds * 1000).toISOString();
const noaaDate = (epochSeconds) => {
  const iso = gmt(epochSeconds);
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}%20${iso.slice(11, 16)}`;
};
const parseNoaaTime = (text) => Date.parse(`${text.replace(' ', 'T')}:00Z`) / 1000;

async function noaa(station, interval, begin, end, fetchJson) {
  const url = `${NOAA}?product=predictions&application=FerryTempo&station=${station}` +
    `&begin_date=${noaaDate(begin)}&end_date=${noaaDate(end)}&datum=MLLW&time_zone=gmt` +
    `&interval=${interval}&units=english&format=json`;
  const data = await fetchJson(url);
  return data?.predictions ? data.predictions : null;
}

async function defaultFetchJson(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(120000)});
  if (!response.ok) return null;
  const data = await response.json();
  return data.error ? null : data;
}

/** Python's round(x, 3): halves to even on the decimal (as the app's files were written). */
function round3(value) {
  return Number(value.toFixed(3));
}

/**
 * A year of tides for a station.
 * @param {object} station - {id, label, timeZone}.
 * @param {number} year - Year.
 * @param {Function} fetchJson - (url) => parsed JSON or null (tests).
 * @return {Promise<object>} The app's tide-predictions file.
 */
export async function buildTideYear(station, year, fetchJson = defaultFetchJson) {
  const start = localNewYear(year, station.timeZone);
  const end = localNewYear(year + 1, station.timeZone) - STEP_SECONDS;
  const count = ((end - start) / STEP_SECONDS) + 1;
  let heights;
  let detail = null;
  const sixMinute = await noaa(station.id, 6, start, end, fetchJson);
  if (sixMinute) {
    heights = sixMinute.map((prediction) => round3(Number(prediction.v)));
    if (parseNoaaTime(sixMinute[0].t) !== start || heights.length !== count) {
      throw new Error(`NOAA ${station.id} ${year}: ${heights.length} heights from ${sixMinute[0].t}`);
    }
  } else {
    const day = 86400;
    const extremes = (await noaa(station.id, 'hilo', start - day, end + day, fetchJson) || [])
        .map((prediction) => [parseNoaaTime(prediction.t), Number(prediction.v)]);
    if (extremes.length < 2) throw new Error(`NOAA ${station.id} ${year}: no predictions`);
    heights = [];
    let index = 0;
    for (let n = 0; n < count; n++) {
      const moment = start + (n * STEP_SECONDS);
      while (extremes[index + 1][0] <= moment) index++;
      const [[t1, h1], [t2, h2]] = [extremes[index], extremes[index + 1]];
      const fraction = (moment - t1) / (t2 - t1);
      heights.push(round3(h1 + ((h2 - h1) * (1 - Math.cos(Math.PI * fraction)) / 2)));
    }
    detail = 'NOAA high/low predictions with cosine interpolation';
  }
  return {
    source: 'NOAA CO-OPS Data API',
    sourceURL: NOAA,
    ...(detail ? {sourceDetail: detail} : {}),
    station: {id: station.id, name: station.label, datum: 'MLLW', timeZone: 'GMT', units: 'feet'},
    year,
    start,
    end,
    intervalMinutes: 6,
    heights,
  };
}
