// Runs the Help > Resource Usage helper for Windows exactly as the app starts
// it, for the "Usage helper under Windows Defender" job in
// .github/workflows/e2e.yaml: WINDOWS_HELPER.command with WINDOWS_HELPER.args
// from inst/electron/backends/resource-usage.js, spawned with the options its
// reader uses, then asked over stdin for two readings. Each must list this
// script's own process with its memory and CPU time, and the helper among its
// children. Closing stdin must end the helper with exit code 0. Then the
// app's own reader takes one reading of this script's process tree.
//
// Usage: node e2e-tests/defender/usage-helper.js

'use strict';

const path = require('path');
const { spawn } = require('child_process');

const usage = require(path.join(__dirname, '..', '..', 'inst', 'electron', 'backends', 'resource-usage.js'));

// As the reader allows: 30 s for the first reply of a new helper, 10 s after.
const FIRST_REPLY_MS = 30000;
const REPLY_MS = 10000;

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

async function main() {
  if (process.platform !== 'win32') fail('The helper runs only on Windows');

  const { command, args } = usage.WINDOWS_HELPER;
  console.log(`Command:   ${command}`);
  console.log(`Arguments: ${args.slice(0, 3).join(' ')} <${args[3].length} characters of base64>`);
  console.log('The script it runs, decoded:');
  console.log(Buffer.from(args[3], 'base64').toString('utf16le').replace(/^/gm, '    '));
  console.log(`This script's process id: ${process.pid}`);

  // The options of startHelper() in resource-usage.js.
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  console.log(`The helper's process id: ${child.pid}`);

  let stderr = '';
  let rest = '';
  let lines = [];
  let waiting = null;
  // A helper that is gone fails the reading through 'close' below.
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop();
    for (const line of parts.map((l) => l.trim())) {
      if (line !== 'END') {
        lines.push(line);
        continue;
      }
      const reply = lines.join('\n');
      lines = [];
      if (waiting) waiting.resolve(reply);
      waiting = null;
    }
  });
  const ended = new Promise((resolve) => {
    child.on('error', (err) => resolve({ code: null, signal: null, error: err }));
    child.on('close', (code, signal) => resolve({ code, signal, error: null }));
  });
  ended.then((how) => {
    if (waiting) waiting.reject(new Error(`the helper stopped (${how.error ? how.error.message : how.signal || `exit code ${how.code}`})`));
    waiting = null;
  });

  // One request of the helper's protocol: a line on stdin, a reply up to END.
  function ask(limit) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply within ${limit / 1000} s`)), limit);
      waiting = {
        resolve: (reply) => { clearTimeout(timer); resolve(reply); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      };
      child.stdin.write('\n');
    });
  }

  const showStderr = () => console.log(`What the helper wrote to stderr:\n${stderr.trim() || '(nothing)'}`);

  for (const [number, limit] of [[1, FIRST_REPLY_MS], [2, REPLY_MS]]) {
    const asked = Date.now();
    let reply;
    try {
      reply = await ask(limit);
    } catch (err) {
      showStderr();
      fail(`Reading ${number}: ${err.message}`);
    }
    const processes = usage.parseWindowsProcesses(reply);
    const own = processes.find((p) => p.pid === process.pid);
    const helper = processes.find((p) => p.pid === child.pid);
    const tree = usage.sumTree(processes, process.pid);
    console.log('');
    console.log(`Reading ${number}, after ${Date.now() - asked} ms: ${processes.length} processes listed`);
    console.log(`  this script: ${JSON.stringify(own)}`);
    console.log(`  the helper:  ${JSON.stringify(helper)}`);
    console.log(`  this script's tree: ${tree ? `${Object.keys(tree.cpuSeconds).length} processes, ${tree.memoryBytes} bytes` : 'not found'}`);
    if (!own) fail(`Reading ${number} does not list this script's process ${process.pid}`);
    if (!(own.memoryBytes > 0)) fail(`Reading ${number} gives this script no memory`);
    if (!(own.cpuSeconds > 0)) fail(`Reading ${number} gives this script no CPU time`);
    if (own.ppid !== process.ppid) fail(`Reading ${number} gives this script the parent ${own.ppid}, not ${process.ppid}`);
    if (!tree || !(String(child.pid) in tree.cpuSeconds)) fail(`Reading ${number} does not put the helper under this script`);
  }

  child.stdin.end();
  const timer = setTimeout(() => fail('The helper did not stop within 10 s of its stdin closing'), 10000);
  const how = await ended;
  clearTimeout(timer);
  showStderr();
  if (how.error || how.code !== 0) {
    fail(`The helper stopped with ${how.error ? how.error.message : how.signal || `exit code ${how.code}`}, not exit code 0`);
  }
  console.log('The helper stopped with exit code 0 when its stdin closed.');

  // The reader the app itself uses, with its own helper.
  const reader = usage.createProcessReader();
  try {
    const asked = Date.now();
    const tree = await reader.tree(process.pid);
    console.log('');
    console.log(`The app's reader, after ${Date.now() - asked} ms: ${tree ? `${Object.keys(tree.cpuSeconds).length} processes, ${tree.memoryBytes} bytes` : 'nothing'}`);
    if (!tree || !(tree.memoryBytes > 0) || !(String(process.pid) in tree.cpuSeconds)) {
      fail("The app's reader did not read this script's process tree");
    }
  } catch (err) {
    fail(`The app's reader failed: ${err.message}`);
  } finally {
    reader.close();
  }
  console.log('');
  console.log('The helper gave real readings.');
}

main().catch((err) => fail(err.stack || String(err)));
