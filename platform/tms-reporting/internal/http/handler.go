package httpapi

import (
	"encoding/csv"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/go-chi/chi/v5"
	"tms/go-kernel/httpx"
	"tms/reporting/internal/pg"
)

// SiteTZ: report days and naive inputs are plant-local.
var SiteTZ, _ = time.LoadLocation(pg.TZ)

type Handler struct {
	Store    *pg.Store
	PmaxMW   float64
	Intraday float64 // QĐ67 MAPE threshold for D
	Ahead    float64 // for D1/D2

	closedAt map[string]time.Time
}

// Products are the forecast products a day is closed for.
var Products = []string{"D", "D1", "D2"}

func (h *Handler) Routes(r chi.Router) {
	r.Get("/api/v1/reports/status", h.status)
	r.Get("/api/v1/reports/daily", h.daily)
	r.Get("/api/v1/reports/daily/{date}", h.dailyDetail)
	r.Get("/api/v1/reports/period", h.period)
	r.Get("/api/v1/reports/leaderboard", h.leaderboard)
	r.Get("/api/v1/reports/compare", h.compare)
	r.Get("/api/v1/reports/target", h.target)
	r.Get("/api/v1/export/forecast", h.exportForecast)
	r.Get("/api/v1/export/nsmo", h.exportNSMO)
	r.Get("/api/v1/export/report", h.exportReport)
	r.Get("/api/v1/export/status", h.exportStatus)
}

func (h *Handler) threshold(ftype string) float64 {
	if ftype == "D" {
		return h.Intraday
	}
	return h.Ahead
}

// ReportCutoff: the reported D1/D2 value for a target day is the last official issue
// before the NSMO 15:00 deadline of the issue day; D has no cutoff (rolling latest).
func ReportCutoff(ftype string, target time.Time) *time.Time {
	n := map[string]int{"D1": 1, "D2": 2}[ftype]
	if n == 0 {
		return nil
	}
	l := target.In(SiteTZ)
	t := time.Date(l.Year(), l.Month(), l.Day()-n, 15, 0, 0, 0, SiteTZ)
	return &t
}

// PreData: an intraday issue before the first daytime slot (06:00–06:30) has ended can only
// run weather-only, so its fallback is expected, not an outage, and is not counted.
func PreData(ftype string, issued time.Time) bool {
	l := issued.In(SiteTZ)
	return ftype == "D" && l.Hour()*60+l.Minute() < 6*60+30
}

// Range caps: per-day aggregates are cheap over the whole data span (the dataset calendar asks for
// all of it, 04/2024 onwards); per-period comparisons stay bounded.
const (
	maxDaysDaily = 5 * 366
	maxDaysSlots = 400
)

// parseRange reads from/to as plant-local dates (to inclusive) or RFC3339, at most maxDays apart.
func parseRange(r *http.Request, maxDays int) (from, to time.Time, err error) {
	q := r.URL.Query()
	parse := func(s string, end bool) (time.Time, error) {
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t, nil
		}
		t, err := time.ParseInLocation("2006-01-02", s, SiteTZ)
		if err == nil && end {
			t = t.AddDate(0, 0, 1)
		}
		return t, err
	}
	if from, err = parse(q.Get("from"), false); err != nil {
		return from, to, fmt.Errorf("'from' cần dạng YYYY-MM-DD")
	}
	if to, err = parse(q.Get("to"), true); err != nil {
		return from, to, fmt.Errorf("'to' cần dạng YYYY-MM-DD")
	}
	if !to.After(from) {
		return from, to, fmt.Errorf("khoảng ngày rỗng")
	}
	if to.Sub(from) > time.Duration(maxDays)*24*time.Hour {
		return from, to, fmt.Errorf("khoảng ngày tối đa %d ngày", maxDays)
	}
	return from, to, nil
}

// dateRange is parseRange as inclusive plant-local dates for the stored-report tables.
func dateRange(r *http.Request) (string, string, error) {
	from, to, err := parseRange(r, maxDaysDaily)
	if err != nil {
		return "", "", err
	}
	return from.In(SiteTZ).Format("2006-01-02"), to.Add(-time.Second).In(SiteTZ).Format("2006-01-02"), nil
}

