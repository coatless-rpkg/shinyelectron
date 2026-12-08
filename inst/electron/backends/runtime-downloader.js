// Runtime downloader -- downloads portable R on first launch (auto-download strategy)
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const { logDebug, formatSeconds, delay } = require('./utils');

// A download that receives no data for this long has stalled.
const STALL_MS = 60 * 1000;
// How many times to try a download in all.
const DOWNLOAD_ATTEMPTS = 3;
// How long to wait before trying a download again.
const RETRY_DELAY_MS = 2000;

/**
 * Download a file with progress reporting. The download stops with an error
 * when no data arrives for `stallMs`, whether the server has not answered yet
 * or stopped sending part way, so a stalled connection cannot hold the first
 * launch until the app gives up on it.
 * @param {string} url - URL to download.
 * @param {string} dest - Destination file path.
 * @param {function} onProgress - Callback: (percent) => void
 * @param {object} [options]
 * @param {number} [options.stallMs] - How long without data counts as stalled.
 * @param {number} [options.redirectsLeft] - Remaining redirect hops (internal).
 * @returns {Promise<void>}
 */
function downloadFile(url, dest, onProgress, { stallMs = STALL_MS, redirectsLeft = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    let req = null;
    let response = null;
    let timer = null;
    let settled = false;

    // Close the file, then remove it, then go on with `next`. The file is
    // removed only once it is closed: a failure can come before the file is
    // open, and opening it later would create it again.
    const discard = (next) => {
      clearTimeout(timer);
      file.close(() => fs.rm(dest, { force: true }, () => next()));
    };

    // Settle once: stop the request, remove the partial file, and reject. A
    // failure that trying again may fix is marked `retry`: a stall, a lost
    // connection, or a server error.
    const fail = (err, retry = false) => {
      if (settled) return;
      err.retry = retry;
      settled = true;
      if (response) response.destroy();
      if (req) req.destroy();
      discard(() => reject(err));
    };

    // Restart the stall timer; called when the request starts and whenever
    // data arrives.
    const waitForData = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        fail(new Error(`Download stalled: no data for ${formatSeconds(stallMs)}`), true);
      }, stallMs);
    };

    // Surface disk-full / write errors instead of hanging.
    file.on('error', (err) => fail(err));

    req = proto.get(url, (res) => {
      response = res;
      if (settled) {
        res.resume();
        return;
      }
      // Follow redirects, but bound the depth to avoid an infinite loop.
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        settled = true;
        res.resume();
        // The next download writes the same file, so it starts once this
        // one's file is gone.
        discard(() => {
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects while downloading runtime'));
            return;
          }
          downloadFile(res.headers.location, dest, onProgress, { stallMs, redirectsLeft: redirectsLeft - 1 })
            .then(resolve, reject);
        });
        return;
      }

      if (res.statusCode !== 200) {
        res.resume();
        fail(new Error(`Download failed with status ${res.statusCode}`), res.statusCode >= 500);
        return;
      }

      const totalBytes = parseInt(res.headers['content-length'], 10);
      let downloadedBytes = 0;

      res.on('data', (chunk) => {
        waitForData();
        downloadedBytes += chunk.length;
        if (totalBytes && onProgress) {
          onProgress(Math.round((downloadedBytes / totalBytes) * 100));
        }
      });
      res.on('aborted', () => fail(new Error('The download was cut off'), true));
      res.on('error', (err) => fail(err, true));

      res.pipe(file);
      file.on('finish', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        file.close(() => resolve());
      });
    });

    req.on('error', (err) => fail(err, true));
    waitForData();
  });
}

// A manifest's install path may start with ~ for the user's home folder. A ~
// anywhere else, as in a Windows short name such as RUNNER~1, is part of a name.
function expandHome(installPath) {
  return path.normalize(installPath.replace(/^~(?=$|[\\/])/, () => os.homedir()));
}

/**
 * Check if a runtime is already downloaded.
 * @param {object} manifest - Runtime manifest (must include a `language` field).
 * @returns {string|null} Path to the runtime executable if found, null otherwise.
 */
