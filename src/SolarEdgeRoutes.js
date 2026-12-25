/**
 * SolarEdgeRoutes.js
 * ==================
 * The solar endpoints: readings for Bluebird Village, and the pages where the site owner approves access.
 */
import express from 'express';
import validator from 'validator';

const COOKIE_NAME = 'solaredge_approval';
const CALLBACK_PATH = '/solaredge/callback';

function getCookie(request, name) {
  const cookies = (request.headers.cookie || '').split(';').map((cookie) => cookie.trim().split('='));
  return cookies.find(([key]) => key === name)?.[1];
}

function sendPage(response, status, paragraphs) {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');  // the callback's address holds a one-time code
  response.status(status).type('html').send('<!DOCTYPE html><html lang="en"><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Bluebird Village solar</title>' +
    `<body style="font-family: sans-serif; max-width: 40em; margin: 2em auto; padding: 0 1em">` +
    `<h1>Bluebird Village solar</h1>${paragraphs.map((text) => `<p>${text}</p>`).join('')}`);
}

/**
 * @param {SolarEdge|null} solarEdge - Null when it isn't set up.
 * @return {object} Express router. Mount it at /, after the /debug password check.
 */
export function createSolarEdgeRouter(solarEdge) {
  const router = express.Router();

  router.get('/api/v1/solar/bluebird', (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (!solarEdge) {
      response.status(503).type('text').send('Solar is not set up.');
      return;
    }
    response.json(solarEdge.getReadings());
  });

  router.get('/debug/solaredge', (request, response) => {
    if (!solarEdge) {
      sendPage(response, 200, ['Not set up. Set SOLAREDGE_CLIENT_ID, SOLAREDGE_CLIENT_SECRET, SOLAREDGE_SITE_ID and ' +
        'SOLAREDGE_REDIRECT_URL.']);
      return;
    }
    const approved = solarEdge.isApproved();
    sendPage(response, 200, [
      approved ? 'SolarEdge access is approved.' : '<strong>SolarEdge access is not approved yet.</strong>',
      `Readings: ${validator.escape(JSON.stringify(solarEdge.getReadings()))}`,
      ...(solarEdge.lastError ? [`Last error: ${validator.escape(solarEdge.lastError)}`] : []),
      ...(solarEdge.config.tokenPath ? [] :
        ['<strong>STATE_DIR is not set, so the next restart will lose the approval.</strong>']),
      `<a href="/debug/solaredge/approve">${approved ? 'Approve again' : 'Approve access'}</a>`,
    ]);
  });

  router.get('/debug/solaredge/approve', (request, response) => {
    if (!solarEdge) {
      response.redirect('/debug/solaredge');
      return;
    }
    const {url, state} = solarEdge.startApproval();
    response.cookie(COOKIE_NAME, state, {
      httpOnly: true,
      sameSite: 'lax',  // sent when SolarEdge redirects back
      secure: solarEdge.config.redirectUrl.startsWith('https:'),
      path: CALLBACK_PATH,
      maxAge: 15 * 60 * 1000,
    });
    response.redirect(url);
  });

  // Outside /debug, because it is the address registered with SolarEdge. The cookie check keeps strangers out.
  router.get(CALLBACK_PATH, async (request, response) => {
    if (!solarEdge) {
      sendPage(response, 503, ['Solar is not set up.']);
      return;
    }
    response.clearCookie(COOKIE_NAME, {path: CALLBACK_PATH});
    try {
      await solarEdge.finishApproval(request.query, getCookie(request, COOKIE_NAME));
    } catch (error) {
      sendPage(response, 400, [`Access was not approved. ${validator.escape(error.message)}`,
        '<a href="/debug/solaredge">Back</a>']);
      return;
    }
    await solarEdge.poll();
    sendPage(response, 200, ['SolarEdge access is approved. You can close this page.',
      '<a href="/debug/solaredge">See the readings</a>']);
  });

  return router;
}
