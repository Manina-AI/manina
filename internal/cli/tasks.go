package cli

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"golang.org/x/term"

	"manina.ai/cli/internal/api"
	"manina.ai/cli/internal/device"
	"manina.ai/cli/internal/history"
	"manina.ai/cli/internal/run"
	"manina.ai/cli/internal/schedule"
	"manina.ai/cli/internal/shot"
)

func readSteps(spec string) (string, error) {
	if spec == "" {
		return "", nil
	}
	if spec == "-" {
		b, err := io.ReadAll(os.Stdin)
		return string(b), err
	}
	b, err := os.ReadFile(spec)
	return string(b), err
}

// execute runs one task on a phone and keeps it in the history.
// intentID (empty for a one-off run) ties the synced record to the saved intent it ran.
func (a *app) execute(ctx context.Context, c *api.Client, phone, goal, steps, intentID string, yes bool, maxSteps int, attended bool) (*run.Result, error) {
	d, err := device.Pick(ctx, phone)
	if err != nil {
		return nil, err
	}
	dir, err := api.Dir()
	if err != nil {
		return nil, err
	}
	lock, err := device.LockPhone(dir, d)
	if err != nil {
		return nil, err
	}
	defer lock.Unlock()
	device.SetLocator(d, func(ctx context.Context, frame []byte, text string) (int, int, bool, error) {
		s, err := shot.Make(frame)
		if err != nil {
			return 0, 0, false, err
		}
		hit, err := c.Locate(ctx, s.Base64, text, "")
		if err != nil || !hit.OnScreen || hit.PresentProb < 0.5 {
			return 0, 0, false, err
		}
		x, y := s.ToDevice(hit.Point.X, hit.Point.Y)
		return x, y, true, nil
	})
	o := run.Options{Goal: goal, Steps: steps, MaxSteps: maxSteps}
	if !a.json {
		o.Log = func(f string, args ...any) { fmt.Fprintf(a.err, f+"\n", args...) }
		fmt.Fprintf(a.err, "%s · %s\n", d.Name(), goal)
	}
	if yes {
		o.Yes = true // unsure steps go ahead; a step only a person can do still replans, then ends as "needs"
	} else if attended && term.IsTerminal(int(os.Stdin.Fd())) {
		in := bufio.NewReader(os.Stdin)
		o.Ask = func(q string) bool {
			fmt.Fprintf(a.err, "%s [Y/n] ", q)
			line, _ := in.ReadString('\n')
			return !strings.HasPrefix(strings.ToLower(strings.TrimSpace(line)), "n")
		}
	}
	r := run.Do(ctx, c, d, o)
	history.Save(r)
	a.syncRun(c, r, device.Source(d), intentID)
	return r, nil
}

func (a *app) report(r *run.Result) int {
	text := fmt.Sprintf("%s · %d steps · %.0fs", r.Status, len(r.Steps), r.Seconds)
	if r.Text != "" && r.Text != r.Status {
		text += " · " + r.Text
	}
	a.print(r, text)
	if r.Status == "done" {
		return 0
	}
	return 1
}

func (a *app) runCmd(ctx context.Context, args []string) int {
	fs := flags("run")
	stepsFile := fs.String("steps", "", "")
	phone := fs.String("phone", "", "")
	yes := fs.Bool("yes", false, "")
	maxSteps := fs.Int("max-steps", run.DefaultMaxSteps, "")
	save := fs.String("save", "", "")
	pos, err := parse(fs, args)
	if err != nil || len(pos) == 0 {
		return a.fail(fmt.Errorf("manina run \"GOAL\" [--steps FILE] [--phone P]"))
	}
	goal := strings.Join(pos, " ")
	steps, err := readSteps(*stepsFile)
	if err != nil {
		return a.fail(err)
	}
	c, err := client()
	if err != nil {
		return a.fail(err)
	}
	if *save != "" {
		in := api.Intent{Title: *save, Goal: goal, Enabled: true}
		if steps != "" {
			in.Steps = &steps
		}
		if _, err := c.SaveIntent(ctx, in); err != nil {
			return a.fail(fmt.Errorf("saving the intent: %w", err))
		}
	}
	r, err := a.execute(ctx, c, *phone, goal, steps, "", *yes, *maxSteps, true)
	if err != nil {
		return a.fail(err)
	}
	return a.report(r)
}

func findIntent(list []api.Intent, key string) (api.Intent, error) {
	var hits []api.Intent
	for _, in := range list {
		if in.ID == key || strings.EqualFold(in.Title, key) {
			hits = append(hits, in)
		}
	}
	switch len(hits) {
	case 0:
		return api.Intent{}, fmt.Errorf("no intent %q (manina intents)", key)
	case 1:
		return hits[0], nil
	}
	return api.Intent{}, fmt.Errorf("several intents are called %q: use the id", key)
}

