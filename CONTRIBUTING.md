# Contributing

## Run it from source

With [Bun](https://bun.sh) 1.4 or later:

```sh
bun install
bun run dev <command>      # the command line, from source
bun run typecheck
bun test
```

`MANINA_CONFIG_DIR=$(mktemp -d)` keeps what you try away from your own credentials, history and running server.

## The Mac helpers

An iPhone needs two helper programs, on macOS only: the AirPlay receiver (`native/airplay`, C) and Manina.app
(`native/helper`, Swift). `native/build.sh` builds both into `.build/native`; it needs Xcode Command Line Tools and
`brew install cmake pkg-config openssl libplist`. Their tests (`airplay.test.ts`, `video.test.ts`) run only when the
helpers are built, and the video test also needs `ffmpeg`.

Starting the server with a paired phone nearby connects to that phone. Before trying anything that moves the pointer
or types, make sure it is your own phone and nothing else is driving it.

## Where things are

```
packages/core     the run loop, providers, phones (Android, iPhone), intents, schedules, history
packages/server   the HTTP API and event stream, the scheduler, the background service
packages/cli      the command line
native/helper     Swift: Bluetooth keyboard and pointer, video decoding, text recognition (macOS)
native/airplay    C: the AirPlay receiver, built from UxPlay (macOS)
```

Providers and models come from pi-ai (`packages/core/src/models.ts`): do not write a provider's endpoint here.

## A pull request

- One change per pull request, with a test for what it changes when the change can be tested without a phone.
- `bun run typecheck` and `bun test` pass. A pull request that touches `scripts/`, `native/`, `npm/` or the release
  workflow is also built and started on every platform by CI.
- Say what you ran and saw, and what you could not check: most of the iPhone path can only be checked on a phone.
- A line in `CHANGELOG.md` under Unreleased when people who use Manina would notice the change.

## Licence

Contributions are under the repository's [MIT licence](LICENSE). `native/airplay` links UxPlay and is under
[GPL-3.0](native/airplay/LICENSE); changes there are under that licence.
