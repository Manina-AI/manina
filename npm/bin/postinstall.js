#!/usr/bin/env node
// Run by npm after it installs the package: after a global install (`npm i -g manina`) the program is fetched now,
// so that the first `manina` runs at once. It never fails the install: when the program cannot be fetched here
// (offline, a proxy, a computer with no build, a minute gone by), the manina command fetches it on its first run.
// It leaves it to the first run, without a word, as a project's dependency, in CI, and as root (the files would
// be root's in that person's ~/.manina, and their own later installs could not write there).
const path = require('node:path');

const later = (why) => {
  console.error(`manina: ${why}; the program will be fetched when manina first runs.`);
  process.exit(0);
};

(async () => {
  // In this repository's own checkout npm/ sits outside any node_modules.
  if (!__dirname.split(path.sep).includes('node_modules')) return;
  if (process.env.npm_config_global !== 'true' || process.env.CI || process.getuid?.() === 0) return;
  const { supported, unsupported, installed, install } = require('./program.js');
  if (!supported) return later(unsupported);
  // A download that trickles does not hold the install: a minute in all (a test shortens it).
  setTimeout(() => later('fetching it took over a minute'), Number(process.env.MANINA_POSTINSTALL_DEADLINE_MS) || 60_000);
  if (!installed()) await install();
})().then(
  () => process.exit(0),
  (error) => later(error.message),
);
