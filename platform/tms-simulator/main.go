// Command tms-simulator is the demo feeder: a fake enterprise data system that measures
// the real weather at the plant (Open-Meteo) and reports a plant output synthesised
// from that weather with analogs from the 2024–2025 dataset. It pushes every period
// through the public ingest API on its own and never calls forecast, training or report
// endpoints — the platform reacts to the data exactly as in production.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"
)

const curtailCol = "che_do_dieu_khien"

var ict = time.FixedZone("ICT", 7*60*60)

const slot = 30 * time.Minute

type Feeder struct {
	mu      sync.Mutex
	synth   *Synth
	wx      *WxClient
	url     string
	key     string
	start   time.Time // first local day to onboard when the platform has nothing from us
	client  string
	synced  bool
	last    time.Time // newest period the platform has accepted from us
	paused  bool
	batch   bool // batch mode: yesterday's data arrives once a day at 06:00
	pushes  int
	pushAt  time.Time
	lastErr string
}

var client = &http.Client{Timeout: 60 * time.Second}

func (f *Feeder) call(method, path string, body, out any) error {
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, f.url+path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-API-Key", f.key)
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		var e struct {
			Message string `json:"message"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&e)
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, e.Message)
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

func (f *Feeder) fail(err error) {
	f.mu.Lock()
	f.lastErr = err.Error()
	f.mu.Unlock()
}

// Due is the end of what should have been delivered by `now`: a period is pushed once
// it has ended; in batch mode only whole days up to yesterday, released at 06:00.
func Due(now time.Time, batch bool) time.Time {
	if !batch {
		return now
	}
	l := now.In(ict)
	day := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, ict)
	if l.Hour() < 6 {
		day = day.AddDate(0, 0, -1)
	}
	return day
}

// Pending lists the 06:00–19:00 period starts after `after` that have ended by `until`.
func Pending(after, until time.Time) []time.Time {
	var out []time.Time
	l := after.In(ict)
	for d := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, ict); !d.After(until); d = d.AddDate(0, 0, 1) {
		for t := d.Add(6 * time.Hour); !t.After(d.Add(19 * time.Hour)); t = t.Add(slot) {
			if t.After(after) && !t.Add(slot).After(until) {
				out = append(out, t)
			}
		}
	}
	return out
}

func (f *Feeder) row(t time.Time, w Wx, override *float64) map[string]any {
	p, curtailed := f.synth.Power(t, w)
	if override != nil {
		p = *override
	}
	flag := 0
	if curtailed {
		flag = 1
	}
	return map[string]any{"ts": t.In(ict).Format(time.RFC3339), "p_thuc_phat_mw": round(p, 3),
		"ghi": round(w.GHI, 1), "dni": round(w.DNI, 1), "dhi": round(w.DHI, 1), "gti": round(w.GTI, 1),
		"air_temp": round(w.Temp, 1), "cloud_opacity": round(w.Cloud, 1), "relative_humidity": round(w.RH, 1),
		"precipitation_rate": round(w.Rain, 2), "precipitable_water": round(w.PW, 1), curtailCol: flag}
}

func round(v float64, d int) float64 {
	p := 1.0
	for range d {
		p *= 10
	}
	return float64(int64(v*p+0.5)) / p
}

func (f *Feeder) push(id string, rows []map[string]any) error {
	err := f.call(http.MethodPost, "/api/v1/ingest/measurements", map[string]any{"batch_id": id, "rows": rows}, nil)
	f.mu.Lock()
	defer f.mu.Unlock()
	if err != nil {
		f.lastErr = err.Error()
		return err
	}
	f.pushes, f.pushAt, f.lastErr = f.pushes+1, time.Now(), ""
	return nil
}

func (f *Feeder) sync() bool {
	f.mu.Lock()
	synced := f.synced
	f.mu.Unlock()
	if synced {
		return true
	}
	var me struct {
		Name   string     `json:"name"`
		LastTS *time.Time `json:"last_ts"`
	}
	if err := f.call(http.MethodGet, "/api/v1/ingest/clients/me", nil, &me); err != nil {
		f.fail(err)
		return false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.client, f.synced, f.last = me.Name, true, f.start.Add(-time.Minute)
	if me.LastTS != nil {
		f.last = *me.LastTS
	}
	return true
}

// step delivers every period that is due and not yet accepted, one plant day per batch.
// A period whose weather is not available yet stops the round; the next one retries it.
func (f *Feeder) step(now time.Time) {
	f.mu.Lock()
	ready, paused, batch := f.key != "", f.paused, f.batch
	f.mu.Unlock()
	if !ready || paused || !f.sync() {
		return
	}
	f.mu.Lock()
	last := f.last
	f.mu.Unlock()
	pending := Pending(last, Due(now, batch))
	if len(pending) == 0 {
		return
	}
	day := func(t time.Time) time.Time {
		l := t.In(ict)
		return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, ict)
	}
	wx, err := f.wx.Fetch(day(pending[0]), day(pending[len(pending)-1]), now)
	if err != nil {
		f.fail(err)
		return
	}
	for len(pending) > 0 {
		var rows []map[string]any
		d, end := day(pending[0]), pending[0]
		for len(pending) > 0 && day(pending[0]).Equal(d) {
			w, ok := wx[pending[0].Unix()]
			if !ok {
				break
			}
			rows, end = append(rows, f.row(pending[0], w, nil)), pending[0]
			pending = pending[1:]
		}
		if len(rows) == 0 {
			f.fail(fmt.Errorf("chưa có thời tiết Open-Meteo cho kỳ %s", pending[0].In(ict).Format("02/01 15:04")))
			return
		}
		if f.push("syn-"+rows[0]["ts"].(string)+"-"+end.In(ict).Format("1504"), rows) != nil {
			return
		}
		f.mu.Lock()
		f.last = end
		f.mu.Unlock()
		if len(pending) > 0 && day(pending[0]).Equal(d) {
			return
		}
	}
}

// correct re-sends one period with its real weather and a hand-set output (a back-office correction).
func (f *Feeder) correct(at time.Time, p float64) error {
	l := at.In(ict)
	d := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, ict)
	wx, err := f.wx.Fetch(d, d, time.Now())
	if err != nil {
		return err
	}
	w, ok := wx[at.Unix()]
	if !ok {
		return fmt.Errorf("không có kỳ %s (chỉ 06:00–19:00, phút :00 hoặc :30)", l.Format("02/01/2006 15:04"))
	}
	return f.push(fmt.Sprintf("correct-%s-%d", l.Format("200601021504"), time.Now().UnixNano()), []map[string]any{f.row(at, w, &p)})
}

func (f *Feeder) state() map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	mode := "realtime"
	if f.batch {
		mode = "batch"
	}
	st := map[string]any{"configured": f.key != "", "client": f.client, "paused": f.paused, "mode": mode,
		"pushes": f.pushes, "last_error": f.lastErr, "start": f.start, "library_rows": len(f.synth.lib),
		"weather": "Open-Meteo (thời tiết thực tại nhà máy)"}
	if !f.last.IsZero() && f.synced {
		st["last_ts"] = f.last
	}
	if !f.pushAt.IsZero() {
		st["last_push_at"] = f.pushAt
	}
	return st
}

func (f *Feeder) control(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var body struct {
			Action string  `json:"action"`
			Mode   string  `json:"mode"`
			TS     string  `json:"ts"`
			P      float64 `json:"p"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "JSON không hợp lệ", http.StatusBadRequest)
			return
		}
		switch body.Action {
		case "pause", "resume":
			f.mu.Lock()
			f.paused = body.Action == "pause"
			f.mu.Unlock()
			if body.Action == "resume" {
				go f.step(time.Now())
			}
		case "mode":
			f.mu.Lock()
			f.batch = body.Mode == "batch"
			f.mu.Unlock()
		case "correct":
			at, err := time.Parse(time.RFC3339, body.TS)
			if err == nil {
				err = f.correct(at, body.P)
			}
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
		default:
			http.Error(w, "action: pause | resume | mode | correct", http.StatusBadRequest)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(f.state())
}

