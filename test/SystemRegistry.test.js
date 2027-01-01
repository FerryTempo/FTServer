import {serviceChanges} from '../data/systems/ServiceChanges.js';
import {systemFares} from '../data/systems/SystemFares.js';
import {systemFleets} from '../data/systems/SystemFleets.js';
import {
  systemNames, systemRouteFTData, systemRoutePositionData, systemRoutes, systemStates, systemTerminals,
} from '../data/systems/SystemRoutes.js';
import routeFTData from '../data/RouteFTData.js';
import routePositionData from '../data/RoutePositionData.js';
import {skyPlaces, tideStations} from '../src/environment/EnvironmentData.js';
import {systemFeeds} from '../src/systems/GtfsTimetableBuilder.js';
import {faresFor, faresThatDiffer} from '../src/systems/SystemFares.js';
import {addDays, gtfsInstant, runsOnDay, sailingsOnDay} from '../src/systems/SystemTimetable.js';
import {
  applyScheduleRuns, buildSystemData, buildSystemReferenceSchedule, resetSystemState, systemTimetables,
} from '../src/systems/SystemVessels.js';

/**
 * What every system in src/systems must have, so a new one is checked as soon as it's registered (the app
 * repo's add-ferry-system skill; its live checks are in that skill's check_system.py).
 */
const systemIds = Object.keys(systemFleets);
const routesOf = (systemId) => Object.keys(systemRoutes).filter((routeId) => systemRoutes[routeId].system === systemId);
const wsfPorts = Object.entries(routeFTData).filter(([routeId]) => !systemRoutes[routeId])
    .flatMap(([, route]) => Object.values(route.portData));

function km([lat1, lon1], [lat2, lon2]) {
  const radians = Math.PI / 180;
  return Math.hypot((lat2 - lat1) * 111.2, (lon2 - lon1) * 111.2 * Math.cos(((lat1 + lat2) / 2) * radians));
}

function duplicates(values) {
  return values.filter((value, index) => values.indexOf(value) !== index);
}

describe('Every system', () => {
  test('is registered everywhere', () => {
    const ids = [...systemIds].sort();
    expect([...new Set(Object.values(systemRoutes).map((route) => route.system))].sort()).toEqual(ids);
    expect(Object.keys(systemFeeds).sort()).toEqual(ids);
    expect(Object.keys(systemTimetables).sort()).toEqual(ids);
    expect(Object.keys(systemNames).filter((id) => id !== 'wsf').sort()).toEqual(ids);
    for (const routeId of Object.keys(systemRoutes)) {
      expect(routeFTData[routeId]).toEqual(systemRouteFTData[routeId]);
      expect(routePositionData[routeId]).toEqual(systemRoutePositionData[routeId]);
    }
  });

  test('is in the app\'s order everywhere, grouped by state', () => {
    const order = Object.keys(systemNames);
    expect(Object.keys(systemStates)).toEqual(order);
    const states = order.map((systemId) => systemStates[systemId]);
    for (const state of states) expect(state).toMatch(/^[A-Z]{2}$/);
    // A state seen again after another one isn't grouped.
    expect(duplicates(states.filter((state, index) => state !== states[index - 1]))).toEqual([]);
    const others = order.filter((systemId) => systemId !== 'wsf');
    expect(systemIds).toEqual(others);
    expect(Object.keys(systemFeeds)).toEqual(others);
    expect(Object.keys(systemRoutes)).toEqual(others.flatMap(routesOf));
    const routeSystems = Object.keys(routeFTData).map((routeId) => systemRoutes[routeId]?.system || 'wsf');
    expect([...new Set(routeSystems)]).toEqual(order);
    expect(Object.keys(routeFTData).filter((routeId) => systemRoutes[routeId])).toEqual(Object.keys(systemRoutes));
  });

  test('has terminals of its own, apart from WSF\'s by ID, abbreviation and name', () => {
    const terminals = Object.entries(systemTerminals);
    for (const [abbrev, terminal] of terminals) {
      expect(terminal.TerminalAbbrev).toBe(abbrev);
      expect(terminal.TerminalID).toBeGreaterThan(9000);
    }
    const all = (field) => [
      ...terminals.map(([, terminal]) => terminal[field]),
      ...new Set(wsfPorts.map((port) => port[field])),
    ].map((value) => String(value).toLowerCase());
    expect(duplicates(all('TerminalID'))).toEqual([]);
    expect(duplicates(all('TerminalAbbrev'))).toEqual([]);
    expect(duplicates(all('TerminalName'))).toEqual([]);
  });

  test('has boats with their own IDs, and one position each on a route', () => {
    const fleet = Object.values(systemFleets).flat();
    expect(duplicates(fleet.map((boat) => boat.vesselId))).toEqual([]);
    expect(duplicates(fleet.filter((boat) => boat.mmsi).map((boat) => String(boat.mmsi)))).toEqual([]);
    for (const systemId of systemIds) {
      expect(systemFleets[systemId].length).toBeGreaterThan(0);
      for (const boat of systemFleets[systemId]) {
        expect(boat.vesselId).toBeGreaterThan(9000);
        if (boat.mmsi) expect(String(boat.mmsi)).toMatch(/^\d{9}$/);
        for (const routeId of boat.routes || []) expect(routesOf(systemId)).toContain(routeId);
      }
      for (const routeId of routesOf(systemId)) {
        const boats = systemFleets[systemId].filter((boat) => !boat.routes || boat.routes.includes(routeId));
        expect([routeId, duplicates(boats.map((boat) => boat.slot))]).toEqual([routeId, []]);
      }
    }
  });
});

