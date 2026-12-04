/** Flags a command takes: true for a switch, "value" for one that takes a value. */
export type Spec = Record<string, true | "value">

export class UsageError extends Error {}

/** Split arguments into flags and the rest; flags may come before, between or after the rest. */
export function parse<S extends Spec>(args: string[], spec: S, usage: string) {
  const flags: Record<string, string | boolean> = {}
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === "--") {
      rest.push(...args.slice(i + 1))
      break
    }
    if (!arg.startsWith("--")) {
      rest.push(arg)
      continue
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined]
    const kind = spec[name]
    if (!Object.hasOwn(spec, name)) throw new UsageError(usage)
    if (kind === true) {
      if (inline !== undefined) throw new UsageError(usage)
      flags[name] = true
    } else {
      const value = inline ?? args[++i]
      if (value === undefined || (inline === undefined && value.startsWith("--"))) throw new UsageError(usage)
      // Given twice, it is not known which was meant: neither is taken.
      if (Object.hasOwn(flags, name)) throw new UsageError(`--${name} is given more than once: give it once`)
      flags[name] = value
    }
  }
  return {
    rest,
    flag: (name: keyof S & string) => flags[name] === true,
    value: (name: keyof S & string) => (typeof flags[name] === "string" ? (flags[name] as string) : undefined),
  }
}
