#!/usr/bin/env node
// The manina command from npm: it runs the program for this computer, fetched from the release of its own version
// after the package was installed (postinstall.js), or here on the first run when that did not happen (pnpm and bun
// run no install scripts unless told to, and npm can be told not to).
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { program, supported, unsupported, install } = require('./program.js');

(async () => {
  if (!supported) {
    console.error(`manina: ${unsupported}.`);
    process.exit(1);
  }
  if (!fs.existsSync(program)) await install();
  // How it was installed, for `manina update`: this command as it was run, the package it is in, and the Node.js
  // that runs it.
  const env = {
    ...process.env,
    MANINA_NPM_LAUNCHER: path.resolve(process.argv[1] || __filename),
    MANINA_NPM_PACKAGE: path.resolve(__dirname, '..'),
    MANINA_NPM_NODE: process.execPath,
  };
  const result = spawnSync(program, process.argv.slice(2), { stdio: 'inherit', env });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
})().catch((error) => {
  console.error(`manina: ${error.message}`);
  process.exit(1);
});
