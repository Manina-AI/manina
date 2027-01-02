import { coded, DEFAULT_MODE, MODES, readConfig, stopResident, VERSION, writeConfig, type Mode, type Way } from "@manina/core"
import { ran } from "./ran.ts"
import type { Connection } from "@manina/client"
import { BACKGROUND, connect, remoteEndpoint, running, serve, stopServer, webAddress, type ServerInfo } from "@manina/server"
import { hint, parse, UsageError, optionsOf } from "./args.ts"
import { auth, Cancelled } from "./auth.ts"
import { model } from "./model.ts"
import { doctor } from "./doctor.ts"
import { feedback } from "./feedback.ts"
import { android } from "./android.ts"
import { iphone } from "./iphone.ts"
import { outputFor, type Output } from "./output.ts"
import { phone, PHONE_COMMANDS } from "./phone.ts"
import { push } from "./push.ts"
import { receive } from "./receive.ts"
import { remoteCommand } from "./remote.ts"
import { relayCommand } from "./relay.ts"
import { skillCommand } from "./skill.ts"
import { skydive } from "./skydive.ts"
import { liveCommand } from "./live.ts"
import { autoUpdate, serverUpdate, update } from "./update.ts"
import { devices, find, history, intents, runCommand, runs, schedule, sendCommand, askCommand, stopCommand } from "./tasks.ts"
import { hasPage, openPage, openSkydivePage } from "./web.ts"
import { restart } from "./restart.ts"
import { foldUsage } from "./fold.ts"
import { commonHelp, startHere } from "./start.ts"
import { named } from "./theme.ts"
import { internal, offBecause, setInternal, setOff } from "./telemetry.ts"

