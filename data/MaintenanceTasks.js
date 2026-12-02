/**
 * Things to do that the server can't check for itself (src/attention), shown on its home page, which
 * a scheduled task in the Claude app reads. This file and the page are public: nothing private, and no
 * detail about security work. `due` is 'YYYY-MM-DD' (Pacific), or null for no date. Remove a task when it's done.
 */
export const maintenanceTasks = [
  // aisstream.io/documentation, read 2026-12-01: "will be deprecated and shut down on December 31, 2026 (UTC)".
  {
    id: 'ais-replacement',
    text: 'Replace AIS Stream, which shuts down December 31, 2026 (UTC): Golden Gate and Staten Island get every live ' +
      'position from it, and San Francisco Bay Ferry and Kitsap\'s Southworth boats some',
    due: '2026-12-14',
  },
  {
    id: '511-launch-documentation',
    text: 'Send 511 screenshots of the app and its credit within 30 days of launching the San Francisco systems ' +
      '(set this date at launch)',
    due: null,
  },
  {
    id: 'kitsap-southworth-feed',
    text: 'Ask Kitsap Transit to put Commander and Enetai (Southworth) in its GTFS-realtime vehicle feed; ' +
      'until then their positions come from AIS only',
    due: null,
  },
  {id: '511-rate-limit', text: 'Ask 511 for a higher rate limit, then set SF511_POSITIONS_SECONDS', due: null},
  {id: 'firebase-maintenance', text: 'Firebase maintenance', due: null},
];
