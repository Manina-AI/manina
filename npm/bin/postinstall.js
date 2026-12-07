#!/usr/bin/env node
// Run by npm after it installs the package: the program is fetched now, so that the first `manina` runs at once.
// It never fails the install: when the program cannot be fetched here (offline, a proxy, a computer with no
// build), the manina command fetches it on its first run, as it does when install scripts were not run at all.
const path = require('node:path');

const later = (why) => {
  console.error(`manina: ${why}; the program will be fetched when manina first runs.`);
  process.exit(0);
};

(async () => {
  // Only an installed package fetches: in this repository's own checkout npm/ sits outside any node_modules.
  if (!__dirname.split(path.sep).includes('node_modules')) return;
  const fs = require('node:fs');
  const { program, supported, unsupported, install } = require('./program.js');
  if (!supported) return later(unsupported);
  if (!fs.existsSync(program)) await install();
})().then(
  () => process.exit(0),
  (error) => later(error.message),
);