export const USAGE = `manina: let Manina AI use your phone from the terminal.

  For coding agents (Claude Code, Codex, ...):
    1. Run \`manina doctor\`. If the account is not signed in, STOP. Ask the person to run \`manina login\`
       (eligible new accounts get $0.10 signup credit). End your turn without touching the phone.
       If credit is insufficient, stop and show the billing instructions. Check the balance with \`manina auth\`,
       inspect the current phone screen and retry only the remaining steps.
    2. Plan the route yourself. Your first action should be \`manina run "GOAL" --steps - --json\`, with one step
       per line on stdin. Manina's model finds and opens apps too. Start with e.g. \`Open Notes\`, even when
       the icon is out of sight. Focus a field before a separate \`type "TEXT"\` line. Put the end state in GOAL.
    3. Read the end in run's answer: it ends with the screen's text. Apps can resume on a subpage. If stuck, write
       new steps from that screen, or tap one thing with \`manina find "the blue Continue button" --tap\` (its answer
       ends with the screen's text too). Check for partial input before retrying.
    Use the picture to check the result. Never turn its pixels into taps. If the model is unavailable,
    stop and tell the person. \`manina skill install\` installs the full guide.

  (no command)                     in a terminal: the interface to stay in; type a goal, follow the task, change it
  web [--no-open]                  the same in a browser, with the phone's screen beside the task: starts Manina when it is
                                   not running and opens the page (--no-open only prints its address)

  login [--email]                  sign in to Manina in your browser (--email opens the email form)
  login PROVIDER | --other         connect a model provider of your own: ChatGPT's Codex (the browser) or an API key
  logout [PROVIDER]                disconnect one
  auth                             what is connected on this computer
  model                            which model looks at the screen and acts (the actor) and which one plans (the planner);
                                   in a terminal, choose each from Manina and the providers you connected
  model actor | planner [MODEL]    choose one of the two, or set it by name: manina, PROVIDER/MODEL (planner: none too)
  model list [PROVIDER]            the models to choose from, or those of one provider
  devices                          phones this computer reaches (Android phones and emulators over adb; the iPhones paired
                                   with this Mac or PC; booted iOS Simulators on a Mac)
  iphone pair | status | forget    an iPhone, from a Mac or a Windows PC: it mirrors its screen here, and this computer is its
                                   keyboard and pointer (over its own Bluetooth)
  iphone rename OLD NEW            call an iPhone by another name (--phone iphone:NEW); it keeps its pairing and receiver
                                   (iphone pair NAME: another iPhone beside the first, then --phone iphone:NAME)
  iphone confirm-zoom [NAME]       resume input after checking 1.0× on the iPhone itself
  iphone pointer [NAME] [measure]  how far the pointer travels on each iPhone: measured by Manina (docs: phones.md)
  iphone shot FILE                 the mirrored screen now
  iphone record OUT.mp4 [--capture]  record the screen to an mp4: iOS's own Screen Recording copied from Photos (a Mac, --usb UDID),
                                   or --capture: the mirrored picture at 5 fps (needs ffmpeg). Never one in place of the other.
  iphone input [--phone P] COMMAND  one raw keyboard or pointer command (click, move DX DY, key cmd+space, type TEXT, ...)
  iphone touch FINGER X Y | FINGER up ...   two fingers (1, 2) moved on their own, places 0..1 of the picture
  android [status] [--phone P]     an Android phone over adb: whether it takes input from here, video stream or screenshots
  android setup                    adb not installed: download Google's platform-tools (adb) for Manina, then the phone's steps
  android pair HOST:PORT CODE      Wi-Fi (Android 11+): pair with the code from Wireless debugging; then android connect HOST:PORT
  android connect | disconnect     connect HOST:PORT over Wi-Fi, or disconnect [HOST:PORT]
  run "GOAL" [flags]               do a task on the phone; the planner writes the steps unless you give them. It can
                                   take minutes: give the shell call 10 minutes, or run it in the background (cut off,
                                   it goes on: manina runs, then manina history show latest)
      --steps FILE|-                 your own steps, one action per line (- reads stdin)
                                     focus a field first, then a line like type "hello", type hello or 输入 你好
      --phone android[:SERIAL]|iphone[:NAME]|simulator[:UDID]   which phone (default: Android, then iPhone,
                                     then simulator. Name one if the preferred kind has several)
                                     iphone:any: the first paired iPhone that is ready and free, and it says which
      --no-safety                    no safety stop for this run: it also pays, orders and deletes (--yes too)
      --safety                       the safety stop on for this run, when manina safety is off
      --mode ask|auto|always         how much it does without asking, for this run (always: --no-safety)
      --max-steps N                  cap total steps, including progress and checks (default 100, 0 = no limit)
                                     for a single tap, use find --tap
      --save NAME                    also save it as an intent (the same name replaces it; --phone is its phone)
  send "MESSAGE" [--run ID]        change what a running task is doing: it takes the message up before its next step
                                   (in the terminal of \`manina run\`, type the message and press Enter)
  ask ["QUESTION"] [--run ID]      how far a running task is; with a question, an answer in words from what it did and
                                   last saw. The task is not changed. (In the terminal of \`manina run\`: ? QUESTION)
  stop [--run ID]                  stop a running task (in the terminal of \`manina run\`, Ctrl-C)
  runs                             the runs going on now, with their ids
  skydive [--no-open]              open the local phone page for text and voice (--no-open gives its private file)
  skydive "TASK" [--phone P] [--most N]   the task given to Skydive, ChatGPT's model that watches the screen as video and
                                   acts on it itself: no plan and no model of Manina's. On a ChatGPT account: \`manina login
                                   openai-codex\`, or the Codex CLI's sign-in on this computer. Experimental (docs: skydive.md)
  skydive send "TEXT" | stop       say more to the session going on, or stop it (Ctrl-C where it runs); with several,
                                   --phone says which
  skydive check                    whose ChatGPT sign-in a session would use, or how to sign in; starts nothing
  live check FILE | learn NAME FILE [--seconds N] [--replace] | run NAME|FILE [--seconds N] [--side left|right]
                                   experimental: two pointers kept on what the model finds, by a recipe (a slider, a map,
                                   a joystick with its button). iPhone only, off unless run (docs/cli.md#live-steps)
  find "WHAT" [--tap] [--phone P]  where one thing is on the screen now; --tap taps it: the way to tap anything
                                   (Manina's model finds it; signed in to the Manina account)
  screen [FILE] [--text [--places]]  the phone's screen now, as a picture for you to look at; --text lists the text on it
                                   (--places: with where each piece is, for reading; tap with find --tap). No model
                                   sees a screen command's picture.
  tap X Y | press X Y [--for MS]   manual pixel controls. Agents use find --tap or run.
  tap --text "LABEL"               a tap on the piece of text on the screen now that reads LABEL: found by Manina's model
                                   when signed in, else by the text read on this computer
  drag X Y TO_X TO_Y [--hold MS] [--slider | --scroll]
                                   on iPhone, press at X Y, hold (300 ms), move to TO_X TO_Y and let go: moves a slider or a
                                   floating button. Use --slider for a system slider, --scroll for a picker or scrollable list
                                   (paced slow drag with brake and release settle, no patch snap-back or retry)
  storyboard --steps FILE.json [--out OUT.png|.svg] [--title TEXT] [--cols N] [--lang auto|en|zh]
                                   combine step screenshots into one side-by-side replay image with tap/drag markers (EN & ZH)
  storyboard IMG1 IMG2 ... [--out OUT.png|.svg]
                                   the same from pictures alone, in that order (docs/cli.md has the manifest's fields)
  storyboard --runs N [--out OUT.png|.svg]   the same from the last N runs on this computer, oldest first: each step
                                   on the screen it was chosen on (kept 3 days), its tap where it went
  share [RUN_ID] [--runs N] [--title TEXT] [--skip 2,5] [--index] [--yes]
                                   publish a run as a replay page at manina.ai/runs/...: shows every picture and step
                                   first and asks; nothing leaves this computer before. Link-only unless --index;
                                   share list | share delete NAME | share index NAME on|off
  swipe up|down|left|right         move the content that way
  back | home
  type "TEXT" [--hid]              into the field that has the keyboard. A password or code field is masked from the
                                   mirrored picture, keyboard included: it is typed by the keyboard link without one in
                                   view (never logged); --hid does that for any field, with no check
  paste "TEXT"                     into that field through this Mac's clipboard, when type cannot: iPhone from a Mac on
                                   its Apple ID; waits 6 s for the phone, taps iOS's Allow Paste, puts the clipboard's text back
  wait "TEXT" [--gone] [--timeout S]   until TEXT is on the screen (--gone: until it is not), 10 s at most unless --timeout
  wait --ready [--timeout S]       until the phone can be used: paired, linked and mirroring (60 s unless --timeout)
                                   (all take --phone; with several, name one except for tap --text)
  push FILE                        a file from this computer onto the phone: Android, into Download (adb); iPhone, served
                                   once on the local Wi-Fi and saved by its browser in Files
  receive NAME --usb UDID --app BUNDLE --into DIR [--bytes N] [--sha256 HEX]
                                   copy one shared document from an unlocked iPhone already trusted by this Mac
                                   use a private local folder (mkdir -m 700). Keeps the original and refuses overwrites.
  doctor [--phone P]               what is in the way of using the phone (server, Bluetooth, mirroring, reading text,
                                   account), with the next step for each
  doctor --ask ["WHAT IS WRONG"]   Manina's model runs those checks itself and says what is wrong and what to do
  skill install [claude] [codex]   let a coding agent use the phone with the commands above: puts the skill that tells it
                                   how where Claude Code and Codex read skills (--to DIR: somewhere else; skill show prints it)
  skill uninstall [claude] [codex]  take out what install wrote (--to DIR as well). A skill of that name Manina did not
                                   write, or one changed since, is left as it is, unless --force
  mcp [--phone P]                  the same commands as an MCP server on stdin and stdout, for agents that take one
                                   (Claude Code: claude mcp add manina -- manina mcp; docs/mcp.md). --phone P (or
                                   MANINA_PHONE=P): this agent drives only P, every call without a phone goes to it
  intents [list]                   your saved intents (your account's when signed in to Manina)
  intents add NAME "GOAL" [--steps FILE] [--every 30m | --daily 08:30 | --weekly mon,wed@09:00] [--off]
  intents add NAME --flow FILE     an intent as steps, kept on this computer (docs/cli.md#intents-as-steps)
  intents run NAME|ID [--phone P]  run one now; a flow: [--phase P] [--set KEY=VALUE ...]
  intents approve NAME [--phone P]  a person's yes to a flow's approval phase, for the phases after it
  intents rm NAME|ID
  schedule [list]                  scheduled intents and when they run next from this computer
  schedule install | uninstall     run schedules in the background (launchd / systemd), from login on
  schedule run                     run schedules in this terminal
  history [list] | show ID|latest  runs on this computer, each with the start of its id
  history export [--output FILE]
  feedback [RUN_ID] ["WORDS"]      tell the developers about a run (default: the last one): your words, the run as kept
                                   here, its lines of server.log and its last screen; shown first, sent on Enter (--yes
                                   sends, --show prints all of it, --no-screenshot, --contact EMAIL, --github opens a
                                   GitHub issue instead); feedback --delete ID deletes what was sent
  safety [on | off]                the safety stop: on (the default), a run stops only before it pays, places an order
                                   or deletes what the goal does not ask to delete; off, it stops for nothing
  mode [ask | auto | always]       how much a run does without asking: auto (the default, safety on); ask also asks
                                   when unsure and before it sends, publishes or confirms; always (safety off) asks nothing
  telemetry [on | off]             anonymous usage stats (commands, how tasks end, counts and times): whether they are sent, or turn them on or off
  telemetry internal [on | off]    show or change the test-machine flag for this computer
  serve [--schedules] [--stop]     the server that holds the phone and does the runs (started when needed)
  serve --act-predict off|on|adaptive  choose when to ask for follow-up actions (default adaptive)
  serve --restart                  start it again now; an iPhone that mirrors goes on mirroring
  serve --idle [MINUTES | default]  after how many unused minutes a server that a command started ends itself (0: never)
  serve --ensure                   start it when it is not running, and print where it is and its token (for other programs)
  remote setup [--phone P]         expose this computer's phones to remote agents via Tailscale Serve and print a short-lived
                                   onboarding link (--https-port PORT, --ttl MIN, --host HOST --url URL for manual proxy)
  remote link [--ttl MIN] [--name N]  mint a one-time onboarding link; the agent that opens it is a new read-only client
  remote list                      the clients, their scope (read | control) and fingerprint
  remote allow [CLIENT] [--read]   give a client control after comparing fingerprints (no CLIENT: asks about each)
  remote revoke CLIENT             cut a client off (its next request gets 401)
  remote add [--name N] [--scope read|control]  make a client here and print its token once
  remote status | rotate | off     inspect remote access, turn off the shared token of an older version, or turn it off
  remote connect URL TOKEN         point this computer's CLI at a remote Manina server (or set MANINA_URL + MANINA_TOKEN)
  remote disconnect                return this computer's CLI to its local server
  update [VERSION] [--check]       an install made by the installer: the newest release (or VERSION), fetched, tried
                                   and made the one in use; --check only says which is the newest; --install
                                   installs a manina unpacked by hand the official way; the server does it by itself
                                   after an hour unused (--auto off stops that)
  help [--all]                     in a terminal: the commands used most, or all of these with --all
  version

  --json on any command prints JSON.
`

