import fetch from 'node-fetch';

// weather.gov and MET Norway both require a User-Agent that names the application and a way to reach it.
const HEADERS = {'User-Agent': 'FerryTempo (https://ferrytempo.com)'};
const TIMEOUT_MS = 20000;

/**
 * Fetch a URL. A hung request must not stay open, and an error status is thrown with its `status`.
 * @param {string} url - URL.
 * @param {object} headers - More request headers.
 * @return {Promise<Response>} The response, also for 304.
 */
export async function request(url, headers = {}) {
  const response = await fetch(url, {headers: {...HEADERS, ...headers}, signal: AbortSignal.timeout(TIMEOUT_MS)});
  if (!response.ok && response.status !== 304) {
    const error = new Error(`HTTP ${response.status} for ${url}`);
    error.status = response.status;
    throw error;
  }
  return response;
}