func (h *Handler) status(w http.ResponseWriter, r *http.Request) {
	from, to, err := parseRange(r, maxDaysDaily)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	days, err := h.Store.Status(r.Context(), from, to, h.PmaxMW)
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	tot := map[string]any{"days": len(days)}
	var energy, insol float64
	var peak *pg.StatusDay
	obs := 0
	for i := range days {
		d := &days[i]
		energy += d.EnergyMWh
		insol += d.InsolKWhM2
		obs += d.NObserved
		if d.PeakMW != nil && (peak == nil || *d.PeakMW > *peak.PeakMW) {
			peak = d
		}
	}
	nDays := int(math.Round(to.Sub(from).Hours() / 24))
	tot["energy_mwh"] = energy
	tot["insolation_kwh_m2"] = insol
	tot["completeness_pct"] = float64(obs) / float64(max(nDays, 1)*pg.SlotsPerDay) * 100
	tot["days_missing"] = nDays - len(days)
	if peak != nil {
		tot["peak_mw"], tot["peak_ts"] = peak.PeakMW, peak.PeakTS
	}
	httpx.JSON(w, 200, map[string]any{"from": from, "to": to, "summary": tot, "rows": days})
}

// Graded is the accuracy summary over a set of points.
type Graded struct {
	MAPE      *float64         `json:"mape"`
	SumAPE    float64          `json:"sum_ape"`
	N         int              `json:"n"`
	NForecast int              `json:"n_forecast"`
	NActual   int              `json:"n_with_actual"`
	NCurtail  int              `json:"n_curtailed"`
	SumErr    float64          `json:"sum_err"`
	MaxAPE    *float64         `json:"max_ape"`
	MaxAPETS  *time.Time       `json:"max_ape_ts"`
	Threshold float64          `json:"threshold"`
	Pass      *bool            `json:"pass"`
	Rows      []map[string]any `json:"rows"`
}

// Grade applies QĐ67: APE = |pred-actual|/Pđm×100 on daytime (cos_zenith > 0)
// points that already have an actual. Points without actual are counted, not graded;
// curtailed points (dispatcher capped P) are counted and excluded.
func Grade(points []pg.Point, pmax, threshold float64) Graded {
	g := Graded{NForecast: len(points), Threshold: threshold, Rows: []map[string]any{}}
	for _, p := range points {
		row := map[string]any{"valid_ts": p.ValidTS, "issued_at": p.IssuedAt, "run_id": p.RunID, "model_version": p.ModelVersion,
			"horizon_step": p.HorizonStep, "p_pred_mw": p.PPredMW, "p_actual_mw": p.PActualMW, "curtailed": p.Curtailed,
			"cloud_opacity": p.Cloud}
		g.Rows = append(g.Rows, row)
		if p.PActualMW == nil {
			continue
		}
		g.NActual++
		if p.CosZenith == nil || *p.CosZenith <= 0 {
			continue
		}
		if p.Curtailed {
			g.NCurtail++
			continue
		}
		ape := math.Abs(p.PPredMW-*p.PActualMW) / pmax * 100
		row["ape_pct"] = ape
		g.SumAPE += ape
		g.SumErr += p.PPredMW - *p.PActualMW
		g.N++
		if g.MaxAPE == nil || ape > *g.MaxAPE {
			g.MaxAPE, g.MaxAPETS = &ape, &p.ValidTS
		}
	}
	if g.N > 0 {
		mape := g.SumAPE / float64(g.N)
		pass := mape <= threshold
		g.MAPE, g.Pass = &mape, &pass
	}
	return g
}

func (h *Handler) daily(w http.ResponseWriter, r *http.Request) {
	from, to, err := dateRange(r)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	rows, err := h.Store.Reports(r.Context(), from, to, r.URL.Query().Get("type"))
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	httpx.JSON(w, 200, map[string]any{"rows": rows})
}

