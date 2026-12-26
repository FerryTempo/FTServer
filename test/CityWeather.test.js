import CityWeather, { getDayStart } from '../src/weather/CityWeather.js';
import cities from '../data/CityLocations.js';
import { getMoonPhase, getSunAndMoonTimes } from '../src/environment/Sky.js';

const NOON = Date.UTC(2026, 11, 26, 19) / 1000;
const NIGHT = Date.UTC(2026, 11, 26, 5) / 1000;
const ketchum = cities.find(({cityName}) => cityName === 'ketchum');

const conditions = (temp, overrides = {}) => ({temp, feels_like: temp, humidity: 80, wind_speed: 2, condition: 1,
  cloudCover: 0, precipitation: 0.25, snowIn24: true, ...overrides});
const down = async () => {
  throw new Error('down');
};

function openWeatherCity(city) {
  return [{
    cityName: city.cityName, timezone: city.timeZone,
    current: {dt: NOON, temp: 11, feels_like: 5, humidity: 86, pressure: 1024, uvi: 0.7, visibility: 10000,
      wind_speed: 3, weather: [{id: 801}]},
    daily: [{sunrise: 1, sunset: 2, moonrise: 3, moonset: 4, moon_phase: 0.5}],
    hourly: Array.from({length: 48}, () => ({pressure: 1020, weather: [{id: 800}]})),
    airQuality: {list: [{components: {pm2_5: 9}}]},
  }];
}

function makeWeather(overrides = {}) {
  const calls = [];
  const track = (name, answer) => async (...args) => {
    calls.push(name);
    return (overrides[name] ?? answer)(...args);
  };
  const weather = new CityWeather({
    weatherGov: {
      getConditions: track('gov', async () => conditions(17)),
      getPressure: track('govPressure', async () => ({pressure: 30.15, pressureTrend: 1})),
    },
    metNorway: {
      getConditions: track('met', async () => conditions(8)),
      getPressure: track('metPressure', async () => ({pressure: 30.27, pressureTrend: -1})),
      getClearSkyUvi: track('metUvi', async () => 1.5),
    },
    hrrr: {getVisibility: track('hrrr', async () => 21.7)},
    airNow: {getAqi: track('airNow', async () => 48)},
    fetchOpenWeather: track('openWeather', async (city) => openWeatherCity(city)),
  }, [ketchum]);
  return {weather, calls};
}

const read = async (overrides, now = NOON) => {
  const {weatherData, sources} = await makeWeather(overrides).weather.update(now);
  return {...weatherData.ketchum, sources: sources.ketchum};
};

