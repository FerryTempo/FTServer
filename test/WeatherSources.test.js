import fs from 'node:fs';
import { estimateSnowDepth } from '../src/weather/Conditions.js';
import AirNow, { parseHourlyFile } from '../src/weather/AirNow.js';
import Hrrr from '../src/weather/Hrrr.js';
import MetNorway from '../src/weather/MetNorway.js';
import SourceCache from '../src/weather/SourceCache.js';
import WeatherGov from '../src/weather/WeatherGov.js';
import { readGrib2Points } from '../src/weather/Grib2.js';
import cities from '../data/CityLocations.js';

const HOUR = 3600;
const NOW = Date.UTC(2026, 11, 26, 5, 20) / 1000;
const ketchum = cities.find(({cityName}) => cityName === 'ketchum');
const iso = (ts) => new Date(ts * 1000).toISOString().replace('.000Z', '+00:00');

function httpError(status) {
  return Object.assign(new Error(`HTTP ${status}`), {status});
}

describe('SourceCache', () => {
  test('asks again only when due, and rides out a short outage', async () => {
    const cache = new SourceCache(600, 3600);
    let calls = 0;
    const load = async () => ({value: ++calls});
    const fail = async () => {
      throw new Error('down');
    };
    expect(await cache.get('a', load, 0)).toBe(1);
    expect(await cache.get('a', load, 599)).toBe(1);
    expect(await cache.get('a', load, 600)).toBe(2);
    expect(await cache.get('a', fail, 4000)).toBe(2);
    await expect(cache.get('a', fail, 4200)).rejects.toThrow('down');
  });
});

describe('weather.gov', () => {
  const interval = (value, hours = 48, start = NOW - HOUR) => ({validTime: `${iso(start)}/PT${hours}H`, value});
  const weather = (name, coverage = 'definite') => ({values: [interval([{weather: name, coverage}])]});
  const makeGrid = (overrides = {}) => ({
    updateTime: iso(NOW - HOUR),
    temperature: {values: [interval(-10, 1), interval(-20, 1, NOW + HOUR)]},
    apparentTemperature: {values: [interval(-15)]},
    relativeHumidity: {values: [interval(80)]},
    windSpeed: {values: [interval(16.09344)]},
    skyCover: {values: [interval(5)]},
    weather: {values: [interval([{weather: null, coverage: null}])]},
    quantitativePrecipitation: {values: [interval(50.8)]},
    snowfallAmount: {values: [interval(203.2)]},
    ...overrides,
  });
  const source = (grid, observations = []) => new WeatherGov(async (url) => {
    if (url.includes('/points/')) return {properties: {forecastGridData: 'https://grid'}};
    if (url.includes('/observations')) return {features: observations};
    return {properties: grid};
  });
  const report = (hoursAgo, value) => ({
    properties: {timestamp: iso(NOW - (hoursAgo * HOUR)), barometricPressure: {value}},
  });
  // The first interval above lasts one hour from an hour ago, so read just inside it.
  const now = NOW - 60;

  test('converts the current hour and adds up the next 24', async () => {
    const reading = await source(makeGrid()).getConditions(ketchum, now);
    expect(reading).toMatchObject({temp: 14, feels_like: 5, humidity: 80, condition: 1, cloudCover: 5, snowIn24: true});
    expect(reading.wind_speed).toBeCloseTo(10);
    // Half of a 48 hour amount of 8 inches.
    expect(reading.snowfall).toBeCloseTo(4);
  });

  test('reads rain as no snowfall', async () => {
    const reading = await source(makeGrid({snowfallAmount: {values: [interval(0)]}})).getConditions(ketchum, now);
    expect(reading).toMatchObject({snowfall: 0, snowIn24: false});
  });

  test('reads the sky and the weather', async () => {
    const condition = async (overrides) => (await source(makeGrid(overrides)).getConditions(ketchum, now)).condition;
    expect(await condition({skyCover: {values: [interval(50)]}})).toBe(2);
    expect(await condition({skyCover: {values: [interval(95)]}})).toBe(3);
    expect(await condition({weather: weather('snow_showers')})).toBe(7);
    expect(await condition({weather: weather('thunderstorms', 'likely')})).toBe(6);
    expect(await condition({weather: weather('smoke', 'areas')})).toBe(10);
    expect(await condition({weather: weather('snow', 'slight_chance')})).toBe(1);
  });

  test('refuses a forecast that is old or has gaps', async () => {
    const read = (overrides) => source(makeGrid(overrides)).getConditions(ketchum, now);
    await expect(read({updateTime: iso(NOW - (30 * HOUR))})).rejects.toThrow('forecast is from');
    await expect(read({updateTime: undefined})).rejects.toThrow('forecast is from');
    await expect(read({temperature: {values: []}})).rejects.toThrow('incomplete');
    await expect(read({snowfallAmount: {values: [interval(1, 12)]}})).rejects.toThrow('incomplete');
  });

  test('gives the airport pressure and its 3 hour trend, skipping empty reports', async () => {
    const reports = [report(0.2, null), report(0.5, 102100), report(1.5, 102300), report(3.4, 101860),
      report(5, 102500)];
    const reading = await source(makeGrid(), reports).getPressure(ketchum, NOW);
    expect(reading.pressure).toBeCloseTo(30.15, 2);
    expect(reading.pressureTrend).toBe(1);
  });

  test('refuses an airport that stopped reporting', async () => {
    const reports = [report(3, 102100), report(6, 101860)];
    await expect(source(makeGrid(), reports).getPressure(ketchum, NOW)).rejects.toThrow('No recent pressure');
    await expect(source(makeGrid(), [report(1, 102100)]).getPressure(ketchum, NOW)).rejects.toThrow('3 hours earlier');
  });
});

