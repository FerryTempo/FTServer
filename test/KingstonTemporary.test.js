import {cancelledOnDay, gtfsInstant, localParts, sailingsOnDay} from '../src/systems/SystemTimetable.js';
import {systemTerminals} from '../data/systems/SystemRoutes.js';
import {buildSystemData, resetSystemState, systemTimetables, updatePositions} from '../src/systems/SystemVessels.js';
import {getEpochSecondsFromWSDOT} from '../src/Utils.js';

const ZONE = 'America/Los_Angeles';
const DAY = '2027-01-05';
const at = (hhmm) => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return gtfsInstant(DAY, (hours * 3600) + (minutes * 60), ZONE);
};
const clock = (epoch) => {
  const {seconds} = localParts(epoch, ZONE);
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
};
// Kitsap's usual Kingston weekday (GTFS S1000070, December 6 to March 13), with its trip IDs.
const USUAL = [
  ['KFF', '05:25', '06:04', '2502020'], ['P50', '06:15', '06:54', '2256020'], ['KFF', '07:05', '07:44', '1323020'],
  ['P50', '07:55', '08:34', '2419020'], ['KFF', '08:45', '09:24', '660020'], ['P50', '10:45', '11:24', '1785020'],
  ['KFF', '14:30', '15:09', '1016020'], ['P50', '15:20', '15:59', '1986020'], ['KFF', '16:10', '16:49', '1756020'],
  ['P50', '17:00', '17:39', '745020'], ['KFF', '17:55', '18:34', '1429020'], ['P50', '18:45', '19:24', '1665020'],
];
const secs = (hhmm) => at(hhmm) - at('00:00');
const timetable = {system: 'kf', timeZone: ZONE, feedVersion: 'S1000070', validFrom: '2026-12-06', validThru: '2027-03-13',
  services: {4: {days: [1, 1, 1, 1, 1, 0, 0], start: '2026-12-06', end: '2027-03-13', add: [], remove: ['2027-01-01']}},
  trips: USUAL.map(([from, leaves, arrives, id]) =>
    ['kf-ki', '4', 'KG', from, secs(leaves), from === 'KFF' ? 'P50' : 'KFF', secs(arrives), id])};
const leaving = (sailings, from) => sailings.filter((sailing) => sailing.from === from).map((sailing) => clock(sailing.departure));

describe('Kingston Fast Ferry while its dock is repaired', () => {
  const bundled = systemTimetables.kf;
  beforeEach(() => {
    resetSystemState();
    systemTimetables.kf = timetable;
  });
  afterAll(() => {
    systemTimetables.kf = bundled;
  });

  test('no sailings through January 4', () => {
    expect(sailingsOnDay(timetable, 'kf-ki', '2027-01-04')).toEqual([]);
    expect(cancelledOnDay(timetable, 'kf-ki', '2027-01-04')).toHaveLength(12);
  });

  test('from January 5, Kitsap\'s posted times, each with its trip', () => {
    const running = sailingsOnDay(timetable, 'kf-ki', DAY);
    expect(leaving(running, 'KFF')).toEqual(['05:25', '07:05', '08:45', '16:10', '17:55']);
    expect(leaving(running, 'P50')).toEqual(['06:15', '07:55', '15:20', '17:00', '18:45']);
    expect(running.every((sailing) => sailing.tripId)).toBe(true);
    expect(cancelledOnDay(timetable, 'kf-ki', DAY).map((sailing) => clock(sailing.departure))).toEqual(['10:45', '14:30']);
  });

  test.each([['with its trip', true], ['without a trip', false]])(
      'Solano docks at, and leaves, the state ferry slip 130 m from Kitsap\'s dock (%s)', (_, hasTrip) => {
        const slip = {lat: 47.794984, lon: -122.494545};
        const report = (place, hhmm, speed, tripId) => {
          updatePositions('kf', [{vehicleId: 'Solano', ...place, time: at(hhmm), speed, heading: 130, source: 'feed',
            reportsTrips: true, tripId: hasTrip ? tripId : null, routeHint: hasTrip ? 'kf-ki' : null}]);
          return buildSystemData(at(hhmm)).vessels.find((vessel) => vessel.VesselName === 'Solano');
        };
        report(slip, '05:15', 0, '2502020');
        const docked = report(slip, '05:20', 0, '2502020');
        expect(docked).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'KFF'});
        const left = report({lat: 47.784499, lon: -122.465573}, '05:29', 28, '2502020');
        expect(left).toMatchObject({AtDock: false, DepartingTerminalAbbrev: 'KFF', ArrivingTerminalAbbrev: 'P50',
          OpRouteAbbrev: ['kf-ki']});
        expect(clock(getEpochSecondsFromWSDOT(left.ScheduledDeparture))).toBe('05:25');
        report({lat: systemTerminals.P50.lat, lon: systemTerminals.P50.lon}, '06:04', 0, '2256020');
        report({lat: 47.784499, lon: -122.465573}, '06:49', 28, '2256020');
        expect(report(slip, '06:54', 1, '2256020')).toMatchObject({AtDock: true, DepartingTerminalAbbrev: 'KFF'});
      });
});
