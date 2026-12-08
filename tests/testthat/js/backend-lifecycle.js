// Drives the real native-r.js, native-py.js, container.js and utils.js under
// plain Node (no Electron) against fake Rscript, python3 and docker
// executables (fake-runtime.js).
// Usage: node backend-lifecycle.js <backends-dir> <results.jsonl> [name-regex]
// Appends one JSON line to the results file as each scenario starts,
// { event: "start", name }, and one as it ends, { event: "end", name, ok, ms,
// message }, so a run that is stopped still tells which scenarios ended and
// which were running. Each scenario fails after SCENARIO_LIMIT, and what it
// started is stopped before the next scenario of its lane begins
// (stopScenario()). Exits 0.
'use strict';

const fs = require('fs');
const net = require('net');
const http = require('http');
const os = require('os');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const { execFileSync, spawn } = require('child_process');

const backendsDir = path.resolve(process.argv[2]);
const resultsFile = process.argv[3];
const filter = process.argv[4] ? new RegExp(process.argv[4]) : null;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'shinyelectron-lifecycle-'));
const binDir = path.join(work, 'bin');
const dockerState = path.join(work, 'docker');
execFileSync(process.execPath, [path.join(__dirname, 'fake-runtime.js'), 'install', binDir]);
process.env.PATH = binDir + path.delimiter + process.env.PATH;
process.env.FAKE_DOCKER_STATE = dockerState;
process.env.FAKE_HARNESS_PID = String(process.pid);

const utils = require(path.join(backendsDir, 'utils.js'));
const NativeR = require(path.join(backendsDir, 'native-r.js')).constructor;
const NativePy = require(path.join(backendsDir, 'native-py.js')).constructor;
const Container = require(path.join(backendsDir, 'container.js')).constructor;
const reader = require(path.join(backendsDir, 'resource-usage.js')).createProcessReader();

// ---- helpers ----------------------------------------------------------------

// The scenario running, as the code of each scenario, and everything it
// awaits, sees it: what it started, so the runner can stop that should it
// run out of time, and whether it has.
const scenarioContext = new AsyncLocalStorage();

// Fail once the scenario running has run out of time, so that a scenario
// the runner has given up on starts nothing more and stops waiting.
function checkTime() {
  const scenario = scenarioContext.getStore();
  if (scenario && scenario.outOfTime) throw new Error('the scenario ran out of time');
}

const delay = (ms) => new Promise((resolve, reject) => setTimeout(() => {
  try {
    checkTime();
    resolve();
  } catch (err) {
    reject(err);
  }
}, ms));

const usedPorts = new Set();
async function freePort() {
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const p = srv.address().port;
        srv.close(() => resolve(p));
      });
    });
    if (!usedPorts.has(port)) {
      usedPorts.add(port);
      return port;
    }
  }
}

let appCounter = 0;
function makeApp(mode) {
  checkTime();
  const dir = path.join(work, 'apps', `app${++appCounter}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'fake-mode.json'), JSON.stringify(mode));
  const scenario = scenarioContext.getStore();
  if (scenario) scenario.apps.push(dir);
  return dir;
}

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
}
const runsOf = (app) => readLines(path.join(app, 'fake-runs.log'));
const diedAt = (app) => Number(readLines(path.join(app, 'fake-died.log'))[0]);
const killHelpers = (app) => {
  for (const pid of readLines(path.join(app, 'fake-helpers.log'))) {
    try { process.kill(Number(pid)); } catch { /* already gone */ }
  }
};
const requestsOf = (app) => readLines(path.join(app, 'fake-requests.log'));
const dockerCalls = () => readLines(path.join(dockerState, 'calls.log'));

// The shared reader, recording each call a backend makes to it.
function countingReader() {
  const calls = [];
  return {
    calls,
    tree: (pid) => {
      calls.push(`tree ${pid}`);
      return reader.tree(pid);
    },
    run: (command, args, options) => {
      calls.push(`run ${command} ${args.join(' ')}`);
      return reader.run(command, args, options);
    }
  };
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function record(backend) {
  const events = [];
  backend.on('status', (d) => events.push(d));
  return events;
}
const phases = (events) => events.map((e) => e.phase);

const isRunning = (child) => child.exitCode === null && child.signalCode === null;

async function waitFor(pred, ms, what) {
  const deadline = Date.now() + ms;
  for (;;) {
    checkTime();
    const value = pred();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await delay(20);
  }
}

// Settle a promise within ms or fail; returns { ok, value, error }. In a
// scenario that has run out of time meanwhile, it fails instead, so that one
// whose start the runner settled by stopping its backend goes no further.
function within(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
  });
  return Promise.race([
    Promise.resolve(promise).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error })),
    timeout
  ]).finally(() => clearTimeout(timer)).then((res) => {
    checkTime();
    return res;
  });
}

// Settle a scenario within ms or fail, as within() does. The scenario may
// start its clock again with startClock().
function withinLimit(scenario, promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    scenario.startClock = (limit, after = '') => {
      clearTimeout(timer);
      timer = setTimeout(
        () => reject(new Error(`timed out waiting for the scenario, for ${limit / 1000} seconds${after}`)), limit);
    };
  });
  scenario.startClock(ms);
  return Promise.race([
    Promise.resolve(promise).then((value) => ({ ok: true, value }), (error) => ({ ok: false, error })),
    timeout
  ]).finally(() => clearTimeout(timer));
}

// Give the running scenario ms from now, in place of what is left of its
// limit: for one whose limit leaves room for a slow setup, once that is done.
function startClock(ms) {
  scenarioContext.getStore().startClock(ms, ' after its setup');
}

// Mark a promise as handled now; scenarios inspect its result later.
function handled(promise) {
  promise.catch(() => {});
  return promise;
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}
function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}: expected ${e}, got ${a}`);
}

// Every backend a scenario creates, so the runner can stop them all even when
// a scenario fails halfway.
const created = [];
function newBackend(Backend) {
  checkTime();
  const be = new Backend();
  created.push(be);
  const scenario = scenarioContext.getStore();
  if (scenario) scenario.backends.push(be);
  return be;
}

// Start a process for the scenario running, which the runner stops should
// the scenario run out of time.
function startProcess(command, args, options) {
  checkTime();
  const child = spawn(command, args, options);
  const scenario = scenarioContext.getStore();
  if (scenario) scenario.children.push(child);
  return child;
}

// The fake runtime's processes, as `ps` lists them now; none when `ps`
// cannot be run.
function fakeProcesses() {
  let listed;
  try {
    listed = execFileSync('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8' });
  } catch {
    return [];
  }
  return listed.split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((m) => m && m[2].includes('fake-runtime.js'))
    .map((m) => ({ pid: Number(m[1]), command: m[2] }));
}

