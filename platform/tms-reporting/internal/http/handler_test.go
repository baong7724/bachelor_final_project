package httpapi

import (
	"testing"
	"time"

	"tms/reporting/internal/pg"
)

func f(v float64) *float64 { return &v }

func TestGradeMaskThresholdAndPendingActuals(t *testing.T) {
	t0 := time.Date(2025, 6, 15, 3, 0, 0, 0, time.UTC)
	pts := []pg.Point{
		{ValidTS: t0, HorizonStep: 1, PPredMW: 10, PActualMW: f(8), CosZenith: f(0.5)},                        // APE 5
		{ValidTS: t0.Add(30 * time.Minute), HorizonStep: 2, PPredMW: 20, PActualMW: f(14), CosZenith: f(0.6)}, // APE 15
		{ValidTS: t0.Add(time.Hour), HorizonStep: 3, PPredMW: 1, PActualMW: f(0), CosZenith: f(0)},            // night: not graded
		{ValidTS: t0.Add(2 * time.Hour), HorizonStep: 4, PPredMW: 5},                                          // actual pending
	}
	g := Grade(pts, 40, 11.5)
	if g.N != 2 || g.NActual != 3 || g.NForecast != 4 || len(g.Rows) != 4 {
		t.Fatalf("counts: %+v", g)
	}
	if *g.MAPE != 10 || g.SumAPE != 20 || *g.Pass != true {
		t.Fatalf("mape=%v sum=%v pass=%v", *g.MAPE, g.SumAPE, *g.Pass)
	}
}

func TestPeriodMAPEFromDailySumsIsExact(t *testing.T) {
	t0 := time.Date(2025, 6, 15, 3, 0, 0, 0, time.UTC)
	day1 := []pg.Point{{ValidTS: t0, PPredMW: 10, PActualMW: f(6), CosZenith: f(1)}}
	day2 := []pg.Point{{ValidTS: t0.Add(24 * time.Hour), PPredMW: 10, PActualMW: f(10), CosZenith: f(1)},
		{ValidTS: t0.Add(24*time.Hour + 30*time.Minute), PPredMW: 10, PActualMW: f(8), CosZenith: f(1)}}
	a, b, all := Grade(day1, 40, 15), Grade(day2, 40, 15), Grade(append(day1, day2...), 40, 15)
	if got := (a.SumAPE + b.SumAPE) / float64(a.N+b.N); got != *all.MAPE || got == (*a.MAPE+*b.MAPE)/2 {
		t.Fatalf("period=%v direct=%v mean-of-days=%v", got, *all.MAPE, (*a.MAPE+*b.MAPE)/2)
	}
}

func TestSummarizeOnCommonPoints(t *testing.T) {
	t0 := time.Date(2025, 6, 15, 3, 0, 0, 0, time.UTC)
	g := Grade([]pg.Point{{ValidTS: t0, PPredMW: 10, PActualMW: f(6), CosZenith: f(1)},
		{ValidTS: t0.Add(30 * time.Minute), PPredMW: 10, PActualMW: f(10), CosZenith: f(1)}}, 40, 15)
	all, common := summarize(g, nil, 15), summarize(g, map[time.Time]bool{t0: true}, 15)
	if all.N != 2 || *all.MAPE != 5 || common.N != 1 || *common.MAPE != 10 || *common.MaxErr != 4 || len(common.Hourly) != 1 || common.Hourly[0]["hour"] != 10 {
		t.Fatalf("all %+v common %+v", all, common)
	}
}

func TestReCloseWithoutChangeWritesNoRevision(t *testing.T) {
	n := 23
	r := pg.DailyReport{MAPE: f(9.5), Completeness: 1, NPoints: 27, NForecast: 48, Status: "final", NExpected: &n}
	if changed(r, r) {
		t.Fatal("identical close must not create a revision")
	}
	late := r
	late.MAPE, late.NPoints = f(9.7), 27
	if !changed(r, late) {
		t.Fatal("a corrected actual changes the MAPE → new revision")
	}
	if c := ReportCutoff("D1", time.Date(2026, 12, 3, 0, 0, 0, 0, SiteTZ)); !c.Equal(time.Date(2026, 12, 2, 15, 0, 0, 0, SiteTZ)) {
		t.Fatalf("D1 cutoff %v", c)
	}
}

func TestGradeSkipsCurtailed(t *testing.T) {
	t0 := time.Date(2025, 6, 15, 5, 0, 0, 0, time.UTC)
	pts := []pg.Point{
		{ValidTS: t0, HorizonStep: 1, PPredMW: 30, PActualMW: f(24), CosZenith: f(0.9), Curtailed: true},
		{ValidTS: t0.Add(30 * time.Minute), HorizonStep: 2, PPredMW: 10, PActualMW: f(8), CosZenith: f(0.9)},
	}
	g := Grade(pts, 40, 15)
	if g.N != 1 || g.NCurtail != 1 || *g.MAPE != 5 {
		t.Fatalf("n=%d curtailed=%d mape=%v", g.N, g.NCurtail, *g.MAPE)
	}
}

func TestGradeEmpty(t *testing.T) {
	g := Grade(nil, 40, 15)
	if g.MAPE != nil || g.N != 0 || g.Rows == nil {
		t.Fatalf("empty range must give null MAPE: %+v", g)
	}
}

func TestCoverageStatusAndExpectedFallback(t *testing.T) {
	t0 := time.Date(2026, 12, 4, 3, 0, 0, 0, time.UTC)
	pts := []pg.Point{}
	for i := 0; i < 9; i++ {
		pts = append(pts, pg.Point{ValidTS: t0.Add(time.Duration(i) * 30 * time.Minute), PPredMW: 10, PActualMW: f(9), CosZenith: f(0.8)})
	}
	g := Grade(pts, 40, 11.5)
	// 04/12: actuals complete, only 9 of 23 daytime slots forecast → recorded, never final.
	if cov := Coverage(g, 23); DayStatus(1, cov) != "incomplete" || cov > 0.4 {
		t.Fatalf("coverage %v status %s", cov, DayStatus(1, cov))
	}
	if DayStatus(1, Coverage(g, 9)) != "final" || DayStatus(0.5, 1) != "provisional" || DayStatus(1, Coverage(Grade(nil, 40, 15), 23)) != "incomplete" {
		t.Fatal("status rules")
	}
	if g.SumErr != 9 || *g.MaxAPE != 2.5 {
		t.Fatalf("bias sum %v max %v", g.SumErr, *g.MaxAPE)
	}
	at := func(h, m int) time.Time { return time.Date(2026, 12, 4, h, m, 0, 0, SiteTZ) }
	if !PreData("D", at(5, 35)) || !PreData("D", at(6, 5)) || PreData("D", at(6, 35)) || PreData("D1", at(5, 35)) {
		t.Fatal("only intraday issues before 06:30 are expected fallbacks")
	}
}

func TestSummarizeCloudClasses(t *testing.T) {
	t0 := time.Date(2025, 6, 15, 3, 0, 0, 0, time.UTC)
	g := Grade([]pg.Point{{ValidTS: t0, PPredMW: 10, PActualMW: f(6), CosZenith: f(1), Cloud: f(10)},
		{ValidTS: t0.Add(30 * time.Minute), PPredMW: 10, PActualMW: f(12), CosZenith: f(1), Cloud: f(90)}}, 40, 15)
	st := summarize(g, nil, 15)
	if len(st.Cloud) != 2 || st.Cloud[0]["mape"] != 10.0 || st.Cloud[1]["bias_mw"] != -2.0 {
		t.Fatalf("cloud %+v", st.Cloud)
	}
}
