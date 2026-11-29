package device

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// ErrBusy: another run (a terminal, the background schedule) is driving this phone. Two at once fight over it.
var ErrBusy = errors.New("another manina run is using this phone; wait for it or stop it")

// Lock holds the phone for one run until Unlock (or the process ends: the OS drops the lock).
type Lock struct{ f *os.File }

func LockPhone(dir string, d Device) (*Lock, error) {
	name := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			return r
		}
		return '_'
	}, d.ID())
	f, err := os.OpenFile(filepath.Join(dir, "phone-"+name+".lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, ErrBusy
	}
	return &Lock{f: f}, nil
}

func (l *Lock) Unlock() {
	syscall.Flock(int(l.f.Fd()), syscall.LOCK_UN)
	l.f.Close()
}
