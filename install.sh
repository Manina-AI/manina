#!/bin/sh
# Manina's installer, for macOS and Linux:
#
#   curl -fsSL https://raw.githubusercontent.com/Manina-AI/manina/main/install.sh | sh
#
# It fetches the newest release (MANINA_VERSION=X: release vX) for this computer from GitHub, checks it against the
# release's SHA256SUMS, tries it, and puts it in ~/.manina (MANINA_HOME), the way pi keeps its own:
#
#   bin/manina                    the command: runs the version current-version names
#   versions/VERSION/manina-OS-ARCH/
#                                 one folder per version, made whole in staging and moved in; never written again
#   current-version               the version in use, replaced in one rename (`manina update` changes it)
#   staging/                      versions being fetched
#   managed-install.json          says this is such an install, for `manina update`
#
# and links ~/.local/bin/manina to bin/manina. Run again, it updates or repairs the same install. The npm package's
# launcher keeps its programs in ~/.manina/versions/VERSION/manina-OS-ARCH too: a version's folder is the same
# program whichever made it, and neither writes into one that is there.
# MANINA_RELEASE_URL fetches from elsewhere instead (tests, the release workflow); {version} in it is MANINA_VERSION.
#
# Everything is in main, called on the last line: a download cut short runs nothing.

set -eu

say() { printf '%s\n' "$*"; }
fail() {
  printf 'manina: %s\n' "$*" >&2
  exit 1
}

# A file from the release, with curl or wget.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$2" "$1" || fail "could not download $1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1" || fail "could not download $1"
  else
    fail "curl or wget is needed to download Manina"
  fi
}

sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    fail "shasum or sha256sum is needed to check the download"
  fi
}

# What version a program says it is: `manina version` prints "manina VERSION".
version_of() {
  said=$("$1" version 2>/dev/null) || return 1
  printf '%s\n' "${said#manina }"
}

valid_version() {
  case "$1" in
    "" | *[!0-9A-Za-z.+-]* | [!0-9]*) return 1 ;;
  esac
  return 0
}

main() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "this installer is for macOS and Linux; on $(uname -s), install with npm (npm i -g manina) or from https://github.com/Manina-AI/manina/releases" ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) fail "there is no build of Manina for $(uname -m) (arm64 and x64 only)" ;;
  esac
  name="manina-$os-$arch"
  archive="$name.tar.gz"

  wanted_version=${MANINA_VERSION:-}
  wanted_version=${wanted_version#v}
  if [ -n "${MANINA_RELEASE_URL:-}" ]; then
    base=$(printf '%s' "$MANINA_RELEASE_URL" | sed "s/{version}/${wanted_version:-latest}/g")
  elif [ -n "$wanted_version" ]; then
    base="https://github.com/Manina-AI/manina/releases/download/v$wanted_version"
  else
    base="https://github.com/Manina-AI/manina/releases/latest/download"
  fi

  home=${MANINA_HOME:-$HOME/.manina}
  mkdir -p "$home/staging" "$home/versions" "$home/bin"
  stage=$(mktemp -d "$home/staging/install-XXXXXX")
  # The staging folder goes however this ends, and the exit status stays what it was.
  # shellcheck disable=SC2154 # status is set in the trap itself
  trap 'status=$?; rm -rf "$stage"; exit "$status"' EXIT
  trap 'exit 1' INT TERM

  say "Downloading ${archive}..."
  fetch "$base/SHA256SUMS" "$stage/SHA256SUMS"
  fetch "$base/$archive" "$stage/$archive"
  sum=$(awk -v file="$archive" '$2 == file { print $1 }' "$stage/SHA256SUMS")
  [ -n "$sum" ] || fail "the release's SHA256SUMS does not list $archive"
  [ "$(sha256 "$stage/$archive")" = "$sum" ] || fail "$archive does not match the release's SHA256SUMS: nothing was installed"

  mkdir "$stage/version"
  tar -xzf "$stage/$archive" -C "$stage/version" || fail "could not unpack $archive"
  rm -f "$stage/$archive"
  version=$(version_of "$stage/version/$name/manina") || fail "the downloaded program does not run on this computer"
  valid_version "$version" || fail "the downloaded program says it is \"$version\", which is not a version"
  if [ -n "$wanted_version" ] && [ "$version" != "$wanted_version" ]; then
    fail "the release v$wanted_version holds manina $version"
  fi

  # A version's folder is made once, whole, and only tried after that.
  target="$home/versions/$version"
  if [ -d "$target" ]; then
    [ "$(version_of "$target/$name/manina" || true)" = "$version" ] ||
      fail "$target is there, but its program does not run as $version: remove that folder and run the installer again"
  else
    mv "$stage/version" "$target"
    # Another install made it at the same moment: this one's went inside it, and goes.
    rm -rf "$target/version"
  fi

  printf '%s\n' "$version" >"$home/current-version.$$"
  mv -f "$home/current-version.$$" "$home/current-version"
  printf '{"kind":"manina-managed-install","schemaVersion":1,"layout":"versions-v1"}\n' >"$home/managed-install.json"
  write_launcher "$home/bin/manina" "$name"

  link="$HOME/.local/bin/manina"
  mkdir -p "$HOME/.local/bin"
  if [ -L "$link" ] && [ "$(readlink "$link")" = "$home/bin/manina" ]; then
    :
  elif [ -e "$link" ] || [ -L "$link" ]; then
    say "$link is already there and is not this install's: it was left as it is. This install's command is $home/bin/manina."
  else
    ln -s "$home/bin/manina" "$link"
  fi

  say "Installed manina $version in $home."
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *)
      case "${SHELL##*/}" in
        zsh) add="echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> \$HOME/.zshrc" ;;
        bash) add="echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> \$HOME/.bashrc" ;;
        fish) add="fish_add_path \$HOME/.local/bin" ;;
        *) add="export PATH=\"\$HOME/.local/bin:\$PATH\"   (in your shell's startup file)" ;;
      esac
      say "$HOME/.local/bin is not on your PATH. To add it, run this, then open a new terminal:"
      say "  $add"
      ;;
  esac
  say ""
  say "Next:"
  say "  manina iphone pair     pair your iPhone with this Mac"
  say "  manina skill install   let Claude Code and Codex use the phone"
  say "  manina login manina    sign in to the Manina account"
}

