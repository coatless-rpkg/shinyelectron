// tests/js/runtime-downloader.test.js
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { downloadFile, downloadRuntime, findCachedRuntime } = require('../../inst/electron/backends/runtime-downloader');
const { MANIFEST_SCHEMA_VERSION } = require('../../inst/electron/backends/utils');

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Have downloadRuntime() download into a folder of the test's own, as its
// temporary folder; returns a function that lists what is left there.
function downloadsFolder(t) {
  const dir = tempDir(t, 'download-tmp-');
  t.mock.method(os, 'tmpdir', () => dir);
  return () => fs.readdirSync(dir);
}

// Stand in for the server: each request gets the next of `answers`. An
// answer is the bytes to send and whether to end the response after them; a
// response that does not end sends nothing more, as a stalled connection.
// `status` sets the HTTP status (200 by default), `cutOff` makes the response
// report that the connection was cut off after the bytes, and `error` makes
// it fail with that error.
function stubServer(t, answers) {
  const requests = [];
  t.mock.method(https, 'get', (url, callback) => {
    const answer = answers[Math.min(requests.length, answers.length - 1)];
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = () => { req.destroyed = true; return req; };
    // The socket's own idle timer, which a stub with no socket never fires.
    req.setTimeout = () => req;
    requests.push({ url, req });
    const response = new PassThrough();
    response.statusCode = answer.status ?? 200;
    response.headers = { 'content-length': String(answer.total ?? answer.bytes.length) };
    setImmediate(() => {
      callback(response);
      response.write(answer.bytes);
      if (answer.end) response.end();
      if (answer.cutOff) setImmediate(() => response.emit('aborted'));
      if (answer.error) setImmediate(() => response.emit('error', answer.error));
    });
    return req;
  });
  return requests;
}

test('downloadFile stops a download that sends no data for the stall time', async (t) => {
  const dir = tempDir(t, 'download-stall-');
  const dest = path.join(dir, 'r.tar.gz');
  const requests = stubServer(t, [{ bytes: Buffer.from('partial'), total: 1000, end: false }]);

  await assert.rejects(downloadFile('https://example.invalid/r.tar.gz', dest, null, { stallMs: 100 }),
    /Download stalled: no data for 0\.1 seconds/);
  assert.ok(requests[0].req.destroyed);
  assert.ok(!fs.existsSync(dest));
});

test('downloadFile removes the file when the download fails before the file is open', async (t) => {
  const dir = tempDir(t, 'download-early-');
  const dest = path.join(dir, 'r.tar.gz');
  // The server answers in the same turn as the request, before the file
  // can be open, and the connection is cut off at once.
  t.mock.method(https, 'get', (url, callback) => {
    const req = new EventEmitter();
    req.destroy = () => req;
    req.setTimeout = () => req;
    const response = new PassThrough();
    response.statusCode = 200;
    response.headers = { 'content-length': '1000' };
    callback(response);
    response.write('partial');
    response.emit('aborted');
    return req;
  });

  await assert.rejects(downloadFile('https://example.invalid/r.tar.gz', dest, null, { stallMs: 50 }),
    /^Error: The download was cut off$/);
  // Time for a file opened late to show up.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('downloadFile follows a redirect and keeps what the new address sends', async (t) => {
  const dir = tempDir(t, 'download-redirect-');
  const dest = path.join(dir, 'r.tar.gz');
  const urls = [];
  t.mock.method(https, 'get', (url, callback) => {
    urls.push(url);
    const req = new EventEmitter();
    req.destroy = () => req;
    req.setTimeout = () => req;
    const moved = urls.length === 1;
    const response = new PassThrough();
    response.statusCode = moved ? 302 : 200;
    response.headers = moved
      ? { location: 'https://example.invalid/moved.tar.gz' }
      : { 'content-length': '4' };
    setImmediate(() => {
      callback(response);
      response.end(moved ? '' : 'data');
    });
    return req;
  });

  await downloadFile('https://example.invalid/r.tar.gz', dest, null, { stallMs: 5000 });
  assert.deepStrictEqual(urls, ['https://example.invalid/r.tar.gz', 'https://example.invalid/moved.tar.gz']);
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'data');
});

