// Command tms-simulator is the demo feeder: a fake enterprise data system that reports the
// real weather at the plant (Open-Meteo) together with the plant's output. The output is
// the plant's own measurement for that very period when the plant has sent it (SCADA
// 04/2024 → 12/2026, plant_power_30p.csv); for later periods it is synthesised from the
// weather with analogs of that measured history. It pushes every period through the
// public ingest API on its own and never calls forecast, training or report endpoints —
// the platform reacts to the data exactly as in production.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/http"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

const curtailCol = "che_do_dieu_khien"

var ict = time.FixedZone("ICT", 7*60*60)

const slot = 30 * time.Minute

type Feeder struct {
	mu      sync.Mutex
	synth   atomic.Pointer[Synth]
	library string // what the analogs are: measured output paired with which weather
	plant   *Plant
	flags   map[string]float64 // curtailment (Remote) flags declared by the plant, 2024–2025
	pmax    float64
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
	sent    map[string]int      // rows pushed since start, by power source
	resend  string              // progress of a running re-send, "" when idle
	manual  map[int64]time.Time // periods the operator sent through the form → never auto-sent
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
		b, _ := io.ReadAll(resp.Body)
		var e struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(b, &e)
		return &httpErr{resp.StatusCode, e.Message, b}
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

type httpErr struct {
	code int
	msg  string
	body []byte
}

func (e *httpErr) Error() string { return fmt.Sprintf("HTTP %d: %s", e.code, e.msg) }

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

// Power is the output reported for period t: the plant's measurement when it exists
// (curtailment flag only when the plant declared one; NULL = not declared), else the
// synthesised value with its simulated dispatch cap.
func (f *Feeder) Power(t time.Time, w Wx) (p float64, flag any, source string) {
	if v, ok := f.plant.At(t); ok {
		if c, known := f.flags[t.In(ict).Format("2006-01-02 15:04")]; known {
			flag = int(c)
		}
		return math.Min(v, f.pmax), flag, "real"
	}
	v, curtailed := f.synth.Load().Power(t, w)
	if curtailed {
		return v, 1, "synthetic"
	}
	return v, 0, "synthetic"
}

func (f *Feeder) row(t time.Time, w Wx) (map[string]any, string) {
	p, flag, source := f.Power(t, w)
	r := map[string]any{"ts": t.In(ict).Format(time.RFC3339), "p_thuc_phat_mw": round(p, 3),
		"ghi": round(w.GHI, 1), "dni": round(w.DNI, 1), "dhi": round(w.DHI, 1), "gti": round(w.GTI, 1),
		"air_temp": round(w.Temp, 1), "cloud_opacity": round(w.Cloud, 1), "relative_humidity": round(w.RH, 1),
		"precipitation_rate": round(w.Rain, 2)}
	if !math.IsNaN(w.PW) {
		r["precipitable_water"] = round(w.PW, 1)
	}
	if flag != nil {
		r[curtailCol] = flag
	}
	return r, source
}

// rows builds one batch and counts it by power source.
func (f *Feeder) rows(ts []time.Time, wx map[int64]Wx) ([]map[string]any, map[string]int) {
	var out []map[string]any
	by := map[string]int{}
	for _, t := range ts {
		r, src := f.row(t, wx[t.Unix()])
		out = append(out, r)
		by[src]++
	}
	return out, by
}

func round(v float64, d int) float64 {
	p := 1.0
	for range d {
		p *= 10
	}
	return float64(int64(v*p+0.5)) / p
}

func (f *Feeder) push(id string, rows []map[string]any, by map[string]int) error {
	err := f.call(http.MethodPost, "/api/v1/ingest/measurements", map[string]any{"batch_id": id, "rows": rows}, nil)
	f.mu.Lock()
	defer f.mu.Unlock()
	if err != nil {
		f.lastErr = err.Error()
		return err
	}
	f.pushes, f.pushAt, f.lastErr = f.pushes+1, time.Now(), ""
	for k, v := range by {
		f.sent[k] += v
	}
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
	due := Pending(last, Due(now, batch))
	var pending []time.Time
	f.mu.Lock()
	for _, t := range due {
		if _, hand := f.manual[t.Unix()]; !hand {
			pending = append(pending, t)
		}
	}
	if len(pending) == 0 && len(due) > 0 {
		f.last = due[len(due)-1] // everything due was sent by hand
	}
	f.mu.Unlock()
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
		var ts []time.Time
		d := day(pending[0])
		for len(pending) > 0 && day(pending[0]).Equal(d) {
			if _, ok := wx[pending[0].Unix()]; !ok {
				break
			}
			ts, pending = append(ts, pending[0]), pending[1:]
		}
		if len(ts) == 0 {
			f.fail(fmt.Errorf("chưa có thời tiết Open-Meteo cho kỳ %s", pending[0].In(ict).Format("02/01 15:04")))
			return
		}
		rows, by := f.rows(ts, wx)
		end := ts[len(ts)-1]
		if f.push("syn-"+rows[0]["ts"].(string)+"-"+end.In(ict).Format("1504"), rows, by) != nil {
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

const grace = 2 * time.Minute

func (f *Feeder) hand(t time.Time) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.manual[t.Unix()]
	return ok
}

// ParseSlot reads a period start (RFC3339, or plant-local "2006-01-02T15:04" / "2006-01-02 15:04")
// and enforces the contract: minute :00 or :30, 06:00–19:00 local, and in progress at `now` — the
// plant speaks for the period it is living through (plus a short grace for a click at the bell);
// periods that ended are the automatic system's.
func ParseSlot(v any, now time.Time) (time.Time, error) {
	s, _ := v.(string)
	t, err := time.Parse(time.RFC3339, s)
	for _, layout := range []string{"2006-01-02T15:04", "2006-01-02 15:04"} {
		if err != nil {
			t, err = time.ParseInLocation(layout, s, ict)
		}
	}
	if err != nil {
		return t, fmt.Errorf("thời điểm %q không hợp lệ", s)
	}
	l := t.In(ict)
	hm := l.Hour()*60 + l.Minute()
	switch {
	case l.Second() != 0 || l.Minute()%30 != 0:
		return t, fmt.Errorf("kỳ phải bắt đầu ở phút :00 hoặc :30")
	case hm < 6*60 || hm > 19*60:
		return t, fmt.Errorf("chỉ nhận kỳ 06:00–19:00")
	case t.After(now):
		return t, fmt.Errorf("kỳ %s chưa bắt đầu", l.Format("15:04"))
	case !t.Add(slot + grace).After(now):
		return t, fmt.Errorf("kỳ %s đã kết thúc lúc %s, chỉ nhận kỳ đang diễn ra", l.Format("15:04"), l.Add(slot).Format("15:04"))
	}
	return t, nil
}

// draft is what the automatic system would send for period t: a starting point for the form.
func (f *Feeder) draft(t time.Time) (map[string]any, string, error) {
	l := t.In(ict)
	d := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, ict)
	wx, err := f.wx.Fetch(d, d, time.Now())
	if err != nil {
		return nil, "", err
	}
	w, ok := wx[t.Unix()]
	if !ok {
		return nil, "", fmt.Errorf("chưa có thời tiết Open-Meteo cho kỳ %s", l.Format("02/01 15:04"))
	}
	r, src := f.row(t, w)
	return r, src, nil
}

type Reject struct {
	Index  int    `json:"index"`
	Field  string `json:"field"`
	Reason string `json:"reason"`
}

type Receipt struct {
	OK       int      `json:"rows_ok"`
	Rejected int      `json:"rows_rejected"`
	Report   []Reject `json:"report"`
	JobID    string   `json:"job_id,omitempty"`
}

// submit forwards operator rows through the public ingest API under the plant's key, after
// the slot rules. Accepted periods are marked as hand-sent so the automatic loop skips them;
// sending a period again is a correction (the platform keeps the newest value).
func (f *Feeder) submit(rows []map[string]any, now time.Time) (Receipt, error) {
	var rc Receipt
	var good []map[string]any
	var idx []int
	for i, r := range rows {
		t, err := ParseSlot(r["ts"], now)
		if err != nil {
			rc.Report = append(rc.Report, Reject{i, "ts", err.Error()})
			continue
		}
		r["ts"] = t.In(ict).Format(time.RFC3339)
		good, idx = append(good, r), append(idx, i)
	}
	if len(good) > 0 {
		var out Receipt
		err := f.call(http.MethodPost, "/api/v1/ingest/measurements",
			map[string]any{"batch_id": fmt.Sprintf("form-%d", now.UnixNano()), "rows": good}, &out)
		var he *httpErr
		if err != nil && !(errors.As(err, &he) && he.code == http.StatusUnprocessableEntity) {
			return rc, err
		}
		if he != nil {
			_ = json.Unmarshal(he.body, &out)
		}
		bad := map[int]bool{}
		for _, r := range out.Report {
			bad[r.Index] = true
			rc.Report = append(rc.Report, Reject{idx[r.Index], r.Field, r.Reason})
		}
		f.mu.Lock()
		for j, r := range good {
			if !bad[j] {
				t, _ := time.Parse(time.RFC3339, r["ts"].(string))
				f.manual[t.Unix()] = now
			}
		}
		f.sent["manual"] += out.OK
		f.pushes, f.pushAt = f.pushes+1, now
		f.mu.Unlock()
		rc.OK, rc.JobID = out.OK, out.JobID
	}
	rc.Rejected = len(rc.Report)
	return rc, nil
}

// resendRange re-delivers whole local days [from, to] already sent (capped at the newest
// accepted period) with the current power source — the back office re-issuing data after
// the plant sends better measurements. The platform keeps the newest value per period.
func (f *Feeder) resendRange(from, to time.Time) {
	f.mu.Lock()
	last := f.last
	f.mu.Unlock()
	ts := Pending(from.Add(-time.Minute), minTime(to.AddDate(0, 0, 1), last.Add(slot)))
	defer func() { f.mu.Lock(); f.resend = ""; f.mu.Unlock() }()
	if len(ts) == 0 {
		return
	}
	wx, err := f.wx.Fetch(from, to, time.Now())
	if err != nil {
		f.fail(err)
		return
	}
	stamp := time.Now().UnixNano()
	for i := 0; i < len(ts); {
		d := ts[i].In(ict).Format("2006-01-02")
		var day []time.Time
		for ; i < len(ts) && ts[i].In(ict).Format("2006-01-02") == d; i++ {
			if _, ok := wx[ts[i].Unix()]; ok && !f.hand(ts[i]) { // the plant's own figures stay
				day = append(day, ts[i])
			}
		}
		f.mu.Lock()
		f.resend = d
		f.mu.Unlock()
		if len(day) == 0 {
			continue
		}
		rows, by := f.rows(day, wx)
		if f.push(fmt.Sprintf("resend-%s-%d", d, stamp), rows, by) != nil {
			return
		}
	}
}

// useMeasuredAnalogs swaps the Solcast analog library for one built from the plant's
// measured output paired with Open-Meteo weather of the same periods — the same weather
// source the synthesis is queried with. Falls back silently: the Solcast library stays.
func (f *Feeder) useMeasuredAnalogs() {
	if f.plant.from.IsZero() {
		return
	}
	day := func(t time.Time) time.Time { return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, ict) }
	wx, err := f.wx.Fetch(day(f.plant.from), day(f.plant.to), time.Now())
	if err != nil {
		f.fail(fmt.Errorf("thư viện tương tự Open-Meteo: %w", err))
		return
	}
	if lib := f.plant.Analogs(wx, f.flags); len(lib) >= 2000 {
		f.synth.Store(NewSynth(lib, f.pmax))
		f.mu.Lock()
		f.library = fmt.Sprintf("công suất đo %s–%s + thời tiết Open-Meteo cùng kỳ", f.plant.from.Format("01/2006"), f.plant.to.Format("01/2006"))
		f.mu.Unlock()
	}
}

