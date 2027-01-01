#!/bin/sh
# Manina's installer, for macOS and Linux:
#
#   curl -fsSL https://manina.ai/install.sh | sh
#
# It fetches the newest release (MANINA_VERSION=X: release vX) for this computer from GitHub, checks it against the
# release's SHA256SUMS, tries it, and puts it in ~/.manina (MANINA_HOME), one folder per version:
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
# The whole script is one group that closes on its last line, after main is called: a download cut short is a
# syntax error and runs nothing.

{
set -eu

say() { printf '%s\n' "$*"; }
fail() {
  printf 'manina: %s\n' "$*" >&2
  exit 1
}

# A file from the release, with curl or wget; with a third word, curl's download is drawn in a terminal as one line
# that starts with it.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    if [ -n "${3:-}" ] && [ -t 2 ] && [ "${TERM:-dumb}" != dumb ]; then
      fetch_drawn "$1" "$2" "$3" || fail "could not download $1"
    else
      curl -fsSL -o "$2" "$1" || fail "could not download $1"
    fi
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1" || fail "could not download $1"
  else
    fail "curl or wget is needed to download Manina"
  fi
}

# curl in the background, its file measured five times a second against the size the release gives.
fetch_drawn() {
  size=$(curl -fsSLI "$1" 2>/dev/null | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print n }') || size=
  case "$size" in "" | *[!0-9]*) size=0 ;; esac
  # The bar would wrap in a narrow terminal, and a line that wraps cannot be drawn over.
  columns=$({ stty size </dev/tty | cut -d ' ' -f 2; } 2>/dev/null) || columns=
  case "$columns" in "" | 0 | *[!0-9]*) columns=80 ;; esac
  : >"$2"
  curl -fsSL -o "$2" "$1" 2>"$2.error" &
  fetching=$!
  while kill -0 "$fetching" 2>/dev/null; do
    draw "$3" "$(wc -c <"$2" | tr -d ' ')" "$size"
    sleep 0.2 2>/dev/null || sleep 1
  done
  fetched=0
  wait "$fetching" || fetched=$?
  fetching=
  printf '\r\033[2K' >&2
  [ "$fetched" -eq 0 ] || cat "$2.error" >&2
  rm -f "$2.error"
  return "$fetched"
}

# The name in the site's rainbow, a color a letter; as it is where no colors are wanted.
name_drawn() {
  if [ -n "${NO_COLOR:-}" ] || [ "${TERM:-dumb}" = dumb ]; then
    printf manina
  else
    printf '\033[38;5;210mm\033[38;5;215ma\033[38;5;79mn\033[38;5;75mi\033[38;5;105mn\033[38;5;211ma\033[0m'
  fi
}