function findCachedRuntime(manifest) {
  const { checkManifestSchema } = require('./utils');
  checkManifestSchema(manifest, 'runtime');
  const installPath = expandHome(manifest.install_path);

  if (manifest.language === 'r') {
    // portable-r extracts to a subdirectory: portable-r-{version}-{platform}-{arch}/
    // Search for Rscript in common portable-r layouts
    const candidates = [];

    if (process.platform === 'win32') {
      // Try portable-r subdirectory first, then flat
      const dirs = fs.existsSync(installPath) ?
        fs.readdirSync(installPath).filter(d => d.startsWith('portable-r-')) : [];
      for (const d of dirs) {
        candidates.push(path.join(installPath, d, 'bin', 'Rscript.exe'));
      }
      candidates.push(path.join(installPath, 'bin', 'Rscript.exe'));
    } else if (process.platform === 'darwin') {
      const dirs = fs.existsSync(installPath) ?
        fs.readdirSync(installPath).filter(d => d.startsWith('portable-r-')) : [];
      for (const d of dirs) {
        candidates.push(path.join(installPath, d, 'bin', 'Rscript'));
      }
      candidates.push(path.join(installPath, 'bin', 'Rscript'));
    } else {
      candidates.push(path.join(installPath, 'bin', 'Rscript'));
    }

    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  if (manifest.language === 'python') {
    const candidates = [];
    const pyExe = process.platform === 'win32' ? 'python.exe' : 'python3';

    // python-build-standalone extracts to a subdirectory like python/ or cpython-*/
    if (fs.existsSync(installPath)) {
      const dirs = fs.readdirSync(installPath);
      for (const d of dirs) {
        const subdir = path.join(installPath, d);
        if (fs.statSync(subdir).isDirectory()) {
          // Check subdir/bin/python3 (Unix) or subdir/python.exe (Windows)
          candidates.push(path.join(subdir, 'bin', pyExe));
          candidates.push(path.join(subdir, pyExe));
          // Check subdir/install/bin/python3 (some builds)
          candidates.push(path.join(subdir, 'install', 'bin', pyExe));
        }
      }
    }
    // Also check flat layout: installPath/bin/python3
    candidates.push(path.join(installPath, 'bin', pyExe));
    candidates.push(path.join(installPath, pyExe));

    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  return null;
}

/**
 * Download and install a runtime (R or Python). A download that stalls, loses
 * its connection or meets a server error (status 500 or above) is tried
 * again, up to three tries in all, and the progress callback says so each
 * time. One the server refuses, such as a missing file (404), is not.
 * @param {object} manifest - Runtime manifest from runtime-manifest.json.
 * @param {function} onProgress - Progress callback: (message, percent) => void
 * @param {object} [options]
 * @param {number} [options.stallMs] - How long without data counts as stalled.
 * @param {number} [options.retryDelayMs] - Pause before trying again.
 * @returns {Promise<string>} Path to installed executable (Rscript or python3).
 */
async function downloadRuntime(manifest, onProgress, { stallMs = STALL_MS, retryDelayMs = RETRY_DELAY_MS } = {}) {
  const installPath = expandHome(manifest.install_path);
  const url = manifest.download_url;
  const lang = manifest.language === 'python' ? 'Python' : 'R';

  if (onProgress) onProgress(`Downloading ${lang} runtime...`, 0);

  // Download to temp file with random name to prevent symlink races
  const ext = path.extname(new URL(url).pathname) || '.tar.gz';
  const tempFile = path.join(os.tmpdir(), `shinyelectron-dl-${crypto.randomBytes(8).toString('hex')}${ext}`);

  for (let attempt = 1; ; attempt++) {
    try {
      await downloadFile(url, tempFile, (percent) => {
        if (onProgress) onProgress(`Downloading ${lang} runtime... ${percent}%`, percent);
      }, { stallMs });
      break;
    } catch (err) {
      if (!err.retry) throw err;
      if (attempt >= DOWNLOAD_ATTEMPTS) {
        throw new Error(`${err.message} (tried ${DOWNLOAD_ATTEMPTS} times)`);
      }
      logDebug(`Runtime download attempt ${attempt} failed: ${err.message}`);
      if (onProgress) {
        onProgress(`${err.message}. Trying again (attempt ${attempt + 1} of ${DOWNLOAD_ATTEMPTS})...`, -1);
      }
      await delay(retryDelayMs);
    }
  }

  // Verify SHA-256 checksum if provided in manifest
  if (manifest.sha256) {
    if (onProgress) onProgress('Verifying download integrity...', -1);
    const hash = crypto.createHash('sha256');
    const fileData = fs.readFileSync(tempFile);
    hash.update(fileData);
    const actual = hash.digest('hex');
    if (actual !== manifest.sha256.toLowerCase()) {
      fs.unlinkSync(tempFile);
      throw new Error(
        `Download integrity check failed.\n\n` +
        `Expected SHA-256: ${manifest.sha256}\n` +
        `Actual SHA-256:   ${actual}\n\n` +
        `The download may be corrupted or tampered with.`
      );
    }
    logDebug('SHA-256 checksum verified');
  } else {
    console.warn('No SHA-256 checksum in manifest -- skipping integrity verification');
  }

  if (onProgress) onProgress(`Extracting ${lang} runtime...`, -1);

  // Create install directory
  fs.mkdirSync(installPath, { recursive: true });

  // Extract based on file type -- capture stderr so failures surface the real error.
  //
  // On Windows, resolve tar to %SystemRoot%\System32\tar.exe explicitly. Windows
  // 10+ ships bsdtar at that path, which handles drive letters fine. A bare
  // "tar" invocation may resolve to GNU tar from Git for Windows / msys, which
  // mis-parses "C:\..." as a remote host ("Cannot connect to C: resolve failed").
  const tarCmd = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';

  const runExtract = (cmd, args) => {
    try {
      execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      const stderr = (err.stderr && err.stderr.toString()) || '';
      const stdout = (err.stdout && err.stdout.toString()) || '';
      const detail = [stderr, stdout].filter(Boolean).join('\n').trim();
      throw new Error(
        `${cmd} ${args.join(' ')}\n` +
        `Exit code: ${err.status}\n` +
        (detail ? `Output:\n${detail}` : '(no output captured)')
      );
    }
  };

  try {
    if (ext === '.gz' || url.endsWith('.tar.gz')) {
      runExtract(tarCmd, ['-xzf', tempFile, '-C', installPath]);
    } else if (ext === '.zip' || ext === '.exe') {
      // Windows bsdtar handles .zip too; on Unix fall back to unzip
      if (process.platform === 'win32') {
        runExtract(tarCmd, ['-xf', tempFile, '-C', installPath]);
      } else {
        runExtract('unzip', ['-q', tempFile, '-d', installPath]);
      }
    } else if (ext === '.pkg') {
      // pkgutil --expand-full refuses to write into an existing directory, so
      // expand into a fresh temp dir and move the contents into installPath.
      const expandDir = `${installPath}.expand-${process.pid}`;
      if (fs.existsSync(expandDir)) fs.rmSync(expandDir, { recursive: true, force: true });
      runExtract('pkgutil', ['--expand-full', tempFile, expandDir]);
      for (const entry of fs.readdirSync(expandDir)) {
        fs.renameSync(path.join(expandDir, entry), path.join(installPath, entry));
      }
      fs.rmSync(expandDir, { recursive: true, force: true });
    } else {
      throw new Error(`Unsupported archive extension: ${ext}`);
    }
  } finally {
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  }

  // Find the installed executable
  const executable = findCachedRuntime(manifest);
  if (!executable) {
    throw new Error(`${lang} was extracted to ${installPath} but the executable was not found`);
  }

  if (onProgress) onProgress(`${lang} runtime ready`, 100);

  return executable;
}

module.exports = { findCachedRuntime, downloadRuntime, downloadFile };
