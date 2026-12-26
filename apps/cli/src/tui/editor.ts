// The box to type in, and the menu of commands under it. `/` at the start opens the menu: Up and Down move in it,
// Tab puts the name in, Enter runs it (a command with choices after its name opens them instead; a choice is put in,
// and a second Enter runs it), Esc or Ctrl+C closes it and keeps what is typed. After a command's name and a space,
// the menu offers what goes after it, asked of the server where that is where it is known.

import { Editor, fuzzyFilter, matchesKey, truncateToWidth, visibleWidth, type AutocompleteItem, type AutocompleteProvider, type AutocompleteSuggestions } from "@earendil-works/pi-tui"
import type { Connection } from "@manina/client"
import type { AuthState, DeviceList, IntentList, LiveRuns, ModelList } from "@manina/contracts"
import { bold, dim, rule } from "../theme.ts"

export interface Command {
  name: string
  args?: string
  description: string
  /** What may go after the name, for what is typed after it so far: the choices and the part they replace. */
  complete?: (typed: string) => Promise<{ items: AutocompleteItem[]; prefix: string } | null>
}

/** Choices that match the word being typed, best first. */
const matching = (items: AutocompleteItem[], word: string) => (word ? fuzzyFilter(items, word, (item) => item.value) : items)

/** The commands, and what each takes. What the server knows is asked once a few seconds, not on every key. */
export function commands(api: Pick<Connection, "get">): Command[] {
  const kept = new Map<string, { at: number; value: Promise<unknown> }>()
  const ask = <T>(path: string): Promise<T> => {
    const hit = kept.get(path)
    if (hit && Date.now() - hit.at < 5000) return hit.value as Promise<T>
    const value = api.get<T>(path)
    kept.set(path, { at: Date.now(), value })
    return value
  }
  /** Choices for the last word typed. */
  const last = (typed: string, items: AutocompleteItem[]) => {
    const word = typed.split(" ").at(-1) ?? ""
    const found = matching(items, word)
    return found.length ? { items: found, prefix: word } : null
  }
  const providers = async () => (await ask<AuthState>("/auth")).providers.map((p) => ({ value: p.id, label: p.id, description: p.name + (p.connected ? " · connected" : "") }))
  return [
    { name: "help", description: "the commands and the keys" },
    {
      name: "phone",
      args: "[android[:SERIAL]|iphone[:NAME]|auto]",
      description: "the phones, or which one the next task uses",
      complete: async (typed) => {
        if (typed.includes(" ")) return null
        const { devices } = await ask<DeviceList>("/devices").catch(() => ({ devices: [] }) as Pick<DeviceList, "devices">)
        const phones = devices
          .filter((d) => d.platform !== "simulator")
          .map((d) => {
            const value = d.platform === "android" ? `android:${d.id}` : d.id
            return { value, label: value, description: [d.name, d.state === "device" ? "" : d.state].filter(Boolean).join(" · ") || undefined }
          })
        return last(typed, [{ value: "auto", label: "auto", description: "the Android phone, else the paired iPhone" }, ...phones])
      },
    },
    { name: "connect", args: "[NAME]", description: "connect an iPhone to this computer, step by step" },
    { name: "diagnose", args: "[WHAT IS WRONG]", description: "ask Manina's model why the phone does not connect" },
    {
      name: "mode",
      args: "[ask|auto|always]",
      description: "how much a task does without asking",
      complete: async (typed) =>
        typed.includes(" ")
          ? null
          : last(typed, [
              { value: "ask", label: "ask", description: "asks when unsure, and before sending, confirming, deleting or paying" },
              { value: "auto", label: "auto", description: "the default (safety on): stops only to pay, order or delete" },
              { value: "always", label: "always", description: "safety off: does everything without asking, paying too" },
            ]),
    },
    {
      name: "model",
      args: "[actor|planner MODEL|list]",
      description: "which model looks at the screen or plans; the models",
      complete: async (typed) => {
        const [sub = "", ...more] = typed.split(" ")
        if (!more.length)
          return last(typed, [
            { value: "actor ", label: "actor", description: "the model that looks at the screen and acts" },
            { value: "planner ", label: "planner", description: "the model that plans" },
            { value: "list ", label: "list", description: "the models, or one provider's" },
          ])
        if (more.length > 1) return null
        if (sub === "list") return last(typed, await providers())
        if (sub !== "actor" && sub !== "planner") return null
        const [{ models }, auth] = await Promise.all([ask<ModelList>("/models"), ask<AuthState>("/auth")])
        // The Manina account first, when it is signed in: it acts and plans.
        const manina = auth.providers.some((p) => p.id === "manina" && p.connected) ? [{ value: "manina", label: "manina", description: "Manina, your account" }] : []
        const fit = models.filter((m) => (sub === "actor" ? m.vision : m.chat)).map((m) => ({ value: m.id, label: m.id, description: m.name }))
        return last(typed, [...manina, ...(sub === "planner" ? [{ value: "none", label: "none", description: "no planner: the actor works from the goal" }] : []), ...fit])
      },
    },
    { name: "auth", description: "what is connected" },
    { name: "login", args: "[PROVIDER]", description: "sign in to Manina, or connect a provider", complete: async (typed) => (typed.includes(" ") ? null : last(typed, await providers())) },
    { name: "intents", description: "the saved intents" },
    {
      name: "run",
      args: "NAME",
      description: "run a saved intent",
      complete: async (typed) => {
        const { intents } = await ask<IntentList>("/intents")
        const found = matching(intents.map((i) => ({ value: i.title, label: i.title, description: i.goal })), typed)
        return found.length ? { items: found, prefix: typed } : null
      },
    },
    { name: "schedule", description: "when the scheduled intents run next" },
    { name: "runs", description: "the tasks going on now" },
    {
      name: "follow",
      args: "ID",
      description: "follow another task",
      complete: async (typed) => last(typed, (await ask<LiveRuns>("/runs")).runs.map((r) => ({ value: r.id.slice(0, 8), label: r.id.slice(0, 8), description: r.goal }))),
    },
    { name: "history", description: "the last tasks" },
    { name: "feedback", args: "[ID] [WORDS]", description: "tell the developers about a task: shows what goes; /feedback send sends it" },
    { name: "stop", description: "stop the task followed here" },
    { name: "quit", description: "leave; a task goes on in the server" },
  ]
}

