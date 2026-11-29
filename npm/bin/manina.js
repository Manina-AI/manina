#!/usr/bin/env node
// Runs the Manina CLI binary for this computer, shipped inside this package (macOS and Linux, arm64 and x64).
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const arch = { arm64: 'arm64', x64: 'amd64' }[process.arch];
const bin = path.join(__dirname, '..', 'binaries', `manina-${process.platform}-${arch}`, 'manina');
if (!arch || !fs.existsSync(bin)) {
  console.error(`manina: no build for ${process.platform}/${process.arch} yet (macOS and Linux, arm64 and x64).`);
  process.exit(1);
}
const result = spawnSync(bin, process.argv.slice(2), { stdio: 'inherit' });
if (result.error) { console.error(`manina: ${result.error.message}`); process.exit(1); }
process.exit(result.status ?? 1);
