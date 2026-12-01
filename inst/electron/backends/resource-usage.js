// Resource usage arithmetic for the Help > Resource Usage window. Plain
// functions with no Electron dependency, so they can be unit tested under
// Node.js. This part reads process listings, adds up a process tree, turns
// two readings into a CPU percentage and words the result. The process
// reader runs the commands behind a reading and stops all of them on close.
// The sampler takes readings only between its start() and stop().
// readChildTree reads the server process a native backend started.

const childProcess = require('child_process');
const path = require('path');
const { isProcessRunning } = require('./utils');

const LINUX_TICKS_PER_SECOND = 100;
const REFRESH_MS = 2000;
const KiB = 1024;
const MiB = KiB * 1024;
const GiB = MiB * 1024;
const TiB = GiB * 1024;

/**
 * @typedef {Object} ProcessInfo
 * @property {number} pid
 * @property {number} ppid
 * @property {number} cpuSeconds - User plus system CPU time.
 * @property {number} memoryBytes - Resident set or working set.
 * @property {number} [startedAt] - Creation time, comparable between processes.
 */

/**
 * Parse a `ps` time column, `[[dd-]hh:]mm:ss.cc`, into seconds.
 * The decimal separator may be a comma, as in some locales.
 * @param {string} text
 * @returns {number} Seconds, or NaN when unreadable.
 */
function parseCpuTime(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)$/.exec(String(text).trim());
  if (!m) return NaN;
  const [, days, hours, minutes, seconds] = m;
  return Number(days || 0) * 86400 + Number(hours || 0) * 3600 +
    Number(minutes) * 60 + Number(seconds.replace(',', '.'));
}

/**
 * Parse the output of `ps -A -o pid=,ppid=,rss=,time=`.
 * @param {string} stdout
 * @returns {ProcessInfo[]} One entry per line that matches.
 */
function parseDarwinPs(stdout) {
  const out = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (!m) continue;
    const cpuSeconds = parseCpuTime(m[4]);
    if (Number.isNaN(cpuSeconds)) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), cpuSeconds, memoryBytes: Number(m[3]) * 1024 });
  }
  return out;
}

/**
 * Parse the Windows helper's lines:
 * `pid ppid workingSet user100ns kernel100ns createdMs`.
 * @param {string} stdout
 * @returns {ProcessInfo[]} One entry per line that matches.
 */
function parseWindowsProcesses(stdout) {
  const out = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      cpuSeconds: (Number(m[4]) + Number(m[5])) / 1e7,
      memoryBytes: Number(m[3]),
      startedAt: Number(m[6])
    });
  }
  return out;
}

/**
 * Parse the contents of `/proc/<pid>/stat`. The name may hold spaces and
 * parentheses, so fields are counted after the last `)`.
 * @param {string} text
 * @returns {{pid: number, ppid: number, cpuSeconds: number}|null}
 */
function parseLinuxStat(text) {
  const s = String(text);
  const close = s.lastIndexOf(')');
  const pid = /^\s*(\d+)\s/.exec(s);
  if (close < 0 || !pid) return null;
  const f = s.slice(close + 1).trim().split(/\s+/);
  const ppid = Number(f[1]);
  const ticks = Number(f[11]) + Number(f[12]);
  if (f.length < 13 || !Number.isFinite(ppid) || !Number.isFinite(ticks)) return null;
  return { pid: Number(pid[1]), ppid, cpuSeconds: ticks / LINUX_TICKS_PER_SECOND };
}

/**
 * Read resident memory from the contents of `/proc/<pid>/status`.
 * @param {string} statusText
 * @returns {number} Bytes, 0 without a `VmRSS` line.
 */
function parseLinuxRss(statusText) {
  const m = /^VmRSS:\s*(\d+)\s*kB/m.exec(String(statusText));
  return m ? Number(m[1]) * 1024 : 0;
}

