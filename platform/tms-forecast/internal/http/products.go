package httpapi

import (
	"fmt"
	"strings"
	"time"
)

const step = 30 * time.Minute

// Horizon is the number of 30-min steps each product delivers.
var Horizon = map[string]int{"D": 8, "D1": 48, "D2": 48}

// anchorDays: D1/D2 forecast the whole calendar day 1/2 days after the issue day.
var anchorDays = map[string]int{"D1": 1, "D2": 2}

// NominalOrigin is the origin a run of `ftype` issued at `slot` should have:
// D starts after the last slot that has ended (data for 10:00 arrives 10:31, the
// 10:35 issue forecasts 10:30..14:00); D1/D2 are anchored at 23:30 of the day
// before their target, so every issue covers 00:00–24:00 of the target day.
func NominalOrigin(ftype string, slot time.Time) time.Time {
	n, anchored := anchorDays[ftype]
	if !anchored {
		return slot.Truncate(step).Add(-step)
	}
	l := slot.In(SiteTZ)
	return time.Date(l.Year(), l.Month(), l.Day()+n, 0, 0, 0, 0, SiteTZ).Add(-step)
}

// ValidUntil is the last moment a missed slot is still worth issuing late.
func ValidUntil(ftype string, slot time.Time) time.Time {
	if _, anchored := anchorDays[ftype]; anchored {
		return NominalOrigin(ftype, slot)
	}
	return slot.Add(time.Duration(Horizon[ftype]) * step)
}

// ReportCutoff: the reported D1/D2 value for a target day is the last official issue
// before the NSMO 15:00 deadline of the issue day; D has no cutoff (rolling latest).
func ReportCutoff(ftype string, target time.Time) *time.Time {
	n, anchored := anchorDays[ftype]
	if !anchored {
		return nil
	}
	l := target.In(SiteTZ)
	t := time.Date(l.Year(), l.Month(), l.Day()-n, 15, 0, 0, 0, SiteTZ)
	return &t
}

// parseClock reads plant-local "07:30,14:30" into minutes after midnight.
func parseClock(spec string) ([]int, error) {
	var out []int
	for _, part := range strings.Split(spec, ",") {
		t, err := time.Parse("15:04", strings.TrimSpace(part))
		if err != nil {
			return nil, fmt.Errorf("giờ chạy sai định dạng HH:MM: %q", part)
		}
		out = append(out, t.Hour()*60+t.Minute())
	}
	return out, nil
}

// SlotsOn lists the timetable instants of one plant-local day.
func SlotsOn(spec string, day time.Time) ([]time.Time, error) {
	mins, err := parseClock(spec)
	if err != nil {
		return nil, err
	}
	l := day.In(SiteTZ)
	out := make([]time.Time, len(mins))
	for i, m := range mins {
		out[i] = time.Date(l.Year(), l.Month(), l.Day(), m/60, m%60, 0, 0, SiteTZ)
	}
	return out, nil
}

// LastSlot is the latest timetable instant at or before now (today or yesterday).
func LastSlot(spec string, now time.Time) (time.Time, bool) {
	var last time.Time
	for _, d := range []int{-1, 0} {
		slots, err := SlotsOn(spec, now.AddDate(0, 0, d))
		if err != nil {
			return last, false
		}
		for _, s := range slots {
			if !s.After(now) && s.After(last) {
				last = s
			}
		}
	}
	return last, !last.IsZero()
}

// NextSlot is the first timetable instant strictly after now.
func NextSlot(spec string, now time.Time) (time.Time, bool) {
	var next time.Time
	for _, d := range []int{0, 1} {
		slots, err := SlotsOn(spec, now.AddDate(0, 0, d))
		if err != nil {
			return next, false
		}
		for _, s := range slots {
			if s.After(now) && (next.IsZero() || s.Before(next)) {
				next = s
			}
		}
	}
	return next, !next.IsZero()
}
