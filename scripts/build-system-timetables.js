/**
 * Builds data/systems/<system>-timetable.json from each system's published GTFS, for the ferry systems
 * WSDOT doesn't serve (src/systems). The server also refreshes them weekly from the feeds
 * (src/systems/TimetableRefresh.js); rerun this to update the bundled copies:
 *
 *   node scripts/build-system-timetables.js <kcm-gtfs-dir> <sif-gtfs-dir> <kitsap-gtfs-dir>
 *
 * Feeds (unzipped): the URLs in src/systems/GtfsTimetableBuilder.js (systemFeeds).
 */
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {buildTimetable, directoryReader} from '../src/systems/GtfsTimetableBuilder.js';

async function main() {
  const [kcmDir, sifDir, kffDir] = process.argv.slice(2);
  if (!kcmDir || !sifDir || !kffDir) {
    console.error('Usage: node scripts/build-system-timetables.js <kcm-gtfs-dir> <sif-gtfs-dir> <kitsap-gtfs-dir>');
    process.exit(1);
  }
  const outputDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'systems');
  fs.mkdirSync(outputDir, {recursive: true});
  for (const [systemId, dir] of [['kcwt', kcmDir], ['sif', sifDir], ['kff', kffDir]]) {
    const timetable = await buildTimetable(systemId, directoryReader(dir), console.warn);
    const file = path.join(outputDir, `${systemId}-timetable.json`);
    fs.writeFileSync(file, `${JSON.stringify(timetable)}\n`);
    console.log(`${file}: ${timetable.trips.length} trips, ${Object.keys(timetable.services).length} services, ` +
      `${timetable.validFrom} to ${timetable.validThru}`);
  }
}

main();