/**
 * Add up a process and all its descendants, each visited once. A child that
 * started before its parent is left out, since process ids get reused.
 * @param {ProcessInfo[]} processes
 * @param {number} rootPid
 * @returns {{cpuSeconds: Object<string, number>, memoryBytes: number}|null}
 *   Null when the root is not listed.
 */
function sumTree(processes, rootPid) {
  const byParent = new Map();
  let root = null;
  for (const p of processes) {
    if (p.pid === rootPid && !root) root = p;
    if (!byParent.has(p.ppid)) byParent.set(p.ppid, []);
    byParent.get(p.ppid).push(p);
  }
  if (!root) return null;
  const cpuSeconds = {};
  let memoryBytes = 0;
  const seen = new Set();
  const queue = [root];
  while (queue.length > 0) {
    const p = queue.shift();
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    cpuSeconds[p.pid] = p.cpuSeconds;
    memoryBytes += p.memoryBytes;
    for (const child of byParent.get(p.pid) || []) {
      const older = p.startedAt !== undefined && child.startedAt !== undefined &&
        child.startedAt < p.startedAt;
      if (!older) queue.push(child);
    }
  }
  return { cpuSeconds, memoryBytes };
}

const isAmount = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/**
 * @typedef {Object} Reading
 * @property {Object<string, number>} [cpuSeconds] - CPU time by process id.
 * @property {number} [cpuPercent] - CPU already worked out by the source.
 * @property {number} memoryBytes
 * @property {number} [at] - Milliseconds, added by the sampler.
 */

/**
 * CPU use between two readings, 100 = one full core.
 * An id new to `next`, or whose time fell (a reused id), counts its whole time;
 * an id missing from `next` (an exited worker) counts nothing.
 * @param {Reading|null} prev
 * @param {Reading} next
 * @returns {number|null} Null when it cannot be worked out.
 */
function cpuPercent(prev, next) {
  if (!next) return null;
  if (next.cpuPercent !== undefined) return isAmount(next.cpuPercent) ? next.cpuPercent : null;
  if (!prev || !next.cpuSeconds || !prev.cpuSeconds) return null;
  if (!Number.isFinite(prev.at) || !Number.isFinite(next.at) || next.at <= prev.at) return null;
  let total = 0;
  for (const [id, now] of Object.entries(next.cpuSeconds)) {
    if (!isAmount(now)) continue;
    const before = prev.cpuSeconds[id];
    total += isAmount(before) && now >= before ? now - before : now;
  }
  return (total / ((next.at - prev.at) / 1000)) * 100;
}

/**
 * Arguments for one container stats call.
 * @param {string} engine - 'docker' or 'podman'.
 * @param {string} id
 * @returns {string[]}
 */
function containerStatsArgs(engine, id) {
  const template = engine === 'podman' ? '{{.CPUNano}};{{.MemUsage}}' : '{{.CPUPerc}};{{.MemUsage}}';
  return ['stats', '--no-stream', '--format', template, id];
}

const SIZE_UNITS = {
  b: 1, kb: 1000, mb: 1e6, gb: 1e9, tb: 1e12,
  kib: KiB, mib: MiB, gib: GiB, tib: TiB
};

/** Parse `12.5MiB`, `512kB`, `0B`, `1.2 GB`; null for `--` and the like. */
function parseSize(text) {
  const m = /^(\d+(?:[.,]\d+)?)\s*([a-z]+)$/i.exec(String(text).trim());
  if (!m) return null;
  const unit = SIZE_UNITS[m[2].toLowerCase()];
  return unit ? Math.round(Number(m[1].replace(',', '.')) * unit) : null;
}

/**
 * Read one line of `docker stats` or `podman stats` output made with
 * `containerStatsArgs`.
 * @param {string} line
 * @returns {Reading|null} Null for anything that is not a usable reading,
 *   including a memory limit of 0, which Docker prints only for a container
 *   that is not running.
 */
