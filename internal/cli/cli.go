// Package cli is the `manina` command: sign in, run tasks on a phone with Manina, keep intents and schedules.
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"

	"manina.ai/cli/internal/api"
	"manina.ai/cli/internal/device"
	esp32agent "manina.ai/cli/third_party/esp32agent/app"
)

const usage = `manina: let Manina AI use your phone from the terminal.

  login [--env live|sandbox] [--no-browser]   sign in with your manina.ai account (opens the browser)
  logout | whoami
  devices                          phones this computer reaches (Android over adb; add --iphone for boards)
  run "GOAL" [flags]               do a task on the phone; the planner writes the steps unless you give them
      --steps FILE|-                 your own steps, one per line (- reads stdin)
      --phone android[:SERIAL]|iphone[:BOARD]   which phone (default: the Android phone, else the board)
      --yes                          do the steps Manina is unsure of without asking
      --max-steps N                  stop a run that goes nowhere (default 100; 0 = no limit)
      --save NAME                    also save it as an intent
  find "WHAT" [--tap] [--phone P]  where one thing is on the screen now (one Locate call); --tap taps it
  intents [list]                   your saved intents (shared with manina.ai/app)
  intents add NAME "GOAL" [--steps FILE] [--every 30m | --daily 08:30 | --weekly mon,wed@09:00] [--off]
  intents run NAME|ID [--phone P]  run one now
  intents rm NAME|ID
  schedule [list]                  scheduled intents and when they run next from this computer
  schedule install | uninstall     run schedules in the background (launchd / systemd), no page open needed
  schedule run                     run schedules in this terminal
  history [list] | show ID|latest  runs on this computer (kept here only)
  history export [--output FILE]
  iphone ...                       the ESP32 Agent board commands (pair, screenshot, io tap, ...); see manina iphone help
  version

  --json on any command prints JSON.
`

type app struct {
	out, err io.Writer
	json     bool
}

// Main runs one command and returns the exit code.
func Main(args []string) int {
	// The board's daemon is started as `<this binary> daemon` by the esp32agent client.
	if len(args) > 0 && args[0] == "daemon" {
		return esp32agent.Main(args)
	}
	a := &app{out: os.Stdout, err: os.Stderr}
	var rest []string
	for _, x := range args {
		if x == "--json" {
			a.json = true
		} else {
			rest = append(rest, x)
		}
	}
	if len(rest) == 0 || rest[0] == "help" || rest[0] == "-h" || rest[0] == "--help" {
		fmt.Fprint(a.out, usage)
		return 0
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	cmd, rest := rest[0], rest[1:]
	var err error
	switch cmd {
	case "version", "--version":
		return a.print(map[string]string{"version": api.Version, "esp32agent": esp32agent.Version}, "manina "+api.Version)
	case "login":
		err = a.login(ctx, rest)
	case "logout":
		if err = api.Logout(); err == nil {
			fmt.Fprintln(a.err, "Signed out on this computer.")
		}
	case "whoami":
		err = a.whoami(ctx)
	case "devices":
		err = a.devices(ctx, rest)
	case "run":
		return a.runCmd(ctx, rest)
	case "find":
		err = a.find(ctx, rest)
	case "intents", "intent":
		err = a.intents(ctx, rest)
	case "schedule", "schedules":
		err = a.schedule(ctx, rest)
	case "history":
		err = a.history(rest)
	case "iphone":
		// esp32agent's upgrade would replace this binary with esp32agent's own release.
		if len(rest) > 0 && rest[0] == "upgrade" {
			err = errors.New("manina iphone upgrade is not available: install the new manina release instead")
			break
		}
		return esp32agent.Main(rest)
	default:
		err = fmt.Errorf("unknown command %q (manina help)", cmd)
	}
	if err != nil {
		return a.fail(err)
	}
	return 0
}

func (a *app) fail(err error) int {
	if a.json {
		json.NewEncoder(a.out).Encode(map[string]string{"status": "error", "error": err.Error()})
	} else {
		fmt.Fprintln(a.err, "manina:", err)
	}
	return 1
}

// print writes data as JSON with --json, else the text.
func (a *app) print(data any, text string) int {
	if a.json {
		json.NewEncoder(a.out).Encode(map[string]any{"status": "ok", "data": data})
	} else if text != "" {
		fmt.Fprintln(a.out, text)
	}
	return 0
}

func flags(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	return fs
}

// parse lets flags come after positional arguments too (manina run "goal" --phone android).
func parse(fs *flag.FlagSet, args []string) ([]string, error) {
	var pos []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		if fs.NArg() == 0 {
			return pos, nil
		}
		pos = append(pos, fs.Arg(0))
		args = fs.Args()[1:]
	}
}

func client() (*api.Client, error) {
	s, err := api.Load()
	if err != nil {
		return nil, err
	}
	return api.New(s), nil
}

func openBrowser(url string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", url).Start()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	}
	return exec.Command("xdg-open", url).Start()
}

func (a *app) login(ctx context.Context, args []string) error {
	fs := flags("login")
	envName := fs.String("env", "", "")
	noBrowser := fs.Bool("no-browser", false, "")
	if _, err := parse(fs, args); err != nil {
		return err
	}
	env, err := api.EnvNamed(*envName)
	if err != nil {
		return err
	}
	s, err := api.Login(ctx, env, func(url string) {
		fmt.Fprintf(a.err, "Sign in and allow this computer at:\n  %s\n", url)
		if !*noBrowser {
			openBrowser(url)
		}
		fmt.Fprintln(a.err, "Waiting for the browser…")
	})
	if err != nil {
		return err
	}
	a.print(map[string]string{"email": s.Email, "env": s.Env.Name}, "Signed in as "+s.Email+envSuffix(s.Env))
	return nil
}

func envSuffix(e api.Env) string {
	if e.Name == "live" {
		return ""
	}
	return " (" + e.Name + ")"
}

func (a *app) whoami(ctx context.Context) error {
	s, err := api.Load()
	if err != nil {
		return err
	}
	acct, err := api.New(s).Account(ctx)
	if err != nil {
		return err
	}
	usd := func(v any) string {
		if f, ok := v.(float64); ok {
			return fmt.Sprintf("$%.2f", f/1e6)
		}
		return "—"
	}
	free := "—"
	if fc, ok := acct["freeCredit"].(map[string]any); ok {
		free = usd(fc["remainingMicroUsd"])
	}
	a.print(map[string]any{"email": s.Email, "env": s.Env.Name, "balanceMicroUsd": acct["balance"], "freeCredit": acct["freeCredit"]},
		fmt.Sprintf("%s%s\nbalance %s · free credit %s", s.Email, envSuffix(s.Env), usd(acct["balance"]), free))
	return nil
}

func (a *app) devices(ctx context.Context, args []string) error {
	withBoards := len(args) > 0 && args[0] == "--iphone"
	list, problems := device.List(ctx, withBoards)
	var b strings.Builder
	for _, d := range list {
		fmt.Fprintf(&b, "%-8s %-20s %-14s %s\n", d.Platform, d.ID, d.State, d.Name)
	}
	for _, p := range problems {
		fmt.Fprintf(&b, "(%s)\n", p)
	}
	if len(list) == 0 && len(problems) == 0 {
		b.WriteString("No phones. Plug in an Android phone with USB debugging on; for an iPhone, `manina devices --iphone`.\n")
	}
	a.print(map[string]any{"devices": list, "problems": problems}, strings.TrimRight(b.String(), "\n"))
	return nil
}

var errUsage = errors.New("see `manina help`")
