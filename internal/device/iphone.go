package device

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"manina.ai/cli/internal/shot"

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
	locate Locator
}

// Locator finds an element on a frame (Manina Locate): device pixels, and whether it is there.
type Locator func(ctx context.Context, frame []byte, text string) (x, y int, found bool, err error)

// SetLocator lets an iPhone open apps (it checks Spotlight's results before tapping one).
func SetLocator(d Device, l Locator) {
	if p, ok := d.(*iphone); ok {
		p.locate = l
	}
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
		return errors.New(boardHint(r.Error))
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

// io runs one board command, once more after a moment when it fails (a Bluetooth HID report can fail right after
// mirroring comes back).
func (p *iphone) io(cmd string, req daemon.Request) error {
	req.Cmd, req.Device = cmd, p.board
	err := call(p.client, req, nil)
	if err != nil {
		time.Sleep(800 * time.Millisecond)
		err = call(p.client, req, nil)
	}
	return err
}

// send is one raw board command (the iOS app's own moves); the daemon forgets the pointer position afterwards.
func (p *iphone) send(cmd string) error {
	return call(p.client, daemon.Request{Cmd: "send", Device: p.board, Text: cmd}, nil)
}

func (p *iphone) Frame(ctx context.Context) ([]byte, error) {
	var r struct {
		Data struct {
			Data          string
			Width, Height int
			Stale         bool
		} `json:"data"`
	}
	// Half size: the model sees 540 wide anyway, and a smaller JPEG is quicker to make and move. Taps and swipes
	// are scaled back to full-size pixels, which the daemon's io commands take.
	if err := call(p.client, daemon.Request{Cmd: "screenshot", Device: p.board, Format: "jpeg", Quality: 90, Scale: frameScale}, &r); err != nil {
		return nil, err
	}
	if r.Data.Stale {
		return nil, errors.New("the iPhone's screen mirroring is frozen: on the iPhone stop Screen Mirroring and pick the board again")
	}
	p.w, p.h = int(float64(r.Data.Width)/frameScale), int(float64(r.Data.Height)/frameScale)
	b, err := base64.StdEncoding.DecodeString(r.Data.Data)
	if err == nil {
		p.debug("frame", b)
	}
	return b, err
}

const frameScale = 0.5

func full(v int) float64 { return float64(v) / frameScale }

// debug saves a frame the CLI looked at by itself (Spotlight) into MANINA_DEBUG.
func (p *iphone) debug(name string, b []byte) {
	if dir := os.Getenv("MANINA_DEBUG"); dir != "" && name != "frame" {
		os.WriteFile(fmt.Sprintf("%s/%s-%s.jpg", dir, time.Now().Format("150405.000"), name), b, 0o600)
	}
}

// Tap aims: the daemon finds the pointer on screen and corrects before it taps (calibration drifts after a
// mirroring restart). x, y are pixels of the frame Frame returned.
func (p *iphone) Tap(ctx context.Context, x, y int) error {
	return p.io("tap", daemon.Request{Pts: []float64{full(x), full(y)}, Aim: true})
}

func (p *iphone) Swipe(ctx context.Context, direction string, w, h int) error {
	s, ok := swipePath(direction, w, h)
	if !ok {
		return ErrUnsupported
	}
	return p.io("swipe", daemon.Request{Pts: []float64{full(s[0]), full(s[1]), full(s[2]), full(s[3])}})
}

// Back: iOS has no Back key; a flick in from the left edge works in most apps.
func (p *iphone) Back(ctx context.Context) error {
	if p.w == 0 {
		return ErrUnsupported
	}
	return p.io("swipe", daemon.Request{Pts: []float64{2, float64(p.h) * 0.45, float64(p.w) * 0.7, float64(p.h) * 0.45}})
}

// Home: a flick up from the home bar, the way the iOS app does it (the HOME button is not a Home key over
// Bluetooth HID). Relative mouse moves from the top-left corner, measured on the board.
func (p *iphone) Home(ctx context.Context) error {
	before, _ := p.Frame(ctx)
	for _, c := range []string{"home", "move 185 1059", "move 0 107", "flick 0 -913 20"} {
		if err := p.send(c); err != nil {
			return err
		}
	}
	// Wait until the screen has changed (the app closed) and settled, at most 3 s: cmd+space right after works
	// only once the Home Screen is in front.
	time.Sleep(700 * time.Millisecond)
	for end := time.Now().Add(3 * time.Second); before != nil && time.Now().Before(end); time.Sleep(300 * time.Millisecond) {
		now, err := p.Frame(ctx)
		if err != nil || !bytes.Equal(now, before) && changed(before, now) {
			break
		}
	}
	return nil
}

// changed: did two frames differ (the same check the run uses after each action)?
func changed(a, b []byte) bool {
	sa, err1 := shot.Make(a)
	sb, err2 := shot.Make(b)
	return err1 != nil || err2 != nil || shot.Changed(sa, sb)
}

// Type: ASCII; Chinese is typed as pinyin by the board.
func (p *iphone) Type(ctx context.Context, text string) error {
	return p.io("text", daemon.Request{Text: text})
}

// Open: Spotlight from the Home Screen, the app's name as the phone shows it, then a tap on the app in the results,
// found by Manina Locate. Never Enter blind: with no app in the results Enter opens a web search. Tried twice.
func (p *iphone) Open(ctx context.Context, name string) error {
	if p.locate == nil {
		return ErrUnsupported
	}
	shown := iosAppName(name)
	var err error
	for try := 0; try < 2; try++ {
		if err = p.openOnce(ctx, shown); err == nil {
			return nil
		}
		p.io("keys", daemon.Request{Text: "esc"})
	}
	return err
}

func (p *iphone) openOnce(ctx context.Context, shown string) error {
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
	if err := p.Type(ctx, shown); err != nil {
		return err
	}
	time.Sleep(800 * time.Millisecond)
	frame, err := p.Frame(ctx)
	if err != nil {
		return err
	}
	p.debug("spotlight", frame)
	x, y, found, err := p.locate(ctx, frame, fmt.Sprintf("the %s app icon in the search results", shown))
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("%w: no app called %q in Spotlight", ErrUnsupported, shown)
	}
	return p.Tap(ctx, x, y)
}

// boardHint: a lost link usually means the ESP32 Agent app (or another tool) took the board, which drops the CLI.
func boardHint(msg string) string {
	for _, k := range []string{"dropped the link", "session lost", "not connected"} {
		if strings.Contains(msg, k) {
			return msg + " (if the ESP32 Agent app or another tool is driving the board, stop it, wait a minute and try again)"
		}
	}
	return msg
}