function parseContainerStats(line) {
  const first = String(line).split(/\r?\n/).find((l) => l.trim() !== '');
  if (!first) return null;
  const parts = first.split(';');
  if (parts.length !== 2) return null;
  const [used, limit] = parts[1].split('/');
  const memoryBytes = parseSize(used);
  if (memoryBytes === null) return null;
  if (limit !== undefined && parseSize(limit) === 0) return null;
  const cpu = parts[0].trim();
  const percent = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(cpu);
  if (percent) return { cpuPercent: Number(percent[1].replace(',', '.')), memoryBytes };
  if (/^\d+$/.test(cpu)) return { cpuSeconds: { container: Number(cpu) / 1e9 }, memoryBytes };
  return null;
}

/**
 * Turn `app.getAppMetrics()` into a reading of every Electron process.
 * @param {Array<{pid: number, cpu?: {cumulativeCPUUsage?: number}, memory?: {workingSetSize?: number}}>} metrics
 * @param {?number} [leaveOut] - The id of a process not to count.
 * @returns {Reading}
 */
function shellReading(metrics, leaveOut = null) {
  const cpuSeconds = {};
  let kib = 0;
  for (const m of Array.isArray(metrics) ? metrics : []) {
    if (!m || (leaveOut !== null && m.pid === leaveOut)) continue;
    const used = m.cpu && m.cpu.cumulativeCPUUsage;
    if (m.pid !== undefined && isAmount(used)) cpuSeconds[m.pid] = used;
    const size = m.memory && m.memory.workingSetSize;
    if (isAmount(size)) kib += size;
  }
  return { cpuSeconds, memoryBytes: kib * KiB };
}

/**
 * @param {number} seconds
 * @returns {string} `45 s`, `14 min`, `2 h 14 min`, `1 d 2 h`; blank when unusable.
 */
function formatUptime(seconds) {
  if (!isAmount(seconds)) return '';
  const s = Math.floor(seconds);
  if (s < 60) return `${s} s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/**
 * @param {number|null} percent
 * @returns {string} `38.0 %`, or `...` until there is a reading.
 */
function formatCpu(percent) {
  return isAmount(percent) ? `${percent.toFixed(1)} %` : '...';
}

/**
 * @param {number} bytes
 * @returns {string} Whole MB until that rounds to 1024, then GB with one decimal; blank when unusable.
 */
function formatMemory(bytes) {
  if (!isAmount(bytes)) return '';
  const mb = Math.round(bytes / MiB);
  return mb < 1024 ? `${mb} MB` : `${(bytes / GiB).toFixed(1)} GB`;
}

/**
 * Words for the window. A server that could not be measured reads
 * `unavailable`, and one with nothing to measure reads `not running`; either
 * way there is no Total.
 * @param {{uptimeSeconds: number, shell: {cpuPercent: number|null, memoryBytes: number},
 *   server: null|{label: string, unavailable: true}|{label: string, running: false}|
 *     {label: string, running: true, cpuPercent: number|null, memoryBytes: number}}} input
 * @returns {{uptime: string, rows: Array<{key: string, label: string, cpu: string, memory: string}>}}
 */
function buildView({ uptimeSeconds, shell, server }) {
  const win = shell || {};
  const rows = [{ key: 'window', label: 'App window', cpu: formatCpu(win.cpuPercent), memory: formatMemory(win.memoryBytes) }];
  if (server && server.unavailable) {
    rows.push({ key: 'server', label: server.label, cpu: 'unavailable', memory: '' });
  } else if (server && !server.running) {
    rows.push({ key: 'server', label: server.label, cpu: 'not running', memory: '' });
  } else if (server) {
    rows.push({ key: 'server', label: server.label, cpu: formatCpu(server.cpuPercent), memory: formatMemory(server.memoryBytes) });
    const both = isAmount(win.cpuPercent) && isAmount(server.cpuPercent);
    const memory = isAmount(win.memoryBytes) && isAmount(server.memoryBytes)
      ? win.memoryBytes + server.memoryBytes : null;
    rows.push({ key: 'total', label: 'Total', cpu: formatCpu(both ? win.cpuPercent + server.cpuPercent : null), memory: formatMemory(memory) });
  }
  return { uptime: formatUptime(uptimeSeconds), rows };
}

const WINDOWS_SCRIPT = [
  'while ($null -ne [Console]::In.ReadLine()) {',
  '  $rows = @()',
  "  $rows = foreach ($p in Get-CimInstance -Query 'SELECT ProcessId, ParentProcessId, WorkingSetSize, UserModeTime, KernelModeTime, CreationDate FROM Win32_Process') {",
  '    $created = if ($p.CreationDate) { [long]($p.CreationDate.ToFileTimeUtc() / 10000) } else { 0 }',
  "    '{0} {1} {2} {3} {4} {5}' -f $p.ProcessId, $p.ParentProcessId, $p.WorkingSetSize, $p.UserModeTime, $p.KernelModeTime, $created",
  '  }',
  '  [Console]::Out.Write(($rows -join "`n") + "`nEND`n")',
  '  [Console]::Out.Flush()',
  '}'
].join('\n');

