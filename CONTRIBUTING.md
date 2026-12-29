# Contributing

## Run it from source

With [Bun](https://bun.sh) 1.4 or later:

```sh
bun install
bun run dev version            # run from source: bun run dev <command>
bun run web                    # open the page from source (built on the first request for a page file)
bun run demo                   # a new user's first run in the real interface, on a scripted server: nothing real behind it
bun run build                  # or build the programs into dist/VERSION/
bun run test && bun run typecheck  # check everything (`bun test` runs the same tests one file at a time)
```

`bun run dev` is the command line from source, and takes any of its commands. `export MANINA_CONFIG_DIR=$(mktemp -d)`
first keeps what you try in that shell away from your own saved credentials, history, paired phone and running
server. Environment keys still apply. Both `manina schedule install` and `manina schedule uninstall` change the
login service for your OS account across config directories.

If `manina schedule install` was run from a checkout made before the programs moved to `apps/`, the login service
still names `packages/cli/src/index.ts`: run `bun run dev schedule install` once more.

## The Mac helpers

The [USB document reader](docs/native-programs.md#usb-document-reader) ships with the Mac archives.
It needs the system MobileDevice framework at build time. To control an iPhone, Manina needs two other helpers on a Mac,
the AirPlay receiver (`native/airplay`, C) and Manina.app
(`native/macos`, Swift). `native/build.sh` builds all three into `.build/native`; it needs Xcode Command Line Tools and
`brew install cmake pkg-config openssl libplist`. Their tests (`airplay.test.ts`, `video.test.ts`) run only when the
helpers are built, and the video decoding test also needs `ffmpeg` with libx264. On a Mac, `bun run build` builds
them too, so it needs the same, and packages the receiver only when the OpenSSL linked into it is 3.0 or later
(Homebrew's is). For the other Mac's architecture, build its OpenSSL and libplist from source first:
`native/deps.sh x86_64 .build/deps-x86_64`, then `ARCH=x86_64 DEPS=.build/deps-x86_64 native/build.sh` (into
`.build/native-x86_64`), or `MANINA_MAC_DEPS=.build/deps-x86_64 bun scripts/build.ts darwin-x64`; this is how the
release builds the Intel Mac's archive on Apple Silicon. The helpers are built for this Mac's macOS unless
`MACOSX_DEPLOYMENT_TARGET` says another: the release sets `13.0`, the oldest macOS Manina runs on (Bun's runtime
needs 13), and builds OpenSSL and libplist for it with `native/deps.sh` for both Macs, as Homebrew's are built for the
Mac they were installed on.

Starting the server with a paired phone nearby connects to that phone. Before trying anything that moves the pointer
or types, make sure it is your own phone and nothing else is driving it.

## Where things are

```
apps/cli             the command line, and the interface it opens with no command (`src/tui`, on pi-tui)
apps/server          the HTTP API and event stream, the scheduler, the background service
packages/core        the run loop, providers, phones (Android, iPhone), intents, schedules, history
packages/contracts   what the server and its clients say to each other: the requests' schemas and the answers' types
apps/web             the page `manina web` opens (React): a view of the same session the terminal interface draws; the server sends it, and the compiled program carries it
packages/client      what every client shares: the connection (nothing but fetch), how answers are read, the session an interface is a view of
native/macos         Swift: a Mac's Bluetooth keyboard and pointer, video decoding, text recognition
native/airplay       C: the AirPlay receiver, built from UxPlay (built for macOS)
skills/phone         the skill `manina skill install` puts where a coding agent reads skills
skills/              also the Claude Code plugin (`.claude-plugin/plugin.json`, README.md); docs/claude-plugin.md
server.json          the MCP Registry's description of `manina mcp` (also glama.json, smithery.yaml); docs/mcp.md
docs                 using Manina in detail (cli.md, data.md), and for whoever changes it: the layout for phones and
                     computers, the plan, the native programs
```

Which providers are offered is decided in `packages/core/src/models.ts`. A chat provider's models and endpoint come
from pi-ai's factory for it: do not write them here. `manina run` is built for the Manina account: providers of
your own are kept for development, and no new ones are added (issue #81).

## Phones and computers

[docs/](docs/README.md) holds what to read before changing how phones are driven: how the code is laid out for
Android and iPhone from each computer, the plan for the routes not done yet, what the native programs speak, and
the outside work it rests on. In short: a phone is one `Device`; Android (`device/android.ts`) is the same code on
every computer; an iPhone (`device/iphone/`) is too, except for what `host.ts` names; and nothing else asks
`process.platform` about phones.

## A pull request

- One change per pull request, with a test for what it changes when the change can be tested without a phone.
- `bun run typecheck` and `bun test` pass: CI runs them on every pull request, and not again when it is merged. A
  pull request that touches `scripts/`, `native/`, `npm/bin/`, `install.sh`, `third-party-licenses/` or the release workflow
  is also built and started on what it changes: an Apple Silicon Mac for `native/macos/`, Windows for `native/windows/`,
  both and Linux x64 for the rest of `native/` and `scripts/`, Linux x64 for anything else. A tag builds every
  platform. Run `gh workflow run release --ref BRANCH` to check all platforms before tagging.
- Say what you ran and saw, and what you could not check: most of the iPhone path can only be checked on a phone.
- A line in `CHANGELOG.md` under Unreleased when people who use Manina would notice the change.

## Releasing

1. Add a `## X.Y.Z` section to [CHANGELOG.md](CHANGELOG.md).
2. Set the version in every `package.json`, in `skills/.claude-plugin/plugin.json`, in `server.json` (both of its
   `version` fields) and in `integrations/hermes/` (`plugin.json`, and `manina@` in `mcp.json` and both READMEs; a test
   checks they all match), and merge.
3. Push the tag `vX.Y.Z`. The Mac archives' `native/SOURCE.receiver` names `native/airplay/` at that tag as the
   receiver's source.

[The release workflow](.github/workflows/release.yml) then:

- builds each platform on its own runner, the Intel Mac's on the Apple Silicon one after it (the two Mac archives carry the helpers in `native/`, with the receiver's
  licence, `SOURCE.receiver`, its source in `receiver-source/` and the notices of what is built into it), and runs
  the program it built there;
- publishes the archives and `SHA256SUMS` as a GitHub release, with the receiver's source
  (`manina-receiver-source-X.Y.Z.tar.gz`: `native/airplay/` at the tag and the UxPlay archive it builds) and, on the release's
  page, where that source is and which libplist and OpenSSL each Mac archive links;
- attests the archives' build provenance (`actions/attest-build-provenance`);
- publishes the npm package with that `SHA256SUMS` inside: a launcher that fetches its version's archive from the
  release and checks it against the `SHA256SUMS` it carries, so an archive replaced on the release is refused.
- once npm has that version, publishes `server.json` at it to the MCP Registry as `io.github.Manina-AI/manina`
  ([registry.yml](.github/workflows/registry.yml), signed in with this repository's GitHub OIDC token; run it by
  hand with `gh workflow run registry` to publish npm's latest version again).

[`install.sh`](install.sh) is read from `main` by everyone who installs with it (https://manina.ai/install.sh serves
that file), and fetches the newest release (or
the one asked for): it has to keep installing every release from 0.2.1 on.

CI and the release preflight check tracked source files and documentation for leftover merge markers
(`sh scripts/check-merge-markers.sh`). CI runs typecheck and tests on pull requests. Merging to `main` does not run them
again. Which platforms a pull request also builds is said under "A pull request" above; pull requests publish nothing.

`gh workflow run release --ref BRANCH` tests every platform without publishing. Selecting a version tag for a
manual run follows the same publishing rules as a tag push. `bun run build [TARGET...]` builds the archives here.
A published build gets the PostHog project key for usage stats from the repository variable `MANINA_TELEMETRY_KEY`
(PostHog project "Manina CLI"). See `apps/cli/src/telemetry.ts`, and `packages/core/src/stats.ts` for what may be sent.

## Licence

When you submit a contribution for inclusion in the parts of Manina covered by the [Business Source License 1.1](LICENSE),
you license your contribution to Manina AI under the [Apache License 2.0](LICENSES/Apache-2.0.txt). This lets Manina AI
distribute Manina as a whole under BUSL while preserving the Apache licence and applicable notices for your contribution.

Contributions to separately licensed components follow their own licences. In particular, changes to the AirPlay
receiver in `native/airplay`, which links UxPlay, are under [GPL-3.0](native/airplay/LICENSE).
