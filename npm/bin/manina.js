#!/usr/bin/env node
// Runs the Manina program for this computer. It comes in a package of its own per platform (manina-<os>-<arch>,
// an optional dependency npm installs only on that platform: one package with all five went over npm's size limit).
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const os = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[process.platform];
const name = `manina-${os}-${process.arch}`;
const exe = os === 'windows' ? 'manina.exe' : 'manina';
let bin;
try { bin = path.join(path.dirname(require.resolve(`${name}/package.json`)), exe); } catch {}
if (!bin || !fs.existsSync(bin)) bin = path.join(__dirname, '..', 'binaries', name, exe);  // a local npm pack
if (!os || !fs.existsSync(bin)) {
  console.error(`manina: no build for ${process.platform}/${process.arch} yet (macOS and Linux on arm64 and x64, Windows on x64). If you installed with --no-optional, install again without it.`);
  process.exit(1);
}
const result = spawnSync(bin, process.argv.slice(2), { stdio: 'inherit' });
if (result.error) { console.error(`manina: ${result.error.message}`); process.exit(1); }
process.exit(result.status ?? 1);
