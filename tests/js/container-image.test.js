// tests/js/container-image.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const backend = require('../../inst/electron/backends/container');

const { localImageName, dockerfilesHash, needsRebuild, DOCKERFILE_LABEL, lastLines, screenMessage } = backend;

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

// A folder with the files an image is built from.
function imageFiles(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'container-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

test('the image hash covers every file the image is built from', (t) => {
  const dir = imageFiles(t, { Dockerfile: 'FROM rocker/r-ver:4.6.2\n', 'entrypoint.sh': '#!/bin/bash\n' });
  const first = dockerfilesHash(dir);
  assert.match(first, /^[0-9a-f]{12}$/);
  assert.strictEqual(dockerfilesHash(dir), first);
  assert.strictEqual(needsRebuild(first, dockerfilesHash(dir)), false);
  assert.strictEqual(needsRebuild(null, first), true);

  fs.writeFileSync(path.join(dir, 'entrypoint.sh'), '#!/bin/bash\nexec R\n');
  const second = dockerfilesHash(dir);
  assert.notStrictEqual(second, first);
  assert.strictEqual(needsRebuild(first, second), true);

  // A file's name counts as well as its contents.
  const renamed = imageFiles(t, { Dockerfile: 'FROM rocker/r-ver:4.6.2\n', 'start.sh': '#!/bin/bash\nexec R\n' });
  assert.notStrictEqual(dockerfilesHash(renamed), second);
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

// A fake engine (fake-engine.js) for an app whose image files are in a
// folder of their own, which the test removes when it ends. The engine is
// Node itself, so the test runs on every platform.
function fakeEngine(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'container-image-'));
  const state = path.join(dir, 'engine');
  fs.mkdirSync(state);
  const saved = { NODE_OPTIONS: process.env.NODE_OPTIONS, FAKE_ENGINE_DIR: process.env.FAKE_ENGINE_DIR };
  process.env.NODE_OPTIONS = [saved.NODE_OPTIONS, `--require=${JSON.stringify(path.join(__dirname, 'fake-engine.js'))}`]
    .filter(Boolean).join(' ');
  process.env.FAKE_ENGINE_DIR = state;
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const dockerfiles = path.join(dir, 'dockerfiles');
  fs.mkdirSync(dockerfiles);
  const dockerfile = path.join(dockerfiles, 'Dockerfile');
  fs.writeFileSync(dockerfile, 'FROM rocker/r-ver:4.6.2\n');
  const entrypoint = path.join(dockerfiles, 'entrypoint.sh');
  fs.writeFileSync(entrypoint, '#!/bin/bash\nexec Rscript -e "shiny::runApp()"\n');

  const app = Object.create(backend);
  app.containerEngine = process.execPath;
  app.dockerfileDir = () => dockerfiles;
  const calls = () => {
    const log = path.join(state, 'calls.log');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  };
  return {
    app, dockerfiles, dockerfile, entrypoint, calls,
    builds: () => calls().filter((line) => line.startsWith('build ')),
    pulls: () => calls().filter((line) => line.startsWith('pull ')),
    // Each build fails, printing `stdout` and `stderr`, the latter in two
    // pieces when `splitAt` is given (see fake-engine.js).
    failBuilds: ({ stdout = '', stderr = '', splitAt } = {}) =>
      fs.writeFileSync(path.join(state, 'build-fails'), JSON.stringify({ stdout, stderr, splitAt })),
    // An image of this name, with this label, as if built or pulled before.
    hasImage: (label) => fs.writeFileSync(path.join(state, 'image'), label),
    failLabelReads: () => fs.writeFileSync(path.join(state, 'label-fails'), ''),
    failPulls: () => fs.writeFileSync(path.join(state, 'pull-fails'), '')
  };
}

const IMAGE = 'shinyelectron/seq-tool:4.6.2';

// Rejects with an error whose message, not its "Error: " string, matches.
const rejectsWith = (promise, pattern) => assert.rejects(promise, (err) => {
  assert.match(err.message, pattern);
  return true;
});

test('ensureImage reuses an image built from the same files and rebuilds it when the Dockerfile changes', async (t) => {
  const { app, dockerfiles, dockerfile, calls, builds } = fakeEngine(t);

  await app.ensureImage(IMAGE, {});
  const first = dockerfilesHash(dockerfiles);
  assert.strictEqual(builds().length, 1);
  assert.ok(builds()[0].includes(`--label ${DOCKERFILE_LABEL}=${first} -t ${IMAGE} `), builds()[0]);
  assert.ok(
    calls().includes(`image inspect --format {{ index .Config.Labels "${DOCKERFILE_LABEL}" }} ${IMAGE}`),
    calls().join('\n')
  );

  await app.ensureImage(IMAGE, {});
  assert.strictEqual(builds().length, 1);

  fs.writeFileSync(dockerfile, 'FROM rocker/r-ver:4.6.2\nRUN R -e "install.packages(\'xml2\')"\n');
  await app.ensureImage(IMAGE, {});
  const second = dockerfilesHash(dockerfiles);
  assert.notStrictEqual(second, first);
  assert.strictEqual(builds().length, 2);
  assert.ok(builds()[1].includes(`--label ${DOCKERFILE_LABEL}=${second} -t ${IMAGE} `), builds()[1]);
});

test('ensureImage rebuilds the image when an update changes only the entrypoint', async (t) => {
  const { app, entrypoint, builds } = fakeEngine(t);
  await app.ensureImage(IMAGE, {});
  assert.strictEqual(builds().length, 1);

  fs.writeFileSync(entrypoint, '#!/bin/bash\nexec Rscript --vanilla -e "shiny::runApp()"\n');
  await app.ensureImage(IMAGE, {});
  assert.strictEqual(builds().length, 2);
});

test('ensureImage rebuilds an image whose label reads <no value>', async (t) => {
  // Docker prints <no value> for an image without the label, such as one
  // built before images recorded their files.
  const { app, builds, hasImage } = fakeEngine(t);
  hasImage('<no value>');
  await app.ensureImage(IMAGE, {});
  assert.strictEqual(builds().length, 1);
});

test('ensureImage uses the existing image when a rebuild fails, with a warning naming the error, and returns a note with the error', async (t) => {
  const { app, dockerfile, builds, failBuilds } = fakeEngine(t);
  assert.strictEqual(await app.ensureImage(IMAGE, {}), null);

  fs.writeFileSync(dockerfile, 'FROM rocker/r-ver:4.6.2\nRUN R -e "install.packages(\'xml2\')"\n');
  failBuilds({ stderr: 'toomanyrequests: pull rate limit\n' });
  const warn = t.mock.method(console, 'warn', () => {});
  const note = await app.ensureImage(IMAGE, {});

  assert.strictEqual(builds().length, 2);
  assert.strictEqual(warn.mock.callCount(), 1);
  const warning = warn.mock.calls[0].arguments.join(' ');
  assert.match(warning, /shinyelectron\/seq-tool:4\.6\.2/);
  assert.match(warning, /toomanyrequests: pull rate limit/);
  assert.match(note.reason, /could not build its container image, so the image built before was used/);
  assert.match(note.error, /^The container image could not be built\.\n[\s\S]*toomanyrequests: pull rate limit/);
});

test('ensureImage fails when the first build fails', async (t) => {
  const { app, failBuilds } = fakeEngine(t);
  failBuilds({ stderr: 'toomanyrequests: pull rate limit\n' });
  await rejectsWith(app.ensureImage(IMAGE, {}),
    /^The container image could not be built\.\n[\s\S]*toomanyrequests: pull rate limit/);
});

test('ensureImage says first, in plain words, why there is no image', async (t) => {
  const { app, dockerfile, entrypoint, failPulls } = fakeEngine(t);
  failPulls();
  await rejectsWith(app.ensureImage('me/img:1', { container_image: 'me/img' }),
    /^The container image could not be pulled\.\n[\s\S]*Image: me\/img:1/);
  await rejectsWith(app.ensureImage('me/img:1', { container_image: 'me/img', pull_on_start: false }),
    /^The container image could not be pulled\.\n/);

  if (process.platform !== 'win32') {
    fs.chmodSync(entrypoint, 0o000);
    await rejectsWith(app.ensureImage(IMAGE, {}),
      /^The files the container image is built from could not be read\.\n[\s\S]*entrypoint\.sh/);
    fs.chmodSync(entrypoint, 0o644);
  }

  fs.rmSync(dockerfile);
  await rejectsWith(app.ensureImage(IMAGE, {}),
    /^The container image could not be found, and the app has no Dockerfile to build it from\.\n/);
});

test('a failed build names the last lines of its output and of its error output', async (t) => {
  // Podman and Docker's older builder print each step's output, such as R's
  // list of packages that did not install, on stdout.
  const { app, failBuilds } = fakeEngine(t);
  const steps = Array.from({ length: 200 }, (_, i) => `step output line ${i + 1}`);
  failBuilds({
    stdout: `${steps.join('\n')}\nPackages that did not install: xml2\n`,
    stderr: "Error: building at STEP \"RUN R -e ...\": while running runtime: exit status 1\n"
  });
  let message = '';
  await assert.rejects(app.ensureImage(IMAGE, {}), (err) => {
    message = err.message;
    return true;
  });
  assert.match(message, /Packages that did not install: xml2/);
  assert.match(message, /while running runtime: exit status 1/);
  assert.match(message, /step output line 200/);
  assert.doesNotMatch(message, /step output line 1\n/);
  assert.ok(message.split('\n').length < 80, message);
});

test('a failed build keeps a character its output delivered in two pieces', async (t) => {
  // The engine's error output reaches the app in chunks, and a chunk can end
  // inside a character that takes more than one byte.
  const { app, failBuilds } = fakeEngine(t);
  const before = 'Paket nicht installiert: Gr';
  failBuilds({ stderr: `${before}öße\n`, splitAt: Buffer.byteLength(before) + 1 });
  let message = '';
  await assert.rejects(app.ensureImage(IMAGE, {}), (err) => {
    message = err.message;
    return true;
  });
  assert.match(message, /Paket nicht installiert: Größe/);
  assert.doesNotMatch(message, /�/);
});

test('a failed pull keeps what the registry said', async (t) => {
  const { app, failPulls } = fakeEngine(t);
  failPulls();
  await rejectsWith(app.ensureImage('me/img:1', { container_image: 'me/img' }),
    /^The container image could not be pulled\.\n[\s\S]*pull access denied for me\/img:1/);
  await rejectsWith(app.ensureImage('me/img:1', { container_image: 'me/img', pull_on_start: false }),
    /^The container image could not be pulled\.\n[\s\S]*pull access denied for me\/img:1/);
});

test('lastLines keeps the last 30 lines when given no count', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  assert.strictEqual(lastLines(lines.join('\n')), lines.slice(-30).join('\n'));
  assert.strictEqual(lastLines(lines.join('\n'), 2), 'line 39\nline 40');
});