/**
 * The command a reader starts on Windows to reach the process data: Windows
 * PowerShell 5.1 answering each line on its stdin with one line per process,
 * `pid ppid workingSet user100ns kernel100ns createdMs`, then `END`, and
 * quitting when its stdin closes. A reader given another command reads
 * whatever process data that command prints in the same lines.
 * @type {{command: string, args: string[]}}
 */
const WINDOWS_HELPER = {
  command: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')]
};

const PS_ARGS = ['-A', '-o', 'pid=,ppid=,rss=,time='];
// How long a command or a helper reply may take.
const TIMEOUT_MS = 10000;
// The first reply from a new Windows helper also covers Windows PowerShell
// starting cold, loading its CIM module and running its first query, which
// on a slow or heavily scanned machine can take longer than 10 s every time.
// Held to 10 s, each reading would start a new helper and kill it, and none
// would ever arrive.
const FIRST_REPLY_TIMEOUT_MS = 30000;
// A helper that stops before it ever answers most likely cannot run on this
// machine: PowerShell is blocked or missing, or too slow to start. Starting
// it again on every reading would start a new powershell.exe every two
// seconds for as long as the window is open. So for this long after such a
// stop, Windows readings fail at once with the reason it stopped, and only
// then is a new helper tried.
const HELPER_RETRY_MS = 30000;
const RUN_MAX_BUFFER = 16 * MiB;
const LINUX_FILES_AT_ONCE = 64;

const closedError = () => new Error('The resource usage reader is closed');

// A /proc file read that fails with one of these: the process has gone.
const GONE_CODES = new Set(['ENOENT', 'ESRCH']);
// Permission denied: the process belongs to someone else (as under
// hidepid=1), so it cannot be one this app started. On the server's own
// process it means the reader itself is blocked, so that reading fails.
const DENIED_CODES = new Set(['EPERM', 'EACCES']);

/** `fn` over `items`, at most `size` calls in flight, results in order. */
async function mapInBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  }
  return out;
}

/**
 * Read process trees and run commands, owning every process this starts.
 * The options choose whose process data the reader reads and how it reaches
 * it, so the reader can run against another platform's data. The shell
 * passes none of them.
 * @param {Object} [options]
 * @param {string} [options.platform] - Which platform's rules to follow:
 *   'linux' reads `/proc`, 'win32' asks the Windows helper, any other runs
 *   `/bin/ps` as on macOS.
 * @param {{readdir: Function, readFile: Function}} [options.fsp] - The file
 *   system `/proc` is read from, shaped like `fs.promises`.
 * @param {{command: string, args: string[]}} [options.windowsHelper] - The
 *   helper command Windows readings come from; see `WINDOWS_HELPER`.
 * @returns {{
 *   tree: function(number): Promise<{cpuSeconds: Object<string, number>, memoryBytes: number}|null>,
 *   run: function(string, string[], {env?: Object}=): Promise<string>,
 *   close: function(): void
 * }} `tree(rootPid)` adds up a process and its descendants, null when it is
 *   not running. On Windows, for `HELPER_RETRY_MS` after a helper stops
 *   without ever having answered, it rejects at once with the reason that
 *   helper stopped, and starts nothing. `run()` resolves with a command's
 *   stdout. `close()` stops every command and the helper; a reading in flight
 *   and every later call reject.
 */
