// Package pg is the Postgres/TimescaleDB adapter for measurements + jobs.
package pg

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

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

// Measurement is one 30-min row (subset used by the API + charts).
type Measurement struct {
	TS           time.Time `json:"ts"`
	P            *float64  `json:"p_thuc_phat_mw"`
	GHI          *float64  `json:"ghi"`
	AirTemp      *float64  `json:"air_temp"`
	CloudOpacity *float64  `json:"cloud_opacity"`
	Curtailed    bool      `json:"curtailed"`
	IsObserved   bool      `json:"is_observed"`
	Source       string    `json:"source"`
}

// Measurements returns rows in [from,to]; one row per ts (newest ingest wins).
func (s *Store) Measurements(ctx context.Context, from, to *time.Time) ([]Measurement, error) {
	q := `SELECT DISTINCT ON (ts) ts, p_thuc_phat_mw, ghi, air_temp, cloud_opacity, coalesce(curtailed, false), is_observed, source
	      FROM measurements WHERE resolution_min=30`
	args := []any{}
	if from != nil {
		args = append(args, *from)
		q += " AND ts >= $" + strconv.Itoa(len(args))
	}
	if to != nil {
		args = append(args, *to)
		q += " AND ts <= $" + strconv.Itoa(len(args))
	}
	q += " ORDER BY ts, is_observed DESC, ingested_at DESC"
	rows, err := s.Pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Measurement{}
	for rows.Next() {
		var m Measurement
		if err := rows.Scan(&m.TS, &m.P, &m.GHI, &m.AirTemp, &m.CloudOpacity, &m.Curtailed, &m.IsObserved, &m.Source); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// Bounds returns min ts, max ts, and row count.
func (s *Store) Bounds(ctx context.Context) (lo, hi *time.Time, n int64, err error) {
	err = s.Pool.QueryRow(ctx, `SELECT min(ts), max(ts), count(*) FROM measurements`).Scan(&lo, &hi, &n)
	return
}

// Cols are the measurement value columns accepted from files/API, in order.
var Cols = []string{"p_thuc_phat_mw", "ghi", "dni", "dhi", "gti", "cos_zenith", "air_temp",
	"cloud_opacity", "relative_humidity", "precipitable_water", "precipitation_rate"}

// In is one validated row to ingest; Values aligns with Cols (nil = missing).
type In struct {
	TS        time.Time
	Values    []*float64
	Curtailed *bool
}

// Ingest upserts rows as one dataset version, atomically: either the whole
// batch lands (tagged with the version) or nothing does. Re-ingesting a ts from
// the same source replaces it and bumps ingested_at, so actual joins see it.
func (s *Store) Ingest(ctx context.Context, version, source string, rows []In, rejected int) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `CREATE TEMP TABLE m_in (LIKE measurements INCLUDING DEFAULTS) ON COMMIT DROP`); err != nil {
		return err
	}
	values := append(append([]string{}, Cols...), "curtailed")
	cols := append([]string{"ts", "resolution_min", "source", "is_observed", "dataset_version"}, values...)
	src := make([][]any, len(rows))
	lo, hi := rows[0].TS, rows[0].TS
	for i, r := range rows {
		v := []any{r.TS, int16(30), source, true, version}
		for _, x := range r.Values {
			v = append(v, x)
		}
		src[i] = append(v, r.Curtailed)
		if r.TS.Before(lo) {
			lo = r.TS
		}
		if r.TS.After(hi) {
			hi = r.TS
		}
	}
	if _, err := tx.CopyFrom(ctx, pgx.Identifier{"m_in"}, cols, pgx.CopyFromRows(src)); err != nil {
		return err
	}
	set := "dataset_version=EXCLUDED.dataset_version, is_observed=true, ingested_at=now()"
	for _, c := range values {
		set += ", " + c + "=EXCLUDED." + c
	}
	if _, err := tx.Exec(ctx, `INSERT INTO measurements (ts,resolution_min,source,is_observed,dataset_version,`+strings.Join(values, ",")+`)
	  SELECT DISTINCT ON (ts) ts,resolution_min,source,is_observed,dataset_version,`+strings.Join(values, ",")+` FROM m_in ORDER BY ts
	  ON CONFLICT (ts,resolution_min,source) DO UPDATE SET `+set); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO dataset_versions (version, source, row_from, row_to, row_count, rows_rejected, kind)
	  VALUES ($1,$2,$3,$4,$5,$6,'measurements')`, version, source, lo, hi, len(rows), rejected); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Job is one ingestion_jobs row; ClientID/BatchID are "" for uploads without an API key.
type Job struct {
	ID, Source, Status string
	ClientID, BatchID  string
	OK, Rejected       int
	Report             any
	From, To           *time.Time
	LateDays           []string
}

func (s *Store) InsertIngestionJob(ctx context.Context, j Job) error {
	b, _ := json.Marshal(j.Report)
	if j.LateDays == nil {
		j.LateDays = []string{}
	}
	_, err := s.Pool.Exec(ctx, `INSERT INTO ingestion_jobs(id,source,status,rows_ok,rows_rejected,report,client_id,batch_id,ts_from,ts_to,late_days)
	  VALUES($1,$2,$3,$4,$5,$6,NULLIF($7,'')::uuid,NULLIF($8,''),$9,$10,$11::text[]::date[])`,
		j.ID, j.Source, j.Status, j.OK, j.Rejected, b, j.ClientID, j.BatchID, j.From, j.To, j.LateDays)
	return err
}

const jobCols = `id::text, source, status, coalesce(rows_ok,0), coalesce(rows_rejected,0), report, ts_from, ts_to,
  coalesce(late_days::text[], '{}'), coalesce(batch_id,''), created_at`

func scanJob(row pgx.Row) (map[string]any, error) {
	var id, source, status, batch string
	var ok, rej int
	var report json.RawMessage
	var from, to *time.Time
	var late []string
	var at time.Time
	if err := row.Scan(&id, &source, &status, &ok, &rej, &report, &from, &to, &late, &batch, &at); err != nil {
		return nil, err
	}
	return map[string]any{"job_id": id, "source": source, "status": status, "rows_ok": ok, "rows_rejected": rej,
		"report": report, "from": from, "to": to, "late_days": late, "batch_id": batch, "created_at": at}, nil
}

func (s *Store) GetJob(ctx context.Context, id string) (map[string]any, error) {
	return scanJob(s.Pool.QueryRow(ctx, `SELECT `+jobCols+` FROM ingestion_jobs WHERE id=$1`, id))
}

// JobByBatch returns the accepted job for a client's batch_id, or pgx.ErrNoRows.
func (s *Store) JobByBatch(ctx context.Context, clientID, batchID string) (map[string]any, error) {
	return scanJob(s.Pool.QueryRow(ctx, `SELECT `+jobCols+` FROM ingestion_jobs WHERE client_id=$1 AND batch_id=$2`, clientID, batchID))
}

// LateDays are the plant-local days among `days` whose report is already closed.
func (s *Store) LateDays(ctx context.Context, days []string) ([]string, error) {
	rows, err := s.Pool.Query(ctx, `SELECT DISTINCT report_date::text FROM daily_reports
	  WHERE report_date = ANY($1::text[]::date[]) ORDER BY 1`, days)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// Client is a machine caller of the public ingest API.
type Client struct {
	ID, Name string
}

// ClientByKeyHash authenticates a key and stamps last_seen_at; revoked keys match nothing.
func (s *Store) ClientByKeyHash(ctx context.Context, hash string) (Client, error) {
	var c Client
	err := s.Pool.QueryRow(ctx, `UPDATE api_clients SET last_seen_at=now()
	  WHERE key_hash=$1 AND revoked_at IS NULL RETURNING id::text, name`, hash).Scan(&c.ID, &c.Name)
	return c, err
}

// ClientLastTS is the newest measurement timestamp a client has delivered.
func (s *Store) ClientLastTS(ctx context.Context, id string) (*time.Time, error) {
	var t *time.Time
	err := s.Pool.QueryRow(ctx, `SELECT max(ts_to) FROM ingestion_jobs WHERE client_id=$1 AND status='completed'`, id).Scan(&t)
	return t, err
}

func (s *Store) CreateClient(ctx context.Context, name, hash string) (string, error) {
	var id string
	err := s.Pool.QueryRow(ctx, `WITH c AS (INSERT INTO api_clients (name, key_hash) VALUES ($1,$2) RETURNING id)
	  INSERT INTO audit_log (action, entity, detail) SELECT 'api_client.create', c.id::text, jsonb_build_object('name', $1::text) FROM c
	  RETURNING entity`, name, hash).Scan(&id)
	return id, err
}

func (s *Store) RevokeClient(ctx context.Context, id string) (bool, error) {
	tag, err := s.Pool.Exec(ctx, `WITH c AS (UPDATE api_clients SET revoked_at=now() WHERE id=$1::uuid AND revoked_at IS NULL RETURNING id, name)
	  INSERT INTO audit_log (action, entity, detail) SELECT 'api_client.revoke', c.id::text, jsonb_build_object('name', c.name) FROM c`, id)
	return tag.RowsAffected() > 0, err
}

// SourcesStatus: per client the last push and data, today's rejected rows, and the
// median gap between pushes over the last 24 h (real-time vs once-a-day feed).
func (s *Store) SourcesStatus(ctx context.Context, dayStart time.Time) ([]json.RawMessage, error) {
	return s.rowsJSON(ctx, `SELECT c.id, c.name, c.created_at, c.revoked_at, c.last_seen_at,
	    (SELECT max(ts_to) FROM ingestion_jobs j WHERE j.client_id=c.id AND j.status='completed') AS last_ts,
	    (SELECT count(*) FROM ingestion_jobs j WHERE j.client_id=c.id AND j.created_at >= $1) AS pushes_today,
	    (SELECT coalesce(sum(rows_rejected),0) FROM ingestion_jobs j WHERE j.client_id=c.id AND j.created_at >= $1) AS rejected_today,
	    (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY g) FROM (
	       SELECT extract(epoch FROM created_at - lag(created_at) OVER (ORDER BY created_at)) AS g
	       FROM ingestion_jobs j WHERE j.client_id=c.id AND j.created_at >= now() - interval '24 hours') x
	     WHERE g IS NOT NULL) AS median_gap_s
	  FROM api_clients c ORDER BY c.revoked_at NULLS FIRST, c.created_at`, dayStart)
}

// ObservedSlots counts distinct observed timestamps with P in [from, to).
func (s *Store) ObservedSlots(ctx context.Context, from, to time.Time) (int, error) {
	var n int
	err := s.Pool.QueryRow(ctx, `SELECT count(DISTINCT ts) FROM measurements
	  WHERE is_observed AND p_thuc_phat_mw IS NOT NULL AND ts >= $1 AND ts < $2`, from, to).Scan(&n)
	return n, err
}

// RecentJobs lists ingestion batches received since `since`, newest first.
func (s *Store) RecentJobs(ctx context.Context, since time.Time, limit int) ([]json.RawMessage, error) {
	return s.rowsJSON(ctx, `SELECT j.id, j.created_at, coalesce(c.name, j.source) AS source, j.status,
	    coalesce(j.rows_ok, 0) AS rows_ok, coalesce(j.rows_rejected, 0) AS rows_rejected, j.ts_from, j.ts_to,
	    coalesce(j.late_days::text[], '{}') AS late_days
	  FROM ingestion_jobs j LEFT JOIN api_clients c ON c.id = j.client_id
	  WHERE j.created_at >= $1 ORDER BY j.created_at DESC LIMIT $2`, since, limit)
}

func (s *Store) Clients(ctx context.Context) ([]json.RawMessage, error) {
	return s.rowsJSON(ctx, `SELECT id, name, scopes, created_at, revoked_at, last_seen_at FROM api_clients ORDER BY created_at DESC`)
}

// rowsJSON runs a query and returns every row as a JSON object (column → value).
func (s *Store) rowsJSON(ctx context.Context, q string, args ...any) ([]json.RawMessage, error) {
	rows, err := s.Pool.Query(ctx, `SELECT to_jsonb(t) FROM (`+q+`) t`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []json.RawMessage{}
	for rows.Next() {
		var b json.RawMessage
		if err := rows.Scan(&b); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// DatasetVersions lists the training data versions (kind 'snapshot', migration 0010), with
// the models trained on each. Ingest batches are not data versions: see /ingest/jobs.
func (s *Store) DatasetVersions(ctx context.Context) ([]json.RawMessage, error) {
	return s.rowsJSON(ctx, `SELECT d.version, d.name, d.description, d.spec, d.stats, d.created_by, d.row_from, d.row_to,
	  d.row_count, d.dvc_hash, d.created_at,
	  coalesce((SELECT jsonb_agg(jsonb_build_object('version', m.version, 'forecast_type', m.forecast_type, 'stage', m.stage)
	    ORDER BY m.created_at) FROM model_versions m WHERE m.dataset_version = d.version), '[]') AS models
	  FROM dataset_versions d WHERE d.kind = 'snapshot' ORDER BY d.created_at DESC LIMIT 1000`)
}

func (s *Store) ModelVersions(ctx context.Context) ([]json.RawMessage, error) {
	return s.rowsJSON(ctx, `SELECT m.version, m.algo, m.forecast_type, m.horizon_steps, m.stage, m.metrics, m.threshold_pass,
	  m.dataset_version, d.name AS dataset_name, d.spec AS dataset_spec, m.weather_mode, m.train_from, m.train_to,
	  m.holdout_from, m.holdout_to, m.parent_version, m.promoted_at, m.code_commit, m.notes, m.lookback_steps,
	  m.issue_gap_minutes, m.created_at
	  FROM model_versions m LEFT JOIN dataset_versions d ON d.version = m.dataset_version
	  ORDER BY m.created_at DESC LIMIT 200`)
}
