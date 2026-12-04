import {systemRoutes} from '../data/systems/SystemRoutes.js';
import {minimumCrossingSeconds} from '../src/systems/RouteGeometry.js';

// A crossing logged faster than a ferry can cross the route is a mistake; slower than that, it's kept.
describe('Minimum crossing times', () => {
  test('West Seattle\'s real crossings at 33 knots are kept', () => {
    // Spirit of Kingston, 4 December 2026: Seacrest 8:04:04 to Pier 50 8:08:00 (236 s), and 4–6 minutes all
    // morning; the old floor, 55% of the timetable's 10 minutes (330 s), dropped them.
    const floor = minimumCrossingSeconds(systemRoutes['kcwt-ws'].path);
    expect(floor).toBeLessThan(236);
    expect(floor).toBeGreaterThan(120);
  });

  test('every system route has one, shorter than its timetable crossing', () => {
    for (const [routeId, route] of Object.entries(systemRoutes)) {
      const floor = minimumCrossingSeconds(route.path);
      expect([routeId, floor > 0]).toEqual([routeId, true]);
      expect([routeId, floor < route.defaultCrossingSeconds]).toEqual([routeId, true]);
    }
  });

  test('no path, no floor', () => {
    expect(minimumCrossingSeconds(undefined)).toBeNull();
    expect(minimumCrossingSeconds([[47.6, -122.3]])).toBeNull();
  });
});
