// The startup page that covers a shinylive app while R or Python starts in it.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinylive-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// A built app: the shell's pages, and the backend beside stand-ins for the two
// packages that only a built app installs.
write('lifecycle.html', '<html>startup page</html>');
write('main.js', 'shell code');
write('assets/splash-image.png', 'image');
write('backends/shinylive.js', fs.readFileSync(path.join(__dirname, '../../inst/electron/backends/shinylive.js')));
for (const pkg of ['express', 'serve-static']) {
  write(`node_modules/${pkg}/index.js`, 'module.exports = () => {};');
}
const { startupCover, liftCover } = require(path.join(root, 'backends', 'shinylive.js'));

const APP_PAGE = '<html><head><script type="module">runExportedApp({ id: "root" });</script></head>\n' +
  '<body>\n<div id="root"></div></body></html>';
write('site/index.html', APP_PAGE);
write('site/alpha/index.html', APP_PAGE);
write('site/other/index.html', '<html><body>not an app</body></html>');
write('site/app.json', '[]');
write('secret/index.html', APP_PAGE);

async function get(t, url) {
  const cover = startupCover(path.join(root, 'site'), root);
  const server = http.createServer((req, res) => cover(req, res, () => { res.statusCode = 418; res.end('next'); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  // http.request sends the path as written; fetch() would tidy "..".
  return new Promise((resolve, reject) => {
    http.get({ port: server.address().port, host: '127.0.0.1', path: url, agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test("a suite app's page opens under the startup page in that app's colours", async (t) => {
  const { status, headers, body } = await get(t, '/alpha/');
  assert.strictEqual(status, 200);
  assert.match(headers['content-type'], /^text\/html/);
  // Without these two the page cannot run R or Python.
  assert.strictEqual(headers['cross-origin-opener-policy'], 'same-origin');
  assert.strictEqual(headers['cross-origin-embedder-policy'], 'require-corp');
  assert.match(body, /<iframe[^>]* src="\/__startup__\/lifecycle\.html\?app=alpha"/);
  assert.ok(body.indexOf('<iframe') < body.indexOf('<div id="root">'), 'the cover comes first');
  assert.ok(body.includes('<div id="root"></div></body></html>'), 'the rest of the page is kept');
});

test("a single app's page opens under the startup page", async (t) => {
  for (const url of ['/', '/index.html', '/?_=1']) {
    const { body } = await get(t, url);
    assert.match(body, /<iframe[^>]* src="\/__startup__\/lifecycle\.html"/, url);
  }
});

test('the startup page and its images are served, and nothing else of the shell', async (t) => {
  const page = await get(t, '/__startup__/lifecycle.html?app=alpha');
  assert.strictEqual(page.status, 200);
  assert.strictEqual(page.body, '<html>startup page</html>');
  assert.strictEqual(page.headers['cross-origin-embedder-policy'], 'require-corp');
  const image = await get(t, '/__startup__/assets/splash-image.png');
  assert.strictEqual(image.status, 200);
  assert.match(image.headers['content-type'], /^image\/png/);
  for (const url of ['/__startup__/main.js', '/__startup__/assets/../main.js', '/__startup__/assets/%2e%2e/main.js',
    '/__startup__/assets/%2e%2e%2fmain.js', '/__startup__/assets/..%5cmain.js', '/__startup__/assets/']) {
    const { status, body } = await get(t, url);
    assert.notStrictEqual(status, 200, url);
    assert.ok(!body.includes('shell code'), url);
  }
});

test('everything that is not an app page is left to the file server', async (t) => {
  for (const url of ['/app.json', '/other/', '/missing/', '/%2e%2e%2fsecret/', '/%zz/']) {
    assert.strictEqual((await get(t, url)).status, 418, url);
  }
});

// Run the page's own script against stand-in elements, a tick at a time.
function cover(rootElement) {
  const state = { covered: true, now: 0 };
  let tick;
  liftCover(
    {
      getElementById: (id) => (id === 'root' ? rootElement : { remove: () => { state.covered = false; } }),
    },
    (run) => { tick = run; return 1; },
    () => { tick = () => {}; },
    () => state.now
  );
  state.step = (ms = 50) => { state.now += ms; tick(); return state.covered; };
  return state;
}
const viewer = (parts) => ({
  firstElementChild: {},
  querySelector: (selector) => parts[selector] || null,
});
const loader = (...classes) => ({ classList: { contains: (name) => classes.includes(name) } });
const frame = (href, readyState) => ({ contentDocument: { location: { href }, readyState } });

test('the cover stays while R or Python starts, and lifts once the app is drawn', () => {
  const parts = {};
  const page = viewer(parts);
  page.firstElementChild = null;
  const state = cover(page);
  assert.ok(state.step(), 'nothing is drawn yet');
  page.firstElementChild = {};
  parts['.loading-wrapper'] = loader('loading-wrapper');
  parts.iframe = frame('about:blank', 'complete');
  assert.ok(state.step(60000), 'R or Python is starting, however long it takes');
  delete parts['.loading-wrapper'];
  assert.ok(state.step(), "the app's page has not opened");
  parts.iframe = frame('http://127.0.0.1/app_1/', 'loading');
  assert.ok(state.step(), "the app's page is loading");
  parts.iframe = frame('http://127.0.0.1/app_1/', 'complete');
  assert.ok(!state.step());
});

test("the cover lifts to show shinylive's error", () => {
  const state = cover(viewer({ '.loading-wrapper': loader('loading-wrapper', 'loading-wrapper-error') }));
  assert.ok(!state.step());
});

test('the cover never hides an app it cannot follow', () => {
  // A shinylive release that names its parts differently.
  assert.ok(!cover(viewer({})).step());
  assert.ok(!cover(null).step());
  // A frame that never reports itself loaded.
  const state = cover(viewer({ iframe: frame('about:blank', 'complete') }));
  assert.ok(state.step());
  assert.ok(!state.step(6000));
});
