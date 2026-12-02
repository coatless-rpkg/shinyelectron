// tests/js/resource-usage.test.js
const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const usage = require('../../inst/electron/backends/resource-usage');

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
const ids = (tree) => Object.keys(tree.cpuSeconds).sort();

const DARWIN_PS = '    1     0  27504 168:18.00\n 4200     1 102400   0:05.12\n' +
  ' 4242  4200 1433600  12:34.56\n 4250  4242  81920   1:02.03\n 5000     1   4096   0:00.01\n';
const LINUX_STAT = {
  4200: '4200 (electron) S 1 4200 4200 0 -1 4194304 900 0 0 0 512 0 0 0 20 0 30 0 5000 9000000 25600',
  4242: '4242 (R) S 4200 4242 4200 0 -1 4194304 52311 0 2 0 1234 56 0 0 20 0 3 0 987654 1234567890 45678',
  4250: '4250 (R worker (1)) R 4242 4242 4200 0 -1 4194560 100 0 0 0 300 20 0 0 20 0 1 0 987700 9000000 20480'
};
// 7777 names 4242 as parent but started before it.
const WINDOWS_LIST = ['0 0 8192 0 1234567890 0', '4200 3000 52428800 10000000 5000000 13350000000000',
  '4242 4200 1503238553 7000000000 545600000 13350000001000',
  '4250 4242 83886080 600000000 20000000 13350000002000', '7777 4242 1048576 10000 0 13340000000000'].join('\r\n');

test('macOS: the ps time column and the tree under the server', () => {
  near(usage.parseCpuTime('12:34.56'), 754.56);
  near(usage.parseCpuTime('168:18.00'), 10098);
  assert.deepStrictEqual(['02:03:04', '1-02:03:04'].map((t) => usage.parseCpuTime(t)), [7384, 93784]);
  assert.ok(Number.isNaN(usage.parseCpuTime('-')));
  const list = usage.parseDarwinPs(DARWIN_PS);
  assert.strictEqual(list.length, 5);
  const tree = usage.sumTree(list, 4242);
  assert.deepStrictEqual(ids(tree), ['4242', '4250']);
  near(tree.cpuSeconds[4242], 754.56);
  assert.strictEqual(tree.memoryBytes, (1433600 + 81920) * 1024);
  assert.strictEqual(usage.sumTree(list, 9999), null);
});

test('Linux: a stat line whose name holds spaces and parentheses', () => {
  assert.deepStrictEqual(usage.parseLinuxStat(LINUX_STAT[4250]), { pid: 4250, ppid: 4242, cpuSeconds: 3.2 });
  near(usage.parseLinuxStat(LINUX_STAT[4242]).cpuSeconds, 12.9);
  assert.strictEqual(usage.parseLinuxStat('garbage'), null);
  assert.strictEqual(usage.parseLinuxRss('Name:\tR\nVmRSS:\t  1433600 kB\n'), 1433600 * 1024);
  assert.strictEqual(usage.parseLinuxRss('Name:\tkthreadd\n'), 0);
});

test('Windows: an older process naming a reused parent id is left out', () => {
  const list = usage.parseWindowsProcesses(WINDOWS_LIST);
  assert.strictEqual(list.length, 5);
  const tree = usage.sumTree(list, 4242);
  assert.deepStrictEqual(ids(tree), ['4242', '4250']);
  near(tree.cpuSeconds[4242], 754.56);
  near(tree.cpuSeconds[4250], 62);
  assert.strictEqual(tree.memoryBytes, 1503238553 + 83886080);
  assert.ok(usage.sumTree(list, 0), 'id 0 is its own parent and must not loop');
});

test('macOS: a locale that prints a decimal comma reads the same', () => {
  near(usage.parseCpuTime('0:00,03'), 0.03);
  near(usage.parseCpuTime('1-02:03:04,50'), 93784.5);
  const commas = DARWIN_PS.replace(/\./g, ',');
  assert.deepStrictEqual(usage.parseDarwinPs(commas), usage.parseDarwinPs(DARWIN_PS));
  near(usage.sumTree(usage.parseDarwinPs(commas), 4242).cpuSeconds[4242], 754.56);
});

test('odd input: blank and malformed lines, empty input, CRLF', () => {
  const darwin = ' 4200     1 102400   0:05.12\n\nnot a process line\n 4242  4200 1433600  12:34.56\n';
  assert.deepStrictEqual(usage.parseDarwinPs(darwin).map((p) => p.pid), [4200, 4242]);
  const windows = ['4200 3000 52428800 10000000 5000000 13350000000000', '', 'garbage here',
    '4242 4200 1503238553 7000000000 545600000 13350000001000'].join('\n');
  assert.deepStrictEqual(usage.parseWindowsProcesses(windows).map((p) => p.pid), [4200, 4242]);
  assert.deepStrictEqual(usage.parseDarwinPs(''), []);
  assert.deepStrictEqual(usage.parseWindowsProcesses(''), []);
  assert.strictEqual(usage.parseLinuxStat(''), null);
  assert.strictEqual(usage.parseLinuxRss(''), 0);
  assert.strictEqual(usage.sumTree([], 1), null);
  assert.deepStrictEqual(usage.parseDarwinPs(DARWIN_PS.replace(/\n/g, '\r\n')), usage.parseDarwinPs(DARWIN_PS));
  assert.deepStrictEqual(usage.parseWindowsProcesses(WINDOWS_LIST.replace(/\r\n/g, '\n')),
    usage.parseWindowsProcesses(WINDOWS_LIST));
  assert.strictEqual(usage.parseWindowsProcesses(WINDOWS_LIST).length, 5);
});

test('odd input: a cut-off stat line, a parent cycle, a repeated pid', () => {
  assert.strictEqual(usage.parseLinuxStat('4242 (R) S 4200 4242 4200 0 -1 4194304 52311 0 2 0 1234'), null);
  const proc = (pid, ppid) => ({ pid, ppid, cpuSeconds: 1, memoryBytes: 10 });
  const cycle = usage.sumTree([proc(1, 2), proc(2, 1)], 1);
  assert.deepStrictEqual(ids(cycle), ['1', '2']);
  assert.strictEqual(cycle.memoryBytes, 20);
  const twice = usage.sumTree([proc(5, 0), proc(6, 5), proc(6, 5)], 5);
  assert.deepStrictEqual(ids(twice), ['5', '6']);
  assert.strictEqual(twice.memoryBytes, 20);
});

test('cpuPercent: two readings of CPU time, 100 % per core', () => {
  const r = (at, cpuSeconds) => ({ at, cpuSeconds });
  near(usage.cpuPercent(r(0, { 1: 100, 2: 10 }), r(2000, { 1: 101.5, 2: 10.5 })), 100);
  near(usage.cpuPercent(r(0, { 1: 0 }), r(2000, { 1: 8 })), 400);
  near(usage.cpuPercent(r(0, { 1: 50, 2: 500 }), r(2000, { 1: 51 })), 50); // a worker exited
  near(usage.cpuPercent(r(0, { 1: 50 }), r(2000, { 1: 50, 3: 0.4 })), 20); // a new process
  near(usage.cpuPercent(r(0, { 1: 50 }), r(2000, { 1: 0.2 })), 10); // a reused id
  assert.strictEqual(usage.cpuPercent(null, r(2000, { 1: 1 })), null);
  assert.strictEqual(usage.cpuPercent(r(2000, { 1: 1 }), r(2000, { 1: 2 })), null);
  assert.strictEqual(usage.cpuPercent(null, { at: 1, cpuPercent: 38, memoryBytes: 1 }), 38);
});

