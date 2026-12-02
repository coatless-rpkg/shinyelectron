'use strict';

// A small local file server for development update checks.
//
// What it serves: the regular files that sit directly in the one folder it is
// given (the feed files that electron-updater asks for, such as latest.yml),
// over plain HTTP on 127.0.0.1 only. It serves nothing else: no subfolders, no
// parent folders, and no symbolic link that leads out of the folder.
//
// What it is for: shinyelectron::run_electron_app() starts it for the length of
// one development run so the app's update check has a feed to read. Nothing is
// downloaded from it, so it has no Range handling.
//
// How it stops: R kills it when the run ends. The command also exits with
// status 0 when its standard input reaches end of file, which happens when R
// itself goes away and the operating system closes that input, so the server
// never outlives R.
//
// Usage: node update-feed-server.js <folder>
// It prints one line, http://127.0.0.1:<port>/, once it is listening.

const http = require('http');
const fs = require('fs');
const path = require('path');

function send(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

// Names Windows maps to a device whatever the extension (CON, con.txt, COM1.tar.gz).
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

// The file name a request path asks for, or null when it asks for anything but
// one plain name. The path has no query and is already percent-decoded. The
// rules hold on every platform, so behaviour does not depend on where it runs.
function plainName(decoded) {
  if (typeof decoded !== 'string' || !decoded.startsWith('/')) return null;
  const name = decoded.slice(1);
  if (name === '' || name === '.' || name === '..') return null;
  // Separators, a drive or stream colon (C:x, name::$DATA) and NUL are never
  // part of a feed file name.
  if (/[\\/:\0]/.test(name)) return null;
  // Windows drops a trailing dot or space, so "latest.yml." would be latest.yml.
  if (/[. ]$/.test(name)) return null;
  if (RESERVED_NAME.test(name)) return null;
  return name;
}

// The Host header must name this server. A web page that reaches 127.0.0.1
// through DNS rebinding sends its own host name, and is refused here.
function hostAllowed(host, port) {
  if (typeof host !== 'string') return false;
  const h = host.toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

// Opens a regular file for reading, without blocking on a named pipe. Returns
// the open handle and its size, or null for anything that is not a regular file.
async function openRegularFile(file) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0);
  const handle = await fs.promises.open(file, flags);
  try {
    const info = await handle.stat();
    if (info.isFile()) return { handle, size: info.size };
  } catch (e) {
    // fall through and close the handle
  }
  await handle.close().catch(() => {});
  return null;
}

function createFeedServer(folder) {
  return http.createServer(async (req, res) => {
    try {
      if (!hostAllowed(req.headers.host, req.socket.localPort)) {
        return send(res, 421, 'Misdirected request\n');
      }
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return send(res, 405, 'Method not allowed\n');
      }

      const raw = (req.url || '').split(/[?#]/)[0];
      let decoded;
      try {
        decoded = decodeURIComponent(raw);
      } catch (e) {
        return send(res, 400, 'Bad request\n');
      }

      const name = plainName(decoded);
      if (name === null) return send(res, 404, 'Not found\n');

      // Resolve real paths so a link that leads out of the folder is refused,
      // then open the file before any status is sent.
      let opened = null;
      try {
        const realFolder = await fs.promises.realpath(folder);
        const realFile = await fs.promises.realpath(path.join(realFolder, name));
        if (path.dirname(realFile) === realFolder) opened = await openRegularFile(realFile);
      } catch (e) {
        opened = null;
      }
      if (opened === null) return send(res, 404, 'Not found\n');

      const { handle, size } = opened;
      // The client may have gone while the file was opening.
      if (res.destroyed || size === 0) {
        await handle.close().catch(() => {});
        if (res.destroyed) return undefined;
        res.writeHead(200, { 'Content-Length': 0 });
        return res.end();
      }

      res.writeHead(200, {
        'Content-Type': name.endsWith('.yml') ? 'text/yaml; charset=utf-8' : 'application/octet-stream',
        'Content-Length': size,
        'Cache-Control': 'no-store'
      });
      // Read from the handle we sized, and no further than that size. The
      // stream closes the handle when it ends, fails or is destroyed.
      const stream = handle.createReadStream({ start: 0, end: size - 1, autoClose: true });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return undefined;
    } catch (e) {
      if (!res.headersSent) send(res, 500, 'Server error\n');
      else res.destroy();
      return undefined;
    }
  });
}

function fail(message) {
  process.stderr.write(`${message}\n`, () => process.exit(1));
}

function main() {
  const folder = process.argv[2];
  if (!folder) return fail('Usage: node update-feed-server.js <folder>');
  let isFolder = false;
  try {
    isFolder = fs.statSync(folder).isDirectory();
  } catch (e) {
    return fail(`Feed folder not found: ${folder}`);
  }
  if (!isFolder) return fail(`Not a folder: ${folder}`);

  const server = createFeedServer(folder);
  server.on('error', (err) => fail(`Could not start the feed server: ${err.message}`));
  let announced = false;
  server.listen(0, '127.0.0.1', () => {
    process.stdout.write(`http://127.0.0.1:${server.address().port}/\n`);
    announced = true;
  });

  // Stop when the process that started us lets go of our input. Exit at once:
  // waiting for open connections to finish would let a stalled request keep us alive.
  if (!process.stdin.isTTY) {
    // Input that closes before the address was printed is a failure (status 1),
    // never a success without an address. If input was closed from the start,
    // either order can happen: status 1 with no address, or status 0 after it.
    const stop = () => (announced ? process.exit(0) : fail('Input closed before the feed server was listening'));
    process.stdin.on('end', stop);
    process.stdin.on('close', stop);
    process.stdin.on('error', stop);
    process.stdin.resume();
  }
}

module.exports = { createFeedServer, plainName };

if (require.main === module) main();
