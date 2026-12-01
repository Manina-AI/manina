#!/usr/bin/env node
// Runs the Manina program for this computer, shipped inside this package.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const os = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[process.platform];
const dir = path.join(__dirname, '..', 'binaries', `manina-${os}-${process.arch}`);
const bin = path.join(dir, os === 'windows' ? 'manina.exe' : 'manina');
if (!os || !fs.existsSync(bin)) {
  console.error(`manina: no build for ${process.platform}/${process.arch} yet (macOS and Linux on arm64 and x64, Windows on x64).`);
  process.exit(1);
}
const result = spawnSync(bin, process.argv.slice(2), { stdio: 'inherit' });
if (result.error) { console.error(`manina: ${result.error.message}`); process.exit(1); }
process.exit(result.status ?? 1);