/** The menu's choices for what is before the cursor: a command's name, or what goes after it. */
export class Slash implements AutocompleteProvider {
  constructor(private list: Command[]) {}

  async getSuggestions(lines: string[], line: number, col: number): Promise<AutocompleteSuggestions | null> {
    const before = (lines[line] ?? "").slice(0, col)
    if (line !== 0 || !before.startsWith("/")) return null
    const space = before.indexOf(" ")
    if (space < 0) {
      const found = fuzzyFilter(this.list, before.slice(1), (command) => command.name)
      const items = found.map((c) => ({ value: c.name, label: c.name, description: c.args ? `${c.args} — ${c.description}` : c.description }))
      return items.length ? { items, prefix: before } : null
    }
    const command = this.list.find((c) => c.name === before.slice(1, space))
    return (await command?.complete?.(before.slice(space + 1)).catch(() => null)) ?? null
  }

  applyCompletion(lines: string[], line: number, col: number, item: AutocompleteItem, prefix: string) {
    const text = lines[line] ?? ""
    const start = col - prefix.length
    // A command's name is followed by a space, for what goes after it.
    const value = prefix.startsWith("/") && start === 0 && !prefix.includes(" ") ? `/${item.value} ` : item.value
    const next = [...lines]
    next[line] = text.slice(0, start) + value + text.slice(col)
    return { lines: next, cursorLine: line, cursorCol: start + value.length }
  }

