// Package pg persists forecast runs (immutable once issued) and joins actuals
// at read time — forecasts never wait for, nor get rewritten by, actuals.
package pg

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TZ is the plant calendar.
const TZ = "Asia/Ho_Chi_Minh"

// Store wraps a pgx pool.
type Store struct{ Pool *pgxpool.Pool }

// New dials Postgres with retries until ctx expires.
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

// Row is one forecast step to persist.
type Row struct {
	ValidTS     time.Time
	HorizonStep int
	PPredMW     float64
	P10MW       *float64
	P90MW       *float64
}

// Lineage is everything needed to reproduce/audit a run.
type Lineage struct {
	OriginTS        time.Time
	ModelVersion    string
	HorizonSteps    int
	WeatherIssuedAt *time.Time
	DataCutoffAt    *time.Time
}

// Run is a forecast_runs record.
type Run struct {
	ID              string     `json:"id"`
	ForecastType    string     `json:"forecast_type"`
	OriginTS        time.Time  `json:"origin_ts"`
	ModelVersion    string     `json:"model_version"`
	WeatherSource   string     `json:"weather_source"`
	Status          string     `json:"status"`
	Error           *string    `json:"error"`
	Trigger         string     `json:"trigger"`
	HorizonSteps    *int       `json:"horizon_steps"`
	WeatherIssuedAt *time.Time `json:"weather_issued_at"`
	DataCutoffAt    *time.Time `json:"data_cutoff_at"`
	CreatedAt       time.Time  `json:"created_at"`
	FinishedAt      *time.Time `json:"finished_at"`
	Purpose         string     `json:"purpose"`
	SlotTS          *time.Time `json:"slot_ts"`
	FallbackReason  *string    `json:"fallback_reason"`
	NActual         int        `json:"n_actual"`
}

const runBaseCols = `r.id::text, r.forecast_type, r.origin_ts, r.model_version, r.weather_source, r.status,
  r.error, r.trigger, r.horizon_steps, r.weather_issued_at, r.data_cutoff_at, r.created_at, r.finished_at,
  r.purpose, r.slot_ts, r.fallback_reason`

// runCols includes how many steps already have an observed actual. forecasts and measurements are
// hypertables on time: without a time bound, counting one run probes every chunk of both tables
// (a list of 500 runs took seconds). A run's steps lie after its origin, within its horizon; the
// two-day margin on each side keeps that true for any product while TimescaleDB skips the other chunks.
const runCols = runBaseCols + `,
  (SELECT count(*) FROM forecasts fx JOIN measurements m ON m.ts=fx.valid_ts AND m.is_observed
   WHERE fx.run_id=r.id AND m.p_thuc_phat_mw IS NOT NULL
     AND fx.valid_ts > r.origin_ts - interval '2 days'
     AND fx.valid_ts <= r.origin_ts + coalesce(r.horizon_steps, 336) * interval '30 minutes' + interval '2 days')::int`

// runColsNoActuals answers 0 for n_actual, for lists that do not show it (the live activity log).
const runColsNoActuals = runBaseCols + `, 0`

func scanRun(row pgx.Row) (Run, error) {
	var r Run
	return r, row.Scan(&r.ID, &r.ForecastType, &r.OriginTS, &r.ModelVersion, &r.WeatherSource, &r.Status,
		&r.Error, &r.Trigger, &r.HorizonSteps, &r.WeatherIssuedAt, &r.DataCutoffAt, &r.CreatedAt, &r.FinishedAt,
		&r.Purpose, &r.SlotTS, &r.FallbackReason, &r.NActual)
}

// NewRun is what is known about a run before inference answers.
type NewRun struct {
	Key, Type, WeatherSource, Trigger, ModelVersion, Purpose, FallbackReason string
	Origin                                                                   time.Time
	Slot                                                                     *time.Time
}

