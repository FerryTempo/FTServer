import {computeSkyYear} from '../src/environment/Sky.js';
import {buildTideYear} from '../src/environment/Tides.js';
import {environmentRequestProblem, skyPlaces} from '../src/environment/EnvironmentData.js';

describe('Sky', () => {
  test('New York, 1 January 2026, matches the app\'s bundled file', () => {
    const sky = computeSkyYear(skyPlaces['new-york'], 2026);
    expect(sky.days).toHaveLength(365);
    expect(sky.days[0]).toEqual({
      date: '2026-01-01', sunrise: 1767270000, sunset: 1767303540, moonrise: 1767295980, moonset: 1767264180,
      moonPhase: 'Waxing Gibbous', moonIllumination: '96%',
    });
  });
});

describe('Tides', () => {
  const station = {id: '1', label: 'Test', timeZone: 'America/New_York'};
  // 2026 starts at 05:00 UTC in New York; 87,600 six-minute heights to 2027's.
  const start = Date.UTC(2026, 0, 1, 5) / 1000;
  const noaaTime = (epoch) => new Date(epoch * 1000).toISOString().slice(0, 16).replace('T', ' ');

  test('6-minute predictions are taken as they are', async () => {
    const predictions = Array.from({length: 87600}, (_, index) => ({t: noaaTime(start + (index * 360)), v: '1.2345'}));
    const tides = await buildTideYear(station, 2026, async (url) => url.includes('interval=6') ? {predictions} : null);
    expect(tides).toMatchObject({start, end: start + (87599 * 360), intervalMinutes: 6});
    expect(tides.heights[0]).toBe(1.234);
    expect(tides.sourceDetail).toBeUndefined();
  });

  test('high/low-only stations are interpolated', async () => {
    const extremes = [{t: noaaTime(start - 3600), v: '0'}, {t: noaaTime(start + 3600), v: '10'},
      {t: noaaTime(start + (400 * 86400)), v: '0'}];
    const tides = await buildTideYear(station, 2026, async (url) => url.includes('interval=hilo') ? {predictions: extremes} : null);
    expect(tides.heights[0]).toBe(5);
    expect(tides.sourceDetail).toBe('NOAA high/low predictions with cosine interpolation');
  });
});

describe('EnvironmentData', () => {
  test('only known resources and nearby years are served', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    expect(environmentRequestProblem('tides', 'seattle', 2027, now)).toBeNull();
    expect(environmentRequestProblem('sky', 'new-york', 2025, now)).toBeNull();
    expect(environmentRequestProblem('tides', 'mars', 2026, now)).toMatch(/Unknown/);
    expect(environmentRequestProblem('sky', 'seattle', 2030, now)).toMatch(/out of range/);
  });
});