test('downloadFile keeps going while data arrives', async (t) => {
  const dir = tempDir(t, 'download-slow-');
  const dest = path.join(dir, 'r.tar.gz');
  // Each chunk comes within the stall time, the whole well after it.
  t.mock.method(https, 'get', (url, callback) => {
    const req = new EventEmitter();
    req.destroy = () => req;
    req.setTimeout = () => req;
    const response = new PassThrough();
    response.statusCode = 200;
    response.headers = { 'content-length': '10' };
    setImmediate(() => callback(response));
    let sent = 0;
    const timer = setInterval(() => {
      response.write('x');
      if (++sent === 10) {
        clearInterval(timer);
        response.end();
      }
    }, 30);
    return req;
  });

  await downloadFile('https://example.invalid/r.tar.gz', dest, null, { stallMs: 200 });
  assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'xxxxxxxxxx');
});

test('findCachedRuntime turns only a leading ~ into the home folder', (t) => {
  const rscript = process.platform === 'win32' ? 'Rscript.exe' : 'Rscript';
  const manifest = (installPath) => ({
    schema_version: MANIFEST_SCHEMA_VERSION,
    language: 'r',
    install_path: installPath,
    download_url: 'https://example.invalid/portable-r.tar.gz'
  });
  const home = tempDir(t, 'cached-home-');
  t.mock.method(os, 'homedir', () => home);
  const fromHome = path.join(home, '.shinyelectron', 'runtimes', 'R-4.5.3');
  fs.mkdirSync(path.join(fromHome, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(fromHome, 'bin', rscript), '');
  assert.strictEqual(findCachedRuntime(manifest('~/.shinyelectron/runtimes/R-4.5.3')),
    path.join(fromHome, 'bin', rscript));
  // A Windows short name, such as the temporary folder's RUNNER~1, keeps its ~.
  const shortName = path.join(tempDir(t, 'cached-'), 'RUNNER~1', 'R-4.5.3');
  fs.mkdirSync(path.join(shortName, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(shortName, 'bin', rscript), '');
  assert.strictEqual(findCachedRuntime(manifest(shortName)), path.join(shortName, 'bin', rscript));
});

// A runtime archive with an Rscript in it, and a manifest for it.
function runtimeArchive(t) {
  const dir = tempDir(t, 'download-runtime-');
  const content = path.join(dir, 'content');
  fs.mkdirSync(path.join(content, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(content, 'bin', 'Rscript'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(content, 'bin', 'Rscript.exe'), '');
  const archive = path.join(dir, 'r.tar.gz');
  // Paths relative to the folder: the tar of Git for Windows reads "C:" as
  // the name of another computer.
  execFileSync('tar', ['-czf', 'r.tar.gz', '-C', 'content', 'bin'], { cwd: dir });
  const bytes = fs.readFileSync(archive);
  const manifest = {
    schema_version: MANIFEST_SCHEMA_VERSION,
    language: 'r',
    install_path: path.join(dir, 'installed'),
    download_url: 'https://example.invalid/portable-r.tar.gz',
    sha256: crypto.createHash('sha256').update(bytes).digest('hex')
  };
  return { bytes, manifest };
}

test('downloadRuntime tries a stalled download again and says so', async (t) => {
  const { bytes, manifest } = runtimeArchive(t);
  const left = downloadsFolder(t);
  const requests = stubServer(t, [
    { bytes: bytes.subarray(0, 10), total: bytes.length, end: false },
    { bytes, end: true }
  ]);
  const messages = [];

  const rscript = await downloadRuntime(manifest, (msg) => messages.push(msg),
    { stallMs: 100, retryDelayMs: 0 });

  assert.strictEqual(requests.length, 2);
  assert.ok(fs.existsSync(rscript));
  assert.ok(messages.some((m) => /^Download stalled: no data for 0\.1 seconds\. Trying again \(attempt 2 of 3\)\.\.\.$/.test(m)),
    messages.join('\n'));
  assert.deepStrictEqual(left(), []);
});

test('downloadRuntime gives up after three tries', async (t) => {
  const { manifest } = runtimeArchive(t);
  const left = downloadsFolder(t);
  const requests = stubServer(t, [{ bytes: Buffer.alloc(0), total: 100, end: false }]);
  const messages = [];

  await assert.rejects(
    downloadRuntime(manifest, (msg) => messages.push(msg), { stallMs: 100, retryDelayMs: 0 }),
    (err) => {
      assert.strictEqual(err.message, 'Download stalled: no data for 0.1 seconds (tried 3 times)');
      return true;
    }
  );
  assert.strictEqual(requests.length, 3);
  assert.strictEqual(messages.filter((m) => /Trying again/.test(m)).length, 2);
  assert.deepStrictEqual(left(), []);
});

test('downloadFile stops a download whose connection is cut off, or whose response fails', async (t) => {
  const dir = tempDir(t, 'download-cut-');
  const dest = path.join(dir, 'r.tar.gz');
  stubServer(t, [{ bytes: Buffer.from('partial'), total: 1000, end: false, cutOff: true }]);
  await assert.rejects(downloadFile('https://example.invalid/r.tar.gz', dest, null, { stallMs: 5000 }),
    /^Error: The download was cut off$/);
  assert.ok(!fs.existsSync(dest));

  t.mock.restoreAll();
  stubServer(t, [{ bytes: Buffer.from('partial'), total: 1000, end: false, error: new Error('read ECONNRESET') }]);
  await assert.rejects(downloadFile('https://example.invalid/r.tar.gz', dest, null, { stallMs: 5000 }),
    /^Error: read ECONNRESET$/);
  assert.ok(!fs.existsSync(dest));
});

test('downloadRuntime tries a download that was cut off, failed or met a server error again', async (t) => {
  const { bytes, manifest } = runtimeArchive(t);
  for (const first of [
    { bytes: bytes.subarray(0, 10), total: bytes.length, end: false, cutOff: true },
    { bytes: bytes.subarray(0, 10), total: bytes.length, end: false, error: new Error('read ECONNRESET') },
    { bytes: Buffer.from('busy'), end: true, status: 503 }
  ]) {
    t.mock.restoreAll();
    fs.rmSync(manifest.install_path, { recursive: true, force: true });
    const left = downloadsFolder(t);
    const requests = stubServer(t, [first, { bytes, end: true }]);
    const messages = [];
    await downloadRuntime(manifest, (msg) => messages.push(msg), { stallMs: 5000, retryDelayMs: 0 });
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(messages.filter((m) => /Trying again \(attempt 2 of 3\)/.test(m)).length, 1,
      messages.join('\n'));
    assert.deepStrictEqual(left(), []);
  }
});

test('downloadRuntime does not try again when the server refuses the download', async (t) => {
  const { manifest } = runtimeArchive(t);
  for (const status of [403, 404]) {
    t.mock.restoreAll();
    const left = downloadsFolder(t);
    const requests = stubServer(t, [{ bytes: Buffer.from('no'), end: true, status }]);
    const messages = [];
    await assert.rejects(
      downloadRuntime(manifest, (msg) => messages.push(msg), { stallMs: 5000, retryDelayMs: 0 }),
      (err) => {
        assert.strictEqual(err.message, `Download failed with status ${status}`);
        return true;
      }
    );
    assert.strictEqual(requests.length, 1);
    assert.ok(!messages.some((m) => /Trying again/.test(m)), messages.join('\n'));
    assert.deepStrictEqual(left(), []);
  }
});
