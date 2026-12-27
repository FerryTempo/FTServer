/**
 * The weather, air quality, sun and moon for each city, in the format of /api/v1/weather/:city.
 *
 * Each group of readings has its sources in order. A later source is only asked when the ones before it fail or
 * answer with something that can't be right; readings are never averaged. Nothing here is asked more often than every
 * 10 minutes (UPDATE_SECONDS), and each source waits longer when it updates more slowly.
 */
import cityLocations from '../../data/CityLocations.js';
import Logger from '../Logger.js';
import { getOpenWeatherData, processOpenWeatherData } from '../OpenWeather.js';
import { isEquinox, isSolstice } from '../Utils.js';
import { getMoonPhase, getSunAndMoonTimes } from '../environment/Sky.js';
import AirNow from './AirNow.js';
import { CONDITION } from './Conditions.js';
import Hrrr from './Hrrr.js';
import MetNorway from './MetNorway.js';
import SourceCache from './SourceCache.js';
import WeatherGov from './WeatherGov.js';

const logger = new Logger();

export const UPDATE_SECONDS = 10 * 60;
const HOUR = 3600;
// A sky without clouds only counts as a bluebird day when it isn't hazy.
const BLUEBIRD_VISIBILITY_MILES = 6;

// The range each value can have. Anything else means the source is broken.
const PLAUSIBLE = {
  temp: [-60, 130],
  snowfall: [0, 80],
  pressure: [27, 32],
  visibility: [0, 100],
  aqi: [0, 500],
  uvi: [0, 20],
};

// Part of the UV that gets through scattered, broken and overcast clouds, by the least cloud cover in percent.
// https://19january2021snapshot.epa.gov/sunsafety/calculating-uv-index-0_.html
const UV_THROUGH_CLOUDS = [[87, 0.31], [50, 0.73], [11, 0.89], [0, 1]];

function isPlausible(reading) {
  return Object.entries(PLAUSIBLE).every(([name, [low, high]]) => !(name in reading) ||
    (Number.isFinite(reading[name]) && reading[name] >= low && reading[name] <= high));
}

/** The local midnight that starts the day, in epoch seconds. */
export function getDayStart(now, timeZone) {
  const wallClock = (ts) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone, hourCycle: 'h23', year: 'numeric',
      month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'})
        .formatToParts(new Date(ts * 1000)).map(({type, value}) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) / 1000;
  };
  const midnight = Math.floor(wallClock(now) / (24 * HOUR)) * 24 * HOUR;
  // The offset at midnight can differ from the one now, on the day the clocks change.
  const guess = midnight - (wallClock(now) - now);
  return guess - (wallClock(guess) - midnight);
}

const roundTo = (value, decimals) => Number.isFinite(value) ? Number(value.toFixed(decimals)) : null;
const toText = (value) => Number.isFinite(value) ? value.toFixed(2) : null;

export default class CityWeather {
  /**
   * @param {object} sources - Replacements for the real sources (tests).
   * @param {object[]} cities - The cities, as in data/CityLocations.js.
   */
  constructor(sources = {}, cities = cityLocations) {
    this.cities = cities;
    this.weatherGov = sources.weatherGov ?? new WeatherGov();
    this.metNorway = sources.metNorway ?? new MetNorway();
    this.hrrr = sources.hrrr ?? new Hrrr(cities);
    this.airNow = sources.airNow ?? new AirNow(cities);
    this.fetchOpenWeather = sources.fetchOpenWeather ??
      (process.env.OPENWEATHER_KEY ? (city) => getOpenWeatherData(undefined, [city]) : null);
    this.openWeatherCache = new SourceCache(UPDATE_SECONDS - 30, HOUR);
    this.skyCache = new Map();
    this.lastWeather = new Map();
  }

  /** Everything OpenWeather has for a city, in the feed's format. The last resort, and optional. */
  async getOpenWeather(city, now) {
    if (!this.fetchOpenWeather) throw new Error('OPENWEATHER_KEY is not set');
    return this.openWeatherCache.get(city.cityName, async () => {
      const processed = processOpenWeatherData(await this.fetchOpenWeather(city))[city.cityName];
      if (!processed) throw new Error('OpenWeather did not answer');
      return {value: processed.weather};
    }, now);
  }

  /**
   * The first plausible reading.
   * @param {string} label - What is read, for the log.
   * @param {Array} candidates - [source name, async () => reading], in order.
   * @return {Promise<object>} {source, reading, failures}. Without any, source and reading are null.
   */
  async firstUsable(label, candidates) {
    const failures = [];
    for (const [source, read] of candidates) {
      try {
        const reading = await read();
        if (isPlausible(reading)) return {source, reading, failures};
        failures.push(`${source}: implausible ${JSON.stringify(reading)}`);
      } catch (error) {
        failures.push(`${source}: ${error.message}`);
      }
      logger.warn(`Weather: no ${label} from ${failures[failures.length - 1]}`);
    }
    return {source: null, reading: null, failures};
  }

