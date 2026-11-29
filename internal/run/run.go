// Package run is one task on a phone: the planner writes the steps (or the person does), Manina's /act picks each
// action from the screen, the phone does it. The same loop as the web Playground's Run a task
// (site/src/scripts/playground-task.ts); keep them in step.
package run

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"manina.ai/cli/internal/act"
	"manina.ai/cli/internal/api"
	"manina.ai/cli/internal/device"
	"manina.ai/cli/internal/shot"
)

// settle lets the screen settle after an action before the next frame.
const settle = 700 * time.Millisecond

// DefaultMaxSteps stops a run that goes nowhere before it spends much: tasks take 3-10 steps in our tests, so 100 is
// 10x the longest. It ends as "max_steps", never silently; --max-steps 0 removes it.
const DefaultMaxSteps = 100

type Options struct {
	Goal     string
	Steps    string // the person's own steps, one per line; empty: the planner writes them
	MaxSteps int
	// Ask, when set, is asked before an action the model is unsure of, and when the phone needs the person
	// (returns false to stop). Nil: unattended, such a run ends as "needs".
	Ask func(question string) bool
	// Yes (--yes) does the actions the model is unsure of without asking. It never answers for the person: with no Ask
	// a step only a person can do replans once from the screen, then ends as "needs" (it used to "continue" as if
	// the person had done it, and looped on a target that wasn't on screen until --max-steps).
	Yes bool
	// Log gets one line per event, for the terminal.
	Log func(format string, args ...any)
}

// Step is one action, as kept in the run's history.
type Step struct {
	N          int      `json:"n"`
	Op         string   `json:"op"`
	Text       string   `json:"text,omitempty"`
	Confidence *float64 `json:"confidence,omitempty"`
	CaptureMs  int      `json:"capture_ms"`
	ActMs      int      `json:"act_ms"`
	By         string   `json:"by,omitempty"` // "you" when the person did it
	Value      string   `json:"value,omitempty"`
}

// Result is how a run ended.
type Result struct {
	ID      string  `json:"id"`
	At      string  `json:"at"`
	Goal    string  `json:"goal"`
	Phone   string  `json:"phone"`
	Planner string  `json:"planner"` // auto, own
	Plan    string  `json:"plan"`
	Status  string  `json:"status"` // done, needs, error, stopped, max_steps
	Text    string  `json:"text,omitempty"`
	Seconds float64 `json:"seconds"`
	Steps   []Step  `json:"steps"`
}

