import pkg from "../package.json" with { type: "json" }

/** The version every package in this repo is released as. */
export const VERSION: string = pkg.version

/**
 * The oldest macOS Manina runs on. Bun's runtime, and with it the program, is built for macOS 13.0, and the release
 * builds the helpers for the same (MACOSX_DEPLOYMENT_TARGET in .github/workflows/release.yml). install.sh and
 * npm/bin/manina.js check it too, before they download anything.
 */
export const MACOS_MIN = 13
