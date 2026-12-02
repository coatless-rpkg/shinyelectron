'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const { createFeedServer, plainName } = require('../../inst/electron/tools/update-feed-server');
const SCRIPT = require.resolve('../../inst/electron/tools/update-feed-server');

// A temp tree: <root>/feed/latest.yml, <root>/feed/sub/, <root>/secret.txt
function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-server-test-'));
  const feed = path.join(root, 'feed');
  fs.mkdirSync(path.join(feed, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(feed, 'latest.yml'), 'version: 2.0.0\n');
  fs.writeFileSync(path.join(feed, 'sub', 'inner.yml'), 'inner\n');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'secret\n');
  return { root, feed };
}

// Starts the server in-process, runs fn(port), and always closes it.
async function withServer(feed, fn) {
  const server = createFeedServer(feed);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await fn(server.address().port, server);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Sends the path exactly as given (http.request does not normalize it).
function rawGet(port, rawPath, method = 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    req.end();
  });
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

// Starts the command; resolves with the child and its printed address.
function startCommand(args) {
  const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let out = '';
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const address = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no address printed')), 5000);
    child.stdout.on('data', (d) => {
      out += d;
      const nl = out.indexOf('\n');
      if (nl >= 0) { clearTimeout(timer); resolve(out.slice(0, nl).replace(/\r$/, '')); }
    });
    child.once('exit', () => { clearTimeout(timer); resolve(null); });
  });
  return { child, exited, address, stderr: () => err };
}

// A child that died early must fail as "no address", not as new URL(null).
function assertAddress(line) {
  assert.ok(typeof line === 'string' && line.length > 0, 'no address was printed');
}

function withTimeout(promise, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

test('serves a file in the folder and ignores the query string', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      const res = await rawGet(port, '/latest.yml?noCache=abc');
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body, 'version: 2.0.0\n');
      assert.strictEqual(res.headers['content-length'], String(Buffer.byteLength('version: 2.0.0\n')));
      const plain = await rawGet(port, '/latest.yml');
      assert.strictEqual(plain.status, 200);
      const escaped = await rawGet(port, '/latest%2Eyml');
      assert.strictEqual(escaped.status, 200);
    });
  } finally { cleanup(root); }
});

test('answers 404 for a missing file, a folder, and paths outside the folder', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      const paths = [
        '/missing.yml', '/sub', '/sub/', '/sub/inner.yml', '/', '',
        '/../secret.txt', '/%2F..%2Fsecret.txt', '/..%5Csecret.txt',
        '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/%2E%2E%2Fsecret.txt',
        '/..%2fsecret.txt', '/..%2Fsecret.txt', '/.', '/..', '/%2e', '/%2e%2e',
        '/sub%2Finner.yml', '/sub%5Cinner.yml', '/%5Clatest.yml',
        '/%5C..%5Csecret.txt', '/%252e%252e%252fsecret.txt', '/..%252fsecret.txt',
        '/%c0%ae%c0%ae/secret.txt', '/%2e%2e%5csecret.txt', '//latest.yml/', '//secret.txt',
        '/latest.yml%00', '/latest.yml%00.txt', '/%00', '/latest.yml/', '/latest.yml/..',
        '/latest.yml:stream', '/latest.yml::$DATA', '/C:/Windows/win.ini', '/C:secret.txt',
        '/' + path.join(root, 'secret.txt').split(path.sep).join('/'),
        '/' + encodeURIComponent(path.join(root, 'secret.txt'))
      ];
      for (const p of paths) {
        const res = await rawGet(port, p);
        assert.ok([404, 400].includes(res.status), `${JSON.stringify(p)} gave ${res.status}`);
        assert.notStrictEqual(res.body, 'secret\n', `${JSON.stringify(p)} leaked the secret`);
        assert.notStrictEqual(res.body, 'inner\n', `${JSON.stringify(p)} leaked a subfolder file`);
      }
      // The clear-cut ones are 404, not merely refused.
      for (const p of ['/missing.yml', '/sub', '/', '/../secret.txt', '/%2F..%2Fsecret.txt', '/..%5Csecret.txt']) {
        assert.strictEqual((await rawGet(port, p)).status, 404, p);
      }
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
    });
  } finally { cleanup(root); }
});

test('does not serve a symbolic link that leads out of the folder', async (t) => {
  const { root, feed } = makeFixture();
  try {
    try {
      fs.symlinkSync(path.join(root, 'secret.txt'), path.join(feed, 'link.txt'));
      fs.symlinkSync(root, path.join(feed, 'linkdir'), 'junction');
    } catch (e) {
      t.skip(`cannot create symbolic links here: ${e.code}`);
      return;
    }
    await withServer(feed, async (port) => {
      assert.strictEqual((await rawGet(port, '/link.txt')).status, 404);
      assert.strictEqual((await rawGet(port, '/linkdir/secret.txt')).status, 404);
      assert.strictEqual((await rawGet(port, '/linkdir')).status, 404);
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
    });
  } finally { cleanup(root); }
});

