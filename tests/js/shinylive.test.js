// The startup page that covers a shinylive app while R or Python starts in it.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shinylive-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// The backend beside stand-ins for the two packages that only a built app
// installs.
write('backends/shinylive.js', fs.readFileSync(path.join(__dirname, '../../inst/electron/backends/shinylive.js')));
for (const pkg of ['express', 'serve-static']) {
  write(`node_modules/${pkg}/index.js`, 'module.exports = () => {};');
}
const { coveredPages, liftCover } = require(path.join(root, 'backends', 'shinylive.js'));

const APP_PAGE = '<html><head><script type="module">runExportedApp({ id: "root" });</script></head>\n' +
  '<body>\n<div id="root"></div></body></html>';
write('site/index.html', APP_PAGE);
write('site/alpha/index.html', APP_PAGE);
write('site/other/index.html', '<html><body>not an app</body></html>');
write('site/app.json', '[]');
write('site/my app/index.html', APP_PAGE);
const pages = coveredPages(path.join(root, 'site'));

test("a suite app's page opens under the startup page in that app's colours", () => {
  const page = pages.get('/alpha/');
  assert.match(page, /<iframe[^>]* src="\/__startup__\/lifecycle\.html\?app=alpha"/);
  assert.ok(page.indexOf('<iframe') < page.indexOf('<div id="root">'), 'the cover comes first');
  assert.ok(page.includes('<div id="root"></div></body></html>'), 'the rest of the page is kept');
});

test("a single app's page opens under the startup page", () => {
  assert.match(pages.get('/'), /<iframe[^>]* src="\/__startup__\/lifecycle\.html"/);
});

test('a page is found by the address the browser asks for', () => {
  assert.match(pages.get('/my%20app/'), /lifecycle\.html\?app=my%20app"/);
});

test('only app pages are covered', () => {
  assert.deepStrictEqual([...pages.keys()].sort(), ['/', '/alpha/', '/my%20app/']);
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
