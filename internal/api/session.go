package api

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Session is the signed-in account on this computer: a Firebase refresh token the /cli/login page handed over,
// kept in the config dir (0600). ID tokens (1 h) are fetched from it as needed.
type Session struct {
	Env          Env    `json:"env"`
	Email        string `json:"email,omitempty"`
	APIKey       string `json:"firebase_api_key"` // Firebase's public web key, from the login page
	RefreshToken string `json:"refresh_token"`

	mu      sync.Mutex
	idToken string
	expires time.Time
}

var ErrSignedOut = errors.New("not signed in: run `manina login`")

func Dir() (string, error) {
	if d := os.Getenv("MANINA_CONFIG_DIR"); d != "" {
		return d, os.MkdirAll(d, 0o700)
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	d := filepath.Join(base, "manina")
	return d, os.MkdirAll(d, 0o700)
}

func sessionPath() (string, error) {
	d, err := Dir()
	return filepath.Join(d, "session.json"), err
}

func Load() (*Session, error) {
	p, err := sessionPath()
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrSignedOut
	}
	if err != nil {
		return nil, err
	}
	var s Session
	if json.Unmarshal(b, &s) != nil || s.RefreshToken == "" {
		return nil, ErrSignedOut
	}
	return &s, nil
}

func (s *Session) save() error {
	p, err := sessionPath()
	if err != nil {
		return err
	}
	b, _ := json.MarshalIndent(s, "", "  ")
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func Logout() error {
	p, err := sessionPath()
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// Token is a fresh Firebase ID token (refreshed 5 minutes before it runs out).
func (s *Session) Token(ctx context.Context) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.idToken != "" && time.Until(s.expires) > 5*time.Minute {
		return s.idToken, nil
	}
	form := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {s.RefreshToken}}
	req, _ := http.NewRequestWithContext(ctx, "POST", "https://securetoken.googleapis.com/v1/token?key="+url.QueryEscape(s.APIKey), strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("sign-in refresh: %w", err)
	}
	defer res.Body.Close()
	var out struct {
		IDToken      string `json:"id_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    string `json:"expires_in"`
	}
	if res.StatusCode == 400 || res.StatusCode == 401 || res.StatusCode == 403 {
		return "", ErrSignedOut // revoked, or the account's password/providers changed
	}
	if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&out) != nil || out.IDToken == "" {
		return "", fmt.Errorf("sign-in refresh failed (%d)", res.StatusCode)
	}
	var secs int
	fmt.Sscan(out.ExpiresIn, &secs)
	s.idToken, s.expires = out.IDToken, time.Now().Add(time.Duration(secs)*time.Second)
	if out.RefreshToken != "" && out.RefreshToken != s.RefreshToken {
		s.RefreshToken = out.RefreshToken
		s.save()
	}
	return s.idToken, nil
}

// Login opens the site's /cli/login page; once the person allows this computer there, the page posts the session
// to a one-time server on 127.0.0.1. open shows the URL (a browser, or printed when there is none).
func Login(ctx context.Context, env Env, open func(string)) (*Session, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	defer ln.Close()
	b := make([]byte, 24)
	rand.Read(b)
	state := hex.EncodeToString(b)
	got := make(chan *Session, 1)
	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/callback" || r.ParseForm() != nil ||
			subtle.ConstantTimeCompare([]byte(r.PostForm.Get("state")), []byte(state)) != 1 || r.PostForm.Get("refresh_token") == "" {
			http.Error(w, "This sign-in link is not for this request.", http.StatusBadRequest)
			return
		}
		s := &Session{Env: env, Email: r.PostForm.Get("email"), APIKey: r.PostForm.Get("api_key"), RefreshToken: r.PostForm.Get("refresh_token")}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<!doctype html><meta charset="utf-8"><title>Manina CLI</title><body style="font:16px system-ui;margin:15vh auto;max-width:28em;text-align:center"><h1>Signed in</h1><p>The Manina CLI is signed in as %s. You can close this tab.</p>`, html.EscapeString(s.Email))
		select {
		case got <- s:
		default:
		}
	})}
	go srv.Serve(ln)
	defer srv.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	open(fmt.Sprintf("%s/cli/login?port=%d&state=%s", env.Site, port, state))
	select {
	case s := <-got:
		if _, err := s.Token(ctx); err != nil {
			return nil, err
		}
		return s, s.save()
	case <-time.After(10 * time.Minute):
		return nil, errors.New("sign-in timed out after 10 minutes: run `manina login` again")
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
