package main

import (
	"bufio"
	"encoding/csv"
	"math"
	"os"
	"strconv"
	"strings"
	"time"
)

// Plant is the plant's own measured output (MW) per 30-min period start, from
// plant_power_30p.csv (tms-deploy/scripts/build_plant_power.py: SCADA 04/2024 → 12/2026).
type Plant struct {
	p        map[int64]float64
	from, to time.Time
}

func loadPlant(path string) (*Plant, error) {
	pl := &Plant{p: map[int64]float64{}}
	if path == "" {
		return pl, nil
	}
	f, err := os.Open(path)
	if os.IsNotExist(err) {
		return pl, nil // no plant file: everything is synthesised
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	recs, err := csv.NewReader(bufio.NewReader(f)).ReadAll()
	if err != nil {
		return nil, err
	}
	for _, r := range recs[1:] {
		t, err := time.ParseInLocation("2006-01-02 15:04", strings.TrimSpace(r[0]), ict)
		v, err2 := strconv.ParseFloat(strings.TrimSpace(r[1]), 64)
		if err != nil || err2 != nil {
			continue
		}
		pl.p[t.Unix()] = v
		if pl.from.IsZero() || t.Before(pl.from) {
			pl.from = t
		}
		if t.After(pl.to) {
			pl.to = t
		}
	}
	return pl, nil
}

func (pl *Plant) At(t time.Time) (float64, bool) {
	v, ok := pl.p[t.Unix()]
	return v, ok
}

// Analogs pairs the measured output with the weather the feeder itself reads (Open-Meteo)
// for the same periods, so synthesis looks up "what did the plant do under weather that
// Open-Meteo described like this", not Solcast's sharper satellite view. Curtailed periods
// (when known) and night are left out.
func (pl *Plant) Analogs(wx map[int64]Wx, flags map[string]float64) []Analog {
	var out []Analog
	for ts, w := range wx {
		p, ok := pl.p[ts]
		t := time.Unix(ts, 0).In(ict)
		cz := CosZenith(t)
		if !ok || cz <= 0.02 || flags[t.Format("2006-01-02 15:04")] == 1 || math.IsNaN(p) {
			continue
		}
		out = append(out, Analog{cz: cz, ghi: w.GHI, gti: w.GTI, temp: w.Temp, cloud: w.Cloud, p: p})
	}
	return out
}
