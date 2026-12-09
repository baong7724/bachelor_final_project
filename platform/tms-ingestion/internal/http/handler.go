package httpapi

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"
	"tms/go-kernel/httpx"
	"tms/ingestion/internal/pg"
)

// SiteTZ: naive timestamps in files/API are plant-local wall time.
var SiteTZ, _ = time.LoadLocation("Asia/Ho_Chi_Minh")

type Handler struct {
	Store  *pg.Store
	PmaxMW float64 // rated capacity for validation; 0 = no upper-bound check
}

func (h *Handler) Routes(r chi.Router) {
	r.Get("/api/v1/measurements", h.measurements)
	r.Get("/api/v1/measurements/bounds", h.bounds)
	r.Post("/api/v1/ingest/excel", h.ingestExcel)
	r.Post("/api/v1/ingest/measurements", h.ingestMeasurements)
	r.Get("/api/v1/ingest/clients/me", h.clientMe)
	r.Get("/api/v1/ingest/contract", h.contract)
	r.Get("/api/v1/ingest/jobs", h.recentJobs)
	r.Get("/api/v1/ingest/jobs/{id}", h.jobStatus)
	r.Get("/api/v1/sources/status", h.sourcesStatus)
	r.Get("/api/v1/admin/api-clients", h.listClients)
	r.Post("/api/v1/admin/api-clients", h.createClient)
	r.Delete("/api/v1/admin/api-clients/{id}", h.revokeClient)
	r.Get("/api/v1/dataset-versions", h.datasetVersions)
	r.Get("/api/v1/model-versions", h.modelVersions)
}

const maxBatchRows = 10000

var layouts = []string{"2006-01-02 15:04:05", "2006-01-02T15:04:05", "2006-01-02 15:04", "2006-01-02T15:04",
	"02/01/2006 15:04:05", "02/01/2006 15:04"}

// parseTS accepts RFC3339 or naive plant-local timestamps.
func parseTS(s string) *time.Time {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return &t
	}
	for _, l := range append(layouts, "2006-01-02") {
		if t, err := time.ParseInLocation(l, s, SiteTZ); err == nil {
			return &t
		}
	}
	return nil
}

func (h *Handler) measurements(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Store.Measurements(r.Context(), parseTS(r.URL.Query().Get("from")), parseTS(r.URL.Query().Get("to")))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"count": len(rows), "rows": rows})
}

func (h *Handler) bounds(w http.ResponseWriter, r *http.Request) {
	lo, hi, n, err := h.Store.Bounds(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"from": lo, "to": hi, "count": n})
}

// aliases maps accepted header names → canonical column.
var aliases = map[string]string{"timestamp": "ts", "time": "ts", "thoi_gian": "ts", "p": "p_thuc_phat_mw",
	"power": "p_thuc_phat_mw", "p_mw": "p_thuc_phat_mw", "temp": "air_temp", "temperature": "air_temp",
	"curtailed": Curtail}

type Field struct {
	Name     string   `json:"name"`
	Unit     string   `json:"unit"`
	Required bool     `json:"required"`
	Min      *float64 `json:"min"`
	Max      *float64 `json:"max"`
	Desc     string   `json:"desc"`
}

const Curtail = "che_do_dieu_khien"

func num(v float64) *float64 { return &v }

var Contract = []Field{
	{Name: "ts", Unit: "giờ VN hoặc RFC3339", Required: true, Desc: "Đầu kỳ 30 phút, phút :00 hoặc :30"},
	{Name: "p_thuc_phat_mw", Unit: "MW", Required: true, Min: num(0), Desc: "Công suất thực phát, không vượt Pđm"},
	{Name: "ghi", Unit: "W/m²", Min: num(0), Max: num(1500), Desc: "Bức xạ tổng mặt ngang"},
	{Name: "dni", Unit: "W/m²", Min: num(0), Max: num(1500), Desc: "Bức xạ trực tiếp pháp tuyến"},
	{Name: "dhi", Unit: "W/m²", Min: num(0), Max: num(1500), Desc: "Bức xạ khuếch tán"},
	{Name: "gti", Unit: "W/m²", Min: num(0), Max: num(1500), Desc: "Bức xạ mặt nghiêng"},
	{Name: "cos_zenith", Min: num(-1), Max: num(1), Desc: "Để trống thì hệ thống tự tính"},
	{Name: "air_temp", Unit: "°C", Min: num(-10), Max: num(60), Desc: "Nhiệt độ không khí"},
	{Name: "cloud_opacity", Unit: "%", Min: num(0), Max: num(100), Desc: "Độ che phủ mây"},
	{Name: "relative_humidity", Unit: "%", Min: num(0), Max: num(100), Desc: "Độ ẩm tương đối"},
	{Name: "precipitable_water", Unit: "kg/m²", Min: num(0), Max: num(150), Desc: "Lượng nước có thể ngưng tụ"},
	{Name: "precipitation_rate", Unit: "mm/h", Min: num(0), Max: num(500), Desc: "Cường độ mưa"},
	{Name: Curtail, Unit: "0 / 1", Min: num(0), Max: num(1), Desc: "1 = Remote (điều độ giới hạn công suất): mốc này không được chấm sai số"},
}

