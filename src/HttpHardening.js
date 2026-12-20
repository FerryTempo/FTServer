/**
 * HttpHardening.js
 * ================
 * Guards that keep one request, a crawler or one bad promise from taking the server down.
 */
import crypto from 'crypto';

/**
 * Basic auth for the debug pages (/debug/*, /export). They show client IP addresses and raw feeds,
 * and some are expensive, so they aren't for the public or for crawlers.
 *
 * The password is DEBUG_PASSWORD (any user name). With it unset, the pages are closed on Render
 * (RENDER is set there) and open locally, so `npm run dev` needs no setup.
 *
 * @param {object} env - The environment, usually process.env.
 * @return {Function} Express middleware.
 */
export function requireDebugAuth(env = process.env) {
  const password = env.DEBUG_PASSWORD || '';
  const deployed = Boolean(env.RENDER);
  const expected = password ? digest(password) : null;

  return (request, response, next) => {
    response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    response.setHeader('Cache-Control', 'private, no-store');
    if (!expected) {
      if (deployed) {
        response.status(503).type('text').send('Debug pages are off until DEBUG_PASSWORD is set.');
        return;
      }
      next();
      return;
    }

    const supplied = basicAuthPassword(request.headers.authorization);
    if (supplied !== null && crypto.timingSafeEqual(digest(supplied), expected)) {
      next();
      return;
    }
    response.setHeader('WWW-Authenticate', 'Basic realm="FTServer debug", charset="UTF-8"');
    response.status(401).type('text').send('Authentication required.');
  };
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

/**
 * @param {string} header - An Authorization header.
 * @return {string|null} The password of a Basic credential, or null.
 */
export function basicAuthPassword(header) {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header || '');
  if (!match) {
    return null;
  }
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon === -1 ? null : decoded.slice(colon + 1);
}

/** Nothing here is for search engines: the API, the debug pages and firmware downloads. */
export function robotsTxt(request, response) {
  response.setHeader('Cache-Control', 'public, max-age=86400');
  response.type('text').send('User-agent: *\nDisallow: /\n');
}

/**
 * A cheap liveness check for Render's health check. It answers 200 while the process can serve
 * requests, even when WSDOT is down (a restart wouldn't fix WSDOT, and would lose the day's
 * in-memory history). How old the data is goes in the body, for monitoring.
 * @param {Function} getLastUpdate - Returns the latest snapshot's epoch seconds, or null.
 * @return {Function} Express handler.
 */
export function healthHandler(getLastUpdate) {
  return (request, response) => {
    const lastUpdate = getLastUpdate();
    response.setHeader('Cache-Control', 'no-store');
    response.json({
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime()),
      dataAgeSeconds: lastUpdate ? Math.max(0, Math.round(Date.now() / 1000) - lastUpdate) : null,
    });
  };
}

/**
 * The last Express middleware: log a thrown error and answer 500 without a stack trace (Express's
 * own handler prints the stack unless NODE_ENV is production).
 * @param {object} logger - Logger.
 * @return {Function} Express error middleware.
 */
export function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (error, request, response, next) => {
    logger.error(`${request.method} ${request.path} failed: ${error?.stack || error}`);
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.status(error?.status || error?.statusCode || 500).type('text').send('Internal server error.');
  };
}

/**
 * Since Node 15 an unhandled promise rejection ends the process, which on Render means a restart,
 * a minute of 502s and the loss of the day's in-memory history. Log it instead. An uncaught
 * exception still ends the process (its state can't be trusted), but it is logged first.
 * @param {object} logger - Logger.
 * @param {object} target - The process.
 */
export function installProcessHandlers(logger, target = process) {
  target.on('unhandledRejection', (reason) => {
    logger.error(`Unhandled promise rejection: ${reason?.stack || reason}`);
  });
  target.on('uncaughtException', (error) => {
    logger.error(`Uncaught exception, exiting: ${error?.stack || error}`);
    target.exit(1);
  });
}
