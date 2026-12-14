#!/usr/bin/env node
// The manina command from npm: it fetches the program for this computer from the release of its own version,
// once, checks it against the SHA256SUMS inside this npm package, and runs it. The release workflow writes that
// file from the bytes it uploads, before it publishes the package, and npm never changes a published version: an
// archive replaced on the release later does not match. A launcher without it (a checkout, CI) reads the release's.
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { version } = require('../package.json');
const system = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[process.platform];
const name = `manina-${system}-${process.arch}`;
const archive = name + (system === 'windows' ? '.zip' : '.tar.gz');
const releases = process.env.MANINA_RELEASE_URL || `https://github.com/Manina-AI/manina/releases/download/v${version}`;
const home = process.env.MANINA_INSTALL_DIR || path.join(os.homedir(), '.manina', 'versions', version);
const program = path.join(home, name, system === 'windows' ? 'manina.exe' : 'manina');
// The oldest macOS Manina runs on (MACOS_MIN in packages/core/src/version.ts): said before anything is downloaded,
// rather than the program failing to load.
const MACOS_MIN = 13;

/** This Mac's macOS when it is older than MACOS_MIN; nothing otherwise, or when sw_vers cannot say. */
function oldMacos() {
  if (system !== 'darwin') return undefined;
  const found = spawnSync('sw_vers', ['-productVersion'], { encoding: 'utf8' });
  const macos = (found.stdout || '').trim();
  return /^\d+(\.\d+)*$/.test(macos) && Number.parseInt(macos, 10) < MACOS_MIN ? macos : undefined;
}

async function get(file) {
  const res = await fetch(`${releases}/${file}`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${releases}/${file}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function install() {
  console.error(`manina: fetching ${archive} for ${version}…`);
  const bundled = path.join(__dirname, '..', 'SHA256SUMS');
  const [sums, bytes] = await Promise.all([fs.existsSync(bundled) ? fs.readFileSync(bundled) : get('SHA256SUMS'), get(archive)]);
  const wanted = sums.toString().split('\n').map((line) => line.trim().split(/\s+/)).find(([, file]) => file === archive)?.[0];
  const got = createHash('sha256').update(bytes).digest('hex');
  if (!wanted || wanted !== got) throw new Error(`${archive} does not match SHA256SUMS`);
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, archive);
  fs.writeFileSync(file, bytes);
  // tar reads both kinds here: Linux and macOS get a tar.gz, and Windows' own tar.exe (bsdtar) opens the zip.
  // Git's GNU tar, which may come first on the PATH there, does not.
  const tar = system === 'windows' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const unpacked = spawnSync(tar, ['-xf', file, '-C', home], { stdio: 'inherit' });
  fs.rmSync(file, { force: true });
  if (unpacked.status !== 0 || !fs.existsSync(program)) throw new Error(`could not unpack ${archive}`);
}

(async () => {
  if (!system || !['arm64', 'x64'].includes(process.arch) || (system === 'windows' && process.arch !== 'x64')) {
    console.error(`manina: no build for ${process.platform}/${process.arch} (macOS and Linux on arm64 and x64, Windows on x64).`);
    process.exit(1);
  }
  const macos = oldMacos();
  if (macos) {
    console.error(`manina: Manina needs macOS ${MACOS_MIN} or later; this Mac has macOS ${macos}. Update macOS (System Settings → General → Software Update), then run manina again.`);
    process.exit(1);
  }
  if (!fs.existsSync(program)) await install();
  const result = spawnSync(program, process.argv.slice(2), { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
})().catch((error) => {
  console.error(`manina: ${error.message}`);
  process.exit(1);
});
