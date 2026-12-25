// Package httpapi wires forecast orchestration endpoints.
package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"
	_ "time/tzdata" // plant timezone inside distroless/alpine images

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"tms/forecast/internal/inference"
	"tms/forecast/internal/pg"
	"tms/go-kernel/httpx"
)

// SiteTZ is the plant's wall clock: naive timestamps from the UI mean this zone.
var SiteTZ = mustTZ(pg.TZ)

// Handler orchestrates forecast requests.
type Handler struct {
	Store     *pg.Store
	Inference *inference.Client
	// Weather is the operational vintage source, e.g. "forecast:openmeteo" (demo: "forecast:demo").
	Weather string
	// MaxDataAge: a history model needs its last observed slot to have ended at most this long before the issue.
	MaxDataAge time.Duration
	// MaxShadow caps the challengers run next to the champion at every slot.
	MaxShadow int
}

// Routes mounts forecast endpoints.
func (h *Handler) Routes(r chi.Router) {
	r.Post("/api/v1/forecasts", h.create)
	r.Get("/api/v1/forecasts", h.list)
	r.Post("/api/v1/forecasts/backfill", h.backfill)
	r.Get("/api/v1/forecasts/runs", h.runs)
	r.Get("/api/v1/forecasts/runs/{id}", h.run)
	r.Get("/api/v1/schedules", h.schedules)
	r.Put("/api/v1/schedules/{id}", h.saveSchedule)
	r.Post("/api/v1/schedules/{id}/run", h.runSchedule)
}

// IssueReq is one forecast to issue.
type IssueReq struct {
	Type           string     `json:"type"`
	OriginTS       string     `json:"origin_ts"`
	ModelVersion   string     `json:"model_version"`
	IssuedBefore   string     `json:"issued_before"`
	IdempotencyKey string     `json:"idempotency_key"`
	Purpose        string     `json:"-"`
	Slot           *time.Time `json:"-"`
	FallbackReason string     `json:"-"`
	Trigger        string     `json:"-"`
}

// Issue runs the full lifecycle: record running → inference → persist rows +
// lineage atomically, or mark failed. Same key ⇒ same run, never a duplicate.
func (h *Handler) Issue(ctx context.Context, req IssueReq) (run pg.Run, existing bool, err error) {
	if req.Trigger == "" {
		req.Trigger = "manual"
	}
	origin := parseTS(req.OriginTS)
	if origin == nil {
		return pg.Run{}, false, badReq("origin_ts sai định dạng")
	}
	id, existing, err := h.Store.BeginRun(ctx, pg.NewRun{Key: req.IdempotencyKey, Type: req.Type, Origin: *origin,
		WeatherSource: h.Weather, Trigger: req.Trigger, ModelVersion: req.ModelVersion, Purpose: req.Purpose,
		Slot: req.Slot, FallbackReason: req.FallbackReason})
	if err != nil {
		return pg.Run{}, false, err
	}
	if existing {
		run, err = h.Store.GetRun(ctx, id)
		return run, true, err
	}
	res, err := h.Inference.Predict(ctx, req.Type, req.OriginTS, h.Weather, req.ModelVersion, req.IssuedBefore)
	if err == nil {
		err = h.finish(ctx, id, res)
	}
	if err != nil {
		_ = h.Store.FailRun(context.WithoutCancel(ctx), id, err.Error())
		return pg.Run{ID: id, Status: "failed"}, false, badReq(err.Error())
	}
	run, err = h.Store.GetRun(ctx, id)
	return run, false, err
}

func (h *Handler) finish(ctx context.Context, id string, res *inference.Result) error {
	origin, err := time.Parse(time.RFC3339, res.OriginTS)
	if err != nil {
		return fmt.Errorf("origin_ts từ inference sai định dạng: %w", err)
	}
	rows := make([]pg.Row, 0, len(res.Rows))
	for _, rr := range res.Rows {
		vt, err := time.Parse(time.RFC3339, rr.ValidTS)
		if err != nil {
			return fmt.Errorf("valid_ts sai định dạng: %w", err)
		}
		rows = append(rows, pg.Row{ValidTS: vt, HorizonStep: rr.HorizonStep, PPredMW: rr.PPredMW, P10MW: rr.P10MW, P90MW: rr.P90MW})
	}
	return h.Store.FinishRun(ctx, id, pg.Lineage{
		OriginTS: origin, ModelVersion: res.ModelVersion, HorizonSteps: res.HorizonSteps,
		WeatherIssuedAt: res.WeatherIssuedAt, DataCutoffAt: res.DataCutoffAt,
	}, rows)
}

