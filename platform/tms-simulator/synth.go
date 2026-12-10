package main

import (
	"bufio"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Analog is one unconstrained daytime period of the 2024–2025 plant dataset.
type Analog struct{ cz, ghi, gti, temp, cloud, p float64 }

// Wx is the weather of one 30-min period, in the ingest contract's units.
type Wx struct{ GHI, DNI, DHI, GTI, Temp, Cloud, RH, Rain, PW float64 }

const neighbours = 12

func feat(cz, ghi, gti, temp, cloud float64) [5]float64 {
	return [5]float64{cz * 2, ghi / 1000, gti / 1000, temp / 80, cloud / 200}
}

func loadFlags(dir string) (map[string]float64, error) {
	if dir == "" {
		return nil, nil
	}
	paths, err := filepath.Glob(filepath.Join(dir, "*.csv"))
	if err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for _, path := range paths {
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		recs, err := csv.NewReader(bufio.NewReader(f)).ReadAll()
		f.Close()
		if err != nil || len(recs) == 0 {
			return nil, err
		}
		ts, mode := -1, -1
		for i, name := range recs[0] {
			switch strings.TrimSpace(name) {
			case "period_start":
				ts = i
			case curtailCol:
				mode = i
			}
		}
		if ts < 0 || mode < 0 {
			continue
		}
		for _, r := range recs[1:] {
			if v, err := strconv.ParseFloat(r[mode], 64); err == nil && len(r[ts]) >= 16 {
				out[r[ts][:16]] = v
			}
		}
	}
	return out, nil
}

// loadLibrary keeps the daytime, not-curtailed periods: what the plant does when free to produce.
func loadLibrary(paths []string, flags map[string]float64) ([]Analog, error) {
	var out []Analog
	for _, path := range paths {
		f, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		r := csv.NewReader(bufio.NewReader(f))
		h, err := r.Read()
		if err != nil {
			f.Close()
			return nil, err
		}
		idx := map[string]int{}
		for i, name := range h {
			idx[strings.TrimSpace(name)] = i
		}
		for {
			row, err := r.Read()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				f.Close()
				return nil, err
			}
			num := func(c string) float64 {
				v, err := strconv.ParseFloat(strings.TrimSpace(row[idx[c]]), 64)
				if err != nil {
					return math.NaN()
				}
				return v
			}
			part := func(c string) int { return int(num(c)) }
			t := time.Date(part("year"), time.Month(part("month")), part("day"), part("hour"), part("minute"), 0, 0, ict)
			a := Analog{cz: num("cos_zenith"), ghi: num("ghi"), gti: num("gti"), temp: num("air_temp"), cloud: num("cloud_opacity"), p: num("p_thuc_phat_mw")}
			if flags[t.Format("2006-01-02 15:04")] == 1 || a.cz <= 0.02 || math.IsNaN(a.p+a.ghi+a.gti+a.temp+a.cloud) {
				continue
			}
			out = append(out, a)
		}
		f.Close()
	}
	return out, nil
}

// Synth maps real weather to plant output with analogs from the plant's own history.
type Synth struct {
	lib  []Analog
	f    [][5]float64
	pmax float64
}

func NewSynth(lib []Analog, pmax float64) *Synth {
	s := &Synth{lib: lib, pmax: pmax, f: make([][5]float64, len(lib))}
	for i, a := range lib {
		s.f[i] = feat(a.cz, a.ghi, a.gti, a.temp, a.cloud)
	}
	return s
}

func hash(s string) uint32 {
	h := fnv.New32a()
	_, _ = h.Write([]byte(s))
	return h.Sum32()
}

