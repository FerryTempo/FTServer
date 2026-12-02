/**
 * Boats of the systems in src/systems. `slot` is the boat's VesselPosition (boatData `boat<slot>`), fixed
 * per boat: these systems publish no boat assignments. VesselIDs are 9000+ so they never meet WSF's.
 * MMSIs are from public AIS registries (MarineTraffic, VesselFinder, MyShipTracking), checked 2026-11-29.
 * Kitsap's boats are matched by the name Kitsap's realtime feed gives them (`feedId`, an abbreviation such as
 * "LdySwft"; others by their name's letters in order) and keep to their class's routes (`routes`). Commander and
 * Enetai, which run Southworth, aren't in that feed (2026-12-02: no Southworth sailing had a boat): their AIS is
 * (MMSIs from VesselFinder, 2026-12-02).
 */
const FAST = ['kff-br', 'kff-ki', 'kff-so'];
const FOOT = ['kff-po', 'kff-an'];
const GGF_FAST = ['ggf-la'];
const GGF_SPAULDING = ['ggf-sa', 'ggf-ti', 'ggf-an'];
const SFB = ['sfb-oak', 'sfb-ala', 'sfb-oa', 'sfb-so', 'sfb-sa', 'sfb-vj', 'sfb-mi', 'sfb-hb', 'sfb-ri', 'sfb-se'];

export const systemFleets = {
  kcwt: [
    {name: 'Doc Maynard', vesselId: 9077, mmsi: 338224000, slot: 1},
    {name: 'Sally Fox', vesselId: 9076, mmsi: 338790000, slot: 2},
    {name: 'Spirit of Kingston', vesselId: 9073, mmsi: 338754000, slot: 3},
  ],
  kff: [
    {name: 'Rich Passage 1', vesselId: 9201, slot: 1, routes: FAST},
    {name: 'Reliance', vesselId: 9202, slot: 2, feedId: 'Relnce', routes: FAST},
    {name: 'Lady Swift', vesselId: 9203, slot: 3, feedId: 'LdySwft', routes: FAST},
    {name: 'Finest', vesselId: 9204, slot: 4, feedId: 'Finest', routes: FAST},
    {name: 'Commander', vesselId: 9205, mmsi: 368206360, slot: 5, routes: FAST},
    {name: 'Enetai', vesselId: 9206, mmsi: 368151810, slot: 6, routes: FAST},
    {name: 'Solano', vesselId: 9207, slot: 7, feedId: 'Solano', routes: FAST},
    {name: 'Waterman', vesselId: 9208, slot: 1, routes: FOOT},
    {name: 'Carlisle II', vesselId: 9209, slot: 2, routes: FOOT},
    {name: 'Admiral Pete', vesselId: 9210, slot: 3, feedId: 'AdmPete', routes: FOOT},
  ],
  // San Francisco Bay Ferry's 18 boats (sfbayferry.com/meet-our-fleet, 2026-11-30), named in 511's feed by their
  // full names, and the Short Hop's water shuttle, Woodstock (not on that page; named in 511's feed, docked at
  // Jack London Square's shuttle dock, 2026-12-01), which runs only the Short Hop. MMSIs (AIS, the backup to 511) where
  // VesselFinder lists the boat as a passenger ship of its class's size (2026-11-30); the rest have none found.
  sfb: [
    {name: 'Dorado', mmsi: 368248520, vesselId: 9301, slot: 1, routes: SFB},
    {name: 'Delphinus', vesselId: 9302, slot: 2, routes: SFB},
    {name: 'Karl', mmsi: 368395270, vesselId: 9303, slot: 3, routes: SFB},
    {name: 'Zalophus', mmsi: 368434280, vesselId: 9304, slot: 4, routes: SFB},
    {name: 'Pyxis', mmsi: 368053730, vesselId: 9305, slot: 5, routes: SFB},
    {name: 'Vela', vesselId: 9306, slot: 6, routes: SFB},
    {name: 'Lyra', mmsi: 368088610, vesselId: 9307, slot: 7, routes: SFB},
    {name: 'Hydrus', mmsi: 367765240, vesselId: 9308, slot: 8, routes: SFB},
    {name: 'Cetus', mmsi: 367786010, vesselId: 9309, slot: 9, routes: SFB},
    {name: 'Argo', mmsi: 368018070, vesselId: 9310, slot: 10, routes: SFB},
    {name: 'Carina', mmsi: 368063440, vesselId: 9311, slot: 11, routes: SFB},
    {name: 'Gemini', vesselId: 9312, slot: 12, routes: SFB},
    {name: 'Pisces', vesselId: 9313, slot: 13, routes: SFB},
    {name: 'Taurus', vesselId: 9314, slot: 14, routes: SFB},
    {name: 'Scorpio', vesselId: 9315, slot: 15, routes: SFB},
    {name: 'Peralta', vesselId: 9316, slot: 16, routes: SFB},
    {name: 'Intintoli', vesselId: 9317, slot: 17, routes: SFB},
    {name: 'Mare Island', vesselId: 9318, slot: 18, routes: SFB},
    {name: 'Woodstock', vesselId: 9319, slot: 1, routes: ['sfb-sh']},
  ],
  // Golden Gate Ferry (goldengate.org/ferry/fleet-status, 2026-11-30): the high-speed catamarans on Larkspur, the
  // Spaulding class on Sausalito, Tiburon and Angel Island. Positions from AIS only (it publishes none);
  // MMSIs from Wikipedia and VesselFinder, checked 2026-11-30. Golden Gate was WSF's Chinook.
  ggf: [
    {name: 'Del Norte', vesselId: 9401, mmsi: 366990520, slot: 1, routes: GGF_FAST},
    {name: 'Golden Gate', vesselId: 9402, mmsi: 366778450, slot: 2, routes: GGF_FAST},
    {name: 'Mendocino', vesselId: 9403, mmsi: 366970020, slot: 3, routes: GGF_FAST},
    {name: 'Napa', vesselId: 9404, mmsi: 366771550, slot: 4, routes: GGF_FAST},
    {name: 'Marin', vesselId: 9405, mmsi: 366969980, slot: 1, routes: GGF_SPAULDING},
    {name: 'San Francisco', vesselId: 9406, mmsi: 366963980, slot: 2, routes: GGF_SPAULDING},
    {name: 'Sonoma', vesselId: 9407, mmsi: 366969970, slot: 3, routes: GGF_SPAULDING},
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
