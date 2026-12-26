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
export const INHG_PER_HPA = 0.029529983071445;