// BeginRun records a run as 'running' before inference. With an idempotency key
// that was already used it returns the existing run (existing=true) instead.
func (s *Store) BeginRun(ctx context.Context, n NewRun) (id string, existing bool, err error) {
	if n.Key != "" {
		// A failed attempt keeps its audit row but releases the key so it can be retried.
		if _, err = s.Pool.Exec(ctx, `UPDATE forecast_runs SET idempotency_key=NULL
		  WHERE idempotency_key=$1 AND status='failed'`, n.Key); err != nil {
			return "", false, err
		}
		err = s.Pool.QueryRow(ctx, `SELECT id::text FROM forecast_runs WHERE idempotency_key=$1`, n.Key).Scan(&id)
		if err == nil {
			return id, true, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", false, err
		}
	}
	id = uuid.NewString()
	mv := n.ModelVersion
	if mv == "" {
		mv = "pending"
	}
	tag, err := s.Pool.Exec(ctx, `INSERT INTO forecast_runs
	  (id, forecast_type, origin_ts, model_version, weather_source, status, trigger, idempotency_key, purpose, slot_ts, fallback_reason)
	  VALUES ($1,$2,$3,$4,$5,'running',$6,NULLIF($7,''),$8,$9,NULLIF($10,'')) ON CONFLICT DO NOTHING`,
		id, n.Type, n.Origin, mv, n.WeatherSource, n.Trigger, n.Key, n.Purpose, n.Slot, n.FallbackReason)
	if err == nil && tag.RowsAffected() == 0 { // lost a race on the same key
		err = s.Pool.QueryRow(ctx, `SELECT id::text FROM forecast_runs WHERE idempotency_key=$1`, n.Key).Scan(&id)
		return id, true, err
	}
	return id, false, err
}

// FinishRun stores rows + lineage and flips status to succeeded in one tx.
func (s *Store) FinishRun(ctx context.Context, id string, l Lineage, rows []Row) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, `UPDATE forecast_runs SET origin_ts=$2, model_version=$3, horizon_steps=$4,
	  weather_issued_at=$5, data_cutoff_at=$6, status='succeeded', finished_at=now() WHERE id=$1 AND status='running'`,
		id, l.OriginTS, l.ModelVersion, l.HorizonSteps, l.WeatherIssuedAt, l.DataCutoffAt)
	if err != nil {
		return err
	}
	src := make([][]any, len(rows))
	for i, r := range rows {
		src[i] = []any{id, r.ValidTS, r.HorizonStep, r.PPredMW, r.P10MW, r.P90MW}
	}
	if _, err := tx.CopyFrom(ctx, pgx.Identifier{"forecasts"},
		[]string{"run_id", "valid_ts", "horizon_step", "p_pred_mw", "p10_mw", "p90_mw"}, pgx.CopyFromRows(src)); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// FailRun keeps the failed attempt (with reason) for the audit trail.
func (s *Store) FailRun(ctx context.Context, id, msg string) error {
	_, err := s.Pool.Exec(ctx, `UPDATE forecast_runs SET status='failed', error=$2, finished_at=now() WHERE id=$1`, id, msg)
	return err
}

// GetRun returns one run.
func (s *Store) GetRun(ctx context.Context, id string) (Run, error) {
	return scanRun(s.Pool.QueryRow(ctx, `SELECT `+runCols+` FROM forecast_runs r WHERE r.id=$1`, id))
}

