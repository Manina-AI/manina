// Package api talks to Manina: the signed-in account (a Firebase session handed over by the browser at login),
// the planner and /act the web Playground uses, and the intents /app keeps.
package api

import (
	"errors"
	"os"
	"strings"
)

// Env is where an account lives: the site (login page) and the API Worker behind it. The CLI calls the Worker
// directly, with the account's token, like the site's proxy does.
type Env struct {
	Name string `json:"name"`
	Site string `json:"site"`
	API  string `json:"api"`
}

var envs = map[string]Env{
	"live":    {Name: "live", Site: "https://manina.ai", API: "https://api.manina.ai"},
	"sandbox": {Name: "sandbox", Site: "https://payments-review.handsy-payments-preview.pages.dev", API: "https://handsy-ai-payments-sandbox.henry-ee1.workers.dev"},
}

// EnvNamed: "live" (default), "sandbox", or MANINA_SITE + MANINA_API for anything else.
func EnvNamed(name string) (Env, error) {
	if site, api := os.Getenv("MANINA_SITE"), os.Getenv("MANINA_API"); site != "" && api != "" {
		return Env{Name: "custom", Site: strings.TrimRight(site, "/"), API: strings.TrimRight(api, "/")}, nil
	}
	if name == "" {
		name = "live"
	}
	if e, ok := envs[name]; ok {
		return e, nil
	}
	return Env{}, errors.New("unknown --env: use live or sandbox")
}