// Power is deterministic per (timestamp, weather): the mean output per unit of tilted
// irradiance of the 12 most similar historical periods, times today's irradiance, with
// the relative deviation of one of them so the series keeps the plant's own scatter.
// About one day in eight the dispatcher caps output around midday (Remote mode).
func (s *Synth) Power(ts time.Time, w Wx) (float64, bool) {
	cz := CosZenith(ts)
	if cz <= 0 || w.GHI <= 0 {
		return 0, false
	}
	q := feat(cz, w.GHI, w.GTI, w.Temp, w.Cloud)
	var best [neighbours]int
	var dist [neighbours]float64
	for i := range dist {
		dist[i] = math.Inf(1)
	}
	for i, f := range s.f {
		d := 0.0
		for j := range f {
			d += (f[j] - q[j]) * (f[j] - q[j])
		}
		if d >= dist[neighbours-1] {
			continue
		}
		k := neighbours - 1
		for ; k > 0 && dist[k-1] > d; k-- {
			dist[k], best[k] = dist[k-1], best[k-1]
		}
		dist[k], best[k] = d, i
	}
	var sp, sg float64
	for _, i := range best {
		sp += s.lib[i].p
		sg += s.lib[i].gti
	}
	p, ratio := sp/neighbours, 0.0
	if sg/neighbours > 20 {
		ratio = sp / sg
		p = ratio * w.GTI
	}
	if a := s.lib[best[hash(ts.UTC().Format(time.RFC3339))%neighbours]]; ratio > 0 && a.gti > 20 {
		p *= 1 + math.Max(-0.3, math.Min(0.3, a.p/(a.gti*ratio)-1))
	}
	p = math.Max(0, math.Min(s.pmax, p))
	l := ts.In(ict)
	if h := hash(l.Format("2006-01-02")); h%100 < 12 {
		if hm, limit := l.Format("15:04"), 24+float64(h/100%8); hm >= "10:30" && hm < "14:00" && p > limit {
			return limit, true
		}
	}
	return p, false
}

var wxVars = []string{"shortwave_radiation", "direct_normal_irradiance", "diffuse_radiation", "global_tilted_irradiance",
	"temperature_2m", "cloud_cover", "relative_humidity_2m", "precipitation", "total_column_integrated_water_vapour"}

// WxClient reads the site's weather from Open-Meteo: the forecast API for the last week
// (refreshed hourly, carries today), the historical-forecast archive before that (the
// forecast API's own past window ends about two months back).
type WxClient struct {
	lat, lon, tilt, azimuth string
	http                    *http.Client
}