test('lastLines and screenMessage end a line at a carriage return too', () => {
  // A progress meter rewrites its line with a carriage return alone.
  const output = 'Downloading 10%\rDownloading 55%\rDownloading 100%\r\nInstalled\n';
  assert.strictEqual(lastLines(output), 'Downloading 10%\nDownloading 55%\nDownloading 100%\nInstalled');
  assert.strictEqual(lastLines(output, 2), 'Downloading 100%\nInstalled');
  assert.strictEqual(
    screenMessage(`The container image could not be built.\r${output}`),
    'The container image could not be built.\n\nDownloading 10%\nDownloading 55%\nDownloading 100%\nInstalled'
  );
});

test('ensureImage builds without a warning when there is no such image', async (t) => {
  const { app, builds } = fakeEngine(t);
  const warn = t.mock.method(console, 'warn', () => {});
  await app.ensureImage(IMAGE, {});
  assert.strictEqual(builds().length, 1);
  assert.strictEqual(warn.mock.callCount(), 0);
});

test('ensureImage uses the existing image, with a warning naming the error, when the engine cannot read its label', async (t) => {
  const { app, builds, hasImage, failLabelReads } = fakeEngine(t);
  hasImage('0123456789ab');
  failLabelReads();
  const warn = t.mock.method(console, 'warn', () => {});
  const note = await app.ensureImage(IMAGE, {});

  assert.strictEqual(builds().length, 0);
  assert.strictEqual(warn.mock.callCount(), 1);
  const warning = warn.mock.calls[0].arguments.join(' ');
  assert.match(warning, /shinyelectron\/seq-tool:4\.6\.2/);
  assert.match(warning, /Cannot connect to the Docker daemon/);
  // A start that then fails says the image may be out of date.
  assert.match(note.reason, /may be out of date/);
  assert.match(note.error, /Cannot connect to the Docker daemon/);
});

