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
	// 2024 vintages have no precipitable water: periods stay, PW is NaN and left out of the row.
	vals["total_column_integrated_water_vapour"] = make([]*float64, 48)
	out = HalfHourly(times, vals, day, day)
	w = out[day.Add(10*time.Hour).Unix()]
	if len(out) != 27 || !math.IsNaN(w.PW) {
		t.Fatalf("periods %d, PW %v", len(out), w.PW)
	}
	if r, _ := (&Feeder{plant: &Plant{p: map[int64]float64{day.Add(10 * time.Hour).Unix(): 20}}}).row(day.Add(10*time.Hour), w); r["precipitable_water"] != nil {
		t.Fatalf("row sends PW %v", r["precipitable_water"])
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

func TestPowerPrefersPlantMeasurement(t *testing.T) {
	var lib []Analog
	for i := 0; i < 50; i++ {
		lib = append(lib, Analog{cz: 0.9, ghi: float64(i * 20), gti: float64(i * 20), temp: 30, cloud: 20, p: float64(i) * 0.7})
	}
	noon := time.Date(2026, 6, 1, 12, 0, 0, 0, ict)
	known := time.Date(2025, 1, 6, 11, 30, 0, 0, ict)
	f := &Feeder{pmax: 40, plant: &Plant{p: map[int64]float64{noon.Unix(): 23.39, known.Unix(): 37.75}},
		flags: map[string]float64{"2025-01-06 11:30": 1}}
	f.synth.Store(NewSynth(lib, 40))
	w := Wx{GHI: 800, GTI: 820, Temp: 30, Cloud: 10}
	if p, flag, src := f.Power(noon, w); p != 23.39 || flag != nil || src != "real" {
		t.Fatalf("measured period: %v %v %v (undeclared curtailment must stay NULL)", p, flag, src)
	}
	if _, flag, _ := f.Power(known, w); flag != 1 {
		t.Fatalf("declared Remote flag lost: %v", flag)
	}
	if _, flag, src := f.Power(noon.Add(slot), w); src != "synthetic" || flag == nil {
		t.Fatalf("unmeasured period must be synthesised with a flag: %v %v", flag, src)
	}
	r, _ := f.row(noon, w)
	if _, has := r[curtailCol]; has {
		t.Fatal("row must omit the curtailment column when the plant did not declare it")
	}
}

func TestAnalogsSkipNightAndCurtailed(t *testing.T) {
	day := time.Date(2025, 1, 6, 11, 30, 0, 0, ict)
	pl := &Plant{p: map[int64]float64{day.Unix(): 37, day.Add(slot).Unix(): 31, day.Add(11 * time.Hour).Unix(): 0}}
	wx := map[int64]Wx{day.Unix(): {GHI: 870}, day.Add(slot).Unix(): {GHI: 860}, day.Add(11 * time.Hour).Unix(): {}}
	lib := pl.Analogs(wx, map[string]float64{"2025-01-06 11:30": 1})
	if len(lib) != 1 || lib[0].p != 31 {
		t.Fatalf("analogs %+v", lib)
	}
}
