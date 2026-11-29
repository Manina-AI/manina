package cli

import (
	"testing"

	"manina.ai/cli/internal/run"
)

func TestRunRecord(t *testing.T) {
	c := 0.9
	r := &run.Result{ID: "abc12345", At: "2026-11-29T08:00:00Z", Goal: "turn on wifi", Planner: "auto", Status: "max_steps", Text: "stopped after 100 steps",
		Steps: []run.Step{{Op: "TAP", Text: "Wi-Fi", Confidence: &c, CaptureMs: 300, ActMs: 200}, {Op: "OPEN", By: "you"}}}
	got := runRecord(r, "adb", "intent-1234")
	if got.Status != "error" || got.Runner != "cli" || got.Source != "adb" || got.IntentID != "intent-1234" || got.Plan != nil {
		t.Fatalf("record: %+v", got)
	}
	if got.Steps[0].Ms != 500 || *got.Steps[0].Confidence != 0.9 || got.Steps[1].Confidence != nil || got.Steps[1].By != "you" {
		t.Fatalf("steps: %+v", got.Steps)
	}
	if runRecord(&run.Result{Status: "stopped"}, "iphone", "").Status != "idle" {
		t.Fatal("a stopped run is idle on the site")
	}
}
