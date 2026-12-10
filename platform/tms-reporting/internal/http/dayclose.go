package httpapi

import (
	"context"
	"encoding/json"
	"math"
	"sort"
	"time"

	"github.com/rs/zerolog"
	"tms/reporting/internal/pg"
)

// FinalCompleteness: a day is final once this share of its daytime slots has an actual.
const FinalCompleteness = 0.95

// CloseDay freezes one plant-local day per product from the official runs, appending
// a revision only when the result changed, and refreshes every model's online score.
// Returns how many new revisions were written.
func (h *Handler) CloseDay(ctx context.Context, day time.Time) (int, error) {
	end := day.AddDate(0, 0, 1)
	date := day.Format("2006-01-02")
	observed, err := h.Store.ObservedDaytime(ctx, day)
	if err != nil {
		return 0, err
	}
	completeness := math.Min(1, float64(observed)/pg.SlotsPerDay)
	expected, err := h.Store.ExpectedDaytime(ctx, day)
	if err != nil {
		return 0, err
	}
	status, err := h.Store.Status(ctx, day, end, h.PmaxMW)
	if err != nil {
		return 0, err
	}
	var actualMWh *float64
	if len(status) > 0 {
		actualMWh = &status[0].EnergyMWh
	}
	written := 0
	for _, ftype := range Products {
		cutoff := ReportCutoff(ftype, day)
		pts, err := h.Store.Points(ctx, pg.PointFilter{Type: ftype, From: day, To: end})
		if err != nil {
			return written, err
		}
		if len(pts) == 0 {
			by := end
			if cutoff != nil {
				by = *cutoff
			}
			live, err := h.Store.IssuedBefore(ctx, ftype, by)
			if err != nil {
				return written, err
			}
			if expected == 0 || !live {
				continue
			}
		}
		g := Grade(pts, h.PmaxMW, h.threshold(ftype))
		d, err := h.report(ctx, date, ftype, pts, g, completeness, expected, actualMWh)
		if err != nil {
			return written, err
		}
		last, err := h.Store.LatestReport(ctx, date, ftype)
		if err != nil {
			return written, err
		}
		if last == nil || changed(*last, d) {
			d.Revision = 1
			if last != nil {
				d.Revision = last.Revision + 1
			}
			if err := h.Store.InsertReport(ctx, d); err != nil {
				return written, err
			}
			written++
		}
		if err := h.scoreModels(ctx, date, ftype, day, end, cutoff, g); err != nil {
			return written, err
		}
	}
	return written, nil
}

// Coverage is the share of expected daytime slots the official forecast was graded on
// (curtailed slots count as covered: they had a forecast, QĐ67 just excludes them).
func Coverage(g Graded, expected int) float64 {
	if expected == 0 {
		return 1
	}
	return math.Min(1, float64(g.N+g.NCurtail)/float64(expected))
}

// DayStatus: provisional while actuals are missing, incomplete when the official
// forecast missed slots (recorded, never final), final otherwise.
func DayStatus(completeness, coverage float64) string {
	switch {
	case completeness < FinalCompleteness:
		return "provisional"
	case coverage < FinalCompleteness:
		return "incomplete"
	}
	return "final"
}

func (h *Handler) report(ctx context.Context, date, ftype string, pts []pg.Point, g Graded, completeness float64, expected int, actualMWh *float64) (pg.DailyReport, error) {
	var energy float64
	models, runs, fallback := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, p := range pts {
		energy += p.PPredMW * 0.5
		models[p.ModelVersion], runs[p.RunID] = true, true
		if p.Fallback && !PreData(ftype, p.IssuedAt) {
			fallback[p.RunID] = true
		}
	}
	lineage, err := h.Store.RunsByID(ctx, sortedKeys(runs))
	if err != nil {
		return pg.DailyReport{}, err
	}
	detail, _ := json.Marshal(map[string]any{"rows": g.Rows, "runs": lineage})
	status := DayStatus(completeness, Coverage(g, expected))
	var sum, sumErr *float64
	if g.N > 0 {
		sum, sumErr = &g.SumAPE, &g.SumErr
	}
	return pg.DailyReport{ReportDate: date, ForecastType: ftype, Status: status, Completeness: completeness,
		NForecast: g.NForecast, NPoints: g.N, NCurtailed: g.NCurtail, SumAPE: sum, MAPE: g.MAPE, Threshold: g.Threshold,
		Pass: g.Pass, EnergyPredMWh: &energy, EnergyActualMWh: actualMWh, ModelVersions: sortedKeys(models),
		FallbackSlots: len(fallback), Detail: detail, NExpected: &expected, SumErr: sumErr, MaxAPE: g.MaxAPE, MaxAPETS: g.MaxAPETS}, nil
}

