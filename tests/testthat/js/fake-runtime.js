// Stand-in for Rscript, python3 and docker used by backend-lifecycle.js.
// Called through small shell wrappers as: fake-runtime.js <R|python|docker> ...
// A Shiny "run" (or a container) reads <appDir>/fake-mode.json to decide how
// to behave:
//   serve  answer every HTTP request with 404 and log the request
//   hang   never bind the port
//   crash  print an error and exit with status 1
//   signal die by `signal` (default SIGKILL) after `delay` ms, never listening
//   exit   exit with `code` (default 0) after `delay` ms, never listening
// With say: <n>, it first prints n lines, "app line 1" and on, on stderr.
// With sayRaw: <text>, it prints that text as it is, on stderr: a serving app
// once it listens, an app that exits or dies at once. With splitSay: <text>,
// a serving app prints that text once it listens, in two writes 300 ms
// apart, cut inside its first character that takes more than one byte; a
// container does so only once the backend watches it, as described below.
// With crashAfter: <ms>, a serving app prints two lines of an R error on
// stderr that long after it listens and exits with `code` (default 1).
// With holdStdio: <ms>, it also starts a helper that keeps its stdout and
// stderr open for that long, or until the harness is gone. With
// termExitCode: <n>, it exits with status n on SIGTERM, as a process killed
// by taskkill /f does on Windows. Every run is recorded in
// <appDir>/fake-runs.log. A fake container starts the clock on its exit
// (delay, crashAfter) only once the backend watches it: once a `docker logs
// -f` and a `docker wait` for it have started and, unless the mode holds
// `docker port` back, its host port has been read. The fake engine's
// commands start far more slowly than Docker's, so no test depends on how
// fast they start.
// The fake docker keeps its containers in $FAKE_DOCKER_STATE and logs every
// call there in calls.log. A container run with --rm is gone, as Docker
// removes it, once its process has ended. What a container prints goes to
// <id>.out there. `docker logs` prints a line on each stream and then what
// the container printed, on stderr; with -f it follows the container until
// its process ends and records its own pid in followers.log. With
// lastChunk: <ms>, the follower exits as the container does, but a helper it
// started first holds its output open and prints one more line that long
// after the container ends.
// With lateLogs: <ms>, it ignores SIGTERM instead and prints one more line
// after that long, like log output still in the pipe when the backend stops
// following the logs. `docker wait` prints the container's exit code once
// its process ends, `waitDelay` ms later: the code it exited with, or 137
// when it was killed. It records its pid in waiters.log. With waitFails:
// true, it fails at once. With runFails: <text>, `docker run` fails with
// status 125, printing that text on stderr in two writes 300 ms apart, cut
// inside its first character that takes more than one byte. `docker port`
// records its pid in ports.log when it answers. With noPort: true, it fails
// for the container; with portHang: true, it never answers; with
// portAfterStop: <ms>, it answers that the container does not exist that
// long after the container has ended. With FAKE_DOCKER_START_DELAY: <ms>,
// `wait`, `logs` and `port` start that much more slowly, as on a busy
// machine. `docker stats` prints the same numbers for every container it
// has, 12.50 % and 100 MiB, while its process runs, then Docker's empty
// stats, `0.00%;0B / 0B`, until it is removed. Every command fails for a
// container it does not have, saying so as Docker does.
// With FAKE_RUNTIME_START_DELAY: <ms>, every Rscript, python3 and docker
// command starts that much more slowly, as on a busy machine. The backends
// run some of them synchronously, which holds up every lane of the harness.
// `fake-runtime.js install <dir>` writes the Rscript, python3 and docker
// wrappers.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const [lang, ...args] = process.argv.slice(2);

const runtimeStartDelay = Number(process.env.FAKE_RUNTIME_START_DELAY);
if (runtimeStartDelay > 0 && ['R', 'python', 'docker'].includes(lang)) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, runtimeStartDelay);
}

