/**
 * Boats of the systems in src/systems. `slot` is the boat's VesselPosition (boatData `boat<slot>`), fixed
 * per boat: these systems publish no boat assignments. VesselIDs are 9000+ so they never meet WSF's.
 * MMSIs are from public AIS registries (MarineTraffic, VesselFinder, MyShipTracking), checked 2026-11-29.
 * Kitsap's boats are matched by the name Kitsap's realtime feed gives them (`feedId`, an abbreviation such as
 * "LdySwft"; others by their name's letters in order) and keep to their class's routes (`routes`).
 */
const FAST = ['kff-br', 'kff-ki', 'kff-so'];
const FOOT = ['kff-po', 'kff-an'];

export const systemFleets = {
  kcwt: [
    {name: 'Doc Maynard', vesselId: 9077, mmsi: 338224000, slot: 1},
    {name: 'Sally Fox', vesselId: 9076, mmsi: 338790000, slot: 2},
    {name: 'Spirit of Kingston', vesselId: 9073, mmsi: 338754000, slot: 3},
  ],
  sif: [
    {name: 'SSG Michael H. Ollis', vesselId: 9101, mmsi: 368143050, slot: 1},
    {name: 'Sandy Ground', vesselId: 9102, mmsi: 368143060, slot: 2},
    {name: 'Dorothy Day', vesselId: 9103, mmsi: 368217570, slot: 3},
    {name: 'Guy V. Molinari', vesselId: 9104, mmsi: 366952790, slot: 4},
    {name: 'Sen. John J. Marchi', vesselId: 9105, mmsi: 366952870, slot: 5},
    {name: 'Spirit of America', vesselId: 9106, mmsi: 366952890, slot: 6},
    {name: 'Samuel I. Newhouse', vesselId: 9107, mmsi: 367000140, slot: 7},
  ],
  kff: [
    {name: 'Rich Passage 1', vesselId: 9201, slot: 1, routes: FAST},
    {name: 'Reliance', vesselId: 9202, slot: 2, feedId: 'Relnce', routes: FAST},
    {name: 'Lady Swift', vesselId: 9203, slot: 3, feedId: 'LdySwft', routes: FAST},
    {name: 'Finest', vesselId: 9204, slot: 4, feedId: 'Finest', routes: FAST},
    {name: 'Commander', vesselId: 9205, slot: 5, routes: FAST},
    {name: 'Enetai', vesselId: 9206, slot: 6, routes: FAST},
    {name: 'Solano', vesselId: 9207, slot: 7, feedId: 'Solano', routes: FAST},
    {name: 'Waterman', vesselId: 9208, slot: 1, routes: FOOT},
    {name: 'Carlisle II', vesselId: 9209, slot: 2, routes: FOOT},
    {name: 'Admiral Pete', vesselId: 9210, slot: 3, feedId: 'AdmPete', routes: FOOT},
  ],
};

/** Every system boat's MMSI, as strings (for AIS subscriptions). */
export function systemMMSIs(systemId) {
  return (systemFleets[systemId] || []).filter((boat) => boat.mmsi).map((boat) => String(boat.mmsi));
}

/**
 * A fleet's boat for a feed's vessel ID: its `feedId`, else the boat whose name holds the ID's letters in
 * order ("RP1" in "Rich Passage 1"). Numeric IDs (buses) never match.
 * @param {Array<object>} fleet - A system's boats.
 * @param {string} vehicleId - The feed's ID.
 * @return {object|null} The boat.
 */
export function boatForFeedId(fleet, vehicleId) {
  const id = String(vehicleId || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (id.length < 3 || /^[0-9]/.test(id)) return null;
  const exact = fleet.find((boat) => boat.feedId && boat.feedId.toLowerCase() === String(vehicleId).toLowerCase());
  if (exact) return exact;
  const inOrder = (name) => {
    let index = 0;
    for (const character of name) {
      if (character === id[index]) index++;
    }
    return index === id.length;
  };
  const matches = fleet.filter((boat) => id[0] === boat.name[0].toLowerCase() &&
    inOrder(boat.name.toLowerCase().replace(/[^a-z0-9]/g, '')));
  return matches.length === 1 ? matches[0] : null;
}
