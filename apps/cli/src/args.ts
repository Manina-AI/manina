/** Flags a command takes: true for a switch, "value" for one that takes a value. */
export type Spec = Record<string, true | "value">

export class UsageError extends Error {}

/** Split arguments into flags and the rest; flags may come before, between or after the rest. */
export function parse<S extends Spec>(args: string[], spec: S, usage: string, unique = false) {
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
    // Accept both `--flag=value` and an unsplit shell variable (`P="--phone x"; manina tap 1 2 $P` in zsh).
    const split = /^([a-z0-9-]+)(?:=([\s\S]*)|\s+([\s\S]*))$/i.exec(arg.slice(2))
    const name = split ? split[1]! : arg.slice(2)
    const inline = split ? (split[2] ?? split[3]) : undefined
    const kind = spec[name]
    if (!Object.hasOwn(spec, name)) throw new UsageError(`unknown option --${name}${hint(name, Object.keys(spec))}\n${usage}`)
    if (unique && Object.hasOwn(flags, name)) throw new UsageError(`Give --${name} only once.\n${usage}`)
    if (kind === true) {
      if (inline !== undefined) throw new UsageError(`--${name} takes no value\n${usage}`)
      flags[name] = true
    } else {
      const value = inline ?? args[++i]
      if (value === undefined || (inline === undefined && value.startsWith("--"))) throw new UsageError(`--${name} needs a value\n${usage}`)
      // An empty value (`--phone=`, or a script's empty "$VAR") is not the option left out: the default would be
      // taken without a word.
      if (value === "") throw new UsageError(`--${name} was given an empty value\n${usage}`)
      flags[name] = value
    }
  }
  return {
    rest,
    flag: (name: keyof S & string) => flags[name] === true,
    value: (name: keyof S & string) => (typeof flags[name] === "string" ? (flags[name] as string) : undefined),
  }
}

/** Edits (a letter added, dropped, changed, or two swapped) between two words. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1)
    }
  }
  return d[a.length]![b.length]!
}

/** The one of `names` that `word` was most likely meant to be, when one is near enough. */
export function closest(word: string, names: string[]): string | undefined {
  const near = names.map((name) => ({ name, off: distance(word.toLowerCase(), name) })).filter((n) => n.off <= Math.min(2, Math.floor(n.name.length / 2)))
  return near.sort((a, b) => a.off - b.off)[0]?.name
}

/** ": did you mean X?" for a word near one of `names`; else nothing. */
export const hint = (word: string, names: string[], prefix = "") => {
  const name = closest(word, names)
  return name ? `: did you mean ${prefix}${name}?` : ""
}

/** What comes before any "--": after it everything is typed text, "--json" too. */
export function optionsOf(argv: string[]): string[] {
  const end = argv.indexOf("--")
  return end < 0 ? argv : argv.slice(0, end)
}
