package schedule

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"

	"manina.ai/cli/internal/api"
)

// Runner checks every 30 s which intents are due and runs one at a time. Last-run times live in the config dir.
type Runner struct {
	Client *api.Client
	Run    func(ctx context.Context, in api.Intent) (status, text string)
	Log    func(format string, args ...any)
}

func lastPath() string { d, _ := api.Dir(); return filepath.Join(d, "schedule-last.json") }

func loadLast() map[string]time.Time {
	m := map[string]time.Time{}
	if b, err := os.ReadFile(lastPath()); err == nil {
		json.Unmarshal(b, &m)
	}
	return m
}

func saveLast(m map[string]time.Time) {
	b, _ := json.Marshal(m)
	os.WriteFile(lastPath(), b, 0o600)
}

// NextRuns is when each scheduled intent runs next from this computer (zero: not seen yet, starts counting now).
func NextRuns(intents []api.Intent) map[string]time.Time {
	last, out := loadLast(), map[string]time.Time{}
	for _, in := range intents {
		if in.Schedule != nil && in.Enabled {
			if t, ok := last[in.ID]; ok {
				out[in.ID] = Next(*in.Schedule, t)
			}
		}
	}
	return out
}

func (r *Runner) Loop(ctx context.Context) error {
	var intents []api.Intent
	var fetched time.Time
	for {
		if time.Since(fetched) > 2*time.Minute {
			list, err := r.Client.Intents(ctx)
			if err != nil {
				r.Log("couldn't load intents: %v", err)
			} else {
				intents, fetched = list, time.Now()
			}
		}
		last := loadLast()
		for _, in := range intents {
			if in.Schedule == nil || !in.Enabled {
				continue
			}
			t, seen := last[in.ID]
			if !seen { // first seen: from now on, never catch up
				last[in.ID] = time.Now()
				saveLast(last)
				continue
			}
			if Next(*in.Schedule, t).After(time.Now()) {
				continue
			}
			last[in.ID] = time.Now()
			saveLast(last)
			r.Log("running %q", in.Title)
			Notify(in.Title, "Running")
			status, text := r.Run(ctx, in)
			r.Log("%q ended: %s %s", in.Title, status, text)
			Notify(in.Title, map[string]string{"done": "Done", "needs": "Needs you: " + text, "error": "Stopped: " + text}[status])
			break // one at a time; the next due one waits for the next check
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(30 * time.Second):
		}
	}
}

// Notify shows a desktop notification (macOS: Notification Center; Linux: notify-send when present).
func Notify(title, body string) {
	if body == "" {
		return
	}
	switch runtime.GOOS {
	case "darwin":
		exec.Command("osascript", "-e", fmt.Sprintf("display notification %q with title %q", body, "Manina AI · "+title)).Run()
	case "linux":
		exec.Command("notify-send", "Manina AI · "+title, body).Run()
	}
}
