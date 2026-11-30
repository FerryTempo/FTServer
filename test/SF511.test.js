import {redactKeys, sf511Positions, sf511Url} from '../src/systems/SF511.js';
import {activeAlertsByRoute} from '../src/systems/GtfsRealtime.js';
import {systemFeeds} from '../src/systems/GtfsTimetableBuilder.js';

describe('511 SF Bay', () => {
  test('needs a key, and keeps it out of messages', () => {
    expect(sf511Url('vehiclepositions', {agency: 'SB'}, '')).toBeNull();
    const url = sf511Url('vehiclepositions', {agency: 'SB'}, 'secret-key');
    expect(url).toBe('https://api.511.org/transit/vehiclepositions?api_key=secret-key&agency=SB');
    expect(redactKeys(`request to ${url} failed`)).toBe(
        'request to https://api.511.org/transit/vehiclepositions?api_key=REDACTED&agency=SB failed');
  });

  test('a boat\'s route hint is its route\'s legs', () => {
    const [position] = sf511Positions([{vehicleId: 'Argo', routeId: 'OA', tripId: 't1', lat: 37.79, lon: -122.33,
      speedMps: 10, bearing: 90, time: 1}]);
    expect(position).toMatchObject({vehicleId: 'Argo', routeHint: ['sfb-oak', 'sfb-ala', 'sfb-oa'], tripId: 't1'});
    expect(position.speed).toBeCloseTo(19.44, 1);
  });

  test('an alert on a route reaches each of its legs', () => {
    const byRoute = activeAlertsByRoute([{routeIds: ['VJO'], periods: [], title: 'Delays', text: 'Delays'}],
        systemFeeds.sfb.routes, 100);
    expect(Object.keys(byRoute).sort()).toEqual(['sfb-mi', 'sfb-vj']);
  });
});
