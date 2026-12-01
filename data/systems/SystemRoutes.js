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
  // San Francisco Bay Ferry (WETA). The Ferry Building's gates E, F and G are one terminal, named apart from
  // Golden Gate Ferry's gates B and C. The Short Hop's docks are beside the Oakland and Alameda terminals.
  FBG: {label: 'San Francisco', TerminalName: 'SF Ferry Building Gates E-G', TerminalAbbrev: 'FBG', TerminalID: 9301,
    lat: 37.79476, lon: -122.39125},
  OAK: {label: 'Oakland', TerminalName: 'Oakland Ferry Terminal', TerminalAbbrev: 'OAK', TerminalID: 9302,
    lat: 37.79509, lon: -122.27976},
  ALA: {label: 'Alameda', TerminalName: 'Main Street Alameda', TerminalAbbrev: 'ALA', TerminalID: 9303,
    lat: 37.79076, lon: -122.29398},
  SSF: {label: 'South San Francisco', TerminalName: 'South San Francisco Ferry Terminal', TerminalAbbrev: 'SSF',
    TerminalID: 9304, lat: 37.662676, lon: -122.377245},
  HBF: {label: 'Harbor Bay', TerminalName: 'Harbor Bay Ferry Terminal', TerminalAbbrev: 'HBF', TerminalID: 9305,
    lat: 37.7366, lon: -122.25692},
  RCH: {label: 'Richmond', TerminalName: 'Richmond Ferry Terminal', TerminalAbbrev: 'RCH', TerminalID: 9306,
    lat: 37.90951, lon: -122.35925},
  SPL: {label: 'Alameda Seaplane', TerminalName: 'Alameda Seaplane Lagoon', TerminalAbbrev: 'SPL', TerminalID: 9307,
    lat: 37.77717, lon: -122.29832},
  VJO: {label: 'Vallejo', TerminalName: 'Vallejo Ferry Terminal', TerminalAbbrev: 'VJO', TerminalID: 9308,
    lat: 38.10012, lon: -122.26263},
  MAR: {label: 'Mare Island', TerminalName: 'Mare Island Ferry Terminal', TerminalAbbrev: 'MAR', TerminalID: 9309,
    lat: 38.10127, lon: -122.26949},
  ALS: {label: 'Alameda', TerminalName: 'Alameda Short Hop Dock', TerminalAbbrev: 'ALS', TerminalID: 9310,
    lat: 37.79195, lon: -122.27845},
  JLS: {label: 'Jack London Square', TerminalName: 'Jack London Square Short Hop Dock', TerminalAbbrev: 'JLS',
    TerminalID: 9311, lat: 37.79417, lon: -122.27773},
  // Golden Gate Ferry. Its San Francisco gates (B and C) are one terminal, named apart from San Francisco Bay
  // Ferry's gates E to G.
  GGB: {label: 'San Francisco', TerminalName: 'SF Ferry Building Gates B-C', TerminalAbbrev: 'GGB', TerminalID: 9401,
    lat: 37.796227, lon: -122.393095},
  LRK: {label: 'Larkspur', TerminalName: 'Larkspur Ferry Terminal', TerminalAbbrev: 'LRK', TerminalID: 9402,
    lat: 37.944712, lon: -122.508355},
  SAU: {label: 'Sausalito', TerminalName: 'Sausalito Ferry Landing', TerminalAbbrev: 'SAU', TerminalID: 9403,
    lat: 37.856166, lon: -122.477546},
  TIB: {label: 'Tiburon', TerminalName: 'Tiburon Ferry Landing', TerminalAbbrev: 'TIB', TerminalID: 9404,
    lat: 37.872732, lon: -122.455917},
  ANG: {label: 'Angel Island', TerminalName: 'Angel Island Ferry Landing', TerminalAbbrev: 'ANG', TerminalID: 9405,
    lat: 37.868518, lon: -122.434917},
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
  'sfb-oak': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'San Francisco / Oakland',
    defaultCrossingSeconds: 1500,
    maxBoatSlots: 4,
    terminals: ['FBG', 'OAK'],
    path: [
      [37.79511, -122.39161], [37.7971, -122.3865], [37.79853, -122.33299], [37.79822, -122.32924],
      [37.79385, -122.31238], [37.79254, -122.30157], [37.79239, -122.2955], [37.79366, -122.28159],
      [37.79503, -122.27978],
    ],
  },
  'sfb-ala': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'San Francisco / Alameda',
    defaultCrossingSeconds: 1200,
    maxBoatSlots: 3,
    terminals: ['FBG', 'ALA'],
    path: [
      [37.79437, -122.39076], [37.7971, -122.3865], [37.79853, -122.33299], [37.79822, -122.32924],
      [37.79379, -122.31205], [37.7922, -122.29545], [37.79092, -122.29403],
    ],
  },
  'sfb-oa': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'Alameda / Oakland',
    defaultCrossingSeconds: 600,
    maxBoatSlots: 3,
    terminals: ['ALA', 'OAK'],
    path: [
      [37.79092, -122.29403], [37.79257, -122.29262], [37.79371, -122.28125], [37.79503, -122.27978],
    ],
  },
  'sfb-so': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'Oakland / South San Francisco',
    defaultCrossingSeconds: 2400,
    maxBoatSlots: 2,
    terminals: ['OAK', 'SSF'],
    path: [
      [37.79503, -122.27978], [37.79366, -122.28159], [37.79246, -122.30034], [37.79385, -122.31238],
      [37.79822, -122.32924], [37.79853, -122.33367], [37.79787, -122.34824], [37.79604, -122.35315],
      [37.79364, -122.35563], [37.78781, -122.35678], [37.72492, -122.34916], [37.66907, -122.36711],
      [37.66572, -122.36935], [37.6647, -122.37153], [37.66422, -122.37671], [37.66268, -122.37725],
    ],
  },
  'sfb-sa': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'Alameda / South San Francisco',
    defaultCrossingSeconds: 2400,
    maxBoatSlots: 2,
    terminals: ['ALA', 'SSF'],
    path: [
      [37.79092, -122.29403], [37.7922, -122.29545], [37.79379, -122.31205], [37.79822, -122.32924],
      [37.79853, -122.33299], [37.79787, -122.34824], [37.79604, -122.35315], [37.79364, -122.35563],
      [37.78781, -122.35678], [37.72492, -122.34916], [37.66907, -122.36711], [37.66572, -122.36935],
      [37.6647, -122.37153], [37.66422, -122.37671], [37.66268, -122.37725],
    ],
  },
  'sfb-vj': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'Vallejo / San Francisco',
    defaultCrossingSeconds: 3600,
    maxBoatSlots: 4,
    terminals: ['VJO', 'FBG'],
    path: [
      [38.09987, -122.2631], [38.09847, -122.26428], [38.09714, -122.26342], [38.09189, -122.25773],
      [38.07496, -122.24431], [38.06954, -122.24229], [38.06745, -122.24236], [38.06435, -122.24454],
      [38.06242, -122.24935], [38.06138, -122.25665], [38.06043, -122.28977], [38.05805, -122.31077],
      [38.05362, -122.32923], [38.05069, -122.33763], [38.0435, -122.35306], [38.0393, -122.36018],
      [38.02978, -122.3735], [38.01305, -122.39198], [37.97302, -122.42863], [37.96318, -122.43528],
      [37.95893, -122.43527], [37.87855, -122.40416], [37.86243, -122.39916], [37.815, -122.3912],
      [37.79855, -122.38948], [37.79437, -122.39076],
    ],
  },
  'sfb-mi': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'Mare Island / Vallejo',
    defaultCrossingSeconds: 300,
    maxBoatSlots: 2,
    terminals: ['MAR', 'VJO'],
    path: [
      [38.10136, -122.26873], [38.10132, -122.26751], [38.0995, -122.26538], [38.09987, -122.2631],
    ],
  },
  'sfb-hb': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'San Francisco / Harbor Bay',
    defaultCrossingSeconds: 1500,
    maxBoatSlots: 2,
    terminals: ['FBG', 'HBF'],
    path: [
      [37.79511, -122.39161], [37.79543, -122.389], [37.79453, -122.3857], [37.73711, -122.26159],
      [37.73606, -122.25887], [37.73653, -122.25697],
    ],
  },
  'sfb-ri': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'Richmond / San Francisco',
    defaultCrossingSeconds: 2100,
    maxBoatSlots: 3,
    terminals: ['RCH', 'FBG'],
    path: [
      [37.90947, -122.35926], [37.90774, -122.36151], [37.90439, -122.36237], [37.90281, -122.36569],
      [37.90557, -122.39102], [37.9041, -122.39576], [37.90138, -122.39708], [37.8941, -122.39699],
      [37.7995, -122.3878], [37.79706, -122.38922], [37.79511, -122.39161],
    ],
  },
  'sfb-se': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'San Francisco / Alameda Seaplane',
    defaultCrossingSeconds: 1200,
    maxBoatSlots: 3,
    terminals: ['FBG', 'SPL'],
    path: [
      [37.79437, -122.39076], [37.7953, -122.3865], [37.77606, -122.32919], [37.77478, -122.31197],
      [37.77543, -122.30799], [37.77738, -122.30387], [37.77717, -122.29832],
    ],
  },
  'sfb-sh': {
    system: 'sfb',
    timeZone: 'America/Los_Angeles',
    routeName: 'Alameda / Jack London Square',
    defaultCrossingSeconds: 420,
    maxBoatSlots: 1,
    terminals: ['ALS', 'JLS'],
    path: [
      [37.79196, -122.27846], [37.79417, -122.27773],
    ],
  },
  'ggf-la': {
    system: 'ggf',
    timeZone: 'America/Los_Angeles',
    routeName: 'Larkspur / San Francisco',
    defaultCrossingSeconds: 2100,
    maxBoatSlots: 3,
    terminals: ['LRK', 'GGB'],
    path: [
      [37.944712, -122.508355], [37.938135, -122.495407], [37.930077, -122.474441], [37.924127, -122.464991],
      [37.904186, -122.444329], [37.867317, -122.411615], [37.856306, -122.40555], [37.807138, -122.387419],
      [37.801986, -122.387582], [37.795784, -122.392389],
    ],
  },
  'ggf-sa': {
    system: 'ggf',
    timeZone: 'America/Los_Angeles',
    routeName: 'Sausalito / San Francisco',
    defaultCrossingSeconds: 1800,
    maxBoatSlots: 2,
    terminals: ['SAU', 'GGB'],
    path: [
      [37.856166, -122.477546], [37.855934, -122.472129], [37.85458, -122.468506], [37.834929, -122.427856],
      [37.824775, -122.410178], [37.812156, -122.395325], [37.806602, -122.390392], [37.801483, -122.389491],
      [37.795784, -122.392389],
    ],
  },
  'ggf-ti': {
    system: 'ggf',
    timeZone: 'America/Los_Angeles',
    routeName: 'Tiburon / San Francisco',
    defaultCrossingSeconds: 1800,
    maxBoatSlots: 2,
    terminals: ['TIB', 'GGB'],
    path: [
      [37.872732, -122.455917], [37.871164, -122.453582], [37.868859, -122.45199], [37.856282, -122.449075],
      [37.8464, -122.442768], [37.839179, -122.434266], [37.825335, -122.410532], [37.808621, -122.391536],
      [37.805718, -122.389746], [37.802482, -122.38913], [37.795784, -122.392389],
    ],
  },
  'ggf-an': {
    system: 'ggf',
    timeZone: 'America/Los_Angeles',
    routeName: 'Angel Island / San Francisco',
    defaultCrossingSeconds: 1800,
    maxBoatSlots: 2,
    terminals: ['ANG', 'GGB'],
    path: [
      [37.868518, -122.434917], [37.869194, -122.438049], [37.868904, -122.442166], [37.867377, -122.446245],
      [37.865278, -122.448697], [37.860387, -122.450058], [37.853515, -122.447536], [37.84653, -122.442743],
      [37.841723, -122.437413], [37.825245, -122.410104], [37.81007, -122.392618], [37.806887, -122.390096],
      [37.802756, -122.388912], [37.79835, -122.390477], [37.796533, -122.393763],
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

/**
 * Each system's name on the server's pages (WSF's short name, the others' operators' official names), in the
 * app's order (FerrySystems.all), grouped by state. Every other list of systems, and the routes above, follow it
 * (test/SystemRegistry.test.js; the app repository's check_system.py compares them with the app).
 */
export const systemNames = {
  wsf: 'WSF',
  kcwt: 'King County Water Taxi',
  kff: 'Kitsap Fast Ferries',
  sfb: 'San Francisco Bay Ferry',
  ggf: 'Golden Gate Ferry',
  sif: 'Staten Island Ferry',
};

/** Each system's state, as in the app. */
export const systemStates = {wsf: 'WA', kcwt: 'WA', kff: 'WA', sfb: 'CA', ggf: 'CA', sif: 'NY'};

/**
 * The system a route belongs to.
 * @param {string} routeId - Route abbreviation (or WSF route group).
 * @return {string} Its ID in systemNames.
 */
export function routeSystemId(routeId) {
  return systemRoutes[routeId]?.system || 'wsf';
}
