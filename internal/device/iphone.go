package device

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"

	"manina.ai/cli/third_party/esp32agent/app"
	"manina.ai/cli/third_party/esp32agent/config"
	"manina.ai/cli/third_party/esp32agent/daemon"
)

// swipePath is a swipe across the middle of the screen: x1, y1, x2, y2. "up" moves the content up.
func swipePath(direction string, w, h int) ([4]int, bool) {
	f := map[string][4]float64{"up": {0.5, 0.72, 0.5, 0.3}, "down": {0.5, 0.3, 0.5, 0.72}, "left": {0.8, 0.5, 0.2, 0.5}, "right": {0.2, 0.5, 0.8, 0.5}}[direction]
	if f == [4]float64{} {
		return [4]int{}, false
	}
	return [4]int{int(f[0] * float64(w)), int(f[1] * float64(h)), int(f[2] * float64(w)), int(f[3] * float64(h))}, true
}

// iphone drives an iPhone through the ESP32 Agent board, via the esp32agent daemon (the same one `manina iphone`
// and the esp32agent CLI start; pairing and calibration are shared).
type iphone struct {
	board  string
	client *daemon.Client
	w, h   int
}

func boardClient() (*daemon.Client, error) {
	dir, err := config.Dir()
	if err != nil {
		return nil, err
	}
	return &daemon.Client{Dir: dir, Version: app.Version}, nil
}

func boardDevices() ([]Info, error) {
	c, err := boardClient()
	if err != nil {
		return nil, err
	}
	var r struct {
		Data []struct {
			ID        string `json:"id"`
			Name      string `json:"name"`
			Paired    bool   `json:"paired"`
			Connected bool   `json:"connected"`
		} `json:"data"`
	}
	if err := call(c, daemon.Request{Cmd: "devices"}, &r); err != nil {
		return nil, err
	}
	var out []Info
	for _, d := range r.Data {
		state := "unpaired"
		if d.Connected {
			state = "connected"
		} else if d.Paired {
			state = "paired"
		}
		out = append(out, Info{ID: d.ID, Platform: "iphone", Name: d.Name, State: state})
	}
	return out, nil
}

func call(c *daemon.Client, req daemon.Request, into any) error {
	line, err := c.Call(req)
	if err != nil {
		return err
	}
	var r daemon.Response
	if err := json.Unmarshal(line, &r); err != nil {
		return errors.New("bad response from the esp32agent daemon")
	}
	if r.Status != "ok" {
		return errors.New(r.Error)
	}
	if into != nil {
		return json.Unmarshal(line, into)
	}
	return nil
}

func openIPhone(board string) (Device, error) {
	c, err := boardClient()
	if err != nil {
		return nil, err
	}
	return &iphone{board: board, client: c}, nil
}

func (p *iphone) ID() string   { return "iphone-" + p.board }
func (p *iphone) Name() string { return "iPhone (ESP32 Agent)" }

func (p *iphone) io(cmd string, req daemon.Request) error {
	req.Cmd, req.Device = cmd, p.board
	return call(p.client, req, nil)
}

func (p *iphone) Frame(ctx context.Context) ([]byte, error) {
	var r struct {
		Data struct {
			Data          string
			Width, Height int
			Warning       string
		} `json:"data"`
	}
	if err := call(p.client, daemon.Request{Cmd: "screenshot", Device: p.board, Format: "jpeg", Quality: 90}, &r); err != nil {
		return nil, err
	}
	p.w, p.h = r.Data.Width, r.Data.Height
	return base64.StdEncoding.DecodeString(r.Data.Data)
}

// Coordinates are pixels of the full-size screenshot, as esp32agent's io commands take them.
func (p *iphone) Tap(ctx context.Context, x, y int) error {
	return p.io("tap", daemon.Request{Pts: []float64{float64(x), float64(y)}})
}

func (p *iphone) Swipe(ctx context.Context, direction string, w, h int) error {
	s, ok := swipePath(direction, w, h)
	if !ok {
		return ErrUnsupported
	}
	return p.io("swipe", daemon.Request{Pts: []float64{float64(s[0]), float64(s[1]), float64(s[2]), float64(s[3])}})
}

// Back: iOS has no Back key; a flick in from the left edge works in most apps.
func (p *iphone) Back(ctx context.Context) error {
	if p.w == 0 {
		return ErrUnsupported
	}
	return p.io("swipe", daemon.Request{Pts: []float64{2, float64(p.h) * 0.45, float64(p.w) * 0.7, float64(p.h) * 0.45}})
}

func (p *iphone) Home(ctx context.Context) error { return p.io("button", daemon.Request{Text: "HOME"}) }

// Type: ASCII; Chinese is typed as pinyin by the board.
func (p *iphone) Type(ctx context.Context, text string) error {
	return p.io("text", daemon.Request{Text: text})
}

// Open: Spotlight from the Home Screen, then the app's name and Enter.
func (p *iphone) Open(ctx context.Context, name string) error {
	if err := p.Home(ctx); err != nil {
		return err
	}
	// cmd+space works only from the Home Screen; Spotlight brings back the last query, so clear it first.
	for _, k := range []string{"cmd+space", "cmd+a", "backspace"} {
		if err := p.io("keys", daemon.Request{Text: k}); err != nil {
			return err
		}
		time.Sleep(400 * time.Millisecond)
	}
	if err := p.Type(ctx, name); err != nil {
		return err
	}
	return p.io("keys", daemon.Request{Text: "enter"})
}