  /** Tab offers nothing but commands: there are no files to complete here. */
  shouldTriggerFileCompletion(lines: string[], line: number, col: number) {
    return line === 0 && (lines[0] ?? "").slice(0, col).startsWith("/")
  }
}

/**
 * The editor, with the keys of the interface (what Ctrl+C and Esc do is the view's: see Keys), Ctrl+D on nothing
 * leaves. With the menu open, Esc and Ctrl+C only close it.
 */
export class Prompt extends Editor {
  onCtrlC?: () => void
  onCtrlD?: () => void
  onEscape?: () => void
  /** What the box expects, said in its top rule when it is not a goal or a message. */
  label = ""
  /** What typing does now, said dim in the box while it is empty. */
  placeholder = ""
  /** The commands with a menu of their own after the name: Enter on one in the menu opens it, and runs nothing yet. */
  opens = new Set<string>()

  constructor(...args: ConstructorParameters<typeof Editor>) {
    super(...args)
    // A model's whole name is shown in the menu (the date at its end tells one version from another), up to a column
    // half again as wide as the editor's own.
    const self = this as unknown as { createAutocompleteList(prefix: string, items: AutocompleteItem[]): { layout: object } }
    const made = self.createAutocompleteList.bind(this)
    self.createAutocompleteList = (prefix, items) => {
      const list = made(prefix, items)
      list.layout = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 48 }
      return list
    }
  }

  override handleInput(data: string): void {
    const menu = this.isShowingAutocomplete()
    if (matchesKey(data, "ctrl+c")) return menu ? super.handleInput("\x1b") : this.onCtrlC?.()
    if (matchesKey(data, "escape") && !menu) return this.onEscape?.()
    if (matchesKey(data, "ctrl+d") && !this.getText()) return this.onCtrlD?.()
    const before = this.getText()
    const picked = menu ? (this as unknown as { autocompleteList?: { getSelectedItem(): AutocompleteItem | null } }).autocompleteList?.getSelectedItem()?.value : undefined
    if (menu && matchesKey(data, "enter") && /^\/\S*$/.test(before) && picked && this.opens.has(picked)) {
      // A command with choices after its name: Enter puts the name in and offers them, as Tab does.
      super.handleInput("\t")
    } else if (menu && matchesKey(data, "enter") && /^\/\S+\s/.test(before)) {
      // A choice for what goes after a command's name is put in, and a second Enter runs the command; a choice that
      // leaves room for more (`/model actor `) offers what goes next.
      super.handleInput("\t")
    } else super.handleInput(data)
    // Once a command's name and a space are typed, what goes after it is offered without a key for it.
    const after = this.getText()
    if (after !== before && /^\/\S+\s/.test(after) && after.endsWith(" ") && !this.isShowingAutocomplete()) this.offer()
  }

  private offer() {
    ;(this as unknown as { tryTriggerAutocomplete(): void }).tryTriggerAutocomplete()
  }

  override render(width: number): string[] {
    const rows = super.render(width)
    if (this.getText() || !this.placeholder || rows.length < 2) return rows
    // The first row inside the rules holds the cursor and spaces: the words go after the cursor.
    const row = rows[1]!.replace(/ +$/, "")
    const room = width - visibleWidth(row) - 2
    if (room < 4) return rows
    const said = truncateToWidth(this.placeholder, room)
    rows[1] = row + " " + dim(said) + " ".repeat(Math.max(0, width - visibleWidth(row) - 1 - visibleWidth(said)))
    return rows
  }

  protected override renderTopBorder(width: number, hidden: number): string {
    const cells = visibleWidth(this.label)
    if (!cells || hidden > 0 || width < cells + 6) return super.renderTopBorder(width, hidden)
    return this.borderColor("── ") + this.label + this.borderColor(" " + "─".repeat(width - cells - 4))
  }
}

export const promptTheme = (borderColor = rule) => ({
  borderColor,
  selectList: {
    selectedPrefix: bold,
    selectedText: bold,
    description: dim,
    scrollInfo: dim,
    noMatch: dim,
  },
})