func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func main() {
	flags, err := loadFlags(env("TMS_SIM_FLAG_DIR", "/flags"))
	if err != nil {
		panic(err)
	}
	dir := env("TMS_SIM_DATA_DIR", "/data")
	lib, err := loadLibrary([]string{dir + "/data_2024.csv", dir + "/data_2025.csv"}, flags)
	if err != nil {
		panic(err)
	}
	days, _ := strconv.Atoi(env("TMS_FEED_HISTORY_DAYS", "365"))
	now := time.Now().In(ict)
	f := &Feeder{synth: NewSynth(lib, envFloat("TMS_PMAX_MW", 40)),
		wx:  &WxClient{lat: env("TMS_SITE_LAT", "11.8652"), lon: env("TMS_SITE_LON", "107.0174"), tilt: env("TMS_PV_TILT", "10"), azimuth: env("TMS_PV_AZIMUTH", "0"), http: &http.Client{Timeout: 60 * time.Second}},
		url: env("TMS_INGESTION_URL", "http://ingestion:8081"), key: os.Getenv("TMS_FEED_API_KEY"),
		start: time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, ict).AddDate(0, 0, -days)}
	go func() {
		for {
			f.step(time.Now())
			time.Sleep(30 * time.Second)
		}
	}()
	h := http.NewServeMux()
	h.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	h.HandleFunc("/api/v1/simulator", f.control)
	_ = http.ListenAndServe(":"+env("PORT", "8090"), h)
}
