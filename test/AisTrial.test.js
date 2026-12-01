import {CLASS_B_TYPES, getTrials, recordTrial, trialBoats, trialReport} from '../src/systems/AisTrial.js';
import {getBoatMMSIList} from '../src/RouteUtilities.js';
import {systemFleets} from '../data/systems/SystemFleets.js';

const message = (mmsi, type, time = '2026-12-01 19:40:05.123456789 +0000 UTC') => ({MessageType: type,
  MetaData: {MMSI: Number(mmsi), ShipName: 'SAMMY J   ', time_utc: time},
  Message: {[type]: {UserID: Number(mmsi), Valid: true, Latitude: 37.8, Longitude: -122.38, Sog: 21.5}}});
const [sammyJ] = trialBoats;

describe('AIS trial', () => {
  test('reads Class A and both Class B reports', () => {
    for (const type of ['PositionReport', ...CLASS_B_TYPES]) {
      expect(trialReport(message(sammyJ.mmsi, type))).toEqual({mmsi: sammyJ.mmsi, type, lat: 37.8, lon: -122.38,
        speed: 21.5, valid: true, shipName: 'SAMMY J', time: Date.UTC(2026, 11, 1, 19, 40, 5) / 1000});
    }
  });

  test('leaves every other boat alone', () => {
    const ours = [...getBoatMMSIList(), ...Object.values(systemFleets).flat().map((boat) => boat.mmsi).filter(Boolean)];
    for (const mmsi of ours) expect(trialReport(message(mmsi, 'PositionReport'))).toBeNull();
    expect(trialReport({})).toBeNull();
  });

  test('its boats fit the subscription (200 nine-character MMSIs)', () => {
    const ours = [...getBoatMMSIList(), ...Object.values(systemFleets).flat().map((boat) => boat.mmsi).filter(Boolean)];
    expect(ours.length + trialBoats.length).toBeLessThanOrEqual(200);
    for (const {mmsi} of trialBoats) expect(mmsi).toMatch(/^\d{9}$/);
  });

  test('counts every report and logs one a minute', () => {
    for (const second of ['00', '30', '59']) {
      recordTrial(trialReport(message(sammyJ.mmsi, CLASS_B_TYPES[0], `2026-12-01 19:40:${second} +0000 UTC`)));
    }
    recordTrial(trialReport(message(sammyJ.mmsi, CLASS_B_TYPES[0], '2026-12-01 19:41:00 +0000 UTC')));
    const trial = getTrials().boats.find((boat) => boat.mmsi === sammyJ.mmsi);
    expect(trial.counts).toEqual({[CLASS_B_TYPES[0]]: 4});
    expect(trial.log).toHaveLength(2);
  });
});