# The command: pi's launcher, with Manina's names. It finds the install through its own path (links followed),
# and runs the version current-version names.
write_launcher() {
  cat >"$1.$$" <<'LAUNCHER'
#!/bin/sh
# Manina's command, written by install.sh: it runs the version that current-version names (`manina update`
# changes it). Running the installer again repairs it.
case "$0" in
  */*) manina_launcher="$0" ;;
  *) manina_launcher=$(command -v "$0") || exit 127 ;;
esac
while [ -L "$manina_launcher" ]; do
  manina_link=$(readlink "$manina_launcher") || exit 1
  case "$manina_link" in
    /*) manina_launcher="$manina_link" ;;
    *) manina_launcher=${manina_launcher%/*}/$manina_link ;;
  esac
done
manina_bin_dir=${manina_launcher%/*}
manina_root=${manina_bin_dir%/*}
manina_current_file=$manina_root/current-version
manina_again="run the installer again: curl -fsSL https://raw.githubusercontent.com/Manina-AI/manina/main/install.sh | sh"
manina_version=
if [ ! -r "$manina_current_file" ] || ! { IFS= read -r manina_version || [ -n "$manina_version" ]; } <"$manina_current_file"; then
  printf 'manina: could not read %s: %s\n' "$manina_current_file" "$manina_again" >&2
  exit 1
fi
case "$manina_version" in
  "" | . | .. | *[!0-9A-Za-z.+-]* | [!0-9]*)
    printf 'manina: %s does not name a version: %s\n' "$manina_current_file" "$manina_again" >&2
    exit 1
    ;;
esac
manina_program=$manina_root/versions/$manina_version/@NAME@/manina
if [ ! -x "$manina_program" ]; then
  printf 'manina: %s is missing: %s\n' "$manina_program" "$manina_again" >&2
  exit 1
fi
MANINA_MANAGED_INSTALL_ROOT=$manina_root
export MANINA_MANAGED_INSTALL_ROOT
exec "$manina_program" "$@"
LAUNCHER
  sed "s/@NAME@/$2/" "$1.$$" >"$1.$$.new"
  rm -f "$1.$$"
  chmod 755 "$1.$$.new"
  mv -f "$1.$$.new" "$1"
}

main "$@"