test('cpuPercent: odd readings give null or a sensible number, never NaN or negative', () => {
  const r = (at, cpuSeconds) => ({ at, cpuSeconds });
  assert.strictEqual(usage.cpuPercent(r(2000, { 1: 1 }), r(1000, { 1: 2 })), null); // out of order
  assert.strictEqual(usage.cpuPercent(r(0, { 1: 1 }), r(NaN, { 1: 2 })), null);
  assert.strictEqual(usage.cpuPercent(r(0, { 1: 1 }), { at: 2000 }), null); // no CPU times
  assert.strictEqual(usage.cpuPercent({ at: 0 }, r(2000, { 1: 2 })), null);
  assert.strictEqual(usage.cpuPercent(r(0, { 1: 1 }), null), null);
  assert.strictEqual(usage.cpuPercent(r(0, {}), r(2000, {})), 0);
  assert.strictEqual(usage.cpuPercent(r(0, { 1: 5 }), r(2000, { 1: 5 })), 0);
  near(usage.cpuPercent(r(0, { 1: 5 }), r(2000, { 1: NaN, 2: -3, 3: Infinity, 4: 1 })), 50); // unusable times skipped
  for (const bad of [NaN, -5, Infinity, '12']) {
    assert.strictEqual(usage.cpuPercent(null, { at: 1, cpuPercent: bad, memoryBytes: 1 }), null, String(bad));
  }
});

test('containers: the stats call and line for Docker and Podman', () => {
  const tail = (engine) => usage.containerStatsArgs(engine, 'abc123def456').slice(3);
  assert.deepStrictEqual(usage.containerStatsArgs('docker', 'abc123def456').slice(0, 3), ['stats', '--no-stream', '--format']);
  assert.deepStrictEqual(tail('docker'), ['{{.CPUPerc}};{{.MemUsage}}', 'abc123def456']);
  assert.deepStrictEqual(tail('podman'), ['{{.CPUNano}};{{.MemUsage}}', 'abc123def456']);
  assert.deepStrictEqual(usage.parseContainerStats('38.00%;1.4GiB / 7.653GiB'), { cpuPercent: 38, memoryBytes: Math.round(1.4 * GiB) });
  // Docker prints a zero limit only for a container that is not running.
  assert.strictEqual(usage.parseContainerStats('0.00%;0B / 0B'), null);
  assert.deepStrictEqual(usage.parseContainerStats('0.00%;0B / 1.944GiB'), { cpuPercent: 0, memoryBytes: 0 });
  assert.deepStrictEqual(usage.parseContainerStats('123456789000;512kB / 8.2GB'), { cpuSeconds: { container: 123.456789 }, memoryBytes: 512000 });
  for (const bad of ['--;-- / --', '', 'Error: No such container: abc']) assert.strictEqual(usage.parseContainerStats(bad), null, bad);
});

test('containers: other forms Docker and Podman print', () => {
  const mem = (text) => usage.parseContainerStats(`1.00%;${text}`).memoryBytes;
  assert.strictEqual(mem('12.5MiB / 1GiB'), 12.5 * MiB);
  assert.strictEqual(mem('512KiB / 1GiB'), 512 * 1024);
  assert.strictEqual(mem('2TiB / 4TiB'), 2 * 1024 ** 4);
  assert.strictEqual(mem('1.2GB / 8GB'), 1.2e9);
  assert.strictEqual(mem('3.5TB / 8TB'), 3.5e12);
  assert.strictEqual(mem('12 MB / 8 GB'), 12e6); // a space before the unit
  assert.strictEqual(mem('12.5KB / 8GB'), 12500);
  assert.strictEqual(mem('12,5MiB / 1GiB'), 12.5 * MiB); // comma decimal
  assert.strictEqual(mem('12MiB'), 12 * MiB); // no limit shown
  assert.deepStrictEqual(usage.parseContainerStats('0.00%;0B / 1GiB\r\n'), { cpuPercent: 0, memoryBytes: 0 });
  assert.deepStrictEqual(usage.parseContainerStats('\n5.5 %;1MiB / 2MiB\nsecond line'), { cpuPercent: 5.5, memoryBytes: MiB });
  assert.deepStrictEqual(usage.parseContainerStats('0;0B / 2GiB'), { cpuSeconds: { container: 0 }, memoryBytes: 0 });
  for (const bad of ['--;12MiB / 1GiB', '12MiB / 1GiB', '1.0%;--', '1.0%;12 / 1GiB', '1.0%;12XB / 1GiB',
    '-5.0%;1MiB / 2MiB', 'NaN%;1MiB / 2MiB', '1.0%;-1MiB / 2MiB', 'a;b;c', ';', '--',
    '0.00%;0B / 0B\r\n', '0;0B / 0B', '\n0.00%;0B / 0B']) {
    assert.strictEqual(usage.parseContainerStats(bad), null, bad);
  }
  assert.strictEqual(usage.parseContainerStats(undefined), null);
  assert.strictEqual(usage.parseContainerStats(null), null);
});

test('shellReading: every Electron process, KiB to bytes', () => {
  assert.deepStrictEqual(usage.shellReading([
    { pid: 100, cpu: { cumulativeCPUUsage: 12.5 }, memory: { workingSetSize: 204800 } },
    { pid: 101, cpu: { cumulativeCPUUsage: 3 }, memory: { workingSetSize: 112640 } },
    { pid: 102, cpu: {}, memory: { workingSetSize: 1024 } }
  ]), { cpuSeconds: { 100: 12.5, 101: 3 }, memoryBytes: (204800 + 112640 + 1024) * 1024 });
});

test('shellReading: a process it is told to leave out counts for neither CPU nor memory', () => {
  const metrics = [
    { pid: 100, cpu: { cumulativeCPUUsage: 12.5 }, memory: { workingSetSize: 204800 } },
    { pid: 101, cpu: { cumulativeCPUUsage: 3 }, memory: { workingSetSize: 81920 } },
    { pid: 102, cpu: { cumulativeCPUUsage: 1 }, memory: { workingSetSize: 1024 } }
  ];
  assert.deepStrictEqual(usage.shellReading(metrics, 101), { cpuSeconds: { 100: 12.5, 102: 1 }, memoryBytes: (204800 + 1024) * 1024 });
  for (const none of [null, undefined, 999]) {
    assert.deepStrictEqual(usage.shellReading(metrics, none), usage.shellReading(metrics), String(none));
  }
  assert.strictEqual(usage.shellReading(metrics).memoryBytes, (204800 + 81920 + 1024) * 1024);
});

test('shellReading: missing or odd metrics are left out', () => {
  assert.deepStrictEqual(usage.shellReading([]), { cpuSeconds: {}, memoryBytes: 0 });
  assert.deepStrictEqual(usage.shellReading(undefined), { cpuSeconds: {}, memoryBytes: 0 });
  assert.deepStrictEqual(usage.shellReading([null, { pid: 1 }, { pid: 2, cpu: { cumulativeCPUUsage: NaN }, memory: { workingSetSize: -4 } },
    { pid: 3, cpu: { cumulativeCPUUsage: -1 }, memory: { workingSetSize: 2 } }, { pid: 4, cpu: { cumulativeCPUUsage: 1 } }]),
  { cpuSeconds: { 4: 1 }, memoryBytes: 2048 });
});

