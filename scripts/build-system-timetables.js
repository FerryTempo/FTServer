/**
 * Builds data/systems/<system>-timetable.json from each system's published GTFS, for the ferry systems
 * WSDOT doesn't serve (src/systems). The server also refreshes them weekly from the feeds
 * (src/systems/TimetableRefresh.js); rerun this to update the bundled copies:
 *
 *   node scripts/build-system-timetables.js kcwt=<dir> sif=<dir> kff=<dir> sfb=<dir>
 *
 * Any of the systems, each with its unzipped feed: the URLs in src/systems/GtfsTimetableBuilder.js
 * (systemFeeds; 511's need SF511_API_KEY).
 */
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {buildTimetable, directoryReader, systemFeeds} from '../src/systems/GtfsTimetableBuilder.js';

async function main() {
  const builds = process.argv.slice(2).map((argument) => argument.split('='));
  if (!builds.length || builds.some(([systemId, dir]) => !systemFeeds[systemId] || !dir)) {
    console.error(`Usage: node scripts/build-system-timetables.js <system>=<gtfs-dir> ... (${Object.keys(systemFeeds)})`);
    process.exit(1);
  }
  const outputDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'systems');
  fs.mkdirSync(outputDir, {recursive: true});
  for (const [systemId, dir] of builds) {
    const timetable = await buildTimetable(systemId, directoryReader(dir), console.warn);
    const file = path.join(outputDir, `${systemId}-timetable.json`);
    fs.writeFileSync(file, `${JSON.stringify(timetable)}\n`);
    console.log(`${file}: ${timetable.trips.length} trips, ${Object.keys(timetable.services).length} services, ` +
      `${timetable.validFrom} to ${timetable.validThru}`);
  }
}

main();
