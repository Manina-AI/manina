package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"manina.ai/cli/internal/act"
)

// Version is set at build time.
var Version = "dev"

// Error is a refused call, with what the person can do about it.
type Error struct {
	Status int
	Kind   string // signin, topup, limit, soon, input, unavailable
}

func (e *Error) Error() string {
	switch e.Kind {
	case "signin":
		return "signed out: run `manina login`"
	case "topup":
		return "out of credit: top up at " + "manina.ai/account"
	case "limit":
		return "the planner is out for today (2,000 plans a day); write the steps with --steps"
	case "soon":
		return "Run a task isn't open on this account yet"
	case "input":
		return "the request was refused as malformed"
	}
	return fmt.Sprintf("Manina is unavailable right now (%d)", e.Status)
}

type Client struct {
	S    *Session
	HTTP *http.Client
}

func New(s *Session) *Client { return &Client{S: s, HTTP: &http.Client{Timeout: 30 * time.Second}} }

func (c *Client) do(ctx context.Context, method, path string, body any, into any) error {
	tok, err := c.S.Token(ctx)
	if err != nil {
		return err
	}
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequestWithContext(ctx, method, c.S.Env.API+path, r)
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("User-Agent", "manina-cli/"+Version)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if res.StatusCode >= 300 {
		kind := map[int]string{401: "signin", 402: "topup", 429: "limit", 404: "soon", 400: "input", 413: "input", 409: "limit"}[res.StatusCode]
		if kind == "" {
			kind = "unavailable"
		}
		return &Error{Status: res.StatusCode, Kind: kind}
	}
	if raw, ok := into.(*[]byte); ok {
		*raw = data
		return nil
	}
	if into != nil {
		return json.Unmarshal(data, into)
	}
	return nil
}

// Account is the part of GET /api/account the CLI shows.
func (c *Client) Account(ctx context.Context) (map[string]any, error) {
	var out map[string]any
	return out, c.do(ctx, "GET", "/api/account", nil, &out)
}

// Ask is one planner question: plan, replan, type or open.
type Ask struct {
	Kind    string `json:"kind"`
	Plan    string `json:"plan,omitempty"`
	History string `json:"history,omitempty"`
	Step    string `json:"step,omitempty"`
}

// Plan asks the planner (Qwen on our key, free up to 2,000 calls a day): numbered steps for plan/replan, the text
// to type, or the app to open.
func (c *Client) Plan(ctx context.Context, goal, image, runID string, ask Ask) (string, error) {
	body := map[string]any{"image": image, "goal": goal, "kind": ask.Kind, "run_id": runID}
	if ask.Kind != "plan" {
		body["plan"], body["history"] = ask.Plan, nullable(ask.History)
	}
	if ask.Kind == "type" || ask.Kind == "open" {
		body["step"] = nullable(ask.Step)
	}
	var out struct {
		Plan []any  `json:"plan"`
		Text string `json:"text"`
		App  string `json:"app"`
	}
	if err := c.do(ctx, "POST", "/api/playground/plan", body, &out); err != nil {
		return "", err
	}
	switch ask.Kind {
	case "type":
		return out.Text, nil
	case "open":
		return out.App, nil
	}
	var lines []string
	for _, l := range out.Plan {
		if s, ok := l.(string); ok {
			lines = append(lines, s)
		}
	}
	plan := act.FormatPlan(act.PlanLines(joinLines(lines)))
	if plan == "" {
		return "", &Error{Kind: "unavailable"}
	}
	return plan, nil
}

// Act asks Manina for the next action on this screen.
func (c *Client) Act(ctx context.Context, goal, image, plan, history, runID string) (act.Result, error) {
	var raw []byte
	body := map[string]any{"image": image, "goal": goal, "plan": nullable(plan), "history": nullable(history), "run_id": runID}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := c.do(ctx, "POST", "/api/playground/act", body, &raw); err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return act.Result{}, &Error{Kind: "unavailable"}
		}
		return act.Result{}, err
	}
	return act.Read(raw)
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func joinLines(lines []string) string {
	var b bytes.Buffer
	for _, l := range lines {
		b.WriteString(l)
		b.WriteByte('\n')
	}
	return b.String()
}

// Located is one Manina Locate answer: where the element is on the image sent, and how sure.
type Located struct {
	Point       act.Point `json:"point"`
	OnScreen    bool      `json:"on_screen"`
	PresentProb float64   `json:"present_prob"`
}

// Locate finds one element on a screen (billed like the Playground's Find: one call).
func (c *Client) Locate(ctx context.Context, image, text, runID string) (Located, error) {
	var out Located
	body := map[string]any{"image": image, "text": text}
	if runID != "" {
		body["run_id"] = runID
	}
	return out, c.do(ctx, "POST", "/api/playground/locate", body, &out)
}
