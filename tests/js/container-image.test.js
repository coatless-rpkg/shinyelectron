// tests/js/container-image.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const backend = require('../../inst/electron/backends/container');

const { localImageName, dockerfileHash, needsRebuild, DOCKERFILE_LABEL } = backend;

test('localImageName gives each app its own image', () => {
  assert.strictEqual(localImageName('seq-tool', 'r-shiny', '4.6.2'), 'shinyelectron/seq-tool:4.6.2');
  assert.strictEqual(
    localImageName('seq-tool', 'r-shiny', '4.6.2'),
    localImageName('seq-tool', 'r-shiny', '4.6.2')
  );
  assert.notStrictEqual(
    localImageName('expression-explorer', 'r-shiny', '4.6.2'),
    localImageName('seq-tool', 'r-shiny', '4.6.2')
  );
  assert.strictEqual(localImageName('', 'r-shiny', '4.6.2'), 'shinyelectron/r-shiny:4.6.2');
  assert.strictEqual(localImageName('', 'py-shiny', '3.13'), 'shinyelectron/py-shiny:3.13');
});

test('a changed Dockerfile rebuilds the image', () => {
  assert.match(dockerfileHash('a'), /^[0-9a-f]{12}$/);
  assert.strictEqual(needsRebuild(dockerfileHash('a'), dockerfileHash('a')), false);
  assert.strictEqual(needsRebuild(dockerfileHash('a'), dockerfileHash('b')), true);
  assert.strictEqual(needsRebuild(null, dockerfileHash('a')), true);
});

test('a configured image keeps its name', () => {
  assert.strictEqual(backend.selectImage({ container_image: 'me/img', container_tag: '1' }), 'me/img:1');
});

test('an app that builds its own image names it after the app', () => {
  assert.strictEqual(
    backend.selectImage({ app_slug: 'seq-tool', app_type: 'r-shiny', container_tag: '4.6.2' }),
    'shinyelectron/seq-tool:4.6.2'
  );
});

// A fake engine in `dir`, for an app whose Dockerfile is in `dir`/dockerfiles:
// it logs each call, and `image inspect` prints the label the last build was
// given (no image before the first build). A build fails, saying why, while
// the file `<engine>.fail` exists.
function fakeEngine(dir) {
  const engine = path.join(dir, 'engine');
  fs.writeFileSync(engine, [
    '#!/bin/sh',
    'echo "$*" >> "$0.log"',
    'case "$1" in',
    '  image) [ -f "$0.label" ] || exit 1; cat "$0.label" ;;',
    '  build) if [ -f "$0.fail" ]; then echo "toomanyrequests: pull rate limit" >&2; exit 1; fi',
    '    for a in "$@"; do case "$a" in',
    `    ${DOCKERFILE_LABEL}=*) echo "\${a#*=}" > "$0.label" ;;`,
    '  esac; done ;;',
    '  *) exit 1 ;;',
    'esac',
    ''
  ].join('\n'), { mode: 0o755 });
  const dockerfiles = path.join(dir, 'dockerfiles');
  fs.mkdirSync(dockerfiles);
  const dockerfile = path.join(dockerfiles, 'Dockerfile');
  fs.writeFileSync(dockerfile, 'FROM rocker/r-ver:4.6.2\n');

  const app = Object.create(backend);
  app.containerEngine = engine;
  app.dockerfileDir = () => dockerfiles;
  const calls = () => fs.readFileSync(`${engine}.log`, 'utf8').trim().split('\n');
  return {
    app, engine, dockerfile, calls,
    builds: () => calls().filter((line) => line.startsWith('build ')),
    failBuilds: () => fs.writeFileSync(`${engine}.fail`, '')
  };
}

test('ensureImage reuses an image built from the same Dockerfile and rebuilds it when the Dockerfile changes',
  { skip: process.platform === 'win32' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'container-image-'));
    try {
      const { app, engine, dockerfile, calls, builds } = fakeEngine(dir);
      const image = 'shinyelectron/seq-tool:4.6.2';

      await app.ensureImage(image, {});
      const first = dockerfileHash('FROM rocker/r-ver:4.6.2\n');
      assert.strictEqual(builds().length, 1);
      assert.ok(builds()[0].includes(`--label ${DOCKERFILE_LABEL}=${first} -t ${image} `), builds()[0]);
      assert.ok(
        calls().includes(`image inspect --format {{ index .Config.Labels "${DOCKERFILE_LABEL}" }} ${image}`),
        calls().join('\n')
      );

      await app.ensureImage(image, {});
      assert.strictEqual(builds().length, 1);

      fs.writeFileSync(dockerfile, 'FROM rocker/r-ver:4.6.2\nRUN R -e "install.packages(\'xml2\')"\n');
      await app.ensureImage(image, {});
      const second = dockerfileHash(fs.readFileSync(dockerfile, 'utf8'));
      assert.notStrictEqual(second, first);
      assert.strictEqual(builds().length, 2);
      assert.ok(builds()[1].includes(`--label ${DOCKERFILE_LABEL}=${second} -t ${image} `), builds()[1]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

test('ensureImage uses the existing image when a rebuild fails, with a warning naming the error',
  { skip: process.platform === 'win32' }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'container-image-'));
    try {
      const { app, dockerfile, builds, failBuilds } = fakeEngine(dir);
      const image = 'shinyelectron/seq-tool:4.6.2';
      await app.ensureImage(image, {});

      fs.writeFileSync(dockerfile, 'FROM rocker/r-ver:4.6.2\nRUN R -e "install.packages(\'xml2\')"\n');
      failBuilds();
      const warn = t.mock.method(console, 'warn', () => {});
      await app.ensureImage(image, {});

      assert.strictEqual(builds().length, 2);
      assert.strictEqual(warn.mock.callCount(), 1);
      const warning = warn.mock.calls[0].arguments.join(' ');
      assert.match(warning, /shinyelectron\/seq-tool:4\.6\.2/);
      assert.match(warning, /toomanyrequests: pull rate limit/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

test('ensureImage fails when the first build fails',
  { skip: process.platform === 'win32' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'container-image-'));
    try {
      const { app, failBuilds } = fakeEngine(dir);
      failBuilds();
      await assert.rejects(app.ensureImage('shinyelectron/seq-tool:4.6.2', {}),
        /Failed to build container image[\s\S]*toomanyrequests: pull rate limit/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