// The ids of the fake engine's containers that run one of `apps`.
function containersOf(apps) {
  const real = (dir) => {
    try {
      return fs.realpathSync(dir);
    } catch {
      return path.resolve(dir);
    }
  };
  const ours = new Set(apps.map(real));
  let files;
  try {
    files = fs.readdirSync(dockerState).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return files.filter((f) => {
    try {
      return ours.has(real(JSON.parse(fs.readFileSync(path.join(dockerState, f), 'utf8')).appDir));
    } catch {
      return false;
    }
  }).map((f) => path.basename(f, '.json'));
}

// Stop what a scenario that ran out of time started, so that none of it runs
// on into the next scenario of its lane: its backends; the fake servers,
// containers and helpers of its apps, as they recorded themselves there; the
// fake engine commands that name its containers; and the processes it
// started itself. Only processes of the fake runtime, as `ps` lists them
// now, are stopped by id, so an id the system has since given to a process
// outside the harness is left alone. Each wait has a time limit, so the lane
// always goes on.
async function stopScenario(scenario) {
  scenario.outOfTime = true;
  try {
    await within(Promise.all(scenario.backends.map((be) => Promise.resolve().then(() => be.stop()))),
      STOP_BACKENDS_LIMIT, 'its backends to stop');
  } catch { /* stop what is left all the same */ }
  const recorded = new Set(scenario.apps.flatMap((app) => [
    ...runsOf(app).map((line) => Number(line.split(' ')[0])),
    ...readLines(path.join(app, 'fake-helpers.log')).map(Number)
  ]));
  const containers = containersOf(scenario.apps);
  const pids = fakeProcesses()
    .filter((p) => recorded.has(p.pid) || containers.some((id) => p.command.includes(id)))
    .map((p) => p.pid);
  for (const pid of pids) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
  for (const child of scenario.children) {
    if (isRunning(child)) child.kill('SIGKILL');
  }
  const deadline = Date.now() + STOP_PROCESSES_LIMIT;
  while (Date.now() < deadline && (pids.some(isAlive) || scenario.children.some(isRunning))) {
    await delay(20);
  }
}

const config = (extra) => Object.assign(
  { runtime_strategy: 'system', app_slug: 'lifecycle-test' },
  extra
);

// ---- scenarios --------------------------------------------------------------

// Scenarios in the same lane run one after another; lanes run concurrently.
// A scenario fails after `limit` milliseconds, SCENARIO_LIMIT unless given.
const tests = [];
const test = (lane, name, fn, { limit } = {}) => tests.push({ lane, name, fn, limit });

const PROBE = 'GET /__shinyelectron_ready__';
const SUPERSEDED = 'START_SUPERSEDED';

// No scenario waits on how fast this machine is. Where one checks that
// something happens at once, rather than after a timeout or once a helper
// lets go of the output, it makes that timeout or helper ten minutes long
// and waits one minute at most, so only the order of events decides it.
// Other waits are long enough for a busy machine, where every process
// starts slowly and a backend's synchronous calls hold up every lane.
const NEVER = 10 * 60 * 1000;
const PATIENCE = 60 * 1000;
// The longest a scenario may take: longer than any one wait of a scenario,
// and more than twice the longest a scenario has taken on a busy machine (41
// seconds). The scenarios that wait out SUPERSEDED_TIMEOUT may take that
// much longer.
const SCENARIO_LIMIT = 90 * 1000;
// The startup timeout of the first start in the scenarios that check a
// superseded start leaves the next one alone. It must fall due once the
// next server or container is ready, so that it finds that one current,
// however long the next start takes on a busy machine.
const SUPERSEDED_TIMEOUT = 30 * 1000;
// The longest the runner takes to stop what a scenario that ran out of time
// started (stopScenario()): its backends, then the rest.
const STOP_BACKENDS_LIMIT = 10 * 1000;
const STOP_PROCESSES_LIMIT = 5 * 1000;
// test-backend-lifecycle.R allows a run these three limits together for each
// scenario of the longest lane; keep the two in step.

// The children a native backend starts, recorded as it starts each, so a
// scenario sees one however soon it ends: on a busy machine the harness may
// be held up for longer than a short startup timeout.
function childrenOf(be, handle) {
  const started = [];
  let current = be[handle];
  Object.defineProperty(be, handle, {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (child) => {
      if (child) started.push(child);
      current = child;
    }
  });
  return started;
}

async function startRunning(be, handle, extra) {
  const app = makeApp({ mode: 'serve', ...extra });
  const res = await within(
    be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  const child = be[handle];
  assert(child && isRunning(child), 'the server child is running');
  return { app, child };
}

for (const [label, Backend, handle] of [['R', NativeR, 'rProcess'], ['Python', NativePy, 'pyProcess']]) {
  const stopPhases = ['stopping_server', 'app_exit'];
  const idleStopPhases = label === 'R' ? ['stopping_server', 'app_exit'] : ['app_exit'];

  test(label, `${label}: start() probes readiness without requesting the UI`, async () => {
    const be = newBackend(Backend);
    const { app } = await startRunning(be, handle);
    const requests = requestsOf(app);
    assert(requests.length > 0, 'the server saw the probe');
    assert(requests.every((r) => r === PROBE), `requests: ${requests}`);
    await be.stop();
  });

  test(label, `${label}: stop() emits its statuses at once and resolves after the child exits`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const { child } = await startRunning(be, handle);
    const mark = events.length;
    const stopped = be.stop();
    assertEqual(phases(events.slice(mark)), stopPhases, 'statuses emitted by stop()');
    assert(stopped && typeof stopped.then === 'function', 'stop() returns a promise');
    const res = await within(stopped, PATIENCE, 'stop() to resolve');
    assert(res.ok, 'stop() resolves');
    assert(!isRunning(child), 'the child has exited when stop() resolves');
    assert(be[handle] === null, 'handle cleared');
    await delay(300);
    const all = phases(events);
    assert(!all.includes('server_crashed') && !all.includes('error'), `statuses: ${all}`);
  });

  test(label, `${label}: stop() without a running server`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const res = await within(be.stop(), 1000, 'stop() to resolve');
    assert(res.ok, 'stop() resolves');
    assertEqual(phases(events), idleStopPhases, 'statuses');
  });

  test(label, `${label}: a crash of the current child is reported`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const app = makeApp({ mode: 'crash' });
    const res = await within(
      be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: NEVER }) }),
      PATIENCE, 'start()'
    );
    assert(!res.ok, 'start() rejects');
    assert(/exited unexpectedly \(code 1\)/.test(res.error.message), `message: ${res.error.message}`);
    assert(phases(events).includes('server_crashed'), `statuses: ${phases(events)}`);
    assert(be[handle] === null, 'handle cleared');
  });

  test(label, `${label}: a child killed by a signal during startup is reported at once`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const app = makeApp({ mode: 'signal', signal: 'SIGKILL', delay: 1000 });
    // The startup timeout never comes, so only the child's death ends the start.
    const res = await within(
      be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: NEVER }) }),
      PATIENCE, 'start()'
    );
    assert(!res.ok, 'start() rejects');
    assert(diedAt(app) > 0, 'the child died');
    assert(/exited unexpectedly \(signal SIGKILL\)/.test(res.error.message), `message: ${res.error.message}`);
    assert(phases(events).includes('server_crashed'), `statuses: ${phases(events)}`);
    assert(be[handle] === null, 'handle cleared');
  });

  test(label, `${label}: a child that exits before its server is ready fails the start at once`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const app = makeApp({ mode: 'exit', code: 0, delay: 1000 });
    // The startup timeout never comes, so only the child's exit ends the start.
    const res = await within(
      be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: NEVER }) }),
      PATIENCE, 'start()'
    );
    assert(!res.ok, 'start() rejects');
    assert(diedAt(app) > 0, 'the child exited');
    assert(/exited before the Shiny server was ready/.test(res.error.message), `message: ${res.error.message}`);
    const last = events[events.length - 1];
    assertEqual(last.phase, 'error', 'last status');
    assert(last.detail && typeof last.detail.stderr === 'string', 'the error carries the stderr detail');
  });

  test(label, `${label}: an early exit is noticed while a helper still holds the output open`, async () => {
    const be = newBackend(Backend);
    // The helper holds the output open, and the startup timeout never comes,
    // for longer than the start may take, so only noticing the exit itself
    // ends the start.
    const app = makeApp({ mode: 'exit', code: 0, delay: 1000, holdStdio: NEVER });
    try {
      const res = await within(
        be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: NEVER }) }),
        PATIENCE, 'start()'
      );
      assert(!res.ok, 'start() rejects');
      assert(diedAt(app) > 0, 'the child exited');
      assert(/exited before the Shiny server was ready/.test(res.error.message), `message: ${res.error.message}`);
      const helper = Number(readLines(path.join(app, 'fake-helpers.log'))[0]);
      assert(helper && isAlive(helper), 'the helper still holds the output open');
      assert(be[handle] === null, 'handle cleared');
    } finally {
      killHelpers(app);
    }
  });

  test(label, `${label}: a startup timeout ends on the error status`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const app = makeApp({ mode: 'hang' });
    const started = childrenOf(be, handle);
    const p = handled(be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: 1200 }) }));
    const child = await waitFor(() => started[0], PATIENCE, 'the child to start');
    const res = await within(p, PATIENCE, 'start() to settle');
    assert(!res.ok, 'start() rejects');
    assert(/within 1\.2 seconds/.test(res.error.message), `message: ${res.error.message}`);
    await waitFor(() => !isRunning(child), PATIENCE, 'the timed-out child to exit');
    await delay(700);
    const all = phases(events);
    assertEqual(all[all.length - 1], 'error', 'last status');
    for (const phase of ['stopping_server', 'app_exit', 'server_crashed']) {
      assert(!all.includes(phase), `unexpected ${phase} in ${all}`);
    }
    assert(events[events.length - 1].detail && typeof events[events.length - 1].detail.stderr === 'string',
      'the error carries the stderr detail');
    assert(be[handle] === null, 'handle cleared');
  });

  test(label, `${label}: stop() during startup keeps the start from spawning`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const app = makeApp({ mode: 'serve' });
    const p = handled(be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: 10000 }) }));
    const mark = events.length;
    be.stop();
    const res = await within(p, PATIENCE, 'start() to settle');
    assert(!res.ok && res.error.code === SUPERSEDED, `start() result: ${res.ok ? 'resolved' : res.error.message}`);
    await delay(700);
    assertEqual(runsOf(app).length, 0, 'servers spawned');
    assert(be[handle] === null, 'no handle');
    assertEqual(phases(events.slice(mark)), idleStopPhases, 'statuses after stop()');
  });

  test(label, `${label}: stop() during the readiness wait settles the start quietly`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const app = makeApp({ mode: 'hang' });
    const p = handled(be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: NEVER }) }));
    const child = await waitFor(() => be[handle], PATIENCE, 'the child to spawn');
    const mark = events.length;
    be.stop();
    const res = await within(p, PATIENCE, 'start() to settle');
    assert(!res.ok && res.error.code === SUPERSEDED, `start() result: ${res.ok ? 'resolved' : res.error.message}`);
    await waitFor(() => !isRunning(child), PATIENCE, 'the child to exit');
    await delay(500);
    assertEqual(phases(events.slice(mark)), stopPhases, 'statuses after stop()');
  });

  test(label, `${label}: a superseded start leaves the next server alone`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const appA = makeApp({ mode: 'hang' });
    const started = childrenOf(be, handle);
    // A arms any timer of its startup timeout once it has begun, so that
    // timeout falls due no sooner than this.
    const earliestA = Date.now() + SUPERSEDED_TIMEOUT;
    const a = handled(be.start({
      appPath: appA, port: await freePort(), config: config({ startup_timeout: SUPERSEDED_TIMEOUT })
    }));
    await waitFor(() => started[0], PATIENCE, 'A to start its server');
    be.stop();
    const ra = await within(a, PATIENCE, 'A to settle');
    assert(!ra.ok && ra.error.code === SUPERSEDED, `A result: ${ra.ok ? 'resolved' : ra.error.message}`);
    // A armed any timer of its startup timeout before it settled, so that
    // timeout falls due by then at the latest, however long A took to get there.
    const deadlineA = Date.now() + SUPERSEDED_TIMEOUT;
    const { child: childB } = await startRunning(be, handle);
    assert(Date.now() < earliestA, 'B was ready before A\'s startup timeout could fall due');
    const mark = events.length;
    await delay(Math.max(0, deadlineA + 1500 - Date.now()));
    assert(be[handle] === childB && isRunning(childB), 'B is still the running server after A\'s deadline');
    assertEqual(phases(events.slice(mark)), [], 'statuses after B was ready');
    await be.stop();
  }, { limit: SCENARIO_LIMIT + SUPERSEDED_TIMEOUT });

  test(label, `${label}: a superseded start never reports its child's exit as a crash`, async () => {
    const be = newBackend(Backend);
    const events = record(be);
    const app = makeApp({ mode: 'hang', termExitCode: 1 });
    const p = handled(be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: NEVER }) }));
    const child = await waitFor(() => be[handle], PATIENCE, 'the child to spawn');
    const mark = events.length;
    // Supersede the start the way a newer start() does before it has spawned
    // a child of its own, so this start's child is still the current one.
    be.startToken++;
    const res = await within(p, PATIENCE, 'start() to settle');
    assert(!res.ok && res.error.code === SUPERSEDED, `start() result: ${res.ok ? 'resolved' : res.error.message}`);
    await waitFor(() => !isRunning(child), PATIENCE, 'the child to exit');
    await delay(300);
    assertEqual(phases(events.slice(mark)), [], 'statuses after the start was superseded');
    assert(be[handle] === null, 'the exited child is no longer the handle');
  });

  // An app that needs a package the fake runtime reports as missing, with
  // prompt_before_install on, so start() waits at the install prompt.
  const promptStart = async (be, slug) => {
    const app = makeApp({ mode: 'serve' });
    fs.writeFileSync(path.join(app, 'dependencies.json'), JSON.stringify({
      schema_version: '2', language: label === 'R' ? 'r' : 'python', packages: ['shiny']
    }));
    const events = record(be);
    const p = handled(be.start({
      appPath: app, port: await freePort(),
      config: config({ startup_timeout: PATIENCE, prompt_before_install: true, app_slug: slug })
    }));
    await waitFor(() => phases(events).includes('awaiting_install_confirmation'), PATIENCE, 'the install prompt');
    return { app, p };
  };
  const promptListeners = (be) => be.listenerCount('install-packages') + be.listenerCount('skip-install');

  test(label, `${label}: stop() settles a start that is waiting at the install prompt`, async () => {
    const be = newBackend(Backend);
    const { app, p } = await promptStart(be, `prompt-stop-${label}`);
    be.stop();
    const res = await within(p, 2000, 'start() to settle');
    assert(!res.ok && res.error.code === SUPERSEDED, `start() result: ${res.ok ? 'resolved' : res.error.message}`);
    assertEqual(promptListeners(be), 0, 'prompt listeners left');
    assertEqual(runsOf(app).length, 0, 'servers spawned');
  });

  test(label, `${label}: a newer start() settles a start that is waiting at the install prompt`, async () => {
    const be = newBackend(Backend);
    const { app, p } = await promptStart(be, `prompt-newer-${label}`);
    const { child } = await startRunning(be, handle);
    const res = await within(p, 2000, 'the first start() to settle');
    assert(!res.ok && res.error.code === SUPERSEDED, `start() result: ${res.ok ? 'resolved' : res.error.message}`);
    assertEqual(runsOf(app).length, 0, 'servers spawned for the first start');
    assert(be[handle] === child && isRunning(child), 'the newer start is running');
    await be.stop();
  });

  test(label, `${label}: skipping the install prompt lets the start go on`, async () => {
    const be = newBackend(Backend);
    const { p } = await promptStart(be, `prompt-skip-${label}`);
    be.emit('skip-install');
    const res = await within(p, PATIENCE + 5000, 'start()');
    assert(res.ok, `start() failed: ${res.error && res.error.message}`);
    assertEqual(promptListeners(be), 0, 'prompt listeners left');
    await be.stop();
  });

  test(label, `${label}: a newer start() stops the child of the start it replaces`, async () => {
    const be = newBackend(Backend);
    const appA = makeApp({ mode: 'hang' });
    const a = handled(be.start({ appPath: appA, port: await freePort(), config: config({ startup_timeout: NEVER }) }));
    const childA = await waitFor(() => be[handle], PATIENCE, 'A to spawn');
    const { child: childB } = await startRunning(be, handle);
    const ra = await within(a, PATIENCE, 'A to settle');
    assert(!ra.ok && ra.error.code === SUPERSEDED, `A result: ${ra.ok ? 'resolved' : ra.error.message}`);
    await waitFor(() => !isRunning(childA), PATIENCE, 'A\'s child to exit');
    assert(be[handle] === childB && isRunning(childB), 'B is the running server');
    await be.stop();
  });

  test(label, `${label}: readUsage reports the server and what it started, and nothing once stopped`, async () => {
    const be = newBackend(Backend);
    assertEqual(be.usageLabel, `${label} server`, 'usageLabel');
    assertEqual(await be.readUsage(reader), null, 'reading before start()');
    const { app, child } = await startRunning(be, handle, { holdStdio: NEVER });
    try {
      const helper = readLines(path.join(app, 'fake-helpers.log'))[0];
      assert(helper, 'the server started a helper');
      const reading = await be.readUsage(reader);
      assert(reading && reading.memoryBytes > 0, `reading: ${JSON.stringify(reading)}`);
      const pids = Object.keys(reading.cpuSeconds);
      assert(pids.includes(String(child.pid)) && pids.includes(helper),
        `the reading holds the server ${child.pid} and its helper ${helper}: ${pids}`);
      await be.stop();
      assert(be.servingProcess === null, 'stop() no longer names the server');
      assertEqual(await be.readUsage(reader), null, 'reading after stop()');
    } finally {
      killHelpers(app);
    }
  });

  test(label, `${label}: readUsage reports nothing while the server is starting`, async () => {
    const be = newBackend(Backend);
    const app = makeApp({ mode: 'hang' });
    const p = handled(be.start({ appPath: app, port: await freePort(), config: config({ startup_timeout: NEVER }) }));
    await waitFor(() => be[handle], PATIENCE, 'the child to spawn');
    assertEqual(await be.readUsage(reader), null, 'reading while starting');
    be.stop();
    await within(p, PATIENCE, 'start() to settle');
  });

  test(label, `${label}: readUsage reports nothing once the server has exited on its own, and only the new server after a retry`, async () => {
    const be = newBackend(Backend);
    const counted = countingReader();
    // The helper holds the output open, so 'close' comes only once it is gone.
    const { app: appA, child: childA } = await startRunning(be, handle, { holdStdio: NEVER });
    try {
      // Killed after it was ready, as by the OOM killer, with no stop().
      childA.kill('SIGKILL');
      await waitFor(() => !isRunning(childA), PATIENCE, 'the server to exit');
      assert(be[handle] === childA, 'the exited server is still the handle while its output is open');
      assertEqual(await be.readUsage(counted), null, 'reading once the server has exited');
      killHelpers(appA);
      await waitFor(() => be[handle] === null, PATIENCE, 'the handle to clear');
      assertEqual(await be.readUsage(counted), null, 'reading once the handle has cleared');
      // Retry as the error screen does: start() again with no stop().
      const appB = makeApp({ mode: 'serve' });
      const b = handled(be.start({ appPath: appB, port: await freePort(), config: config({ startup_timeout: PATIENCE }) }));
      assert(be.servingProcess === null, 'the new start no longer names the old server');
      const childB = await waitFor(() => be[handle], PATIENCE, 'B to spawn');
      assertEqual(await be.readUsage(counted), null, 'reading while B starts');
      assertEqual(counted.calls, [], 'reader calls before B was ready');
      const rb = await within(b, PATIENCE + 5000, 'B to start');
      assert(rb.ok, `B failed: ${rb.error && rb.error.message}`);
      const reading = await be.readUsage(counted);
      const pids = reading ? Object.keys(reading.cpuSeconds) : [];
      assert(pids.includes(String(childB.pid)) && !pids.includes(String(childA.pid)),
        `the reading holds B ${childB.pid} and not A ${childA.pid}: ${pids}`);
      assertEqual(counted.calls, [`tree ${childB.pid}`], 'reader calls');
      await be.stop();
    } finally {
      killHelpers(appA);
    }
  });
}