function appendLine(file, line) {
  fs.appendFileSync(file, line + '\n');
}

// Exit once the test harness is gone, so a failed test never leaves a fake
// server behind. Containers are detached from the short-lived `docker run`,
// so everything watches the harness process itself.
function exitWithHarness() {
  const harness = Number(process.env.FAKE_HARNESS_PID);
  if (!harness) return;
  setInterval(() => {
    try {
      process.kill(harness, 0);
    } catch {
      process.exit(0);
    }
  }, 500).unref();
}

function readMode(appDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(appDir, 'fake-mode.json'), 'utf8'));
  } catch {
    return { mode: 'serve' };
  }
}

// Whether `file` in the fake engine's state folder has a line for `id`.
function hasLineFor(state, file, id) {
  try {
    return fs.readFileSync(path.join(state, file), 'utf8').split('\n').some((line) => line.endsWith(` ${id}`));
  } catch {
    return false;
  }
}

// Run `fn` once the backend watches the fake container `watch` ({ state, id })
// as the header describes; at once for an app run without a container.
function whenWatched(watch, mode, fn) {
  if (!watch) {
    fn();
    return;
  }
  const watched = () => hasLineFor(watch.state, 'followers.log', watch.id) &&
    hasLineFor(watch.state, 'waiters.log', watch.id) &&
    (mode.noPort || mode.portAfterStop !== undefined || hasLineFor(watch.state, 'ports.log', watch.id));
  const check = setInterval(() => {
    if (!watched()) return;
    clearInterval(check);
    fn();
  }, 20);
}

function runApp(appDir, port, watch = null) {
  exitWithHarness();

  const mode = readMode(appDir);
  appendLine(path.join(appDir, 'fake-runs.log'), `${process.pid} ${port}`);

  if (mode.termExitCode !== undefined) {
    process.on('SIGTERM', () => process.exit(mode.termExitCode));
  }

  for (let i = 1; i <= (mode.say || 0); i++) process.stderr.write(`app line ${i}\n`);

  if (mode.holdStdio) {
    // A helper that inherits our stdio keeps the parent's pipes open after
    // we exit, which delays the child's 'close' event but not its 'exit'.
    // It outlives us on purpose, so it watches the harness instead.
    const helper = spawn(process.execPath, [__filename, 'hold', String(mode.holdStdio)], {
      stdio: 'inherit',
      detached: true
    });
    appendLine(path.join(appDir, 'fake-helpers.log'), String(helper.pid));
    helper.unref();
  }

  if (mode.mode === 'signal' || mode.mode === 'exit') {
    if (mode.sayRaw) process.stderr.write(mode.sayRaw);
    whenWatched(watch, mode, () => setTimeout(() => {
      appendLine(path.join(appDir, 'fake-died.log'), String(Date.now()));
      if (mode.mode === 'signal') process.kill(process.pid, mode.signal || 'SIGKILL');
      else process.exit(mode.code || 0);
    }, mode.delay || 1000));
    return;
  }
  if (mode.mode === 'crash') {
    process.stderr.write('Error in runApp(): boom\n');
    whenWatched(watch, mode, () => setTimeout(() => process.exit(1), mode.delay || 100));
    return;
  }
  if (mode.mode === 'hang') {
    setInterval(() => {}, 1 << 30);
    return;
  }
  const server = http.createServer((req, res) => {
    appendLine(path.join(appDir, 'fake-requests.log'), `${req.method} ${req.url}`);
    res.statusCode = 404;
    res.end('Not Found');
  });
  server.listen(port, '127.0.0.1', () => {
    process.stderr.write(`Listening on http://127.0.0.1:${port}\n`);
    if (mode.sayRaw) process.stderr.write(mode.sayRaw);
    if (mode.splitSay) {
      whenWatched(watch, mode, () => {
        const bytes = Buffer.from(mode.splitSay);
        const at = cutInside(mode.splitSay);
        fs.writeSync(2, bytes.subarray(0, at));
        setTimeout(() => fs.writeSync(2, bytes.subarray(at)), 300);
      });
    }
    if (!mode.crashAfter) return;
    whenWatched(watch, mode, () => setTimeout(() => {
      process.stderr.write('Error in server(): crashed after ready\nExecution halted\n');
      appendLine(path.join(appDir, 'fake-died.log'), String(Date.now()));
      process.exit(mode.code || 1);
    }, mode.crashAfter));
  });
}