  /** The day's sun and moon times, calculated once a day. The moon's phase moves on through the day. */
  getAstronomical(city, now) {
    const dayStart = getDayStart(now, city.timeZone);
    if (this.skyCache.get(city.cityName)?.dayStart !== dayStart) {
      this.skyCache.set(city.cityName, {dayStart, ...getSunAndMoonTimes(dayStart, city.latitude, city.longitude)});
    }
    const {sunrise, sunset, moonrise, moonset} = this.skyCache.get(city.cityName);
    return {
      sunrise, sunset, moonrise, moonset,
      moon_phase: roundTo(getMoonPhase(now), 2),
      solstice: isSolstice(now, city.timeZone),
      equinox: isEquinox(now, city.timeZone),
    };
  }

  async updateCity(city, now) {
    const astronomical = this.getAstronomical(city, now);
    const label = (reading) => `${reading} for ${city.cityName}`;
    const [conditions, pressure, visibility, aqi] = await Promise.all([
      this.firstUsable(label('conditions'), [
        ['weather.gov', () => this.weatherGov.getConditions(city, now)],
        ['MET Norway', () => this.metNorway.getConditions(city, now)],
        ['OpenWeather', async () => {
          const {temp, feels_like, humidity, wind_speed, condition, forecast} = await this.getOpenWeather(city, now);
          return {temp, feels_like, humidity, wind_speed, condition,
            snowfall: Number(forecast.precipitation), snowIn24: forecast.snowIn24};
        }],
      ]),
      this.firstUsable(label('pressure'), [
        [`weather.gov ${city.station}`, () => this.weatherGov.getPressure(city, now)],
        ['MET Norway', () => this.metNorway.getPressure(city, now)],
        ['OpenWeather', async () => {
          const weather = await this.getOpenWeather(city, now);
          return {pressure: Number(weather.pressure ?? NaN), pressureTrend: weather.forecast.pressureTrend};
        }],
      ]),
      // Nothing after HRRR: the others stop at 10 miles or less, which would look like fog on a 50 mile dial.
      this.firstUsable(label('visibility'), [
        ['HRRR', async () => ({visibility: await this.hrrr.getVisibility(city, now)})],
      ]),
      this.firstUsable(label('air quality'), [
        ['AirNow', async () => ({aqi: await this.airNow.getAqi(city, now)})],
        ['OpenWeather', async () => ({aqi: (await this.getOpenWeather(city, now)).aqi})],
      ]),
    ]);
    const isNight = now < astronomical.sunrise || now > astronomical.sunset;
    const uvi = await this.firstUsable(label('UV'), isNight ? [['night', async () => ({uvi: 0})]] : [
      ['MET Norway', async () => {
        const cloudCover = conditions.reading?.cloudCover ?? 0;
        const [, transmitted] = UV_THROUGH_CLOUDS.find(([least]) => cloudCover >= least);
        return {uvi: await this.metNorway.getClearSkyUvi(city, now) * transmitted};
      }],
      ['OpenWeather', async () => ({uvi: (await this.getOpenWeather(city, now)).uvi})],
    ]);

    // Without conditions from anywhere, the last ones stay. The timestamp shows how old they are.
    if (conditions.reading) this.lastWeather.set(city.cityName, {timestamp: now, reading: conditions.reading});
    const {timestamp, reading} = this.lastWeather.get(city.cityName) ?? {timestamp: 0, reading: {}};
    const miles = visibility.reading?.visibility;
    const groups = {conditions, pressure, visibility, aqi, uvi};
    return {
      weather: {
        timestamp,
        astronomical,
        weather: {
          temp: roundTo(reading.temp, 2),
          feels_like: roundTo(reading.feels_like, 2),
          humidity: roundTo(reading.humidity, 0),
          pressure: toText(pressure.reading?.pressure),
          uvi: roundTo(uvi.reading?.uvi, 2),
          visibility: toText(miles),
          wind_speed: roundTo(reading.wind_speed, 2),
          condition: reading.condition ?? null,
          bluebird: reading.condition === CONDITION.CLEAR && miles > BLUEBIRD_VISIBILITY_MILES,
          forecast: {
            snowIn24: reading.snowIn24 ?? false,
            // Bluebird's precipitation dial shows snow: inches of new snow in the next 24 hours. Rain counts as 0.
            precipitation: toText(reading.snowfall),
            pressureTrend: pressure.reading?.pressureTrend ?? 0,
          },
          aqi: aqi.reading?.aqi ?? null,
        },
      },
      sources: Object.fromEntries(Object.entries(groups)
          .map(([name, {source, failures}]) => [name, failures.length ? {source, failures} : {source}])),
    };
  }

  /**
   * Bring every city up to date.
   * @param {number} now - Epoch seconds.
   * @return {Promise<object>} {weatherData, sources}, both by city name. `sources` says where each reading came from.
   */
  async update(now = Math.floor(Date.now() / 1000)) {
    const weatherData = {};
    const sources = {};
    await Promise.all(this.cities.map(async (city) => {
      const updated = await this.updateCity(city, now);
      weatherData[city.cityName] = updated.weather;
      sources[city.cityName] = updated.sources;
    }));
    return {weatherData, sources};
  }
}