test('wording: uptime, CPU, memory and the rows', () => {
  assert.deepStrictEqual([45, 840, 7200, 8040, 93784].map((s) => usage.formatUptime(s)), ['45 s', '14 min', '2 h 0 min', '2 h 14 min', '1 d 2 h']);
  assert.deepStrictEqual([null, 1.234, 38, 412.66].map((p) => usage.formatCpu(p)), ['...', '1.2 %', '38.0 %', '412.7 %']);
  assert.deepStrictEqual([0, 310 * MiB, 1023.7 * MiB, 1.4 * GiB].map((b) => usage.formatMemory(b)), ['0 MB', '310 MB', '1.0 GB', '1.4 GB']);
  const shell = { cpuPercent: 1.2, memoryBytes: 310 * MiB };
  assert.deepStrictEqual(usage.buildView({ uptimeSeconds: 8040, shell, server: { label: 'R server', running: true, cpuPercent: 38, memoryBytes: 1.4 * GiB } }), {
    uptime: '2 h 14 min',
    rows: [{ key: 'window', label: 'App window', cpu: '1.2 %', memory: '310 MB' },
      { key: 'server', label: 'R server', cpu: '38.0 %', memory: '1.4 GB' },
      { key: 'total', label: 'Total', cpu: '39.2 %', memory: '1.7 GB' }]
  });
  assert.deepStrictEqual(usage.buildView({ uptimeSeconds: 45, shell, server: { label: 'Container', running: false } }).rows.slice(1),
    [{ key: 'server', label: 'Container', cpu: 'not running', memory: '' }]);
  assert.deepStrictEqual(usage.buildView({ uptimeSeconds: 45, shell, server: null }).rows.map((r) => r.key), ['window']);
  const first = usage.buildView({ uptimeSeconds: 45, shell: { cpuPercent: null, memoryBytes: 0 }, server: { label: 'R server', running: true, cpuPercent: 3, memoryBytes: 0 } });
  assert.strictEqual(first.rows[2].cpu, '...');
});

test('wording: a server that could not be measured reads unavailable, with no Total', () => {
  const shell = { cpuPercent: 1.2, memoryBytes: 310 * MiB };
  assert.deepStrictEqual(usage.buildView({ uptimeSeconds: 45, shell, server: { label: 'Container', unavailable: true } }), {
    uptime: '45 s',
    rows: [{ key: 'window', label: 'App window', cpu: '1.2 %', memory: '310 MB' },
      { key: 'server', label: 'Container', cpu: 'unavailable', memory: '' }]
  });
});

test('wording: bad numbers give blanks, never NaN, Infinity or negatives', () => {
  for (const bad of [NaN, -1, Infinity, undefined, null, '5']) {
    assert.strictEqual(usage.formatCpu(bad), '...', String(bad));
    assert.strictEqual(usage.formatMemory(bad), '', String(bad));
    assert.strictEqual(usage.formatUptime(bad), '', String(bad));
  }
  assert.strictEqual(usage.formatUptime(0), '0 s');
  assert.strictEqual(usage.formatUptime(59.9), '59 s');
  assert.strictEqual(usage.formatUptime(3599.9), '59 min');
  assert.strictEqual(usage.formatUptime(86400), '1 d 0 h');
  assert.strictEqual(usage.formatMemory(2 * 1024 ** 4), '2048.0 GB');
  const view = usage.buildView({ uptimeSeconds: NaN, shell: undefined,
    server: { label: 'R server', running: true, cpuPercent: NaN, memoryBytes: -5 } });
  assert.strictEqual(view.uptime, '');
  assert.deepStrictEqual(view.rows.map((r) => [r.cpu, r.memory]), [['...', ''], ['...', ''], ['...', '']]);
  assert.ok(!JSON.stringify(view).match(/NaN|Infinity|-\d/));
  const half = usage.buildView({ uptimeSeconds: 5, shell: { cpuPercent: 1, memoryBytes: 310 * MiB },
    server: { label: 'R server', running: true, cpuPercent: 2, memoryBytes: NaN } });
  assert.deepStrictEqual(half.rows[2], { key: 'total', label: 'Total', cpu: '3.0 %', memory: '' });
  assert.strictEqual(usage.REFRESH_MS, 2000);
});

// Process reader. Tests that start processes close the reader in `finally`,
// and `soon()` turns a reading that never settles into a failure, so a
// failing test still reaches its `finally` and leaves nothing running.
const scratch = [];
test.after(() => { for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true }); });
const tmpFile = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-test-'));
  scratch.push(dir);
  return path.join(dir, 'pids');
};
const pidsIn = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number) : []);
// Taken before any test mocks timers, so the waiting below stays real.
const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = require('node:timers');
const delay = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));
async function gone(pid) {
  for (let waited = 0; waited <= 5000; waited += 100) {
    try { process.kill(pid, 0); } catch { return true; }
    await delay(100);
  }
  return false;
}
async function waitForPids(file, count = 1) {
  for (let waited = 0; waited <= 5000; waited += 20) {
    if (pidsIn(file).length >= count) return pidsIn(file);
    await delay(20);
  }
  throw new assert.AssertionError({ message: `fewer than ${count} processes recorded in ${file}` });
}
function soon(promise, ms = 5000) {
  const timer = {};
  const late = new Promise((resolve, reject) => {
    timer.id = realSetTimeout(() => reject(new assert.AssertionError({ message: `still waiting after ${ms} ms` })), ms);
  });
  return Promise.race([promise, late]).finally(() => realClearTimeout(timer.id));
}
// The reason a promise rejects; fails if it resolves or takes too long.
async function rejection(promise) {
  const outcome = await soon(promise.then((value) => ({ value }), (reason) => ({ reason })));
  assert.ok('reason' in outcome, `expected a rejection, got ${JSON.stringify(outcome.value)}`);
  return outcome.reason;
}
// Anything that would reach the shell's uncaught exception handler.
function watchUncaught() {
  const raised = [];
  const record = (err) => raised.push(err);
  process.on('uncaughtException', record);
  process.on('unhandledRejection', record);
  return { raised, stop() { process.off('uncaughtException', record); process.off('unhandledRejection', record); } };
}
const windowsReader = (script, file) => usage.createProcessReader({
  platform: 'win32', windowsHelper: { command: process.execPath, args: ['-e', script, file] }
});
const REPLY = `${JSON.stringify(WINDOWS_LIST)} + '\\nEND\\n'`;
const RECORD_PID = "require('fs').appendFileSync(process.argv[1], process.pid + '\\n');";

test('createProcessReader: close() kills a command still running', async () => {
  const reader = usage.createProcessReader();
  const file = tmpFile();
  try {
    const running = reader.run(process.execPath, ['-e', `${RECORD_PID} setInterval(() => {}, 1000)`, file]);
    const [pid] = await waitForPids(file);
    reader.close();
    await assert.rejects(running);
    assert.ok(await gone(pid));
    await assert.rejects(reader.run(process.execPath, ['-e', '']));
  } finally {
    reader.close();
  }
});

test('createProcessReader: Linux reads /proc and skips a process that is gone', async () => {
  const files = { '/proc/4200/stat': LINUX_STAT[4200], '/proc/4242/stat': LINUX_STAT[4242], '/proc/4250/stat': LINUX_STAT[4250],
    '/proc/4242/status': 'VmRSS:\t 1433600 kB\n', '/proc/4250/status': 'VmRSS:\t 81920 kB\n' };
  const fsp = {
    readdir: async () => ['1', '4200', '4242', '4250', '4999', 'self', 'uptime'],
    readFile: async (f) => { if (f in files) return files[f]; throw Object.assign(new Error(f), { code: 'ENOENT' }); }
  };
  const reader = usage.createProcessReader({ platform: 'linux', fsp });
  const tree = await reader.tree(4242);
  assert.deepStrictEqual(ids(tree), ['4242', '4250']);
  assert.strictEqual(tree.memoryBytes, (1433600 + 81920) * 1024);
  assert.strictEqual(await reader.tree(4999), null);
  reader.close();
});

test('createProcessReader: Linux counts a process whose status cannot be read as gone', async () => {
  const stats = { '/proc/4242/stat': LINUX_STAT[4242], '/proc/4250/stat': LINUX_STAT[4250] };
  const fspWith = (files) => ({
    readdir: async () => ['4242', '4250'],
    readFile: async (f) => { if (f in files) return files[f]; throw Object.assign(new Error(f), { code: 'ENOENT' }); }
  });
  const workerGone = usage.createProcessReader({ platform: 'linux', fsp: fspWith({ ...stats, '/proc/4242/status': 'VmRSS:\t 1024 kB\n' }) });
  assert.deepStrictEqual(await workerGone.tree(4242), { cpuSeconds: { 4242: 12.9 }, memoryBytes: 1024 * 1024 });
  const rootGone = usage.createProcessReader({ platform: 'linux', fsp: fspWith({ ...stats, '/proc/4250/status': 'VmRSS:\t 1024 kB\n' }) });
  assert.strictEqual(await rootGone.tree(4242), null);
});