describe.each(Object.entries(systemRoutes))('%s', (routeId, route) => {
  const timetable = systemTimetables[route.system];
  const sailings = timetable.trips.filter((trip) => trip[0] === routeId);

  test('has its system\'s time zone, and a path between its docks', () => {
    expect(route.timeZone).toBe(timetable.timeZone);
    expect(route.terminals).toHaveLength(2);
    expect(route.path.length).toBeGreaterThan(1);
    const docks = route.terminals.map((abbrev) => [systemTerminals[abbrev].lat, systemTerminals[abbrev].lon]);
    // First dock first: progress and dead reckoning follow the path.
    expect(km(route.path[0], docks[0])).toBeLessThan(0.3);
    expect(km(route.path[route.path.length - 1], docks[1])).toBeLessThan(0.3);
  });

  test('has sailings between its docks, and a crossing time that\'s one of theirs', () => {
    expect(sailings.length).toBeGreaterThan(0);
    for (const [, , , from, departure, to, arrival] of sailings) {
      expect([...route.terminals].sort()).toEqual([from, to].sort());
      expect(arrival).toBeGreaterThan(departure);
    }
    const crossings = sailings.map(([, , , , departure, , arrival]) => arrival - departure);
    expect(route.defaultCrossingSeconds).toBeGreaterThanOrEqual(Math.min(...crossings));
    expect(route.defaultCrossingSeconds).toBeLessThanOrEqual(Math.max(...crossings));
  });
});