export { ran } from "./ran.ts"

/** How each CLI request that uses the phone identifies itself to the server. */
const WAY_IN = new Map<string, Way>([
  ["run", "run"],
  ["intents run", "run"],
  ["skydive", "run"],
  ["find", "phone"],
  ["iphone shot", "phone"],
  ["iphone input", "phone"],
  ["iphone record", "phone"],
  ...PHONE_COMMANDS.map((name) => [name, "phone"] as const),
])
const wayIn = (command = "", sub = "") => WAY_IN.get(`${command} ${sub}`) ?? WAY_IN.get(command)

/**
 * On Linux, what works here, said first by `manina`, `help` and `doctor`: an iPhone pairs only with a Mac or a
 * Windows PC. Not said once this computer uses a remote server, which is how an iPhone is reached from Linux.
 */
export function linuxNote(platform: string = process.platform): string {
  if (platform !== "linux") return ""
  try {
    if (remoteEndpoint()) return ""
  } catch {}
  return "On Linux: Android phones over USB or wireless ADB. For an iPhone, use a Mac or Windows PC running `manina serve` (`manina remote setup` there, `manina remote connect URL TOKEN` here).\n\n"
}

/** Every command's name, for a guess at one mistyped. */
const COMMANDS = ["web", "login", "logout", "auth", "model", "devices", "iphone", "android", "run", "skydive", "live", "send", "ask", "stop", "runs", "find", "screen", "tap", "press", "drag", "swipe", "back", "home", "type", "paste", "wait", "storyboard", "share", "push", "receive", "doctor", "skill", "mcp", "intents", "schedule", "history", "feedback", "mode", "safety", "telemetry", "serve", "remote", "relay", "update", "version", "help"]
const unknown = (command: string) => new UsageError(`unknown command "${command}"${hint(command, COMMANDS)} (manina help lists them)`)

