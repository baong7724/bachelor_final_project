package main

import (
	"fmt"
	"net/http"
	"os"
	"sort"
	"testing"
	"time"
)

// Opt-in (network + data files): TMS_SIM_VALIDATE=1 go test -run Validate -v
// Synthesises 2026 from weather alone with libraries that never saw 2026 and compares
// daily energy with what the plant measured.
func TestValidateSynthesisAgainst2026(t *testing.T) {
	if os.Getenv("TMS_SIM_VALIDATE") == "" {
		t.Skip("set TMS_SIM_VALIDATE=1")
	}
	root := "../../SolarPower/dataset/"
	flags, _ := loadFlags(root + "power_with_weather")
	solcast, err := loadLibrary([]string{"../../solarpower/data/data_2024.csv", "../../solarpower/data/data_2025.csv"}, flags)
	if err != nil {
		t.Fatal(err)
	}
	pl, err := loadPlant(root + "processed_nha_may/plant_power_30p.csv")
	if err != nil || len(pl.p) == 0 {
		t.Fatal(err)
	}
	wxc := &WxClient{lat: "11.8652", lon: "107.0174", tilt: "10", azimuth: "0", http: &http.Client{Timeout: 90 * time.Second}}
	wx, err := wxc.Fetch(time.Date(2024, 4, 1, 0, 0, 0, 0, ict), time.Date(2026, 11, 30, 0, 0, 0, 0, ict), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	cut := time.Date(2026, 1, 1, 0, 0, 0, 0, ict).Unix()
	train := map[int64]Wx{}
	for k, v := range wx {
		if k < cut {
			train[k] = v
		}
	}
	libs := map[string]*Synth{"solcast": NewSynth(solcast, 40), "openmeteo": NewSynth(pl.Analogs(train, flags), 40)}
	for _, name := range []string{"solcast", "openmeteo"} {
		s := libs[name]
		real, syn := map[string]float64{}, map[string]float64{}
		for k, w := range wx {
			p, ok := pl.p[k]
			if k < cut || !ok {
				continue
			}
			ts := time.Unix(k, 0).In(ict)
			v, _ := s.Power(ts, w)
			d := ts.Format("2006-01")
			real[d] += p / 2
			syn[d] += v / 2
		}
		var months []string
		for m := range real {
			months = append(months, m)
		}
		sort.Strings(months)
		line := fmt.Sprintf("%-9s lib=%5d", name, len(s.lib))
		var tr, ts float64
		for _, m := range months {
			line += fmt.Sprintf(" %s:%+.0f%%", m[5:], (syn[m]/real[m]-1)*100)
			tr, ts = tr+real[m], ts+syn[m]
		}
		t.Logf("%s | tổng %+.1f%%", line, (ts/tr-1)*100)
	}
}
