/**
 * One-way fares for each route in src/systems (SystemFares.js there serves them). Prices are the source's own,
 * read on `checked`: never from memory, worked out or guessed. A route has one of:
 * - `groups`: what the app's Tickets panel lists, by title, as [label, dollars], with an optional `note`.
 * - `free: true`: no fare at all (the app's setting says so to riders).
 * - `none`: why its fares can't be listed. The panel then shows none.
 * `feed` gives the adult fare the timetable feed should have for each of its routes: if it differs, the fares
 * aren't served and the owner is told. Checked again at least every six months (src/attention).
 */
const CHECKED = '2026-12-01';

const metro = (page) => ({
  name: 'King County Metro',
  url: `https://kingcounty.gov/en/dept/metro/travel-options/water-taxi/${page}`,
});
const kitsap = {name: 'Kitsap Transit', url: 'https://www.kitsaptransit.com/fares'};
const goldenGate = {name: 'Golden Gate Ferry', url: 'https://www.goldengate.org/ferry/fares/'};
const sf511 = {name: '511.org', url: 'https://511.org'};

const waterTaxi = (page, feedRoute, {cash, orca, reduced}) => ({
  source: metro(page),
  checked: CHECKED,
  feed: {[feedRoute]: cash},
  groups: [{title: 'One Way', items: [
    ['Adult, ORCA', orca],
    ['Adult, Cash or Ticket', cash],
    ['ORCA LIFT', 1],
    ['Senior (65+) or Disabled, with RRFP', reduced],
    ['Youth (18 and Under)', 0],
  ]}],
  note: 'RRFP: Regional Reduced Fare Permit. No extra charge for bicycles or pets.',
});

const KITSAP_NOTE = 'Reduced fares need a Medicare card or a Regional Reduced Fare Permit.';
const kitsapItems = (full, reduced) => [['Full Fare', full], ['Reduced Fare', reduced], ['Youth (18 and Under)', 0]];
const kitsapFast = (eastbound, westbound) => ({
  source: kitsap,
  checked: CHECKED,
  feed: {[eastbound]: 2, [westbound]: 13},
  groups: [
    {title: 'To Seattle', items: kitsapItems(2, 1)},
    {title: 'From Seattle', items: kitsapItems(13, 6.5)},
  ],
  note: `${KITSAP_NOTE} Transfers and Puget Passes aren't accepted.`,
});
const kitsapFoot = (feedRoute) => ({
  source: kitsap,
  checked: CHECKED,
  feed: {[feedRoute]: 2},
  groups: [{title: 'One Way', items: kitsapItems(2, 1)}],
  note: KITSAP_NOTE,
});

// 511 gives one price per route, without saying for whom or how it's paid. (The operator's website refuses
// automated reading, 2026-12-01.)
const bayFerry = (feedRoute, price) => ({
  source: sf511,
  checked: CHECKED,
  feed: {[feedRoute]: price},
  groups: [{title: 'One Way', items: [['Listed Fare', price]]}],
  note: '511 lists one fare for this route. Others may apply, by rider and how you pay: see San Francisco Bay Ferry. ' +
    'Data provided by 511.org.',
});
const TWO_PRICES = '511 has both its route\'s fare and a lower one within its zone, and doesn\'t say which applies.';

const goldenGateFares = ({paper, clipper, reduced, start}, note = '') => ({
  source: goldenGate,
  checked: CHECKED,
  groups: [{title: 'One Way', items: [
    ['Adult, Clipper or Contactless Card', clipper],
    ['Adult, Paper Ticket', paper],
    ['Youth (5–18)', reduced],
    ['Senior (65+)', reduced],
    ['Disabled or Medicare', reduced],
    ['Clipper START', start],
    ['Child (4 and Under), 2 per Full-Fare Adult', 0],
  ]}],
  note: `${note}Contactless cards pay the adult fare.`,
});

export const systemFares = {
  'kcwt-ws': waterTaxi('west-seattle', '100336', {cash: 6.25, orca: 5.25, reduced: 2.5}),
  'kcwt-vi': waterTaxi('vashon', '100337', {cash: 7, orca: 6, reduced: 3}),

  'sif': {free: true, checked: CHECKED, source: {name: 'the owner (NYC DOT\'s site refuses automated reading)'}},

  'kff-br': kitsapFast('400', '403'),
  'kff-ki': kitsapFast('401', '404'),
  'kff-so': kitsapFast('402', '405'),
  'kff-po': kitsapFoot('500'),
  'kff-an': kitsapFoot('501'),

  'sfb-oak': bayFerry('OA', 5.1),
  'sfb-ala': bayFerry('OA', 5.1),
  'sfb-oa': {none: TWO_PRICES, checked: CHECKED, source: sf511},
  'sfb-so': bayFerry('SSF', 7.6),
  'sfb-sa': bayFerry('SSF', 7.6),
  'sfb-vj': bayFerry('VJO', 10),
  'sfb-mi': {none: TWO_PRICES, checked: CHECKED, source: sf511},
  'sfb-hb': bayFerry('HB', 5.1),
  'sfb-ri': bayFerry('RCH', 5.2),
  'sfb-se': bayFerry('SEA', 5.1),
  'sfb-sh': {free: true, checked: CHECKED, source: sf511, feed: {OAS: 0}},

  'ggf-la': goldenGateFares({paper: 14, clipper: 9.5, reduced: 7, start: 4.75},
      'The Giants ferry to Oracle Park is $16.50, sold separately. '),
  'ggf-sa': goldenGateFares({paper: 14, clipper: 8.5, reduced: 7, start: 4.25}),
  'ggf-ti': goldenGateFares({paper: 14, clipper: 8.5, reduced: 7, start: 4.25}),
  'ggf-an': goldenGateFares({paper: 15.5, clipper: 10, reduced: 8, start: 5.75},
      'Includes the park entrance fee. Buy round trip: no tickets are sold on Angel Island. '),
};
