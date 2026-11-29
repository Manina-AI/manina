// Package schedule runs saved intents on their schedules from this computer, in the background (launchd or systemd),
// so nothing needs to stay open. The same rules as /app's site/src/lib/app-schedule.ts.
package schedule

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"manina.ai/cli/internal/api"
)

func at(day time.Time, hhmm string) time.Time {
	var h, m int
	fmt.Sscanf(hhmm, "%d:%d", &h, &m)
	return time.Date(day.Year(), day.Month(), day.Day(), h, m, 0, 0, day.Location())
}

// Next is the first run strictly after `after` (the last run, or when the schedule was first seen), local time.
func Next(s api.Schedule, after time.Time) time.Time {
	if s.Kind == "interval" {
		return after.Add(time.Duration(s.Minutes) * time.Minute)
	}
	for offset := 0; offset <= 7; offset++ {
		c := at(after.AddDate(0, 0, offset), s.Time)
		if !c.After(after) {
			continue
		}
		if s.Kind == "weekly" && !contains(s.Days, int(c.Weekday())) {
			continue
		}
		return c
	}
	return after.Add(7 * 24 * time.Hour)
}

func contains(days []int, d int) bool {
	for _, x := range days {
		if x == d {
			return true
		}
	}
	return false
}

// Describe: "Daily 08:30", "Mon, Wed 09:00", "Every 30 min".
func Describe(s *api.Schedule) string {
	if s == nil {
		return ""
	}
	switch s.Kind {
	case "interval":
		return fmt.Sprintf("Every %d min", s.Minutes)
	case "daily":
		return "Daily " + s.Time
	}
	names := []string{"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}
	days := append([]int(nil), s.Days...)
	sort.Ints(days)
	var out []string
	for _, d := range days {
		out = append(out, names[d])
	}
	return strings.Join(out, ", ") + " " + s.Time
}

// Parse reads --every / --daily / --weekly flags into a schedule: "30m", "08:30", "mon,wed@09:00".
func Parse(every, daily, weekly string) (*api.Schedule, error) {
	switch {
	case every != "":
		d, err := time.ParseDuration(every)
		if err != nil || d < 5*time.Minute || d > 7*24*time.Hour {
			return nil, fmt.Errorf("--every takes 5m to 168h, e.g. 30m or 2h")
		}
		return &api.Schedule{Kind: "interval", Minutes: int(d.Minutes())}, nil
	case daily != "":
		if _, err := time.Parse("15:04", daily); err != nil {
			return nil, fmt.Errorf("--daily takes HH:MM, e.g. 08:30")
		}
		return &api.Schedule{Kind: "daily", Time: daily}, nil
	case weekly != "":
		list, hhmm, ok := strings.Cut(weekly, "@")
		if _, err := time.Parse("15:04", hhmm); !ok || err != nil {
			return nil, fmt.Errorf("--weekly takes DAYS@HH:MM, e.g. mon,wed@09:00")
		}
		names := map[string]int{"sun": 0, "mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6}
		var days []int
		for _, n := range strings.Split(strings.ToLower(list), ",") {
			d, ok := names[strings.TrimSpace(n)[:min(3, len(strings.TrimSpace(n)))]]
			if !ok {
				return nil, fmt.Errorf("unknown day %q in --weekly", n)
			}
			days = append(days, d)
		}
		return &api.Schedule{Kind: "weekly", Time: hhmm, Days: days}, nil
	}
	return nil, nil
}