describe('Service changes', () => {
  test('have their own IDs', () => {
    expect(duplicates(serviceChanges.map((change) => change.id))).toEqual([]);
  });

  // None is fine: test.each needs one.
  test.each(serviceChanges.length ? serviceChanges.map((change) => [change.id, change]) : [['none', null]])('%s is sourced, dated and possible', (_, change) => {
    if (!change) return;
    const date = /^20\d\d-\d\d-\d\d$/;
    expect(change.routes.length).toBeGreaterThan(0);
    for (const routeId of change.routes) expect(systemRoutes[routeId]).toBeTruthy();
    expect(new Set(change.routes.map((routeId) => systemRoutes[routeId].system)).size).toBe(1);
    expect([change.cancelled, change.cancelledTimes, change.weekdays].filter(Boolean)).toHaveLength(1);
    for (const field of ['from', 'checked', 'recheck']) expect(change[field]).toMatch(date);
    if (change.until !== null) expect(change.until >= change.from).toBe(true);
    expect(change.recheck > change.checked).toBe(true);
    expect((Date.parse(change.recheck) - Date.parse(change.checked)) / 86400000).toBeLessThanOrEqual(31);
    expect(change.source.name && change.title && change.text).toBeTruthy();
    expect(change.source.url).toMatch(/^https:/);
    expect(change.watch.length).toBeGreaterThan(20);
    for (const [terminal, times] of Object.entries(change.cancelledTimes || {})) {
      for (const routeId of change.routes) expect(systemRoutes[routeId].terminals).toContain(terminal);
      for (const time of times) expect(time).toMatch(/^\d{1,2}:\d\d$/);
    }
    if (!change.weekdays) return;
    expect(change.feedVersion).toBeTruthy();
    expect(change.routes).toHaveLength(1);
    expect(systemRoutes[change.routes[0]].terminals).toContain(change.first);
    // One boat, back and forth, in order.
    const minutes = change.weekdays.flat().map((time) => {
      expect(time).toMatch(/^\d{1,2}:\d\d$/);
      const [hours, minute] = time.split(':').map(Number);
      return (hours * 60) + minute;
    });
    minutes.slice(1).forEach((time, index) => expect(time).toBeGreaterThan(minutes[index]));
  });
});

describe('Fares', () => {
  test('every route has fares, is free, or says why not', () => {
    expect(Object.keys(systemFares).sort()).toEqual(Object.keys(systemRoutes).sort());
  });

  test.each(Object.entries(systemFares))('%s\'s are sourced, dated and match its feed', (routeId, fares) => {
    expect([fares.groups, fares.free, fares.none].filter(Boolean)).toHaveLength(1);
    expect(fares.source.name).toBeTruthy();
    expect(fares.checked).toMatch(/^20\d\d-\d\d-\d\d$/);
    expect(Date.parse(fares.checked)).toBeLessThanOrEqual(Date.now() + (24 * 60 * 60 * 1000));
    const feed = systemFeeds[systemRoutes[routeId].system];
    for (const feedRoute of Object.keys(fares.feed || {})) {
      expect([].concat(feed.routes[feedRoute])).toContain(routeId);
    }
    expect(faresThatDiffer(routeId, systemTimetables[systemRoutes[routeId].system])).toEqual([]);

    const served = faresFor(routeId, systemTimetables[systemRoutes[routeId].system]);
    if (!fares.groups) {
      expect(served).toBeNull();
      return;
    }
    expect(served.SourceURL).toMatch(/^https:/);
    expect(served.Groups.length).toBeGreaterThan(0);
    for (const group of served.Groups) {
      expect(group.Title).toBeTruthy();
      expect(group.Items.length).toBeGreaterThan(0);
      expect(duplicates(group.Items.map((item) => item.Label))).toEqual([]);
      for (const {Label, Amount} of group.Items) {
        expect(Label).toBeTruthy();
        expect(Amount).toBeGreaterThanOrEqual(0);
        // Whole cents, and no slipped decimal point.
        expect(Math.abs((Amount * 100) - Math.round(Amount * 100))).toBeLessThan(1e-6);
        expect(Amount).toBeLessThan(100);
      }
    }
    // Every fare the feed should have is one that's listed.
    const listed = served.Groups.flatMap((group) => group.Items.map((item) => item.Amount));
    for (const price of Object.values(fares.feed || {})) expect(listed).toContain(price);
  });
});