// The byte offset just past the first byte of the first character of `text`
// that takes more than one, where a pipe can cut it in two.
function cutInside(text) {
  const cut = [...text].findIndex((ch) => Buffer.byteLength(ch) > 1);
  return Buffer.byteLength([...text].slice(0, cut).join('')) + 1;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function fakeDocker() {
  const state = process.env.FAKE_DOCKER_STATE;
  fs.mkdirSync(state, { recursive: true });
  appendLine(path.join(state, 'calls.log'), args.join(' '));
  const containerFile = (id) => path.join(state, `${id}.json`);
  const exitFile = (id) => path.join(state, `${id}.exit`);
  const outFile = (id) => path.join(state, `${id}.out`);
  // The container, or null when there is none. One run with --rm is removed
  // once its process has ended.
  const readContainer = (id) => {
    let container;
    try {
      container = JSON.parse(fs.readFileSync(containerFile(id), 'utf8'));
    } catch {
      return null;
    }
    if (container.rm && !isAlive(container.pid)) {
      try { fs.unlinkSync(containerFile(id)); } catch { /* already removed */ }
      return null;
    }
    return container;
  };
  const noSuchContainer = (id) => {
    process.stderr.write(`Error response from daemon: No such container: ${id}\n`);
    process.exit(1);
  };
  const killContainer = (id) => {
    const container = readContainer(id);
    if (!container) return;
    try { process.kill(container.pid); } catch { /* already gone */ }
  };

  // FAKE_DOCKER_START_DELAY: <ms> makes `wait`, `logs` and `port` that much
  // slower to start, as on a busy machine.
  const startDelay = Number(process.env.FAKE_DOCKER_START_DELAY);
  if (startDelay > 0 && ['wait', 'logs', 'port'].includes(args[0])) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, startDelay);
  }

  switch (args[0]) {
    case '--version':
      process.stdout.write('Docker version 27.0.0\n');
      return;
    case 'context':
      process.stdout.write('unix:///fake/docker.sock\n');
      return;
    case 'image':
      return; // `image inspect`: the image is always there
    case 'run': {
      // The first -v mounts the app directory at /app.
      const mount = args[args.indexOf('-v') + 1];
      const appDir = mount.slice(0, mount.lastIndexOf(':/app'));
      const rm = args.includes('--rm');
      const runFails = readMode(appDir).runFails;
      if (runFails) {
        const bytes = Buffer.from(runFails);
        const at = cutInside(runFails);
        fs.writeSync(2, bytes.subarray(0, at));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
        fs.writeSync(2, bytes.subarray(at));
        process.exit(125);
      }
      const probe = net.createServer();
      probe.listen(0, '127.0.0.1', () => {
        const port = probe.address().port;
        probe.close(() => {
          const id = crypto.randomBytes(32).toString('hex');
          const short = id.slice(0, 12);
          const out = fs.openSync(outFile(short), 'a');
          const container = spawn(process.execPath, [__filename, 'container', appDir, String(port), exitFile(short)], {
            detached: true,
            stdio: ['ignore', out, out]
          });
          fs.closeSync(out);
          container.unref();
          fs.writeFileSync(containerFile(short), JSON.stringify({ pid: container.pid, port, appDir, rm }));
          process.stdout.write(id + '\n');
        });
      });
      return;
    }
    case 'port': {
      const container = readContainer(args[1]);
      if (!container) noSuchContainer(args[1]);
      const mode = readMode(container.appDir);
      if (mode.noPort) process.exit(1);
      if (mode.portHang) {
        exitWithHarness();
        setInterval(() => {}, 1 << 30);
        return;
      }
      if (mode.portAfterStop !== undefined) {
        exitWithHarness();
        setInterval(() => {
          if (readContainer(args[1])) return;
          setTimeout(() => noSuchContainer(args[1]), mode.portAfterStop);
        }, 50);
        return;
      }
      appendLine(path.join(state, 'ports.log'), `${process.pid} ${args[1]}`);
      process.stdout.write(`127.0.0.1:${container.port}\n`);
      return;
    }
    case 'inspect': {
      const id = args[args.length - 1];
      const container = readContainer(id);
      if (!container) {
        process.stderr.write(`Error: No such object: ${id}\n`);
        process.exit(1);
      }
      process.stdout.write(`${JSON.stringify([{ State: { Running: isAlive(container.pid) } }])}\n`);
      return;
    }
    case 'wait': {
      exitWithHarness();
      const id = args[args.length - 1];
      const container = readContainer(id);
      if (!container) noSuchContainer(id);
      appendLine(path.join(state, 'waiters.log'), `${process.pid} ${id}`);
      const mode = readMode(container.appDir);
      if (mode.waitFails) {
        process.stderr.write('Error response from daemon: the wait was cut off\n');
        process.exit(1);
      }
      const watch = setInterval(() => {
        if (isAlive(container.pid)) return;
        clearInterval(watch);
        setTimeout(() => {
          let code = '137';
          try { code = fs.readFileSync(exitFile(id), 'utf8').trim(); } catch { /* killed */ }
          process.stdout.write(`${code}\n`);
          process.exit(0);
        }, mode.waitDelay || 0);
      }, 50);
      return;
    }
    case 'logs': {
      const id = args[args.length - 1];
      const container = readContainer(id);
      if (!container) noSuchContainer(id);
      process.stdout.write('fake container log line\n');
      process.stderr.write('fake container error line\n');
      // What the container printed from byte `from` on, as it is, so a
      // character the container wrote in two pieces arrives in two pieces;
      // returns where it ends.
      const printFrom = (from) => {
        let bytes = Buffer.alloc(0);
        try { bytes = fs.readFileSync(outFile(id)); } catch { /* printed nothing */ }
        if (bytes.length > from) process.stderr.write(bytes.subarray(from));
        return Math.max(from, bytes.length);
      };
      let printedTo = printFrom(0);
      if (args[1] !== '-f') return;
      exitWithHarness();
      const mode = readMode(container.appDir);
      if (mode.lastChunk) {
        // The helper shares this follower's output, so the backend sees the
        // stream close only once the helper has printed and ended too.
        const ready = path.join(state, `${id}.chunk-ready`);
        spawn(process.execPath, [__filename, 'chunk', String(container.pid), String(mode.lastChunk), ready], {
          stdio: 'inherit'
        }).unref();
        const started = Date.now();
        while (!fs.existsSync(ready) && Date.now() - started < 30000) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
      appendLine(path.join(state, 'followers.log'), `${process.pid} ${id}`);
      const lateLogs = mode.lateLogs;
      if (lateLogs) {
        process.on('SIGTERM', () => {});
        setTimeout(() => {
          process.stdout.write('late container log line\n');
          appendLine(path.join(state, 'calls.log'), `late-log ${id}`);
          process.exit(0);
        }, lateLogs);
      } else {
        setInterval(() => {
          printedTo = printFrom(printedTo);
          if (!isAlive(container.pid)) process.exit(0);
        }, 50);
      }
      return;
    }
    case 'stats': {
      // `stats --no-stream --format <template> <id>`
      const container = readContainer(args[args.length - 1]);
      if (!container) noSuchContainer(args[args.length - 1]);
      let running = true;
      try { process.kill(container.pid, 0); } catch { running = false; }
      process.stdout.write(running ? '12.50%;100MiB / 1.944GiB\n' : '0.00%;0B / 0B\n');
      return;
    }
    case 'stop':
      killContainer(args[args.length - 1]);
      return;
    case 'rm': {
      const id = args[args.length - 1];
      killContainer(id);
      try { fs.unlinkSync(containerFile(id)); } catch { /* already removed */ }
      return;
    }
    default:
      process.exit(1);
  }
}

