import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

/**
 * Where a macOS helper program is: MANINA_NATIVE, else `native` beside the installed program, else this
 * checkout's .build/native (./native/build.sh puts them there).
 */
export function helperPath(name: string): string {
  const places = [
    process.env.MANINA_NATIVE,
    join(dirname(process.execPath), "native"),
    resolve(import.meta.dir, "../../../../.build/native"),
  ].filter((place): place is string => Boolean(place))
  for (const place of places) if (existsSync(join(place, name))) return join(place, name)
  throw new Error(`the ${name.split("/").pop()} helper is missing (looked in ${places.join(", ")}): build it with ./native/build.sh`)
}

export function hasHelper(name: string): boolean {
  try {
    helperPath(name)
    return true
  } catch {
    return false
  }
}