const LINUX_FILES = { '/proc/4242/stat': LINUX_STAT[4242], '/proc/4250/stat': LINUX_STAT[4250],
  '/proc/4242/status': 'VmRSS:\t 1433600 kB\n', '/proc/4250/status': 'VmRSS:\t 81920 kB\n' };
// A /proc stand-in with the server and its worker, where reading a file named in `failing` throws that code.
const linuxFsp = (failing = {}) => ({
  readdir: async () => ['4242', '4250'],
  readFile: async (f) => {
    if (f in failing) throw Object.assign(new Error(f), { code: failing[f] });
    if (f in LINUX_FILES) return LINUX_FILES[f];
    throw Object.assign(new Error(f), { code: 'ENOENT' });
  }
});

test('createProcessReader: Linux counts only a missing process as gone, and any other read error rejects', async () => {
  const read = (failing) => usage.createProcessReader({ platform: 'linux', fsp: linuxFsp(failing) }).tree(4242);
  assert.deepStrictEqual(ids(await read({ '/proc/4250/stat': 'ESRCH' })), ['4242']);
  assert.deepStrictEqual(ids(await read({ '/proc/4250/status': 'ESRCH' })), ['4242']);
  await assert.rejects(read({ '/proc/4250/stat': 'EMFILE' }), { code: 'EMFILE' });
  await assert.rejects(read({ '/proc/4242/status': 'EIO' }), { code: 'EIO' });
  const unlisted = { ...linuxFsp(), readdir: async () => { throw Object.assign(new Error('/proc'), { code: 'EPERM' }); } };
  await assert.rejects(usage.createProcessReader({ platform: 'linux', fsp: unlisted }).tree(4242), { code: 'EPERM' });
});

test('createProcessReader: Linux skips processes it may not read, as under hidepid=1, but not the server itself', async () => {
  // Every process but the server and its worker belongs to someone else.
  const fsp = {
    readdir: async () => ['1', '300', '4200', '4242', '4250', '4300'],
    readFile: async (f) => {
      if (f in LINUX_FILES) return LINUX_FILES[f];
      throw Object.assign(new Error(f), { code: f.startsWith('/proc/300/') ? 'EACCES' : 'EPERM' });
    }
  };
  const tree = await usage.createProcessReader({ platform: 'linux', fsp }).tree(4242);
  assert.deepStrictEqual(ids(tree), ['4242', '4250']);
  assert.strictEqual(tree.memoryBytes, (1433600 + 81920) * 1024);
  const read = (failing) => usage.createProcessReader({ platform: 'linux', fsp: linuxFsp(failing) }).tree(4242);
  assert.deepStrictEqual(ids(await read({ '/proc/4250/status': 'EACCES' })), ['4242']);
  // The server is this app's own process: denied there means the reader is blocked, not that it stopped.
  for (const file of ['/proc/4242/stat', '/proc/4242/status']) {
    for (const code of ['EPERM', 'EACCES']) await assert.rejects(read({ [file]: code }), { code }, `${code} on ${file}`);
    for (const code of ['ENOENT', 'ESRCH']) assert.strictEqual(await read({ [file]: code }), null, `${code} on ${file}`);
  }
});

test('createProcessReader: Linux reads at most 64 files at a time', async () => {
  const pids = Array.from({ length: 500 }, (_, i) => String(5000 + i));
  const reads = { now: 0, most: 0, total: 0 };
  const fsp = {
    readdir: async () => pids,
    readFile: async (f) => {
      reads.now += 1;
      reads.total += 1;
      reads.most = Math.max(reads.most, reads.now);
      await new Promise((resolve) => setImmediate(resolve));
      reads.now -= 1;
      if (f === '/proc/5000/stat') return LINUX_STAT[4242].replace(/^4242/, '5000');
      if (f === '/proc/5000/status') return 'VmRSS:\t 1024 kB\n';
      throw Object.assign(new Error(f), { code: 'ENOENT' });
    }
  };
  const tree = await usage.createProcessReader({ platform: 'linux', fsp }).tree(5000);
  assert.deepStrictEqual(tree, { cpuSeconds: { 5000: 12.9 }, memoryBytes: 1024 * 1024 });
  assert.strictEqual(reads.total, 501);
  assert.ok(reads.most > 1 && reads.most <= 64, `${reads.most} reads at once`);
});

test('createProcessReader: a Linux reading in flight at close() rejects', async () => {
  const listing = {};
  const fsp = { ...linuxFsp(), readdir: () => new Promise((resolve) => { listing.done = resolve; }) };
  const reader = usage.createProcessReader({ platform: 'linux', fsp });
  const reading = rejection(reader.tree(4242));
  reader.close();
  listing.done(['4242', '4250']);
  assert.match((await reading).message, /closed/);
});

test('createProcessReader: Windows keeps one helper for every reading and close() ends it', async () => {
  const file = tmpFile();
  const helper = `${RECORD_PID} require('readline').createInterface({ input: process.stdin })
    .on('line', () => process.stdout.write(${JSON.stringify(WINDOWS_LIST)} + '\\nEND\\n'));`;
  const reader = usage.createProcessReader({ platform: 'win32', windowsHelper: { command: process.execPath, args: ['-e', helper, file] } });
  try {
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    near((await soon(reader.tree(4242))).cpuSeconds[4242], 754.56);
    assert.strictEqual(pidsIn(file).length, 1);
    reader.close();
    assert.ok(await gone(pidsIn(file)[0]));
  } finally {
    reader.close();
  }
});

test('createProcessReader: finds this process and its child on this machine', async () => {
  const reader = usage.createProcessReader();
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    const tree = await reader.tree(process.pid);
    assert.ok(ids(tree).includes(String(process.pid)) && ids(tree).includes(String(child.pid)));
    assert.ok(tree.memoryBytes > 0);
  } finally {
    reader.close();
    child.kill();
  }
});

test('createProcessReader: a Windows helper that cannot be started fails every reading', async () => {
  const watch = watchUncaught();
  const missing = path.join(path.dirname(tmpFile()), 'no-such-helper');
  const reader = usage.createProcessReader({ platform: 'win32', windowsHelper: { command: missing, args: [] } });
  try {
    assert.strictEqual((await rejection(reader.tree(4242))).code, 'ENOENT');
    assert.strictEqual((await rejection(reader.tree(4242))).code, 'ENOENT');
    await delay(100);
    assert.deepStrictEqual(watch.raised, []);
  } finally {
    reader.close();
    watch.stop();
  }
});

test('createProcessReader: a Windows helper that cannot be started is not started again for 30 s', async (t) => {
  const HOUR = 3600 * 1000;
  t.mock.timers.enable({ apis: ['Date'], now: 10 * HOUR });
  const spawn = t.mock.method(childProcess, 'spawn');
  const watch = watchUncaught();
  const missing = path.join(path.dirname(tmpFile()), 'no-such-helper');
  const reader = usage.createProcessReader({ platform: 'win32', windowsHelper: { command: missing, args: [] } });
  const fails = async () => assert.strictEqual((await rejection(reader.tree(4242))).code, 'ENOENT');
  try {
    await fails();
    assert.strictEqual(spawn.mock.callCount(), 1);
    await fails();
    t.mock.timers.tick(10000);
    await fails();
    t.mock.timers.tick(19999);
    await fails();
    assert.strictEqual(spawn.mock.callCount(), 1, 'nothing is started for 30 s');
    t.mock.timers.tick(1);
    await fails();
    assert.strictEqual(spawn.mock.callCount(), 2, 'one more start after 30 s');
    await fails();
    assert.strictEqual(spawn.mock.callCount(), 2, 'which starts another 30 s');
    t.mock.timers.setTime(9 * HOUR);
    await fails();
    assert.strictEqual(spawn.mock.callCount(), 3, 'a clock set back does not stretch the wait');
    reader.close();
    assert.match((await rejection(reader.tree(4242))).message, /closed/);
    await delay(100);
    assert.deepStrictEqual(watch.raised, []);
  } finally {
    reader.close();
    watch.stop();
  }
});

