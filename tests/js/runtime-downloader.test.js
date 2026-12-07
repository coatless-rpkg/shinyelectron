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
const { downloadFile, downloadRuntime } = require('../../inst/electron/backends/runtime-downloader');
const { MANIFEST_SCHEMA_VERSION } = require('../../inst/electron/backends/utils');

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Stand in for the server: each request gets the next of `answers`. An
// answer is the bytes to send and whether to end the response after them; a
// response that does not end sends nothing more, as a stalled connection.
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
    response.statusCode = 200;
    response.headers = { 'content-length': String(answer.total ?? answer.bytes.length) };
    setImmediate(() => {
      callback(response);
      response.write(answer.bytes);
      if (answer.end) response.end();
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

// A runtime archive with an Rscript in it, and a manifest for it.
function runtimeArchive(t) {
  const dir = tempDir(t, 'download-runtime-');
  const content = path.join(dir, 'content');
  fs.mkdirSync(path.join(content, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(content, 'bin', 'Rscript'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(content, 'bin', 'Rscript.exe'), '');
  const archive = path.join(dir, 'r.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', content, 'bin']);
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
});

test('downloadRuntime gives up after three tries', async (t) => {
  const { manifest } = runtimeArchive(t);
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
});