var limits = func() map[string]Field {
	m := map[string]Field{}
	for _, f := range Contract {
		m[f.Name] = f
	}
	return m
}()

func parseMode(s string) (bool, bool) {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "1", "1.0", "true", "remote":
		return true, true
	case "0", "0.0", "false", "local":
		return false, true
	}
	return false, false
}

// Validate turns a header + string records into rows, collecting per-line rejects.
// A row needs a parseable, 30-min-aligned ts; values must be numeric and inside the contract range; P in [0, Pđm].
func Validate(header []string, recs [][]string, pmax float64) (ok []pg.In, rejects []map[string]any) {
	idx := map[string]int{}
	for i, c := range header {
		c = strings.ToLower(strings.TrimSpace(c))
		if a, found := aliases[c]; found {
			c = a
		}
		idx[c] = i
	}
	tsCol, has := idx["ts"]
	if !has {
		tsCol = 0
	}
	seen := map[time.Time]bool{}
	for li, rec := range recs {
		line := li + 2
		field := "ts"
		reject := func(reason string) {
			rejects = append(rejects, map[string]any{"line": line, "field": field, "reason": reason})
		}
		if len(rec) == 0 || strings.TrimSpace(strings.Join(rec, "")) == "" {
			continue
		}
		var ts *time.Time
		if tsCol < len(rec) {
			ts = parseTS(rec[tsCol])
		}
		if ts == nil {
			reject("ts không hợp lệ")
			continue
		}
		if ts.Minute()%30 != 0 || ts.Second() != 0 {
			reject("ts không trùng lưới 30 phút")
			continue
		}
		if seen[*ts] {
			reject("ts trùng lặp trong tệp")
			continue
		}
		in := pg.In{TS: *ts, Values: make([]*float64, len(pg.Cols))}
		bad := ""
		for ci, col := range pg.Cols {
			i, found := idx[col]
			if !found || i >= len(rec) || strings.TrimSpace(rec[i]) == "" {
				continue
			}
			field = col
			v, err := strconv.ParseFloat(strings.ReplaceAll(strings.TrimSpace(rec[i]), ",", "."), 64)
			if err != nil {
				bad = col + " không phải số"
				break
			}
			if col == "p_thuc_phat_mw" && (v < 0 || (pmax > 0 && v > pmax*1.05)) {
				bad = "P ngoài [0, Pđm]"
				break
			}
			if f := limits[col]; (f.Min != nil && v < *f.Min) || (f.Max != nil && v > *f.Max) {
				bad = fmt.Sprintf("%s=%g ngoài khoảng cho phép", col, v)
				break
			}
			in.Values[ci] = &v
		}
		if i, found := idx[Curtail]; bad == "" && found && i < len(rec) && strings.TrimSpace(rec[i]) != "" {
			if c, valid := parseMode(rec[i]); valid {
				in.Curtailed = &c
			} else {
				field, bad = Curtail, Curtail+" phải là 0 (Local) hoặc 1 (Remote)"
			}
		}
		if bad != "" {
			reject(bad)
			continue
		}
		if in.Values[0] == nil {
			field = "p_thuc_phat_mw"
			reject("thiếu p_thuc_phat_mw")
			continue
		}
		if cz := 5; in.Values[cz] == nil { // pg.Cols[5] = cos_zenith
			v := CosZenith(*ts)
			in.Values[cz] = &v
		}
		seen[*ts] = true
		ok = append(ok, in)
	}
	return ok, rejects
}

// readTable reads CSV or the first sheet of an .xlsx workbook.
func readTable(name string, data []byte) ([][]string, error) {
	if strings.HasSuffix(strings.ToLower(name), ".xlsx") {
		f, err := excelize.OpenReader(bytes.NewReader(data))
		if err != nil {
			return nil, fmt.Errorf("không đọc được xlsx: %w", err)
		}
		defer f.Close()
		return f.GetRows(f.GetSheetName(0))
	}
	cr := csv.NewReader(bytes.NewReader(bytes.TrimPrefix(data, []byte("\xEF\xBB\xBF"))))
	cr.FieldsPerRecord = -1
	return cr.ReadAll()
}

