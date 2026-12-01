// tests/js/shell-guard.test.js
const test = require('node:test');
const assert = require('node:assert');
const {
  appOrigin, classifyUrl, classifyFrameNavigation, isTrustedSender,
  allowPermission, shouldShowWindowCrash, shortenForLog
} = require('../../inst/electron/backends/shell-guard');

const app = ['http://127.0.0.1:3838'];

test('appOrigin: localhost and 127.0.0.1 on one port are the same address', () => {
  assert.strictEqual(appOrigin('http://localhost:3838/x?y#z'), 'http://127.0.0.1:3838');
  assert.strictEqual(appOrigin('http://127.0.0.1:3838/'), 'http://127.0.0.1:3838');
  assert.strictEqual(appOrigin('file:///a/lifecycle.html'), null);
  assert.strictEqual(appOrigin('not a url'), null);
});

test('classifyUrl: the app, the outside, and everything else', () => {
  for (const u of ['http://localhost:3838/', 'http://127.0.0.1:3838/session/1/download/x',
    'about:blank', 'about:srcdoc', 'blob:http://localhost:3838/3f1c']) {
    assert.strictEqual(classifyUrl(u, app), 'internal', u);
  }
  for (const u of ['https://cran.r-project.org/', 'http://localhost:9999/', 'mailto:a@b.example',
    'http://localhost:3838@evil.example/', 'http://127.0.0.1.evil.example:3838/']) {
    assert.strictEqual(classifyUrl(u, app), 'external', u);
  }
  for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x',
    'tel:+15550100', 'zotero://select/items/1', 'not a url', '',
    'blob:https://evil.example/3f1c', 'blob:http://localhost:3838@evil.example/x']) {
    assert.strictEqual(classifyUrl(u, app), 'blocked', u);
  }
});

test('classifyFrameNavigation: only frames showing the app are held to the rule', () => {
  const inApp = 'http://localhost:3838/app-frame.html';
  assert.strictEqual(classifyFrameNavigation('https://cran.r-project.org/', inApp, app), 'external');
  assert.strictEqual(classifyFrameNavigation('http://localhost:3838/other', inApp, app), 'internal');
  assert.strictEqual(classifyFrameNavigation('tel:+15550100', inApp, app), 'blocked');
  assert.strictEqual(classifyFrameNavigation('https://b.example/', 'https://a.example/', app), 'ignore');
  assert.strictEqual(classifyFrameNavigation('https://a.example/', 'about:blank', app), 'ignore');
  assert.strictEqual(classifyFrameNavigation('https://a.example/', '', app), 'ignore');
});

test('isTrustedSender: only the main frame of a shell page', () => {
  const pages = ['file:///opt/app/lifecycle.html', 'file:///opt/app/launcher.html'];
  assert.strictEqual(isTrustedSender('file:///opt/app/lifecycle.html', true, pages), true);
  assert.strictEqual(isTrustedSender('file:///opt/app/launcher.html?x=1#y', true, pages), true);
  assert.strictEqual(isTrustedSender('file:///opt/app/lifecycle.html', false, pages), false);
  assert.strictEqual(isTrustedSender('http://localhost:3838/', true, pages), false);
  assert.strictEqual(isTrustedSender('file:///opt/app/other.html', true, pages), false);
  assert.strictEqual(isTrustedSender(null, true, pages), false);
  assert.strictEqual(isTrustedSender(undefined, true, pages), false);

  // A folder name with a percent sign, written as %25 in both addresses.
  const percent = ['file:///opt/Top%2010%25%20Explorer/lifecycle.html'];
  assert.strictEqual(isTrustedSender('file:///opt/Top%2010%25%20Explorer/lifecycle.html', true, percent), true);
  assert.strictEqual(isTrustedSender('file:///opt/Top%2010%%20Explorer/lifecycle.html', true, percent), false);

  // Windows writes the drive letter in either case.
  const drive = ['file:///C:/app/lifecycle.html'];
  assert.strictEqual(isTrustedSender('file:///c:/app/lifecycle.html', true, drive), false);
  assert.strictEqual(isTrustedSender('file:///c:/app/lifecycle.html', true, drive, true), true);

  assert.strictEqual(isTrustedSender('file://server/opt/app/lifecycle.html', true, pages), false);
  assert.strictEqual(isTrustedSender('file://server/opt/app/lifecycle.html', true, pages, true), false);
});

test('allowPermission: follows the page the window shows', () => {
  const top = 'http://localhost:3838/';
  assert.strictEqual(allowPermission({ permission: 'media', topLevelUrl: top, requestingUrl: top }, app), true);
  assert.strictEqual(allowPermission({ permission: 'fullscreen', topLevelUrl: top, requestingUrl: 'https://video.example/' }, app), true);
  assert.strictEqual(allowPermission({ permission: 'media', topLevelUrl: 'https://evil.example/', requestingUrl: 'https://evil.example/' }, app), false);
  assert.strictEqual(allowPermission({ permission: 'media', requestingUrl: top }, app), true);
  assert.strictEqual(allowPermission({ permission: 'media', requestingUrl: 'https://evil.example/' }, app), false);
  assert.strictEqual(allowPermission({ permission: 'clipboard-read', topLevelUrl: 'devtools://devtools/bundled/x.html' }, app), true);
  assert.strictEqual(allowPermission({ permission: 'openExternal', topLevelUrl: top, externalUrl: 'mailto:a@b.example' }, app), true);
  assert.strictEqual(allowPermission({ permission: 'openExternal', topLevelUrl: top, externalUrl: 'zotero://select' }, app), false);
  assert.strictEqual(allowPermission({ permission: 'openExternal', topLevelUrl: top, externalUrl: 'blob:https://evil.example/3f1c' }, app), false);
});

test('shouldShowWindowCrash: not on a clean exit, not while quitting, not for its own screen', () => {
  assert.strictEqual(shouldShowWindowCrash('crashed', false), true);
  assert.strictEqual(shouldShowWindowCrash('oom', false), true);
  assert.strictEqual(shouldShowWindowCrash('clean-exit', false), false);
  assert.strictEqual(shouldShowWindowCrash('crashed', true), false);
  assert.strictEqual(shouldShowWindowCrash('crashed', false, true), false);
  assert.strictEqual(shouldShowWindowCrash('crashed', false, false), true);
});

test('shortenForLog: an address longer than 200 characters is cut, with a marker', () => {
  const fits = 'https://example.com/' + 'a'.repeat(180);
  assert.strictEqual(fits.length, 200);
  assert.strictEqual(shortenForLog(fits), fits);

  const page = 'data:text/html,' + 'x'.repeat(5000);
  assert.strictEqual(shortenForLog(page), page.slice(0, 200) + '... (cut from 5015 characters)');
});
