/**
 * A year of sunrise, sunset, moonrise, moonset and moon phase for a place, computed (Meeus' low-precision
 * sun and moon, rise/set at the USNO altitudes). Checked against USNO's Seattle 2026 tables: sun within a
 * minute, moon within 3. The format is the app's bundled `<sky>-celestial-events-<year>.json`. Ported from
 * the app's Tools/fetch-route-sky-and-tides.py (`celestial-computed`), which it matches exactly.
 */
const D2R = Math.PI / 180;
const mod = (value, by) => ((value % by) + by) % by;

function julianDay(ts) {
  return (ts / 86400) + 2440587.5;
}

/** Apparent (RA, Dec) of sun and moon in degrees, the moon's parallax, the elongation, and T. */
function sunMoon(ts) {
  const t = (julianDay(ts) - 2451545.0) / 36525.0;
  const l0 = mod(280.46646 + (36000.76983 * t), 360);
  const m = mod(357.52911 + (35999.05029 * t), 360);
  const c = ((1.914602 - (0.004817 * t)) * Math.sin(m * D2R)) + (0.019993 * Math.sin(2 * m * D2R)) +
    (0.000289 * Math.sin(3 * m * D2R));
  const omega = 125.04 - (1934.136 * t);
  const sunLon = l0 + c - 0.00569 - (0.00478 * Math.sin(omega * D2R));
  const eps = 23.439291 - (0.0130042 * t) + (0.00256 * Math.cos(omega * D2R));
  const s = (a, b) => Math.sin((a + (b * t)) * D2R);
  const k = (a, b) => Math.cos((a + (b * t)) * D2R);
  const moonLon = 218.32 + (481267.881 * t) + (6.29 * s(134.9, 477198.85)) - (1.27 * s(259.2, -413335.38)) +
    (0.66 * s(235.7, 890534.23)) + (0.21 * s(269.9, 954397.70)) - (0.19 * s(357.5, 35999.05)) -
    (0.11 * s(186.6, 966404.05));
  const moonLat = (5.13 * s(93.3, 483202.03)) + (0.28 * s(228.2, 960400.87)) - (0.28 * s(318.3, 6003.18)) -
    (0.17 * s(217.6, -407332.20));
  const parallax = 0.9508 + (0.0518 * k(134.9, 477198.85)) + (0.0095 * k(259.2, -413335.38)) +
    (0.0078 * k(235.7, 890534.23)) + (0.0028 * k(269.9, 954397.70));
  const equatorial = (lon, lat) => {
    const [lo, la, e] = [lon * D2R, lat * D2R, eps * D2R];
    const ra = Math.atan2((Math.sin(lo) * Math.cos(e)) - (Math.tan(la) * Math.sin(e)), Math.cos(lo));
    const dec = Math.asin((Math.sin(la) * Math.cos(e)) + (Math.cos(la) * Math.sin(e) * Math.sin(lo)));
    return [mod(ra / D2R, 360), dec / D2R];
  };
  return {sun: equatorial(sunLon, 0), moon: equatorial(moonLon, moonLat), parallax,
    elongation: mod(moonLon - sunLon, 360), t};
}

function altitude(ts, [ra, dec], lat, lon) {
  const gmst = mod(280.46061837 + (360.98564736629 * (julianDay(ts) - 2451545.0)), 360);
  const hourAngle = (gmst + lon - ra) * D2R;
  return Math.asin((Math.sin(lat * D2R) * Math.sin(dec * D2R)) +
    (Math.cos(lat * D2R) * Math.cos(dec * D2R) * Math.cos(hourAngle))) / D2R;
}

/** Altitude above the body's rise/set altitude (sun -0.8333°, moon 0.7275 × parallax - 0.5667°). */
function height(ts, body, lat, lon) {
  const {sun, moon, parallax} = sunMoon(ts);
  return body === 'sun' ?
    altitude(ts, sun, lat, lon) + 0.8333 :
    altitude(ts, moon, lat, lon) - ((0.7275 * parallax) - 0.5667);
}

