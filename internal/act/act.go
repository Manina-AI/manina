// Package act reads one Manina /act answer and decides what to do with it. A port of the web Playground's
// site/src/lib/locate/act.ts and adb-apps.ts (manina monorepo); keep the two in step.
package act

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
)

var ops = map[string]bool{"TAP": true, "TYPE": true, "SWIPE_UP": true, "SWIPE_DOWN": true, "SWIPE_LEFT": true, "SWIPE_RIGHT": true, "HOME": true, "BACK": true, "WAIT": true, "DONE": true, "OPEN": true}

// Result is one /act answer. Pixels are those of the image that was sent.
type Result struct {
	Op          string    `json:"op"`
	OpProb      float64   `json:"op_prob"`
	Step        string    `json:"step"`
	StepProb    *float64  `json:"step_prob"`
	StepText    *string   `json:"step_text"`
	Box         []float64 `json:"box"`
	Point       *Point    `json:"point"`
	PresentProb *float64  `json:"present_prob"`
	Confidence  *float64  `json:"confidence"`
	LatencyMs   float64   `json:"latency_ms"`
	Plan        *string   `json:"plan"`
	Balance     *float64  `json:"balanceMicroUsd"`
	FreeCredit  *float64  `json:"freeCreditMicroUsd"`
}

type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

var ErrInvalid = errors.New("invalid_answer")

func probOK(p *float64) bool { return p == nil || (*p >= 0 && *p <= 1 && !math.IsNaN(*p)) }

// Read parses and checks one answer; anything malformed is ErrInvalid.
func Read(body []byte) (Result, error) {
	var r Result
	if json.Unmarshal(body, &r) != nil || !ops[r.Op] || r.OpProb < 0 || r.OpProb > 1 || r.Step == "" && r.Op != "DONE" {
		return Result{}, ErrInvalid
	}
	if r.Box != nil && len(r.Box) != 4 || !probOK(r.PresentProb) || !probOK(r.Confidence) || !probOK(r.StepProb) {
		return Result{}, ErrInvalid
	}
	return r, nil
}

func (r Result) Text() string {
	if r.StepText == nil {
		return ""
	}
	return *r.StepText
}

// Decision is what the loop does with one answer.
type Decision struct {
	Kind      string // tap, swipe, back, type, open, done, handback
	X, Y      float64
	Direction string // up, down, left, right
	Reason    string // handback: home, wait, unsure, offscreen, lost
}

// AutoMinOpProb is the op_prob a TAP, swipe or Back needs to run without handing back (set with the model).
const AutoMinOpProb = 0.7
const presentThreshold = 0.5

func Decide(r Result, threshold float64) Decision {
	switch {
	case r.Op == "DONE" || r.Step == "done":
		return Decision{Kind: "done"}
	case r.Step == "other":
		return Decision{Kind: "handback", Reason: "lost"}
	case r.Op == "TYPE":
		return Decision{Kind: "type"}
	case r.Op == "OPEN":
		return Decision{Kind: "open"}
	case r.OpProb < threshold:
		return Decision{Kind: "handback", Reason: "unsure"}
	case r.Op == "HOME":
		return Decision{Kind: "handback", Reason: "home"}
	case r.Op == "WAIT":
		return Decision{Kind: "handback", Reason: "wait"}
	case r.Op == "BACK":
		return Decision{Kind: "back"}
	case strings.HasPrefix(r.Op, "SWIPE_"):
		return Decision{Kind: "swipe", Direction: strings.ToLower(r.Op[6:])}
	}
	if r.Point == nil || r.PresentProb == nil || *r.PresentProb < presentThreshold {
		return Decision{Kind: "handback", Reason: "offscreen"}
	}
	return Decision{Kind: "tap", X: r.Point.X, Y: r.Point.Y}
}

// Action is an action as the model reads it in its history: taps in 0-1000 of the image.
type Action struct {
	Action    string `json:"action"`
	X         *int   `json:"x,omitempty"`
	Y         *int   `json:"y,omitempty"`
	Direction string `json:"direction,omitempty"`
	Text      string `json:"text,omitempty"`
	App       string `json:"app,omitempty"`
}

func Tap(x, y, width, height float64) Action {
	n := func(v, size float64) *int { i := int(math.Min(1000, math.Max(0, math.Round(v/size*1000)))); return &i }
	return Action{Action: "tap", X: n(x, width), Y: n(y, height)}
}

// HistoryLine is one line of the model's history: the JSON action and what happened to the screen.
func HistoryLine(a Action, changed *bool) string {
	var parts []string
	parts = append(parts, fmt.Sprintf(`"action": %q`, a.Action))
	if a.X != nil {
		parts = append(parts, fmt.Sprintf(`"x": %d`, *a.X), fmt.Sprintf(`"y": %d`, *a.Y))
	}
	if a.Direction != "" {
		parts = append(parts, fmt.Sprintf(`"direction": %q`, a.Direction))
	}
	if a.Action == "type" {
		parts = append(parts, `"text": `+jsonString(a.Text))
	}
	if a.Action == "open" {
		parts = append(parts, `"app": `+jsonString(a.App))
	}
	outcome := "unknown"
	if changed != nil {
		outcome = map[bool]string{true: "screen changed", false: "screen did NOT change"}[*changed]
	}
	return "{" + strings.Join(parts, ", ") + "} -> " + outcome
}

func jsonString(s string) string { b, _ := json.Marshal(s); return string(b) }

// HistoryText is what the model gets: the last five lines, oldest first, or "" before the first action.
func HistoryText(lines []string) string {
	if len(lines) > 5 {
		lines = lines[len(lines)-5:]
	}
	return strings.Join(lines, "\n")
}

var numbered = regexp.MustCompile(`^\d+[.)、]\s*`)

// PlanLines splits a plan into one action per line, without numbers.
func PlanLines(plan string) []string {
	var out []string
	for _, line := range strings.Split(plan, "\n") {
		if line = strings.TrimSpace(numbered.ReplaceAllString(strings.TrimSpace(line), "")); line != "" {
			out = append(out, line)
		}
	}
	return out
}

// FormatPlan numbers the lines the way the model was trained on them.
func FormatPlan(lines []string) string {
	var b strings.Builder
	for i, line := range lines {
		if i > 0 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "%d. %s", i+1, line)
	}
	return b.String()
}

// ShouldReplan: the model is lost, or the screen did not change twice in a row.
func ShouldReplan(d Decision, unchangedInARow int) bool {
	return d.Kind == "handback" && d.Reason == "lost" || unchangedInARow >= 2
}