func (h *Handler) dailyDetail(w http.ResponseWriter, r *http.Request) {
	day, ftype := chi.URLParam(r, "date"), r.URL.Query().Get("type")
	if _, err := time.Parse("2006-01-02", day); err != nil || ftype == "" {
		httpx.Fail(w, 400, "Cần ngày dạng YYYY-MM-DD và 'type'")
		return
	}
	revs, err := h.Store.Revisions(r.Context(), day, ftype)
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	if len(revs) == 0 {
		httpx.Fail(w, 404, "Ngày này chưa được chốt")
		return
	}
	httpx.JSON(w, 200, map[string]any{"report": revs[0], "revisions": revs})
}

func (h *Handler) period(w http.ResponseWriter, r *http.Request) {
	unit := r.URL.Query().Get("granularity")
	if unit != "week" && unit != "month" {
		httpx.Fail(w, 400, "granularity phải là week hoặc month")
		return
	}
	from, to, err := dateRange(r)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	rows, err := h.Store.Period(r.Context(), unit, from, to, r.URL.Query().Get("type"))
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	httpx.JSON(w, 200, map[string]any{"granularity": unit, "rows": rows})
}

func (h *Handler) leaderboard(w http.ResponseWriter, r *http.Request) {
	ftype := r.URL.Query().Get("type")
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if ftype == "" {
		httpx.Fail(w, 400, "Cần 'type'")
		return
	}
	if days <= 0 || days > 400 {
		days = 14
	}
	since := time.Now().In(SiteTZ).AddDate(0, 0, -days).Format("2006-01-02")
	rows, err := h.Store.Leaderboard(r.Context(), ftype, since)
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	httpx.JSON(w, 200, map[string]any{"type": ftype, "days": days, "threshold": h.threshold(ftype), "rows": rows})
}

// Targets describes the predefined forecast targets.
var Targets = []map[string]any{
	{"type": "D", "label": "Trong ngày", "horizon": "4 giờ tới", "issue": "mỗi 30 phút, 05:35–18:35", "rule": "mỗi mốc lấy bản phát hành mới nhất trước mốc đó"},
	{"type": "D1", "label": "Ngày tới", "horizon": "cả ngày D+1", "issue": "07:30 và 14:30", "rule": "bản chính thức cuối cùng trước 15:00 ngày D"},
	{"type": "D2", "label": "Ngày kia", "horizon": "cả ngày D+2", "issue": "07:30 và 14:30", "rule": "bản chính thức cuối cùng trước 15:00 ngày D"},
}

// Stats summarises graded rows (those carrying ape_pct) restricted to `keep` timestamps (nil = all).
type Stats struct {
	N      int              `json:"n"`
	MAPE   *float64         `json:"mape"`
	MAE    *float64         `json:"mae_mw"`
	Bias   *float64         `json:"bias_mw"`
	MaxErr *float64         `json:"max_err_mw"`
	Pass   *bool            `json:"pass"`
	Daily  []map[string]any `json:"daily"`
	Hourly []map[string]any `json:"hourly"`
	Cloud  []map[string]any `json:"cloud"`
}

// Cloud classes of the measured cloud_opacity (%) at the forecast timestamp.
var cloudClasses = []struct {
	Key   string
	Upper float64
}{{"Trời quang (< 30%)", 30}, {"Mây vừa (30–70%)", 70}, {"Nhiều mây (≥ 70%)", 101}}