test('serves a symbolic link that stays inside the folder', async (t) => {
  const { root, feed } = makeFixture();
  try {
    try {
      fs.symlinkSync('latest.yml', path.join(feed, 'alias.yml'));
    } catch (e) {
      t.skip(`cannot create symbolic links here: ${e.code}`);
      return;
    }
    await withServer(feed, async (port) => {
      const res = await rawGet(port, '/alias.yml');
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body, 'version: 2.0.0\n');
    });
  } finally { cleanup(root); }
});

test('works when the folder itself is reached through a symbolic link', async (t) => {
  const { root, feed } = makeFixture();
  try {
    const viaLink = path.join(root, 'feed-link');
    try {
      fs.symlinkSync(feed, viaLink, 'junction');
    } catch (e) {
      t.skip(`cannot create symbolic links here: ${e.code}`);
      return;
    }
    await withServer(viaLink, async (port) => {
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
      assert.strictEqual((await rawGet(port, '/../secret.txt')).status, 404);
    });
  } finally { cleanup(root); }
});

test('answers 400 for a malformed escape and keeps serving', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      assert.strictEqual((await rawGet(port, '/%E0%A4%A')).status, 400);
      assert.strictEqual((await rawGet(port, '/%')).status, 400);
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
    });
  } finally { cleanup(root); }
});

test('answers 405 for a method other than GET', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
        assert.strictEqual((await rawGet(port, '/latest.yml', method)).status, 405, method);
      }
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
    });
  } finally { cleanup(root); }
});

test('does not handle Range requests: the whole file is answered', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      const res = await new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/latest.yml', headers: { Range: 'bytes=0-3' }, agent: false }, (r) => {
          let body = '';
          r.on('data', (c) => { body += c; });
          r.on('end', () => resolve({ status: r.statusCode, body }));
        }).on('error', reject);
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body, 'version: 2.0.0\n');
    });
  } finally { cleanup(root); }
});

test('the command prints its address, binds to loopback and exits when its input closes', async () => {
  const { root, feed } = makeFixture();
  const { child, exited, address } = startCommand([feed]);
  try {
    const line = await address;
    assertAddress(line);
    assert.match(line, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const res = await withTimeout(fetch(line + 'latest.yml'), 5000, 'fetch');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(await res.text(), 'version: 2.0.0\n');
    const pid = child.pid;
    child.stdin.end();
    const result = await withTimeout(exited, 5000, 'exit');
    assert.strictEqual(result.code, 0);
    assert.strictEqual(pidAlive(pid), false, 'the process is gone');
    await assert.rejects(withTimeout(fetch(line + 'latest.yml'), 5000, 'fetch after exit'));
  } finally {
    child.kill();
    await withTimeout(exited, 5000, 'cleanup exit');
    cleanup(root);
  }
});

test('the command is not reachable on another interface address', async (t) => {
  const { root, feed } = makeFixture();
  const { child, exited, address } = startCommand([feed]);
  try {
    const line = await address;
    assertAddress(line);
    const port = Number(new URL(line).port);
    const others = Object.values(os.networkInterfaces()).flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal);
    if (others.length === 0) { t.skip('no non-loopback IPv4 address on this machine'); return; }
    const refused = await new Promise((resolve) => {
      const socket = net.connect({ host: others[0].address, port });
      socket.setTimeout(3000, () => { socket.destroy(); resolve('timeout'); });
      socket.on('connect', () => { socket.destroy(); resolve('connected'); });
      socket.on('error', (e) => resolve(e.code));
    });
    assert.notStrictEqual(refused, 'connected');
  } finally {
    child.kill();
    await withTimeout(exited, 5000, 'cleanup exit');
    cleanup(root);
  }
});

// Reads from a socket until the text seen so far contains `needle`.
function readUntil(socket, needle, ms = 5000) {
  return withTimeout(new Promise((resolve, reject) => {
    let seen = '';
    const onData = (d) => {
      seen += d;
      if (seen.includes(needle)) { socket.off('data', onData); resolve(seen); }
    };
    socket.on('data', onData);
    socket.once('error', reject);
    socket.once('close', () => reject(new Error('socket closed early')));
  }), ms, `reading ${JSON.stringify(needle)}`);
}

function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

