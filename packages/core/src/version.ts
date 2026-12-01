import pkg from "../package.json" with { type: "json" }

/** The version every package in this repo is released as. */
export const VERSION: string = pkg.version