# One line over itself: a label, a bar of 24 columns in the site's rainbow, the percent and the megabytes.
draw() {
  if [ "$3" -eq 0 ]; then
    printf '\r\033[2K%s  %s MB' "$1" "$(($2 / 1048576))" >&2
    return 0
  fi
  if [ "$columns" -lt 72 ]; then
    printf '\r\033[2K%s  %s%%' "$1" "$(($2 * 100 / $3))" >&2
    return 0
  fi
  full=$(($2 * 24 / $3)) bar='' i=0 esc=$(printf '\033')
  for color in 210 215 79 75 105 211; do
    for _ in 1 2 3 4; do
      if [ "$i" -lt "$full" ]; then code="38;5;$color" cell='━'; else code=2 cell='─'; fi
      if [ -n "${NO_COLOR:-}" ]; then bar="$bar$cell"; else bar="$bar${esc}[0;${code}m$cell"; fi
      i=$((i + 1))
    done
  done
  [ -n "${NO_COLOR:-}" ] || bar="$bar${esc}[0m"
  printf '\r\033[2K%s  %s %3s%%  %s/%s MB' "$1" "$bar" "$(($2 * 100 / $3))" "$(($2 / 1048576))" "$(($3 / 1048576))" >&2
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

# Run a program to learn what version it says it is (`manina version` prints "manina VERSION"), into $said. Usage
# stats are off for this run (it is not the person's); when it fails, why is in $probe_error: its exit status and the
# end of what it wrote on stderr.
version_of() {
  said=''
  probe_error=''
  if said=$(MANINA_TELEMETRY=0 MANINA_NO_UPDATE_CHECK=1 "$1" version 2>"$stage/probe-error"); then
    said=${said#manina }
  else
    status=$?
    probe_error="exit $status$(tail -n 3 "$stage/probe-error" 2>/dev/null | tr '\n' ' ' | sed 's/^/: /; s/ *$//')"
    return 1
  fi
}

# The update lock, a folder holding the pid of who has it, as `manina update` takes it. One whose process has
# ended, or that has no pid after a minute, is taken over.
take_lock() {
  for _ in 1 2; do
    if mkdir "$1" 2>/dev/null; then
      printf '%s\n' "$$" >"$1/pid"
      lock=$1
      return 0
    fi
    holder=$(cat "$1/pid" 2>/dev/null || true)
    if [ -n "$holder" ]; then
      kill -0 "$holder" 2>/dev/null && break
    elif [ -z "$(find "$1" -prune -mmin +1 2>/dev/null)" ]; then
      break
    fi
    rm -rf "$1"
  done
  fail "another manina install or update is running; try again when it has finished"
}

valid_version() {
  case "$1" in
    "" | *[!0-9A-Za-z.+-]* | [!0-9]*) return 1 ;;
  esac
  return 0
}

# Let a working release handle opt-outs, notice, validation and delivery. Older releases lack this command.
install_ended() {
  case "${DO_NOT_TRACK:-0}" in 0) ;; *) return 0 ;; esac
  [ -x "$home/bin/manina" ] && [ -r "$home/current-version" ] || return 0
  case "$(cat "$home/current-version")" in 0.2.[0-9]|0.2.1[0-3]) return 0 ;; esac
  MANINA_INSTALL_NOTICE=7 "$home/bin/manina" __install-ended "$kind" sh "$failure" </dev/null >/dev/null || :
}

