// The program for this computer and this package's version: where it is kept, and how it is fetched there, from
// the release of that version, checked against the release's SHA256SUMS. The manina command (manina.js) fetches it
// on its first run, and npm after a global install of the package (postinstall.js).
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
const dir = path.join(home, name);
const program = path.join(dir, system === 'windows' ? 'manina.exe' : 'manina');
// Which version the program beside it is: a MANINA_INSTALL_DIR is the same folder for every version.
const mark = path.join(dir, '.manina-version');

const supported = Boolean(system) && ['arm64', 'x64'].includes(process.arch) && (system !== 'windows' || process.arch === 'x64');
const unsupported = `no build for ${process.platform}/${process.arch} (macOS and Linux on arm64 and x64, Windows on x64)`;

/** Whether this version's program is there. One unpacked by an earlier launcher has no mark: in its own version's folder that is enough. */
function installed() {
  if (!fs.existsSync(program)) return false;
  try {
    return fs.readFileSync(mark, 'utf8').trim() === version;
  } catch {
    return !process.env.MANINA_INSTALL_DIR;
  }
}

async function get(file) {
  const res = await fetch(`${releases}/${file}`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${releases}/${file}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Move each file of `from` to its place under `to`, one rename each, keeping whatever else is in `to`. */
function moveInto(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) moveInto(path.join(from, entry.name), path.join(to, entry.name));
    else fs.renameSync(path.join(from, entry.name), path.join(to, entry.name));
  }
}

/**
 * Fetch, check and unpack the program. It is unpacked into a folder of its own beside its place first. When its
 * place is free, that folder is moved there whole; when something is there (an older version in a
 * MANINA_INSTALL_DIR, what an older launcher left half unpacked), each file is put over its own, and nothing else
 * there is touched. Either way each file arrives whole, so two fetches at once both end with the whole program.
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
    const fresh = path.join(temp, name);
    if (unpacked.status !== 0 || !fs.existsSync(path.join(fresh, path.basename(program)))) throw new Error(`could not unpack ${archive}`);
    fs.writeFileSync(path.join(fresh, path.basename(mark)), version + '\n');
    let moved = false;
    if (!fs.existsSync(dir)) {
      try {
        fs.renameSync(fresh, dir);
        moved = true;
      } catch {} // another fetch got there first: its files are checked below
    }
    if (!moved && !installed()) {
      // The mark goes last: it says the files before it are this version's.
      const markNew = path.join(temp, 'mark');
      fs.renameSync(path.join(fresh, path.basename(mark)), markNew);
      moveInto(fresh, dir);
      fs.renameSync(markNew, mark);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  if (!installed()) throw new Error(`could not put ${archive} in ${home}`);
}

module.exports = { version, program, supported, unsupported, installed, install };
