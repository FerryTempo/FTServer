/**
 * MET Norway's Locationforecast (api.met.no): free, for any use with credit (CC BY 4.0), no key. Outside the Nordic
 * countries it runs on the European model (ECMWF), so it doesn't fail together with weather.gov.
 * https://docs.api.met.no/doc/TermsOfService
 */
import { request } from './Http.js';
import SourceCache from './SourceCache.js';
import {
  CONDITION, INHG_PER_HPA, MM_PER_INCH, celsiusToFahrenheit, cloudCondition, estimateSnowDepth,
} from './Conditions.js';

const HOUR = 3600;
const MPH_PER_MPS = 2.236936;
const SYMBOL_CONDITIONS = [
  [/thunder/, CONDITION.THUNDERSTORM],
  [/snow|sleet/, CONDITION.SNOW],
  [/rain/, CONDITION.RAIN],
  [/fog/, CONDITION.FOG],
];

/** The hourly steps from the current hour on. */
function hoursFrom(timeseries, now) {
  const hours = timeseries
      .map(({time, data}) => ({at: Date.parse(time) / 1000, ...data}))
      .filter(({at, next_1_hours: nextHour}) => nextHour && at > now - HOUR);
  if (hours.length < 24 || hours[0].at > now || hours[23].at - hours[0].at !== 23 * HOUR) {
    throw new Error('MET Norway forecast does not cover the next 24 hours');
  }
  return hours;
}

export default class MetNorway {
  /** @param {Function} requestFn - async (url, headers) => Response (tests). */
  constructor(requestFn = request) {
    this.request = requestFn;
    this.forecasts = new SourceCache(HOUR / 2, 12 * HOUR);
  }

  /** The hourly forecast. Its terms ask not to repeat a request before the last answer expires. */
  async getHours(city, now) {
    const timeseries = await this.forecasts.get(city.cityName, async (previous) => {
      const response = await this.request('https://api.met.no/weatherapi/locationforecast/2.0/complete' +
        `?lat=${city.latitude.toFixed(4)}&lon=${city.longitude.toFixed(4)}&altitude=${city.altitude}`,
      previous?.lastModified ? {'If-Modified-Since': previous.lastModified} : {});
      const expires = Date.parse(response.headers.get('expires')) / 1000;
      return {
        value: response.status === 304 ? previous.value : (await response.json()).properties.timeseries,
        lastModified: response.headers.get('last-modified') ?? previous?.lastModified,
        freshUntil: Math.max(Number.isFinite(expires) ? expires : 0, now + (HOUR / 2)),
      };
    }, now);
    return hoursFrom(timeseries, now);
  }

  async getConditions(city, now) {
    const hours = await this.getHours(city, now);
    const {details} = hours[0].instant;
    const symbol = hours[0].next_1_hours.summary.symbol_code;
    const match = SYMBOL_CONDITIONS.find(([pattern]) => pattern.test(symbol));
    // The amounts are melted water, whatever falls. Only the hours with snow or sleet count.
    const snowfall = hours.slice(0, 24)
        .filter((hour) => /snow|sleet/.test(hour.next_1_hours.summary.symbol_code))
        .reduce((sum, hour) => sum + estimateSnowDepth(hour.next_1_hours.details.precipitation_amount,
            hour.instant.details.air_temperature), 0);
    return {
      temp: celsiusToFahrenheit(details.air_temperature),
      feels_like: Number.isFinite(details.apparent_air_temperature) ?
        celsiusToFahrenheit(details.apparent_air_temperature) : null,
      humidity: details.relative_humidity,
      wind_speed: details.wind_speed * MPH_PER_MPS,
      condition: match ? match[1] : cloudCondition(details.cloud_area_fraction),
      cloudCover: details.cloud_area_fraction,
      snowfall: snowfall / MM_PER_INCH,
      snowIn24: snowfall > 0,
    };
  }

  /** The pressure, and whether it will rise (1) or fall (-1) over the next 6 hours: it has no past readings. */
  async getPressure(city, now) {
    const hours = await this.getHours(city, now);
    const at = (index) => hours[index].instant.details.air_pressure_at_sea_level;
    return {pressure: at(0) * INHG_PER_HPA, pressureTrend: Math.sign(at(6) - at(0))};
  }

  /** The UV index under a clear sky. */
  async getClearSkyUvi(city, now) {
    return (await this.getHours(city, now))[0].instant.details.ultraviolet_index_clear_sky;
  }
}
