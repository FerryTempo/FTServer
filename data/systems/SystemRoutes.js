/**
 * Routes of the ferry systems WSDOT doesn't serve (src/systems). They join RouteFTData and
 * RoutePositionData marked with `system`, so WSF-only code (WSDOT requests, the WSF AIS worker) skips them
 * (isWsfRoute). Terminal IDs and abbreviations match the app's (FerryTempo/Systems).
 */
// `label` is the app's port label (reference schedule "Leave <label>").
const terminals = {
  // King County Water Taxi.
  SCR: {label: 'West Seattle', TerminalName: 'West Seattle', TerminalAbbrev: 'SCR', TerminalID: 9001, lat: 47.589436, lon: -122.379486},
  VSH: {label: 'Vashon', TerminalName: 'Vashon Water Taxi', TerminalAbbrev: 'VSH', TerminalID: 9002, lat: 47.510941, lon: -122.46463},
  P50: {label: 'Seattle', TerminalName: 'Seattle Pier 50', TerminalAbbrev: 'P50', TerminalID: 9003, lat: 47.601166, lon: -122.33886},
  // Staten Island Ferry.
  STG: {label: 'St. George', TerminalName: 'St. George', TerminalAbbrev: 'STG', TerminalID: 9101, lat: 40.644169, lon: -74.072201},
  WHT: {label: 'Whitehall', TerminalName: 'Whitehall', TerminalAbbrev: 'WHT', TerminalID: 9102, lat: 40.70136, lon: -74.012666},
};

/** Routes: west/north terminal first; path from it to the east/south terminal. */
export const systemRoutes = {
  'kcwt-ws': {
    system: 'kcwt',
    timeZone: 'America/Los_Angeles',
    maxBoatSlots: 3,
    routeName: 'West Seattle / Seattle',
    defaultCrossingSeconds: 600,
    terminals: ['SCR', 'P50'],
    path: [[47.589436, -122.379486], [47.601131, -122.338928], [47.601196, -122.338806]],
  },
  'kcwt-vi': {
    system: 'kcwt',
    timeZone: 'America/Los_Angeles',
    maxBoatSlots: 3,
    routeName: 'Vashon / Seattle',
    defaultCrossingSeconds: 1320,
    terminals: ['VSH', 'P50'],
    path: [
      [47.510941, -122.46463], [47.511486, -122.46463], [47.512844, -122.464394],
      [47.513809, -122.463936], [47.545342, -122.441612], [47.576599, -122.426041],
      [47.577599, -122.425247], [47.57851, -122.424263], [47.579441, -122.422935],
      [47.596233, -122.394974], [47.597061, -122.393402], [47.597752, -122.391655],
      [47.598351, -122.389481], [47.598843, -122.386902], [47.599106, -122.384033],
      [47.601131, -122.338928], [47.601166, -122.33886],
    ],
  },
  'sif': {
    system: 'sif',
    timeZone: 'America/New_York',
    routeName: 'St. George / Whitehall',
    defaultCrossingSeconds: 1500,
    maxBoatSlots: 7,
    terminals: ['STG', 'WHT'],
    path: [
      [40.644165, -74.072235], [40.645058, -74.070122], [40.645466, -74.069527],
      [40.68565, -74.032486], [40.698242, -74.013351], [40.698658, -74.012802],
      [40.699074, -74.01265], [40.700478, -74.012962],
    ],
  },
};

export const systemTerminals = terminals;

function portData(terminal) {
  return {
    TerminalName: terminal.TerminalName,
    TerminalAbbrev: terminal.TerminalAbbrev,
    TerminalID: terminal.TerminalID,
    TerminalLatitude: terminal.lat,
    TerminalLongitude: terminal.lon,
    BoatAtDock: false,
    PortStopTimer: 0,
    PortStopTimerAverage: 0,
    PortLastStop: null,
    NextScheduledDeparture: null,
    PortDepartureDelay: null,
    PortDepartureDelayAverage: null,
    PortLastDepartureDelay: null,
    PortETA: null,
    PortSailingLog: [],
  };
}

/** The routes as RouteFTData entries. */
export const systemRouteFTData = Object.fromEntries(Object.entries(systemRoutes).map(([routeId, route]) => [
  routeId,
  {
    boatData: {},
    routeID: routeId,
    system: route.system,
    defaultCrossingSeconds: route.defaultCrossingSeconds,
    ...(route.maxBoatSlots ? {maxBoatSlots: route.maxBoatSlots} : {}),
    portData: {
      portWN: portData(terminals[route.terminals[0]]),
      portES: portData(terminals[route.terminals[1]]),
    },
    RouteAlerts: [],
  },
]));

/** The routes' paths as RoutePositionData entries. */
export const systemRoutePositionData = Object.fromEntries(Object.entries(systemRoutes)
    .map(([routeId, route]) => [routeId, route.path]));

/**
 * Whether a route is WSF's (served by WSDOT and the WSF AIS worker) rather than another system's.
 * @param {string} routeId - Route abbreviation.
 * @return {boolean} True for WSF routes.
 */
export function isWsfRoute(routeId) {
  return !systemRoutes.hasOwnProperty(routeId);
}

/**
 * The time zone a route's times read in (pushes, Live Activities): its system's, else WSF's.
 * @param {string} routeId - Route abbreviation.
 * @return {string} IANA zone.
 */
export function routeTimeZone(routeId) {
  return systemRoutes[routeId]?.timeZone || 'America/Los_Angeles';
}

/** Each system's name on the server's pages (WSF's short name, the others' operators' official names). */
export const systemNames = {
  wsf: 'WSF',
  kcwt: 'King County Water Taxi',
  sif: 'Staten Island Ferry',
};

/**
 * The system a route belongs to.
 * @param {string} routeId - Route abbreviation (or WSF route group).
 * @return {string} 'wsf', 'kcwt' or 'sif'.
 */
export function routeSystemId(routeId) {
  return systemRoutes[routeId]?.system || 'wsf';
}
