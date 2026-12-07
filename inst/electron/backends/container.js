// Container backend -- runs Shiny app inside Docker/Podman container
const { EventEmitter } = require('events');
const { spawn, spawnSync, execFile, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  waitForServer, startupTimeoutMs, formatSeconds, startSupersededError, logDebug
} = require('./utils');
const { containerStatsArgs, parseContainerStats } = require('./resource-usage');

// The image label that holds the hash of the files the image was built from:
// the Dockerfile and the files beside it, such as entrypoint.sh.
const DOCKERFILE_LABEL = 'io.shinyelectron.dockerfile';

// How many of the last lines of each stream of a build's output the build's
// error holds.
const TAIL_LINES = 30;
// How many of the last lines of each part, such as the container's log or a
// build's error, the message on the error screen shows. Show details holds
// all of them.
const SCREEN_LINES = 15;
// How much of a stream is kept to find those lines in.
const TAIL_BYTES = 64 * 1024;
// The longest line of a container's output that goes to the app log in one
// piece; a longer one, or one that never ends, goes in pieces of this size.
const LINE_CHARS = 4096;

/**
 * Name of the image an app builds from its own Dockerfile. Each installed app
 * (a suite counts as one) has its own, named after its slug, so two apps
 * share an image only when they have the same slug. A new version of an app
 * keeps the name.
 * @param {string} appSlug - The app's slug; when empty, the name of the
 *   app's language is used, as before apps had their own images.
 * @param {string} appType - "r-shiny", "py-shiny" or another app type.
 * @param {string} tag - Image tag, the R or Python version.
 * @returns {string} Image reference.
 */
function localImageName(appSlug, appType, tag) {
  let name = appSlug;
  if (!name) {
    if (!appType || appType === 'r-shiny') name = 'r-shiny';
    else if (appType === 'py-shiny') name = 'py-shiny';
    else name = 'r-py-shiny';
  }
  return `shinyelectron/${name}:${tag}`;
}

/**
 * Short hash of the files an image is built from: every file in the folder
 * that holds the Dockerfile, such as entrypoint.sh, by name and contents.
 * The image records it, so an update that changes any of them builds the
 * image again.
 * @param {string} dir - The folder.
 * @returns {string} The first 12 hex characters of a SHA-256.
 */
function dockerfilesHash(dir) {
  const names = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) names.push(name);
    }
  };
  walk('');
  const hash = crypto.createHash('sha256');
  for (const name of names.sort()) {
    const bytes = fs.readFileSync(path.join(dir, name));
    hash.update(`${name}\0${bytes.length}\0`);
    hash.update(bytes);
  }
  return hash.digest('hex').slice(0, 12);
}

/**
 * Whether a local image must be built again from the app's Dockerfile.
 * @param {?string} labelValue - The hash recorded on the image, or null.
 * @param {string} hash - The hash of the app's image files.
 * @returns {boolean} True when the image records no hash or another one.
 */
function needsRebuild(labelValue, hash) {
  return !labelValue || labelValue !== hash;
}

/**
 * Whether an engine's error output says that an image or container does not
 * exist, rather than that the engine failed. Docker says "No such image",
 * "No such container" or "No such object"; Podman says "image not known" or
 * "no such container".
 * @param {string} text - The engine's error output.
 * @returns {boolean}
 */
function saysNotFound(text) {
  return /no such (image|container|object)|image not known|container not known/i.test(text || '');
}

// A line ends at a line feed, a carriage return and line feed, or a
// carriage return alone, as a progress meter prints when it rewrites its
// line.
const LINE_END = /\r\n|\r|\n/;

/**
 * The error screen's message for an error whose first line says in plain
 * words what went wrong: that line, then the last lines of the rest. Show
 * details holds all of it.
 * @param {string} text - The error's message.
 * @returns {string} The message to show.
 */
function screenMessage(text) {
  const [first, ...rest] = String(text || '').split(LINE_END);
  const tail = lastLines(rest.join('\n'), SCREEN_LINES);
  return tail ? `${first}\n\n${tail}` : first;
}

/**
 * The last lines of some output that are not blank.
 * @param {string} text - The output.
 * @param {number} [count] - How many lines.
 * @returns {string} The lines, joined.
 */
function lastLines(text, count = TAIL_LINES) {
  return String(text || '').split(LINE_END).filter((line) => line.trim()).slice(-count).join('\n');
}

/**
 * Pull an image, keeping what the engine prints, so that a failed pull can
 * say what the registry answered.
 * @param {string} engine - The container engine.
 * @param {string} image - Image reference.
 * @param {string} arch - The platform, such as linux/arm64.
 * @param {object} env - Environment with the engine host set.
 * @throws {Error} With the last lines of the engine's output when the pull
 *   fails.
 */
function pullImage(engine, image, arch, env) {
  try {
    const out = execFileSync(engine, ['pull', '--platform', arch, image], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 600000, maxBuffer: 16 * 1024 * 1024
    });
    if (out.trim()) logDebug(`[docker pull] ${out.trim()}`);
  } catch (err) {
    const said = lastLines(`${err.stdout || ''}\n${err.stderr || ''}`, SCREEN_LINES);
    const late = err.code === 'ETIMEDOUT' ? 'The pull did not finish within 10 minutes.' : '';
    throw new Error([late, said].filter(Boolean).join('\n') || err.message);
  }
}