test('createProcessReader: a Windows helper that dies fails the reading and the next one starts a new helper', async () => {
  const file = tmpFile();
  // Every helper answers once and exits, so the second reading is sent to one that has gone.
  const helper = `${RECORD_PID} require('readline').createInterface({ input: process.stdin })
    .on('line', () => { require('fs').writeSync(1, ${REPLY}); process.exit(0); });`;
  const watch = watchUncaught();
  const reader = windowsReader(helper, file);
  try {
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    await rejection(reader.tree(4242));
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    assert.strictEqual(pidsIn(file).length, 2);
    for (const pid of pidsIn(file)) assert.ok(await gone(pid));
    await delay(100);
    assert.deepStrictEqual(watch.raised, []);
  } finally {
    reader.close();
    watch.stop();
  }
});

// On Windows a write to a pipe whose reader has closed its end does not fail,
// so this cannot be provoked there; the reply time limit covers that case, as
// the tests with a helper that goes silent show.
const closedPipeFails = { skip: process.platform === 'win32' ? 'a write to a closed pipe does not fail on Windows' : false };

test('createProcessReader: a Windows helper that stops reading its stdin is stopped and replaced', closedPipeFails, async () => {
  const file = tmpFile();
  // Reads one request, closes its stdin, then answers and keeps running, so by the
  // time its reply arrives the next request cannot be written.
  const helper = `${RECORD_PID} const fs = require('fs'); fs.readSync(0, Buffer.alloc(1)); fs.closeSync(0);
    fs.writeSync(1, ${REPLY}); setInterval(() => {}, 1000);`;
  const watch = watchUncaught();
  const reader = windowsReader(helper, file);
  try {
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    const [first] = await waitForPids(file);
    assert.strictEqual((await rejection(reader.tree(4242))).code, 'EPIPE');
    assert.ok(await gone(first));
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    const [, second] = await waitForPids(file, 2);
    reader.close();
    assert.ok(await gone(second));
    assert.deepStrictEqual(watch.raised, []);
  } finally {
    reader.close();
    watch.stop();
  }
});

test('createProcessReader: close() during a Windows reading fails it and the one queued behind it', async () => {
  const file = tmpFile();
  // Replies only once it is told to stop, and 200 ms later, so its reply arrives well after close().
  const late = `() => setTimeout(() => { require('fs').writeSync(1, ${REPLY}); process.exit(0); }, 200)`;
  const helper = `process.on('SIGTERM', ${late}); process.stdin.on('data', () => {}).on('end', ${late}); ${RECORD_PID}`;
  const watch = watchUncaught();
  const reader = windowsReader(helper, file);
  try {
    const both = [reader.tree(4242), reader.tree(4242)].map(rejection);
    const [pid] = await waitForPids(file);
    reader.close();
    await new Promise((resolve) => setImmediate(resolve));
    const pending = Symbol('pending');
    assert.notStrictEqual(await Promise.race([both[0], pending]), pending, 'close() fails the reading at once');
    for (const reason of await Promise.all(both)) assert.match(reason.message, /closed/);
    assert.ok(await gone(pid));
    await delay(100);
    assert.deepStrictEqual(pidsIn(file), [pid]);
    assert.deepStrictEqual(watch.raised, []);
    assert.match((await rejection(reader.tree(4242))).message, /closed/);
  } finally {
    reader.close();
    watch.stop();
  }
});

// Whether a promise is still unsettled once everything already due has run.
async function stillPending(promise) {
  await new Promise((resolve) => setImmediate(resolve));
  const pending = Symbol('pending');
  return (await Promise.race([promise, pending])) === pending;
}

test('createProcessReader: a new Windows helper that never answers is stopped after 30 s and replaced 30 s later', async (t) => {
  const file = tmpFile();
  // The first helper reads its request and never answers; any later one answers.
  const helper = `${RECORD_PID} const first = require('fs').readFileSync(process.argv[1], 'utf8').trim().split('\\n').length === 1;
    require('readline').createInterface({ input: process.stdin }).on('line', () => { if (!first) process.stdout.write(${REPLY}); });`;
  const spawn = t.mock.method(childProcess, 'spawn');
  const reader = windowsReader(helper, file);
  try {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const reading = rejection(reader.tree(4242));
    const [first] = await waitForPids(file);
    t.mock.timers.tick(10000);
    assert.ok(await stillPending(reading), 'a cold start gets more than 10 s');
    t.mock.timers.tick(19999);
    assert.ok(await stillPending(reading));
    t.mock.timers.tick(1);
    assert.match((await reading).message, /did not answer within 30 s/);
    assert.ok(await gone(first));
    t.mock.timers.tick(29999);
    assert.match((await rejection(reader.tree(4242))).message, /did not answer within 30 s/);
    assert.strictEqual(spawn.mock.callCount(), 1, 'no new helper within 30 s of the last one stopping');
    t.mock.timers.tick(1);
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    assert.strictEqual(spawn.mock.callCount(), 2);
    t.mock.timers.tick(30000); // an answered request leaves no time limit running
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    assert.strictEqual(pidsIn(file).length, 2);
    t.mock.timers.reset();
    const timers = t.mock.method(globalThis, 'setTimeout');
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    assert.strictEqual(pidsIn(file).length, 2);
    const limit = timers.mock.calls.find((call) => call.arguments[1] === 10000);
    assert.ok(limit && !limit.result.hasRef(), 'the time limit does not keep the process alive');
    reader.close();
    assert.ok(await gone(pidsIn(file)[1]));
  } finally {
    reader.close();
  }
});

test('createProcessReader: a Windows helper that answered once and then goes silent is stopped after 10 s', async (t) => {
  const file = tmpFile();
  // Every helper answers its first request only.
  const helper = `${RECORD_PID} let asked = 0;
    require('readline').createInterface({ input: process.stdin }).on('line', () => { if (asked++ === 0) process.stdout.write(${REPLY}); });`;
  const reader = windowsReader(helper, file);
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    const reading = rejection(reader.tree(4242));
    await delay(50); // let the request reach the helper
    t.mock.timers.tick(9999);
    assert.ok(await stillPending(reading));
    t.mock.timers.tick(1);
    assert.match((await reading).message, /did not answer within 10 s/);
    assert.ok(await gone(pidsIn(file)[0]));
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    assert.strictEqual(pidsIn(file).length, 2);
    reader.close();
    assert.ok(await gone(pidsIn(file)[1]));
  } finally {
    reader.close();
  }
});

test('createProcessReader: an empty Windows process list rejects and keeps the helper', async () => {
  const file = tmpFile();
  const helper = `${RECORD_PID} require('readline').createInterface({ input: process.stdin }).on('line', () => process.stdout.write('END\\n'));`;
  const reader = windowsReader(helper, file);
  try {
    assert.match((await rejection(reader.tree(4242))).message, /process list came back empty/);
    assert.match((await rejection(reader.tree(4242))).message, /process list came back empty/);
    assert.strictEqual(pidsIn(file).length, 1);
    reader.close();
    assert.ok(await gone(pidsIn(file)[0]));
  } finally {
    reader.close();
  }
});