test('the command exits quickly even with a request in flight when input closes', async () => {
  const { root, feed } = makeFixture();
  const { child, exited, address } = startCommand([feed]);
  let socket;
  try {
    const line = await address;
    assertAddress(line);
    const port = Number(new URL(line).port);
    socket = await connect(port);
    socket.on('error', () => {});
    // One complete request first, so the server has surely read from this socket.
    socket.write(`GET /latest.yml HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    await readUntil(socket, 'version: 2.0.0\n');
    // Then a request whose headers never finish.
    socket.write(`GET /latest.yml HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Slow: `);
    const pid = child.pid;
    child.stdin.end();
    const result = await withTimeout(exited, 5000, 'exit with request in flight');
    assert.strictEqual(result.code, 0);
    assert.strictEqual(pidAlive(pid), false);
  } finally {
    if (socket) socket.destroy();
    child.kill();
    await withTimeout(exited, 5000, 'cleanup exit');
    cleanup(root);
  }
});

test('the command exits when its input closes while a response is still streaming', async () => {
  const { root, feed } = makeFixture();
  fs.writeFileSync(path.join(feed, 'big.bin'), Buffer.alloc(16 * 1024 * 1024));
  const { child, exited, address } = startCommand([feed]);
  let socket;
  try {
    const line = await address;
    assertAddress(line);
    const port = Number(new URL(line).port);
    socket = await connect(port);
    socket.on('error', () => {});
    socket.write(`GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
    // Data is flowing once the first chunk arrives; then stop reading so the response stalls.
    await withTimeout(new Promise((resolve) => socket.once('data', resolve)), 5000, 'first chunk');
    socket.pause();
    child.stdin.end();
    const result = await withTimeout(exited, 5000, 'exit with a stalled response');
    assert.strictEqual(result.code, 0);
  } finally {
    if (socket) socket.destroy();
    child.kill();
    await withTimeout(exited, 5000, 'cleanup exit');
    cleanup(root);
  }
});

test('the command, started with its input already closed, exits and never succeeds without an address', async () => {
  const { root, feed } = makeFixture();
  const child = spawn(process.execPath, [SCRIPT, feed], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  try {
    const pid = child.pid;
    const code = await withTimeout(exited, 5000, 'exit');
    assert.strictEqual(pidAlive(pid), false, 'the process is gone');
    const printed = /^http:\/\/127\.0\.0\.1:\d+\/$/m.test(out);
    if (code === 0) assert.ok(printed, 'status 0 without an address');
    else assert.strictEqual(code, 1);
    if (!printed) assert.notStrictEqual(err, '', 'status 1 with no message');
  } finally {
    child.kill();
    cleanup(root);
  }
});

test('the command exits with status 1 for a folder that does not exist', async () => {
  const { root } = makeFixture();
  const { child, exited, stderr } = startCommand([path.join(root, 'no-such-folder')]);
  try {
    const result = await withTimeout(exited, 5000, 'exit');
    assert.strictEqual(result.code, 1);
    assert.match(stderr(), /no-such-folder/);
  } finally {
    child.kill();
    cleanup(root);
  }
});

test('the command exits with status 1 for a path that is a file, and for no argument', async () => {
  const { root, feed } = makeFixture();
  const a = startCommand([path.join(feed, 'latest.yml')]);
  const b = startCommand([]);
  try {
    assert.strictEqual((await withTimeout(a.exited, 5000, 'exit a')).code, 1);
    assert.strictEqual((await withTimeout(b.exited, 5000, 'exit b')).code, 1);
    assert.notStrictEqual(b.stderr(), '');
  } finally {
    a.child.kill();
    b.child.kill();
    cleanup(root);
  }
});

test('plainName accepts one plain name and refuses everything else', () => {
  const accepted = [
    ['/latest.yml', 'latest.yml'], ['/latest-mac.yml', 'latest-mac.yml'],
    ['/latest-linux-arm64.yml', 'latest-linux-arm64.yml'], ['/a.b.c', 'a.b.c'],
    ['/console.yml', 'console.yml'], ['/COM10', 'COM10'], ['/LPT0', 'LPT0'],
    ['/nullable', 'nullable'], ['/.hidden', '.hidden']
  ];
  for (const [input, expected] of accepted) {
    assert.strictEqual(plainName(input), expected, input);
  }
  const refused = [
    ['no leading slash', 'latest.yml'], ['empty', ''], ['root', '/'], ['dot', '/.'], ['dot dot', '/..'],
    ['forward slash', '/sub/inner.yml'], ['trailing slash', '/latest.yml/'], ['double slash', '//latest.yml'],
    ['parent', '/../secret.txt'], ['backslash', '/..\\secret.txt'], ['leading backslash', '/\\latest.yml'],
    ['drive', '/C:secret.txt'], ['drive path', '/C:/Windows/win.ini'], ['stream', '/latest.yml:stream'],
    ['data stream', '/latest.yml::$DATA'], ['colon', '/a:b'], ['nul byte', '/latest.yml\0'],
    ['nul byte inside', '/latest\0.yml'], ['absolute path', '/Users/me/secret.txt'],
    ['trailing dot', '/latest.yml.'], ['trailing dots', '/latest.yml..'], ['trailing space', '/latest.yml '],
    ['only a dot after slash name', '/a.'],
    ['CON', '/CON'], ['con', '/con'], ['Con', '/Con'], ['PRN', '/PRN'], ['AUX', '/aux'], ['NUL', '/NUL'],
    ['COM1', '/COM1'], ['com9', '/com9'], ['LPT1', '/LPT1'], ['lpt9', '/lpt9'],
    ['CON with extension', '/CON.txt'], ['nul with extension', '/nul.yml'],
    ['COM1 with extensions', '/com1.tar.gz'], ['AUX dot', '/AUX.'], ['CON space', '/CON ']
  ];
  for (const [why, input] of refused) {
    assert.strictEqual(plainName(input), null, `${why}: ${JSON.stringify(input)}`);
  }
});

test('answers 421 unless the Host header names this server', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', 'localhost', `127.0.0.1:${port + 1}`,
        `localhost:${port + 1}`, `localhost.example.com:${port}`, `127.0.0.1.nip.io:${port}`,
        `localhost@evil.example:${port}`, `[::1]:${port}`]) {
        const res = await rawGet(port, '/latest.yml', 'GET', { Host: host });
        assert.strictEqual(res.status, 421, `Host ${JSON.stringify(host)}`);
        assert.notStrictEqual(res.body, 'version: 2.0.0\n');
      }
      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`]) {
        const res = await rawGet(port, '/latest.yml', 'GET', { Host: host });
        assert.strictEqual(res.status, 200, `Host ${host}`);
        assert.strictEqual(res.body, 'version: 2.0.0\n');
      }
    });
  } finally { cleanup(root); }
});

test('answers 421 for a request with no Host header', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      const socket = await connect(port);
      socket.on('error', () => {});
      try {
        socket.write('GET /latest.yml HTTP/1.0\r\n\r\n');
        const seen = await readUntil(socket, '\r\n\r\n');
        assert.match(seen, /^HTTP\/1\.[01] 421 /);
      } finally { socket.destroy(); }
    });
  } finally { cleanup(root); }
});

test('answers 404, not 500, when the folder disappears while serving', async () => {
  const { root, feed } = makeFixture();
  try {
    await withServer(feed, async (port) => {
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
      fs.rmSync(feed, { recursive: true, force: true });
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 404);
    });
  } finally { cleanup(root); }
});

test('a file that cannot be read answers 404 and does not start a 200 response', async (t) => {
  const { root, feed } = makeFixture();
  const file = path.join(feed, 'locked.yml');
  try {
    fs.writeFileSync(file, 'x\n');
    fs.chmodSync(file, 0o000);
    let readable = true;
    try { fs.accessSync(file, fs.constants.R_OK); } catch (e) { readable = false; }
    if (readable) { t.skip('this account can read a file with mode 000 (root, or Windows)'); return; }
    await withServer(feed, async (port) => {
      assert.strictEqual((await rawGet(port, '/locked.yml')).status, 404);
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
    });
  } finally {
    // On Windows mode 000 makes the file read-only, which can stop its removal.
    if (fs.existsSync(file)) fs.chmodSync(file, 0o644);
    cleanup(root);
  }
});

test('a named pipe in the folder answers 404 and does not hang', async (t) => {
  if (process.platform === 'win32') { t.skip('no named pipes as files on Windows'); return; }
  const { root, feed } = makeFixture();
  try {
    const made = spawnSync('mkfifo', [path.join(feed, 'pipe.yml')]);
    if (made.status !== 0) { t.skip('mkfifo is not available'); return; }
    await withServer(feed, async (port) => {
      assert.strictEqual((await rawGet(port, '/pipe.yml')).status, 404);
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
    });
  } finally { cleanup(root); }
});

test('a client that disconnects mid-response does not stop the server serving', async () => {
  const { root, feed } = makeFixture();
  fs.writeFileSync(path.join(feed, 'big.bin'), Buffer.alloc(16 * 1024 * 1024));
  try {
    await withServer(feed, async (port) => {
      for (let i = 0; i < 20; i += 1) {
        const socket = await connect(port);
        socket.on('error', () => {});
        socket.write(`GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
        await withTimeout(new Promise((resolve) => socket.once('data', resolve)), 5000, 'first chunk');
        socket.destroy();
      }
      assert.strictEqual((await rawGet(port, '/latest.yml')).status, 200);
    });
  } finally { cleanup(root); }
});
