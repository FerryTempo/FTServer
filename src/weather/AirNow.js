/**
 * The US AQI from the EPA's AirNow, as measured by a city's own monitor. AirNow publishes one public file an hour with
 * every US monitor, so no key is needed. The Ketchum and Bremerton monitors measure fine particles (PM2.5), which
 * covers smoke, but not ozone. Readings are preliminary.
 * https://docs.airnowapi.org/docs/HourlyAQObsFactSheet.pdf
 */
import { request } from './Http.js';

const HOUR = 3600;
// AirNow's file store. The double slash belongs to the address.
const FILES = 'https://s3-us-west-1.amazonaws.com//files.airnowtech.org/airnow';
// A monitor sometimes skips an hour or two. Hours are counted from their start, and appear 15 to 45 minutes after
// their end.
const MAX_HOURS_BACK = 4;
// A file is about 1 MB. One still missing a monitor is read again, but only this often and while it's recent.
const REREAD_SECONDS = HOUR / 2;
const REREAD_HOURS_BACK = 2;

function fileUrl(hour) {
  const [day, time] = new Date(hour * 1000).toISOString().split('T');
  const date = day.replaceAll('-', '');
  return `${FILES}/${date.slice(0, 4)}/${date}/HourlyAQObs_${date}${time.slice(0, 2)}.dat`;
}

/** The PM2.5 AQI by monitor, for the monitors that have one. */
export function parseHourlyFile(text, monitors) {
  const lines = text.split('\n');
  const cells = (line) => line.trim().replace(/^"|"$/g, '').split('","');
  const header = cells(lines[0]);
  const [idColumn, aqiColumn] = [header.indexOf('AQSID'), header.indexOf('PM25_AQI')];
  if (idColumn === -1 || aqiColumn === -1) throw new Error('Unknown AirNow file format');
  const readings = {};
  for (const monitor of monitors) {
    const line = lines.find((candidate) => candidate.startsWith(`"${monitor}"`));
    const value = line ? cells(line)[aqiColumn] : '';
    if (/^\d+$/.test(value)) readings[monitor] = Number(value);
  }
  return readings;
}

export default class AirNow {
  /**
   * @param {object[]} cities - Every city is read from one download.
   * @param {Function} requestFn - async (url) => Response (tests).
   */
  constructor(cities, requestFn = request) {
    this.monitors = cities.map(({airMonitor}) => airMonitor);
    this.request = requestFn;
    this.hours = new Map();
    this.inFlight = null;
  }

  /** Read the newest hours until every monitor has a reading. An hour that is complete isn't read again. */
  async refresh(now) {
    const thisHour = Math.floor(now / HOUR) * HOUR;
    for (const hour of this.hours.keys()) {
      if (hour < thisHour - (MAX_HOURS_BACK * HOUR)) this.hours.delete(hour);
    }
    let error = null;
    for (let back = 1; back <= MAX_HOURS_BACK; back++) {
      const hour = thisHour - (back * HOUR);
      const read = this.hours.get(hour);
      const isComplete = () => this.monitors.every((monitor) => monitor in (this.hours.get(hour)?.readings ?? {}));
      const isDue = !read || (back <= REREAD_HOURS_BACK && now - read.at >= REREAD_SECONDS);
      if (!isComplete() && isDue) {
        try {
          const text = await (await this.request(fileUrl(hour))).text();
          this.hours.set(hour, {at: now, readings: parseHourlyFile(text, this.monitors)});
        } catch (caught) {
          if (caught.status !== 404) error = caught;
        }
      }
      if (isComplete()) break;
    }
    return error;
  }

  async getAqi(city, now) {
    this.inFlight ??= this.refresh(now).finally(() => {
      this.inFlight = null;
    });
    const error = await this.inFlight;
    const newest = [...this.hours.keys()].sort((a, b) => b - a)
        .find((hour) => city.airMonitor in this.hours.get(hour).readings);
    if (newest === undefined) throw error ?? new Error(`No recent reading from AirNow monitor ${city.airMonitor}`);
    return this.hours.get(newest).readings[city.airMonitor];
  }
}