// OfficialRunID is the succeeded official run of a slot, "" when there is none yet.
func (s *Store) OfficialRunID(ctx context.Context, ftype string, slot time.Time) (string, error) {
	var id string
	err := s.Pool.QueryRow(ctx, `SELECT id::text FROM forecast_runs
	  WHERE forecast_type=$1 AND slot_ts=$2 AND purpose='official' AND status='succeeded'`, ftype, slot).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// RunFilter narrows the run history list.
type RunFilter struct {
	Type, Status, Purpose, ModelVersion string
	From, To                            *time.Time // on origin_ts
	Limit                               int
	SkipActuals                         bool // n_actual stays 0: the costly per-run count is not made
}

// Runs lists runs newest-origin first, with how many steps already have actuals unless SkipActuals.
func (s *Store) Runs(ctx context.Context, f RunFilter) ([]Run, error) {
	cols := runCols
	if f.SkipActuals {
		cols = runColsNoActuals
	}
	q := `SELECT ` + cols + ` FROM forecast_runs r WHERE true`
	var args []any
	add := func(cond string, v any) {
		args = append(args, v)
		q += " AND " + cond + "$" + strconv.Itoa(len(args))
	}
	if f.Type != "" {
		add("r.forecast_type=", f.Type)
	}
	if f.Status != "" {
		add("r.status=", f.Status)
	}
	if f.ModelVersion != "" {
		add("r.model_version=", f.ModelVersion)
	}
	if f.Purpose != "" {
		add("r.purpose=", f.Purpose)
	}
	if f.From != nil {
		add("r.origin_ts>=", *f.From)
	}
	if f.To != nil {
		add("r.origin_ts<=", *f.To)
	}
	if f.Limit <= 0 || f.Limit > 1000 {
		f.Limit = 200
	}
	args = append(args, f.Limit)
	q += " ORDER BY coalesce(r.slot_ts, r.origin_ts) DESC, r.created_at DESC LIMIT $" + strconv.Itoa(len(args))
	rows, err := s.Pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Run{}
	for rows.Next() {
		var r Run
		if r, err = scanRun(rows); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Joined is a forecast row joined with the observed actual (nullable).
type Joined struct {
	RunID       string    `json:"run_id"`
	ValidTS     time.Time `json:"valid_ts"`
	HorizonStep int       `json:"horizon_step"`
	PPredMW     float64   `json:"p_pred_mw"`
	P10MW       *float64  `json:"p10_mw"`
	P90MW       *float64  `json:"p90_mw"`
	PActual     *float64  `json:"p_actual_mw"`
	CosZenith   *float64  `json:"cos_zenith"`
}

// latest observed actual per ts; newest ingest wins when sources overlap.
const actualJoin = `LEFT JOIN LATERAL (
	  SELECT m.p_thuc_phat_mw, m.cos_zenith FROM measurements m
	  WHERE m.ts = f.valid_ts AND m.is_observed ORDER BY m.ingested_at DESC LIMIT 1) a ON true`

// RunRows returns one run's steps with actuals attached when they exist.
func (s *Store) RunRows(ctx context.Context, id string) ([]Joined, error) {
	rows, err := s.Pool.Query(ctx, `SELECT f.run_id::text, f.valid_ts, f.horizon_step, f.p_pred_mw, f.p10_mw, f.p90_mw,
	  a.p_thuc_phat_mw, a.cos_zenith FROM forecasts f `+actualJoin+` WHERE f.run_id=$1 ORDER BY f.valid_ts`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Joined{}
	for rows.Next() {
		var j Joined
		if err := rows.Scan(&j.RunID, &j.ValidTS, &j.HorizonStep, &j.PPredMW, &j.P10MW, &j.P90MW, &j.PActual, &j.CosZenith); err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

// SeriesPoint is one step of a series: the official stream, or one model's shadow/analysis stream.
type SeriesPoint struct {
	Series         string    `json:"series"`
	Purpose        string    `json:"purpose"`
	ModelVersion   string    `json:"model_version"`
	RunID          string    `json:"run_id"`
	IssuedAt       time.Time `json:"issued_at"`
	FallbackReason *string   `json:"fallback_reason"`
	ValidTS        time.Time `json:"valid_ts"`
	PPredMW        float64   `json:"p_pred_mw"`
	P10MW          *float64  `json:"p10_mw"`
	P90MW          *float64  `json:"p90_mw"`
	PActual        *float64  `json:"p_actual_mw"`
	CosZenith      *float64  `json:"cos_zenith"`
	Curtailed      bool      `json:"curtailed"`
}

// Series picks, per stream and valid_ts in [from,to), the newest issue (before the
// cutoff when given): the official stream regardless of which model issued it,
// shadow and analysis streams per model. Actuals are joined after the pick.
func (s *Store) Series(ctx context.Context, ftype string, from, to time.Time, cutoff *time.Time, purpose string) ([]SeriesPoint, error) {
	q := `SELECT p.series, p.purpose, p.model_version, p.run_id, p.issued, p.fallback_reason, p.valid_ts,
	    p.p_pred_mw, p.p10_mw, p.p90_mw, a.p_thuc_phat_mw, a.cos_zenith, coalesce(c.curtailed, false)
	  FROM (
	    SELECT DISTINCT ON (series, valid_ts) * FROM (
	      SELECT CASE WHEN r.purpose = 'official' THEN 'official' ELSE r.purpose || ':' || r.model_version END AS series,
	        r.purpose, r.model_version, r.id::text AS run_id, coalesce(r.slot_ts, r.origin_ts) AS issued,
	        r.fallback_reason, r.created_at, f.valid_ts, f.p_pred_mw, f.p10_mw, f.p90_mw
	      FROM forecasts f JOIN forecast_runs r ON r.id = f.run_id AND r.status = 'succeeded'
	      WHERE r.forecast_type = $1 AND f.valid_ts >= $2 AND f.valid_ts < $3`
	args := []any{ftype, from, to}
	if cutoff != nil {
		args = append(args, *cutoff)
		q += " AND coalesce(r.slot_ts, r.origin_ts) < $" + strconv.Itoa(len(args))
	}
	if purpose != "" {
		args = append(args, purpose)
		q += " AND r.purpose = $" + strconv.Itoa(len(args))
	}
	q += `) x ORDER BY series, valid_ts, issued DESC, created_at DESC) p
	  LEFT JOIN LATERAL (SELECT m.p_thuc_phat_mw, m.cos_zenith FROM measurements m
	    WHERE m.ts = p.valid_ts AND m.is_observed ORDER BY m.ingested_at DESC LIMIT 1) a ON true
	  LEFT JOIN LATERAL (SELECT bool_or(m.curtailed) AS curtailed FROM measurements m
	    WHERE m.ts = p.valid_ts AND m.is_observed) c ON true
	  ORDER BY p.series, p.valid_ts`
	rows, err := s.Pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SeriesPoint{}
	for rows.Next() {
		var p SeriesPoint
		if err := rows.Scan(&p.Series, &p.Purpose, &p.ModelVersion, &p.RunID, &p.IssuedAt, &p.FallbackReason, &p.ValidTS,
			&p.PPredMW, &p.P10MW, &p.P90MW, &p.PActual, &p.CosZenith, &p.Curtailed); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// LatestObserved is the freshest observed measurement at or before `at`.
func (s *Store) LatestObserved(ctx context.Context, at time.Time) (*time.Time, error) {
	var t *time.Time
	err := s.Pool.QueryRow(ctx, `SELECT max(ts) FROM measurements
	  WHERE is_observed AND p_thuc_phat_mw IS NOT NULL AND ts <= $1`, at).Scan(&t)
	return t, err
}

// Model is what the scheduler needs to know about a registered model.
type Model struct {
	Version  string `json:"version"`
	Stage    string `json:"stage"`
	Lookback int    `json:"lookback_steps"`
}

const modelCols = `version, stage, coalesce(lookback_steps, 48)`

func scanModels(rows pgx.Rows, err error) ([]Model, error) {
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Model, error) {
		var m Model
		return m, r.Scan(&m.Version, &m.Stage, &m.Lookback)
	})
}

// ActiveModels: the champion first, then shadow models newest first.
func (s *Store) ActiveModels(ctx context.Context, ftype string) ([]Model, error) {
	return scanModels(s.Pool.Query(ctx, `SELECT `+modelCols+` FROM model_versions
	  WHERE forecast_type=$1 AND stage IN ('champion','shadow') AND artifact_path IS NOT NULL
	  ORDER BY stage = 'champion' DESC, created_at DESC`, ftype))
}

// WeatherOnlyFallback is the best-scoring weather-only model of a type other than `except`.
func (s *Store) WeatherOnlyFallback(ctx context.Context, ftype, except string) (*Model, error) {
	ms, err := scanModels(s.Pool.Query(ctx, `SELECT `+modelCols+` FROM model_versions
	  WHERE forecast_type=$1 AND lookback_steps=0 AND version<>$2 AND artifact_path IS NOT NULL
	    AND stage IN ('champion','shadow','retired')
	  ORDER BY (metrics->>'mape_daytime')::float NULLS LAST, created_at DESC LIMIT 1`, ftype, except))
	if err != nil || len(ms) == 0 {
		return nil, err
	}
	return &ms[0], nil
}

// ModelByVersion looks one model up.
func (s *Store) ModelByVersion(ctx context.Context, version string) (Model, error) {
	ms, err := scanModels(s.Pool.Query(ctx, `SELECT `+modelCols+` FROM model_versions WHERE version=$1`, version))
	if err == nil && len(ms) == 0 {
		err = pgx.ErrNoRows
	}
	if err != nil {
		return Model{}, err
	}
	return ms[0], nil
}

// LastFullDayProfile is the observed P by plant-local "HH:MM" of the newest day before
// `dayStart` (within two weeks) that has at least `minSlots` observations.
func (s *Store) LastFullDayProfile(ctx context.Context, dayStart time.Time, minSlots int) (map[string]float64, *time.Time, error) {
	rows, err := s.Pool.Query(ctx, `WITH m AS (
	    SELECT DISTINCT ON (ts) ts, p_thuc_phat_mw AS p FROM measurements
	    WHERE is_observed AND p_thuc_phat_mw IS NOT NULL AND ts < $1 AND ts >= $1 - interval '14 days'
	    ORDER BY ts, ingested_at DESC),
	  d AS (SELECT (ts AT TIME ZONE '`+TZ+`')::date AS day FROM m GROUP BY 1 HAVING count(*) >= $2 ORDER BY 1 DESC LIMIT 1)
	  SELECT to_char(m.ts AT TIME ZONE '`+TZ+`', 'HH24:MI'), m.p, m.ts FROM m JOIN d ON (m.ts AT TIME ZONE '`+TZ+`')::date = d.day
	  ORDER BY m.ts`, dayStart, minSlots)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var out map[string]float64
	var last *time.Time
	for rows.Next() {
		var hm string
		var p float64
		var ts time.Time
		if err := rows.Scan(&hm, &p, &ts); err != nil {
			return nil, nil, err
		}
		if out == nil {
			out = map[string]float64{}
		}
		out[hm], last = p, &ts
	}
	return out, last, rows.Err()
}

// Schedule is one forecast_schedules row.
type Schedule struct {
	ID           int            `json:"id"`
	Kind         string         `json:"kind"`
	ForecastType *string        `json:"forecast_type"`
	EveryMinutes *int           `json:"every_minutes"`
	AtTimes      *string        `json:"at_times"`
	Params       map[string]any `json:"params"`
	Enabled      bool           `json:"enabled"`
	LastRunAt    *time.Time     `json:"last_run_at"`
	LastStatus   *string        `json:"last_status"`
	LastMessage  *string        `json:"last_message"`
}

const scheduleCols = `id, kind, forecast_type, every_minutes, at_times, params, enabled, last_run_at, last_status, last_message`

func scanSchedule(row pgx.Row) (Schedule, error) {
	var c Schedule
	return c, row.Scan(&c.ID, &c.Kind, &c.ForecastType, &c.EveryMinutes, &c.AtTimes,
		&c.Params, &c.Enabled, &c.LastRunAt, &c.LastStatus, &c.LastMessage)
}

// Schedules lists every schedule (the scheduler filters enabled/due itself).
func (s *Store) Schedules(ctx context.Context) ([]Schedule, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+scheduleCols+` FROM forecast_schedules ORDER BY kind DESC, forecast_type NULLS FIRST, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Schedule{}
	for rows.Next() {
		c, err := scanSchedule(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// GetSchedule returns one schedule.
func (s *Store) GetSchedule(ctx context.Context, id int) (Schedule, error) {
	return scanSchedule(s.Pool.QueryRow(ctx, `SELECT `+scheduleCols+` FROM forecast_schedules WHERE id=$1`, id))
}

// ForecastTimetable is the issue times of a product ("" when it has no timetable row).
func (s *Store) ForecastTimetable(ctx context.Context, ftype string) (string, error) {
	var spec string
	err := s.Pool.QueryRow(ctx, `SELECT at_times FROM forecast_schedules
	  WHERE kind='forecast' AND forecast_type=$1 AND at_times IS NOT NULL ORDER BY id LIMIT 1`, ftype).Scan(&spec)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return spec, err
}

// SaveSchedule updates the editable fields; CHECKs in SQL validate.
func (s *Store) SaveSchedule(ctx context.Context, c Schedule) (Schedule, error) {
	if c.Params == nil {
		c.Params = map[string]any{}
	}
	return scanSchedule(s.Pool.QueryRow(ctx, `UPDATE forecast_schedules SET every_minutes=$2, at_times=$3,
	  params=$4, enabled=$5 WHERE id=$1 RETURNING `+scheduleCols,
		c.ID, c.EveryMinutes, c.AtTimes, c.Params, c.Enabled))
}

// MarkSchedule records the outcome of one scheduler tick.
func (s *Store) MarkSchedule(ctx context.Context, id int, at time.Time, status, msg string) error {
	_, err := s.Pool.Exec(ctx, `UPDATE forecast_schedules SET last_run_at=$2, last_status=$3, last_message=$4 WHERE id=$1`,
		id, at, status, msg)
	return err
}