describe('CityWeather', () => {
  test('keeps the format that clients read', async () => {
    expect(await read()).toMatchObject({
      timestamp: NOON,
      astronomical: {solstice: false, equinox: false},
      weather: {
        temp: 17, feels_like: 17, humidity: 80, pressure: '30.15', uvi: 1.5, visibility: '21.70', wind_speed: 2,
        condition: 1, bluebird: true, aqi: 48,
        forecast: {snowIn24: true, precipitation: '0.25', pressureTrend: 1},
      },
    });
  });

  test('asks only the first source while it works', async () => {
    const {weather, calls} = makeWeather();
    await weather.update(NOON);
    expect(calls.sort()).toEqual(['airNow', 'gov', 'govPressure', 'hrrr', 'metUvi']);
  });

  test('needs no UV source at night', async () => {
    const {weather, calls} = makeWeather();
    expect((await weather.update(NIGHT)).weatherData.ketchum.weather.uvi).toBe(0);
    expect(calls).not.toContain('metUvi');
  });

  test('falls back to MET Norway, then to OpenWeather', async () => {
    const second = await read({gov: down, govPressure: down});
    expect(second.weather).toMatchObject({temp: 8, pressure: '30.27', forecast: {pressureTrend: -1}});
    expect(second.sources.conditions).toEqual({source: 'MET Norway', failures: ['weather.gov: down']});

    const third = await read({gov: down, govPressure: down, met: down, metPressure: down, metUvi: down, airNow: down});
    expect(third.weather).toMatchObject({temp: 11, pressure: '30.24', condition: 2, uvi: 0.7, aqi: 50,
      forecast: {snowIn24: false, precipitation: '0.00', pressureTrend: 0}});
    expect(third.sources.aqi.source).toBe('OpenWeather');
  });

  test('falls back when an answer cannot be right', async () => {
    expect((await read({gov: async () => conditions(1700)})).weather.temp).toBe(8);
    expect((await read({gov: async () => conditions(NaN)})).weather.temp).toBe(8);
    expect((await read({govPressure: async () => ({pressure: 0, pressureTrend: 0})})).weather.pressure).toBe('30.27');
  });

  test('does not show a capped visibility when HRRR is down', async () => {
    const {weather} = await read({hrrr: down});
    expect(weather.visibility).toBeNull();
    expect(weather.bluebird).toBe(false);
  });

  test('lowers the UV under clouds', async () => {
    const uvi = async (cloudCover) =>
      (await read({gov: async () => conditions(17, {cloudCover}), metUvi: async () => 10})).weather.uvi;
    expect(await uvi(0)).toBe(10);
    expect(await uvi(30)).toBe(8.9);
    expect(await uvi(60)).toBe(7.3);
    expect(await uvi(100)).toBe(3.1);
  });

  test('keeps the last conditions and their timestamp when every source is down', async () => {
    let answer = async () => conditions(17);
    const {weather} = makeWeather({gov: () => answer(), met: down, openWeather: down});
    await weather.update(NOON);
    answer = down;
    const {weatherData, sources} = await weather.update(NOON + 600);
    expect(weatherData.ketchum).toMatchObject({timestamp: NOON, weather: {temp: 17}});
    expect(sources.ketchum.conditions.failures).toHaveLength(3);
  });

  test('still has the sun and moon when nothing answers from the start', async () => {
    const everything = Object.fromEntries(['gov', 'govPressure', 'met', 'metPressure', 'metUvi', 'hrrr', 'airNow',
      'openWeather'].map((name) => [name, down]));
    const {astronomical, timestamp, weather} = await read(everything);
    expect(astronomical.sunrise).toBeGreaterThan(0);
    expect(timestamp).toBe(0);
    expect(weather).toMatchObject({temp: null, pressure: null, visibility: null, uvi: null, condition: null, aqi: null,
      forecast: {precipitation: null}});
  });
});

describe('sun and moon', () => {
  test('match OpenWeather for Ketchum on December 25, 2026 within 2 minutes', () => {
    const times = getSunAndMoonTimes(getDayStart(NIGHT, ketchum.timeZone), ketchum.latitude, ketchum.longitude);
    const openWeather = {sunrise: 1798211378, sunset: 1798243523, moonrise: 1798251420, moonset: 1798217580};
    for (const [name, expected] of Object.entries(openWeather)) {
      expect(Math.abs(times[name] - expected)).toBeLessThanOrEqual(120);
    }
  });

  // New and full moon from the US Naval Observatory.
  test('the phase is 0 at new moon and 0.5 at full moon', () => {
    const fromNew = getMoonPhase(Date.UTC(2024, 3, 8, 18, 21) / 1000);
    expect(Math.min(fromNew, 1 - fromNew)).toBeLessThan(0.005);
    expect(getMoonPhase(Date.UTC(2024, 3, 23, 23, 49) / 1000)).toBeCloseTo(0.5, 2);
  });

  test('the day starts at local midnight, also when the clocks change', () => {
    const start = (...utc) => getDayStart(Date.UTC(...utc) / 1000, 'America/Boise');
    expect(start(2026, 11, 26, 5)).toBe(Date.UTC(2026, 11, 25, 7) / 1000);
    expect(start(2026, 11, 26, 7)).toBe(Date.UTC(2026, 11, 26, 7) / 1000);
    expect(start(2026, 2, 8, 20)).toBe(Date.UTC(2026, 2, 8, 7) / 1000);
    expect(start(2026, 10, 1, 20)).toBe(Date.UTC(2026, 10, 1, 6) / 1000);
  });
});
