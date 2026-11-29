package schedule

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"manina.ai/cli/internal/api"
)

const label = "ai.manina.schedule"

// Install keeps `manina schedule run` going in the background: a launchd agent on macOS, a systemd user unit on
// Linux. It starts at login and restarts if it stops.
func Install() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	exe, _ = filepath.EvalSymlinks(exe)
	dir, _ := api.Dir()
	logFile := filepath.Join(dir, "schedule.log")
	home, _ := os.UserHomeDir()
	path := os.Getenv("PATH")
	// The service reads the same config dir as this shell (a custom MANINA_CONFIG_DIR included).
	envXML, envUnit := "<key>PATH</key><string>"+xmlEscape(path)+"</string>", "Environment=PATH="+path+"\n"
	if d := os.Getenv("MANINA_CONFIG_DIR"); d != "" {
		envXML += "<key>MANINA_CONFIG_DIR</key><string>" + xmlEscape(d) + "</string>"
		envUnit += "Environment=MANINA_CONFIG_DIR=" + d + "\n"
	}
	switch runtime.GOOS {
	case "darwin":
		plist := filepath.Join(home, "Library", "LaunchAgents", label+".plist")
		body := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>%s</string>
  <key>ProgramArguments</key><array><string>%s</string><string>schedule</string><string>run</string></array>
  <key>EnvironmentVariables</key><dict>%s</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>%s</string>
  <key>StandardErrorPath</key><string>%s</string>
</dict></plist>
`, label, xmlEscape(exe), envXML, xmlEscape(logFile), xmlEscape(logFile))
		os.MkdirAll(filepath.Dir(plist), 0o755)
		exec.Command("launchctl", "unload", plist).Run()
		if err := os.WriteFile(plist, []byte(body), 0o644); err != nil {
			return "", err
		}
		if out, err := exec.Command("launchctl", "load", "-w", plist).CombinedOutput(); err != nil {
			return "", fmt.Errorf("launchctl load: %v %s", err, out)
		}
		return plist, nil
	case "linux":
		unit := filepath.Join(home, ".config", "systemd", "user", "manina-schedule.service")
		body := fmt.Sprintf("[Unit]\nDescription=Manina AI schedules\n\n[Service]\nExecStart=%s schedule run\n%sRestart=always\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n", exe, envUnit)
		os.MkdirAll(filepath.Dir(unit), 0o755)
		if err := os.WriteFile(unit, []byte(body), 0o644); err != nil {
			return "", err
		}
		if out, err := exec.Command("systemctl", "--user", "enable", "--now", "manina-schedule.service").CombinedOutput(); err != nil {
			return "", fmt.Errorf("systemctl: %v %s", err, out)
		}
		return unit, nil
	}
	return "", errors.New("background schedules need macOS or Linux; run `manina schedule run` in a terminal instead")
}

func Uninstall() error {
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		plist := filepath.Join(home, "Library", "LaunchAgents", label+".plist")
		exec.Command("launchctl", "unload", "-w", plist).Run()
		return ignoreMissing(os.Remove(plist))
	case "linux":
		exec.Command("systemctl", "--user", "disable", "--now", "manina-schedule.service").Run()
		return ignoreMissing(os.Remove(filepath.Join(home, ".config", "systemd", "user", "manina-schedule.service")))
	}
	return nil
}

func ignoreMissing(err error) error {
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func xmlEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}
