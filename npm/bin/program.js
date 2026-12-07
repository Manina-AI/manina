// The program for this computer and this package's version: where it is kept, and how it is fetched there, from
// the release of that version, checked against the release's SHA256SUMS. The manina command (manina.js) fetches it
// on its first run, and npm after installing the package (postinstall.js).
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

const supported = Boolean(system) && ['arm64', 'x64'].includes(process.arch) && (system !== 'windows' || process.arch === 'x64');
const unsupported = `no build for ${process.platform}/${process.arch} (macOS and Linux on arm64 and x64, Windows on x64)`;

async function get(file) {
  const res = await fetch(`${releases}/${file}`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${releases}/${file}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Fetch, check and unpack the program. It is unpacked into a folder of its own first and moved into place whole,
 * so a fetch that is cut short, or two at once, never leave half a program where the next run looks for it.
 */
async function install() {
  console.error(`manina: fetching ${archive} for ${version}…`);
  const [sums, bytes] = await Promise.all([get('SHA256SUMS'), get(archive)]);
  const wanted = sums.toString().split('\n').map((line) => line.trim().split(/\s+/)).find(([, file]) => file === archive)?.[0];
  const got = createHash('sha256').update(bytes).digest('hex');
  if (!wanted || wanted !== got) throw new Error(`${archive} does not match the release's SHA256SUMS`);
  fs.mkdirSync(home, { recursive: true });
  const temp = fs.mkdtempSync(path.join(home, '.fetching-'));
  try {
    const file = path.join(temp, archive);
    fs.writeFileSync(file, bytes);
    // tar reads both kinds here: Linux and macOS get a tar.gz, and Windows' own tar.exe (bsdtar) opens the zip.
    // Git's GNU tar, which may come first on the PATH there, does not.
    const tar = system === 'windows' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const unpacked = spawnSync(tar, ['-xf', file, '-C', temp], { stdio: 'inherit' });
    if (unpacked.status !== 0 || !fs.existsSync(path.join(temp, path.relative(home, program)))) throw new Error(`could not unpack ${archive}`);
    // What an older launcher left half unpacked is in the way.
    if (!fs.existsSync(program)) fs.rmSync(path.join(home, name), { recursive: true, force: true });
    try {
      fs.renameSync(path.join(temp, name), path.join(home, name));
    } catch (error) {
      if (!fs.existsSync(program)) throw error; // else another fetch put it there first
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { version, program, supported, unsupported, install };
