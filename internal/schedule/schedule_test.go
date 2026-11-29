package schedule

import (
	"testing"
	"time"

	"manina.ai/cli/internal/api"
)

func TestNext(t *testing.T) {
	loc := time.Local
	after := time.Date(2026, 11, 29, 10, 0, 0, 0, loc) // a Sunday
	if got := Next(api.Schedule{Kind: "daily", Time: "09:00"}, after); !got.Equal(time.Date(2026, 11, 30, 9, 0, 0, 0, loc)) {
		t.Fatal(got)
	}
	if got := Next(api.Schedule{Kind: "daily", Time: "11:30"}, after); !got.Equal(time.Date(2026, 11, 29, 11, 30, 0, 0, loc)) {
		t.Fatal(got)
	}
	if got := Next(api.Schedule{Kind: "weekly", Time: "09:00", Days: []int{3}}, after); !got.Equal(time.Date(2026, 12, 2, 9, 0, 0, 0, loc)) {
		t.Fatal(got)
	}
	if got := Next(api.Schedule{Kind: "interval", Minutes: 30}, after); !got.Equal(after.Add(30 * time.Minute)) {
		t.Fatal(got)
	}
}

func TestParse(t *testing.T) {
	s, err := Parse("", "", "mon,Wednesday@09:00")
	if err != nil || s.Kind != "weekly" || len(s.Days) != 2 || s.Days[1] != 3 {
		t.Fatal(s, err)
	}
	if _, err := Parse("1m", "", ""); err == nil {
		t.Fatal("1m accepted")
	}
	if s, _ := Parse("2h", "", ""); s.Minutes != 120 || Describe(s) != "Every 120 min" {
		t.Fatal(s)
	}
}