func changed(a, b pg.DailyReport) bool {
	near := func(x, y *float64) bool {
		return (x == nil) == (y == nil) && (x == nil || math.Abs(*x-*y) < 1e-6)
	}
	return !near(a.MAPE, b.MAPE) || math.Abs(a.Completeness-b.Completeness) > 1e-6 || a.NPoints != b.NPoints ||
		a.NForecast != b.NForecast || a.Status != b.Status || a.FallbackSlots != b.FallbackSlots ||
		a.NExpected == nil || b.NExpected == nil || *a.NExpected != *b.NExpected
}

// scoreModels grades each model with official or shadow runs for the day on exactly the
// points graded for the official stream, so no model is favoured by easier timestamps.
func (h *Handler) scoreModels(ctx context.Context, date, ftype string, day, end time.Time, cutoff *time.Time, official Graded) error {
	common := map[time.Time]bool{}
	for _, row := range official.Rows {
		if _, ok := row["ape_pct"]; ok {
			common[row["valid_ts"].(time.Time)] = true
		}
	}
	models, err := h.Store.ModelsForDay(ctx, ftype, day, end, cutoff)
	if err != nil {
		return err
	}
	for model, purpose := range models {
		pts, err := h.Store.Points(ctx, pg.PointFilter{Type: ftype, Model: model, From: day, To: end})
		if err != nil {
			return err
		}
		kept := pts[:0]
		for _, p := range pts {
			if common[p.ValidTS] {
				kept = append(kept, p)
			}
		}
		g := Grade(kept, h.PmaxMW, h.threshold(ftype))
		var sum *float64
		if g.N > 0 {
			sum = &g.SumAPE
		}
		if err := h.Store.UpsertScore(ctx, date, model, ftype, purpose, g.N, sum, g.MAPE); err != nil {
			return err
		}
	}
	return nil
}

// Sweep closes every finished day of the last `days` that has no report yet, and
// re-closes those whose measurements changed after their last report.
func (h *Handler) Sweep(ctx context.Context, now time.Time, days int) (int, error) {
	l := now.In(SiteTZ)
	today := time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, SiteTZ)
	if h.closedAt == nil {
		h.closedAt = map[string]time.Time{}
	}
	total := 0
	// Reports from before coverage was stored are re-closed once, whatever their age.
	unscored, err := h.Store.Unscored(ctx)
	if err != nil {
		return 0, err
	}
	for _, date := range unscored {
		day, _ := time.ParseInLocation("2006-01-02", date, SiteTZ)
		n, err := h.CloseDay(ctx, day)
		total += n
		if err != nil {
			return total, err
		}
	}
	for i := 1; i <= days; i++ {
		day := today.AddDate(0, 0, -i)
		date := day.Format("2006-01-02")
		if now.Before(day.AddDate(0, 0, 1).Add(30 * time.Minute)) {
			continue
		}
		since := h.closedAt[date]
		for _, ftype := range Products {
			last, err := h.Store.LatestReport(ctx, date, ftype)
			if err != nil {
				return total, err
			}
			if last != nil && last.GeneratedAt.After(since) {
				since = last.GeneratedAt
			}
		}
		if !since.IsZero() {
			changed, err := h.Store.ChangedSince(ctx, day, day.AddDate(0, 0, 1), since)
			if err != nil {
				return total, err
			}
			if !changed {
				continue
			}
		}
		h.closedAt[date] = time.Now()
		n, err := h.CloseDay(ctx, day)
		total += n
		if err != nil {
			return total, err
		}
	}
	return total, nil
}

// RunDayClose sweeps every 10 minutes: yesterday closes shortly after 00:30, and late
// or corrected data for the last 7 days produces a new revision within the hour.
func (h *Handler) RunDayClose(ctx context.Context, log zerolog.Logger) {
	tick := time.NewTicker(10 * time.Minute)
	defer tick.Stop()
	for {
		if n, err := h.Sweep(ctx, time.Now(), 7); err != nil {
			log.Warn().Err(err).Msg("chốt ngày thất bại")
		} else if n > 0 {
			log.Info().Int("revisions", n).Msg("đã chốt báo cáo ngày")
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func sortedKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