func summarize(g Graded, keep map[time.Time]bool, threshold float64) Stats {
	st := Stats{Daily: []map[string]any{}, Hourly: []map[string]any{}, Cloud: []map[string]any{}}
	var ape, abs, bias, maxe float64
	type acc struct{ s, e, n float64 }
	add := func(m map[string]*acc, k string, a, e float64) {
		if m[k] == nil {
			m[k] = &acc{}
		}
		m[k].s, m[k].e, m[k].n = m[k].s+a, m[k].e+e, m[k].n+1
	}
	day, hour, cloud := map[string]*acc{}, map[string]*acc{}, map[string]*acc{}
	for _, row := range g.Rows {
		a, graded := row["ape_pct"].(float64)
		ts := row["valid_ts"].(time.Time)
		if !graded || (keep != nil && !keep[ts]) {
			continue
		}
		e := row["p_pred_mw"].(float64) - *row["p_actual_mw"].(*float64)
		st.N++
		ape, abs, bias, maxe = ape+a, abs+math.Abs(e), bias+e, math.Max(maxe, math.Abs(e))
		l := ts.In(SiteTZ)
		add(day, l.Format("2006-01-02"), a, e)
		add(hour, fmt.Sprintf("%02d", l.Hour()), a, e)
		if c, ok := row["cloud_opacity"].(*float64); ok && c != nil {
			for _, cl := range cloudClasses {
				if *c < cl.Upper {
					add(cloud, cl.Key, a, e)
					break
				}
			}
		}
	}
	if st.N == 0 {
		return st
	}
	n := float64(st.N)
	m, ma, b := ape/n, abs/n, bias/n
	pass := m <= threshold
	st.MAPE, st.MAE, st.Bias, st.MaxErr, st.Pass = &m, &ma, &b, &maxe, &pass
	list := func(m map[string]*acc, key string) []map[string]any {
		out := []map[string]any{}
		for k, a := range m {
			out = append(out, map[string]any{key: k, "n": int(a.n), "mape": a.s / a.n, "bias_mw": a.e / a.n})
		}
		sort.Slice(out, func(i, j int) bool { return out[i][key].(string) < out[j][key].(string) })
		return out
	}
	st.Daily, st.Hourly = list(day, "day"), list(hour, "hour")
	for _, h := range st.Hourly {
		h["hour"], _ = strconv.Atoi(h["hour"].(string))
	}
	for _, cl := range cloudClasses { // fixed order, empty classes left out
		if a := cloud[cl.Key]; a != nil {
			st.Cloud = append(st.Cloud, map[string]any{"cloud": cl.Key, "n": int(a.n), "mape": a.s / a.n, "bias_mw": a.e / a.n})
		}
	}
	return st
}

// compare grades the official stream and each named model (their official, shadow and
// backtest runs) over a range, by the reporting rules, overall and on the timestamps all
// of them graded — so no model is favoured by easier hours.
func (h *Handler) compare(w http.ResponseWriter, r *http.Request) {
	from, to, err := parseRange(r, maxDaysSlots)
	ftype := r.URL.Query().Get("type")
	if err != nil || h.threshold(ftype) == 0 || (ftype != "D" && ftype != "D1" && ftype != "D2") {
		httpx.Fail(w, 400, "Cần 'type' (D|D1|D2) và from/to dạng YYYY-MM-DD")
		return
	}
	keys := []string{}
	if r.URL.Query().Get("official") != "0" {
		keys = append(keys, "")
	}
	for _, m := range strings.Split(r.URL.Query().Get("models"), ",") {
		if m = strings.TrimSpace(m); m != "" {
			keys = append(keys, m)
		}
	}
	if len(keys) == 0 || len(keys) > 8 {
		httpx.Fail(w, 400, "Chọn từ 1 đến 8 mô hình")
		return
	}
	thr := h.threshold(ftype)
	graded := make([]Graded, len(keys))
	count := map[time.Time]int{}
	scored := 0 // a model with nothing graded in the range would empty the intersection for everyone
	for i, k := range keys {
		pts, err := h.Store.Points(r.Context(), pg.PointFilter{Type: ftype, Model: k, From: from, To: to, WithAnalysis: true})
		if err != nil {
			httpx.Fail(w, 500, err.Error())
			return
		}
		graded[i] = Grade(pts, h.PmaxMW, thr)
		any := false
		for _, row := range graded[i].Rows {
			if _, ok := row["ape_pct"]; ok {
				count[row["valid_ts"].(time.Time)]++
				any = true
			}
		}
		if any {
			scored++
		}
	}
	common := map[time.Time]bool{}
	for ts, n := range count {
		if n == scored {
			common[ts] = true
		}
	}
	out := make([]map[string]any, len(keys))
	for i, k := range keys {
		out[i] = map[string]any{"model_version": k, "official": k == "", "n_forecast": graded[i].NForecast,
			"n_curtailed": graded[i].NCurtail, "own": summarize(graded[i], nil, thr), "common": summarize(graded[i], common, thr)}
	}
	httpx.JSON(w, 200, map[string]any{"type": ftype, "threshold": thr, "n_common": len(common), "rows": out})
}

