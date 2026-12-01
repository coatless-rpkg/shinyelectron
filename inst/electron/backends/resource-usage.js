// Resource usage arithmetic for the Help > Resource Usage window. Plain
// functions with no Electron dependency, so they can be unit tested under
// Node.js. This part reads process listings, adds up a process tree, turns
// two readings into a CPU percentage and words the result.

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
 * @returns {Reading|null} Null for anything that is not a usable reading.
 */
function parseContainerStats(line) {
  const first = String(line).split(/\r?\n/).find((l) => l.trim() !== '');
  if (!first) return null;
  const parts = first.split(';');
  if (parts.length !== 2) return null;
  const memoryBytes = parseSize(parts[1].split('/')[0]);
  if (memoryBytes === null) return null;
  const cpu = parts[0].trim();
  const percent = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(cpu);
  if (percent) return { cpuPercent: Number(percent[1].replace(',', '.')), memoryBytes };
  if (/^\d+$/.test(cpu)) return { cpuSeconds: { container: Number(cpu) / 1e9 }, memoryBytes };
  return null;
}

/**
 * Turn `app.getAppMetrics()` into a reading of every Electron process.
 * @param {Array<{pid: number, cpu?: {cumulativeCPUUsage?: number}, memory?: {workingSetSize?: number}}>} metrics
 * @returns {Reading}
 */
function shellReading(metrics) {
  const cpuSeconds = {};
  let kib = 0;
  for (const m of Array.isArray(metrics) ? metrics : []) {
    if (!m) continue;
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
 * Words for the window.
 * @param {{uptimeSeconds: number, shell: {cpuPercent: number|null, memoryBytes: number},
 *   server: null|{label: string, running: false}|{label: string, running: true, cpuPercent: number|null, memoryBytes: number}}} input
 * @returns {{uptime: string, rows: Array<{key: string, label: string, cpu: string, memory: string}>}}
 */
function buildView({ uptimeSeconds, shell, server }) {
  const win = shell || {};
  const rows = [{ key: 'window', label: 'App window', cpu: formatCpu(win.cpuPercent), memory: formatMemory(win.memoryBytes) }];
  if (server && !server.running) {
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
  REFRESH_MS
};