const containerConfig = (extra) => config({ container_engine: 'docker', ...extra });

test('container', 'Container: a startup timeout ends on the error status and removes its container', async () => {
  const be = newBackend(Container);
  const events = record(be);
  // lateLogs: one more log line arrives after the start has already failed.
  const app = makeApp({ mode: 'hang', lateLogs: 4000 });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: 1200 }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok, 'start() rejects');
  assert(/within 1\.2 seconds/.test(res.error.message), `message: ${res.error.message}`);
  const id = (/Container ID: ([0-9a-f]{12})\n/.exec(res.error.message) || [])[1];
  assert(id, `the message names the container: ${res.error.message}`);
  await waitFor(() => dockerCalls().includes(`rm -f ${id}`), PATIENCE, 'the container to be removed');
  const pid = Number(runsOf(app)[0].split(' ')[0]);
  await waitFor(() => !isAlive(pid), PATIENCE, 'the container to exit');
  await waitFor(() => dockerCalls().includes(`late-log ${id}`), PATIENCE, 'the late log line');
  await delay(500);
  const all = phases(events);
  assertEqual(all[all.length - 1], 'error', 'last status');
  for (const phase of ['stopping_server', 'cleanup', 'app_exit']) {
    assert(!all.includes(phase), `unexpected ${phase} in ${all}`);
  }
  assert(be.containerId === null, 'containerId cleared');
  const detail = events[events.length - 1].detail;
  assert(detail && /fake container log line/.test(detail.stderr) && /fake container error line/.test(detail.stderr),
    `the error carries the container logs: ${JSON.stringify(detail)}`);
});