test('createProcessReader: a Windows list without the root process is null', async () => {
  const file = tmpFile();
  const helper = `${RECORD_PID} require('readline').createInterface({ input: process.stdin }).on('line', () => process.stdout.write(${REPLY}));`;
  const reader = windowsReader(helper, file);
  try {
    assert.strictEqual(await soon(reader.tree(9999)), null);
  } finally {
    reader.close();
  }
  assert.ok(await gone(pidsIn(file)[0]));
});

test('createProcessReader: a Windows reply split across chunks, with CRLF line ends', async () => {
  const file = tmpFile();
  const reply = `${WINDOWS_LIST}\r\nEND\r\n`;
  const midRow = reply.indexOf('1503238553') + 4;
  const pieces = [reply.slice(0, midRow), reply.slice(midRow, -3), reply.slice(-3)]; // ...EN | D\r\n
  assert.deepStrictEqual([pieces[1].slice(-2), pieces[2]], ['EN', 'D\r\n']);
  const helper = `${RECORD_PID} const pieces = ${JSON.stringify(pieces)};
    require('readline').createInterface({ input: process.stdin })
      .on('line', () => pieces.forEach((piece, i) => setTimeout(() => process.stdout.write(piece), i * 50)));`;
  const reader = windowsReader(helper, file);
  try {
    for (let i = 0; i < 2; i += 1) {
      const tree = await soon(reader.tree(4242));
      assert.deepStrictEqual(ids(tree), ['4242', '4250']);
      near(tree.cpuSeconds[4242], 754.56);
      near(tree.cpuSeconds[4250], 62);
      assert.strictEqual(tree.memoryBytes, 1503238553 + 83886080);
    }
  } finally {
    reader.close();
  }
  assert.ok(await gone(pidsIn(file)[0]));
});

test('createProcessReader: two Windows readings at once each get their own reply from one helper', async () => {
  const file = tmpFile();
  const later = WINDOWS_LIST.replace('600000000 20000000', '700000000 20000000');
  // Answers after a pause, and quits if a second request arrives before the first is answered.
  const helper = `${RECORD_PID} const replies = ${JSON.stringify([WINDOWS_LIST, later])}; let busy = false;
    require('readline').createInterface({ input: process.stdin }).on('line', () => {
      if (busy) process.exit(3);
      busy = true;
      setTimeout(() => { busy = false; process.stdout.write(replies.shift() + '\\nEND\\n'); }, 100);
    });`;
  const reader = windowsReader(helper, file);
  try {
    const [a, b] = await soon(Promise.all([reader.tree(4242), reader.tree(4242)]));
    near(a.cpuSeconds[4250], 62);
    near(b.cpuSeconds[4250], 72);
    assert.strictEqual(pidsIn(file).length, 1);
  } finally {
    reader.close();
  }
  assert.ok(await gone(pidsIn(file)[0]));
});

test('createProcessReader: ps runs in the C locale with the rest of the environment', async (t) => {
  const execFile = t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    process.nextTick(callback, null, DARWIN_PS, '');
  });
  for (const platform of ['darwin', 'freebsd']) {
    const reader = usage.createProcessReader({ platform });
    try {
      assert.deepStrictEqual(ids(await reader.tree(4242)), ['4242', '4250']);
    } finally {
      reader.close();
    }
  }
  assert.strictEqual(execFile.mock.callCount(), 2);
  const [file, args, options] = execFile.mock.calls[0].arguments;
  assert.strictEqual(file, '/bin/ps');
  assert.deepStrictEqual(args, ['-A', '-o', 'pid=,ppid=,rss=,time=']);
  assert.deepStrictEqual(options.env, { ...process.env, LC_ALL: 'C' });
  assert.deepStrictEqual([options.timeout, options.windowsHide, options.maxBuffer], [10000, true, 16 * 1024 * 1024]);
  assert.ok(options.signal instanceof AbortSignal);
});

test('createProcessReader: the Windows helper starts hidden, with its streams piped and stderr drained', async (t) => {
  const spawn = t.mock.method(childProcess, 'spawn');
  const file = tmpFile();
  // 1 MiB on stderr before each reply blocks the helper unless the reader reads it away.
  const helper = `${RECORD_PID} require('readline').createInterface({ input: process.stdin })
    .on('line', () => { require('fs').writeSync(2, 'x'.repeat(1024 * 1024)); process.stdout.write(${REPLY}); });`;
  const reader = windowsReader(helper, file);
  try {
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
    near((await soon(reader.tree(4242))).cpuSeconds[4250], 62);
  } finally {
    reader.close();
  }
  assert.strictEqual(spawn.mock.callCount(), 1);
  const [command, args, options] = spawn.mock.calls[0].arguments;
  assert.deepStrictEqual([command, args], [process.execPath, ['-e', helper, file]]);
  assert.strictEqual(options.windowsHide, true);
  const started = spawn.mock.calls[0].result;
  assert.ok(started.stdin && started.stdout && started.stderr, 'stdin, stdout and stderr are pipes');
  assert.ok(await gone(pidsIn(file)[0]));
});