class ContainerBackend extends EventEmitter {
  constructor() {
    super();
    this.containerId = null;
    // The container that answered as the server: set when it is ready,
    // cleared by stop() and the next start(); see readUsage().
    this.servingContainerId = null;
    // Ends following the serving container's log and its stop; see start().
    this.following = null;
    // The server's row in Help > Resource Usage.
    this.usageLabel = 'Container';
    this.containerEngine = null;
    this.containerHost = null;
    // Teardowns already started, by container ID; see removeContainer().
    this.removals = new Map();
    // Bumped by every start() and stop(); see start().
    this.startToken = 0;
    // How long the engine may take to say which host port it gave the
    // container before the start fails.
    this.portTimeoutMs = 30000;
    // How long a report of a stopped container waits for the log stream to
    // deliver the container's last lines.
    this.logEndWaitMs = 1000;
  }

  /**
   * Resolve the container engine's daemon socket or named pipe.
   * For Podman, uses the machine socket or its default connection; for Docker,
   * tries the active context then platform-specific well-known locations.
   * @returns {string|null} Engine host URI (or "podman-default") or null.
   */
  resolveContainerHost() {
    const engine = this.containerEngine || 'docker';

    // Podman resolves its machine/connection from ~/.config/containers, so it
    // generally works without an explicit host env. Use the machine's socket
    // when one is exposed; otherwise verify it is reachable via the default
    // connection. (Runs cross-platform: `podman machine inspect` works the
    // same on macOS, Windows, and Linux.)
    if (engine === 'podman') {
      try {
        const sock = execFileSync('podman', ['machine', 'inspect', '--format', '{{.ConnectionInfo.PodmanSocket.Path}}'], {
          encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe']
        }).trim();
        if (sock && fs.existsSync(sock)) {
          logDebug(`Podman socket found: ${sock}`);
          return `unix://${sock}`;
        }
      } catch { /* no machine (e.g. native Linux Podman); fall through */ }
      try {
        execFileSync('podman', ['info'], { stdio: 'ignore', timeout: 8000 });
        return 'podman-default';
      } catch { /* not reachable */ }
      console.warn('Podman is not reachable');
      return null;
    }

    try {
      const ctx = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
        encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe']
      });
      const host = ctx.trim();
      if (host) {
        logDebug(`Docker endpoint from context: ${host}`);
        return host;
      }
    } catch { /* fall through */ }

    if (process.platform === 'win32') {
      const pipes = [
        'npipe:////./pipe/docker_engine',
        'npipe:////./pipe/dockerDesktopLinuxEngine'
      ];
      for (const pipe of pipes) {
        try {
          execFileSync('docker', ['-H', pipe, 'info'], { stdio: 'ignore', timeout: 5000 });
          logDebug(`Docker endpoint found: ${pipe}`);
          return pipe;
        } catch { /* try next */ }
      }
    } else {
      const sockets = [
        process.env.DOCKER_HOST,
        'unix:///var/run/docker.sock',
        `unix://${os.homedir()}/.docker/run/docker.sock`,
        `unix://${os.homedir()}/.colima/docker.sock`
      ].filter(Boolean);

      for (const sock of sockets) {
        const sockPath = sock.replace('unix://', '');
        if (fs.existsSync(sockPath)) {
          logDebug(`Docker socket found: ${sock}`);
          return sock;
        }
      }
    }

    console.warn('No Docker socket found');
    return null;
  }

  /**
   * Build an environment object with the engine host set: CONTAINER_HOST for
   * Podman, DOCKER_HOST for Docker (when a host was resolved).
   * @returns {object} Environment variables for child processes.
   */
  getContainerEnv() {
    const env = { ...process.env };
    // "podman-default" is a sentinel meaning "reachable via Podman's own
    // default connection", so no host override is needed in that case.
    if (this.containerHost && this.containerHost !== 'podman-default') {
      if (this.containerEngine === 'podman') {
        env.CONTAINER_HOST = this.containerHost;
      } else {
        env.DOCKER_HOST = this.containerHost;
      }
    }
    return env;
  }

  /**
   * Detect the container engine (docker or podman).
   * @param {object} config - Backend configuration.
   * @returns {string} Engine command ("docker" or "podman").
   */
  detectEngine(config) {
    if (config && config.container_engine) {
      return config.container_engine;
    }

    for (const engine of ['docker', 'podman']) {
      try {
        execFileSync(engine, ['--version'], { stdio: 'ignore', env: this.getContainerEnv() });
        return engine;
      } catch {
        // Not found, try next
      }
    }

    throw new Error(
      'Neither Docker nor Podman was found.\n\n' +
      'Install Docker: https://docs.docker.com/get-docker/\n' +
      'Install Podman: https://podman.io/getting-started/installation'
    );
  }

  /**
   * Select the container image: the configured `container_image`, or else
   * the app's own image, built from its Dockerfile (see localImageName()).
   * @param {object} config - Backend configuration.
   * @returns {string} Full image reference.
   */
  selectImage(config) {
    if (config && typeof config.container_image === 'string' && config.container_image) {
      // If the image reference already carries a tag or digest, use it as-is;
      // only append the configured tag when none is present. A tag is the part
      // after the last ':' that follows the final '/' (host:port colons aside).
      const image = config.container_image;
      const lastSlash = image.lastIndexOf('/');
      const lastColon = image.lastIndexOf(':');
      const hasTag = image.includes('@') || lastColon > lastSlash;
      if (hasTag) return image;
      const tag = (config && config.container_tag) || 'latest';
      return `${image}:${tag}`;
    }

    const tag = (config && config.container_tag) || 'latest';
    return localImageName(config && config.app_slug, config && config.app_type, tag);
  }

  /**
   * The folder holding the Dockerfile inside the app, outside the ASAR
   * archive when it was unpacked.
   * @returns {string} Folder path.
   */
  dockerfileDir() {
    let appBasePath = path.join(__dirname, '..');
    const unpackedBase = appBasePath.replace('app.asar', 'app.asar.unpacked');
    if (unpackedBase !== appBasePath && fs.existsSync(unpackedBase)) {
      appBasePath = unpackedBase;
    }
    return path.join(appBasePath, 'dockerfiles');
  }

  /**
   * The hash of the image files recorded on a local image (see
   * dockerfilesHash()).
   * @param {string} image - Image reference.
   * @param {object} env - Environment with the engine host set.
   * @returns {?string} The hash, or null when there is no such image or it
   *   records no hash.
   * @throws {Error} When the engine fails, as when it does not answer, with
   *   what the engine said.
   */
  imageDockerfileHash(image, env) {
    let value;
    try {
      value = execFileSync(this.containerEngine, [
        'image', 'inspect', '--format', `{{ index .Config.Labels "${DOCKERFILE_LABEL}" }}`, image
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env, timeout: 10000 }).trim();
    } catch (err) {
      const said = String(err.stderr || '').trim();
      if (err.status && saysNotFound(said)) return null;
      throw new Error(said || err.message);
    }
    return value && value !== '<no value>' ? value : null;
  }

  /**
   * Whether a local image has this name.
   * @param {string} image - Image reference.
   * @param {object} env - Environment with the engine host set.
   * @returns {boolean}
   */
  imageExists(image, env) {
    try {
      execFileSync(this.containerEngine, ['image', 'inspect', image],
        { stdio: 'ignore', env, timeout: 10000 });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Ensure the container image is available locally.
   * An app with an embedded Dockerfile reuses its local image only when the
   * image was built from the files in the Dockerfile's folder as they are
   * now, and builds it otherwise. When that build fails, as offline, an image
   * of the same name built before is used, with a warning. So is that image
   * when the engine cannot say which files it was built from. A configured
   * image is pulled, or used from the local copy, and never built.
   * @param {string} image - Full image reference (name:tag).
   * @param {object} config - Backend configuration.
   * @param {function} [isSuperseded] - Returns true once the start that needs
   *   the image has been superseded; build output is then no longer reported.
   * Rejects with an error whose first line says in plain words what could
   * not be done: the image could not be built, pulled or found, or the files
   * it is built from could not be read.
   * @returns {Promise<?{reason: string, error: string}>} When the image
   *   used may be out of date, as when its rebuild failed, why that is and
   *   the error that caused it, so that a start that then fails can say so;
   *   otherwise null.
   */
  async ensureImage(image, config, isSuperseded = () => false) {
    const env = this.getContainerEnv();
    const pullOnStart = config?.pull_on_start !== false; // default true
    const arch = process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64';

    // For a configured registry image with pull_on_start, refresh from the
    // registry rather than reusing a possibly-stale local copy.
    if (config?.container_image && pullOnStart) {
      this.emit('status', {
        phase: 'downloading_runtime',
        message: `Pulling image ${image}...`,
        percent: -1
      });
      try {
        pullImage(this.containerEngine, image, arch, env);
        return null;
      } catch (err) {
        // Pull failed (offline?); fall back to a local copy if one exists.
        if (this.imageExists(image, env)) {
          logDebug(`Pull failed but image ${image} exists locally; using local copy`);
          return null;
        }
        throw new Error(
          `The container image could not be pulled.\n\nImage: ${image}\n` +
          `Platform: ${arch}\nError: ${err.message}`
        );
      }
    }

    // An app without a configured image builds its own from the Dockerfile
    // inside the app, and the image records the hash of the files in the
    // Dockerfile's folder: the Dockerfile, which installs the app's packages,
    // and the entrypoint it copies. A new version of the app that changes
    // any of them rebuilds the image under the same name. Images built before
    // are left in place.
    const dockerfileDir = this.dockerfileDir();
    const dockerfilePath = path.join(dockerfileDir, 'Dockerfile');
    const buildsOwnImage = !config?.container_image && fs.existsSync(dockerfilePath);
    let hash = null;
    let builtFrom = null;

    if (buildsOwnImage) {
      try {
        hash = dockerfilesHash(dockerfileDir);
      } catch (err) {
        throw new Error(`The files the container image is built from could not be read.\n\n${err.message}`);
      }
      try {
        builtFrom = this.imageDockerfileHash(image, env);
      } catch (err) {
        // The engine failed, rather than saying there is no such image. Use
        // the image built before, if there is one, as when a rebuild fails.
        if (this.imageExists(image, env)) {
          console.warn(`Could not read which files container image ${image} was built from, so using it as it is.\n${err.message}`);
          return {
            reason: 'The container engine could not say which files the container image was built from, ' +
              'so the image was used as it is. It may be out of date. The engine said:',
            error: err.message
          };
        }
        console.warn(`Could not read which files container image ${image} was built from, so building it.\n${err.message}`);
      }
      if (!needsRebuild(builtFrom, hash)) {
        logDebug(`Image ${image} found locally, built from these image files`);
        return null;
      }
      if (builtFrom) logDebug(`Image ${image} was built from other image files; rebuilding`);
    } else if (this.imageExists(image, env)) {
      logDebug(`Image ${image} found locally`);
      return null;
    }

    if (buildsOwnImage) {
      this.emit('status', {
        phase: 'downloading_runtime',
        message: builtFrom
          ? 'Rebuilding container image for this version of the app...'
          : 'Building container image (first launch)...',
        percent: -1
      });

      const platform = process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64';
      const label = ['--label', `${DOCKERFILE_LABEL}=${hash}`];

      // Use buildx for reliable multi-platform builds
      let buildArgs;
      try {
        execFileSync(this.containerEngine, ['buildx', 'version'], { stdio: 'ignore', env });
        buildArgs = ['buildx', 'build', '--platform', platform, '--load', '--pull', '--progress=plain', ...label, '-t', image, dockerfileDir];
      } catch {
        buildArgs = ['build', '--platform', platform, '--pull', '--progress=plain', ...label, '-t', image, dockerfileDir];
      }

      // Use spawn (not execFileSync) so the event loop stays alive and
      // status events reach the lifecycle page during the build
      const built = new Promise((resolve, reject) => {
        const buildProc = spawn(this.containerEngine, buildArgs, {
          stdio: ['ignore', 'pipe', 'pipe'], env
        });

        // The end of each stream, for the error. Docker's BuildKit prints
        // everything on stderr; Podman and Docker's older builder print each
        // step's output, such as the packages that did not install, on stdout.
        const printed = { stdout: '', stderr: '' };
        const follow = (stream, name) => {
          // Decode the stream as a whole: a chunk can end inside a character.
          stream.setEncoding('utf8');
          stream.on('data', (text) => {
            printed[name] = (printed[name] + text).slice(-TAIL_BYTES);
            const line = text.trim();
            if (line) {
              logDebug(`[docker build] ${line}`);
              if (isSuperseded()) return;
              this.emit('status', {
                phase: 'downloading_runtime',
                message: line.substring(0, 100)
              });
            }
          });
        };
        follow(buildProc.stdout, 'stdout');
        follow(buildProc.stderr, 'stderr');
        buildProc.on('close', (code) => {
          if (code === 0) {
            logDebug(`Built image: ${image}`);
            resolve();
          } else {
            const output = lastLines(printed.stdout);
            const errors = lastLines(printed.stderr);
            reject(new Error(
              `The container image could not be built.\n\n` +
              `Image: ${image}\n` +
              (output ? `\nLast lines of the build's output:\n${output}\n` : '') +
              (errors ? `\nLast lines of the build's error output:\n${errors}\n` : '') +
              `\nEnsure Docker is running and has internet access for pulling base images.`
            ));
          }
        });
        buildProc.on('error', (err) => {
          reject(new Error(`The container image could not be built.\n\nCould not run ${this.containerEngine} build: ${err.message}`));
        });
      });
      try {
        await built;
      } catch (err) {
        // A failed build leaves the image built before under its name, as
        // when the rebuild for an update cannot reach the network. That image
        // may lack packages the update added, but often still runs the app.
        if (!this.imageExists(image, env)) throw err;
        console.warn(`Could not build container image ${image} again, so using the image built before.\n${err.message}`);
        return {
          reason: 'This version of the app could not build its container image, so the image built before was used. ' +
            'It may lack packages this version needs. The build failed with:',
          error: err.message
        };
      }
    } else if (config?.container_image) {
      this.emit('status', {
        phase: 'downloading_runtime',
        message: `Pulling image ${image}...`,
        percent: -1
      });

      const arch = process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64';
      try {
        pullImage(this.containerEngine, image, arch, env);
      } catch (err) {
        throw new Error(
          `The container image could not be pulled.\n\n` +
          `Image: ${image}\n` +
          `Platform: ${arch}\n` +
          `Error: ${err.message}`
        );
      }
    } else {
      throw new Error(
        `The container image could not be found, and the app has no Dockerfile to build it from.\n\n` +
        `Image: ${image}\n\n` +
        `Either:\n` +
        `- Set container.image in _shinyelectron.yml to a registry image\n` +
        `- Rebuild the app with the container strategy to embed the Dockerfile`
      );
    }
    return null;
  }

  /**
   * Start the containerized Shiny server.
   * Each line the container prints while it starts and while it serves is
   * emitted as 'output', for the app log. A container that stops on its own
   * after it was ready is reported with a server_crashed status, unless it
   * exited with code 0.
   * @param {object} options
   * @param {string} options.appPath - Path to the Shiny app directory.
   * @param {number} options.port - Port to expose.
   * @param {object} options.config - Backend configuration.
   * @returns {Promise<{port: number}>} Resolves when container is ready.
   *   Rejects with code 'START_SUPERSEDED' when stop() or a newer start()
   *   supersedes this one.
   */
  async start({ appPath, port, config }) {
    // stop() and any later start() supersede this start. From then on it must
    // not create a container, report status, or take over this.containerId:
    // the backend is shared, so those now belong to whatever runs next.
    const token = ++this.startToken;
    const superseded = () => token !== this.startToken;
    const throwIfSuperseded = () => {
      if (superseded()) throw startSupersededError();
    };
    // Nothing is serving for this start until its own container is ready.
    this.servingContainerId = null;
    this.endFollowing();

    // Note: do NOT removeAllListeners() here; it would wipe the main process's
    // 'status'/'error' subscribers. This backend registers no one-shot
    // internal listeners, so there is nothing to clear.
    // Detect the engine first so the host resolution below is engine-aware
    // (detectEngine only runs `<engine> --version`, which needs no daemon).
    this.emit('status', { phase: 'finding_runtime', message: 'Detecting container engine...' });

    try {
      this.containerEngine = this.detectEngine(config || {});
    } catch (err) {
      this.emit('status', { phase: 'error', message: err.message });
      throw err;
    }

    this.containerHost = this.resolveContainerHost();
    if (!this.containerHost) {
      const isPodman = this.containerEngine === 'podman';
      const err = new Error(
        `Cannot connect to ${isPodman ? 'Podman' : 'Docker'}.\n\n` +
        (isPodman
          ? 'Start the Podman machine with: podman machine start\n' +
            '(On native Linux, ensure the Podman service is available.)'
          : 'Ensure Docker Desktop is running, or check your Docker installation.\n' +
            'On macOS: Open Docker Desktop from Applications.\n' +
            'On Windows: Start Docker Desktop from the Start Menu.\n' +
            'On Linux: Run "sudo systemctl start docker"')
      );
      this.emit('status', { phase: 'error', message: err.message });
      throw err;
    }

    const image = this.selectImage(config || {});

    this.emit('status', {
      phase: 'runtime_found',
      message: `Using ${this.containerEngine === 'docker' ? 'Docker' : 'Podman'}`
    });

    logDebug(`Starting container with ${this.containerEngine}...`);
    logDebug(`Image: ${image}`);
    logDebug(`App path: ${appPath}`);
    logDebug(`Port: ${port}`);

    // Ensure image is available (build locally or pull from registry)
    let staleImage;
    try {
      staleImage = await this.ensureImage(image, config, superseded);
    } catch (err) {
      throwIfSuperseded();
      // Show the error screen, with Retry and Quit, rather than leave the
      // progress screen on the last build line.
      this.emit('status', { phase: 'error', message: screenMessage(err.message), detail: { stderr: err.message } });
      throw err;
    }
    throwIfSuperseded();
    // When the image used may be out of date, as when this version's image
    // could not be built and the one built before is used, a start that
    // fails says so: the error screen with the last lines of the error that
    // caused it, Show details with all of it.
    const imageNote = (text) => (staleImage ? `\n\n${staleImage.reason}\n${text}` : '');
    const screenImageNote = imageNote(staleImage ? lastLines(staleImage.error, SCREEN_LINES) : '');
    const detailImageNote = imageNote(staleImage ? staleImage.error : '');

    this.emit('status', { phase: 'starting_server', message: 'Starting container...' });

    // Let Docker assign a free host port on the loopback interface. Picking a
    // port ourselves races other container apps (two can both see a port as
    // free and then collide on `docker run -p`); Docker's allocation is atomic.
    // Binding to 127.0.0.1 also keeps the container off the local network.
    // The assigned host port is read back from `docker port` after the run.
    const containerPort = port;

    // Build docker run arguments. With --rm the engine removes the container
    // once it stops, however it stops. When the app quits, only the detached
    // `docker stop` from removeContainer() outlives it, so without --rm a
    // stopped container would be left behind.
    const args = [
      'run', '-d', '--rm',
      '-p', `127.0.0.1::${containerPort}`,
      '-v', `${appPath}:/app`,
      '-e', `PORT=${containerPort}`,
      '-e', `HOST=0.0.0.0`
    ];

    // Note: dependencies are baked into the image at build time.
    // We no longer mount a cache volume over the package directory
    // as that hides the pre-installed packages.

    // Add extra volumes from config
    if (config && config.container_volumes && typeof config.container_volumes === 'object') {
      for (const [hostPath, containerPath] of Object.entries(config.container_volumes)) {
        args.push('-v', `${hostPath}:${containerPath}`);
      }
    }

    // Add extra env vars from config
    if (config && config.container_env && typeof config.container_env === 'object') {
      for (const [key, value] of Object.entries(config.container_env)) {
        args.push('-e', `${key}=${value}`);
      }
    }

    args.push(image);

    return new Promise((resolve, reject) => {
      // Guard so the start() promise settles exactly once.
      let settled = false;
      const settle = (fn, arg) => { if (settled) return; settled = true; fn(arg); };
      const engine = this.containerEngine;
      const env = this.getContainerEnv();
      // The container this start created, once `run` has returned its ID.
      // Failure handling tears down this one, not this.containerId, which a
      // later start may replace.
      let containerId = null;
      // `docker logs -f`, which follows what the container prints, and
      // `docker wait`, which ends when the container stops. Both start as soon
      // as the container exists, and run until it stops or the app stops it.
      let logProc = null;
      let logClosed = false;
      let waitProc = null;
      // Set once the container is known to have stopped before it was ready.
      let stoppedEarly = false;
      // The end of what the container printed, on either stream. A container
      // run with --rm is gone once it stops, and its log with it.
      let printed = '';
      const stopWatching = () => {
        if (logProc) logProc.kill();
        if (waitProc) waitProc.kill();
      };
      // Whether this start still speaks for its container: while it starts,
      // and once it is ready, for as long as it is the one serving.
      const current = () => (!settled && !superseded()) ||
        (containerId !== null && this.servingContainerId === containerId);

      // Run `fn` once the log stream has delivered its last lines, waiting
      // this.logEndWaitMs at most. The stream ends when the container stops.
      // Its 'close', not its exit, marks the end: output can still arrive
      // after the process has exited.
      const whenLogEnds = (fn) => {
        if (!logProc || logClosed) {
          fn();
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          fn();
        };
        const timer = setTimeout(finish, this.logEndWaitMs);
        logProc.once('close', finish);
      };
      // What the container printed, leaving out what the engine said about a
      // container it has removed.
      const printedLog = () => printed.split(LINE_END).filter((line) => !saysNotFound(line)).join('\n').trim();
      // The container's log as the engine keeps it, or '' once it is gone.
      const engineLog = () => {
        try {
          const out = spawnSync(engine, ['logs', containerId], { encoding: 'utf8', env, timeout: 10000 });
          if (out.status === 0) return `${out.stdout || ''}${out.stderr || ''}`.trim();
        } catch { /* the log is gone */ }
        return '';
      };
      const lastLinesOf = (logs) => {
        const tail = lastLines(logs, SCREEN_LINES);
        return tail ? `Last lines of its log:\n${tail}` : 'It printed nothing that could be read.';
      };

      // Settle a superseded start without reporting anything: remove the
      // container it created, if any, clearing this.containerId only while
      // it still names that container.
      const abandon = () => {
        stopWatching();
        if (containerId) {
          if (this.containerId === containerId) this.containerId = null;
          this.removeContainer(containerId, engine, env);
        }
        settle(reject, startSupersededError());
      };

      // Fail the start of a container that stopped before its server was
      // ready, at once rather than at the startup timeout, with the last
      // lines it printed. `exitCode` is null when the engine no longer knows
      // it.
      const failStopped = (exitCode) => {
        if (settled || stoppedEarly) return;
        stoppedEarly = true;
        if (superseded()) {
          abandon();
          return;
        }
        whenLogEnds(() => {
          if (settled) return;
          if (superseded()) {
            abandon();
            return;
          }
          stopWatching();
          const logs = printedLog() || engineLog();
          if (logs) console.error(`Container logs:\n${logs}`);
          if (this.containerId === containerId) this.containerId = null;
          this.removeContainer(containerId, engine, env);
          const stopErr = new Error(
            `The container stopped before the Shiny server was ready` +
            (exitCode === null ? '.' : ` (exit code ${exitCode}).`) + `\n\n` +
            `Container ID: ${containerId}\n` +
            `Image: ${image}\n\n` +
            lastLinesOf(logs) +
            screenImageNote
          );
          this.emit('status', {
            phase: 'error',
            message: stopErr.message,
            detail: { stderr: `${logs}${detailImageNote}`.trim() }
          });
          settle(reject, stopErr);
        });
      };

      // Report a container that stopped on its own after it was ready, as
      // when the app crashes, as the native backends report a crash. Its last
      // lines have gone to the app log as 'output' as well.
      const reportCrash = (exitCode) => {
        whenLogEnds(() => {
          if (this.servingContainerId !== containerId) return;
          this.servingContainerId = null;
          this.following = null;
          if (this.containerId === containerId) this.containerId = null;
          stopWatching();
          this.removeContainer(containerId, engine, env);
          if (exitCode === 0) {
            logDebug(`Container ${containerId} exited with code 0`);
            return;
          }
          const logs = printedLog();
          const message =
            `The app's container stopped unexpectedly` +
            (exitCode === null ? '.' : ` (exit code ${exitCode}).`) + `\n\n` +
            `Container ID: ${containerId}\n` +
            `Image: ${image}\n\n` +
            lastLinesOf(logs);
          console.error(message);
          this.emit('status', {
            phase: 'server_crashed',
            message,
            detail: { stderr: logs, code: exitCode }
          });
        });
      };

      logDebug(`Running: ${engine} ${args.join(' ')}`);

      const proc = spawn(engine, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env
      });

      let stdout = '';
      let stderr = '';

      // Decode each stream as a whole: a chunk can end inside a character.
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', (text) => { stdout += text; });
      proc.stderr.on('data', (text) => { stderr += text; });

      proc.on('close', (code) => {
        if (code !== 0) {
          if (superseded()) {
            abandon();
            return;
          }
          const err = new Error(
            `Failed to start container (exit code ${code})\n` +
            `Engine: ${this.containerEngine}\n` +
            `Image: ${image}\n` +
            `Error: ${lastLines(stderr, SCREEN_LINES)}` +
            screenImageNote
          );
          this.emit('status', { phase: 'error', message: err.message, detail: { stderr: `${stderr}${detailImageNote}` } });
          settle(reject, err);
          return;
        }

        containerId = stdout.trim().substring(0, 12);
        if (superseded()) {
          abandon();
          return;
        }
        this.containerId = containerId;
        logDebug(`Container started: ${containerId}`);

        // Follow the container's log from now on, before anything else, so
        // that a container that stops at once still leaves what it printed:
        // with --rm its log goes with it. Each line also goes to the app log,
        // as 'output', while this start speaks for the container.
        logProc = spawn(engine, ['logs', '-f', containerId], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env
        });
        logProc.on('error', () => {}); // ignore EPIPE
        const pending = { stdout: '', stderr: '' };
        const output = (line) => {
          if (line.trim() && !saysNotFound(line) && current()) this.emit('output', line);
        };
        const follow = (name) => (text) => {
          try {
            printed = (printed + text).slice(-TAIL_BYTES);
            // A carriage return ends a line too, as a progress meter that
            // rewrites its line prints one. A line that is too long, or
            // never ends, goes in pieces.
            const lines = (pending[name] + text).split(LINE_END);
            pending[name] = lines.pop();
            for (const line of lines) {
              for (let at = 0; at < line.length; at += LINE_CHARS) output(line.slice(at, at + LINE_CHARS));
            }
            while (pending[name].length > LINE_CHARS) {
              output(pending[name].slice(0, LINE_CHARS));
              pending[name] = pending[name].slice(LINE_CHARS);
            }
            const msg = text.trim();
            if (msg) {
              logDebug(`[container] ${msg}`);
              // Lines that arrive after the start has settled are no longer
              // startup progress; reporting them would replace the error
              // screen (or the tray's Running state) with "Starting...".
              if (name === 'stdout' && !settled && !superseded()) {
                this.emit('status', { phase: 'starting_server', message: msg });
              }
            }
          } catch { /* ignore write errors after shutdown */ }
        };
        // Decode each stream as a whole: a chunk can end inside a character.
        logProc.stdout.setEncoding('utf8');
        logProc.stderr.setEncoding('utf8');
        logProc.stdout.on('data', follow('stdout'));
        logProc.stderr.on('data', follow('stderr'));
        logProc.on('close', () => {
          logClosed = true;
          output(pending.stdout);
          output(pending.stderr);
        });

        // Watch for the container to stop: before its server is ready, as
        // when the app fails to load, and after, as when it crashes. `docker
        // wait` prints its exit code then. It fails when the engine has
        // already removed the container; any other failure leaves the startup
        // timeout to tell.
        waitProc = spawn(engine, ['wait', containerId], { stdio: ['ignore', 'pipe', 'pipe'], env });
        let waitOut = '';
        let waitErr = '';
        waitProc.stdout.setEncoding('utf8');
        waitProc.stderr.setEncoding('utf8');
        waitProc.stdout.on('data', (text) => { waitOut += text; });
        waitProc.stderr.on('data', (text) => { waitErr += text; });
        waitProc.on('error', () => {});
        waitProc.on('close', (code) => {
          if (code === null) return; // stopped watching
          const exitCode = parseInt(waitOut.trim(), 10);
          let stoppedWith;
          if (code === 0 && Number.isFinite(exitCode)) stoppedWith = exitCode;
          else if (saysNotFound(waitErr)) stoppedWith = null;
          else {
            logDebug(`Could not watch container ${containerId} for a stop: ${waitErr.trim()}`);
            return;
          }
          if (!settled) failStopped(stoppedWith);
          else reportCrash(stoppedWith);
        });

        // Read the host port Docker assigned (output like "127.0.0.1:54321").
        // Without blocking: the engine can take a while to answer, and the
        // stop watch must be able to report a container that stops meanwhile.
        execFile(engine, ['port', containerId, `${containerPort}/tcp`], {
          encoding: 'utf8', env, timeout: this.portTimeoutMs
        }, (err, portOut, portErr) => {
          // A container that stopped meanwhile is being reported already.
          if (settled || stoppedEarly) return;
          if (superseded()) {
            abandon();
            return;
          }
          const match = err ? null : String(portOut || '').trim().split('\n')[0].match(/:(\d+)\s*$/);
          const hostPort = match ? parseInt(match[1], 10) : null;
          if (!hostPort && saysNotFound(portErr)) {
            // The container has stopped and the engine has removed it already.
            failStopped(null);
            return;
          }
          if (!hostPort) {
            // Remove the container, as the timeout path does, so a Retry does
            // not leave it running.
            stopWatching();
            if (this.containerId === containerId) this.containerId = null;
            if (containerId) this.removeContainer(containerId, engine, env);
            this.emit('status', { phase: 'error', message: 'Could not determine the container host port' });
            settle(reject, new Error('Could not determine the container host port'));
            return;
          }
          logDebug(`Container ${containerId} mapped ${containerPort} -> host ${hostPort}`);

          // Wait for the server to be ready (lifecycle.startup_timeout)
          const startupTimeout = startupTimeoutMs(config);
          waitForServer(hostPort, {
            timeout: startupTimeout,
            interval: 1000,
            isCancelled: () => settled || superseded() || stoppedEarly
          })
            .then(() => {
              // A container that stopped as it answered is reported as stopped.
              if (settled || stoppedEarly) return;
              if (superseded()) {
                abandon();
                return;
              }
              logDebug(`Container server ready on http://localhost:${hostPort}`);
              // Keep following the container while it serves; stop() and the
              // next start() end that.
              this.servingContainerId = containerId;
              this.following = stopWatching;
              this.emit('status', { phase: 'server_ready', message: 'Container ready' });
              settle(resolve, { port: hostPort });
            })
            .catch(() => {
              // A container that stopped just before the timeout is being
              // reported as stopped.
              if (settled || stoppedEarly) return;
              if (superseded()) {
                abandon();
                return;
              }
              stopWatching();
              // The container's logs, stderr included (Shiny logs there), for
              // the error screen's details. The engine keeps the whole log
              // while the container is there; once --rm has removed it, only
              // what was followed is left.
              const logs = engineLog() || printedLog();
              if (logs) console.error(`Container logs:\n${logs}`);

              // Remove only the container this start created. stop() would
              // remove whichever container is current and emit shutdown
              // statuses that replace the error screen and its Retry button.
              if (this.containerId === containerId) this.containerId = null;
              if (containerId) this.removeContainer(containerId, engine, env);
              const startErr = new Error(
                `Container server failed to start within ${formatSeconds(startupTimeout)}.\n\n` +
                (containerId ? `Container ID: ${containerId}\n` : '') +
                `Image: ${image}\n\n` +
                `Possible causes:\n` +
                `- Container image does not contain required dependencies\n` +
                `- App has errors that prevent it from starting\n` +
                `- Port ${port} conflict inside the container` +
                screenImageNote
              );
              this.emit('status', {
                phase: 'error',
                message: startErr.message,
                detail: { stderr: `${logs}${detailImageNote}`.trim() }
              });
              settle(reject, startErr);
            });
        });
      });

      proc.on('error', (err) => {
        if (superseded()) {
          abandon();
          return;
        }
        const runErr = new Error(`Failed to run ${engine}: ${err.message}`);
        this.emit('status', { phase: 'error', message: runErr.message });
        settle(reject, runErr);
      });
    });
  }

  /**
   * Stop and remove one container in the background. `docker/podman stop`
   * blocks for the container's stop grace period (10s by default), and doing
   * that synchronously freezes the main/UI thread so the shutdown screen
   * can't render. Run it detached (and `-t 3` to shorten the grace) so the UI
   * is free immediately; the child finishes even if the app quits first.
   * The engine then removes the stopped container itself, since start() runs
   * it with --rm. The `rm -f` that follows the stop covers a container that
   * did not stop; for one already removed it fails, which does no harm.
   * Only the first call for a given container does anything; later calls
   * return the same promise.
   * @param {string} id - Container ID.
   * @param {string} engine - Container engine command.
   * @param {object} env - Environment with the engine host set.
   * @param {function} [onRemoving] - Called when removal starts, so stop()
   *   can report that step.
   * @returns {Promise<string>} Resolves with a summary once the container is
   *   gone or tearing it down failed.
   */
  removeContainer(id, engine, env, onRemoving = () => {}) {
    if (this.removals.has(id)) return this.removals.get(id);
    const removal = new Promise((resolve) => {
      let finished = false;
      const finish = (message) => {
        finished = true;
        resolve(message);
      };
      try {
        const proc = spawn(engine, ['stop', '-t', '3', id], { stdio: 'ignore', env, detached: true });
        proc.on('error', (err) => {
          console.warn(`Failed to stop container: ${err.message}`);
          finish('Shutdown complete');
        });
        proc.on('close', () => {
          if (finished) return;
          onRemoving();
          try {
            const rm = spawn(engine, ['rm', '-f', id], { stdio: 'ignore', env, detached: true });
            rm.on('error', () => finish('Shutdown complete'));
            rm.on('close', () => finish('Container removed. Shutting down...'));
            rm.unref();
          } catch { finish('Shutdown complete'); }
        });
        proc.unref();
      } catch (err) {
        console.warn(`Failed to stop container: ${err.message}`);
        finish('Shutdown complete');
      }
    });
    this.removals.set(id, removal);
    return removal;
  }

  /**
   * Stop following the log of the container that became ready, and
   * watching for it to stop, as the app is about to stop it or start
   * another.
   */
  endFollowing() {
    if (this.following) this.following();
    this.following = null;
  }

  /**
   * Stop and remove the container, superseding any start() still in
   * progress, and report each stage so the shutdown screen can show the
   * breakdown.
   * @returns {Promise<void>} Resolves once the container has been stopped and
   *   removed (or the attempt failed), or right away if none is running.
   */
  stop() {
    const token = ++this.startToken;
    this.servingContainerId = null;
    this.endFollowing();
    if (this.containerId && this.containerEngine) {
      const id = this.containerId;
      const engine = this.containerEngine;
      const env = this.getContainerEnv();
      this.containerId = null; // mark stopped so a repeat stop() is a no-op

      const short = id.substring(0, 12);
      this.emit('status', { phase: 'stopping_server', message: `Stopping container ${short}...` });
      logDebug(`Stopping container ${id}...`);

      // The later stages are reported only while no start() or stop() has
      // come since: the backend is shared, and when the user switches to
      // another container app its listeners are attached before this
      // teardown finishes.
      const current = () => this.startToken === token;
      return this.removeContainer(id, engine, env, () => {
        if (current()) this.emit('status', { phase: 'cleanup', message: 'Removing container...' });
      }).then((message) => {
        if (current()) this.emit('status', { phase: 'app_exit', message });
      });
    } else {
      // Nothing to tear down, but still signal completion so the shutdown
      // flow can proceed promptly.
      this.emit('status', { phase: 'app_exit', message: 'Shutting down...' });
      return Promise.resolve();
    }
  }

  /**
   * CPU and memory of the container, from the engine's own stats, for
   * Help > Resource Usage.
   * @param {object} reader - A process reader from resource-usage.js. The
   *   stats command runs through its run(), which gives up after a fixed time.
   * @returns {Promise<?{cpuPercent?: number, cpuSeconds?: Object<string, number>, memoryBytes: number}>}
   *   Null, without calling the engine, unless the container that became
   *   ready is still the current one. Null too when that container is no
   *   longer serving by the time the engine answers or fails, which takes a
   *   second or two, and for an answer that is not a reading, such as the one
   *   for a container that has stopped on its own. Null too when the engine
   *   has no such container, as one that stopped on its own and was removed
   *   (see the --rm in start()). Rejects when the engine fails otherwise
   *   while the container is still serving.
   */
  async readUsage(reader) {
    const id = this.servingContainerId;
    if (!id || id !== this.containerId) return null;
    const engine = this.containerEngine;
    let stdout;
    try {
      stdout = await reader.run(engine, containerStatsArgs(engine, id), { env: this.getContainerEnv() });
    } catch (err) {
      // A stats call in flight when stop() removed the container fails too.
      if (this.servingContainerId !== id) return null;
      // The message of a command that failed holds what it printed on stderr.
      if (saysNotFound(err && err.message)) return null;
      throw err;
    }
    if (this.servingContainerId !== id) return null;
    return parseContainerStats(stdout);
  }
}

module.exports = new ContainerBackend();
Object.assign(module.exports, { DOCKERFILE_LABEL, localImageName, dockerfilesHash, needsRebuild, lastLines, screenMessage });
