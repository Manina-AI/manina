package api

import (
	"context"
	"net/url"
)

// RunStep is one step of a run record, the shape /account's History shows (the same as the web Playground's).
type RunStep struct {
	Op         string   `json:"op"`
	Text       string   `json:"text"`
	Confidence *float64 `json:"confidence"`
	Ms         int      `json:"ms"`
	By         string   `json:"by,omitempty"`
}

// Run is one run's record, synced to the account so /account's History lists CLI runs next to browser ones.
type Run struct {
	ID         string    `json:"id"`
	At         string    `json:"at"`
	Goal       string    `json:"goal"`
	Source     string    `json:"source"` // adb, iphone
	Planner    string    `json:"planner"`
	Plan       *string   `json:"plan"`
	Status     string    `json:"status"` // idle, needs, done, error
	StatusText string    `json:"statusText"`
	Seconds    float64   `json:"seconds"`
	Steps      []RunStep `json:"steps"`
	Runner     string    `json:"runner"`
	Host       string    `json:"host,omitempty"`
	IntentID   string    `json:"intentId,omitempty"`
}

// SaveRun creates or replaces a run record (PUT /api/runs/:id).
func (c *Client) SaveRun(ctx context.Context, r Run) error {
	return c.do(ctx, "PUT", "/api/runs/"+url.PathEscape(r.ID), r, nil)
}