type badReq string

func (e badReq) Error() string { return string(e) }

func fail(w http.ResponseWriter, err error) {
	var b badReq
	if errors.As(err, &b) {
		httpx.Fail(w, http.StatusBadRequest, err.Error())
		return
	}
	httpx.Fail(w, http.StatusInternalServerError, err.Error())
}

// create issues one what-if run. It is always 'analysis': official and shadow runs
// come only from the timetable, so a user action can never change a report.
func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var req IssueReq
	if !httpx.Decode(w, r, &req) {
		return
	}
	if req.Type == "" || req.OriginTS == "" || req.ModelVersion == "" {
		httpx.Fail(w, http.StatusBadRequest, "Cần 'type', 'origin_ts' và 'model_version'")
		return
	}
	if k := r.Header.Get("Idempotency-Key"); k != "" {
		req.IdempotencyKey = k
	}
	req.Purpose, req.Trigger, req.Slot, req.FallbackReason = "analysis", "manual", nil, ""
	run, _, err := h.Issue(r.Context(), req)
	if err != nil {
		fail(w, err)
		return
	}
	rows, err := h.Store.RunRows(r.Context(), run.ID)
	if err != nil {
		fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"run": run, "run_id": run.ID, "rows": rows})
}

type backtestReq struct {
	Type         string `json:"type"`
	From         string `json:"from"` // YYYY-MM-DD (plant-local)
	To           string `json:"to"`
	ModelVersion string `json:"model_version"`
}

const maxBacktestSlots = 400

// backfill is the backtest engine: it re-issues one model at every past timetable
// slot of the range, point-in-time (history and vintages known at that slot), as
// 'analysis' runs that never enter reports.
func (h *Handler) backfill(w http.ResponseWriter, r *http.Request) {
	var req backtestReq
	if !httpx.Decode(w, r, &req) {
		return
	}
	from, to := parseTS(req.From), parseTS(req.To)
	if req.Type == "" || req.ModelVersion == "" || from == nil || to == nil || to.Before(*from) {
		httpx.Fail(w, http.StatusBadRequest, "Cần type, model_version, from <= to")
		return
	}
	model, err := h.Store.ModelByVersion(r.Context(), req.ModelVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Fail(w, http.StatusBadRequest, "Không có mô hình "+req.ModelVersion)
		return
	}
	if err != nil {
		fail(w, err)
		return
	}
	spec, err := h.Store.ForecastTimetable(r.Context(), req.Type)
	if err != nil || spec == "" {
		httpx.Fail(w, http.StatusBadRequest, "Chưa có lịch phát hành cho "+req.Type)
		return
	}
	var slots []time.Time
	now := time.Now()
	for d := *from; !d.After(*to); d = d.AddDate(0, 0, 1) {
		day, _ := SlotsOn(spec, d)
		for _, s := range day {
			if s.Before(now) {
				slots = append(slots, s)
			}
		}
	}
	if len(slots) > maxBacktestSlots {
		httpx.Fail(w, http.StatusBadRequest, fmt.Sprintf("Tối đa %d mốc phát hành mỗi lượt (đang yêu cầu %d)", maxBacktestSlots, len(slots)))
		return
	}
	ok, failed, reused := 0, 0, 0
	var errs []map[string]string
	for _, s := range slots {
		run, existing, err := h.issueModel(r.Context(), req.Type, s, model, "analysis", "backtest", "")
		switch {
		case err != nil:
			failed++
			if len(errs) < 10 {
				errs = append(errs, map[string]string{"slot_ts": s.Format(time.RFC3339), "error": err.Error()})
			}
		case existing && run.Status == "succeeded":
			reused++
		default:
			ok++
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"requested": len(slots), "issued": ok, "reused": reused, "failed": failed, "errors": errs})
}

