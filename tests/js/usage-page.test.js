'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(
  path.join(__dirname, '..', '..', 'inst', 'electron', 'shared', 'usage.html'), 'utf8');
const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

// A stand-in element: plain data that the page's script fills in.
function element(tag) {
  const el = {
    tag, textContent: '', className: '', attrs: {}, children: [],
    setAttribute(name, value) { el.attrs[name] = value; },
    appendChild(child) { el.children.push(child); },
    replaceChildren(...kids) { el.children = kids; }
  };
  return el;
}

// Run the page's script against the stand-in document; returns the pieces to inspect.
function loadPage() {
  assert.strictEqual(scripts.length, 1);
  const ids = { uptime: element('span'), rows: element('tbody') };
  let onReading = null;
  const context = {
    document: { getElementById: (id) => ids[id], createElement: element },
    window: { usage: { onReading: (cb) => { onReading = cb; } } }
  };
  context.window.document = context.document;
  vm.runInNewContext(scripts[0], context);
  assert.strictEqual(typeof onReading, 'function');
  const rows = () => ids.rows.children.map((tr) => ({
    key: tr.attrs['data-row'],
    cells: tr.children.map((c) => c.textContent)
  }));
  return { deliver: onReading, uptime: () => ids.uptime.textContent, rows };
}

const three = {
  uptime: '2 h 14 min',
  rows: [
    { key: 'window', label: 'App window', cpu: '1.2 %', memory: '310 MB' },
    { key: 'server', label: 'R server', cpu: '38.0 %', memory: '1.4 GB' },
    { key: 'total', label: 'Total', cpu: '39.2 %', memory: '1.7 GB' }
  ]
};

test('a three-row view renders each row and the uptime', () => {
  const page = loadPage();
  page.deliver(three);
  assert.strictEqual(page.uptime(), '2 h 14 min');
  assert.deepStrictEqual(page.rows(), [
    { key: 'window', cells: ['App window', '1.2 %', '310 MB'] },
    { key: 'server', cells: ['R server', '38.0 %', '1.4 GB'] },
    { key: 'total', cells: ['Total', '39.2 %', '1.7 GB'] }
  ]);
});

test('a one-row view after a longer one leaves exactly one row', () => {
  const page = loadPage();
  page.deliver(three);
  page.deliver({ uptime: '45 s', rows: [{ key: 'window', label: 'App window', cpu: '...', memory: '9 MB' }] });
  assert.strictEqual(page.uptime(), '45 s');
  assert.deepStrictEqual(page.rows(), [{ key: 'window', cells: ['App window', '...', '9 MB'] }]);
});

test('a server that is not running renders its text and an empty memory cell', () => {
  const page = loadPage();
  page.deliver({
    uptime: '1 min',
    rows: [
      { key: 'window', label: 'App window', cpu: '2.0 %', memory: '200 MB' },
      { key: 'server', label: 'R server', cpu: 'not running', memory: '' }
    ]
  });
  assert.deepStrictEqual(page.rows()[1], { key: 'server', cells: ['R server', 'not running', ''] });
  assert.strictEqual(page.rows().length, 2);
});

test('a server that could not be measured renders unavailable and an empty memory cell', () => {
  const page = loadPage();
  page.deliver(three);
  page.deliver({
    uptime: '1 min',
    rows: [
      { key: 'window', label: 'App window', cpu: '2.0 %', memory: '200 MB' },
      { key: 'server', label: 'Container', cpu: 'unavailable', memory: '' }
    ]
  });
  assert.deepStrictEqual(page.rows(), [
    { key: 'window', cells: ['App window', '2.0 %', '200 MB'] },
    { key: 'server', cells: ['Container', 'unavailable', ''] }
  ]);
});

test('markup in a value stays text', () => {
  const page = loadPage();
  page.deliver({ uptime: '<i>x</i>', rows: [{ key: 'a', label: '<b>L</b>', cpu: '', memory: '' }] });
  assert.strictEqual(page.uptime(), '<i>x</i>');
  assert.strictEqual(page.rows()[0].cells[0], '<b>L</b>');
});

test('a malformed view neither throws nor half-updates, and the next good view renders', () => {
  const bad = [
    { uptime: '9 s', rows: [null, 'text', 5] },
    { uptime: '9 s', rows: 'not an array' },
    { uptime: '9 s', rows: { length: 1 } },
    { uptime: '9 s' },
    null, undefined, 'view', 7
  ];
  for (const view of bad) {
    const page = loadPage();
    page.deliver(three);
    assert.doesNotThrow(() => page.deliver(view));
    if (view !== null && typeof view === 'object') {
      assert.strictEqual(page.uptime(), '9 s');
      assert.deepStrictEqual(page.rows(), []);
    } else {
      assert.strictEqual(page.uptime(), '2 h 14 min');
      assert.strictEqual(page.rows().length, 3);
    }
    page.deliver({ uptime: '1 min', rows: [three.rows[0]] });
    assert.strictEqual(page.uptime(), '1 min');
    assert.strictEqual(page.rows().length, 1);
  }
});

test('non-object rows are skipped and missing fields render as empty text', () => {
  const page = loadPage();
  page.deliver({ uptime: '1 min', rows: [null, { key: 'window', label: 'App window' }, 'x'] });
  assert.deepStrictEqual(page.rows(), [{ key: 'window', cells: ['App window', '', ''] }]);
  page.deliver({ rows: [{}] });
  assert.strictEqual(page.uptime(), '');
  assert.deepStrictEqual(page.rows(), [{ key: '', cells: ['', '', ''] }]);
});

test('before the first reading the page shows a placeholder, in the HTML', () => {
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<span id="uptime">\.\.\.<\/span>/);
  const body = html.match(/<tbody id="rows">([\s\S]*?)<\/tbody>/)[1];
  assert.match(body, /<th[^>]*class="label"[^>]*>Measuring\.\.\.<\/th>/);
  assert.strictEqual((body.match(/<tr/g) || []).length, 1);
  assert.match(html, /<th scope="col"><span class="visually-hidden">Process<\/span><\/th>/);
});

test('the first reading replaces the placeholder', () => {
  const page = loadPage();
  page.deliver({ uptime: '5 s', rows: [three.rows[0]] });
  assert.strictEqual(page.uptime(), '5 s');
  assert.strictEqual(page.rows().length, 1);
});