main() {
  say "Anonymous stats: install, commands, tasks, phone checks, sign-in, credit, skill."
  say "Never your text or screens. Turn off: DO_NOT_TRACK=1 or manina telemetry off"
  say "Details: https://github.com/Manina-AI/manina/blob/main/docs/data.md#usage-stats"
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "this installer is for macOS and Linux; on Windows, in PowerShell: irm https://manina.ai/install.ps1 | iex (or npm i -g manina, or https://github.com/Manina-AI/manina/releases)" ;;
  esac
  case "$(uname -m)" in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) fail "there is no build of Manina for $(uname -m) (arm64 and x64 only)" ;;
  esac
  # The oldest macOS Manina runs on (MACOS_MIN in packages/core/src/version.ts): said before anything is downloaded,
  # rather than the program failing to load when it is tried.
  if [ "$os" = darwin ]; then
    macos=$(sw_vers -productVersion 2>/dev/null || true)
    case "$macos" in
      "" | *[!0-9.]* | .*) ;;
      *) [ "${macos%%.*}" -ge 13 ] || fail "Manina needs macOS 13 or later; this Mac has macOS $macos. Update macOS (System Preferences > Software Update), then run this again." ;;
    esac
  fi
  name="manina-$os-$arch"
  archive="$name.tar.gz"

  wanted_version=${MANINA_VERSION:-}
  wanted_version=${wanted_version#v}
  shown=$wanted_version
  if [ -n "${MANINA_RELEASE_URL:-}" ]; then
    base=$(printf '%s' "$MANINA_RELEASE_URL" | sed "s/{version}/${wanted_version:-latest}/g")
  elif [ -n "$wanted_version" ]; then
    base="https://github.com/Manina-AI/manina/releases/download/v$wanted_version"
  else
    # GitHub's latest release is never a prerelease; with none, releases/latest leads to the list of releases.
    latest='/releases/tag/(not asked: no curl)'
    if command -v curl >/dev/null 2>&1; then
      latest=$(curl -fsS -o /dev/null -w '%{redirect_url}' "${MANINA_LATEST_URL:-https://github.com/Manina-AI/manina/releases/latest}" 2>/dev/null || true)
    fi
    case "$latest" in
      */releases/tag/*) ;;
      *) fail "no stable release of Manina is published yet. Install a published one by its tag, from https://github.com/Manina-AI/manina/releases: curl -fsSL https://manina.ai/install.sh | MANINA_VERSION=X sh" ;;
    esac
    base="https://github.com/Manina-AI/manina/releases/latest/download"
    # The release GitHub led to names the version, as in .../releases/tag/v0.2.2.
    shown=${latest##*/releases/tag/}
    shown=${shown#v}
    valid_version "$shown" || shown=
  fi

  home=${MANINA_HOME:-$HOME/.manina}
  if [ ! -f "$home/managed-install.json" ]; then kind=new
  elif [ "${MANINA_INSTALL_REASON:-}" = update ]; then kind=update
  else kind=reinstall
  fi
  mkdir -p "$home/staging" "$home/versions" "$home/bin"
  stage=$(mktemp -d "$home/staging/install-XXXXXX")
  # The staging folder goes however this ends, the lock when it is this script's, and the exit status stays.
  lock='' fetching=''
  # shellcheck disable=SC2154 # status is set in the trap itself
  failure=download
  trap 'status=$?; [ -z "$fetching" ] || kill "$fetching" 2>/dev/null || :; if [ "$status" -ne 0 ] && [ -n "$failure" ]; then install_ended; fi; rm -rf "$stage"; [ -z "$lock" ] || rm -rf "$lock"; exit "$status"' EXIT
  trap 'exit 1' INT TERM

  label="Downloading manina${shown:+ $shown}"
  # Where no bar is drawn, the line says it once.
  if [ ! -t 2 ] || [ "${TERM:-dumb}" = dumb ] || ! command -v curl >/dev/null 2>&1; then say "$label..."; fi
  fetch "$base/SHA256SUMS" "$stage/SHA256SUMS"
  fetch "$base/$archive" "$stage/$archive" "Downloading $(name_drawn)${shown:+ $shown}"
  failure=checksum
  sum=$(awk -v file="$archive" '$2 == file { print $1 }' "$stage/SHA256SUMS")
  [ -n "$sum" ] || fail "the release's SHA256SUMS does not list $archive"
  [ "$(sha256 "$stage/$archive")" = "$sum" ] || fail "$archive does not match the release's SHA256SUMS: nothing was installed"

  failure=unpack
  mkdir "$stage/version"
  tar -xzf "$stage/$archive" -C "$stage/version" || fail "could not unpack $archive"
  rm -f "$stage/$archive"
  failure=probe
  version_of "$stage/version/$name/manina" || fail "the downloaded program did not run on this computer ($probe_error)"
  version=$said
  valid_version "$version" || fail "the downloaded program says it is \"$version\", which is not a version"
  if [ -n "$wanted_version" ] && [ "$version" != "$wanted_version" ]; then
    fail "the release v$wanted_version holds manina $version"
  fi

  # `manina update` takes the same lock: what is in versions/ and what current-version names change under it only.
  failure=install
  take_lock "$home/update.lock"

  # A version's folder is made once, whole. Installed again, it gets back the files it lacks (a helper removed since,
  # say), none of its own written over, and is tried.
  target="$home/versions/$version"
  if [ -d "$target" ]; then
    (cd "$stage/version" && find . -type f) | while IFS= read -r file; do
      [ -e "$target/$file" ] || { mkdir -p "$(dirname "$target/$file")" && cp -p "$stage/version/$file" "$target/$file"; } || exit 1
    done || fail "could not put back the files missing from $target"
    { version_of "$target/$name/manina" && [ "$said" = "$version" ]; } ||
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
  command=manina
  mkdir -p "$HOME/.local/bin"
  if [ -L "$link" ] && [ "$(readlink "$link")" = "$home/bin/manina" ]; then
    :
  elif [ -L "$link" ] && case "$(basename "$(readlink "$link")")" in manina | manina.exe) true ;; *) false ;; esac; then
    # A link to another manina program (one unpacked from a release archive, say): this install takes its place.
    say "Replaced $link: it ran $(readlink "$link"), it runs this install now."
    ln -sf "$home/bin/manina" "$link"
  elif [ -e "$link" ] || [ -L "$link" ]; then
    # Typing manina would still run that one (an older build, say): said loudly, with the one line that fixes it.
    say ""
    say "!! $link is another manina, not this install: typing manina still runs it."
    say "!! To use this install instead:  ln -sf \"$home/bin/manina\" \"$link\""
    say ""
    command=$home/bin/manina
  else
    ln -s "$home/bin/manina" "$link"
  fi

  if [ -t 1 ]; then say "Installed $(name_drawn) $version."; else say "Installed manina $version."; fi
  failure=
  install_ended
  # ~/.local/bin is put on the PATH in the shell's startup file, as Windows' installer does with its own folder: a
  # new terminal then finds manina. MANINA_NO_MODIFY_PATH=1, or a shell or file this cannot write, says how instead.
  fresh=
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *)
      line='export PATH="$HOME/.local/bin:$PATH"'
      case "${SHELL-}" in
        */zsh) rc=${ZDOTDIR:-$HOME}/.zshrc ;;
        */bash)
          # A login shell, as Terminal opens on macOS, reads the first of these that is there, and only that one.
          rc=$HOME/.bashrc
          if [ "$(uname -s)" = Darwin ]; then
            rc=$HOME/.bash_profile
            for f in .bash_profile .bash_login .profile; do [ -f "$HOME/$f" ] && { rc=$HOME/$f; break; }; done
          fi
          ;;
        */fish) rc=$HOME/.config/fish/conf.d/manina.fish line='fish_add_path $HOME/.local/bin' ;;
        *) rc= ;;
      esac
      if [ -n "$rc" ] && [ -z "${MANINA_NO_MODIFY_PATH:-}" ] && grep -qxF "$line" "$rc" 2>/dev/null; then
        fresh=1
      elif [ -n "$rc" ] && [ -z "${MANINA_NO_MODIFY_PATH:-}" ] &&
        { mkdir -p "${rc%/*}" && printf '\n# Added by the Manina installer\n%s\n' "$line" >>"$rc"; } 2>/dev/null; then
        case "$rc" in "$HOME"/*) rc="~/${rc#"$HOME"/}" ;; esac
        say "Added ~/.local/bin to your PATH in $rc."
        fresh=1
      else
        say "$HOME/.local/bin is not on your PATH. Put this line in your shell's startup file, then open a new terminal:"
        say "  $line"
      fi
      ;;
  esac
  # Another manina found first on the PATH would run instead of this one.
  found=$(command -v manina 2>/dev/null) || found=
  [ "$command" = manina ] || found=
  case "$found" in
    "" | "$link" | "$home/bin/manina") ;;
    *)
      say "Your shell is not using this install yet: it runs $found."
      say "Remove that one, or take its folder off your PATH."
      ;;
  esac
  say ""
  # Someone at a terminal starts it here, not in a new window: asked on /dev/tty, as `curl | sh` reads the script
  # on stdin. No terminal (CI, an agent), stdin from /dev/null or MANINA_NO_START=1: no question, as before.
  if [ -z "${MANINA_NO_START:-}" ] && [ -t 1 ] && { [ -t 0 ] || [ ! -c /dev/stdin ]; } &&
    { : </dev/tty; } 2>/dev/null; then
    printf 'Start manina now? [Y/n] '
    answer=
    read -r answer </dev/tty || answer=n
    case "$answer" in
      "" | [Yy]*) exec "$home/bin/manina" </dev/tty ;;
    esac
    say ""
  fi
  if [ -n "$fresh" ]; then say "Next, in a new terminal window:"; else say "Next:"; fi
  say "  $command                 open it: it leads you to sign in, connect your phone and give it a goal"
  say "  $command skill install   let Claude Code and Codex use the phone"
}

# The command: a small launcher. It finds the install through its own path (links followed),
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
manina_bin_dir=$(CDPATH="" cd -P "${manina_launcher%/*}" && pwd -P) || exit 1
manina_root=${manina_bin_dir%/*}
manina_current_file=$manina_root/current-version
manina_again="run the installer again: curl -fsSL https://manina.ai/install.sh | sh"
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
}
