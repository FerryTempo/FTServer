/**
 * Fares for the app's Tickets panel (data/systems/SystemFares.js), checked against the timetable feed's own.
 */
import {systemFares} from '../../data/systems/SystemFares.js';

/**
 * Where a timetable's fares differ from the ones listed: the feed's routes whose prices don't include ours.
 * A feed without a route's fares can't be checked.
 * @param {string} routeId - System route.
 * @param {object} timetable - A timetable, with the feed's `fares` (feed route -> prices).
 * @return {Array<string>} Feed routes that differ.
 */
export function faresThatDiffer(routeId, timetable) {
  return Object.entries(systemFares[routeId]?.feed || {})
      .filter(([feedRoute, price]) => timetable.fares?.[feedRoute] && !timetable.fares[feedRoute].includes(price))
      .map(([feedRoute]) => feedRoute);
}

/**
 * A route's fares as the app shows them, or null: none listed, or the feed's have changed.
 * @param {string} routeId - System route.
 * @param {object} timetable - The timetable in use.
 * @return {object|null} {Groups: [{Title, Items: [{Label, Amount}]}], Note, SourceName, SourceURL, Checked}.
 */
export function faresFor(routeId, timetable) {
  const fares = systemFares[routeId];
  if (!fares?.groups || faresThatDiffer(routeId, timetable).length) return null;
  return {
    Groups: fares.groups.map(({title, items}) => ({
      Title: title,
      Items: items.map(([label, amount]) => ({Label: label, Amount: amount})),
    })),
    Note: fares.note || null,
    SourceName: fares.source.name,
    SourceURL: fares.source.url,
    Checked: fares.checked,
  };
}
