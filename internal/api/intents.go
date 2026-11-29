package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/url"
)

// Schedule is when a saved intent runs (the same shapes /app writes): daily {time}, weekly {time, days 0-6 with
// 0 = Sunday}, or interval {minutes, at least 5}.
type Schedule struct {
	Kind    string `json:"kind"`
	Time    string `json:"time,omitempty"`
	Days    []int  `json:"days,omitempty"`
	Minutes int    `json:"minutes,omitempty"`
}

// Intent is a saved task, shared with /app.
type Intent struct {
	ID        string    `json:"id,omitempty"`
	Title     string    `json:"title"`
	Goal      string    `json:"goal"`
	Steps     *string   `json:"steps"`
	Platform  string    `json:"platform"`
	Schedule  *Schedule `json:"schedule"`
	Enabled   bool      `json:"enabled"`
	UpdatedAt string    `json:"updatedAt,omitempty"`
}

func (c *Client) Intents(ctx context.Context) ([]Intent, error) {
	var out struct{ Intents []Intent }
	return out.Intents, c.do(ctx, "GET", "/api/intents", nil, &out)
}

// SaveIntent creates (no ID) or replaces an intent.
func (c *Client) SaveIntent(ctx context.Context, in Intent) (Intent, error) {
	if in.ID == "" {
		b := make([]byte, 16)
		rand.Read(b)
		in.ID = hex.EncodeToString(b)
	}
	if in.Platform == "" {
		in.Platform = "any"
	}
	body := map[string]any{"title": in.Title, "goal": in.Goal, "steps": in.Steps, "platform": in.Platform, "schedule": in.Schedule, "enabled": in.Enabled}
	var out struct{ Intent Intent }
	return out.Intent, c.do(ctx, "PUT", "/api/intents/"+url.PathEscape(in.ID), body, &out)
}

func (c *Client) DeleteIntent(ctx context.Context, id string) error {
	return c.do(ctx, "DELETE", "/api/intents/"+url.PathEscape(id), nil, nil)
}