function createProcessReader({ platform = process.platform, fsp = require('fs').promises, windowsHelper = WINDOWS_HELPER } = {}) {
  const abort = new AbortController();
  let closed = false;
  let helper = null;
  let windowsTurn = Promise.resolve();
  // When the last helper stopped without ever answering, and why. A time,
  // not a timer, so the wait keeps nothing running.
  let unanswered = null;

  function run(command, args, { env } = {}) {
    if (closed) return Promise.reject(closedError());
    return new Promise((resolve, reject) => {
      childProcess.execFile(command, args,
        { env, timeout: TIMEOUT_MS, signal: abort.signal, windowsHide: true, maxBuffer: RUN_MAX_BUFFER },
        (err, stdout) => (err ? reject(err) : resolve(stdout)));
    });
  }

  // A process that has gone, or another user's, gives null and is skipped;
  // any other read error, and any error listing /proc, rejects, so a process
  // is never dropped by accident.
  async function readLinux(rootPid) {
    const root = String(rootPid);
    const read = (pid, name, parse) => fsp.readFile(`/proc/${pid}/${name}`, 'utf8').then(parse, (err) => {
      const code = err && err.code;
      if (GONE_CODES.has(code) || (DENIED_CODES.has(code) && pid !== root)) return null;
      throw err;
    });
    const readAll = (pids, name, parse) =>
      mapInBatches(pids, LINUX_FILES_AT_ONCE, (pid) => read(pid, name, parse));
    const pids = (await fsp.readdir('/proc')).filter((name) => /^\d+$/.test(name));
    const stats = await readAll(pids, 'stat', parseLinuxStat);
    const found = sumTree(stats.filter(Boolean).map((p) => ({ ...p, memoryBytes: 0 })), rootPid);
    if (!found) return null;
    const members = Object.keys(found.cpuSeconds);
    const rss = await readAll(members, 'status', parseLinuxRss);
    const cpuSeconds = {};
    let memoryBytes = 0;
    members.forEach((pid, i) => {
      if (rss[i] === null) return;
      cpuSeconds[pid] = found.cpuSeconds[pid];
      memoryBytes += rss[i];
    });
    return String(rootPid) in cpuSeconds ? { cpuSeconds, memoryBytes } : null;
  }

  // Fails the waiting request, if any, and makes sure the helper is gone.
  // The next reading starts a new helper, unless this one never answered.
  function stopHelper(h, err) {
    if (h.stopped) return;
    h.stopped = true;
    if (helper === h) helper = null;
    if (!h.answered && !closed) unanswered = { at: Date.now(), err };
    clearTimeout(h.timer);
    const waiting = h.waiting;
    h.waiting = null;
    if (waiting) waiting.reject(err);
    if (h.child.stdin) h.child.stdin.end();
    h.child.kill();
  }

  // Every event that could fail is listened to, since an unheard 'error'
  // would reach the shell's uncaught exception handler and quit the app.
  function startHelper() {
    const child = childProcess.spawn(windowsHelper.command, windowsHelper.args,
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const h = { child, lines: [], rest: '', waiting: null, timer: null, asked: false, answered: false, stopped: false };
    child.on('error', (err) => stopHelper(h, err));
    child.on('close', (code, signal) =>
      stopHelper(h, new Error(`The resource usage helper stopped (${signal || `exit code ${code}`})`)));
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      if (stream) stream.on('error', (err) => stopHelper(h, err));
    }
    if (child.stderr) child.stderr.resume();
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        const lines = (h.rest + chunk).split('\n');
        h.rest = lines.pop();
        for (const line of lines.map((l) => l.trim())) {
          if (line !== 'END') {
            h.lines.push(line);
            continue;
          }
          const reply = h.lines.join('\n');
          h.lines = [];
          h.answered = true;
          clearTimeout(h.timer);
          const waiting = h.waiting;
          h.waiting = null;
          if (waiting) waiting.resolve(reply);
        }
      });
    }
    return h;
  }

  // A helper that does not answer in time is stopped, so the next reading
  // starts a new one. Its first request gets longer. The timer alone never
  // keeps the app running. A clock set back ends the wait after a helper
  // that never answered, rather than stretching it.
  function askHelper() {
    if (closed) throw closedError();
    if (unanswered) {
      const since = Date.now() - unanswered.at;
      if (since >= 0 && since < HELPER_RETRY_MS) throw unanswered.err;
      unanswered = null;
    }
    if (!helper) helper = startHelper();
    const h = helper;
    const limit = h.asked ? TIMEOUT_MS : FIRST_REPLY_TIMEOUT_MS;
    h.asked = true;
    return new Promise((resolve, reject) => {
      h.waiting = { resolve, reject };
      h.timer = setTimeout(() => stopHelper(h,
        new Error(`The resource usage helper did not answer within ${limit / 1000} s`)), limit);
      h.timer.unref();
      if (h.child.stdin) h.child.stdin.write('\n');
    });
  }

  // One request at a time: each waits for the one before it to settle. A
  // real list always holds the helper itself, so an empty one is a failure.
  function readWindows(rootPid) {
    const reading = windowsTurn.then(askHelper);
    windowsTurn = reading.catch(() => {});
    return reading.then((reply) => {
      const processes = parseWindowsProcesses(reply);
      if (processes.length === 0) throw new Error('The Windows process list came back empty');
      return sumTree(processes, rootPid);
    });
  }

  function readTree(rootPid) {
    if (platform === 'linux') return readLinux(rootPid);
    if (platform === 'win32') return readWindows(rootPid);
    return run('/bin/ps', PS_ARGS, { env: { ...process.env, LC_ALL: 'C' } })
      .then((stdout) => sumTree(parseDarwinPs(stdout), rootPid));
  }

  // Nothing read after close() is handed back, on any platform.
  function tree(rootPid) {
    if (closed) return Promise.reject(closedError());
    return readTree(rootPid).then((result) => {
      if (closed) throw closedError();
      return result;
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    abort.abort();
    if (helper) stopHelper(helper, closedError());
  }

  return { tree, run, close };
}

/**
 * Read the process tree of a native backend's server.
 * @param {{tree: function(number): Promise<?Object>}} reader - From
 *   `createProcessReader`.
 * @param {?Object} serving - The child process that answered as the server.
 * @param {?Object} current - The backend's current child process.
 * @returns {Promise<{cpuSeconds: Object<string, number>, memoryBytes: number}|null>}
 *   Null, without asking the reader, unless `serving` is still the current
 *   child and running.
 */
async function readChildTree(reader, serving, current) {
  if (!serving || serving !== current || !isProcessRunning(serving)) return null;
  return reader.tree(serving.pid);
}

// The least time between one reading ending and the next starting. Without
// it, on a machine where every reading takes longer than the interval, the
// readings would run back to back and keep it busier still.
const MIN_WAIT_MS = 500;

/**
 * Take readings between `start()` and `stop()` and send the window what to
 * show. `start()` reads at once; each next reading starts `intervalMs` after
 * the previous one started, but no sooner than `MIN_WAIT_MS` after it ended,
 * and two never run at a time. The wait is never more than `intervalMs`,
 * even if the clock is set back. CPU needs two readings of the same source,
 * so the first view shows `...` for it. A server that reads null reads
 * `not running`, and one whose reading throws or rejects reads
 * `unavailable`. Either way its CPU starts over, as it does for a different
 * server object.
 *
 * Nothing raises out of the sampler, since the shell quits the app on an
 * uncaught exception. A reading that throws or rejects is logged, once per
 * sampler, and the next reading runs. A reader that fails to close is always
 * logged, as it may have left a helper running. A throw from `log` itself is
 * ignored.
 *
 * A second `start()` while running does nothing. `stop()` clears the timer
 * and closes the reader, after which a reading in flight sends and logs
 * nothing. A second `stop()` does nothing, and a stopped sampler does not
 * start again, since its reader is closed.
 * @param {Object} options
 * @param {number} options.intervalMs
 * @param {{close: function(): void}} options.reader - Handed to `readUsage`;
 *   closed by `stop()`.
 * @param {function(): Reading} options.readShell
 * @param {function(): ?{usageLabel: ?string, readUsage: function(Object): Promise<?Reading>}} options.currentServer
 *   No server row without a truthy `usageLabel`.
 * @param {function(): number} options.uptime - Seconds.
 * @param {function({uptime: string, rows: Object[]}): void} options.send -
 *   Takes what `buildView` returns.
 * @param {function(string): void} [options.log]
 * @returns {{start: function(): void, stop: function(): void}}
 */
function createSampler({ intervalMs, reader, readShell, currentServer, uptime, send, log = () => {} }) {
  let started = false;
  let stopped = false;
  let timer = null;
  let logged = false;
  let lastShell = null;
  let lastServer = null;

  // The message is built inside the try, as a rejection may hold any value.
  function tell(what, err) {
    try {
      log(`${what}: ${err && err.message ? err.message : err}`);
    } catch { /* nowhere left to report it */ }
  }

  function readingFailed(err) {
    if (logged || stopped) return;
    logged = true;
    tell('Could not read resource usage', err);
  }

  // The server's row, or null for none.
  async function readServer(server) {
    const before = lastServer && lastServer.server === server ? lastServer.reading : null;
    lastServer = null;
    if (!server || !server.usageLabel) return null;
    const label = server.usageLabel;
    let next = null;
    try {
      next = await server.readUsage(reader);
    } catch (err) {
      readingFailed(err);
      return { label, unavailable: true };
    }
    if (!next) return { label, running: false };
    const reading = { ...next, at: Date.now() };
    lastServer = { server, reading };
    return { label, running: true, cpuPercent: cpuPercent(before, reading), memoryBytes: reading.memoryBytes };
  }

  async function readOnce() {
    const shell = { ...readShell(), at: Date.now() };
    const shellCpu = cpuPercent(lastShell, shell);
    lastShell = shell;
    const server = await readServer(currentServer());
    if (stopped) return;
    send(buildView({ uptimeSeconds: uptime(), shell: { cpuPercent: shellCpu, memoryBytes: shell.memoryBytes }, server }));
  }

  function read() {
    const startedAt = Date.now();
    readOnce()
      .catch(readingFailed)
      .then(() => {
        const wait = Math.min(intervalMs, Math.max(MIN_WAIT_MS, startedAt + intervalMs - Date.now()));
        if (!stopped) timer = setTimeout(read, wait);
      });
  }

  return {
    start() {
      if (started || stopped) return;
      started = true;
      read();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      try {
        reader.close();
      } catch (err) {
        tell('Could not stop reading resource usage', err);
      }
    }
  };
}

module.exports = {
  parseCpuTime,
  parseDarwinPs,
  parseWindowsProcesses,
  parseLinuxStat,
  parseLinuxRss,
  sumTree,
  cpuPercent,
  containerStatsArgs,
  parseContainerStats,
  shellReading,
  formatUptime,
  formatCpu,
  formatMemory,
  buildView,
  createProcessReader,
  readChildTree,
  createSampler,
  WINDOWS_HELPER,
  REFRESH_MS
};
