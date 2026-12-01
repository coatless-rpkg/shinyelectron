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