function makeWrapper(file, which) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `#!/bin/sh\nexec "${process.execPath}" "${__filename}" ${which} "$@"\n`
  );
  fs.chmodSync(file, 0o755);
}

if (lang === 'R') {
  const code = args[args.indexOf('-e') + 1] || '';
  const run = /shiny::runApp\('([^']*)', port = (\d+)/.exec(code);
  const missingCheck = /setdiff\(c\(([^)]*)\)/.exec(code);
  if (args[0] === '--version') {
    process.stdout.write('Rscript (R) version 4.5.1\n');
  } else if (run) {
    runApp(run[1], Number(run[2]));
  } else if (missingCheck) {
    // The missing-package check: every requested package is missing.
    const pkgs = [...missingCheck[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    process.stdout.write(pkgs.join('\n'));
  } else {
    // The minimum-version probe: cat(paste(R.version$major, ...)).
    process.stdout.write('4.5.1');
  }
} else if (lang === 'python') {
  if (args[0] === '--version') {
    process.stdout.write('Python 3.12.1\n');
  } else if (args[0] === '-c') {
    process.stdout.write('3.12.1\n');
  } else if (args[0] === '-m' && args[1] === 'venv') {
    const venvDir = args[args.length - 1];
    const exe = process.platform === 'win32' ? 'python.exe' : 'python3';
    makeWrapper(path.join(venvDir, 'bin', exe), 'python');
  } else if (args[0] === '-m' && args[1] === 'shiny') {
    runApp(args[args.indexOf('--app-dir') + 1], Number(args[args.indexOf('--port') + 1]));
  } else if (args[0] && args[0].endsWith('.py')) {
    // The missing-package check script: every requested package is missing.
    const pkgs = /pkgs = (\[.*\])/.exec(fs.readFileSync(args[0], 'utf8'));
    process.stdout.write(`${pkgs ? pkgs[1] : '[]'}\n`);
  }
} else if (lang === 'docker') {
  fakeDocker();
} else if (lang === 'container') {
  // A fake container: fake-runtime.js container <appDir> <hostPort> <exitFile>.
  // It records the code it exits with, which `docker wait` prints.
  process.on('exit', (code) => fs.writeFileSync(args[2], String(code)));
  runApp(args[0], Number(args[1]), {
    state: path.dirname(args[2]),
    id: path.basename(args[2], '.exit')
  });
} else if (lang === 'hold') {
  // The holdStdio helper: fake-runtime.js hold <ms>.
  exitWithHarness();
  setTimeout(() => {}, Number(args[0]));
} else if (lang === 'chunk') {
  // The lastChunk helper: fake-runtime.js chunk <containerPid> <ms> <readyFile>.
  exitWithHarness();
  fs.writeFileSync(args[2], '');
  const watch = setInterval(() => {
    if (isAlive(Number(args[0]))) return;
    clearInterval(watch);
    setTimeout(() => process.stdout.write('last container log line\n'), Number(args[1]));
  }, 20);
} else if (lang === 'install') {
  // fake-runtime.js install <binDir>: write the wrappers.
  makeWrapper(path.join(args[0], 'Rscript'), 'R');
  makeWrapper(path.join(args[0], 'python3'), 'python');
  makeWrapper(path.join(args[0], 'docker'), 'docker');
}