test('container', 'Container: stop() during startup keeps the start from creating a container', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const app = makeApp({ mode: 'serve' });
  const p = handled(be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }));
  const mark = events.length;
  be.stop();
  const res = await within(p, PATIENCE, 'start() to settle');
  assert(!res.ok && res.error.code === SUPERSEDED, `start() result: ${res.ok ? 'resolved' : res.error.message}`);
  await delay(700);
  assert(!dockerCalls().some((c) => c.startsWith('run ') && c.includes(app)), 'no container was created');
  assertEqual(phases(events.slice(mark)), ['app_exit'], 'statuses after stop()');
});

test('container', 'Container: stop() during the readiness wait settles the start quietly', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const app = makeApp({ mode: 'hang' });
  const p = handled(be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }));
  const id = await waitFor(() => be.containerId, PATIENCE, 'the container to start');
  const mark = events.length;
  const stopped = be.stop();
  // The start settles once the engine answers what it was asked last.
  const res = await within(p, PATIENCE, 'start() to settle');
  assert(!res.ok && res.error.code === SUPERSEDED, `start() result: ${res.ok ? 'resolved' : res.error.message}`);
  const rs = await within(stopped, PATIENCE, 'stop() to resolve');
  assert(rs.ok, 'stop() resolves');
  await delay(300);
  assertEqual(phases(events.slice(mark)), ['stopping_server', 'cleanup', 'app_exit'], 'statuses after stop()');
  assertEqual(dockerCalls().filter((c) => c === `rm -f ${id}`).length, 1, 'removals of the container');
});

test('container', 'Container: a superseded start leaves the next container alone', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const appA = makeApp({ mode: 'hang' });
  // A arms any timer of its startup timeout once it has begun, so that
  // timeout falls due no sooner than this.
  const earliestA = Date.now() + SUPERSEDED_TIMEOUT;
  const a = handled(be.start({ appPath: appA, port: 3838, config: containerConfig({ startup_timeout: SUPERSEDED_TIMEOUT }) }));
  await waitFor(() => be.containerId, PATIENCE, 'A\'s container to start');
  be.stop();
  const ra = await within(a, PATIENCE, 'A to settle');
  assert(!ra.ok && ra.error.code === SUPERSEDED, `A result: ${ra.ok ? 'resolved' : ra.error.message}`);
  // A armed any timer of its startup timeout before it settled, so that
  // timeout falls due by then at the latest, however long A took to get there.
  const deadlineA = Date.now() + SUPERSEDED_TIMEOUT;
  const appB = makeApp({ mode: 'serve' });
  const rb = await within(
    be.start({ appPath: appB, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'B to start'
  );
  assert(rb.ok, `B failed: ${rb.error && rb.error.message}`);
  assert(Date.now() < earliestA, 'B was ready before A\'s startup timeout could fall due');
  const idB = be.containerId;
  const mark = events.length;
  await delay(Math.max(0, deadlineA + 1500 - Date.now()));
  assert(be.containerId === idB, 'B is still the current container after A\'s deadline');
  const calls = dockerCalls();
  assert(!calls.includes(`stop -t 3 ${idB}`) && !calls.includes(`rm -f ${idB}`), 'B was not torn down');
  assertEqual(phases(events.slice(mark)), [], 'statuses after B was ready');
  assert(requestsOf(appB).every((r) => r === PROBE), `requests: ${requestsOf(appB)}`);
  // The teardown runs in detached, unreferenced processes, so give the event
  // loop a timer to stay alive on while it finishes.
  await within(be.stop(), PATIENCE, 'stop() to resolve');
}, { limit: SCENARIO_LIMIT + SUPERSEDED_TIMEOUT });

test('container', 'Container: switching apps keeps the old teardown off the next app', async () => {
  const be = newBackend(Container);
  const appA = makeApp({ mode: 'serve' });
  const ra = await within(
    be.start({ appPath: appA, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'A to start'
  );
  assert(ra.ok, `A failed: ${ra.error && ra.error.message}`);
  const idA = be.containerId;
  // What main.js does for Back to Launcher followed by another container
  // app: drop the old listeners, stop, subscribe the next app, start it.
  be.removeAllListeners('status');
  const stopped = be.stop();
  const events = record(be);
  const appB = makeApp({ mode: 'serve' });
  const rb = await within(
    be.start({ appPath: appB, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'B to start'
  );
  assert(rb.ok, `B failed: ${rb.error && rb.error.message}`);
  const rs = await within(stopped, PATIENCE, 'A\'s teardown to finish');
  assert(rs.ok, 'stop() resolves');
  assert(dockerCalls().includes(`rm -f ${idA}`), 'A\'s container was removed');
  await delay(300);
  const all = phases(events);
  for (const phase of ['stopping_server', 'cleanup', 'app_exit']) {
    assert(!all.includes(phase), `unexpected ${phase} in ${all}`);
  }
  assertEqual(all[all.length - 1], 'server_ready', 'B\'s last status');
  await within(be.stop(), PATIENCE, 'stop() to resolve');
});

test('container', 'Container: a missing host port removes the container', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const app = makeApp({ mode: 'serve', noPort: true });
  const before = dockerCalls().length;
  // The startup timeout never comes, so only the failed host port ends the
  // start.
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok, 'start() rejects');
  assert(/Could not determine the container host port/.test(res.error.message), `message: ${res.error.message}`);
  const portCall = dockerCalls().slice(before).find((c) => c.startsWith('port '));
  const id = portCall && portCall.split(' ')[1];
  assert(id, 'the start asked for the host port');
  await waitFor(() => dockerCalls().includes(`rm -f ${id}`), PATIENCE, 'the container to be removed');
  assert(be.containerId === null, 'containerId cleared');
  const all = phases(events);
  assertEqual(all[all.length - 1], 'error', 'last status');
  for (const phase of ['stopping_server', 'cleanup', 'app_exit']) {
    assert(!all.includes(phase), `unexpected ${phase} in ${all}`);
  }
});

test('container', 'Container: an engine that never says the host port fails the start, and the container is removed', async () => {
  const be = newBackend(Container);
  const events = record(be);
  // The default limit, which the start must end well before: the test's
  // limit is 1 second.
  const defaultLimit = be.portTimeoutMs;
  be.portTimeoutMs = 1000;
  const app = makeApp({ mode: 'serve', portHang: true });
  // The startup timeout never comes, so only the time limit on the host
  // port ends the start.
  const t0 = Date.now();
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  const took = Date.now() - t0;
  assert(!res.ok && /Could not determine the container host port/.test(res.error.message),
    `message: ${res.ok ? 'resolved' : res.error.message}`);
  assert(took < defaultLimit, `the start ended before the default limit of ${defaultLimit} ms could: it took ${took} ms`);
  const portCall = dockerCalls().find((c) => c.startsWith('port ') && c.includes(' 3838/tcp'));
  const id = portCall && portCall.split(' ')[1];
  await waitFor(() => dockerCalls().includes(`rm -f ${id}`), PATIENCE, 'the container to be removed');
  assertEqual(events[events.length - 1].phase, 'error', 'last status');
});

test('container', 'Container: a container that stops just before the startup timeout is reported as stopped', async () => {
  const be = newBackend(Container);
  // It stops about nine seconds before the timeout, which leaves the backend
  // time to see the stop on a busy machine, and its log stream stays open
  // for fifteen seconds after, which the report waits for. So the wait for
  // the server ends, cancelled once the stop is seen or at the timeout at
  // the latest, while the stop is being reported, and must not replace it.
  be.logEndWaitMs = 30000;
  const app = makeApp({ mode: 'exit', code: 3, delay: 1000, lastChunk: 15000 });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: 10000 }) }),
    40000, 'start()'
  );
  const gap = Date.now() - diedAt(app);
  assert(!res.ok && /stopped before the Shiny server was ready \(exit code 3\)/.test(res.error.message),
    `message: ${res.ok ? 'resolved' : res.error.message}`);
  // The report waited for the log, past the moment the timeout came.
  assert(gap > 10000, `reported ${gap} ms after the container stopped`);
});

test('container', 'Container: a container that stops before its server is ready fails the start at once, with its last log lines', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const app = makeApp({ mode: 'exit', code: 3, delay: 1000 });
  // The startup timeout never comes, so only noticing the stop ends the
  // start.
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok, 'start() rejects');
  assert(/stopped before the Shiny server was ready \(exit code 3\)/.test(res.error.message), `message: ${res.error.message}`);
  assert(/fake container error line/.test(res.error.message), `the message holds the last log lines: ${res.error.message}`);
  assert(!/built before/.test(res.error.message), `message: ${res.error.message}`);
  const last = events[events.length - 1];
  assertEqual(last.phase, 'error', 'last status');
  assert(last.detail && /fake container log line/.test(last.detail.stderr), `detail: ${JSON.stringify(last.detail)}`);
  assert(be.containerId === null, 'containerId cleared');
});

