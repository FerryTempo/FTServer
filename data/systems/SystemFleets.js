/**
 * Boats of the systems in src/systems. `slot` is the boat's VesselPosition (boatData `boat<slot>`), fixed
 * per boat: these systems publish no boat assignments. VesselIDs are 9000+ so they never meet WSF's.
 * MMSIs are from public AIS registries (MarineTraffic, VesselFinder, MyShipTracking), checked 2026-11-29.
 */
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
};

/** Every system boat's MMSI, as strings (for AIS subscriptions). */
export function systemMMSIs(systemId) {
  return (systemFleets[systemId] || []).map((boat) => String(boat.mmsi));
}
