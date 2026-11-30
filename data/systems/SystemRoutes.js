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
  // Kitsap Transit (its docks beside WSF's Bremerton, Kingston and Southworth terminals, named apart from
  // them so WSF's route-by-terminal-name lookup never matches them; Seattle is the Water Taxi's Pier 50).
  BFF: {label: 'Bremerton', TerminalName: 'Bremerton Fast Ferry', TerminalAbbrev: 'BFF', TerminalID: 9201,
    lat: 47.561679, lon: -122.622932},
  KFF: {label: 'Kingston', TerminalName: 'Kingston Fast Ferry', TerminalAbbrev: 'KFF', TerminalID: 9202,
    lat: 47.793988, lon: -122.495485},
  SFF: {label: 'Southworth', TerminalName: 'Southworth Fast Ferry', TerminalAbbrev: 'SFF', TerminalID: 9203,
    lat: 47.51289, lon: -122.495953},
  POR: {label: 'Port Orchard', TerminalName: 'Port Orchard Foot Ferry', TerminalAbbrev: 'POR', TerminalID: 9204,
    lat: 47.542937, lon: -122.635648},
  ANN: {label: 'Annapolis', TerminalName: 'Annapolis Foot Ferry', TerminalAbbrev: 'ANN', TerminalID: 9205,
    lat: 47.549414, lon: -122.616345},
};

/** Routes: west/north terminal first; path from it to the east/south terminal (Kitsap's from its GTFS shapes). */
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
  'kff-br': {
    system: 'kff',
    timeZone: 'America/Los_Angeles',
    routeName: 'Bremerton / Seattle',
    defaultCrossingSeconds: 1800,
    maxBoatSlots: 3,
    terminals: ['BFF', 'P50'],
    path: [
      [47.561679, -122.622932], [47.557829, -122.6175], [47.557887, -122.612608], [47.558901, -122.610108],
      [47.582258, -122.578079], [47.592808, -122.555254], [47.592823, -122.550759], [47.591513, -122.546939],
      [47.573029, -122.53543], [47.566929, -122.524941], [47.565904, -122.518584], [47.568192, -122.508232],
      [47.572448, -122.496086], [47.573265, -122.490525], [47.58769, -122.448119], [47.601022, -122.396638],
      [47.60182, -122.389299], [47.602531, -122.35105], [47.601183, -122.338923],
    ],
  },
  'kff-ki': {
    system: 'kff',
    timeZone: 'America/Los_Angeles',
    routeName: 'Kingston / Seattle',
    defaultCrossingSeconds: 2340,
    maxBoatSlots: 3,
    terminals: ['KFF', 'P50'],
    path: [
      [47.793988, -122.495485], [47.793229, -122.491579], [47.787083, -122.477521], [47.784499, -122.465573],
      [47.780141, -122.457755], [47.773764, -122.441839], [47.770021, -122.435584], [47.763034, -122.42857],
      [47.75314, -122.428307], [47.733041, -122.435991], [47.720902, -122.437051], [47.702839, -122.441269],
      [47.668508, -122.451588], [47.654362, -122.448921], [47.640339, -122.437138], [47.626558, -122.418593],
      [47.617168, -122.396081], [47.605198, -122.360376], [47.602306, -122.341782], [47.601183, -122.338923],
    ],
  },
  'kff-so': {
    system: 'kff',
    timeZone: 'America/Los_Angeles',
    routeName: 'Southworth / Seattle',
    defaultCrossingSeconds: 1560,
    maxBoatSlots: 3,
    terminals: ['SFF', 'P50'],
    path: [
      [47.51289, -122.495953], [47.517907, -122.491213], [47.53131, -122.47261], [47.546456, -122.457074],
      [47.575907, -122.431442], [47.589947, -122.416036], [47.598687, -122.395007], [47.600105, -122.38475],
      [47.601183, -122.338923],
    ],
  },
  'kff-po': {
    system: 'kff',
    timeZone: 'America/Los_Angeles',
    routeName: 'Bremerton / Port Orchard',
    defaultCrossingSeconds: 720,
    maxBoatSlots: 3,
    terminals: ['BFF', 'POR'],
    path: [[47.562118, -122.623921], [47.554482, -122.624349], [47.542937, -122.635648]],
  },
  'kff-an': {
    system: 'kff',
    timeZone: 'America/Los_Angeles',
    routeName: 'Bremerton / Annapolis',
    defaultCrossingSeconds: 300,
    maxBoatSlots: 3,
    terminals: ['BFF', 'ANN'],
    path: [[47.562118, -122.623921], [47.55454, -122.61724], [47.549414, -122.616345]],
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
  kff: 'Kitsap Fast Ferries',
};

/**
 * The system a route belongs to.
 * @param {string} routeId - Route abbreviation (or WSF route group).
 * @return {string} 'wsf', 'kcwt' or 'sif'.
 */
export function routeSystemId(routeId) {
  return systemRoutes[routeId]?.system || 'wsf';
}