test('container', 'Container: a start that fails on the image built before names the build error', async () => {
  const be = newBackend(Container);
  // The rebuild for this version failed, so the image built before is used.
  be.ensureImage = async () => ({
    reason: 'This version of the app could not build its container image, so the image built before was used.',
    error: 'The container image could not be built.\n\nPackages that did not install: xml2'
  });
  const app = makeApp({ mode: 'hang' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: 1200 }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok, 'start() rejects');
  assert(/within 1\.2 seconds/.test(res.error.message), `message: ${res.error.message}`);
  assert(/image built before/.test(res.error.message) && /Packages that did not install: xml2/.test(res.error.message),
    `the message names the build error: ${res.error.message}`);

  const stops = makeApp({ mode: 'exit', code: 1, delay: 1000 });
  const res2 = await within(
    be.start({ appPath: stops, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res2.ok, 'start() rejects');
  assert(/stopped before the Shiny server was ready/.test(res2.error.message) &&
    /Packages that did not install: xml2/.test(res2.error.message), `message: ${res2.error.message}`);
});

test('container', 'Container: a timeout after the engine stopped watching shows what the container printed, not what the engine said', async () => {
  const be = newBackend(Container);
  const events = record(be);
  // The stop watch fails, and --rm removes the container once it exits, so
  // only the followed log still holds what it printed.
  const app = makeApp({ mode: 'exit', code: 3, delay: 300, say: 1, waitFails: true });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: 3000 }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok && /within 3 seconds/.test(res.error.message), `message: ${res.ok ? 'resolved' : res.error.message}`);
  const last = events[events.length - 1];
  assertEqual(last.phase, 'error', 'last status');
  assert(last.detail && /^app line 1$/m.test(last.detail.stderr), `detail: ${JSON.stringify(last.detail)}`);
  assert(!/No such container/.test(last.detail.stderr), `detail: ${JSON.stringify(last.detail)}`);
});

test('container', 'Container: a container that stops before its server is ready reports the last of its log', async () => {
  const be = newBackend(Container);
  // The log follower exits with the container, but its last line arrives
  // only after the engine has reported the stop. The report may wait long
  // for it, so only the order of events decides the result.
  be.logEndWaitMs = NEVER;
  const app = makeApp({ mode: 'exit', code: 3, delay: 500, waitDelay: 200, lastChunk: 1000 });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok && /stopped before the Shiny server was ready/.test(res.error.message),
    `message: ${res.ok ? 'resolved' : res.error.message}`);
  assert(/last container log line/.test(res.error.message), `the message holds the last line: ${res.error.message}`);
});

test('container', 'Container: a container removed before its host port is read still reports what it printed', async () => {
  // The engine answers for the host port only after the container has
  // stopped and been removed.
  for (const [waitFails, stopped] of [[false, /stopped before the Shiny server was ready \(exit code 3\)/],
    [true, /stopped before the Shiny server was ready\./]]) {
    const be = newBackend(Container);
    const events = record(be);
    const app = makeApp({ mode: 'exit', code: 3, delay: 300, say: 1, portAfterStop: 3000, waitFails });
    // The startup timeout never comes, so only noticing the stop ends the
    // start.
    const res = await within(
      be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
      PATIENCE, 'start()'
    );
    const label = waitFails ? 'with the stop watch failing' : 'with the stop watch';
    assert(!res.ok && stopped.test(res.error.message), `${label}, message: ${res.ok ? 'resolved' : res.error.message}`);
    assert(/^app line 1$/m.test(res.error.message), `${label}, the message holds its log: ${res.error.message}`);
    assertEqual(events[events.length - 1].phase, 'error', `${label}, last status`);
    assert(be.containerId === null, `${label}, containerId cleared`);
  }
});

// The pids of the `docker logs -f` and `docker wait` the backend started for
// a container, once each has written its line, or what is there after a
// minute. The fake engine's commands start slowly on a busy machine, and a
// container's server can be ready before they have written theirs.
async function watchersOf(id) {
  const lines = (file) => readLines(path.join(dockerState, file)).filter((line) => line.endsWith(` ${id}`));
  const deadline = Date.now() + PATIENCE;
  while (!(lines('followers.log').length && lines('waiters.log').length) && Date.now() < deadline) {
    await delay(20);
  }
  return [...lines('followers.log'), ...lines('waiters.log')].map((line) => Number(line.split(' ')[0]));
}

test('container', 'Container: a crash after the server is ready is reported, and its last lines reach the app log', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const output = [];
  be.on('output', (line) => output.push(line));
  const app = makeApp({ mode: 'serve', crashAfter: 1500, code: 2 });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  const id = be.containerId;
  await waitFor(() => phases(events).includes('server_crashed'), PATIENCE, 'the crash to be reported');
  assert(output.includes('Error in server(): crashed after ready') && output.includes('Execution halted'),
    `output: ${JSON.stringify(output)}`);
  const crash = events[events.length - 1];
  assertEqual(crash.phase, 'server_crashed', 'last status');
  assert(/stopped unexpectedly \(exit code 2\)/.test(crash.message) && /Execution halted/.test(crash.message),
    `message: ${crash.message}`);
  assert(/Error in server\(\): crashed after ready/.test(crash.detail.stderr), `detail: ${JSON.stringify(crash.detail)}`);
  assert(be.containerId === null && be.servingContainerId === null, 'the container is no longer current');
  const watchers = await watchersOf(id);
  assertEqual(watchers.length, 2, 'watchers');
  await waitFor(() => watchers.every((pid) => !isAlive(pid)), PATIENCE, 'the watchers to end');
  const mark = events.length;
  await within(be.stop(), PATIENCE, 'stop() to resolve');
  assertEqual(phases(events.slice(mark)), ['app_exit'], 'statuses after stop()');
});

test('container', 'Container: a line rewritten with carriage returns, or one that never ends, reaches the app log in pieces', async () => {
  const be = newBackend(Container);
  const output = [];
  be.on('output', (line) => output.push(line));
  // A progress meter that rewrites its line, then output with no line end.
  const app = makeApp({ mode: 'serve', sayRaw: `step 1\rstep 2\rstep 3\r\n${'x'.repeat(10000)}` });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  await waitFor(() => output.filter((line) => /^x+$/.test(line)).length >= 2, PATIENCE, 'the long line to arrive');
  for (const step of ['step 1', 'step 2', 'step 3']) {
    assert(output.includes(step), `${step} is a line of its own: ${JSON.stringify(output.slice(0, 6))}`);
  }
  const pieces = output.filter((line) => /^x+$/.test(line)).map((line) => line.length);
  assertEqual(pieces, [4096, 4096], 'the pieces of the long line so far');
  await within(be.stop(), PATIENCE, 'stop() to resolve');
});

test('container', 'Container: a character the log delivers in two pieces reaches the app log whole', async () => {
  const be = newBackend(Container);
  const output = [];
  be.on('output', (line) => output.push(line));
  const app = makeApp({ mode: 'serve', splitSay: 'Größe: 5 µm\n' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  await waitFor(() => output.some((line) => /^Gr/.test(line)), PATIENCE, 'the line to arrive');
  assertEqual(output.filter((line) => /^Gr/.test(line)), ['Größe: 5 µm'], 'the line');
  await within(be.stop(), PATIENCE, 'stop() to resolve');
});

test('container', 'Container: a failed docker run keeps a character its output delivered in two pieces', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const app = makeApp({ mode: 'serve', runFails: 'docker: Error response from daemon: Größe ungültig.\n' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok && /Failed to start container \(exit code 125\)/.test(res.error.message),
    `message: ${res.ok ? 'resolved' : res.error.message}`);
  const detail = events[events.length - 1].detail;
  for (const [label, text] of [['message', res.error.message], ['Show details', detail.stderr]]) {
    assert(/Größe ungültig\./.test(text) && !/\uFFFD/.test(text), `${label}: ${JSON.stringify(text)}`);
  }
});

test('container', 'Container: a container that stops before its server is ready shows each line a progress meter rewrote as a line of its own', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const app = makeApp({
    mode: 'exit', code: 1, delay: 300,
    sayRaw: 'Downloading 10%\rDownloading 55%\rDownloading 100%\r\nError: no space left on device\n'
  });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok && /stopped before the Shiny server was ready/.test(res.error.message),
    `message: ${res.ok ? 'resolved' : res.error.message}`);
  const detail = events[events.length - 1].detail;
  for (const [label, text] of [['message', res.error.message], ['Show details', detail.stderr]]) {
    assert(!/\r/.test(text), `${label} holds a carriage return: ${JSON.stringify(text)}`);
    assert(/^Downloading 55%$/m.test(text) && /^Error: no space left on device$/m.test(text),
      `${label}: ${JSON.stringify(text)}`);
  }
});

