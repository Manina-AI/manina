package run

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"manina.ai/cli/internal/api"
)

// phone is a fake phone whose screen never changes; it counts what it was asked to do.
type phone struct{ taps, swipes int32 }

func (p *phone) Name() string { return "test phone" }
func (p *phone) ID() string   { return "test" }
func (p *phone) Frame(context.Context) ([]byte, error) {
	var b bytes.Buffer
	png.Encode(&b, image.NewGray(image.Rect(0, 0, 540, 1170)))
	return b.Bytes(), nil
}
func (p *phone) Tap(context.Context, int, int) error            { atomic.AddInt32(&p.taps, 1); return nil }
func (p *phone) Swipe(context.Context, string, int, int) error { atomic.AddInt32(&p.swipes, 1); return nil }
func (p *phone) Back(context.Context) error                    { return nil }
func (p *phone) Home(context.Context) error                    { return nil }
func (p *phone) Type(context.Context, string) error            { return nil }
func (p *phone) Open(context.Context, string) error            { return nil }

// With --yes, a target the model says isn't on screen used to "continue" as if the person had done it, 13 times
// in a real run (MIUI, 关于手机 below the fold), until --max-steps. Now it replans once, then ends as "needs".
func TestYesNeverAnswersForThePerson(t *testing.T) {
	var plans int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/plan") {
			atomic.AddInt32(&plans, 1)
			json.NewEncoder(w).Encode(map[string]any{"plan": []string{"打开设置", "点关于手机"}})
			return
		}
		low, text := 0.1, "点关于手机"
		json.NewEncoder(w).Encode(map[string]any{"op": "TAP", "op_prob": 0.95, "step": "tap", "step_text": text, "point": nil, "present_prob": low, "confidence": low, "latency_ms": 300})
	}))
	defer srv.Close()
	p := &phone{}
	r := Do(context.Background(), api.NewFake(srv.URL), p, Options{Goal: "Open About phone", MaxSteps: 15, Yes: true})
	if r.Status != "needs" || len(r.Steps) > 3 {
		t.Fatalf("status %s after %d steps; want needs within 3", r.Status, len(r.Steps))
	}
	if p.taps != 0 || plans != 2 {
		t.Fatalf("taps %d plans %d; want no blind tap and one replan", p.taps, plans)
	}
	for _, s := range r.Steps {
		if s.By == "you" {
			t.Fatal("a step was marked as done by the person, who wasn't asked")
		}
	}
}
