// tests/js/resource-usage.test.js
const test = require('node:test');
const assert = require('node:assert');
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
  assert.deepStrictEqual(usage.parseContainerStats('0.00%;0B / 0B'), { cpuPercent: 0, memoryBytes: 0 });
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
  assert.deepStrictEqual(usage.parseContainerStats('0.00%;0B / 0B\r\n'), { cpuPercent: 0, memoryBytes: 0 });
  assert.deepStrictEqual(usage.parseContainerStats('\n5.5 %;1MiB / 2MiB\nsecond line'), { cpuPercent: 5.5, memoryBytes: MiB });
  assert.deepStrictEqual(usage.parseContainerStats('0;0B / 0B'), { cpuSeconds: { container: 0 }, memoryBytes: 0 });
  for (const bad of ['--;12MiB / 1GiB', '12MiB / 1GiB', '1.0%;--', '1.0%;12 / 1GiB', '1.0%;12XB / 1GiB',
    '-5.0%;1MiB / 2MiB', 'NaN%;1MiB / 2MiB', '1.0%;-1MiB / 2MiB', 'a;b;c', ';', '--']) {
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