test('container', 'Container: stopping a ready container reports no crash and stops following it', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const app = makeApp({ mode: 'serve' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  const id = be.containerId;
  const watchers = await watchersOf(id);
  assertEqual(watchers.length, 2, 'watchers');
  assert(watchers.every(isAlive), 'the backend follows the ready container');
  const output = [];
  be.on('output', (line) => output.push(line));
  const mark = events.length;
  await within(be.stop(), PATIENCE, 'stop() to resolve');
  await waitFor(() => watchers.every((pid) => !isAlive(pid)), PATIENCE, 'the watchers to end');
  await delay(500);
  assertEqual(phases(events.slice(mark)), ['stopping_server', 'cleanup', 'app_exit'], 'statuses after stop()');
  assertEqual(output, [], 'output after stop()');
});

test('container', 'Container: an error screen shows the last lines of the log and of the build error, and Show details all of them', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const buildLines = Array.from({ length: 60 }, (_, i) => `build line ${i + 1}`).join('\n');
  be.ensureImage = async () => ({
    reason: 'This version of the app could not build its container image, so the image built before was used.',
    error: `The container image could not be built.\n\n${buildLines}`
  });
  const app = makeApp({ mode: 'exit', code: 1, delay: 500, say: 40 });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok && /stopped before the Shiny server was ready/.test(res.error.message),
    `message: ${res.ok ? 'resolved' : res.error.message}`);
  const message = res.error.message;
  assert(/^app line 40$/m.test(message) && /^app line 26$/m.test(message) && !/^app line 25$/m.test(message),
    `the message holds the last 15 lines of the log: ${message}`);
  assert(/image built before was used/.test(message) && /^build line 60$/m.test(message) &&
    /^build line 46$/m.test(message) && !/^build line 45$/m.test(message),
    `the message holds the last 15 lines of the build error: ${message}`);
  assert(message.split('\n').length < 50, `the message has ${message.split('\n').length} lines`);
  const detail = events[events.length - 1].detail;
  assert(/^app line 1$/m.test(detail.stderr) && /^build line 1$/m.test(detail.stderr),
    `Show details holds all of both: ${JSON.stringify(detail)}`);
});

test('container', 'Container: a start whose image cannot be built ends on the error screen, with the last lines of the error', async () => {
  const be = newBackend(Container);
  const events = record(be);
  const lines = Array.from({ length: 40 }, (_, i) => `build line ${i + 1}`).join('\n');
  be.ensureImage = async () => {
    throw new Error(`The container image could not be built.\n\nImage: shinyelectron/lifecycle-test:latest\n${lines}`);
  };
  const app = makeApp({ mode: 'serve' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }),
    PATIENCE, 'start()'
  );
  assert(!res.ok && /^The container image could not be built\./.test(res.error.message),
    `start() result: ${res.ok ? 'resolved' : res.error.message}`);
  const last = events[events.length - 1];
  assertEqual(last.phase, 'error', 'last status');
  assert(/^The container image could not be built\.\n/.test(last.message) && /^build line 40$/m.test(last.message) &&
    /^build line 26$/m.test(last.message) && !/^build line 25$/m.test(last.message),
    `the message names the step, then the last 15 lines: ${last.message}`);
  assert(/^build line 1$/m.test(last.detail.stderr), `Show details holds all of it: ${JSON.stringify(last.detail)}`);
  assert(!dockerCalls().some((c) => c.startsWith('run ') && c.includes(app)), 'no container was created');
});

