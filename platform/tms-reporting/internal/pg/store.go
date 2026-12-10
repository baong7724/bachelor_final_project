// Package pg holds the report queries. Days are plant-local calendar days.
package pg

import (
	"context"
	"encoding/json"
	"math"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Store struct{ Pool *pgxpool.Pool }

func New(ctx context.Context, dsn string) (*Store, error) {
	var pool *pgxpool.Pool
	var err error
	for {
		pool, err = pgxpool.New(ctx, dsn)
		if err == nil && pool.Ping(ctx) == nil {
			return &Store{Pool: pool}, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
}

// TZ is the plant's calendar for daily grouping.
const TZ = "Asia/Ho_Chi_Minh"

// SlotsPerDay is the 30-min daytime grid the plant reports (06:00–19:00 local).
const SlotsPerDay = 27

// StatusDay is one plant-local day of operating status.
type StatusDay struct {
	Day          string     `json:"day"`
	NObserved    int        `json:"n_observed"`
	Completeness float64    `json:"completeness_pct"`
	EnergyMWh    float64    `json:"energy_mwh"`
	PeakMW       *float64   `json:"peak_mw"`
	PeakTS       *time.Time `json:"peak_ts"`
	InsolKWhM2   float64    `json:"insolation_kwh_m2"`
	AvgTemp      *float64   `json:"avg_air_temp"`
	CapFactor    float64    `json:"capacity_factor_pct"`
	NCurtailed   int        `json:"n_curtailed"`
}

// Status aggregates observed measurements per local day in [from, to).
func (s *Store) Status(ctx context.Context, from, to time.Time, pmax float64) ([]StatusDay, error) {
	rows, err := s.Pool.Query(ctx, `
	  WITH m AS (
	    SELECT DISTINCT ON (ts) ts, p_thuc_phat_mw, ghi, air_temp, curtailed
	    FROM measurements WHERE is_observed AND ts >= $1 AND ts < $2
	    ORDER BY ts, ingested_at DESC)
	  SELECT to_char(date_trunc('day', ts AT TIME ZONE '`+TZ+`'), 'YYYY-MM-DD') AS day,
	         count(p_thuc_phat_mw)::int,
	         coalesce(sum(p_thuc_phat_mw) * 0.5, 0),
	         max(p_thuc_phat_mw),
	         (array_agg(ts ORDER BY p_thuc_phat_mw DESC NULLS LAST))[1],
	         coalesce(sum(ghi) * 0.5 / 1000, 0),
	         avg(air_temp),
	         count(*) FILTER (WHERE curtailed)::int
	  FROM m GROUP BY 1 ORDER BY 1`, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []StatusDay{}
	for rows.Next() {
		var d StatusDay
		if err := rows.Scan(&d.Day, &d.NObserved, &d.EnergyMWh, &d.PeakMW, &d.PeakTS, &d.InsolKWhM2, &d.AvgTemp, &d.NCurtailed); err != nil {
			return nil, err
		}
		d.Completeness = math.Min(100, float64(d.NObserved)/SlotsPerDay*100)
		if pmax > 0 {
			d.CapFactor = d.EnergyMWh / (pmax * 24) * 100
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// Point is one forecast step of the selected issue (actual nullable until it arrives).
type Point struct {
	ValidTS      time.Time `json:"valid_ts"`
	RunID        string    `json:"run_id"`
	OriginTS     time.Time `json:"origin_ts"`
	IssuedAt     time.Time `json:"issued_at"`
	HorizonStep  int       `json:"horizon_step"`
	PPredMW      float64   `json:"p_pred_mw"`
	ModelVersion string    `json:"model_version"`
	Fallback     bool      `json:"fallback"`
	PActualMW    *float64  `json:"p_actual_mw"`
	CosZenith    *float64  `json:"cos_zenith"`
	Cloud        *float64  `json:"cloud_opacity"`
	Curtailed    bool      `json:"curtailed"`
}

// PointFilter selects one forecast stream over [From, To).
type PointFilter struct {
	Type, Model  string // Model "" = the official stream
	From, To     time.Time
	WithAnalysis bool // a named model's backtest runs count too (model comparison, not reports)
}

// anchorDays: a D1/D2 value for target day T is the last issue before 15:00 of T−n.
var anchorDays = map[string]int{"D1": 1, "D2": 2}

// Points selects, per valid_ts in [From,To), the step of the newest succeeded issue —
// for D1/D2 the newest issued before the NSMO 15:00 deadline of its own target day —
// joined with the newest actual. Official stream, or one model's official and shadow runs.
func (s *Store) Points(ctx context.Context, f PointFilter) ([]Point, error) {
	ftype, model, from, to := f.Type, f.Model, f.From, f.To
	q := `SELECT p.valid_ts, p.run_id, p.origin_ts, p.issued, p.horizon_step, p.p_pred_mw, p.model_version, p.fallback,
	    a.p_thuc_phat_mw, a.cos_zenith, a.cloud_opacity, coalesce(c.curtailed, false)
	  FROM (SELECT DISTINCT ON (f.valid_ts) f.valid_ts, f.run_id::text AS run_id, r.origin_ts,
	      coalesce(r.slot_ts, r.origin_ts) AS issued, f.horizon_step, f.p_pred_mw, r.model_version,
	      r.fallback_reason IS NOT NULL AS fallback
	    FROM forecasts f JOIN forecast_runs r ON r.id = f.run_id AND r.status = 'succeeded'
	    WHERE r.forecast_type = $1 AND f.valid_ts >= $2 AND f.valid_ts < $3`
	args := []any{ftype, from, to}
	switch {
	case model == "":
		q += " AND r.purpose = 'official'"
	case f.WithAnalysis:
		args = append(args, model)
		q += " AND r.model_version = $" + strconv.Itoa(len(args))
	default:
		args = append(args, model)
		q += " AND r.purpose IN ('official', 'shadow') AND r.model_version = $" + strconv.Itoa(len(args))
	}
	if n := anchorDays[ftype]; n > 0 {
		args = append(args, n)
		q += ` AND coalesce(r.slot_ts, r.origin_ts) < (((f.valid_ts AT TIME ZONE '` + TZ + `')::date - $` + strconv.Itoa(len(args)) +
			`::int) + time '15:00') AT TIME ZONE '` + TZ + `'`
	}
	q += ` ORDER BY f.valid_ts, coalesce(r.slot_ts, r.origin_ts) DESC, r.created_at DESC) p
	  LEFT JOIN LATERAL (SELECT m.p_thuc_phat_mw, m.cos_zenith, m.cloud_opacity FROM measurements m
	    WHERE m.ts = p.valid_ts AND m.is_observed ORDER BY m.ingested_at DESC LIMIT 1) a ON true
	  LEFT JOIN LATERAL (SELECT bool_or(m.curtailed) AS curtailed FROM measurements m
	    WHERE m.ts = p.valid_ts AND m.is_observed) c ON true
	  ORDER BY p.valid_ts`
	rows, err := s.Pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Point{}
	for rows.Next() {
		var p Point
		if err := rows.Scan(&p.ValidTS, &p.RunID, &p.OriginTS, &p.IssuedAt, &p.HorizonStep, &p.PPredMW, &p.ModelVersion,
			&p.Fallback, &p.PActualMW, &p.CosZenith, &p.Cloud, &p.Curtailed); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ModelsForDay lists models with official or shadow runs covering [from,to) (issued before cutoff).
func (s *Store) ModelsForDay(ctx context.Context, ftype string, from, to time.Time, cutoff *time.Time) (map[string]string, error) {
	q := `SELECT r.model_version, CASE WHEN bool_or(r.purpose = 'official') THEN 'official' ELSE 'shadow' END
	  FROM forecast_runs r WHERE r.forecast_type = $1 AND r.status = 'succeeded' AND r.purpose IN ('official','shadow')
	    AND EXISTS (SELECT 1 FROM forecasts f WHERE f.run_id = r.id AND f.valid_ts >= $2 AND f.valid_ts < $3)`
	args := []any{ftype, from, to}
	if cutoff != nil {
		args = append(args, *cutoff)
		q += " AND coalesce(r.slot_ts, r.origin_ts) < $4"
	} else {
		q += " AND r.origin_ts >= $2::timestamptz - interval '1 day' AND r.origin_ts < $3"
	}
	rows, err := s.Pool.Query(ctx, q+" GROUP BY 1", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var v, p string
		if err := rows.Scan(&v, &p); err != nil {
			return nil, err
		}
		out[v] = p
	}
	return out, rows.Err()
}

// RunSummary describes an issued run behind a report.
type RunSummary struct {
	ID              string     `json:"id"`
	OriginTS        time.Time  `json:"origin_ts"`
	SlotTS          *time.Time `json:"slot_ts"`
	ModelVersion    string     `json:"model_version"`
	WeatherSource   string     `json:"weather_source"`
	WeatherIssuedAt *time.Time `json:"weather_issued_at"`
	DataCutoffAt    *time.Time `json:"data_cutoff_at"`
	FallbackReason  *string    `json:"fallback_reason"`
	CreatedAt       time.Time  `json:"created_at"`
}

// RunsByID loads lineage for the runs referenced by a report.
func (s *Store) RunsByID(ctx context.Context, ids []string) ([]RunSummary, error) {
	rows, err := s.Pool.Query(ctx, `SELECT id::text, origin_ts, slot_ts, model_version, weather_source, weather_issued_at,
	  data_cutoff_at, fallback_reason, created_at
	  FROM forecast_runs WHERE id = ANY($1::uuid[]) ORDER BY coalesce(slot_ts, origin_ts)`, ids)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (RunSummary, error) {
		var x RunSummary
		return x, r.Scan(&x.ID, &x.OriginTS, &x.SlotTS, &x.ModelVersion, &x.WeatherSource, &x.WeatherIssuedAt,
			&x.DataCutoffAt, &x.FallbackReason, &x.CreatedAt)
	})
}

// ObservedDaytime counts plant-local 06:00–19:00 slot starts of [from, from+1d) with an observed P.
func (s *Store) ObservedDaytime(ctx context.Context, from time.Time) (int, error) {
	var n int
	err := s.Pool.QueryRow(ctx, `SELECT count(DISTINCT ts) FROM measurements
	  WHERE is_observed AND p_thuc_phat_mw IS NOT NULL AND ts >= $1 AND ts <= $2`,
		from.Add(6*time.Hour), from.Add(19*time.Hour)).Scan(&n)
	return n, err
}

// ExpectedDaytime counts slots of [from, from+1d) with an observed P and the sun up
// (cos_zenith > 0): the points an official forecast should have been graded on.
func (s *Store) ExpectedDaytime(ctx context.Context, from time.Time) (int, error) {
	var n int
	err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM (SELECT DISTINCT ON (ts) cos_zenith FROM measurements
	  WHERE is_observed AND p_thuc_phat_mw IS NOT NULL AND ts >= $1 AND ts < $2 ORDER BY ts, ingested_at DESC) m
	  WHERE cos_zenith > 0`, from, from.AddDate(0, 0, 1)).Scan(&n)
	return n, err
}

// Issue is one official run covering a target day, with its uncertainty band.
type Issue struct {
	RunID        string      `json:"run_id"`
	IssuedAt     time.Time   `json:"issued_at"`
	ModelVersion string      `json:"model_version"`
	Fallback     bool        `json:"fallback"`
	Rows         []IssueStep `json:"rows"`
}
type IssueStep struct {
	ValidTS time.Time `json:"valid_ts"`
	P       float64   `json:"p_pred_mw"`
	P10     *float64  `json:"p10_mw"`
	P90     *float64  `json:"p90_mw"`
}

// Issues lists every succeeded official run of a day-ahead product covering [from, to)
// and issued before cutoff (e.g. the 07:30 and 14:30 issues), oldest first.
func (s *Store) Issues(ctx context.Context, ftype string, from, to, cutoff time.Time) ([]Issue, error) {
	rows, err := s.Pool.Query(ctx, `SELECT r.id::text, coalesce(r.slot_ts, r.origin_ts), r.model_version,
	    r.fallback_reason IS NOT NULL, f.valid_ts, f.p_pred_mw, f.p10_mw, f.p90_mw
	  FROM forecast_runs r JOIN forecasts f ON f.run_id = r.id AND f.valid_ts >= $2 AND f.valid_ts < $3
	  WHERE r.forecast_type = $1 AND r.purpose = 'official' AND r.status = 'succeeded'
	    AND coalesce(r.slot_ts, r.origin_ts) < $4
	  ORDER BY 2, r.created_at, f.valid_ts`, ftype, from, to, cutoff)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Issue{}
	for rows.Next() {
		var is Issue
		var st IssueStep
		if err := rows.Scan(&is.RunID, &is.IssuedAt, &is.ModelVersion, &is.Fallback, &st.ValidTS, &st.P, &st.P10, &st.P90); err != nil {
			return nil, err
		}
		if n := len(out); n == 0 || out[n-1].RunID != is.RunID {
			out = append(out, is)
		}
		out[len(out)-1].Rows = append(out[len(out)-1].Rows, st)
	}
	return out, rows.Err()
}

// IssuedBefore reports whether the product had any official issue before t: a day with no
// forecast at all only counts as missed once the product was live.
func (s *Store) IssuedBefore(ctx context.Context, ftype string, t time.Time) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM forecast_runs WHERE forecast_type = $1
	  AND purpose = 'official' AND status = 'succeeded' AND coalesce(slot_ts, origin_ts) < $2)`, ftype, t).Scan(&ok)
	return ok, err
}

// Unscored lists days whose latest report predates coverage (n_expected NULL), oldest first.
func (s *Store) Unscored(ctx context.Context) ([]string, error) {
	rows, err := s.Pool.Query(ctx, `SELECT DISTINCT report_date::text FROM (
	    SELECT DISTINCT ON (report_date, forecast_type) report_date, n_expected FROM daily_reports
	    ORDER BY report_date, forecast_type, revision DESC) d WHERE n_expected IS NULL ORDER BY 1`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// DailyReport is one revision of a frozen day.
type DailyReport struct {
	ReportDate      string          `json:"report_date"`
	ForecastType    string          `json:"forecast_type"`
	Revision        int             `json:"revision"`
	Status          string          `json:"status"`
	Completeness    float64         `json:"completeness"`
	NForecast       int             `json:"n_forecast"`
	NPoints         int             `json:"n_points"`
	NCurtailed      int             `json:"n_curtailed"`
	SumAPE          *float64        `json:"sum_ape"`
	MAPE            *float64        `json:"mape"`
	Threshold       float64         `json:"threshold"`
	Pass            *bool           `json:"pass"`
	EnergyPredMWh   *float64        `json:"energy_pred_mwh"`
	EnergyActualMWh *float64        `json:"energy_actual_mwh"`
	ModelVersions   []string        `json:"model_versions"`
	FallbackSlots   int             `json:"fallback_slots"`
	NExpected       *int            `json:"n_expected"`
	SumErr          *float64        `json:"sum_err"`
	MaxAPE          *float64        `json:"max_ape"`
	MaxAPETS        *time.Time      `json:"max_ape_ts"`
	Detail          json.RawMessage `json:"detail,omitempty"`
	GeneratedAt     time.Time       `json:"generated_at"`
}

const reportCols = `report_date::text, forecast_type, revision, status, completeness, n_forecast, n_points, n_curtailed,
  sum_ape, mape, threshold, pass, energy_pred_mwh, energy_actual_mwh, model_versions, fallback_slots,
  n_expected, sum_err, max_ape, max_ape_ts`

func scanReports(rows pgx.Rows, err error, withDetail bool) ([]DailyReport, error) {
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (DailyReport, error) {
		var d DailyReport
		dst := []any{&d.ReportDate, &d.ForecastType, &d.Revision, &d.Status, &d.Completeness, &d.NForecast, &d.NPoints,
			&d.NCurtailed, &d.SumAPE, &d.MAPE, &d.Threshold, &d.Pass, &d.EnergyPredMWh, &d.EnergyActualMWh,
			&d.ModelVersions, &d.FallbackSlots, &d.NExpected, &d.SumErr, &d.MaxAPE, &d.MaxAPETS}
		if withDetail {
			dst = append(dst, &d.Detail)
		}
		return d, r.Scan(append(dst, &d.GeneratedAt)...)
	})
}

// LatestReport is the newest revision of (day, type), or nil.
func (s *Store) LatestReport(ctx context.Context, day, ftype string) (*DailyReport, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+reportCols+`, generated_at FROM daily_reports
	  WHERE report_date=$1::date AND forecast_type=$2 ORDER BY revision DESC LIMIT 1`, day, ftype)
	ds, err := scanReports(rows, err, false)
	if err != nil || len(ds) == 0 {
		return nil, err
	}
	return &ds[0], nil
}

// InsertReport appends the next revision of a day.
func (s *Store) InsertReport(ctx context.Context, d DailyReport) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO daily_reports (report_date, forecast_type, revision, status, completeness,
	    n_forecast, n_points, n_curtailed, sum_ape, mape, threshold, pass, energy_pred_mwh, energy_actual_mwh,
	    model_versions, fallback_slots, detail, n_expected, sum_err, max_ape, max_ape_ts)
	  VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
		d.ReportDate, d.ForecastType, d.Revision, d.Status, d.Completeness, d.NForecast, d.NPoints, d.NCurtailed,
		d.SumAPE, d.MAPE, d.Threshold, d.Pass, d.EnergyPredMWh, d.EnergyActualMWh, d.ModelVersions, d.FallbackSlots, d.Detail,
		d.NExpected, d.SumErr, d.MaxAPE, d.MaxAPETS)
	return err
}

// UpsertScore stores one model's online score for a day (recomputed in place on re-close).
func (s *Store) UpsertScore(ctx context.Context, day, model, ftype, purpose string, n int, sum, mape *float64) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO model_daily_scores (score_date, model_version, forecast_type, purpose, n_points, sum_ape, mape)
	  VALUES ($1::date,$2,$3,$4,$5,$6,$7)
	  ON CONFLICT (score_date, model_version, forecast_type) DO UPDATE SET purpose=EXCLUDED.purpose,
	    n_points=EXCLUDED.n_points, sum_ape=EXCLUDED.sum_ape, mape=EXCLUDED.mape, updated_at=now()`,
		day, model, ftype, purpose, n, sum, mape)
	return err
}

// Reports: latest revision per (day, type) for days in [from, to] (dates, inclusive).
func (s *Store) Reports(ctx context.Context, from, to, ftype string) ([]DailyReport, error) {
	rows, err := s.Pool.Query(ctx, `SELECT DISTINCT ON (report_date, forecast_type) `+reportCols+`, generated_at
	  FROM daily_reports WHERE report_date BETWEEN $1::date AND $2::date AND ($3 = '' OR forecast_type = $3)
	  ORDER BY report_date DESC, forecast_type, revision DESC`, from, to, ftype)
	return scanReports(rows, err, false)
}

// Revisions: every revision of one day/type, newest first, the newest with its detail.
func (s *Store) Revisions(ctx context.Context, day, ftype string) ([]DailyReport, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+reportCols+`,
	    CASE WHEN revision = max(revision) OVER () THEN detail END, generated_at
	  FROM daily_reports WHERE report_date=$1::date AND forecast_type=$2 ORDER BY revision DESC`, day, ftype)
	return scanReports(rows, err, true)
}

// Period aggregates the latest revisions per week/month exactly: Σ sum_ape / Σ n_points.
func (s *Store) Period(ctx context.Context, unit, from, to, ftype string) ([]json.RawMessage, error) {
	rows, err := s.Pool.Query(ctx, `SELECT to_jsonb(t) FROM (
	    SELECT to_char(date_trunc($1, report_date), 'YYYY-MM-DD') AS period, forecast_type,
	      count(*) AS days, sum(n_points) AS n_points, sum(n_curtailed) AS n_curtailed,
	      sum(sum_ape) / nullif(sum(n_points), 0) AS mape, max(threshold) AS threshold,
	      count(*) FILTER (WHERE pass) AS days_pass, count(*) FILTER (WHERE status = 'final') AS days_final,
	      count(*) FILTER (WHERE status = 'incomplete') AS days_incomplete,
	      sum(n_expected) AS n_expected, sum(sum_err) / nullif(sum(n_points), 0) AS bias_mw, max(max_ape) AS max_ape,
	      sum(fallback_slots) AS fallback_slots, sum(energy_pred_mwh) AS energy_pred_mwh, sum(energy_actual_mwh) AS energy_actual_mwh
	    FROM (SELECT DISTINCT ON (report_date, forecast_type) * FROM daily_reports
	          WHERE report_date BETWEEN $2::date AND $3::date AND ($4 = '' OR forecast_type = $4)
	          ORDER BY report_date, forecast_type, revision DESC) d
	    GROUP BY 1, 2 ORDER BY 1 DESC, 2) t`, unit, from, to, ftype)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[json.RawMessage])
}

// Leaderboard ranks models by online MAPE on points shared with the official stream.
func (s *Store) Leaderboard(ctx context.Context, ftype string, since string) ([]json.RawMessage, error) {
	rows, err := s.Pool.Query(ctx, `SELECT to_jsonb(t) FROM (
	    SELECT s.model_version, (array_agg(s.purpose ORDER BY s.score_date DESC))[1] AS purpose, m.stage,
	      count(*) AS days, sum(s.n_points) AS n_points, sum(s.sum_ape) / nullif(sum(s.n_points), 0) AS mape,
	      min(s.score_date) AS first_day, max(s.score_date) AS last_day
	    FROM model_daily_scores s LEFT JOIN model_versions m ON m.version = s.model_version
	    WHERE s.forecast_type = $1 AND s.score_date >= $2::date
	    GROUP BY s.model_version, m.stage ORDER BY mape NULLS LAST) t`, ftype, since)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[json.RawMessage])
}

// ChangedSince: measurements of [from,to) ingested after `at` (late or corrected data).
func (s *Store) ChangedSince(ctx context.Context, from, to, at time.Time) (bool, error) {
	var changed bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM measurements WHERE ts >= $1 AND ts < $2 AND ingested_at > $3)`,
		from, to, at).Scan(&changed)
	return changed, err
}
