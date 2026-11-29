// Package device is the phone a task runs on: an Android phone over adb, or an iPhone through an ESP32 Agent board
// (the esp32agent code in third_party). Coordinates are the frame's own pixels.
package device

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// ErrUnsupported: this phone can't do it; the run hands the step back.
var ErrUnsupported = errors.New("not supported on this phone")

type Device interface {
	Name() string
	ID() string                                // stable per phone, for the run lock
	Frame(ctx context.Context) ([]byte, error) // PNG or JPEG of the screen now
	Tap(ctx context.Context, x, y int) error
	Swipe(ctx context.Context, direction string, w, h int) error // "up" moves the content up
	Back(ctx context.Context) error
	Home(ctx context.Context) error
	Type(ctx context.Context, text string) error
	Open(ctx context.Context, app string) error
}

// Info is one phone this computer can reach.
type Info struct {
	ID       string `json:"id"`
	Platform string `json:"platform"` // android, iphone
	Name     string `json:"name,omitempty"`
	State    string `json:"state,omitempty"`
}

// List finds Android phones (adb) and ESP32 Agent boards (only when iphone is asked for: it starts the daemon).
func List(ctx context.Context, withBoards bool) ([]Info, []string) {
	var out []Info
	var problems []string
	phones, err := adbDevices(ctx)
	if err != nil {
		problems = append(problems, "android: "+err.Error())
	}
	out = append(out, phones...)
	if withBoards {
		boards, err := boardDevices()
		if err != nil {
			problems = append(problems, "iphone: "+err.Error())
		}
		out = append(out, boards...)
	}
	return out, problems
}

// Open picks the phone: "android[:SERIAL]", "iphone[:BOARD]", or "" for the only Android phone, else the board.
func Pick(ctx context.Context, spec string) (Device, error) {
	kind, id, _ := strings.Cut(spec, ":")
	switch kind {
	case "android":
		return openAndroid(ctx, id)
	case "iphone":
		return openIPhone(id)
	case "":
		phones, _ := adbDevices(ctx)
		ready := 0
		for _, p := range phones {
			if p.State == "device" {
				ready++
			}
		}
		if ready > 0 {
			return openAndroid(ctx, "")
		}
		return openIPhone("")
	}
	return nil, fmt.Errorf("unknown phone %q: use android[:SERIAL] or iphone[:BOARD]", spec)
}

// Source names the kind of phone the way run records do: "iphone" for an ESP32 Agent board, "adb" for Android.
func Source(d Device) string {
	if _, ok := d.(*iphone); ok {
		return "iphone"
	}
	return "adb"
}
