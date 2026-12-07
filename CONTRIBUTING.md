# Contributing

## Run it from source

With [Bun](https://bun.sh) 1.4 or later:

```sh
bun install
bun run dev version
bun run typecheck
bun test
```

`bun run dev` is the command line from source, and takes any of its commands. `export MANINA_CONFIG_DIR=$(mktemp -d)`
first keeps what you try in that shell away from your own saved credentials, history, paired phone and running
server. Environment keys still apply. Both `manina schedule install` and `manina schedule uninstall` change the
login service for your OS account across config directories, and stop the server it runs (once the tasks going on
in it have ended), whichever config directory that server belongs to.

If `manina schedule install` was run from a checkout made before the programs moved to `apps/`, the login service
still names `packages/cli/src/index.ts`: run `bun run dev schedule install` once more.

## The Mac helpers

An iPhone needs two helper programs, on macOS only: the AirPlay receiver (`native/airplay`, C) and Manina.app
(`native/macos`, Swift). `native/build.sh` builds both into `.build/native`; it needs Xcode Command Line Tools and
`brew install cmake pkg-config openssl libplist`. Their tests (`airplay.test.ts`, `video.test.ts`) run only when the
helpers are built, and the video decoding test also needs `ffmpeg` with libx264.

Starting the server with a paired phone nearby connects to that phone. Before trying anything that moves the pointer
or types, make sure it is your own phone and nothing else is driving it.

## Where things are

The README's [Development](README.md#development) section says what each directory holds, and [docs/](docs/README.md)
has the rest.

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
  pull request that touches `scripts/`, `native/`, `npm/`, `third-party-licenses/` or the release workflow is also
  built and started on Linux x64, and on an Apple Silicon Mac when it changes `native/` or `scripts/`. A tag builds
  every platform. Run `gh workflow run release --ref BRANCH` to check all platforms before tagging.
- Say what you ran and saw, and what you could not check: most of the iPhone path can only be checked on a phone.
- A line in `CHANGELOG.md` under Unreleased when people who use Manina would notice the change.

## Licence

When you submit a contribution for inclusion in the parts of Manina covered by the [Business Source License 1.1](LICENSE),
you license your contribution to Manina AI under the [Apache License 2.0](LICENSES/Apache-2.0.txt). This lets Manina AI
distribute Manina as a whole under BUSL while preserving the Apache licence and applicable notices for your contribution.

Contributions to separately licensed components follow their own licences. In particular, changes to the AirPlay
receiver in `native/airplay`, which links UxPlay, are under [GPL-3.0](native/airplay/LICENSE).
