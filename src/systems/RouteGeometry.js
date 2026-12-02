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
