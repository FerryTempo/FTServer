/** The conditions Bluebird's dial shows, by number. 0 (unknown) and 8 (extreme) only come from OpenWeather. */
export const CONDITION = {
  CLEAR: 1, PARTLY_CLOUDY: 2, OVERCAST: 3, DRIZZLE: 4, RAIN: 5, THUNDERSTORM: 6, SNOW: 7, FOG: 9, SMOKE: 10,
};

/** The condition for a cloud cover in percent, with OpenWeather's limits (11 and 85). */
export function cloudCondition(cloudCover) {
  if (cloudCover < 11) return CONDITION.CLEAR;
  return cloudCover < 85 ? CONDITION.PARTLY_CLOUDY : CONDITION.OVERCAST;
}

export const celsiusToFahrenheit = (value) => (value * 9 / 5) + 32;
export const MM_PER_INCH = 25.4;

/**
 * Estimate the depth of new snow from its melted water, for sources that only forecast water. Cold snow is fluffier.
 * The ratios fit 1,574 snow days from 1990 to 2026 at four weather stations around Ketchum (NOAA GHCN-Daily): right on
 * average, and off by 1.3 inches on a typical day of 3.7.
 * @param {number} water - Melted water, in any unit.
 * @param {number} celsius - Air temperature.
 * @return {number} Depth of snow in the same unit.
 */
export function estimateSnowDepth(water, celsius) {
  if (celsius < -3) return water * 13;
  return water * (celsius < 0 ? 10 : 7);
}

export const INHG_PER_HPA = 0.029529983071445;