test('container', 'Container: a container stopped without being removed, as when the app quits, removes itself', async () => {
  const be = newBackend(Container);
  const app = makeApp({ mode: 'serve' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  const id = be.containerId;
  // At quit, only the detached `docker stop` outlives the app: the `docker rm`
  // that follows it is started by the app, which has gone by then.
  execFileSync('docker', ['stop', '-t', '3', id]);
  const pid = Number(runsOf(app)[0].split(' ')[0]);
  await waitFor(() => !isAlive(pid), PATIENCE, 'the container to exit');
  let gone = false;
  try {
    execFileSync('docker', ['inspect', id], { stdio: 'pipe' });
  } catch (err) {
    gone = /No such object/.test(String(err.stderr));
  }
  assert(gone, 'the stopped container is gone');
  await within(be.stop(), PATIENCE, 'stop() to resolve');
});

test('container', 'Container: readUsage reads the engine stats of a ready container only', async () => {
  const be = newBackend(Container);
  assertEqual(be.usageLabel, 'Container', 'usageLabel');
  assertEqual(await be.readUsage(reader), null, 'reading before start()');
  const app = makeApp({ mode: 'serve' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  const id = be.containerId;
  assertEqual(await be.readUsage(reader), { cpuPercent: 12.5, memoryBytes: 100 * 1024 * 1024 }, 'reading');
  assert(dockerCalls().includes(`stats --no-stream --format {{.CPUPerc}};{{.MemUsage}} ${id}`),
    `docker calls: ${dockerCalls()}`);
  const rs = await within(be.stop(), PATIENCE, 'stop() to resolve');
  assert(rs.ok, 'stop() resolves');
  assert(be.servingContainerId === null, 'stop() no longer names the container');
  const calls = dockerCalls().length;
  assertEqual(await be.readUsage(reader), null, 'reading after stop()');
  assertEqual(dockerCalls().length, calls, 'docker calls after stop()');
});

test('container', 'Container: readUsage reads a ready container that stopped on its own as not running', async () => {
  const be = newBackend(Container);
  const app = makeApp({ mode: 'serve' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  const id = be.containerId;
  // Before the backend hears that the container stopped, it can only ask
  // the engine, which no longer has it once --rm has removed it.
  const gone = { run: async () => { throw new Error(`Error response from daemon: No such container: ${id}`); } };
  assertEqual(await be.readUsage(gone), null, 'reading a container the engine has removed');
  // The app in the container dies, as in a crash. Once the backend has
  // reported that, it no longer asks the engine.
  const events = record(be);
  const pid = Number(runsOf(app)[0].split(' ')[0]);
  process.kill(pid, 'SIGKILL');
  await waitFor(() => phases(events).includes('server_crashed'), PATIENCE, 'the stop to be reported');
  const counted = countingReader();
  assertEqual(await be.readUsage(counted), null, 'reading after the stop');
  assertEqual(counted.calls, [], 'reader calls');
  await within(be.stop(), PATIENCE, 'stop() to resolve');
});

test('container', 'Container: readUsage reads the engine\'s whole answer, and nothing that arrives after stop()', async () => {
  const be = newBackend(Container);
  const app = makeApp({ mode: 'serve' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  const answering = (stdout) => ({ run: async () => stdout });
  assertEqual(await be.readUsage(answering('\n12.50%;100MiB / 1.944GiB\n')),
    { cpuPercent: 12.5, memoryBytes: 100 * 1024 * 1024 }, 'reading after a blank line');
  // An engine that answers only once the backend has stopped.
  let answer = null;
  const late = { run: () => new Promise((resolve) => { answer = resolve; }) };
  const reading = be.readUsage(late);
  await waitFor(() => answer, 1000, 'the engine to be asked');
  const rs = await within(be.stop(), PATIENCE, 'stop() to resolve');
  assert(rs.ok, 'stop() resolves');
  answer('12.50%;100MiB / 1.944GiB\n');
  assertEqual(await reading, null, 'reading answered after stop()');
});

test('container', 'Container: readUsage reads a stats call that fails once stop() has come as nothing, and one that fails while serving as a failure', async () => {
  const be = newBackend(Container);
  const app = makeApp({ mode: 'serve' });
  const res = await within(
    be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'start()'
  );
  assert(res.ok, `start() failed: ${res.error && res.error.message}`);
  // An engine that fails while the container is still serving.
  const failing = { run: async () => { throw new Error('the engine is down'); } };
  const failed = await within(be.readUsage(failing), 1000, 'the reading to settle');
  assert(!failed.ok && failed.error.message === 'the engine is down',
    `a failure while serving: ${JSON.stringify(failed.ok ? failed.value : failed.error.message)}`);
  // An engine that fails only once the backend has stopped, as it does when
  // the container is removed under it.
  let fail = null;
  const late = { run: () => new Promise((resolve, reject) => { fail = reject; }) };
  const reading = handled(within(be.readUsage(late), PATIENCE, 'the reading to settle'));
  await waitFor(() => fail, 1000, 'the engine to be asked');
  const rs = await within(be.stop(), PATIENCE, 'stop() to resolve');
  assert(rs.ok, 'stop() resolves');
  fail(new Error('Error response from daemon: No such container'));
  const stopped = await reading;
  assert(stopped.ok, `a failure after stop(): ${stopped.ok ? '' : stopped.error.message}`);
  assertEqual(stopped.value, null, 'reading that failed after stop()');
});

test('container', 'Container: readUsage reports nothing while the container is starting', async () => {
  const be = newBackend(Container);
  const app = makeApp({ mode: 'hang' });
  const p = handled(be.start({ appPath: app, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }));
  const id = await waitFor(() => be.containerId, PATIENCE, 'the container to start');
  assertEqual(await be.readUsage(reader), null, 'reading while starting');
  assert(!dockerCalls().some((c) => c.startsWith('stats ') && c.endsWith(id)), 'no stats were asked for');
  await within(be.stop(), PATIENCE, 'stop() to resolve');
  await within(p, PATIENCE, 'start() to settle');
});

test('container', 'Container: a new start() reads nothing until its own container is ready', async () => {
  const be = newBackend(Container);
  const counted = countingReader();
  const appA = makeApp({ mode: 'serve' });
  const ra = await within(
    be.start({ appPath: appA, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
    PATIENCE + 5000, 'A to start'
  );
  assert(ra.ok, `A failed: ${ra.error && ra.error.message}`);
  const idA = be.containerId;
  try {
    // A start() with no stop() first, while A's container is still current.
    const appB = makeApp({ mode: 'hang' });
    const b = handled(be.start({ appPath: appB, port: 3838, config: containerConfig({ startup_timeout: NEVER }) }));
    assertEqual(be.containerId, idA, 'the current container');
    assertEqual(await be.readUsage(counted), null, 'reading before B has a container');
    await waitFor(() => be.containerId && be.containerId !== idA, PATIENCE, 'B\'s container to start');
    assertEqual(await be.readUsage(counted), null, 'reading while B starts');
    assertEqual(counted.calls, [], 'reader calls');
    await within(be.stop(), PATIENCE, 'stop() to resolve');
    await within(b, PATIENCE, 'B to settle');
  } finally {
    await within(be.removeContainer(idA, 'docker', be.getContainerEnv()), PATIENCE, 'A\'s container to be removed');
  }
});

test('R', 'stop() does not wait for helpers holding the child\'s output open', async () => {
  const be = newBackend(NativeR);
  const { app, child } = await startRunning(be, 'rProcess', { holdStdio: NEVER });
  let closed = false;
  child.once('close', () => { closed = true; });
  try {
    const res = await within(be.stop(), PATIENCE, 'stop() to resolve');
    assert(res.ok, 'stop() resolves');
    assert(!closed, 'stop() resolved before the output pipes closed');
  } finally {
    killHelpers(app);
  }
});

test('probe', 'waitForServer probes 127.0.0.1 on a path apps do not serve', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const res = await within(utils.waitForServer(server.address().port, { timeout: PATIENCE }), PATIENCE + 5000, 'waitForServer');
    assert(res.ok, `waitForServer failed: ${res.error && res.error.message}`);
    assertEqual(seen, [PROBE], 'requests');
  } finally {
    server.close();
  }
});

test('probe', 'waitForServer keeps one attempt in flight when the server never answers', async () => {
  let connections = 0;
  let mostOpen = 0;
  const sockets = new Set();
  // The attempts that the server holds open: a socket counts until the probe
  // closes its end. The server reads what the probe sends, so that it sees
  // that end.
  const open = new Set();
  const server = net.createServer((socket) => {
    connections++;
    sockets.add(socket);
    open.add(socket);
    socket.resume();
    socket.on('end', () => open.delete(socket));
    socket.on('close', () => { open.delete(socket); sockets.delete(socket); });
    // Counted once the loop has handled the other sockets' events too, so
    // an attempt that closed just as the next one connected is not counted.
    setImmediate(() => { mostOpen = Math.max(mostOpen, open.size); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    // Polling stops at the first check after the server has seen five
    // attempts, however long they took.
    const res = await within(
      utils.waitForServer(server.address().port, {
        timeout: NEVER, interval: 100, attemptTimeout: 300, isCancelled: () => connections >= 5
      }),
      PATIENCE, 'waitForServer'
    );
    assert(!res.ok && /Stopped waiting/.test(res.error.message), `result: ${res.ok ? 'resolved' : res.error.message}`);
    // One attempt at a time stops at 5, or 6 if the server saw the fifth
    // late; doubling retries would be at 7 by then (1, 2 and 4 at a time).
    assert(connections >= 5 && connections <= 6, `connections: ${connections}`);
    // Two attempts at a time would also stop at 6; the server would then
    // hold two open at once.
    assert(mostOpen === 1, `most attempts open at once: ${mostOpen}`);
  } finally {
    for (const s of sockets) s.destroy();
    server.close();
  }
});

test('probe', 'the helper of a fake app exits once the harness is gone', async () => {
  // A stand-in for the harness, which the fake app and its helper watch.
  const harness = startProcess(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  const app = makeApp({ mode: 'hang', holdStdio: NEVER });
  const fake = startProcess(path.join(binDir, 'Rscript'), ['-e', `shiny::runApp('${app}', port = ${await freePort()})`], {
    stdio: 'ignore',
    env: { ...process.env, FAKE_HARNESS_PID: String(harness.pid) }
  });
  try {
    const helper = Number(await waitFor(() => readLines(path.join(app, 'fake-helpers.log'))[0], PATIENCE, 'the helper'));
    assert(isAlive(helper), 'the helper runs');
    harness.kill('SIGKILL');
    await waitFor(() => !isAlive(fake.pid), PATIENCE, 'the app to exit');
    await waitFor(() => !isAlive(helper), PATIENCE, 'the helper to exit');
  } finally {
    harness.kill('SIGKILL');
    fake.kill('SIGKILL');
    killHelpers(app);
  }
});

test('probe', 'killProcessTree sends SIGKILL only to a child that outlives SIGTERM', async () => {
  // Each child says "ready" once it is running (and, for the stubborn one,
  // once it ignores SIGTERM), so no signal arrives before that.
  const quick = startProcess(process.execPath, ['-e', "console.log('ready'); setInterval(() => {}, 1 << 30)"]);
  const stubborn = startProcess(process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1 << 30)"]);
  const ready = (child) => new Promise((resolve) => child.stdout.once('data', resolve));
  const killed = [];
  const kill = process.kill;
  process.kill = (pid, signal) => {
    if (signal === 'SIGKILL') killed.push(pid);
    return kill.call(process, pid, signal);
  };
  try {
    const res = await within(Promise.all([ready(quick), ready(stubborn)]), PATIENCE, 'the children to start');
    assert(res.ok, 'the children started');
    // Hold back the 500 ms fallback of each call, and run it only once the
    // quick child's exit has been seen, so a busy machine cannot make the
    // quick child look as if it outlived SIGTERM. Nothing awaits in between,
    // so no other lane sees the replaced setTimeout.
    const fallbacks = [];
    const realSetTimeout = global.setTimeout;
    global.setTimeout = (fn, ms) => {
      fallbacks.push({ fn, ms });
      return { unref() { return this; }, ref() { return this; } };
    };
    try {
      utils.killProcessTree(quick);
      utils.killProcessTree(stubborn);
    } finally {
      global.setTimeout = realSetTimeout;
    }
    assertEqual(fallbacks.map((f) => f.ms), [500, 500], 'fallback delays');
    await waitFor(() => !isRunning(quick), PATIENCE, 'the quick child to exit on SIGTERM');
    for (const { fn } of fallbacks) fn();
    await waitFor(() => !isRunning(stubborn), PATIENCE, 'the stubborn child to be killed');
    assert(!killed.includes(quick.pid), 'no SIGKILL for the child that exited on SIGTERM');
    assert(killed.includes(stubborn.pid), 'SIGKILL for the child that ignored SIGTERM');
  } finally {
    process.kill = kill;
    for (const child of [quick, stubborn]) {
      if (isRunning(child)) child.kill('SIGKILL');
    }
  }
});

// Run fn(seen) while posing as Windows, with spawn, execFileSync and
// console.error replaced by recorders, and return what they saw. fn must not
// await: the other lanes run between awaits and must never see the fakes.
function asWindows(fn) {
  const childProcess = require('child_process');
  const { spawn, execFileSync } = childProcess;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const consoleError = console.error;
  const seen = { spawned: [], execFileSync: [], logged: [] };
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    childProcess.spawn = (command, args, options) => {
      const call = { command, args, options, listeners: {}, unref: false };
      seen.spawned.push(call);
      return {
        on(event, listener) {
          call.listeners[event] = listener;
          return this;
        },
        unref() {
          call.unref = true;
          return this;
        }
      };
    };
    childProcess.execFileSync = (command, args, options) => {
      seen.execFileSync.push({ command, args, options });
    };
    console.error = (...args) => { seen.logged.push(args.join(' ')); };
    fn(seen);
  } finally {
    console.error = consoleError;
    childProcess.spawn = spawn;
    childProcess.execFileSync = execFileSync;
    Object.defineProperty(process, 'platform', platform);
  }
  return seen;
}

const taskkillArgs = (pid) => ['/pid', String(pid), '/f', '/t'];

test('probe', 'killProcessTree waits for taskkill on Windows by default', async () => {
  const proc = { pid: 4242 };
  let afterFirst;
  const seen = asWindows((s) => {
    utils.killProcessTree(proc);
    afterFirst = s.execFileSync.length;
    utils.killProcessTree(proc);
  });
  assertEqual(afterFirst, 1, 'taskkill runs after the first call');
  assertEqual(seen.execFileSync.map((c) => [c.command, c.args]),
    [['taskkill', taskkillArgs(proc.pid)]], 'execFileSync calls');
  const [{ options }] = seen.execFileSync;
  assertEqual(options.stdio, 'ignore', 'stdio');
  assertEqual(options.windowsHide, true, 'windowsHide');
  assertEqual(seen.spawned.length, 0, 'spawn calls');
});

test('probe', 'killProcessTree({ wait: false }) starts a detached taskkill on Windows and returns', async () => {
  const proc = { pid: 4243 };
  let afterFirst;
  const seen = asWindows((s) => {
    utils.killProcessTree(proc, { wait: false });
    afterFirst = s.spawned.length;
    utils.killProcessTree(proc, { wait: false });
    // A failed spawn reports through 'error'; the listener must log it, not throw.
    const onError = s.spawned[0] && s.spawned[0].listeners.error;
    if (onError) onError(new Error('spawn taskkill ENOENT'));
  });
  assertEqual(afterFirst, 1, 'taskkill started after the first call');
  assertEqual(seen.spawned.map((c) => [c.command, c.args]),
    [['taskkill', taskkillArgs(proc.pid)]], 'spawn calls');
  const [{ options, unref, listeners }] = seen.spawned;
  assertEqual(options.stdio, 'ignore', 'stdio');
  assertEqual(options.windowsHide, true, 'windowsHide');
  assertEqual(options.detached, true, 'detached');
  assert(unref, 'unref() was called');
  assert(typeof listeners.error === 'function', 'an error listener is attached');
  assert(seen.logged.some((line) => line.includes('ENOENT')), `logged: ${seen.logged}`);
  assertEqual(seen.execFileSync.length, 0, 'execFileSync calls');
});

test('probe', 'killProcessTree({ wait: false }) runs taskkill once more on Windows when it fails, and logs a second failure', async () => {
  // taskkill ends with `code` the `i`th time it runs.
  const ends = (s, i, code) => {
    const exit = s.spawned[i] && s.spawned[i].listeners.exit;
    if (exit) exit(code, null);
  };
  const twice = asWindows((s) => {
    utils.killProcessTree({ pid: 4244 }, { wait: false });
    ends(s, 0, 1);
    ends(s, 1, 1);
  });
  assertEqual(twice.spawned.map((c) => [c.command, c.args]),
    [['taskkill', taskkillArgs(4244)], ['taskkill', taskkillArgs(4244)]], 'taskkill runs');
  assert(twice.logged.some((line) => /could not stop process 4244 /.test(line)), `logged: ${twice.logged}`);

  const once = asWindows((s) => {
    utils.killProcessTree({ pid: 4245 }, { wait: false });
    ends(s, 0, 1);
    ends(s, 1, 0);
  });
  assertEqual(once.spawned.length, 2, 'taskkill runs when the second one succeeds');
  assertEqual(once.logged, [], 'logged when the second one succeeds');

  const first = asWindows((s) => {
    utils.killProcessTree({ pid: 4246 }, { wait: false });
    ends(s, 0, 0);
  });
  assertEqual(first.spawned.length, 1, 'taskkill runs when the first one succeeds');
  assertEqual(first.logged, [], 'logged when the first one succeeds');

  // taskkill ends with 128 when the process is not there: the tree has
  // already ended, and nothing is left to stop.
  const gone = asWindows((s) => {
    utils.killProcessTree({ pid: 4247 }, { wait: false });
    ends(s, 0, 128);
    ends(s, 1, 128);
  });
  assertEqual(gone.spawned.length, 1, 'taskkill runs when the tree has ended');
  assertEqual(gone.logged, [], 'logged when the tree has ended');
});

for (const [label, Backend, handle] of [['R', NativeR, 'rProcess'], ['Python', NativePy, 'pyProcess']]) {
  test('probe', `${label}: stop() waits for taskkill on Windows unless given { wait: false }`, async () => {
    // A child that never exits; nothing awaits the stop() promises.
    const fakeChild = (pid) => ({ pid, exitCode: null, signalCode: null, once() { return this; } });
    const quitting = new Backend();
    const handingOver = new Backend();
    quitting[handle] = fakeChild(5151);
    handingOver[handle] = fakeChild(5152);
    const seen = asWindows(() => {
      quitting.stop();
      handingOver.stop({ wait: false });
    });
    assertEqual(seen.execFileSync.map((c) => c.args), [taskkillArgs(5151)], 'taskkill run by stop()');
    assertEqual(seen.spawned.map((c) => c.args), [taskkillArgs(5152)],
      'taskkill started by stop({ wait: false })');
  });
}

test('probe', 'waitForServer stops polling once cancelled', async () => {
  const port = await freePort();
  // Cancelled from the fourth check on.
  let checks = 0;
  const res = await within(
    utils.waitForServer(port, { timeout: NEVER, interval: 100, isCancelled: () => ++checks > 3 }),
    PATIENCE, 'waitForServer'
  );
  assert(!res.ok && /Stopped waiting/.test(res.error.message), `result: ${res.ok ? 'resolved' : res.error.message}`);
  assertEqual(checks, 4, 'checks before it stopped');
  await delay(500);
  assertEqual(checks, 4, 'checks after it stopped');
});

test('probe', 'stopAll stops every backend and survives one that throws', async () => {
  const be = newBackend(NativeR);
  const { child } = await startRunning(be, 'rProcess');
  const calls = [];
  utils.stopAll([null, { stop() { calls.push('bad'); throw new Error('boom'); } }, be, undefined]);
  assertEqual(calls, ['bad'], 'the throwing backend was called');
  await waitFor(() => !isRunning(child), PATIENCE, 'the R child to exit');
});

test('probe', 'stopAll stops a backend whose status listener throws', async () => {
  const be = newBackend(NativeR);
  const { child } = await startRunning(be, 'rProcess');
  be.on('status', () => { throw new Error('window is gone'); });
  let threw = false;
  try { utils.stopAll([be]); } catch { threw = true; }
  assert(!threw, 'stopAll did not throw');
  await waitFor(() => !isRunning(child), PATIENCE, 'the R child to exit');
});

// ---- the runner itself ------------------------------------------------------

// With SHINYELECTRON_LIFECYCLE_SELF_TEST set, the "harness" lane checks that
// the runner stops what a scenario that runs out of time started before the
// next scenario of its lane begins. Its first scenario runs out of time on
// purpose, so the lane runs only then.
if (process.env.SHINYELECTRON_LIFECYCLE_SELF_TEST) {
  const left = {};
  test('harness', 'harness: a scenario that runs out of time', async () => {
    const r = newBackend(NativeR);
    const { app, child } = await startRunning(r, 'rProcess', { holdStdio: NEVER });
    left.server = child;
    left.helper = Number(readLines(path.join(app, 'fake-helpers.log'))[0]);
    const container = newBackend(Container);
    const containerApp = makeApp({ mode: 'serve' });
    const res = await within(
      container.start({ appPath: containerApp, port: 3838, config: containerConfig({ startup_timeout: PATIENCE }) }),
      PATIENCE + 5000, 'the container to start'
    );
    assert(res.ok, `the container did not start: ${res.error && res.error.message}`);
    left.container = Number(runsOf(containerApp)[0].split(' ')[0]);
    // A process of its own, which ends once the harness is gone.
    left.process = startProcess(process.execPath, ['-e',
      `setInterval(() => { try { process.kill(${process.pid}, 0); } catch { process.exit(0); } }, 500)`],
    { stdio: 'ignore' });
    // A start that settles only once the runner stops its backend, and an
    // app for one more start after that, which must not come.
    const hanging = newBackend(NativeR);
    const hangApp = makeApp({ mode: 'hang' });
    const lateApp = makeApp({ mode: 'serve' });
    const latePort = await freePort();
    left.started = true;
    // The time runs out soon after the setup, however long that took.
    startClock(10 * 1000);
    await Promise.all([
      (async () => {
        try {
          await waitFor(() => false, NEVER, 'the time to run out');
        } finally {
          left.gaveUp = true;
        }
      })(),
      (async () => {
        try {
          const res = await within(
            hanging.start({ appPath: hangApp, port: await freePort(), config: config({ startup_timeout: NEVER }) }),
            NEVER, 'a start that never ends'
          );
          left.hanging = res.ok ? 'it resolved' : res.error.message;
          // Only a start the runner settled, by stopping its backend, counts:
          // on a busy machine one may end on its own first.
          if (!res.ok && res.error.code === SUPERSEDED) {
            left.late = handled(hanging.start({ appPath: lateApp, port: latePort, config: config({ startup_timeout: PATIENCE }) }));
          }
        } finally {
          left.settled = true;
        }
      })()
    ]);
  }, {
    // Room for both starts above, each of which may take PATIENCE and five
    // seconds on a busy machine, and ten seconds more. Once they have
    // started, startClock() leaves ten seconds.
    limit: 2 * (PATIENCE + 5000) + 10 * 1000
  });

  test('harness', 'harness: the next scenario of its lane finds nothing the one before started still running', async () => {
    assert(left.started, 'the scenario before it started everything');
    assert(!isRunning(left.server), 'its R server has ended');
    assert(!isAlive(left.helper), 'the helper of its R server has ended');
    assert(!isAlive(left.container), 'its container has ended');
    assert(!isRunning(left.process), 'the process it started itself has ended');
    assert(left.gaveUp, 'it no longer waits');
    // Its start settles once the runner has stopped its backend, which may
    // take a while on a busy machine.
    await waitFor(() => left.settled, PATIENCE, 'its start to settle');
    assert(left.late === undefined,
      `it started nothing once its start was settled by the runner; that start ended with: ${left.hanging}`);
  });
}

// ---- runner -----------------------------------------------------------------

(async () => {
  const selected = tests.filter((t) => !filter || filter.test(t.name));
  const lanes = new Map();
  for (const t of selected) {
    if (!lanes.has(t.lane)) lanes.set(t.lane, []);
    lanes.get(t.lane).push(t);
  }
  const report = (event) => fs.appendFileSync(resultsFile, JSON.stringify(event) + '\n');
  fs.writeFileSync(resultsFile, '');
  await Promise.all([...lanes.values()].map(async (lane) => {
    for (const t of lane) {
      report({ event: 'start', name: t.name });
      const t0 = Date.now();
      const limit = t.limit || SCENARIO_LIMIT;
      const scenario = { backends: [], apps: [], children: [], outOfTime: false };
      let res;
      let outOfTime = false;
      try {
        res = await withinLimit(scenario, scenarioContext.run(scenario, async () => t.fn()), limit);
      } catch (error) {
        res = { ok: false, error };
        outOfTime = true;
      }
      const end = { event: 'end', name: t.name, ok: res.ok, ms: Date.now() - t0 };
      if (!res.ok) end.message = String(res.error && res.error.stack || res.error);
      report(end);
      // A scenario that runs out of time runs on; what it started must not
      // meet the next scenario of the lane.
      if (outOfTime) await stopScenario(scenario);
    }
  }));
  reader.close();
  try {
    await within(Promise.all(created.map((be) => be.stop())), 5000, 'backends to stop');
  } catch { /* the fake runtimes also exit on their own once we are gone */ }
  try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(0);
})();
