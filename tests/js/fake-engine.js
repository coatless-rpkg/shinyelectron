// tests/js/fake-engine.js
// A stand-in for Docker or Podman, for container-image.test.js. The test
// starts Node itself as the engine, with this file loaded first through
// NODE_OPTIONS: on Windows, Node starts no shell script or .cmd file without
// a shell, and the container backend starts its engine without one. Node
// takes the engine's first argument, such as `image`, for the name of a
// script and makes it a full path, so it is read from the end of that path.
//
// The engine keeps its state in the folder $FAKE_ENGINE_DIR:
//   calls.log    every call, one line each
//   image        there once the image has been built or pulled; holds the
//                label the build gave it, or `<no value>`
//   build-fails  while there, a build fails; holds JSON { stdout, stderr },
//                what the build prints. With splitAt: <n>, it prints stderr
//                in two writes 300 ms apart, the first ending after byte n,
//                as a pipe can deliver a character cut in two
//   label-fails  while there, reading the label fails as when the engine
//                does not answer, while `image inspect` alone still works
//   pull-fails   while there, a pull fails as when the registry refuses it
'use strict';

const fs = require('fs');
const path = require('path');

const state = process.env.FAKE_ENGINE_DIR;
if (state) {
  const args = [path.basename(process.argv[1]), ...process.argv.slice(2)];
  const file = (name) => path.join(state, name);
  const say = (fd, text) => {
    if (text) fs.writeSync(fd, text);
  };
  fs.appendFileSync(file('calls.log'), `${args.join(' ')}\n`);

  let status = 0;
  switch (args[0]) {
    case 'image': {
      // image inspect [--format <template>] <image>
      const image = args[args.length - 1];
      const format = args.includes('--format');
      if (format && fs.existsSync(file('label-fails'))) {
        say(2, 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n');
        status = 1;
      } else if (!fs.existsSync(file('image'))) {
        say(2, `Error response from daemon: No such image: ${image}\n`);
        status = 1;
      } else if (format) {
        say(1, `${fs.readFileSync(file('image'), 'utf8')}\n`);
      }
      break;
    }
    case 'build':
      if (fs.existsSync(file('build-fails'))) {
        const printed = JSON.parse(fs.readFileSync(file('build-fails'), 'utf8'));
        say(1, printed.stdout);
        if (printed.splitAt) {
          const bytes = Buffer.from(printed.stderr);
          fs.writeSync(2, bytes.subarray(0, printed.splitAt));
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
          fs.writeSync(2, bytes.subarray(printed.splitAt));
        } else {
          say(2, printed.stderr);
        }
        status = 1;
      } else {
        const label = args[args.indexOf('--label') + 1];
        fs.writeFileSync(file('image'), label.slice(label.indexOf('=') + 1));
      }
      break;
    case 'pull':
      if (fs.existsSync(file('pull-fails'))) {
        say(2, `Error response from daemon: pull access denied for ${args[args.length - 1]}\n`);
        status = 1;
      } else {
        fs.writeFileSync(file('image'), '<no value>');
      }
      break;
    default:
      // No buildx, and nothing else.
      status = 1;
  }
  process.exit(status);
}
