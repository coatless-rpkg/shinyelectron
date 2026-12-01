// Resource usage arithmetic for the Help > Resource Usage window. Plain
// functions with no Electron dependency, so they can be unit tested under
// Node.js. This part reads process listings and adds up a process tree.

const LINUX_TICKS_PER_SECOND = 100;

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

module.exports = {
  parseCpuTime,
  parseDarwinPs,
  parseWindowsProcesses,
  parseLinuxStat,
  parseLinuxRss,
  sumTree
};
