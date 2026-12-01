// Address rules the Electron shell enforces. Plain functions with no
// Electron dependency, so they can be unit tested under Node.js.

/**
 * Normalize an origin: `localhost` is written as `127.0.0.1`.
 * @param {URL} u - Parsed http or https address.
 * @returns {string} Origin such as "http://127.0.0.1:3838".
 */
function originOf(u) {
  const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
  return `${u.protocol}//${host}${u.port ? ':' + u.port : ''}`;
}

/**
 * Parse an address, or return null when it is not one.
 * @param {string} url
 * @returns {URL|null}
 */
function parse(url) {
  try {
    return new URL(url);
  } catch (e) {
    return null;
  }
}

/**
 * The origin of an http: or https: address, with localhost written as
 * 127.0.0.1.
 * @param {string} url
 * @returns {string|null} Null for any other kind of address.
 */
function appOrigin(url) {
  const u = parse(url);
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return null;
  return originOf(u);
}

function isAppOrigin(origin, appOrigins) {
  if (origin === null) return false;
  for (const o of appOrigins || []) {
    if (appOrigin(o) === origin) return true;
  }
  return false;
}

/**
 * Decide where an address belongs.
 * @param {string} url
 * @param {Iterable<string>} appOrigins - The app's own origins.
 * @returns {'internal'|'external'|'blocked'} internal: the app itself
 *   (a blob: address counts when its inner origin is the app's);
 *   external: any other http: or https: address, and mailto:, handed to
 *   the browser or mail client; blocked: everything else, never opened.
 */
function classifyUrl(url, appOrigins) {
  const u = parse(url);
  if (!u) return 'blocked';
  switch (u.protocol) {
    case 'http:':
    case 'https:':
      return isAppOrigin(originOf(u), appOrigins) ? 'internal' : 'external';
    case 'about:':
      return url === 'about:blank' || url === 'about:srcdoc' ? 'internal' : 'blocked';
    case 'blob:': {
      const inner = appOrigin(u.pathname);
      if (inner === null) return 'blocked';
      return isAppOrigin(inner, appOrigins) ? 'internal' : 'blocked';
    }
    case 'mailto:':
      return 'external';
    default:
      return 'blocked';
  }
}

/**
 * Classify a navigation started inside a frame.
 * @param {string} targetUrl - Where the frame is going.
 * @param {string} frameUrl - What the frame shows now.
 * @param {Iterable<string>} appOrigins
 * @returns {'internal'|'external'|'blocked'|'ignore'} ignore: the frame is
 *   not showing one of the app's own addresses.
 */
function classifyFrameNavigation(targetUrl, frameUrl, appOrigins) {
  if (!isAppOrigin(appOrigin(frameUrl), appOrigins)) return 'ignore';
  return classifyUrl(targetUrl, appOrigins);
}

/**
 * Whether a message came from the main frame of one of the shell's own pages.
 * @param {string|null|undefined} senderUrl - Query and fragment are ignored.
 * @param {boolean} isMainFrame
 * @param {string[]} shellPages - file: addresses of the shell pages.
 * @param {boolean} [ignoreCase=false] - Ignore letter case, as Windows does
 *   in file paths (Chromium writes the drive letter in upper case).
 * @returns {boolean}
 */
function isTrustedSender(senderUrl, isMainFrame, shellPages, ignoreCase = false) {
  if (!isMainFrame || !senderUrl) return false;
  const bare = (s) => {
    const u = parse(s);
    if (!u || u.protocol !== 'file:') return null;
    u.search = '';
    u.hash = '';
    return ignoreCase ? u.href.toLowerCase() : u.href;
  };
  const sender = bare(senderUrl);
  if (sender === null) return false;
  return (shellPages || []).some((p) => bare(p) === sender);
}

/**
 * Whether a permission request is granted. It follows the page the window
 * shows (the top-level address), not the frame that asks.
 * @param {{permission: string, topLevelUrl?: string, requestingUrl?: string,
 *   externalUrl?: string}} request
 * @param {Iterable<string>} appOrigins
 * @returns {boolean}
 */
function allowPermission(request, appOrigins) {
  const page = request.topLevelUrl || request.requestingUrl;
  if (!page) return false;
  if (request.permission === 'openExternal' &&
      classifyUrl(request.externalUrl || '', appOrigins) !== 'external') {
    return false;
  }
  const u = parse(page);
  if (u && u.protocol === 'devtools:') return true;
  return isAppOrigin(appOrigin(page), appOrigins);
}

/**
 * Whether a gone renderer deserves the recovery screen.
 * @param {string} reason - Electron's render-process-gone reason.
 * @param {boolean} isShuttingDown
 * @param {boolean} [crashScreenLoading=false] - The renderer went while the
 *   recovery screen itself was loading. Loading it again would only fail the
 *   same way, over and over.
 * @returns {boolean}
 */
function shouldShowWindowCrash(reason, isShuttingDown, crashScreenLoading = false) {
  return !isShuttingDown && !crashScreenLoading && reason !== 'clean-exit';
}

/**
 * An address short enough for a log line. A data: address can carry a whole
 * page.
 * @param {string} url
 * @param {number} [max=200]
 * @returns {string} The address, or its first `max` characters followed by
 *   a marker that says it was cut and how long it was.
 */
function shortenForLog(url, max = 200) {
  const s = String(url);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}... (cut from ${s.length} characters)`;
}

module.exports = {
  appOrigin,
  classifyUrl,
  classifyFrameNavigation,
  isTrustedSender,
  allowPermission,
  shouldShowWindowCrash,
  shortenForLog
};