test('ensureImage builds when the engine cannot read the label and there is no image', async (t) => {
  const { app, builds, failLabelReads } = fakeEngine(t);
  failLabelReads();
  const warn = t.mock.method(console, 'warn', () => {});
  await app.ensureImage(IMAGE, {});
  assert.strictEqual(builds().length, 1);
  assert.match(warn.mock.calls.map((c) => c.arguments.join(' ')).join('\n'), /Cannot connect to the Docker daemon/);
});

test('an app with container.image set pulls its image and never builds one', async (t) => {
  const { app, builds, pulls } = fakeEngine(t);
  // The app has a Dockerfile, and there is no image yet.
  await app.ensureImage('me/img:1', { container_image: 'me/img' });
  assert.strictEqual(pulls().length, 1);
  assert.strictEqual(builds().length, 0);

  // Without pull_on_start, the local copy is used...
  await app.ensureImage('me/img:1', { container_image: 'me/img', pull_on_start: false });
  assert.strictEqual(pulls().length, 1);
  assert.strictEqual(builds().length, 0);
});

test('an app with container.image set and pull_on_start false pulls an image it does not have, and never builds one', async (t) => {
  const { app, builds, pulls } = fakeEngine(t);
  await app.ensureImage('me/img:1', { container_image: 'me/img', pull_on_start: false });
  assert.strictEqual(pulls().length, 1);
  assert.strictEqual(builds().length, 0);
});