func (h *Handler) targetPoints(r *http.Request) (string, time.Time, []pg.Point, error) {
	ftype := r.URL.Query().Get("type")
	day, err := time.ParseInLocation("2006-01-02", r.URL.Query().Get("date"), SiteTZ)
	if err != nil || (ftype != "D" && ftype != "D1" && ftype != "D2") {
		return "", day, nil, fmt.Errorf("Cần 'type' (D|D1|D2) và 'date' dạng YYYY-MM-DD")
	}
	pts, err := h.Store.Points(r.Context(), pg.PointFilter{Type: ftype, From: day, To: day.AddDate(0, 0, 1)})
	return ftype, day, pts, err
}

// target is the forecast report of one predefined target for a day: the official
// (champion) stream by the reporting rule, actuals where they exist, and its lineage.
func (h *Handler) target(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("type") == "" {
		httpx.JSON(w, 200, map[string]any{"targets": Targets})
		return
	}
	ftype, day, pts, err := h.targetPoints(r)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	g := Grade(pts, h.PmaxMW, h.threshold(ftype))
	expected, err := h.Store.ExpectedDaytime(r.Context(), day)
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	var energy, peak float64
	var peakTS *time.Time
	runs, fallback := map[string]bool{}, 0
	for _, p := range pts {
		energy += p.PPredMW * 0.5
		if p.PPredMW > peak {
			peak, peakTS = p.PPredMW, &p.ValidTS
		}
		if !runs[p.RunID] && p.Fallback && !PreData(ftype, p.IssuedAt) {
			fallback++
		}
		runs[p.RunID] = true
	}
	lineage, err := h.Store.RunsByID(r.Context(), sortedKeys(runs))
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	issues := []pg.Issue{} // D1/D2: every issue before the deadline (07:30 and 14:30), not only the reported one
	if cutoff := ReportCutoff(ftype, day); cutoff != nil {
		if issues, err = h.Store.Issues(r.Context(), ftype, day, day.AddDate(0, 0, 1), *cutoff); err != nil {
			httpx.Fail(w, 500, err.Error())
			return
		}
	}
	httpx.JSON(w, 200, map[string]any{"targets": Targets, "type": ftype, "threshold": g.Threshold, "issues": issues,
		"summary": map[string]any{"n_steps": len(pts), "n_with_actual": g.NActual, "energy_pred_mwh": energy, "peak_pred_mw": peak,
			"peak_ts": peakTS, "fallback_runs": fallback, "accuracy": summarize(g, nil, g.Threshold),
			"n_expected": expected, "coverage": Coverage(g, expected)},
		"runs": lineage, "rows": g.Rows})
}

func (h *Handler) exportForecast(w http.ResponseWriter, r *http.Request) {
	ftype, day, pts, err := h.targetPoints(r)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	g := Grade(pts, h.PmaxMW, h.threshold(ftype))
	out := make([][]string, len(g.Rows))
	for i, row := range g.Rows {
		actual, ape := "", ""
		if a := row["p_actual_mw"].(*float64); a != nil {
			actual = f2(*a)
		}
		if a, ok := row["ape_pct"].(float64); ok {
			ape = f2(a)
		}
		out[i] = []string{row["valid_ts"].(time.Time).In(SiteTZ).Format("02/01/2006 15:04"), f2(row["p_pred_mw"].(float64)), actual, ape,
			row["issued_at"].(time.Time).In(SiteTZ).Format("02/01/2006 15:04"), row["model_version"].(string), strconv.FormatBool(row["curtailed"].(bool))}
	}
	csvOut(w, "du_bao_"+ftype+"_"+day.Format("20060102")+".csv",
		[]string{"thoi_diem", "p_du_bao_mw", "p_thuc_te_mw", "ape_pct", "phat_hanh_luc", "mo_hinh", "gioi_han_cong_suat"}, out)
}

func csvOut(w http.ResponseWriter, name string, header []string, rows [][]string) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename="+name)
	_, _ = w.Write([]byte("\xEF\xBB\xBF")) // BOM so Excel reads UTF-8
	cw := csv.NewWriter(w)
	_ = cw.Write(header)
	_ = cw.WriteAll(rows)
	cw.Flush()
}

func f2(v float64) string { return strconv.FormatFloat(v, 'f', 3, 64) }

