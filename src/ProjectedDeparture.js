// When a sailing still to come should really leave, from how late its boat is running: the app's own
// projection (routeTimelineProjectedCrossings and routeTimelineProjectedSailings in the app's repo), for
// what the server sends while the app is closed. Change both together, or the two will disagree.
import {departingPortKey} from './notifications/SailingPhase.js';

const minimumCatchUp = 60; // the least a late boat wins back per sailing
const minimumShown = 60; // less late, or less time to go, than this isn't worth showing

const isPending = (row) => row.State === 'upcoming' || row.State === 'boarding';

// A boat's sailings both ways, as its run or the log has them.
function boatSailings(route, position) {
  return ['ES', 'WN'].flatMap((direction) =>
    (route.portData?.[departingPortKey(direction)]?.PortSailingStates || [])
        .filter((row) => row.VesselPosition === position)
        .map((row) => ({...row, direction})),
  );
}

function liveEta(boat, now) {
  const eta = boat.ETA ?? boat.EstimatedETA;
  if (eta > now) {
    return eta;
  }
  if (boat.ArrivalTimeMinus > 0) {
    return now + boat.ArrivalTimeMinus;
  }
  const remaining = boat.CrossingTimeAverage * (1 - boat.Progress);
  return remaining > 0 ? now + remaining : null;
}

// How late the boat reaches (or reached) the dock its next sailing leaves from; else how late it last left.
function carriedDelay(boat, lastLogged, scheduledArrival, now) {
  if (!lastLogged) {
    return 0;
  }
  const arrival = boat?.AtDock === false ? liveEta(boat, now) :
    (boat?.ArrivedDock > lastLogged.ActualDeparture ? boat.ArrivedDock : null);
  return arrival ? Math.max(arrival - scheduledArrival, 0) : lastLogged.DepartureDelay ?? 0;
}

/**
 * A sailing's projected departure (epoch seconds, on the minute), or null when it's not projected to leave
 * a minute or more late, or that's less than a minute away.
 */
export function projectedDeparture(route, direction, scheduledDeparture, now) {
  const crossing = route?.defaultCrossingSeconds;
  const target = (route?.portData?.[departingPortKey(direction)]?.PortSailingStates || [])
      .find((row) => row.ScheduledDeparture === scheduledDeparture);
  if (!crossing || !target?.VesselPosition || !isPending(target)) {
    return null;
  }

  const sailings = boatSailings(route, target.VesselPosition);
  const slot = route.boatData?.[`boat${target.VesselPosition}`];
  const boat = slot && !(slot.InService && !slot.OnDuty) ? slot : null; // off duty: not on its run
  const lastLogged = sailings.filter((row) => row.ActualDeparture)
      .reduce((last, row) => (!last || row.ActualDeparture > last.ActualDeparture ? row : last), null);
  let scheduledArrival = lastLogged ?
    lastLogged.ActualDeparture - (lastLogged.DepartureDelay ?? 0) + crossing : null;
  let delay = carriedDelay(boat, lastLogged, scheduledArrival, now);
  let readyAt = Math.ceil(now / 60) * 60;

  // Its sailings from the next up to this one. One past its time still waits only if the boat is on it or
  // before it: the server keeps a sailing it never saw leave as upcoming.
  const upcoming = sailings
      .filter((row) => isPending(row) && row.ScheduledDeparture <= scheduledDeparture &&
        row.ScheduledDeparture > (lastLogged?.ActualDeparture ?? 0) &&
        (row.ScheduledDeparture > now - 60 ||
          (boat?.ScheduledDeparture && row.ScheduledDeparture >= boat.ScheduledDeparture)))
      .sort((first, second) => first.ScheduledDeparture - second.ScheduledDeparture);

  // Lateness is won back by crossing faster than the schedule, and at the dock by a stop longer than usual.
  const crossingGain = Math.max(Math.round((crossing - (boat?.CrossingTimeWeekAverage ?? crossing)) / 60) * 60, 0);
  const minimumDockGain = Math.max(minimumCatchUp - crossingGain, 0);
  const stop = boat?.StopTimerAverage > 0 ? boat.StopTimerAverage : null;
  let departure = null;
  for (const {ScheduledDeparture: scheduled} of upcoming) {
    const slack = stop && scheduledArrival ? scheduled - scheduledArrival - stop : 0;
    departure = Math.max(scheduled + Math.max(delay - Math.max(minimumDockGain, slack), 0), readyAt);
    const late = departure - scheduled;
    scheduledArrival = scheduled + crossing;
    delay = Math.max(late - crossingGain, 0);
    readyAt = departure + crossing - (late > 0 ? crossingGain : 0);
  }
  if (upcoming.at(-1)?.ScheduledDeparture !== scheduledDeparture ||
      departure - scheduledDeparture < minimumShown || departure - now < minimumShown) {
    return null;
  }
  return Math.floor(departure / 60) * 60;
}