test('WINDOWS_HELPER: Windows PowerShell running the process list script', () => {
  const { command, args } = usage.WINDOWS_HELPER;
  assert.match(command, /[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
  assert.deepStrictEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.strictEqual(Buffer.from(args[3], 'base64').toString('utf16le'), [
    'while ($null -ne [Console]::In.ReadLine()) {',
    '  $rows = @()',
    "  $rows = foreach ($p in Get-CimInstance -Query 'SELECT ProcessId, ParentProcessId, WorkingSetSize, UserModeTime, KernelModeTime, CreationDate FROM Win32_Process') {",
    '    $created = if ($p.CreationDate) { [long]($p.CreationDate.ToFileTimeUtc() / 10000) } else { 0 }',
    "    '{0} {1} {2} {3} {4} {5}' -f $p.ProcessId, $p.ParentProcessId, $p.WorkingSetSize, $p.UserModeTime, $p.KernelModeTime, $created",
    '  }',
    '  [Console]::Out.Write(($rows -join "`n") + "`nEND`n")',
    '  [Console]::Out.Flush()',
    '}'
  ].join('\n'));
});

// Sampler.
const flush = () => new Promise((resolve) => setImmediate(resolve));
// A 2000 ms sampler whose shell gains 0.1 s of CPU per reading; `holder.current` is the server.
function sampled(holder, extra = {}) {
  const s = { sent: [], logged: [], closed: 0 };
  let shellTime = 0;
  s.sampler = usage.createSampler({
    intervalMs: 2000, reader: { close: () => { s.closed++; } }, uptime: () => 8040,
    readShell: () => ({ cpuSeconds: { 1: (shellTime += 0.1) }, memoryBytes: 300 * MiB }),
    currentServer: () => holder.current, send: (v) => s.sent.push(v), log: (m) => s.logged.push(m), ...extra
  });
  return s;
}
async function readings(t, s, n, between = () => {}) {
  s.sampler.start(); await flush();
  for (let i = 1; i < n; i++) { between(i); t.mock.timers.tick(2000); await flush(); }
  s.sampler.stop();
}
const cpus = (v) => v.rows.map((r) => r.cpu);

const TIMERS = { apis: ['setTimeout', 'setInterval', 'Date'], now: 0 };

test('createSampler: the second reading adds CPU on the one-core scale; a new server starts over', async (t) => {
  t.mock.timers.enable(TIMERS);
  let serverTime = 0;
  const r = { usageLabel: 'R server', readUsage: async () => ({ cpuSeconds: { 42: (serverTime += 1) }, memoryBytes: GiB }) };
  const holder = { current: r };
  const s = sampled(holder);
  await readings(t, s, 3, (i) => { if (i === 2) holder.current = { ...r }; });
  assert.deepStrictEqual(s.sent.map(cpus), [['...', '...', '...'], ['5.0 %', '50.0 %', '55.0 %'], ['5.0 %', '...', '...']]);
  assert.strictEqual(s.sent[1].uptime, '2 h 14 min');
  assert.strictEqual(s.closed, 1);
});

test('createSampler: readings never overlap, a late one is followed 500 ms after it ends, and stop() during one sends nothing more', async (t) => {
  t.mock.timers.enable(TIMERS);
  let active = 0, most = 0, calls = 0, release;
  const s = sampled({ current: { usageLabel: 'Container', readUsage: () => {
    calls++;
    most = Math.max(most, ++active);
    return new Promise((resolve) => { release = () => { active--; resolve({ cpuPercent: 1, memoryBytes: MiB }); }; });
  } } });
  s.sampler.start(); await flush();
  t.mock.timers.tick(6000); await flush();
  assert.deepStrictEqual([calls, most], [1, 1], 'nothing new starts while a reading runs');
  release(); await flush();
  t.mock.timers.tick(499); await flush();
  assert.deepStrictEqual([calls, s.sent.length], [1, 1], 'the reading that ran 6 s is not followed at once');
  t.mock.timers.tick(1); await flush();
  assert.deepStrictEqual([calls, s.sent.length], [2, 1], 'but 500 ms after it ended');
  s.sampler.stop();
  release(); await flush();
  assert.deepStrictEqual([most, s.sent.length, s.closed], [1, 1, 1]);
});

test('createSampler: no server row without a server or for shinylive; not running while starting, unavailable when a reading fails', async (t) => {
  t.mock.timers.enable(TIMERS);
  const second = async (current) => { const s = sampled({ current }); await readings(t, s, 2); return s; };
  assert.deepStrictEqual((await second(null)).sent[1].rows.map((r) => r.key), ['window']);
  assert.deepStrictEqual((await second({ usageLabel: null, readUsage: () => assert.fail('read') })).sent[1].rows.map((r) => r.key), ['window']);
  assert.deepStrictEqual((await second({ usageLabel: 'Python server', readUsage: async () => null })).sent[1].rows.slice(1),
    [{ key: 'server', label: 'Python server', cpu: 'not running', memory: '' }]);
  // One that rejects, and one that throws before it returns a promise.
  for (const readUsage of [async () => { throw new Error('engine down'); }, () => { throw new Error('engine down'); }]) {
    const failing = await second({ usageLabel: 'Container', readUsage });
    assert.deepStrictEqual(failing.sent.map((v) => v.rows.slice(1)), [[{ key: 'server', label: 'Container', cpu: 'unavailable', memory: '' }],
      [{ key: 'server', label: 'Container', cpu: 'unavailable', memory: '' }]]);
    assert.deepStrictEqual(failing.logged, ['Could not read resource usage: engine down']);
  }
});

test('createSampler: a refresh that throws is logged and the next one runs', async (t) => {
  t.mock.timers.enable(TIMERS);
  let calls = 0;
  const s = sampled({ current: null }, { readShell: () => {
    if (++calls === 1) throw new Error('metrics');
    return { cpuSeconds: {}, memoryBytes: 0 };
  } });
  await readings(t, s, 2);
  assert.deepStrictEqual([s.sent.length, s.logged.length], [1, 1]);
});

// A sampler over an R server in which each function named in `faults` throws
// on the reading numbered there ('readUsage rejects' rejects instead), and
// `log` throws too when `logThrows` is set.
function faulty(faults, logThrows = false) {
  const s = { sent: [], logged: [], readings: 0 };
  const fails = (name) => faults[name] === s.readings;
  const or = (name, fn) => (...args) => { if (fails(name)) throw new Error(`${name} failed`); return fn(...args); };
  const server = { usageLabel: 'R server', readUsage: or('readUsage', async () => {
    if (fails('readUsage rejects')) throw new Error('readUsage rejected');
    return { cpuSeconds: { 42: s.readings }, memoryBytes: GiB };
  }) };
  s.sampler = usage.createSampler({
    intervalMs: 2000, reader: { close: () => {} }, uptime: or('uptime', () => 8040),
    readShell: () => { s.readings++; return or('readShell', () => ({ cpuSeconds: { 1: s.readings }, memoryBytes: MiB }))(); },
    currentServer: or('currentServer', () => server), send: or('send', (v) => s.sent.push(v)),
    log: (m) => { s.logged.push(m); if (logThrows) throw new Error('log failed'); }
  });
  return s;
}
// Timers set and neither cleared nor fired yet; call after mocking timers.
function pendingTimers(t) {
  const pending = new Set();
  const { setTimeout: set, clearTimeout: clear, setInterval: every, clearInterval: clearEvery } = globalThis;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    const id = set((...a) => { pending.delete(id); fn(...a); }, ms, ...args);
    pending.add(id);
    return id;
  });
  t.mock.method(globalThis, 'setInterval', (...args) => { const id = every(...args); pending.add(id); return id; });
  t.mock.method(globalThis, 'clearTimeout', (id) => { pending.delete(id); clear(id); });
  t.mock.method(globalThis, 'clearInterval', (id) => { pending.delete(id); clearEvery(id); });
  return pending;
}

test('createSampler: whatever it is given throws, nothing is raised and the next reading runs', async (t) => {
  t.mock.timers.enable(TIMERS);
  const watch = watchUncaught();
  try {
    const names = ['readShell', 'currentServer', 'readUsage', 'readUsage rejects', 'uptime', 'send'];
    for (const logThrows of [false, true]) {
      for (const name of names) {
        const label = `${name}${logThrows ? ', and log throws' : ''}`;
        const s = faulty({ [name]: 1 }, logThrows);
        await readings(t, s, 3);
        assert.strictEqual(s.readings, 3, label);
        assert.strictEqual(s.sent.length, name.startsWith('readUsage') ? 3 : 2, label);
        assert.deepStrictEqual(s.sent[s.sent.length - 1].rows.map((r) => r.key), ['window', 'server', 'total'], label);
        assert.strictEqual(s.logged.length, 1, label);
      }
      // One after another, each on a reading of its own: still one log line.
      const s = faulty(Object.fromEntries(names.map((name, i) => [name, i + 1])), logThrows);
      await readings(t, s, names.length + 1);
      assert.deepStrictEqual([s.readings, s.sent.length, s.logged.length], [names.length + 1, 3, 1]);
    }
    const closing = sampled({ current: null }, { reader: { close: () => { throw new Error('close failed'); } },
      log: () => { throw new Error('log failed'); } });
    closing.sampler.start(); await flush();
    assert.doesNotThrow(() => closing.sampler.stop());
    await flush();
    assert.deepStrictEqual(watch.raised, []);
  } finally {
    watch.stop();
  }
});

test('createSampler: after stop() nothing is sent or logged, even when the reading in flight rejects, and no timer is left', async (t) => {
  t.mock.timers.enable(TIMERS);
  const timers = pendingTimers(t);
  let reject;
  const s = sampled({ current: { usageLabel: 'R server', readUsage: () => new Promise((resolve, no) => { reject = no; }) } });
  s.sampler.start(); await flush();
  s.sampler.stop();
  reject(new Error('The resource usage reader is closed')); await flush();
  assert.deepStrictEqual([s.sent.length, s.logged.length, s.closed, timers.size], [0, 0, 1, 0]);
  const waiting = sampled({ current: null });
  waiting.sampler.start(); await flush();
  assert.deepStrictEqual([waiting.sent.length, timers.size], [1, 1], 'the next reading is waiting');
  waiting.sampler.stop();
  assert.strictEqual(timers.size, 0);
  t.mock.timers.tick(20000); await flush();
  assert.deepStrictEqual([s.sent.length, s.logged.length, waiting.sent.length], [0, 0, 1]);
});