func (f *Feeder) state() map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	mode := "realtime"
	if f.batch {
		mode = "batch"
	}
	st := map[string]any{"configured": f.key != "", "client": f.client, "paused": f.paused, "mode": mode,
		"pushes": f.pushes, "last_error": f.lastErr, "start": f.start, "library_rows": len(f.synth.Load().lib),
		"library": f.library, "weather": "Open-Meteo (thời tiết thực tại nhà máy)", "sent": maps.Clone(f.sent),
		"plant_rows": len(f.plant.p), "pmax_mw": f.pmax}
	manual := map[string]time.Time{}
	for t, at := range f.manual {
		manual[time.Unix(t, 0).In(ict).Format(time.RFC3339)] = at
	}
	st["manual"] = manual
	if len(f.plant.p) > 0 {
		st["plant_from"], st["plant_to"] = f.plant.from, f.plant.to
	}
	if f.resend != "" {
		st["resending"] = f.resend
	}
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
			Action string           `json:"action"`
			Mode   string           `json:"mode"`
			TS     string           `json:"ts"`
			From   string           `json:"from"`
			To     string           `json:"to"`
			Rows   []map[string]any `json:"rows"`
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
		case "draft":
			t, err := ParseSlot(body.TS, time.Now())
			var row map[string]any
			var src string
			if err == nil {
				row, src, err = f.draft(t)
			}
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			writeJSON(w, map[string]any{"row": row, "source": src})
			return
		case "submit":
			if len(body.Rows) == 0 || len(body.Rows) > 2000 {
				http.Error(w, "submit cần 1–2000 dòng", http.StatusBadRequest)
				return
			}
			if f.key == "" {
				http.Error(w, "feeder chưa có khoá API", http.StatusServiceUnavailable)
				return
			}
			rc, err := f.submit(body.Rows, time.Now())
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadGateway)
				return
			}
			writeJSON(w, rc)
			return
		case "resend":
			from, err1 := time.ParseInLocation("2006-01-02", body.From, ict)
			to, err2 := time.ParseInLocation("2006-01-02", body.To, ict)
			f.mu.Lock()
			busy := f.resend != ""
			if err1 == nil && err2 == nil && !to.Before(from) && !busy {
				f.resend = body.From
			}
			f.mu.Unlock()
			switch {
			case err1 != nil || err2 != nil || to.Before(from):
				http.Error(w, "resend cần from ≤ to dạng YYYY-MM-DD", http.StatusBadRequest)
				return
			case busy:
				http.Error(w, "đang gửi lại một khoảng khác", http.StatusConflict)
				return
			}
			go f.resendRange(from, to)
		default:
			http.Error(w, "action: pause | resume | mode | resend | draft | submit", http.StatusBadRequest)
			return
		}
	}
	writeJSON(w, f.state())
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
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
	plant, err := loadPlant(env("TMS_SIM_PLANT_CSV", "/plant/plant_power_30p.csv"))
	if err != nil {
		panic(err)
	}
	days, _ := strconv.Atoi(env("TMS_FEED_HISTORY_DAYS", "365"))
	now := time.Now().In(ict)
	pmax := envFloat("TMS_PMAX_MW", 40)
	f := &Feeder{plant: plant, flags: flags, pmax: pmax, library: "công suất đo 2024–2025 + thời tiết Solcast", sent: map[string]int{}, manual: map[int64]time.Time{},
		wx:  &WxClient{lat: env("TMS_SITE_LAT", "11.8652"), lon: env("TMS_SITE_LON", "107.0174"), tilt: env("TMS_PV_TILT", "10"), azimuth: env("TMS_PV_AZIMUTH", "0"), http: &http.Client{Timeout: 60 * time.Second}},
		url: env("TMS_INGESTION_URL", "http://ingestion:8081"), key: os.Getenv("TMS_FEED_API_KEY"),
		start: time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, ict).AddDate(0, 0, -days)}
	f.synth.Store(NewSynth(lib, pmax))
	go f.useMeasuredAnalogs()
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
