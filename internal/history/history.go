// Package history keeps every run on this computer only (runs.jsonl in the config dir), like the Playground keeps
// them in the browser. Screenshots are not kept.
package history

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"

	"manina.ai/cli/internal/api"
	"manina.ai/cli/internal/run"
)

func path() string { d, _ := api.Dir(); return filepath.Join(d, "runs.jsonl") }

func Save(r *run.Result) error {
	f, err := os.OpenFile(path(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	return json.NewEncoder(f).Encode(r)
}

// List is every run, newest first.
func List() ([]run.Result, error) {
	f, err := os.Open(path())
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []run.Result
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 16<<20)
	for sc.Scan() {
		var r run.Result
		if json.Unmarshal(sc.Bytes(), &r) == nil {
			out = append([]run.Result{r}, out...)
		}
	}
	return out, sc.Err()
}
