/**
 * Visibility from NOAA's HRRR model, which reaches about 56 miles (OpenWeather, weather.gov and airports stop at 6 to
 * 10). It accounts for humidity, rain, snow and smoke. A new run comes out every hour, about 55 minutes later, and
 * looks at least 18 hours ahead, so when runs are missing an earlier one still has the current hour.
 */
import { request } from './Http.js';
import { readGrib2Points } from './Grib2.js';

const HOUR = 3600;
const METERS_PER_MILE = 1609.344;
const MAX_FORECAST_HOURS = 18;
// Two copies of the same files, at Amazon and Google.
const HOSTS = [
  'https://noaa-hrrr-bdp-pds.s3.amazonaws.com',
  'https://storage.googleapis.com/high-resolution-rapid-refresh',
];
// Keep a reading this long past its hour when neither copy can be reached.
const KEEP_SECONDS = 3 * HOUR;

const twoDigits = (value) => String(value).padStart(2, '0');

function fileUrl(host, run, forecastHour) {
  const date = new Date(run * 1000);
  const day = date.toISOString().slice(0, 10).replaceAll('-', '');
  return `${host}/hrrr.${day}/conus/hrrr.t${twoDigits(date.getUTCHours())}z.wrfsfcf${twoDigits(forecastHour)}.grib2`;
}

export default class Hrrr {
  /**
   * @param {object[]} cities - Every city is read from one download.
   * @param {Function} requestFn - async (url, headers) => Response (tests).
   */
  constructor(cities, requestFn = request) {
    this.cities = cities;
    this.request = requestFn;
    this.reading = null;
    this.inFlight = null;
  }

  /** Download only the visibility field (about 1.5 MB of 140), which the file's index locates. */
  async readFile(url) {
    const index = (await (await this.request(`${url}.idx`)).text()).trim().split('\n');
    const line = index.findIndex((entry) => entry.includes(':VIS:surface:'));
    if (line === -1) throw new Error(`No visibility in ${url}`);
    const start = Number(index[line].split(':')[1]);
    const end = line + 1 < index.length ? Number(index[line + 1].split(':')[1]) - 1 : '';
    const response = await this.request(url, {Range: `bytes=${start}-${end}`});
    // Without a partial answer this would be the whole file.
    if (response.status !== 206) throw new Error(`No partial download of ${url}`);
    return readGrib2Points(Buffer.from(await response.arrayBuffer()), this.cities);
  }

  async load(validHour) {
    const errors = [];
    for (const host of HOSTS) {
      try {
        for (let ahead = 1; ahead <= MAX_FORECAST_HOURS; ahead++) {
          try {
            const meters = await this.readFile(fileUrl(host, validHour - (ahead * HOUR), ahead));
            return {validHour, miles: meters.map((value) => value / METERS_PER_MILE)};
          } catch (error) {
            // Not published (yet): the run before it may be.
            if (error.status !== 404) throw error;
          }
        }
        throw new Error('no run covers this hour');
      } catch (error) {
        errors.push(`${host}: ${error.message}`);
      }
    }
    throw new Error(`HRRR unavailable (${errors.join('; ')})`);
  }

  /** Visibility in miles for the nearest hour. */
  async getVisibility(city, now) {
    const validHour = Math.round(now / HOUR) * HOUR;
    if (this.reading?.validHour !== validHour) {
      this.inFlight ??= this.load(validHour).finally(() => {
        this.inFlight = null;
      });
      try {
        this.reading = await this.inFlight;
      } catch (error) {
        if (!this.reading || now - this.reading.validHour > KEEP_SECONDS) throw error;
      }
    }
    return this.reading.miles[this.cities.indexOf(city)];
  }
}