/** [rise, set] within [start, start + 1 day), to the minute, or null. */
function crossings(start, body, lat, lon) {
  let rise = null;
  let set = null;
  const step = 600;
  let previous = height(start, body, lat, lon);
  for (let index = 1; index < 145; index++) {
    const ts = start + (index * step);
    const current = height(ts, body, lat, lon);
    if ((previous < 0) !== (current < 0)) {
      let lo = ts - step;
      let hi = ts;
      for (let iteration = 0; iteration < 30; iteration++) {
        const mid = (lo + hi) / 2;
        if ((height(mid, body, lat, lon) < 0) === (previous < 0)) lo = mid; else hi = mid;
      }
      // Python's round(): halves to even.
      const minutes = (lo + hi) / 2 / 60;
      const rounded = Math.abs(minutes - Math.trunc(minutes)) === 0.5 ?
        (Math.trunc(minutes) % 2 === 0 ? Math.trunc(minutes) : Math.trunc(minutes) + Math.sign(minutes)) :
        Math.round(minutes);
      const when = rounded * 60;
      if (previous < 0 && rise === null) rise = when;
      else if (previous >= 0 && set === null) set = when;
    }
    previous = current;
  }
  return [rise, set];
}

/**
 * A day's sun and moon times in epoch seconds. A time is null on a day without it, which happens to the moon.
 * @param {number} dayStart - Local midnight in epoch seconds.
 * @param {number} latitude - Latitude.
 * @param {number} longitude - Longitude.
 * @return {object} {sunrise, sunset, moonrise, moonset}.
 */
export function getSunAndMoonTimes(dayStart, latitude, longitude) {
  const [sunrise, sunset] = crossings(dayStart, 'sun', latitude, longitude);
  const [moonrise, moonset] = crossings(dayStart, 'moon', latitude, longitude);
  return {sunrise, sunset, moonrise, moonset};
}

/** The moon's phase from 0 (new) through 0.5 (full) to 1 (new again). */
export function getMoonPhase(ts) {
  return sunMoon(ts).elongation / 360;
}

function pyRound(value) {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction === 0.5) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}

function illumination(ts) {
  const {t} = sunMoon(ts);
  const d = mod(297.8501921 + (445267.1114034 * t), 360);
  const m = mod(357.5291092 + (35999.0502909 * t), 360);
  const mp = mod(134.9633964 + (477198.8675055 * t), 360);
  const i = 180 - d - (6.289 * Math.sin(mp * D2R)) + (2.100 * Math.sin(m * D2R)) -
    (1.274 * Math.sin(((2 * d) - mp) * D2R)) - (0.658 * Math.sin(2 * d * D2R)) - (0.214 * Math.sin(2 * mp * D2R)) -
    (0.110 * Math.sin(d * D2R));
  return pyRound((1 + Math.cos(i * D2R)) / 2 * 100);
}

/** USNO's phase name, by illumination at local noon: 0% New, 100% Full, 50% quarters. */
function phaseName(dayStart) {
  const noon = dayStart + 43200;
  const percent = illumination(noon);
  const waxing = sunMoon(noon).elongation < 180;
  if (percent === 0) return 'New Moon';
  if (percent === 100) return 'Full Moon';
  if (percent === 50) return waxing ? 'First Quarter' : 'Third Quarter';
  return `${waxing ? 'Waxing' : 'Waning'} ${percent < 50 ? 'Crescent' : 'Gibbous'}`;
}

/**
 * A year's sky for a place.
 * @param {object} place - {label, latitude, longitude, timeZone, standardUTCOffsetHours}.
 * @param {number} year - Year.
 * @return {object} The app's celestial-events file.
 */
export function computeSkyYear(place, year) {
  const days = [];
  // Days run from local standard-time midnight (as USNO answers in the standard offset).
  for (let date = new Date(Date.UTC(year, 0, 1)); date.getUTCFullYear() === year;
    date.setUTCDate(date.getUTCDate() + 1)) {
    const start = (date.getTime() / 1000) - (place.standardUTCOffsetHours * 3600);
    const [sunrise, sunset] = crossings(start, 'sun', place.latitude, place.longitude);
    const [moonrise, moonset] = crossings(start, 'moon', place.latitude, place.longitude);
    days.push({
      date: date.toISOString().slice(0, 10),
      sunrise, sunset, moonrise, moonset,
      moonPhase: phaseName(start),
      moonIllumination: `${illumination(start + 43200)}%`,
    });
  }
  return {
    source: 'Computed (Meeus low-precision sun and moon), checked against USNO',
    sourceURL: 'https://aa.usno.navy.mil/data/api',
    location: {
      name: place.label,
      latitude: place.latitude,
      longitude: place.longitude,
      timeZone: place.timeZone,
      standardUTCOffsetHours: place.standardUTCOffsetHours,
    },
    year,
    days,
  };
}
