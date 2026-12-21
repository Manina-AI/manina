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

/** The text of a file, trimmed; nothing when it cannot be read. */
function read(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return undefined;
  }
}

/**
 * Each run marks its own version's folder as used; the other versions in ~/.manina/versions that nothing ran for
 * KEEP_DAYS go (about 70 MB each, and `manina update` does not touch an npm install). By age, so two `npx manina@X`
 * pins used side by side keep each other. Kept also: the version install.sh named current (it shares the folder),
 * and the one Manina's server runs. Anything that goes wrong here is left for the next run.
 */
const KEEP_DAYS = 14;
function prune() {
  if (process.env.MANINA_INSTALL_DIR) return;
  try {
    const now = new Date();
    fs.utimesSync(home, now, now);
    const versions = path.dirname(home);
    const config = process.env.MANINA_CONFIG_DIR || path.join(system === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : system === 'windows' ? process.env.AppData || path.join(os.homedir(), 'AppData', 'Roaming') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'manina');
    let server;
    try {
      server = JSON.parse(read(path.join(config, 'server.json')) || '{}').version;
    } catch {}
    const keep = [version, read(path.join(versions, '..', 'current-version')), server];
    for (const entry of fs.readdirSync(versions)) {
      const dir = path.join(versions, entry);
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(entry) || keep.includes(entry)) continue;
      try {
        if (Date.now() - fs.statSync(dir).mtimeMs < KEEP_DAYS * 86_400_000) continue;
        // On Windows a program running cannot be removed: it goes first, and while it cannot, the folder stays whole.
        if (system === 'windows') fs.rmSync(path.join(dir, name, 'manina.exe'), { force: true });
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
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
    console.error(`manina: Manina needs macOS ${MACOS_MIN} or later; this Mac has macOS ${macos}. Update macOS (System Preferences → Software Update), then run manina again.`);
    process.exit(1);
  }
  if (!fs.existsSync(program)) await install();
  prune();
  const result = spawnSync(program, process.argv.slice(2), { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
})().catch((error) => {
  console.error(`manina: ${error.message}`);
  process.exit(1);
});