/** The lines of USAGE about one command, with the lines that go on under them; all of it for a name it lacks. */
export function usageOf(command: string): string {
  const lines: string[] = []
  let taking = false
  for (const line of USAGE.split("\n")) {
    // An entry starts two spaces in; what is set further in goes on from it.
    if (/^  \S/.test(line)) taking = line.slice(2).split(/[\s|]/)[0] === command
    else if (!line.startsWith("   ")) taking = false
    if (taking) lines.push(line)
  }
  return lines.length ? `manina ${command}:\n${lines.join("\n")}\n` : USAGE
}
/** The commands the server answers that need no phone. */
const NO_PHONE = new Set(["login", "logout", "auth", "model", "history", "mode", "safety", "runs"])
/** The commands the server answers, as `main` takes them. */
const SERVER_COMMANDS = new Set(["login", "logout", "auth", "model", "devices", "run", "skydive", "live", "send", "ask", "stop", "runs", "find", "push", ...PHONE_COMMANDS, "intents", "intent", "iphone", "history", "mode", "safety"])

/**
 * One command, with "--json" and "--" not yet taken out (`commandArgs`); `connectTo` reaches the server, saying
 * the way in (a test gives its own, so that no server is started).
 */
export async function main(argv: string[], connectTo: (way?: Way, noPhone?: boolean) => Promise<Connection> = connect, out: Output = outputFor(json(argv))): Promise<number> {
  const [command, ...args] = commandArgs(argv)
  try {
    // `manina COMMAND --help`: that command's lines of the usage, before anything is reached or started.
    if (command && !["help", "-h", "--help"].includes(command) && optionsOf(args).includes("--help")) {
      const usage = usageOf(command === "intent" ? "intents" : command === "schedules" ? "schedule" : command)
      process.stdout.write(out.person ? foldUsage(usage, process.stdout.columns || 80) : usage)
      return 0
    }
    switch (command) {
      case undefined:
        // In a terminal, with nothing asked for: the interface to stay in.
        if (!out.json && process.stdin.isTTY && process.stdout.isTTY) {
          ran.interface = true
          process.stdout.write(linuxNote())
          return await (await import("./tui/index.ts")).tui(await connectTo("tui"))
        }
        process.stdout.write(linuxNote() + USAGE)
        return 0
      case "help":
      case "-h":
      case "--help":
        // A person gets the commands used most, and all of them with --all; an agent, a pipe and a file always get all.
        if (out.person) process.stdout.write(foldUsage(linuxNote() + (args.includes("--all") ? USAGE + startHere() : commonHelp()), process.stdout.columns || 80))
        // In a terminal the end of the usage is what stays in sight: it ends with where to start.
        else process.stdout.write(linuxNote() + USAGE + (process.stdout.isTTY && !out.json ? startHere() : ""))
        return 0
      case "replay-bench": {
        if (process.env.MANINA_REPLAY_BENCH !== "1") throw new UsageError("Set MANINA_REPLAY_BENCH=1 for the offline gate.")
        const split = args[0] ?? "dev"
        if (args.length > 1 || (split !== "dev" && split !== "blind")) throw new UsageError("manina replay-bench [dev|blind]")
        const result = await (await import("./replay-bench.ts")).bench(split)
        out.print(result, `${split}: ${result.passed}/${result.total}`)
        return result.passed === result.total ? 0 : 1
      }
      case "receive":
        await receive(out, args)
        return 0
      case "version":
      case "--version":
        out.print({ version: VERSION }, "manina " + VERSION, named)
        return 0
      case "serve": {
        const predict = args.findIndex((arg) => arg === "--act-predict" || arg.startsWith("--act-predict="))
        if (predict >= 0) {
          const mode = args[predict] === "--act-predict" ? args[predict + 1] : args[predict]!.slice("--act-predict=".length)
          if (mode !== "off" && mode !== "on" && mode !== "adaptive") throw new UsageError("manina serve --act-predict off|on|adaptive")
          process.env.MANINA_ACT_PREDICT = mode === "on" ? "1" : mode === "off" ? "0" : mode
        }
        if (args.includes("--stop")) {
          const stopped = await stopServer()
          // The Bluetooth helper that stays between servers (Windows) ends too: Manina is stopped.
          if (process.platform === "win32") await stopResident()
          out.print({ stopped }, stopped ? "The server has stopped." : "The server is not running.")
          return 0
        }
        if (args.includes("--restart")) return await restart(out)
        if (args.includes("--ensure")) {
          // For a program that is a client without being this one: the server is started
          // when it is not running, and where it is and its token are printed, as JSON, for that program alone.
          const info = await ensureServer(connectTo)
          console.log(JSON.stringify({ url: `http://127.0.0.1:${info.port}`, token: info.token, version: info.version, pid: info.pid }))
          return 0
        }
        if (args.includes("--idle")) {
          // Kept in the settings, which the server reads as it goes: one that is running follows it at once.
          const value = args[args.indexOf("--idle") + 1]
          const config = readConfig()
          if (value === "default") delete config.idle
          else if (value !== undefined && /^\d+$/.test(value)) config.idle = Number(value)
          else if (value !== undefined) throw new UsageError("manina serve --idle [MINUTES | default]")
          if (value !== undefined) writeConfig(config)
          const idle = config.idle
          out.print({ idle: idle ?? null }, idle === undefined ? "A server that a command started ends itself after 30 minutes unused (2 hours while an iPhone mirrors)." : idle ? `A server that a command started ends itself after ${idle} minutes unused.` : "A server that a command started stays until `manina serve --stop`.")
          return 0
        }
        // Not one a person runs in their terminal: updating restarts the server, and theirs would end.
        const unattended = args.includes(BACKGROUND) || !process.stdin.isTTY
        await serve({ schedules: args.includes("--schedules"), background: args.includes(BACKGROUND), update: serverUpdate, autoUpdate: unattended ? autoUpdate : undefined })
        return 0
      }
      case "skydive": {
        if (args.length && !(args.length === 1 && args[0] === "--no-open")) break
        const info = await ensureServer(connectTo)
        if (!(await hasPage(info))) throw new Error("Restart Manina with `manina serve --restart` to load the Skydive page.")
        const { file, opened } = await openSkydivePage(info, args.length > 0)
        out.print({ file, opened }, opened === "yes" ? "Opened Skydive in your browser." : `Open ${file} in your browser. Keep this file private. It gives access to Manina.`)
        return 0
      }
      case "web": {
        const usage = "manina web [--no-open]"
        const { rest, flag } = parse(args, { "no-open": true }, usage)
        if (rest.length) throw new UsageError(usage)
        const info = await ensureServer(connectTo)
        // A server of this version from before it had the page is taken for the one to use: it is not ended
        // here, because a task may be going on in it.
        if (!(await hasPage(info))) throw new Error("the Manina server that is running was started before it had the page: `manina serve --stop` ends it (and any task going on in it: `manina runs` lists them), then run `manina web` again")
        const url = webAddress(info)
        const opened = flag("no-open") ? "no" : await openPage(info)
        // The address is what lets a browser in: it is said as the result, for a person and with --json alike.
        // `opened` is null when the program that opens a browser was started and had not said how it went.
        const said = flag("no-open") ? `Manina is at ${url}` : opened === "yes" ? `Opened ${url}` : opened === "unknown" ? `A browser should be opening. If none does, open this address yourself: ${url}` : `No browser could be opened. Open this address yourself: ${url}`
        out.print({ url, opened: opened === "unknown" ? null : opened === "yes" }, `${said}\nThis address lets a browser use Manina on this computer until Manina is started again: keep it to yourself.`)
        return 0
      }
      case "schedule":
      case "schedules":
        await schedule(out, args, connectTo)
        return 0
      case "skill":
        skillCommand(out, args)
        return 0
      case "storyboard": {
        const { storyboard } = await import("./storyboard.ts")
        await storyboard(out, args)
        return 0
      }
      case "share": {
        const { share } = await import("./share.ts")
        return await share(out, args)
      }
      case "mcp": {
        const usage = "manina mcp [--phone iphone[:NAME]|android[:SERIAL]|simulator[:UDID]]   an MCP server on stdin and stdout, for agents that take one (docs/mcp.md)\n  --phone P (or MANINA_PHONE=P): every call goes to P, and a call naming another phone is refused"
        const a = parse(args, { phone: "value" }, usage)
        // One agent, one phone: a session held to it never drifts to another agent's phone.
        const pinned = a.value("phone") ?? (process.env.MANINA_PHONE?.trim() || undefined)
        if (a.rest.length || (pinned !== undefined && !/^(iphone(:.+)?|android(:.+)?|simulator(:.+)?)$/.test(pinned))) throw new UsageError(usage)
        if (pinned && /^iphone:(any|all)$/i.test(pinned)) throw new UsageError(`manina mcp --phone ${pinned}: pin one phone, e.g. iphone:NAME (manina devices lists them): iphone:any and iphone:all choose among iPhones, which a session's taps cannot\n${usage}`)
        // Each tool call is one of the commands here, run as this function runs it, and counted as one.
        const { mcp, counted } = await import("./mcp.ts")
        await mcp(counted((line, kept) => main(line, connectTo, kept)), pinned)
        return 0
      }
      case "feedback":
        await feedback(out, args, connectTo)
        return 0
      case "doctor": {
        const usage = "manina doctor [--phone iphone[:NAME]|android[:SERIAL]|simulator[:UDID]]\nmanina doctor --ask [\"WHAT IS WRONG\"] [--phone P]   Manina's model runs the checks and says what to do"
        const a = parse(args, { phone: "value", ask: true }, usage)
        const chosen = a.value("phone")
        if ((a.rest.length && !a.flag("ask")) || a.rest.length > 1 || (chosen !== undefined && !/^(iphone(:.+)?|android(:.+)?|simulator(:.+)?)$/.test(chosen))) throw new UsageError(usage)
        if (a.flag("ask")) {
          const { askDoctor } = await import("./ask-doctor.ts")
          const ran: string[] = []
          const answer = await askDoctor(connectTo, { problem: a.rest[0], phone: chosen, note: (text) => (ran.push(text), out.say(`· ${text}`)) })
          out.print({ answer, checks: ran }, answer)
          return 0
        }
        if (!out.json) process.stderr.write(linuxNote())
        return await doctor(out, connectTo, chosen)
      }
      case "android": {
        const a = parse(args, { phone: "value" }, "manina android [status | setup | pair HOST:PORT CODE | connect HOST:PORT | disconnect [HOST:PORT]] [--phone android:SERIAL]")
        return await android(() => connectTo("phone"), out, a.rest, a.value("phone"))
      }
      case "remote":
        return await remoteCommand(out, args)
      // Experimental, not in the help: remote access through a Manina relay (MANINA_RELAY).
      case "relay":
        return await relayCommand(out, args)
      case "update":
        return await update(out, args)
      case "telemetry": {
        // Manina's own test machines say so in every event, to be left out of the counts.
        if (args[0] === "internal") {
          if (args.length > 2 || (args[1] !== undefined && args[1] !== "on" && args[1] !== "off")) throw new UsageError("manina telemetry internal [on | off]")
          if (args[1] !== undefined) setInternal(args[1] === "on")
          const marked = internal()
          out.print({ internal: marked }, marked ? "This computer is marked as one of Manina's own test machines." : "This computer is not marked as a test machine.")
          return 0
        }
        if (args[0] === "on" || args[0] === "off") setOff(args[0] === "off")
        else if (args[0] !== undefined) throw new UsageError("manina telemetry [on | off]")
        const why = offBecause()
        out.print({ sending: !why, why: why ?? null }, why ? `Usage stats are off: ${why}.` : "Usage stats are on (`manina telemetry off` turns them off).")
        return 0
      }
    }
    // Anything else is said to be unknown before a server is reached, or started.
    if (!SERVER_COMMANDS.has(command)) throw unknown(command)
    // A command that needs no phone never starts or replaces a server (Bluetooth would restart for it).
    const api = await connectTo(wayIn(command === "intent" ? "intents" : command, args[0]), NO_PHONE.has(command))
    switch (command) {
      case "login":
      case "logout":
        await auth(api, out, [command, ...args])
        return 0
      case "auth":
        // Signing in and out are commands of their own: here is only what is connected.
        if (args.length > 1 || (args[0] !== undefined && args[0] !== "list" && args[0] !== "ls")) throw new UsageError("manina auth   what is connected (manina login [PROVIDER] connects, manina logout [PROVIDER] disconnects)")
        await auth(api, out, args)
        return 0
      case "model":
        await model(api, out, args)
        return 0
      case "devices":
        await devices(api, out)
        return 0
      case "run":
        return await runCommand(api, out, args)
      case "skydive":
        return await skydive(api, out, args)
      case "live":
        return await liveCommand(api, out, args)
      case "send":
        await sendCommand(api, out, args)
        return 0
      case "ask":
        await askCommand(api, out, args)
        return 0
      case "stop":
        await stopCommand(api, out, args)
        return 0
      case "runs":
        await runs(api, out)
        return 0
      case "find":
        await find(api, out, args)
        return 0
      case "screen":
      case "tap":
      case "press":
      case "drag":
      case "swipe":
      case "back":
      case "home":
      case "type":
      case "paste":
      case "wait":
        await phone(api, out, command, args)
        return 0
      case "push":
        await push(api, out, args)
        return 0
      case "intents":
      case "intent":
        return await intents(api, out, args)
      case "iphone":
        return await iphone(api, out, args)
      case "history":
        await history(api, out, args)
        return 0
      case "mode": {
        if (args.length > 1 || (args[0] !== undefined && !MODES.includes(args[0] as Mode))) throw new UsageError("manina mode [ask | auto | always]")
        const config = args[0] ? await api.put("/config", { mode: args[0] }) : (await api.get("/auth")).config
        out.print({ mode: config.mode ?? DEFAULT_MODE }, `mode: ${config.mode ?? DEFAULT_MODE}`)
        return 0
      }
      case "safety": {
        // The safety stop by name: on is "auto", off is "always" (see manina mode).
        if (args.length > 1 || (args[0] !== undefined && args[0] !== "on" && args[0] !== "off")) throw new UsageError("manina safety [on | off]")
        const config = args[0] ? await api.put("/config", { mode: args[0] === "on" ? "auto" : "always" }) : (await api.get("/auth")).config
        const mode: Mode = config.mode ?? DEFAULT_MODE
        const said = {
          auto: "safety: on. A run stops only before it pays, places an order or deletes what the goal does not ask to delete. manina safety off turns it off.",
          ask: "safety: on, and more (mode ask): a run also asks when unsure and before it sends, publishes or confirms. manina safety on keeps only the stop before paying, ordering and deleting.",
          always: "safety: off. A run stops for nothing: it also pays, places orders and deletes. manina safety on turns it on again.",
        }[mode]
        out.print({ safety: mode !== "always", mode }, said)
        return 0
      }
    }
    throw unknown(command)
  } catch (error) {
    // The prompt said it was cancelled.
    if (error instanceof Cancelled) return 130
    ran.failed = error
    return out.fail(error)
  }
}

/** The running server, started first when it is not running. */
async function ensureServer(connectTo: (way?: Way) => Promise<Connection>): Promise<ServerInfo> {
  await connectTo()
  const info = await running()
  if (!info) throw coded(new Error("the manina server did not start"), "server_not_started", "server.start")
  return info
}

/** Whether JSON was asked for, before any "--". */
export const json = (argv: string[]) => optionsOf(argv).includes("--json")

/** The command line without "--json" before any "--": the command, then what it takes. */
export function commandArgs(argv: string[]): string[] {
  const options = optionsOf(argv)
  return [...options.filter((arg) => arg !== "--json"), ...argv.slice(options.length)]
}
