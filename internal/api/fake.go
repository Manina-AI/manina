package api

import "time"

// NewFake is a client for tests: it talks to base (an httptest server) with a fixed token, no sign-in.
func NewFake(base string) *Client {
	s := &Session{Env: Env{Name: "test", API: base}, idToken: "test", expires: time.Now().Add(time.Hour)}
	return New(s)
}
