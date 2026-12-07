// `manina update` as the program runs it, with this computer's own server client: only GitHub is made up. Run by
// update.test.ts with HOME, MANINA_CONFIG_DIR, ROOT (an install whose NEWER version is already there and whole),
// PROGRAM (its version in use) and NEWER (the newest release).
import { Output } from "../src/output.ts"
import { realDeps, update } from "../src/update.ts"

const code = await update(new Output(true), [], {
  ...realDeps(),
  env: { MANINA_MANAGED_INSTALL_ROOT: process.env.ROOT },
  compiled: true,
  program: process.env.PROGRAM!,
  latest: async () => process.env.NEWER!,
})
process.exit(code)
