/**
 * Distances on the water, for the other systems (flat-earth: harbour distances).
 */

/** Kilometres between two [lat, lon] points. */
export function distanceKm([lat1, lon1], [lat2, lon2]) {
  const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const y = lat2 - lat1;
  return Math.hypot(x, y) * 111.32;
}

/** Kilometres from a [lat, lon] point to the nearest point of a path. */
export function distanceToPathKm(point, pathPoints) {
  let best = Infinity;
  for (let index = 1; index < pathPoints.length; index++) {
    const [a, b] = [pathPoints[index - 1], pathPoints[index]];
    const scale = Math.cos(a[0] * Math.PI / 180);
    const ax = a[1] * scale;
    const bx = b[1] * scale;
    const px = point[1] * scale;
    const dx = bx - ax;
    const dy = b[0] - a[0];
    const length = (dx * dx) + (dy * dy);
    const t = length ? Math.max(0, Math.min(1, (((px - ax) * dx) + ((point[0] - a[0]) * dy)) / length)) : 0;
    best = Math.min(best, distanceKm(point, [a[0] + (dy * t), (ax + (dx * t)) / scale]));
  }
  return best;
}

// No ferry here crosses faster than this (the fastest seen: Spirit of Kingston, 33 knots on West Seattle).
const TOP_FERRY_KNOTS = 40;

/**
 * The shortest crossing a route's path allows, at TOP_FERRY_KNOTS: a crossing logged faster is a mistake.
 * The timetable's crossing time is a schedule block, not a boat's speed (West Seattle's 10 minutes are
 * crossed in under 6 at 33 knots), so a fraction of it rejected real crossings.
 * @param {Array<Array<number>>} path - The route's [lat, lon] path.
 * @return {number|null} Seconds, or null without a path.
 */
export function minimumCrossingSeconds(path) {
  if (!Array.isArray(path) || path.length < 2) {
    return null;
  }
  let km = 0;
  for (let index = 1; index < path.length; index++) {
    km += distanceKm(path[index - 1], path[index]);
  }
  return Math.round(km / (TOP_FERRY_KNOTS * 1.852) * 3600);
}
