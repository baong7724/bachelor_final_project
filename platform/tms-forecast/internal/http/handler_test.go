package httpapi

import (
	"testing"
	"time"

	"tms/forecast/internal/pg"
)

func local(d, h, m int) time.Time { return time.Date(2026, 12, d, h, m, 0, 0, SiteTZ) }

func TestParseTSNaiveIsPlantLocal(t *testing.T) {
	got := parseTS("2025-06-15T08:00:00")
	want := time.Date(2025, 6, 15, 1, 0, 0, 0, time.UTC)
	if got == nil || !got.Equal(want) {
		t.Fatalf("naive = plant-local (UTC+7): got %v want %v", got, want)
	}
	if z := parseTS("2025-06-15T08:00:00Z"); !z.Equal(time.Date(2025, 6, 15, 8, 0, 0, 0, time.UTC)) {
		t.Fatalf("RFC3339 must keep its own offset: %v", z)
	}
	if parseTS("15/06/2025") != nil {
		t.Fatal("garbage must be rejected")
	}
}

func TestDue(t *testing.T) {
	at := "07:30,14:30"
	c := pg.Schedule{Enabled: true, AtTimes: &at}
	if !due(c, local(1, 8, 0)) {
		t.Fatal("never run → catch up the 07:30 slot")
	}
	ran := local(1, 7, 31)
	c.LastRunAt = &ran
	if due(c, local(1, 14, 0)) || !due(c, local(1, 14, 30)) {
		t.Fatal("at_times: one fire per slot")
	}
	yesterday := local(1, 14, 31).AddDate(0, 0, -1)
	c.LastRunAt = &yesterday
	if due(c, local(1, 6, 0)) || !due(c, local(1, 7, 30)) {
		t.Fatal("yesterday's 14:30 ran → next fire is today 07:30")
	}
	if due(pg.Schedule{AtTimes: &at}, local(1, 8, 0)) {
		t.Fatal("disabled never fires")
	}
	every := 60
	c = pg.Schedule{Enabled: true, EveryMinutes: &every, LastRunAt: &ran}
	if due(c, local(1, 8, 0)) || !due(c, local(1, 8, 31)) {
		t.Fatal("every_minutes interval")
	}
	if _, err := parseClock("7h30"); err == nil {
		t.Fatal("bad clock must be rejected")
	}
}

func TestIntradayTimetableHas27Slots(t *testing.T) {
	spec := "05:35"
	for m := 6*60 + 5; m <= 18*60+35; m += 30 {
		spec += "," + time.Date(0, 1, 1, m/60, m%60, 0, 0, time.UTC).Format("15:04")
	}
	slots, _ := SlotsOn(spec, local(1, 12, 0))
	if len(slots) != 27 || !slots[26].Equal(local(1, 18, 35)) {
		t.Fatalf("slots=%d last=%v", len(slots), slots[len(slots)-1])
	}
	if next, _ := NextSlot("07:30,14:30", local(1, 15, 0)); !next.Equal(local(2, 7, 30)) {
		t.Fatalf("next after 15:00 = %v", next)
	}
}

func TestOriginsCoverTheProduct(t *testing.T) {
	if o := NominalOrigin("D", local(1, 10, 35)); !o.Equal(local(1, 10, 0)) {
		t.Fatalf("D at 10:35 starts after the 10:00 slot: %v", o)
	}
	o := NominalOrigin("D1", local(1, 14, 30))
	if !o.Equal(local(1, 23, 30)) || !o.Add(time.Duration(Horizon["D1"])*step).Equal(local(2, 23, 30)) {
		t.Fatalf("D1 issued 01/12 covers 00:00–23:30 of 02/12: origin %v", o)
	}
	if o := NominalOrigin("D2", local(1, 7, 30)); !o.Equal(local(2, 23, 30)) {
		t.Fatalf("D2 issued 01/12 covers 03/12: origin %v", o)
	}
	if !ValidUntil("D1", local(1, 14, 30)).Equal(local(1, 23, 30)) || !ValidUntil("D", local(1, 10, 35)).Equal(local(1, 14, 35)) {
		t.Fatal("late issue windows")
	}
}

func TestReportCutoff(t *testing.T) {
	if c := ReportCutoff("D1", local(3, 0, 0)); c == nil || !c.Equal(local(2, 15, 0)) {
		t.Fatalf("D1 for 03/12 = last issue before 15:00 on 02/12: %v", c)
	}
	if c := ReportCutoff("D2", local(3, 0, 0)); c == nil || !c.Equal(local(1, 15, 0)) {
		t.Fatalf("D2 for 03/12 = last issue before 15:00 on 01/12: %v", c)
	}
	if ReportCutoff("D", local(3, 0, 0)) != nil {
		t.Fatal("D is rolling")
	}
}

func TestPersistenceRows(t *testing.T) {
	rows := PersistenceRows(map[string]float64{"00:00": 0, "12:00": 30}, local(1, 23, 30), 48)
	if len(rows) != 48 || !rows[0].ValidTS.Equal(local(2, 0, 0)) || rows[24].PPredMW != 30 || rows[25].PPredMW != 0 {
		t.Fatalf("rows[0]=%v rows[24]=%v", rows[0], rows[24])
	}
}
