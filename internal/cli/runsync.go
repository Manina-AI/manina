package cli

import (
	"context"
	"fmt"
	"os"
	"time"

	"manina.ai/cli/internal/api"
	"manina.ai/cli/internal/run"
)

// runRecord turns a finished CLI run into the account's run record, so /account's History shows it next to browser runs.
func runRecord(r *run.Result, source, intentID string) api.Run {
	status := map[string]string{"done": "done", "needs": "needs", "error": "error", "stopped": "idle", "max_steps": "error"}[r.Status]
	if status == "" {
		status = "error"
	}
	host, _ := os.Hostname()
	if len(host) > 80 {
		host = host[:80]
	}
	steps := make([]api.RunStep, 0, len(r.Steps))
	for _, s := range r.Steps {
		steps = append(steps, api.RunStep{Op: s.Op, Text: s.Text, Confidence: s.Confidence, Ms: s.CaptureMs + s.ActMs, By: s.By})
	}
	var plan *string
	if r.Plan != "" {
		plan = &r.Plan
	}
	return api.Run{ID: r.ID, At: r.At, Goal: r.Goal, Source: source, Planner: r.Planner, Plan: plan, Status: status, StatusText: r.Text,
		Seconds: r.Seconds, Steps: steps, Runner: "cli", Host: host, IntentID: intentID}
}

// syncRun uploads the record. It runs after the task (even one stopped with Ctrl-C) and never fails it: a lost upload
// only means the run is missing from /account's History, and the local history still has it.
func (a *app) syncRun(c *api.Client, r *run.Result, source, intentID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := c.SaveRun(ctx, runRecord(r, source, intentID)); err != nil {
		fmt.Fprintf(a.err, "run not synced to your account's History: %v\n", err)
	}
}