// Fetch returns the weather of every 30-min period starting on local days [from, to].
func (c *WxClient) Fetch(from, to, now time.Time) (map[int64]Wx, error) {
	out := map[int64]Wx{}
	for a := from; !a.After(to); a = a.AddDate(0, 0, 30) {
		b := minTime(a.AddDate(0, 0, 29), to)
		base := "https://historical-forecast-api.open-meteo.com/v1/forecast"
		if a.After(now.AddDate(0, 0, -7)) {
			base = "https://api.open-meteo.com/v1/forecast"
		}
		q := url.Values{"latitude": {c.lat}, "longitude": {c.lon}, "timezone": {"UTC"}, "tilt": {c.tilt}, "azimuth": {c.azimuth},
			"hourly": {strings.Join(wxVars, ",")}, "start_date": {a.AddDate(0, 0, -1).Format("2006-01-02")},
			"end_date": {b.AddDate(0, 0, 1).Format("2006-01-02")}}
		resp, err := c.http.Get(base + "?" + q.Encode())
		if err != nil {
			return nil, err
		}
		var body struct {
			Reason string                     `json:"reason"`
			Hourly map[string]json.RawMessage `json:"hourly"`
		}
		err = json.NewDecoder(resp.Body).Decode(&body)
		resp.Body.Close()
		if err != nil || resp.StatusCode != 200 {
			return nil, fmt.Errorf("Open-Meteo %d: %s", resp.StatusCode, body.Reason)
		}
		var times []string
		vals := map[string][]*float64{}
		_ = json.Unmarshal(body.Hourly["time"], &times)
		for _, n := range wxVars {
			var v []*float64
			_ = json.Unmarshal(body.Hourly[n], &v)
			vals[n] = v
		}
		for k, v := range HalfHourly(times, vals, a, b) {
			out[k] = v
		}
	}
	return out, nil
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// HalfHourly turns Open-Meteo hourly values (each the mean of the hour ending at its
// timestamp, centred 30 min earlier) into 06:00–19:00 period-start labels of local days
// [from, to] by interpolating at the period centre — the same rule the platform applies
// to forecast vintages. Night irradiance is zero; periods with a gap are left out.
func HalfHourly(times []string, vals map[string][]*float64, from, to time.Time) map[int64]Wx {
	centres := make([]time.Time, len(times))
	for i, s := range times {
		t, _ := time.Parse("2006-01-02T15:04", s)
		centres[i] = t.Add(-slot)
	}
	at := func(name string, c time.Time) (float64, bool) {
		v := vals[name]
		i := sort.Search(len(centres), func(i int) bool { return centres[i].After(c) }) - 1
		if i < 0 || i+1 >= len(centres) || i+1 >= len(v) || v[i] == nil || v[i+1] == nil {
			return 0, false
		}
		w := float64(c.Sub(centres[i])) / float64(time.Hour)
		return *v[i]*(1-w) + *v[i+1]*w, true
	}
	out := map[int64]Wx{}
	for d := from; !d.After(to); d = d.AddDate(0, 0, 1) {
		for l := d.Add(6 * time.Hour); !l.After(d.Add(19 * time.Hour)); l = l.Add(slot) {
			c := l.Add(slot / 2)
			var x [9]float64
			ok := true
			for i, n := range wxVars {
				v, good := at(n, c)
				if !good && n == "total_column_integrated_water_vapour" {
					v, good = math.NaN(), true // optional: Open-Meteo has no vintage before ~09/2024
				}
				x[i], ok = v, ok && good
			}
			if !ok {
				continue
			}
			if CosZenith(l) <= 0 {
				x[0], x[1], x[2], x[3] = 0, 0, 0, 0
			}
			out[l.Unix()] = Wx{GHI: x[0], DNI: x[1], DHI: x[2], GTI: x[3], Temp: x[4], Cloud: x[5], RH: x[6], Rain: x[7], PW: x[8]}
		}
	}
	return out
}

var siteLat, siteLon = envFloat("TMS_SITE_LAT", 11.8652), envFloat("TMS_SITE_LON", 107.0174)

func envFloat(k string, def float64) float64 {
	if v, err := strconv.ParseFloat(os.Getenv(k), 64); err == nil {
		return v
	}
	return def
}

// CosZenith: same formula as tms-ingestion (Solcast style, period centre, whole degrees).
func CosZenith(ts time.Time) float64 {
	t := ts.UTC().Add(15 * time.Minute)
	h := float64(t.Hour()) + float64(t.Minute())/60
	g := 2 * math.Pi / 365 * (float64(t.YearDay()-1) + (h-12)/24)
	decl := 0.006918 - 0.399912*math.Cos(g) + 0.070257*math.Sin(g) - 0.006758*math.Cos(2*g) +
		0.000907*math.Sin(2*g) - 0.002697*math.Cos(3*g) + 0.00148*math.Sin(3*g)
	eqt := 229.18 * (0.000075 + 0.001868*math.Cos(g) - 0.032077*math.Sin(g) -
		0.014615*math.Cos(2*g) - 0.040849*math.Sin(2*g))
	ha := ((h*60+eqt+4*siteLon)/4 - 180) * math.Pi / 180
	lat := siteLat * math.Pi / 180
	cz := math.Sin(lat)*math.Sin(decl) + math.Cos(lat)*math.Cos(decl)*math.Cos(ha)
	zen := math.Round(math.Acos(math.Max(-1, math.Min(1, cz))) * 180 / math.Pi)
	return math.Cos(zen * math.Pi / 180)
}