describe.each(systemIds)('%s with no boat seen', (systemId) => {
  const timetable = systemTimetables[systemId];
  const routeIds = routesOf(systemId);
  // The bundled timetable's last two weeks, so this doesn't depend on today's date.
  const days = Array.from({length: 14}, (_, index) => addDays(timetable.validThru, index - 14));

  beforeEach(() => resetSystemState());

  test('every sailing is served, with a run for its schedule path', () => {
    for (const day of days) {
      const runs = runsOnDay(timetable, routeIds, day);
      for (const routeId of routeIds) {
        expect(runs[routeId].map((sailing) => [sailing.departure, sailing.from]).sort())
            .toEqual(sailingsOnDay(timetable, routeId, day).map((sailing) => [sailing.departure, sailing.from]).sort());
        expect(runs[routeId].every((sailing) => sailing.run > 0)).toBe(true);
      }
    }
  });

  test('ports list every scheduled sailing\'s run, today and tomorrow', () => {
    const noon = (Date.parse(`${days[0]}T20:00:00Z`)) / 1000;
    const {vessels, schedules} = buildSystemData(noon);
    expect(vessels.filter((vessel) => routeIds.includes(vessel.OpRouteAbbrev[0]))).toEqual([]);
    const data = Object.fromEntries(routeIds.map((routeId) => [routeId, structuredClone(systemRouteFTData[routeId])]));
    applyScheduleRuns(data, noon);
    for (const routeId of routeIds) {
      for (const port of Object.values(data[routeId].portData)) {
        const times = schedules[routeId].TerminalCombos.find((combo) => combo.DepartingTerminalID === port.TerminalID).Times;
        const listed = port.PortScheduleRuns.map(([departure]) => `/Date(${departure * 1000}-0000)/`);
        for (const {DepartingTime, IsCancelled} of times) {
          // Every sailing that runs has a run; every cancelled one is listed as cancelled instead.
          expect(listed.includes(DepartingTime)).toBe(!IsCancelled);
          const cancelled = port.PortCancelledDepartures.map((departure) => `/Date(${departure * 1000}-0000)/`);
          expect(cancelled.includes(DepartingTime)).toBe(Boolean(IsCancelled));
        }
      }
    }
  });

  test('its reference schedule has the exact departures of every day ahead, and none after it runs out', () => {
    const ahead = days.slice(5);
    const noon = gtfsInstant(ahead[0], 12 * 3600, timetable.timeZone);
    for (const routeId of routeIds) {
      const {DatedDepartures} = buildSystemReferenceSchedule(routeId, noon);
      expect(Object.keys(DatedDepartures)).toEqual(systemRoutes[routeId].terminals);
      for (const terminal of systemRoutes[routeId].terminals) {
        const expected = [...ahead, timetable.validThru].flatMap((day) => sailingsOnDay(timetable, routeId, day))
            .filter((sailing) => sailing.from === terminal).map((sailing) => sailing.departure);
        expect(DatedDepartures[terminal]).toEqual(expected);
      }
    }
  });

  test('its reference schedule leaves from its ports by the names the app looks for', () => {
    const noon = (Date.parse(`${days[0]}T20:00:00Z`)) / 1000;
    for (const routeId of routeIds) {
      const labels = systemRoutes[routeId].terminals.map((abbrev) => systemTerminals[abbrev].label);
      const reference = buildSystemReferenceSchedule(routeId, noon);
      for (const group of reference.SailingGroups) {
        // The app takes the first port (west/north first) whose name is in the description, so "Seattle"
        // can't come before "West Seattle", nor "San Francisco" before "South San Francisco".
        const found = labels.find((label) => group.SailingDescription.toLowerCase().includes(label.toLowerCase()));
        expect([routeId, `Leave ${found}`]).toEqual([routeId, group.SailingDescription]);
      }
    }
  });
});

describe('Tides and sky', () => {
  test.each([...Object.entries(tideStations), ...Object.entries(skyPlaces)])('%s has its place and zone', (_, resource) => {
    expect(resource.label).toBeTruthy();
    expect(() => new Intl.DateTimeFormat('en-US', {timeZone: resource.timeZone})).not.toThrow();
    expect(resource.id || Number.isFinite(resource.latitude)).toBeTruthy();
  });
});
