import { computeUSAQI, getOpenWeatherData, processOpenWeatherData } from '../src/OpenWeather.js';

const NOW = 1798163489;

function makeCity(cityName, overrides = {}) {
  return {
    cityName,
    timezone: 'America/Boise',
    current: {
      dt: NOW, temp: 26, feels_like: 26, humidity: 78, pressure: 1020, uvi: 0, visibility: 10000, wind_speed: 2,
      weather: [{id: 800}], ...overrides.current,
    },
    daily: [{sunrise: 1, sunset: 2, moonrise: 3, moonset: 4, moon_phase: 0.5, ...overrides.daily}],
    hourly: Array.from({length: 48}, () => ({pressure: 1020, weather: [{id: 800}]})),
    airQuality: 'airQuality' in overrides ? overrides.airQuality : {list: [{components: {pm2_5: 5}}]},
  };
}

describe('computeUSAQI', () => {
  test('converts ozone from μg/m3 to ppb', () => {
    // 90 μg/m3 is 45 ppb, which is clean air. Read as 90 ppb it would be 161.
    expect(computeUSAQI({o3: 90})).toBe(42);
  });

  test('converts the other gases', () => {
    expect(computeUSAQI({no2: 100})).toBe(50);
    expect(computeUSAQI({so2: 100})).toBe(54);
    expect(computeUSAQI({co: 5000})).toBe(49);
  });

  test('uses the 2024 PM2.5 breakpoints', () => {
    expect(computeUSAQI({pm2_5: 9.0})).toBe(50);
    expect(computeUSAQI({pm2_5: 35.5})).toBe(101);
    expect(computeUSAQI({pm2_5: 125.4})).toBe(200);
  });

  test('has no gap between breakpoints', () => {
    expect(computeUSAQI({pm2_5: 35.45})).toBe(100);
  });

  test('reads extreme smoke and ozone as 500', () => {
    expect(computeUSAQI({pm2_5: 600})).toBe(500);
    expect(computeUSAQI({o3: 1500})).toBe(500);
  });

  test('never falls as a pollutant rises', () => {
    for (const pollutant of ['pm2_5', 'pm10', 'o3', 'no2', 'so2', 'co']) {
      let previous = 0;
      for (let value = 0; value < 3000; value += 0.25) {
        const aqi = computeUSAQI({[pollutant]: value});
        expect(aqi).toBeGreaterThanOrEqual(previous);
        previous = aqi;
      }
    }
  });

  test('skips missing and placeholder values', () => {
    expect(computeUSAQI({pm2_5: 5, o3: -9999})).toBe(28);
    expect(computeUSAQI({no: 5, nh3: 5})).toBeNull();
    expect(computeUSAQI(undefined)).toBeNull();
  });
});

describe('processOpenWeatherData', () => {
  test('reports missing values as null', () => {
    const {ketchum} = processOpenWeatherData([makeCity('ketchum', {
      current: {visibility: undefined}, daily: {moonrise: 0}, airQuality: {list: []},
    })]);
    expect(ketchum.weather.visibility).toBeNull();
    expect(ketchum.weather.bluebird).toBe(false);
    expect(ketchum.weather.aqi).toBeNull();
    expect(ketchum.astronomical.moonrise).toBeNull();
    expect(ketchum.weather.pressure).toBe('30.12');
  });

  test('gives snowfall as depth and leaves out rain', () => {
    const city = makeCity('ketchum');
    city.hourly[0] = {...city.hourly[0], temp: 20, snow: {'1h': 2.54}};
    city.hourly[1] = {...city.hourly[1], temp: 30, snow: {'1h': 2.54}};
    city.hourly[2] = {...city.hourly[2], temp: 40, rain: {'1h': 25.4}};
    expect(processOpenWeatherData([city]).ketchum.weather.forecast.precipitation).toBe('2.30');
  });

  test('a city that cannot be processed does not hold back the others', () => {
    const broken = {...makeCity('bainbridge'), hourly: undefined};
    expect(Object.keys(processOpenWeatherData([broken, makeCity('ketchum')]))).toEqual(['ketchum']);
  });

  test('keeps working after 2027', () => {
    const {ketchum} = processOpenWeatherData([makeCity('ketchum', {current: {dt: Date.UTC(2028, 0, 1) / 1000}})]);
    expect(ketchum.astronomical.solstice).toBe(false);
  });
});

describe('getOpenWeatherData', () => {
  const isBainbridge = (url) => url.includes('lat=47.6');
  const isAir = (url) => url.includes('air_pollution');

  test('returns the other cities when one fails', async () => {
    const cities = await getOpenWeatherData(async (url) => {
      if (isBainbridge(url)) throw new Error('down');
      return {};
    });
    expect(cities.map((city) => city.cityName)).toEqual(['ketchum']);
  });

  test('returns the weather when air quality fails', async () => {
    const cities = await getOpenWeatherData(async (url) => {
      if (isAir(url)) throw new Error('down');
      return {current: {}};
    });
    expect(cities).toHaveLength(2);
    expect(cities[0].airQuality).toBeNull();
  });
});
