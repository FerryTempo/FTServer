/**
 * Service changes an operator posts but its feeds don't have: cancelled service, and temporary timetables
 * (src/systems/ServiceChanges.js applies them). Each is what the operator's own page says, read on `checked`:
 * never from memory or a news story. Fields:
 * - `routes`, `from` and `until` (sailing days, inclusive; `until` null while there's no end date).
 * - `cancelled: true`: every sailing on the routes. Or `cancelledTimes`: only those leaving each terminal at these
 *   times ({terminal: ['14:30']}); the rest keep their trips, which the live feed names. Or `weekdays`: the Monday to Friday timetable that replaces
 *   the route's on days it runs, as rows of [departs its first terminal, arrives, departs the second, arrives]
 *   (one boat), and only while the timetable is `feedVersion`: a newer one is the operator's own.
 * - `title` and `text`: the route alert riders see. `source` is the page; `watch` is text on it that's there
 *   while the change is (checked hourly: the owner is told when it goes, and nothing is lifted by itself).
 * - `kitsapAlerts`: IDs of Kitsap's own rider alerts (KitsapFeed.js) this one replaces, so riders see one.
 * - `recheck`: when to read it again by. Remove the change when it's over.
 * This file is public.
 */
const footFerry = {name: 'Kitsap Transit', url: 'https://www.kitsaptransit.com/service/foot-ferry'};
const kingstonFastFerry = {
  name: 'Kitsap Transit',
  url: 'https://www.kitsaptransit.com/service/category/ferries/kingston-fast-ferry-temporary-schedule-jan-2027',
};

export const serviceChanges = [
  {
    id: 'annapolis-out-of-service',
    routes: ['kf-an'],
    from: '2026-11-02',
    until: null,
    cancelled: true,
    title: 'All Annapolis sailings are cancelled',
    text: 'Until further notice, due to mechanical issues. Port Orchard has extra weekday sailings.',
    source: footFerry,
    watch: 'All Annapolis Ferry sailings are canceled until further notice',
    kitsapAlerts: ['be98370a-c1a3-47da-a653-961cd4a7d7f8'],
    checked: '2026-12-28',
    recheck: '2027-01-11',
  },
  {
    id: 'port-orchard-temporary-weekdays',
    routes: ['kf-po'],
    from: '2026-11-02',
    until: null,
    feedVersion: 'S1000070',
    // Port Orchard to Bremerton, then Bremerton to Port Orchard (terminals BFF and POR).
    first: 'POR',
    weekdays: [
      ['4:25', '4:42', '4:45', '4:57'],
      ['5:00', '5:07', '5:10', '5:17'],
      ['5:20', '5:27', '5:30', '5:37'],
      ['5:40', '5:47', '5:50', '5:57'],
      ['6:00', '6:07', '6:10', '6:17'],
      ['6:20', '6:27', '6:30', '6:37'],
      ['6:40', '6:47', '6:50', '6:57'],
      ['7:00', '7:12', '7:15', '7:27'],
      ['7:30', '7:42', '7:45', '7:57'],
      ['8:00', '8:12', '8:15', '8:27'],
      ['8:30', '8:42', '8:45', '8:57'],
      ['9:00', '9:12', '9:15', '9:27'],
      ['9:30', '9:42', '9:45', '9:57'],
      ['10:00', '10:12', '10:15', '10:27'],
      ['10:30', '10:42', '10:45', '10:57'],
      ['11:00', '11:12', '11:15', '11:27'],
      ['11:30', '11:42', '11:45', '11:57'],
      ['12:00', '12:12', '12:15', '12:27'],
      ['12:30', '12:42', '12:45', '12:57'],
      ['13:00', '13:12', '13:15', '13:27'],
      ['13:30', '13:42', '13:45', '13:57'],
      ['14:00', '14:12', '14:15', '14:27'],
      ['14:30', '14:37', '14:40', '14:47'],
      ['14:50', '14:57', '15:00', '15:07'],
      ['15:10', '15:17', '15:20', '15:27'],
      ['15:30', '15:37', '15:40', '15:47'],
      ['15:50', '15:57', '16:00', '16:07'],
      ['16:10', '16:17', '16:20', '16:27'],
      ['16:30', '16:42', '16:45', '16:57'],
      ['17:00', '17:12', '17:15', '17:27'],
      ['17:30', '17:42', '17:45', '17:57'],
      ['18:00', '18:12', '18:15', '18:27'],
      ['18:30', '18:42', '18:45', '18:57'],
      ['19:00', '19:12', '19:15', '19:27'],
      ['19:30', '19:42', '19:45', '19:57'],
      ['20:00', '20:12', '20:15', '20:27'],
      ['20:30', '20:42', '21:00', '21:12'],
    ],
    title: 'Temporary weekday schedule',
    text: 'Port Orchard has extra weekday sailings, at new times, while the Annapolis ferry is out of service. ' +
      'It has no backup boat until further notice.',
    source: footFerry,
    watch: 'Temporary schedule while the Annapolis Ferry is out of service',
    kitsapAlerts: ['ab58a683-2300-4398-ae53-8da35828d10e'],
    checked: '2026-12-28',
    recheck: '2027-01-11',
  },
  {
    id: 'kingston-dock-damage',
    routes: ['kf-ki'],
    from: '2026-12-20',
    until: '2027-01-04',
    cancelled: true,
    title: 'No Kingston Fast Ferry until January 5',
    text: 'A storm damaged the Kingston dock. Service resumes Tuesday, January 5, from the Washington State Ferries ' +
      'dock in Kingston, on a temporary schedule.',
    source: kingstonFastFerry,
    watch: 'will operate an alternate schedule out of Washington State Ferries',
    checked: '2027-01-01',
    recheck: '2027-01-04',
  },
  {
    id: 'kingston-temporary-dock',
    routes: ['kf-ki'],
    from: '2027-01-05',
    kitsapAlerts: ['528396e8-61d8-4b47-822f-ff584dce1fd1'],
    until: null,
    // The usual timetable without one round trip: every other time is the same.
    cancelledTimes: {P50: ['10:45'], KFF: ['14:30']},
    title: 'Board at the state ferry dock in Kingston',
    text: 'Until Kitsap Transit\'s dock is repaired. The 10:45 AM from Seattle and 2:30 PM from Kingston are ' +
      'cancelled. There is no backup boat.',
    source: kingstonFastFerry,
    watch: 'will operate an alternate schedule out of Washington State Ferries',
    checked: '2027-01-01',
    recheck: '2027-01-08',
  },
];
