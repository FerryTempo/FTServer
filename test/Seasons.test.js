import { getSeasonStart } from '../src/Seasons.js';
import { isEquinox, isSolstice } from '../src/Utils.js';

const epoch = (iso) => Date.parse(iso) / 1000;

describe('getSeasonStart', () => {
  test.each([
    [2024, 'march', '2024-03-20T03:06Z'],
    [2025, 'june', '2025-06-21T02:42Z'],
    [2025, 'september', '2025-09-22T18:19Z'],
    [2025, 'december', '2025-12-21T15:03Z'],
    [2026, 'december', '2026-12-21T20:50Z'],
  ])('%i %s', (year, season, expected) => {
    expect(Math.abs(getSeasonStart(year, season) - Date.parse(expected))).toBeLessThan(2 * 60 * 1000);
  });
});

describe('solstice and equinox dates', () => {
  test('last the whole local day', () => {
    expect(isSolstice(epoch('2026-12-20T23:59-07:00'), 'America/Boise')).toBe(false);
    expect(isSolstice(epoch('2026-12-21T00:01-07:00'), 'America/Boise')).toBe(true);
    expect(isSolstice(epoch('2026-12-21T23:59-07:00'), 'America/Boise')).toBe(true);
    expect(isSolstice(epoch('2026-12-22T00:01-07:00'), 'America/Boise')).toBe(false);
  });

  test('have no last year', () => {
    expect(isEquinox(epoch('2028-03-19T12:00-06:00'), 'America/Boise')).toBe(true);
    expect(isSolstice(epoch('2040-12-20T12:00-07:00'), 'America/Boise')).toBe(true);
  });
});
