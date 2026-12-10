package httpapi

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/rs/zerolog"
	"tms/forecast/internal/inference"
	"tms/forecast/internal/pg"
)

// PersistenceVersion is the last-resort official forecast: the profile of the last full observed day.
const PersistenceVersion = "baseline-persistence"

// due: at_times fire once per slot (catching up the latest missed one);
// every_minutes fire when the interval has elapsed since the last tick.
func due(c pg.Schedule, now time.Time) bool {
	if !c.Enabled {
		return false
	}
	if c.AtTimes != nil {
		last, ok := LastSlot(*c.AtTimes, now)
		return ok && (c.LastRunAt == nil || c.LastRunAt.Before(last))
	}
	if c.EveryMinutes == nil {
		return false
	}
	return c.LastRunAt == nil || now.Sub(*c.LastRunAt) >= time.Duration(*c.EveryMinutes)*time.Minute-30*time.Second
}

// RunScheduler is the continuous loop, configured from forecast_schedules on the wall
// clock: refresh weather → issue every product slot (official + shadow) → retrain.
// Every outcome is written back to the row.
func (h *Handler) RunScheduler(ctx context.Context, log zerolog.Logger) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		rows, err := h.Store.Schedules(ctx)
		if err != nil {
			log.Warn().Err(err).Msg("đọc lịch thất bại")
		}
		for _, c := range rows {
			if now := time.Now(); due(c, now) {
				h.fire(ctx, c, now)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// fire executes one schedule and records last_status/last_message.
func (h *Handler) fire(ctx context.Context, c pg.Schedule, now time.Time) {
	status, msg := h.execute(ctx, c, now)
	_ = h.Store.MarkSchedule(context.WithoutCancel(ctx), c.ID, now, status, msg)
}

func (h *Handler) execute(ctx context.Context, c pg.Schedule, now time.Time) (status, msg string) {
	ftype := ""
	if c.ForecastType != nil {
		ftype = *c.ForecastType
	}
	switch c.Kind {
	case "weather":
		if err := h.Inference.FetchLiveWeather(ctx); err != nil {
			return "failed", err.Error()
		}
		return "succeeded", "Đã cập nhật bản tin thời tiết mới nhất"
	case "retrain":
		// Weekly retrain trigger (P5): the result is a candidate; the trainer's offline gate
		// puts it in shadow and the online gate decides promotion. auto_promote is ignored.
		body := map[string]any{"type": ftype, "weather_source": h.Weather, "trigger": "schedule", "result": "candidate"}
		for k, v := range c.Params {
			body[k] = v
		}
		job, err := h.Inference.StartTraining(ctx, body)
		var skip inference.ErrSkipped
		switch {
		case errors.As(err, &skip):
			return "skipped", skip.Msg
		case err != nil:
			return "failed", err.Error()
		}
		return "succeeded", "Đã bắt đầu huấn luyện, job " + job
	case "forecast":
		if c.AtTimes == nil {
			return "failed", "Lịch phát hành cần giờ cố định"
		}
		slot, ok := LastSlot(*c.AtTimes, now)
		if !ok {
			return "failed", "Giờ phát hành không hợp lệ"
		}
		if now.After(ValidUntil(ftype, slot)) {
			return "skipped", "Mốc " + slot.In(SiteTZ).Format("02/01 15:04") + " đã quá hạn dùng, bỏ qua"
		}
		trigger := "schedule"
		if now.Sub(slot) > 5*time.Minute {
			trigger = "catch-up"
		}
		return h.IssueSlot(ctx, ftype, slot, trigger)
	}
	return "failed", "kind không hợp lệ: " + c.Kind
}

// IssueSlot makes exactly one official run for (type, slot) — the champion, else the
// best weather-only model, else persistence — plus one shadow run per challenger.
// A restart re-runs only what is missing (idempotency keys + unique official index).
func (h *Handler) IssueSlot(ctx context.Context, ftype string, slot time.Time, trigger string) (string, string) {
	models, err := h.Store.ActiveModels(ctx, ftype)
	if err != nil {
		return "failed", err.Error()
	}
	var champ *pg.Model
	var shadows []pg.Model
	for i := range models {
		if models[i].Stage == "champion" {
			champ = &models[i]
		} else if len(shadows) < h.MaxShadow {
			shadows = append(shadows, models[i])
		}
	}
	at := slot.In(SiteTZ).Format("02/01 15:04")
	status, parts := "succeeded", []string{}
	officialID, err := h.Store.OfficialRunID(ctx, ftype, slot)
	switch {
	case err != nil:
		return "failed", err.Error()
	case officialID != "":
		status, parts = "unchanged", append(parts, "Mốc "+at+" đã có bản chính thức")
	default:
		run, err := h.issueOfficial(ctx, ftype, slot, champ, trigger)
		switch {
		case err != nil:
			status, parts = "failed", append(parts, "Không phát hành được bản chính thức: "+err.Error())
		case run.FallbackReason != nil:
			parts = append(parts, fmt.Sprintf("Mốc %s: dự phòng bằng %s (%s)", at, run.ModelVersion, *run.FallbackReason))
		default:
			parts = append(parts, fmt.Sprintf("Mốc %s: chính thức %s", at, run.ModelVersion))
		}
	}
	failed := 0
	for _, m := range shadows {
		if _, _, err := h.issueModel(ctx, ftype, slot, m, "shadow", trigger, ""); err != nil {
			failed++
		}
	}
	if len(shadows) > 0 {
		parts = append(parts, fmt.Sprintf("%d/%d mô hình song song", len(shadows)-failed, len(shadows)))
	}
	return status, strings.Join(parts, " · ")
}

func (h *Handler) issueOfficial(ctx context.Context, ftype string, slot time.Time, champ *pg.Model, trigger string) (pg.Run, error) {
	var reasons []string
	except := ""
	if champ == nil {
		reasons = append(reasons, "chưa có mô hình chính")
	} else {
		except = champ.Version
		run, _, err := h.issueModel(ctx, ftype, slot, *champ, "official", trigger, "")
		if err == nil {
			return run, nil
		}
		reasons = append(reasons, champ.Version+": "+err.Error())
	}
	fb, err := h.Store.WeatherOnlyFallback(ctx, ftype, except)
	if err != nil {
		return pg.Run{}, err
	}
	if fb != nil {
		run, _, err := h.issueModel(ctx, ftype, slot, *fb, "official", trigger, strings.Join(reasons, "; "))
		if err == nil {
			return run, nil
		}
		reasons = append(reasons, fb.Version+": "+err.Error())
	}
	return h.issuePersistence(ctx, ftype, slot, trigger, strings.Join(reasons, "; "))
}

// originFor: history models start at the last observed slot (if it is fresh enough);
// weather-only models and anchored products use the product's nominal origin.
func (h *Handler) originFor(ctx context.Context, ftype string, slot time.Time, m pg.Model) (time.Time, error) {
	origin := NominalOrigin(ftype, slot)
	if m.Lookback == 0 || anchorDays[ftype] > 0 {
		return origin, nil
	}
	latest, err := h.Store.LatestObserved(ctx, slot)
	if err != nil {
		return origin, err
	}
	if latest == nil {
		return origin, errors.New("chưa có số liệu đo")
	}
	if age := slot.Sub(latest.Add(step)); age > h.MaxDataAge {
		return origin, fmt.Errorf("số liệu đo mới nhất lúc %s, trễ %.0f phút", latest.In(SiteTZ).Format("02/01 15:04"), age.Minutes())
	}
	return *latest, nil
}

func (h *Handler) issueModel(ctx context.Context, ftype string, slot time.Time, m pg.Model, purpose, trigger, fallback string) (pg.Run, bool, error) {
	origin, err := h.originFor(ctx, ftype, slot, m)
	if err != nil {
		return pg.Run{}, false, err
	}
	run, existing, err := h.Issue(ctx, IssueReq{Type: ftype, OriginTS: origin.UTC().Format(time.RFC3339),
		ModelVersion: m.Version, IssuedBefore: slot.UTC().Format(time.RFC3339), Purpose: purpose, Slot: &slot,
		FallbackReason: fallback, Trigger: trigger,
		IdempotencyKey: fmt.Sprintf("slot:%s:%s:%s:%s", ftype, slot.UTC().Format(time.RFC3339), m.Version, purpose)})
	if err == nil && run.Status == "failed" {
		err = errors.New(deref(run.Error))
	}
	return run, existing, err
}

// issuePersistence: tomorrow (or the next 4 h) looks like the last full observed day.
func (h *Handler) issuePersistence(ctx context.Context, ftype string, slot time.Time, trigger, reason string) (pg.Run, error) {
	l := slot.In(SiteTZ)
	profile, cutoff, err := h.Store.LastFullDayProfile(ctx, time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, SiteTZ), 25)
	if err != nil {
		return pg.Run{}, err
	}
	if profile == nil {
		return pg.Run{}, errors.New(reason + "; không có ngày đủ số liệu đo trong 14 ngày để dự báo quán tính")
	}
	origin := NominalOrigin(ftype, slot)
	id, existing, err := h.Store.BeginRun(ctx, pg.NewRun{Type: ftype, Origin: origin, WeatherSource: "persistence",
		Trigger: trigger, ModelVersion: PersistenceVersion, Purpose: "official", Slot: &slot, FallbackReason: reason,
		Key: fmt.Sprintf("slot:%s:%s:%s:official", ftype, slot.UTC().Format(time.RFC3339), PersistenceVersion)})
	if err != nil {
		return pg.Run{}, err
	}
	if !existing {
		rows := PersistenceRows(profile, origin, Horizon[ftype])
		if err := h.Store.FinishRun(ctx, id, pg.Lineage{OriginTS: origin, ModelVersion: PersistenceVersion,
			HorizonSteps: len(rows), DataCutoffAt: cutoff}, rows); err != nil {
			_ = h.Store.FailRun(context.WithoutCancel(ctx), id, err.Error())
			return pg.Run{}, err
		}
	}
	return h.Store.GetRun(ctx, id)
}

// PersistenceRows maps each step's plant-local clock time onto the profile (0 at night).
func PersistenceRows(profile map[string]float64, origin time.Time, steps int) []pg.Row {
	rows := make([]pg.Row, steps)
	for i := range rows {
		vt := origin.Add(time.Duration(i+1) * step)
		rows[i] = pg.Row{ValidTS: vt, HorizonStep: i + 1, PPredMW: profile[vt.In(SiteTZ).Format("15:04")]}
	}
	return rows
}

func deref(s *string) string {
	if s == nil {
		return "không rõ lỗi"
	}
	return *s
}
