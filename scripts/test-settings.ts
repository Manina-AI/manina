// Loaded before every test file (bunfig.toml). A test file that sets MANINA_CONFIG_DIR and then deletes it in
// place of putting back what it found leaves every file after it on the real settings folder, where a command can
// stop the real server. After each test: the folder the run was started with is still set, and HOME is unchanged.
import { afterEach } from "bun:test"

const config = process.env.MANINA_CONFIG_DIR
const home = process.env.HOME

afterEach(() => {
  if (config !== undefined && !process.env.MANINA_CONFIG_DIR) {
    throw new Error(`a test left MANINA_CONFIG_DIR unset (the run started with ${config}): put back the value it found`)
  }
  if (process.env.HOME !== home) throw new Error(`a test left HOME as ${process.env.HOME} (the run started with ${home}): put back the value it found`)
})
