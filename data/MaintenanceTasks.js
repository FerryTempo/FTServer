/**
 * Things to do that the server can't check for itself (src/attention), shown on its home page and sent to
 * the owner's phone. This file and the page are public: nothing private, and no detail about security work.
 * `due` is 'YYYY-MM-DD' (Pacific), or null for no date. Remove a task when it's done; a changed `id` alerts again.
 */
export const maintenanceTasks = [
  {
    id: '511-launch-documentation',
    text: 'Send 511 screenshots of the app and its credit within 30 days of launching the San Francisco systems ' +
      '(set this date at launch)',
    due: null,
  },
  {id: '511-rate-limit', text: 'Ask 511 for a higher rate limit, then set SF511_POSITIONS_SECONDS', due: null},
  {id: 'firebase-maintenance', text: 'Firebase maintenance', due: null},
];