// ingest validates, stores and records one batch. A batch with no valid row keeps no
// batch_id, so the client can fix it and resend under the same id.
func (h *Handler) ingest(w http.ResponseWriter, r *http.Request, job pg.Job, header []string, recs [][]string, okStatus int) {
	rows, rejects := Validate(header, recs, h.PmaxMW)
	if job.ClientID != "" {
		for _, rej := range rejects {
			rej["index"] = rej["line"].(int) - 2
			delete(rej, "line")
		}
	}
	job.ID, job.Rejected, job.Report = uuid.NewString(), len(rejects), rejects
	if len(rows) == 0 {
		job.Status, job.BatchID = "failed", ""
		_ = h.Store.InsertIngestionJob(r.Context(), job)
		httpx.JSON(w, http.StatusUnprocessableEntity, map[string]any{"job_id": job.ID, "rows_ok": 0,
			"rows_rejected": len(rejects), "report": rejects, "message": "không có dòng hợp lệ"})
		return
	}
	lo, hi, days := rows[0].TS, rows[0].TS, map[string]bool{}
	for _, row := range rows {
		lo, hi = minT(lo, row.TS), maxT(hi, row.TS)
		days[row.TS.In(SiteTZ).Format("2006-01-02")] = true
	}
	job.From, job.To = &lo, &hi
	var err error
	if job.LateDays, err = h.Store.LateDays(r.Context(), keys(days)); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	version := "ds-" + job.Source + "-" + time.Now().UTC().Format("20060102-150405") + "-" + job.ID[:6] // jobID suffix: two pushes in one second must not collide
	if err := h.Store.Ingest(r.Context(), version, job.Source, rows, len(rejects)); err != nil {
		job.Status, job.BatchID, job.Report = "failed", "", err.Error()
		_ = h.Store.InsertIngestionJob(r.Context(), job)
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	job.Status, job.OK = "completed", len(rows)
	if err := h.Store.InsertIngestionJob(r.Context(), job); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.JSON(w, okStatus, map[string]any{"job_id": job.ID, "rows_ok": len(rows), "rows_rejected": len(rejects),
		"dataset_version": version, "from": lo, "to": hi, "report": rejects, "late_days": job.LateDays})
}

func minT(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}

func maxT(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func (h *Handler) ingestExcel(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		httpx.Fail(w, 400, "multipart không hợp lệ: "+err.Error())
		return
	}
	f, hdr, err := r.FormFile("file")
	if err != nil {
		httpx.Fail(w, 400, "thiếu field 'file'")
		return
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	table, err := readTable(hdr.Filename, data)
	if err != nil {
		httpx.Fail(w, 400, err.Error())
		return
	}
	if len(table) < 2 {
		httpx.Fail(w, 400, "file rỗng hoặc thiếu header")
		return
	}
	h.ingest(w, r, pg.Job{Source: "excel"}, table[0], table[1:], http.StatusOK)
}

func keyHash(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

// apiClient authenticates the X-API-Key header; it writes 401 itself on failure.
func (h *Handler) apiClient(w http.ResponseWriter, r *http.Request) (pg.Client, bool) {
	key := strings.TrimSpace(r.Header.Get("X-API-Key"))
	if key == "" {
		httpx.Fail(w, http.StatusUnauthorized, "Thiếu header X-API-Key")
		return pg.Client{}, false
	}
	c, err := h.Store.ClientByKeyHash(r.Context(), keyHash(key))
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Fail(w, http.StatusUnauthorized, "Khoá API không hợp lệ hoặc đã bị thu hồi")
		return c, false
	}
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return c, false
	}
	return c, true
}

// ingestMeasurements is the public, plant-agnostic push API (contract v1):
// {"batch_id": "...", "rows": [{"ts": ..., "p_thuc_phat_mw": ..., ...}]}.
// Replaying an accepted batch_id returns its stored report and writes nothing.
func (h *Handler) ingestMeasurements(w http.ResponseWriter, r *http.Request) {
	client, ok := h.apiClient(w, r)
	if !ok {
		return
	}
	var body struct {
		BatchID string           `json:"batch_id"`
		Rows    []map[string]any `json:"rows"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	body.BatchID = strings.TrimSpace(body.BatchID)
	if body.BatchID == "" {
		httpx.Fail(w, http.StatusBadRequest, "Cần 'batch_id' (dùng lại cùng giá trị khi gửi lại một lô)")
		return
	}
	if len(body.Rows) > maxBatchRows {
		httpx.Fail(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("Tối đa %d dòng mỗi lô", maxBatchRows))
		return
	}
	if prev, err := h.Store.JobByBatch(r.Context(), client.ID, body.BatchID); err == nil {
		httpx.JSON(w, http.StatusOK, prev)
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	header := append(append([]string{"ts"}, pg.Cols...), Curtail)
	recs := make([][]string, len(body.Rows))
	for i, row := range body.Rows {
		rec := make([]string, len(header))
		for j, c := range header {
			if v, ok := row[c]; ok && v != nil {
				rec[j] = fmt.Sprint(v)
			}
		}
		recs[i] = rec
	}
	h.ingest(w, r, pg.Job{Source: "api:" + client.Name, ClientID: client.ID, BatchID: body.BatchID}, header, recs, http.StatusAccepted)
}

func (h *Handler) clientMe(w http.ResponseWriter, r *http.Request) {
	client, ok := h.apiClient(w, r)
	if !ok {
		return
	}
	last, err := h.Store.ClientLastTS(r.Context(), client.ID)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"id": client.ID, "name": client.Name, "last_ts": last})
}

// sourcesStatus: who sends data, how fresh it is, and how many of today's daytime
// slots (06:00–19:00, plant-local) that have already ended are still missing.
func (h *Handler) sourcesStatus(w http.ResponseWriter, r *http.Request) {
	now := time.Now().In(SiteTZ)
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, SiteTZ)
	clients, err := h.Store.SourcesStatus(r.Context(), day)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	expected := ExpectedSlots(now)
	got := 0
	if expected > 0 {
		if got, err = h.Store.ObservedSlots(r.Context(), day.Add(6*time.Hour), day.Add(6*time.Hour+time.Duration(expected)*30*time.Minute)); err != nil {
			httpx.Fail(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"now": now, "clients": clients,
		"expected_today": expected, "received_today": got, "missing_today": expected - got})
}

// ExpectedSlots is how many daytime slots (06:00..19:00 starts) should have arrived by
// `now`: a slot ends 30 min after its start and gets 5 min to be pushed.
func ExpectedSlots(now time.Time) int {
	l := now.In(SiteTZ)
	mins := l.Hour()*60 + l.Minute() - 6*60 - 35
	if mins < 0 {
		return 0
	}
	return min(mins/30+1, 27)
}

func (h *Handler) listClients(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Store.Clients(r.Context())
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"rows": rows})
}

// createClient returns the plain key exactly once; only its sha256 is stored.
func (h *Handler) createClient(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if !httpx.Decode(w, r, &body) {
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Name == "" {
		httpx.Fail(w, http.StatusBadRequest, "Cần 'name'")
		return
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	key := "tms_" + hex.EncodeToString(raw)
	id, err := h.Store.CreateClient(r.Context(), body.Name, keyHash(key))
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"id": id, "name": body.Name, "key": key})
}

func (h *Handler) revokeClient(w http.ResponseWriter, r *http.Request) {
	ok, err := h.Store.RevokeClient(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, http.StatusBadRequest, err.Error())
		return
	}
	if !ok {
		httpx.Fail(w, http.StatusNotFound, "Không có khoá đang hoạt động với id này")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) contract(w http.ResponseWriter, _ *http.Request) {
	httpx.JSON(w, http.StatusOK, map[string]any{"version": 1, "endpoint": "POST /api/v1/ingest/measurements",
		"auth": "X-API-Key", "max_rows": maxBatchRows, "fields": Contract, "pmax_mw": h.PmaxMW, "resolution_min": 30})
}

func (h *Handler) jobStatus(w http.ResponseWriter, r *http.Request) {
	job, err := h.Store.GetJob(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		httpx.Fail(w, 404, "không tìm thấy job")
		return
	}
	httpx.JSON(w, 200, job)
}

// recentJobs: the batches received since `since` (default: start of today, plant-local).
func (h *Handler) recentJobs(w http.ResponseWriter, r *http.Request) {
	since := parseTS(r.URL.Query().Get("since"))
	if since == nil {
		now := time.Now().In(SiteTZ)
		day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, SiteTZ)
		since = &day
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	rows, err := h.Store.RecentJobs(r.Context(), *since, limit)
	if err != nil {
		httpx.Fail(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"rows": rows})
}

func (h *Handler) datasetVersions(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Store.DatasetVersions(r.Context())
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	httpx.JSON(w, 200, map[string]any{"rows": rows})
}

func (h *Handler) modelVersions(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Store.ModelVersions(r.Context())
	if err != nil {
		httpx.Fail(w, 500, err.Error())
		return
	}
	httpx.JSON(w, 200, map[string]any{"rows": rows})
}