// list: run_id → that run's rows; type + target_date → every stream covering the
// plant-local day (official, each shadow and each analysis model), the reported
// D1/D2 issue rule applied unless live=1 (newest issue). purpose narrows the streams.
func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if id := q.Get("run_id"); id != "" {
		rows, err := h.Store.RunRows(r.Context(), id)
		if err != nil {
			fail(w, err)
			return
		}
		httpx.JSON(w, http.StatusOK, map[string]any{"count": len(rows), "rows": rows})
		return
	}
	ftype := q.Get("type")
	day, err := time.ParseInLocation("2006-01-02", q.Get("target_date"), SiteTZ)
	if Horizon[ftype] == 0 || err != nil {
		httpx.Fail(w, http.StatusBadRequest, "Cần 'type' (D|D1|D2) và 'target_date' dạng YYYY-MM-DD, hoặc 'run_id'")
		return
	}
	cutoff := ReportCutoff(ftype, day)
	if q.Get("live") == "1" {
		cutoff = nil
	}
	rows, err := h.Store.Series(r.Context(), ftype, day, day.AddDate(0, 0, 1), cutoff, q.Get("purpose"))
	if err != nil {
		fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"type": ftype, "target_date": q.Get("target_date"), "cutoff": cutoff, "rows": rows})
}

func (h *Handler) runs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	rows, err := h.Store.Runs(r.Context(), pg.RunFilter{
		Type: q.Get("type"), Status: q.Get("status"), Purpose: q.Get("purpose"), ModelVersion: q.Get("model_version"),
		From: parseTS(q.Get("from")), To: parseTS(q.Get("to")), Limit: limit,
		SkipActuals: q.Get("actuals") == "0",
	})
	if err != nil {
		fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"rows": rows})
}

func (h *Handler) run(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	run, err := h.Store.GetRun(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusNotFound, "không tìm thấy run")
		return
	}
	rows, err := h.Store.RunRows(r.Context(), id)
	if err != nil {
		fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"run": run, "rows": rows})
}

// schedules lists the timetable with the next issue instant of each forecast row.
func (h *Handler) schedules(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Store.Schedules(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	now := time.Now()
	out := make([]map[string]any, len(rows))
	for i, s := range rows {
		var next *time.Time
		if s.AtTimes != nil && s.Enabled {
			if t, ok := NextSlot(*s.AtTimes, now); ok {
				next = &t
			}
		}
		out[i] = map[string]any{"id": s.ID, "kind": s.Kind, "forecast_type": s.ForecastType, "every_minutes": s.EveryMinutes,
			"at_times": s.AtTimes, "params": s.Params, "enabled": s.Enabled, "last_run_at": s.LastRunAt,
			"last_status": s.LastStatus, "last_message": s.LastMessage, "next_at": next}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"now": now, "rows": out})
}

func (h *Handler) saveSchedule(w http.ResponseWriter, r *http.Request) {
	var c pg.Schedule
	if !httpx.Decode(w, r, &c) {
		return
	}
	c.ID, _ = strconv.Atoi(chi.URLParam(r, "id"))
	prev, err := h.Store.GetSchedule(r.Context(), c.ID)
	if err != nil {
		httpx.Fail(w, http.StatusNotFound, "không tìm thấy lịch")
		return
	}
	if c.EveryMinutes != nil && *c.EveryMinutes < 5 {
		httpx.Fail(w, http.StatusBadRequest, "Tần suất tối thiểu 5 phút")
		return
	}
	if c.AtTimes != nil && *c.AtTimes == "" {
		c.AtTimes = nil
	}
	if c.AtTimes != nil {
		if _, err := parseClock(*c.AtTimes); err != nil {
			httpx.Fail(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if prev.Kind == "forecast" && c.AtTimes == nil {
		httpx.Fail(w, http.StatusBadRequest, "Lịch phát hành dự báo cần giờ cố định dạng HH:MM,HH:MM")
		return
	}
	saved, err := h.Store.SaveSchedule(r.Context(), c)
	if err != nil { // CHECK violations are user input errors
		httpx.Fail(w, http.StatusBadRequest, "Lịch không hợp lệ: "+err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, saved)
}

// runSchedule fires one schedule now (forecast rows: its latest slot, idempotently).
func (h *Handler) runSchedule(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.Atoi(chi.URLParam(r, "id"))
	c, err := h.Store.GetSchedule(r.Context(), id)
	if err != nil {
		httpx.Fail(w, http.StatusNotFound, "không tìm thấy lịch")
		return
	}
	h.fire(r.Context(), c, time.Now())
	c, err = h.Store.GetSchedule(r.Context(), id)
	if err != nil {
		fail(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, c)
}

// parseTS accepts RFC3339 or naive timestamps/dates in plant-local time.
func parseTS(s string) *time.Time {
	if s == "" {
		return nil
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return &t
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02"} {
		if t, err := time.ParseInLocation(layout, s, SiteTZ); err == nil {
			return &t
		}
	}
	return nil
}

func mustTZ(name string) *time.Location {
	loc, err := time.LoadLocation(name)
	if err != nil {
		panic(err)
	}
	return loc
}
