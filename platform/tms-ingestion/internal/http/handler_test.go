package httpapi

import (
	"math"
	"testing"
	"time"
)

func TestValidate(t *testing.T) {
	header := []string{"Timestamp", "P", "ghi"}
	recs := [][]string{
		{"2025-06-15 08:00", "12,5", "600"}, // ok, comma decimal, local time
		{"2025-06-15 08:10", "1", ""},       // off-grid
		{"2025-06-15 08:30", "99", ""},      // > Pđm
		{"2025-06-15 09:00", "", "5"},       // missing P
		{"bad", "1", ""},                    // bad ts
		{"2025-06-15 08:00", "3", ""},       // duplicate
		{"2025-06-15T09:30:00Z", "4", "x"},  // non-numeric
	}
	ok, rej := Validate(header, recs, 40)
	if len(ok) != 1 || len(rej) != 6 {
		t.Fatalf("ok=%d rej=%v", len(ok), rej)
	}
	if want := time.Date(2025, 6, 15, 1, 0, 0, 0, time.UTC); !ok[0].TS.Equal(want) || *ok[0].Values[0] != 12.5 || *ok[0].Values[1] != 600 {
		t.Fatalf("row: %v %v", ok[0].TS, ok[0].Values)
	}
}

func TestValidateContractRangesAndCurtailment(t *testing.T) {
	header := []string{"ts", "p_thuc_phat_mw", "relative_humidity", "curtailed"}
	recs := [][]string{
		{"2025-06-15 08:00", "10", "80", "1"},
		{"2025-06-15 08:30", "10", "80", "Local"},
		{"2025-06-15 09:00", "10", "80", ""},
		{"2025-06-15 09:30", "10", "130", "0"},
		{"2025-06-15 10:00", "10", "80", "maybe"},
	}
	ok, rej := Validate(header, recs, 40)
	if len(ok) != 3 || len(rej) != 2 {
		t.Fatalf("ok=%d rej=%v", len(ok), rej)
	}
	if !*ok[0].Curtailed || *ok[1].Curtailed || ok[2].Curtailed != nil {
		t.Fatalf("curtailed flags: %v %v %v", ok[0].Curtailed, ok[1].Curtailed, ok[2].Curtailed)
	}
}

func TestExpectedSlots(t *testing.T) {
	at := func(h, m int) time.Time { return time.Date(2026, 12, 1, h, m, 0, 0, SiteTZ) }
	for _, c := range []struct {
		h, m, want int
	}{{6, 34, 0}, {6, 35, 1}, {7, 5, 2}, {12, 0, 11}, {19, 35, 27}, {23, 0, 27}} {
		if got := ExpectedSlots(at(c.h, c.m)); got != c.want {
			t.Errorf("%02d:%02d expected=%d want %d", c.h, c.m, got, c.want)
		}
	}
}

func TestValidateRejectNamesField(t *testing.T) {
	_, rej := Validate([]string{"ts", "p_thuc_phat_mw", "ghi"}, [][]string{{"2025-06-15 08:00", "5", "x"}, {"2025-06-15 08:30", "", "1"}}, 40)
	if len(rej) != 2 || rej[0]["field"] != "ghi" || rej[1]["field"] != "p_thuc_phat_mw" {
		t.Fatalf("rejects: %v", rej)
	}
}

func TestCosZenithMatchesSolcast(t *testing.T) {
	tz := time.FixedZone("ICT", 7*3600)
	for _, c := range []struct {
		h    int
		want float64 // data_2025.csv, 15/06/2025
	}{{6, 0.17364817766693041}, {12, 0.9743700647852352}, {17, 0.22495105434386492}} {
		if got := CosZenith(time.Date(2025, 6, 15, c.h, 0, 0, 0, tz)); math.Abs(got-c.want) > 0.02 {
			t.Errorf("%02d:00 cos_zenith=%.4f want %.4f", c.h, got, c.want)
		}
	}
}