test('createSampler: start() while running does nothing, stop() closes the reader once, and a stopped sampler stays stopped', async (t) => {
  t.mock.timers.enable(TIMERS);
  let reads = 0;
  const shell = () => { reads++; return { cpuSeconds: {}, memoryBytes: MiB }; };
  const s = sampled({ current: null }, { readShell: shell });
  s.sampler.start(); s.sampler.start(); await flush();
  t.mock.timers.tick(2000); await flush();
  assert.deepStrictEqual([reads, s.sent.length], [2, 2], 'one reading at start and one 2 s later');
  s.sampler.stop(); s.sampler.stop();
  assert.strictEqual(s.closed, 1);
  s.sampler.start(); await flush();
  t.mock.timers.tick(20000); await flush();
  assert.deepStrictEqual([reads, s.sent.length, s.closed], [2, 2, 1], 'start() after stop() reads nothing');
  const early = sampled({ current: null }, { readShell: shell });
  early.sampler.stop();
  early.sampler.start(); await flush();
  assert.deepStrictEqual([reads, early.sent.length, early.closed], [2, 0, 1], 'stop() before start() closes the reader');
});

test('createSampler: the first reading shows memory, and CPU only from the second', async (t) => {
  t.mock.timers.enable(TIMERS);
  let serverTime = 0;
  const s = sampled({ current: { usageLabel: 'R server', readUsage: async () => ({ cpuSeconds: { 42: (serverTime += 1) }, memoryBytes: GiB }) } });
  await readings(t, s, 2);
  assert.deepStrictEqual(s.sent[0], { uptime: '2 h 14 min', rows: [
    { key: 'window', label: 'App window', cpu: '...', memory: '300 MB' },
    { key: 'server', label: 'R server', cpu: '...', memory: '1.0 GB' },
    { key: 'total', label: 'Total', cpu: '...', memory: '1.3 GB' }] });
  assert.deepStrictEqual(cpus(s.sent[1]), ['5.0 %', '50.0 %', '55.0 %']);
});

// A Container whose every reading waits for `held.release()`; `held.calls` counts the readings started.
function heldServer() {
  const held = { calls: 0 };
  held.server = { usageLabel: 'Container', readUsage: () => {
    held.calls++;
    return new Promise((resolve) => { held.release = () => resolve({ cpuPercent: 1, memoryBytes: MiB }); });
  } };
  return held;
}

test('createSampler: a reading that takes 500 ms is followed by the next 2000 ms after it started', async (t) => {
  t.mock.timers.enable(TIMERS);
  const held = heldServer();
  const s = sampled({ current: held.server });
  s.sampler.start(); await flush();
  t.mock.timers.tick(500); held.release(); await flush();
  t.mock.timers.tick(1499); await flush();
  assert.strictEqual(held.calls, 1, 'not before 2000 ms');
  t.mock.timers.tick(1); await flush();
  assert.strictEqual(held.calls, 2, 'at 2000 ms, not 2500 ms');
  s.sampler.stop(); held.release(); await flush();
  assert.strictEqual(s.sent.length, 1);
});

test('createSampler: a reading that takes 1800 ms is followed 500 ms after it ends, and no wait passes the interval', async (t) => {
  t.mock.timers.enable(TIMERS);
  const held = heldServer();
  const s = sampled({ current: held.server });
  s.sampler.start(); await flush();
  t.mock.timers.tick(1800); held.release(); await flush();
  t.mock.timers.tick(499); await flush();
  assert.strictEqual(held.calls, 1, 'not at 2000 ms');
  t.mock.timers.tick(1); await flush();
  assert.strictEqual(held.calls, 2, 'at 2300 ms');
  s.sampler.stop(); held.release(); await flush();
  // An interval shorter than the rest is still kept.
  const quick = heldServer();
  const q = sampled({ current: quick.server }, { intervalMs: 300 });
  q.sampler.start(); await flush();
  quick.release(); await flush();
  t.mock.timers.tick(300); await flush();
  assert.strictEqual(quick.calls, 2, 'at 300 ms');
  q.sampler.stop(); quick.release(); await flush();
});

test('createSampler: a clock moved back during a reading does not hold up the next one', async (t) => {
  const HOUR = 3600 * 1000;
  t.mock.timers.enable({ ...TIMERS, now: 10 * HOUR });
  const held = heldServer();
  const s = sampled({ current: held.server });
  s.sampler.start(); await flush();
  t.mock.timers.setTime(9 * HOUR);
  held.release(); await flush();
  t.mock.timers.tick(2000); await flush();
  assert.strictEqual(held.calls, 2, 'the next reading starts within 2000 ms');
  s.sampler.stop(); held.release(); await flush();
  assert.deepStrictEqual([s.sent.length, s.logged.length], [1, 0]);
});

test('createSampler: a server that reads null or fails in between starts its CPU over', async (t) => {
  t.mock.timers.enable(TIMERS);
  const gaps = [[async () => null, 'not running'], [async () => { throw new Error('engine down'); }, 'unavailable'],
    [() => { throw new Error('engine down'); }, 'unavailable']];
  for (const [gap, text] of gaps) {
    let serverTime = 0, calls = 0;
    // Not async, so a gap that throws throws out of readUsage itself.
    const server = { usageLabel: 'R server', readUsage: () =>
      (++calls === 2 ? gap() : Promise.resolve({ cpuSeconds: { 42: (serverTime += 1) }, memoryBytes: GiB })) };
    const s = sampled({ current: server });
    await readings(t, s, 3);
    assert.deepStrictEqual(s.sent.map(cpus), [['...', '...', '...'], ['5.0 %', text], ['5.0 %', '...', '...']], text);
  }
});

test('createSampler: a reader that fails to close is logged even after a reading has failed', async (t) => {
  t.mock.timers.enable(TIMERS);
  const s = sampled({ current: null }, {
    readShell: () => { throw new Error('metrics'); },
    reader: { close: () => { throw new Error('helper would not stop'); } }
  });
  s.sampler.start(); await flush();
  assert.strictEqual(s.logged.length, 1);
  s.sampler.stop();
  assert.strictEqual(s.logged.length, 2);
  assert.match(s.logged[1], /stop.*helper would not stop/);
});

test('readChildTree: only the serving child, while it is current and running', async () => {
  const asked = [];
  const reader = { tree: async (pid) => { asked.push(pid); return { cpuSeconds: { [pid]: 1 }, memoryBytes: 1 }; } };
  const child = { pid: 4242, exitCode: null, signalCode: null };
  const exited = { pid: 4243, exitCode: 1, signalCode: null };
  assert.deepStrictEqual(await usage.readChildTree(reader, child, child), { cpuSeconds: { 4242: 1 }, memoryBytes: 1 });
  assert.strictEqual(await usage.readChildTree(reader, null, child), null); // starting
  assert.strictEqual(await usage.readChildTree(reader, child, null), null); // stopped
  assert.strictEqual(await usage.readChildTree(reader, child, { pid: 5000, exitCode: null, signalCode: null }), null); // replaced
  assert.strictEqual(await usage.readChildTree(reader, exited, exited), null); // exited
  assert.deepStrictEqual(asked, [4242]);
});

test('shinylive: no server row, and readUsage() resolves null without the reader', async () => {
  // A copy of the backend beside stand-ins for the two packages it loads,
  // which only a built app installs.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-test-'));
  scratch.push(dir);
  fs.mkdirSync(path.join(dir, 'backends'));
  fs.copyFileSync(path.join(__dirname, '../../inst/electron/backends/shinylive.js'), path.join(dir, 'backends', 'shinylive.js'));
  for (const pkg of ['express', 'serve-static']) {
    fs.mkdirSync(path.join(dir, 'node_modules', pkg), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', pkg, 'index.js'), 'module.exports = () => {};\n');
  }
  const shinylive = require(path.join(dir, 'backends', 'shinylive.js'));
  const reader = { tree: () => assert.fail('tree() was called'), run: () => assert.fail('run() was called') };
  assert.strictEqual(shinylive.usageLabel, null);
  assert.strictEqual(await shinylive.readUsage(reader), null);
});
