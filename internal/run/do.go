package run

import (
	"context"
	"errors"
	"time"

	"manina.ai/cli/internal/act"
	"manina.ai/cli/internal/api"
	"manina.ai/cli/internal/device"
	"manina.ai/cli/internal/shot"
)

var why = map[string]string{
	"home": "go to the Home Screen", "wait": "wait for the phone", "unsure": "Manina isn't sure about this step",
	"offscreen": "what Manina wants to tap isn't on the screen", "lost": "Manina is lost on this screen",
}

// handBack asks the person to do the step on the phone; unattended, the run ends as "needs".
func (l *loop) handBack(reason string, rec *Step) (bool, error) {
	msg := why[reason]
	if msg == "" {
		msg = reason
	}
	// Unattended: before giving up, plan again once from this screen (e.g. the app opened on a sub-page).
	if l.o.Ask == nil && l.auto && !l.retried && l.cur != nil {
		l.retried = true
		if next := l.planner(context.Background(), l.cur, api.Ask{Kind: "replan", Plan: l.plan, History: act.HistoryText(l.history)}); next != "" {
			l.plan, l.same = next, 0
			l.o.Log("replanned (%s):\n%s", msg, indent(next))
			return true, nil
		}
	}
	if l.o.Ask == nil || !l.o.Ask("Needs you: "+msg+". Do it on the phone, then continue?") {
		l.end("needs", msg)
		return false, nil
	}
	rec.By = "you"
	return true, nil
}

func (l *loop) record(a act.Action) { l.action, l.retried = &a, false }

// do runs what /act chose. Returns false when the run ends here.
func (l *loop) do(ctx context.Context, d act.Decision, res act.Result, s *shot.Shot, rec *Step) (bool, error) {
	if d.Kind == "done" {
		l.end("done", "done")
		return false, nil
	}
	text := res.Text()
	// A step "打开X" naming an app we know always goes through Open (Spotlight on iPhone, the launcher on Android),
	// whatever op the model picked: tapping for it on the Home Screen loops. Not twice in a row for the same app.
	if app := act.AppFromStep(text); app != "" && d.Kind != "type" && !(l.prev == "open" && l.lastOpen == app) {
		d = act.Decision{Kind: "open"}
	}
	if d.Kind == "handback" && d.Reason == "unsure" {
		// "打开X": open it, as the planner meant. 输入"X": type it (with no field focused it changes nothing, and
		// the next frame shows that).
		if app := act.AppFromStep(text); app != "" {
			d = act.Decision{Kind: "open"}
		} else if quoted := act.TextFromStep(text); quoted != "" {
			if err := l.d.Type(ctx, quoted); err == nil {
				rec.Value = quoted
				l.record(act.Action{Action: "type", Text: quoted})
				return true, nil
			}
		}
	}
	if d.Kind == "handback" && d.Reason == "wait" {
		time.Sleep(time.Second)
		l.record(act.Action{Action: "wait"})
		return true, nil
	}
	if d.Kind == "handback" && d.Reason == "home" {
		if err := l.d.Home(ctx); err == nil {
			l.record(act.Action{Action: "home"})
			return true, nil
		}
	}
	if d.Kind == "handback" && d.Reason == "unsure" {
		guess := act.Decide(res, 0)
		if guess.Kind == "tap" || guess.Kind == "swipe" || guess.Kind == "back" {
			switch {
			case l.o.Yes:
			case l.o.Ask == nil:
				return l.handBack("unsure", rec) // replans once, else ends as "needs"
			case !l.o.Ask("Manina isn't sure: " + res.Op + " " + text + ". Do it?"):
				l.end("needs", why["unsure"]+": "+res.Op+" "+text)
				return false, nil
			}
			d = guess
		}
	}
	if d.Kind == "handback" {
		return l.handBack(d.Reason, rec)
	}

	if d.Kind == "type" || d.Kind == "open" {
		value := ""
		if d.Kind == "open" {
			value = act.AppFromStep(text)
		}
		if value == "" {
			value = l.planner(ctx, s, api.Ask{Kind: d.Kind, Plan: l.plan, History: act.HistoryText(l.history), Step: text})
		}
		if value == "" {
			return l.handBack(map[string]string{"type": "type the text", "open": "open the app"}[d.Kind]+" ("+text+")", rec)
		}
		var err error
		if d.Kind == "type" {
			err = l.d.Type(ctx, value)
			l.record(act.Action{Action: "type", Text: value})
		} else {
			err = l.d.Open(ctx, value)
			l.record(act.Action{Action: "open", App: value})
			l.lastOpen = value
		}
		rec.Value = value
		if err != nil {
			l.o.Log("   the phone couldn't: %v", err)
			return l.handBack(d.Kind+" \""+value+"\"", rec)
		}
		return true, nil
	}

	var err error
	switch d.Kind {
	case "tap":
		x, y := s.ToDevice(d.X, d.Y)
		err = l.d.Tap(ctx, x, y)
		l.record(act.Tap(d.X, d.Y, float64(s.Width), float64(s.Height)))
	case "swipe":
		err = l.d.Swipe(ctx, d.Direction, s.FrameW, s.FrameH)
		l.record(act.Action{Action: "swipe", Direction: d.Direction})
	case "back":
		err = l.d.Back(ctx)
		l.record(act.Action{Action: "back"})
	}
	if errors.Is(err, device.ErrUnsupported) {
		return l.handBack(res.Op+" "+text, rec)
	}
	return err == nil, err
}