func opt(v *float64) string {
	if v == nil {
		return ""
	}
	return f2(*v)
}

// exportNSMO is the file to submit on SMOV: the official forecast of one product
// for a target day, the last issue before the deadline (or the newest so far).
func (h *Handler) exportNSMO(w http.ResponseWriter, r *http.Request) {
	ftype := r.URL.Query().Get("type")
	day, err := time.ParseInLocation("2006-01-02", r.URL.Query().Get("date"), SiteTZ)
	if err != nil || h.threshold(ftype) == 0 || (ftype != "D" && ftype != "D1" && ftype != "D2") {
		httpx.Fail(w, 400, "Cần 'type' (D|D1|D2) và 'date' dạng YYYY-MM-DD")
		return
	}
	pts, err := h.Store.Points(r.Context(), pg.PointFilter{Type: ftype, From: day, To: day.AddDate(0, 0, 1)})
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	if len(pts) == 0 {
		httpx.Fail(w, 404, "Chưa có bản dự báo chính thức cho ngày này")
		return
	}
	out := make([][]string, len(pts))
	for i, p := range pts {
		out[i] = []string{p.ValidTS.In(SiteTZ).Format("02/01/2006 15:04"), f2(p.PPredMW), p.IssuedAt.In(SiteTZ).Format("02/01/2006 15:04")}
	}
	csvOut(w, "nsmo_"+ftype+"_"+day.Format("20060102")+".csv", []string{"thoi_diem", "p_du_bao_mw", "phat_hanh_luc"}, out)
}

func (h *Handler) exportReport(w http.ResponseWriter, r *http.Request) {
	from, to, err := dateRange(r)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	rows, err := h.Store.Reports(r.Context(), from, to, r.URL.Query().Get("type"))
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].ReportDate < rows[j].ReportDate })
	out := make([][]string, len(rows))
	for i, d := range rows {
		pass := ""
		if d.Pass != nil {
			pass = strconv.FormatBool(*d.Pass)
		}
		cov, bias := "", ""
		if d.NExpected != nil {
			cov = f2(Coverage(Graded{N: d.NPoints, NCurtail: d.NCurtailed}, *d.NExpected) * 100)
		}
		if d.SumErr != nil && d.NPoints > 0 {
			bias = f2(*d.SumErr / float64(d.NPoints))
		}
		out[i] = []string{d.ReportDate, d.ForecastType, strconv.Itoa(d.Revision), d.Status, f2(d.Completeness * 100), cov,
			strconv.Itoa(d.NPoints), opt(d.MAPE), f2(d.Threshold), pass, bias, opt(d.MaxAPE), opt(d.EnergyPredMWh), opt(d.EnergyActualMWh),
			strconv.Itoa(d.FallbackSlots)}
	}
	csvOut(w, "bao_cao_ngay.csv", []string{"ngay", "loai", "phien_ban", "trang_thai", "du_lieu_pct", "phu_du_bao_pct", "so_diem",
		"mape_pct", "nguong_pct", "dat", "lech_tb_mw", "ape_lon_nhat_pct", "san_luong_du_bao_mwh", "san_luong_thuc_te_mwh", "so_moc_du_phong"}, out)
}

func (h *Handler) exportStatus(w http.ResponseWriter, r *http.Request) {
	from, to, err := parseRange(r, maxDaysDaily)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	days, err := h.Store.Status(r.Context(), from, to, h.PmaxMW)
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	out := make([][]string, 0, len(days))
	for _, d := range days {
		peak := ""
		if d.PeakMW != nil {
			peak = f2(*d.PeakMW)
		}
		out = append(out, []string{d.Day, strconv.Itoa(d.NObserved), f2(d.Completeness), f2(d.EnergyMWh), peak,
			f2(d.InsolKWhM2), f2(d.CapFactor), opt(d.AvgTemp), strconv.Itoa(d.NCurtailed)})
	}
	csvOut(w, "hien_trang.csv", []string{"ngay", "so_diem_do", "day_du_pct", "san_luong_mwh", "dinh_mw",
		"buc_xa_kwh_m2", "he_so_cong_suat_pct", "nhiet_do_tb_c", "so_moc_gioi_han"}, out)
}
