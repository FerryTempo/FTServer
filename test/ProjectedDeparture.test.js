import {projectedDeparture} from '../src/ProjectedDeparture.js';

// Seattle-Bainbridge, 25 December 2026, as the live server had it at 2:33 pm: Wenatchee left Seattle's 2:10
// 11 minutes late, due in at 2:53, and the app projected its 3:00 from Bainbridge to leave at 3:08.
const threePm = 1798239600;
const now = threePm - 27 * 60;
const minutes = (count) => count * 60;

function route(boat = {}) {
  const row = (scheduled, position, departed = null) => ({
    ScheduledDeparture: scheduled, VesselPosition: position, State: departed ? 'departed' : 'upcoming',
    ActualDeparture: departed, DepartureDelay: departed && departed - scheduled,
  });
  return {
    defaultCrossingSeconds: 2100,
    boatData: {
      boat2: {
        VesselPosition: 2, InService: true, OnDuty: true, AtDock: false, Direction: 'WN', ArrivedDock: null,
        ScheduledDeparture: 1798236600, ETA: 1798239180, CrossingTimeWeekAverage: 1911, StopTimerAverage: 1140,
        ...boat,
      },
    },
    portData: {
      portWN: {PortSailingStates: [row(1798236600, 1, 1798236761), row(threePm, 2), row(threePm + minutes(55), 1)]},
      portES: {PortSailingStates: [row(1798236600, 2, 1798237254), row(threePm + minutes(50), 2)]},
    },
  };
}

describe('projectedDeparture', () => {
  test('the late boat\'s next sailing, as the app projects it', () => {
    expect(projectedDeparture(route(), 'ES', threePm, now)).toBe(threePm + minutes(8));
  });

  test('its following sailing, less what faster crossings win back', () => {
    expect(projectedDeparture(route(), 'WN', threePm + minutes(50), now)).toBe(threePm + minutes(55));
  });

  test('docked, by when it got in', () => {
    const docked = {AtDock: true, ETA: null, ArrivedDock: 1798239180 + 90, ScheduledDeparture: threePm, Direction: 'ES'};
    expect(projectedDeparture(route(docked), 'ES', threePm, threePm - minutes(4))).toBe(threePm + minutes(9));
  });

  test('none on time, for a sailing with no boat, or once it has left', () => {
    expect(projectedDeparture(route({ETA: 1798236600 + 2100}), 'ES', threePm, now)).toBeNull();
    const data = route();
    data.portData.portWN.PortSailingStates[1].VesselPosition = null;
    expect(projectedDeparture(data, 'ES', threePm, now)).toBeNull();
    expect(projectedDeparture(route(), 'ES', 1798236600, now)).toBeNull();
    expect(projectedDeparture(undefined, 'ES', threePm, now)).toBeNull();
  });

  test('none with less than a minute to go: it would only say "now"', () => {
    const docked = {AtDock: true, ETA: null, ArrivedDock: 1798239180, ScheduledDeparture: threePm, Direction: 'ES'};
    expect(projectedDeparture(route(docked), 'ES', threePm, threePm + minutes(12) + 30)).toBeNull();
  });
});