func uuid4() string {
	b := make([]byte, 16)
	rand.Read(b)
	b[6], b[8] = b[6]&0x0f|0x40, b[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

type loop struct {
	o        Options
	c        *api.Client
	d        device.Device
	r        *Result
	plan     string
	auto     bool
	history  []string
	last     *shot.Shot
	action   *act.Action
	same     int
	cur      *shot.Shot // the screen this step looks at
	retried  bool       // a hand-back already led to a new plan, with no action since
	lastOpen string     // the app the last Open opened
	prev     string     // the last action's kind (open, tap, ...), after this step's history took it
}

// Do runs the task to its end.
func Do(ctx context.Context, c *api.Client, d device.Device, o Options) *Result {
	start := time.Now()
	if o.Log == nil {
		o.Log = func(string, ...any) {}
	}
	l := &loop{o: o, c: c, d: d, auto: strings.TrimSpace(o.Steps) == ""}
	l.r = &Result{ID: uuid4(), At: start.UTC().Format(time.RFC3339), Goal: o.Goal, Phone: d.Name(), Planner: map[bool]string{true: "auto", false: "own"}[l.auto]}
	if !l.auto {
		l.plan = act.FormatPlan(act.PlanLines(o.Steps))
	}
	l.r.Status, l.r.Text = "stopped", ""
loop:
	for n := 1; ; n++ {
		if o.MaxSteps > 0 && n > o.MaxSteps {
			l.end("max_steps", fmt.Sprintf("stopped after %d steps without finishing (--max-steps)", o.MaxSteps))
			break
		}
		more, err := l.step(ctx, n)
		if ctx.Err() != nil {
			l.end("stopped", "stopped")
			break
		}
		if err != nil {
			l.end("error", err.Error())
			break
		}
		if !more {
			break
		}
		select {
		case <-ctx.Done():
			l.end("stopped", "stopped")
			break loop
		case <-time.After(settle):
		}
	}
	l.r.Plan = l.plan
	l.r.Seconds = float64(time.Since(start).Milliseconds()) / 1000
	return l.r
}

func (l *loop) end(status, text string) { l.r.Status, l.r.Text = status, text }

func (l *loop) planner(ctx context.Context, s *shot.Shot, ask api.Ask) string {
	if !l.auto {
		return ""
	}
	l.o.Log("  planning…")
	answer, err := l.c.Plan(ctx, l.o.Goal, s.Base64, l.r.ID, ask)
	var e *api.Error
	if errors.As(err, &e) && (e.Kind == "limit" || e.Kind == "topup") {
		l.auto = false // out for today, or no balance for the planner: carry on with what we have, ask no more this run
		l.o.Log("  %v", err)
		return ""
	}
	if err != nil {
		l.o.Log("  planner unavailable, carrying on: %v", err)
		return ""
	}
	return answer
}

func (l *loop) step(ctx context.Context, n int) (bool, error) {
	c0 := time.Now()
	frame, err := l.d.Frame(ctx)
	if err != nil {
		return false, fmt.Errorf("couldn't read the screen: %w", err)
	}
	s, err := shot.Make(frame)
	if err != nil {
		return false, fmt.Errorf("couldn't read the screen: %w", err)
	}
	l.cur = s
	if l.last != nil && l.action != nil {
		changed := shot.Changed(l.last, s)
		if changed {
			l.same = 0
		} else {
			l.same++
		}
		l.history = append(l.history, act.HistoryLine(*l.action, &changed))
		l.prev, l.action = l.action.Action, nil
	}
	if l.plan == "" {
		if l.plan = l.planner(ctx, s, api.Ask{Kind: "plan"}); l.plan == "" {
			l.plan = act.FormatPlan([]string{l.o.Goal}) // no planner: the goal is the one step
		} else {
			l.o.Log("plan:\n%s", indent(l.plan))
		}
	}
	captureMs := int(time.Since(c0).Milliseconds())
	t0 := time.Now()
	if dir := os.Getenv("MANINA_DEBUG"); dir != "" {
		l.o.Log("   history:\n%s", indent(act.HistoryText(l.history)))
		if b, err := base64.StdEncoding.DecodeString(s.Base64); err == nil {
			os.WriteFile(fmt.Sprintf("%s/%s-%02d.jpg", dir, l.r.ID[:8], n), b, 0o600)
		}
	}
	res, err := l.c.Act(ctx, l.o.Goal, s.Base64, l.plan, act.HistoryText(l.history), l.r.ID)
	if err != nil {
		return false, err
	}
	rec := Step{N: n, Op: res.Op, Text: res.Text(), Confidence: res.Confidence, CaptureMs: captureMs, ActMs: int(time.Since(t0).Milliseconds())}
	d := act.Decide(res, act.AutoMinOpProb)
	if l.auto && act.ShouldReplan(d, l.same) {
		if next := l.planner(ctx, s, api.Ask{Kind: "replan", Plan: l.plan, History: act.HistoryText(l.history)}); next != "" {
			l.plan, l.same = next, 0
			l.o.Log("replanned:\n%s", indent(next))
			if d.Kind == "handback" {
				return true, nil
			}
		}
	}
	l.o.Log("%2d %-11s %s  (screen %d ms, act %d ms)", n, res.Op, res.Text(), rec.CaptureMs, rec.ActMs)
	more, err := l.do(ctx, d, res, s, &rec)
	l.r.Steps = append(l.r.Steps, rec)
	if more && err == nil {
		l.last = s
	}
	return more, err
}

func indent(s string) string { return "   " + strings.ReplaceAll(s, "\n", "\n   ") }