test('estimates deeper snow from the same water when it is colder', () => {
  expect([-10, -3, -1, 0, 2].map((celsius) => estimateSnowDepth(1, celsius))).toEqual([13, 10, 10, 7, 7]);
});

describe('MET Norway', () => {
  const firstHour = Math.floor(NOW / HOUR) * HOUR;
  const makeSeries = (symbol = () => 'cloudy') => Array.from({length: 48}, (_, index) => ({
    time: iso(firstHour + (index * HOUR)),
    data: {
      instant: {details: {air_temperature: -10, relative_humidity: 80, wind_speed: 2, cloud_area_fraction: 40,
        air_pressure_at_sea_level: 1020 - index, ultraviolet_index_clear_sky: 1.5}},
      next_1_hours: {summary: {symbol_code: symbol(index)}, details: {precipitation_amount: 0.254}},
    },
  }));
  const answer = (timeseries, headers = {}) => ({
    status: 200, headers: new Map(Object.entries(headers)), json: async () => ({properties: {timeseries}}),
  });

  test('converts the forecast', async () => {
    const source = new MetNorway(async () => answer(makeSeries((index) => index === 5 ? 'lightsleet' : 'fair_night')));
    const reading = await source.getConditions(ketchum, NOW);
    expect(reading).toMatchObject({temp: 14, condition: 2, snowIn24: true, cloudCover: 40});
    // One hour of 0.01 inch of water at -10 °C.
    expect(reading.snowfall).toBeCloseTo(0.13);
    const {pressure, pressureTrend} = await source.getPressure(ketchum, NOW);
    expect(pressure).toBeCloseTo(30.12, 2);
    expect(pressureTrend).toBe(-1);
  });

  test('reads rain as no snowfall', async () => {
    const reading = await new MetNorway(async () => answer(makeSeries(() => 'heavyrain'))).getConditions(ketchum, NOW);
    expect(reading).toMatchObject({snowfall: 0, snowIn24: false, condition: 5});
  });

  test('waits until its answer expires, then asks only for changes', async () => {
    const requests = [];
    const headers = {'expires': new Date((NOW + (2 * HOUR)) * 1000).toUTCString(), 'last-modified': 'then'};
    const source = new MetNorway(async (url, sent) => {
      requests.push(sent);
      return requests.length === 1 ? answer(makeSeries(), headers) : {status: 304, headers: new Map()};
    });
    await source.getConditions(ketchum, NOW);
    await source.getConditions(ketchum, NOW + HOUR);
    expect(requests).toHaveLength(1);
    await source.getConditions(ketchum, NOW + (2 * HOUR));
    expect(requests).toEqual([{}, {'If-Modified-Since': 'then'}]);
  });

  test('refuses a forecast that ends too soon', async () => {
    const source = new MetNorway(async () => answer(makeSeries().slice(0, 12)));
    await expect(source.getConditions(ketchum, NOW)).rejects.toThrow('next 24 hours');
  });
});

describe('GRIB2', () => {
  const message = fs.readFileSync(new URL('./fixtures/hrrr-precipitation-rate-2026-12-26.grib2', import.meta.url));

  // Expected values are from ECMWF's ecCodes for the same message.
  test('reads the same values as ecCodes', () => {
    const points = JSON.parse(fs.readFileSync(new URL('./fixtures/hrrr-precipitation-rate-points.json',
        import.meta.url)));
    const values = readGrib2Points(message, points);
    points.forEach(({value}, index) => expect(values[index]).toBeCloseTo(value, 6));
  });

  test('refuses what it cannot read', () => {
    expect(() => readGrib2Points(message, [{latitude: 60, longitude: 10}])).toThrow('outside');
    expect(() => readGrib2Points(message.subarray(0, 9000), [ketchum])).toThrow('Truncated');
    expect(() => readGrib2Points(Buffer.from('<html>Not found</html>'), [ketchum])).toThrow('Not a GRIB2');
  });
});

