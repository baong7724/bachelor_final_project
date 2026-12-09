package main

import (
	"math"
	"testing"
	"time"
)

func TestPendingOnlyEndedDaytimePeriods(t *testing.T) {
	now := time.Date(2026, 12, 2, 10, 31, 0, 0, ict)
	p := Pending(time.Date(2026, 12, 1, 18, 30, 0, 0, ict), now)
	if len(p) != 1+9 || !p[0].Equal(time.Date(2026, 12, 1, 19, 0, 0, 0, ict)) || !p[len(p)-1].Equal(time.Date(2026, 12, 2, 10, 0, 0, 0, ict)) {
		t.Fatalf("pending %d: %v … %v", len(p), p[0], p[len(p)-1])
	}
}

func TestBatchModeReleasesYesterdayAt6(t *testing.T) {
	if d := Due(time.Date(2026, 12, 2, 5, 0, 0, 0, ict), true); !d.Equal(time.Date(2026, 12, 1, 0, 0, 0, 0, ict)) {
		t.Fatalf("before 06:00 only up to the day before yesterday: %v", d)
	}
	if d := Due(time.Date(2026, 12, 2, 6, 1, 0, 0, ict), true); !d.Equal(time.Date(2026, 12, 2, 0, 0, 0, 0, ict)) {
		t.Fatalf("after 06:00 all of yesterday: %v", d)
	}
}

func f64(v float64) *float64 { return &v }

func TestHalfHourlyInterpolatesAtPeriodCentre(t *testing.T) {
	var times []string
	vals := map[string][]*float64{}
	for h := 0; h < 48; h++ {
		times = append(times, time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC).Add(time.Duration(h)*time.Hour).Format("2006-01-02T15:04"))
		for _, n := range wxVars {
			vals[n] = append(vals[n], f64(float64(h)))
		}
	}
	day := time.Date(2026, 12, 1, 0, 0, 0, 0, ict)
	out := HalfHourly(times, vals, day, day)
	if len(out) != 27 {
		t.Fatalf("periods %d", len(out))
	}
	w := out[day.Add(10*time.Hour).Unix()]
	// 10:00 ICT label = 03:00 UTC, centre 03:15 → between hourly centres 02:30 (h=15) and 03:30 (h=16)
	if math.Abs(w.Temp-15.75) > 1e-9 {
		t.Fatalf("temp at 10:00 = %v", w.Temp)
	}
}

func TestPowerFollowsIrradianceAndIsDeterministic(t *testing.T) {
	var lib []Analog
	for i := 0; i < 200; i++ {
		g := float64(i * 5)
		lib = append(lib, Analog{cz: 0.9, ghi: g, gti: g, temp: 30, cloud: 20, p: g * 0.035})
	}
	s := NewSynth(lib, 40)
	noon := time.Date(2026, 12, 3, 12, 0, 0, 0, ict)
	sunny, _ := s.Power(noon, Wx{GHI: 800, GTI: 820, Temp: 30, Cloud: 10})
	cloudy, _ := s.Power(noon, Wx{GHI: 200, GTI: 210, Temp: 28, Cloud: 90})
	again, _ := s.Power(noon, Wx{GHI: 800, GTI: 820, Temp: 30, Cloud: 10})
	if sunny <= cloudy || sunny > 40 || sunny != again || math.Abs(sunny-820*0.035) > 820*0.035*0.31 {
		t.Fatalf("sunny %v cloudy %v again %v", sunny, cloudy, again)
	}
	if p, _ := s.Power(time.Date(2026, 12, 3, 22, 0, 0, 0, ict), Wx{GHI: 0}); p != 0 {
		t.Fatal("night is zero")
	}
}