func (a *app) intents(ctx context.Context, args []string) error {
	c, err := client()
	if err != nil {
		return err
	}
	sub := "list"
	if len(args) > 0 {
		sub, args = args[0], args[1:]
	}
	switch sub {
	case "list", "ls":
		list, err := c.Intents(ctx)
		if err != nil {
			return err
		}
		var b strings.Builder
		for _, in := range list {
			fmt.Fprintf(&b, "%-20s %s\n    %s", in.Title, in.ID, in.Goal)
			if in.Schedule != nil {
				fmt.Fprintf(&b, " · %s%s", schedule.Describe(in.Schedule), map[bool]string{false: " (off)"}[in.Enabled])
			}
			b.WriteString("\n")
		}
		if len(list) == 0 {
			b.WriteString("No intents yet: manina intents add NAME \"GOAL\"")
		}
		a.print(list, strings.TrimRight(b.String(), "\n"))
	case "add", "save":
		fs := flags("intents add")
		stepsFile, every, daily, weekly := fs.String("steps", "", ""), fs.String("every", "", ""), fs.String("daily", "", ""), fs.String("weekly", "", "")
		platform, off := fs.String("platform", "any", ""), fs.Bool("off", false, "")
		pos, err := parse(fs, args)
		if err != nil || len(pos) < 2 {
			return errors.New(`manina intents add NAME "GOAL" [--steps FILE] [--every 30m|--daily 08:30|--weekly mon,wed@09:00]`)
		}
		sched, err := schedule.Parse(*every, *daily, *weekly)
		if err != nil {
			return err
		}
		in := api.Intent{Title: pos[0], Goal: strings.Join(pos[1:], " "), Platform: *platform, Schedule: sched, Enabled: !*off}
		if list, err := c.Intents(ctx); err == nil {
			if old, err := findIntent(list, pos[0]); err == nil {
				in.ID = old.ID // same name: replace it
			}
		}
		if steps, err := readSteps(*stepsFile); err != nil {
			return err
		} else if steps != "" {
			in.Steps = &steps
		}
		saved, err := c.SaveIntent(ctx, in)
		if err != nil {
			return err
		}
		a.print(saved, "Saved "+saved.Title+" ("+saved.ID+")")
	case "rm", "delete":
		if len(args) != 1 {
			return errors.New("manina intents rm NAME|ID")
		}
		list, err := c.Intents(ctx)
		if err != nil {
			return err
		}
		in, err := findIntent(list, args[0])
		if err != nil {
			return err
		}
		if err := c.DeleteIntent(ctx, in.ID); err != nil {
			return err
		}
		a.print(map[string]string{"deleted": in.ID}, "Deleted "+in.Title)
	case "run":
		fs := flags("intents run")
		phone, yes := fs.String("phone", "", ""), fs.Bool("yes", false, "")
		pos, err := parse(fs, args)
		if err != nil || len(pos) != 1 {
			return errors.New("manina intents run NAME|ID [--phone P]")
		}
		list, err := c.Intents(ctx)
		if err != nil {
			return err
		}
		in, err := findIntent(list, pos[0])
		if err != nil {
			return err
		}
		r, err := a.execute(ctx, c, phoneFor(*phone, in), in.Goal, deref(in.Steps), in.ID, *yes, run.DefaultMaxSteps, true)
		if err != nil {
			return err
		}
		if a.report(r) != 0 {
			os.Exit(1)
		}
	default:
		return errUsage
	}
	return nil
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// phoneFor: --phone, else the intent's platform, else the default phone.
func phoneFor(flag string, in api.Intent) string {
	if flag != "" || in.Platform == "any" {
		return flag
	}
	return in.Platform
}

func (a *app) schedule(ctx context.Context, args []string) error {
	sub := "list"
	if len(args) > 0 {
		sub = args[0]
	}
	switch sub {
	case "install":
		c, err := client()
		if err != nil {
			return err
		}
		if _, err := c.Intents(ctx); err != nil {
			return err
		}
		where, err := schedule.Install()
		if err != nil {
			return err
		}
		a.print(map[string]string{"service": where}, "Schedules now run in the background ("+where+"). Keep the phone plugged in and the computer awake.")
	case "uninstall":
		if err := schedule.Uninstall(); err != nil {
			return err
		}
		a.print(map[string]bool{"removed": true}, "Background schedules removed.")
	case "run":
		c, err := client()
		if err != nil {
			return err
		}
		logf := func(f string, args ...any) {
			fmt.Fprintf(a.err, time.Now().Format("2006-01-02 15:04:05 ")+f+"\n", args...)
		}
		logf("checking schedules every 30 s; Ctrl-C stops")
		r := &schedule.Runner{Client: c, Log: logf, Run: func(ctx context.Context, in api.Intent) (string, string) {
			res, err := a.execute(ctx, c, phoneFor("", in), in.Goal, deref(in.Steps), in.ID, false, run.DefaultMaxSteps, false)
			if err != nil {
				return "error", err.Error()
			}
			return res.Status, res.Text
		}}
		return r.Loop(ctx)
	case "list", "ls":
		c, err := client()
		if err != nil {
			return err
		}
		list, err := c.Intents(ctx)
		if err != nil {
			return err
		}
		next := schedule.NextRuns(list)
		var rows []map[string]any
		var b strings.Builder
		for _, in := range list {
			if in.Schedule == nil {
				continue
			}
			when := "off"
			if in.Enabled {
				when = "starts counting when `schedule run` sees it"
				if t, ok := next[in.ID]; ok {
					when = "next " + t.Format("Mon 15:04")
				}
			}
			rows = append(rows, map[string]any{"id": in.ID, "title": in.Title, "schedule": in.Schedule, "next": when})
			fmt.Fprintf(&b, "%-20s %-18s %s\n", in.Title, schedule.Describe(in.Schedule), when)
		}
		if len(rows) == 0 {
			b.WriteString("No schedules: manina intents add NAME \"GOAL\" --daily 08:30")
		}
		a.print(rows, strings.TrimRight(b.String(), "\n"))
	default:
		return errUsage
	}
	return nil
}

func (a *app) history(args []string) error {
	runs, err := history.List()
	if err != nil {
		return err
	}
	sub := "list"
	if len(args) > 0 {
		sub = args[0]
	}
	switch sub {
	case "list", "ls":
		var b strings.Builder
		for i, r := range runs {
			if i == 30 {
				break
			}
			fmt.Fprintf(&b, "%s  %-9s %2d steps %4.0fs  %s\n", r.At[:16], r.Status, len(r.Steps), r.Seconds, r.Goal)
		}
		if len(runs) == 0 {
			b.WriteString("No runs yet.")
		}
		a.print(runs, strings.TrimRight(b.String(), "\n"))
	case "show":
		if len(args) < 2 || len(runs) == 0 {
			return errors.New("manina history show ID|latest")
		}
		for _, r := range runs {
			if args[1] == "latest" || strings.HasPrefix(r.ID, args[1]) {
				b, _ := json.MarshalIndent(r, "", "  ")
				a.print(r, string(b))
				return nil
			}
		}
		return fmt.Errorf("no run %q", args[1])
	case "export":
		fs := flags("history export")
		output := fs.String("output", fmt.Sprintf("manina-runs-%s.json", time.Now().Format("2006-01-02")), "")
		if _, err := parse(fs, args[1:]); err != nil {
			return err
		}
		b, _ := json.MarshalIndent(map[string]any{"exported": time.Now().UTC().Format(time.RFC3339), "runs": runs}, "", "  ")
		if err := os.WriteFile(*output, b, 0o600); err != nil {
			return err
		}
		a.print(map[string]any{"file": *output, "runs": len(runs)}, fmt.Sprintf("Wrote %d runs to %s", len(runs), *output))
	default:
		return errUsage
	}
	return nil
}

// find is the Playground's Find: where one thing is on the phone's screen now, and --tap taps it.
func (a *app) find(ctx context.Context, args []string) error {
	fs := flags("find")
	phone, tap := fs.String("phone", "", ""), fs.Bool("tap", false, "")
	pos, err := parse(fs, args)
	if err != nil || len(pos) == 0 {
		return errors.New(`manina find "WHAT" [--tap] [--phone P]`)
	}
	c, err := client()
	if err != nil {
		return err
	}
	d, err := device.Pick(ctx, *phone)
	if err != nil {
		return err
	}
	frame, err := d.Frame(ctx)
	if err != nil {
		return err
	}
	s, err := shot.Make(frame)
	if err != nil {
		return err
	}
	hit, err := c.Locate(ctx, s.Base64, strings.Join(pos, " "), "")
	if err != nil {
		return err
	}
	x, y := s.ToDevice(hit.Point.X, hit.Point.Y)
	text := fmt.Sprintf("(%d, %d) on screen %v, present %.2f", x, y, hit.OnScreen, hit.PresentProb)
	if *tap && hit.OnScreen {
		if err := d.Tap(ctx, x, y); err != nil {
			return err
		}
		text += " · tapped"
	}
	a.print(map[string]any{"x": x, "y": y, "on_screen": hit.OnScreen, "present_prob": hit.PresentProb}, text)
	return nil
}
