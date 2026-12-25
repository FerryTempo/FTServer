/**
 * Seasons.js
 * ============
 * When the solstices and equinoxes fall, for any year from 2000 to 3000, so there is no table to run out.
 * Jean Meeus, Astronomical Algorithms (2nd ed.), chapter 27. Accurate to about a minute.
 */

// Mean Julian date by season: polynomial in millennia since 2000 (table 27.B).
const MEAN_JDE = {
  march: [2451623.80984, 365242.37404, 0.05169, -0.00411, -0.00057],
  june: [2451716.56767, 365241.62603, 0.00325, 0.00888, -0.00030],
  september: [2451810.21715, 365242.01767, -0.11575, 0.00337, 0.00078],
  december: [2451900.05952, 365242.74049, -0.06223, -0.00823, 0.00032],
};

// Periodic terms: amplitude, phase and rate in degrees (table 27.C).
const PERIODIC_TERMS = [
  [485, 324.96, 1934.136], [203, 337.23, 32964.467], [199, 342.08, 20.186], [182, 27.85, 445267.112],
  [156, 73.14, 45036.886], [136, 171.52, 22518.443], [77, 222.54, 65928.934], [74, 296.72, 3034.906],
  [70, 243.58, 9037.513], [58, 119.81, 33718.147], [52, 297.17, 150.678], [50, 21.02, 2281.226],
  [45, 247.54, 29929.562], [44, 325.15, 31555.956], [29, 60.93, 4443.417], [18, 155.12, 67555.328],
  [17, 288.79, 4562.452], [16, 198.04, 62894.029], [14, 199.76, 31436.921], [12, 95.39, 14577.848],
  [12, 287.11, 31931.756], [12, 320.81, 34777.259], [9, 227.73, 1222.114], [8, 15.45, 16859.074],
];

const UNIX_EPOCH_JD = 2440587.5;
const MS_PER_DAY = 86400000;
// Dynamical time runs about this far ahead of UTC (32.184 s plus 37 leap seconds since 2017).
const DYNAMICAL_TIME_OFFSET_MS = 69184;

const cosDegrees = (degrees) => Math.cos(degrees * Math.PI / 180);

/**
 * The moment a season starts.
 * @param {number} year - Calendar year, 2000 to 3000.
 * @param {string} season - 'march', 'june', 'september' or 'december'.
 * @return {Date} The equinox or solstice.
 */
export function getSeasonStart(year, season) {
  const millennia = (year - 2000) / 1000;
  const mean = MEAN_JDE[season].reduce((sum, coefficient, power) => sum + (coefficient * (millennia ** power)), 0);
  const centuries = (mean - 2451545) / 36525;
  const w = (35999.373 * centuries) - 2.47;
  const lambda = 1 + (0.0334 * cosDegrees(w)) + (0.0007 * cosDegrees(2 * w));
  const periodic = PERIODIC_TERMS.reduce((sum, [a, b, c]) => sum + (a * cosDegrees(b + (c * centuries))), 0);
  const julianDate = mean + (0.00001 * periodic / lambda);
  return new Date(((julianDate - UNIX_EPOCH_JD) * MS_PER_DAY) - DYNAMICAL_TIME_OFFSET_MS);
}