describe('HRRR', () => {
  const message = fs.readFileSync(new URL('./fixtures/hrrr-precipitation-rate-2026-12-26.grib2', import.meta.url));
  // Serves the fixture as the visibility field of the files that `exists` accepts.
  const makeSource = (exists, requests = []) => new Hrrr([ketchum], async (url, headers) => {
    requests.push(url);
    const status = exists(url);
    if (status !== 200) throw httpError(status);
    return url.endsWith('.idx') ? {text: async () => '1:0:d=2026122604:VIS:surface:1 hour fcst:\n'} :
      {status: headers.Range === 'bytes=0-' ? 206 : 200, arrayBuffer: async () => message};
  });

  test('reads the newest run once an hour', async () => {
    const requests = [];
    const source = makeSource(() => 200, requests);
    expect(await source.getVisibility(ketchum, NOW)).toBe(0);
    await source.getVisibility(ketchum, NOW + 60);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe('https://noaa-hrrr-bdp-pds.s3.amazonaws.com/hrrr.20261226/conus/hrrr.t04z.wrfsfcf01.grib2');
  });

  test('uses an earlier run when the newest is missing', async () => {
    const requests = [];
    await makeSource((url) => /t0[34]z/.test(url) ? 404 : 200, requests).getVisibility(ketchum, NOW);
    expect(requests.at(-1)).toContain('hrrr.t02z.wrfsfcf03.grib2');
  });

  test('uses the copy at Google when Amazon fails', async () => {
    const requests = [];
    await makeSource((url) => url.includes('amazonaws') ? 503 : 200, requests).getVisibility(ketchum, NOW);
    expect(requests).toHaveLength(3);
    expect(requests.at(-1)).toContain('storage.googleapis.com');
  });

  test('keeps a reading for 3 hours when both fail', async () => {
    let status = 200;
    const source = makeSource(() => status);
    await source.getVisibility(ketchum, NOW);
    status = 503;
    expect(await source.getVisibility(ketchum, NOW + (2 * HOUR))).toBe(0);
    await expect(source.getVisibility(ketchum, NOW + (4 * HOUR))).rejects.toThrow('HRRR unavailable');
  });
});

describe('AirNow', () => {
  const file = (rows) => ['"AQSID","SiteName","PM25_AQI","PM25"',
    ...rows.map(([id, aqi]) => `"${id}","A, B","${aqi}","5.0"`)].join('\r\n');
  const bainbridge = cities.find(({cityName}) => cityName === 'bainbridge');

  test('reads the monitors that have a value', () => {
    expect(parseHourlyFile(file([['1', '48'], ['2', ''], ['3', '0']]), ['1', '2', '3', '4'])).toEqual({1: 48, 3: 0});
    expect(() => parseHourlyFile('<html>', ['1'])).toThrow('Unknown AirNow file format');
  });

  // `hours` maps the UTC hour of a file to its rows.
  const makeSource = (hours, requests = []) => new AirNow(cities, async (url) => {
    const hour = url.slice(-6, -4);
    requests.push(hour);
    if (!hours[hour]) throw httpError(404);
    return {text: async () => file(hours[hour])};
  });

  test('uses the newest hour each monitor has, and does not read an hour again', async () => {
    const requests = [];
    const source = makeSource({
      '03': [[ketchum.airMonitor, '53'], [bainbridge.airMonitor, '30']],
      '02': [[ketchum.airMonitor, '99'], [bainbridge.airMonitor, '99']],
    }, requests);
    expect(await source.getAqi(ketchum, NOW)).toBe(53);
    expect(await source.getAqi(bainbridge, NOW)).toBe(30);
    // 04 isn't published yet, so only that one is asked for again.
    expect(requests).toEqual(['04', '03', '04']);
  });

  test('uses an earlier hour for a monitor that skipped one, without downloading it at every update', async () => {
    const requests = [];
    const source = makeSource({
      '04': [[ketchum.airMonitor, ''], [bainbridge.airMonitor, '30']],
      '03': [[ketchum.airMonitor, '53'], [bainbridge.airMonitor, '31']],
    }, requests);
    expect(await source.getAqi(ketchum, NOW)).toBe(53);
    expect(await source.getAqi(bainbridge, NOW + 600)).toBe(30);
    expect(requests).toEqual(['04', '03']);
  });

  test('has no reading once a monitor has been silent for 4 hours', async () => {
    await expect(makeSource({'00': [[ketchum.airMonitor, '53']]}).getAqi(ketchum, NOW)).rejects.toThrow('No recent');
  });
});
