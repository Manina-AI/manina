#!/usr/bin/env node
// The manina command from npm: it runs the program for this computer, fetched from the release of its own version
// when npm installed the package globally (postinstall.js), or here on the first run when that did not happen.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { program, supported, unsupported, installed, install } = require('./program.js');

(async () => {
  if (!supported) {
    console.error(`manina: ${unsupported}.`);
    process.exit(1);
  }
  if (!installed()) await install();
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
