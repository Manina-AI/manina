package device

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"manina.ai/cli/internal/act"
)

// adbKeyboard (open source, github.com/senzhk/ADBKeyBoard) types any text sent by broadcast; `input text` is ASCII only.
const adbKeyboard = "com.android.adbkeyboard/.AdbIME"

type android struct{ serial, model string }

func adb(ctx context.Context, serial string, args ...string) ([]byte, error) {
	if serial != "" {
		args = append([]string{"-s", serial}, args...)
	}
	cmd := exec.CommandContext(ctx, "adb", args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if errors.Is(err, exec.ErrNotFound) {
		return nil, errors.New("adb not found: install Android platform-tools (brew install android-platform-tools)")
	}
	if err != nil {
		return out, fmt.Errorf("adb %s: %v %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return out, nil
}

var deviceLine = regexp.MustCompile(`^(\S+)\s+(device|unauthorized|offline|no permissions)\b(.*)$`)
var modelField = regexp.MustCompile(`model:(\S+)`)

func adbDevices(ctx context.Context) ([]Info, error) {
	out, err := adb(ctx, "", "devices", "-l")
	if err != nil {
		return nil, err
	}
	var list []Info
	for _, line := range strings.Split(string(out), "\n") {
		m := deviceLine.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil {
			continue
		}
		name := ""
		if mm := modelField.FindStringSubmatch(m[3]); mm != nil {
			name = strings.ReplaceAll(mm[1], "_", " ")
		}
		list = append(list, Info{ID: m[1], Platform: "android", Name: name, State: m[2]})
	}
	return list, nil
}

func openAndroid(ctx context.Context, serial string) (Device, error) {
	phones, err := adbDevices(ctx)
	if err != nil {
		return nil, err
	}
	var ready []Info
	for _, p := range phones {
		if p.State == "device" && (serial == "" || p.ID == serial) {
			ready = append(ready, p)
		}
		if p.ID == serial && p.State == "unauthorized" {
			return nil, errors.New("this computer isn't allowed yet: unlock the phone and tap Allow on the USB debugging prompt")
		}
	}
	switch {
	case len(ready) == 0 && serial != "":
		return nil, fmt.Errorf("no Android phone %s", serial)
	case len(ready) == 0:
		return nil, errors.New("no Android phone: plug it in with USB debugging on (Settings > Developer options)")
	case len(ready) > 1:
		return nil, errors.New("several Android phones: pick one with --phone android:SERIAL (see `manina devices`)")
	}
	return &android{serial: ready[0].ID, model: ready[0].Name}, nil
}

func (a *android) ID() string   { return "android-" + a.serial }
func (a *android) Name() string { return strings.TrimSpace("Android " + a.model) }

func (a *android) shell(ctx context.Context, args ...string) error {
	_, err := adb(ctx, a.serial, append([]string{"shell"}, args...)...)
	return err
}

func (a *android) Frame(ctx context.Context) ([]byte, error) {
	out, err := adb(ctx, a.serial, "exec-out", "screencap", "-p")
	if err != nil {
		return nil, err
	}
	// Some phones print linker warnings before the image.
	if i := bytes.Index(out, []byte("\x89PNG\r\n\x1a\n")); i >= 0 {
		return out[i:], nil
	}
	return nil, errors.New("screencap did not return a PNG (is the screen secure, or the phone locked?)")
}

func (a *android) Tap(ctx context.Context, x, y int) error {
	return a.shell(ctx, "input", "tap", fmt.Sprint(x), fmt.Sprint(y))
}

func (a *android) Swipe(ctx context.Context, direction string, w, h int) error {
	p, ok := swipePath(direction, w, h)
	if !ok {
		return fmt.Errorf("unknown direction %q", direction)
	}
	return a.shell(ctx, "input", "swipe", fmt.Sprint(p[0]), fmt.Sprint(p[1]), fmt.Sprint(p[2]), fmt.Sprint(p[3]), "320")
}

func (a *android) Back(ctx context.Context) error {
	return a.shell(ctx, "input", "keyevent", "KEYCODE_BACK")
}
func (a *android) Home(ctx context.Context) error {
	return a.shell(ctx, "input", "keyevent", "KEYCODE_HOME")
}

var plain = regexp.MustCompile(`^[\x20-\x7e]+$`)
var shellSpecial = regexp.MustCompile("[\\\\'\"`$&|;<>()*?!#~{}\\[\\]^]")

func (a *android) Type(ctx context.Context, text string) error {
	if text == "" {
		return nil
	}
	if plain.MatchString(text) {
		escaped := strings.ReplaceAll(shellSpecial.ReplaceAllStringFunc(text, func(c string) string { return `\` + c }), " ", "%s")
		return a.shell(ctx, "input", "text", escaped)
	}
	// Chinese, emoji: through ADBKeyBoard, then back to the keyboard the person had.
	list, err := adb(ctx, a.serial, "shell", "ime", "list", "-s")
	if err != nil || !strings.Contains(string(list), adbKeyboard) {
		return errors.New("typing non-ASCII text needs ADBKeyBoard on the phone (github.com/senzhk/ADBKeyBoard)")
	}
	before, _ := adb(ctx, a.serial, "shell", "settings", "get", "secure", "default_input_method")
	if err := a.shell(ctx, "ime", "set", adbKeyboard); err != nil {
		return err
	}
	time.Sleep(300 * time.Millisecond)
	err = a.shell(ctx, "am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", base64.StdEncoding.EncodeToString([]byte(text)))
	if prev := strings.TrimSpace(string(before)); prev != "" && prev != adbKeyboard && prev != "null" {
		time.Sleep(300 * time.Millisecond)
		a.shell(ctx, "ime", "set", prev)
	}
	return err
}

func (a *android) Open(ctx context.Context, app string) error {
	pkgs := act.AppPackages(app)
	if len(pkgs) == 0 {
		return ErrUnsupported
	}
	var err error
	for _, pkg := range pkgs {
		if err = a.shell(ctx, "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"); err == nil {
			return nil
		}
	}
	return err
}
