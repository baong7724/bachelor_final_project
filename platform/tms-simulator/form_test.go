package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestParseSlotEnforcesContract(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 35, 0, 0, ict)
	for in, want := range map[string]string{
		"2026-12-10T10:30":     "",
		"2026-12-10 10:30":     "",
		"2026-12-10T03:30:00Z": "", // 10:30 ICT
		"2026-12-10T10:15":     ":00 hoặc :30",
		"2026-12-10T05:30":     "06:00–19:00",
		"2026-12-10T19:30":     "06:00–19:00",
		"2026-12-10T11:00":     "chưa bắt đầu",
		"2026-12-10T10:00":     "đã kết thúc",
		"10/12/2026 10:00":     "không hợp lệ",
	} {
		_, err := ParseSlot(in, now)
		if (want == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), want)) {
			t.Errorf("%s: %v", in, err)
		}
	}
	if _, err := ParseSlot("2026-12-10T10:00", time.Date(2026, 12, 10, 10, 31, 0, 0, ict)); err != nil {
		t.Errorf("a click at the bell must still land: %v", err)
	}
}

func TestSubmitMarksHandSentAndLoopSkipsThem(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var b struct{ Rows []map[string]any }
		_ = json.NewDecoder(r.Body).Decode(&b)
		if len(b.Rows) != 2 || b.Rows[0]["ts"] != "2026-12-10T10:30:00+07:00" {
			t.Errorf("forwarded %v", b.Rows)
		}
		// the platform rejects the 2nd forwarded row
		_ = json.NewEncoder(w).Encode(map[string]any{"rows_ok": 1, "report": []map[string]any{{"index": 1, "field": "p_thuc_phat_mw", "reason": "vượt Pđm"}}})
	}))
	defer srv.Close()
	now := time.Date(2026, 12, 10, 10, 35, 0, 0, ict)
	f := &Feeder{url: srv.URL, key: "k", sent: map[string]int{}, manual: map[int64]time.Time{}}
	rc, err := f.submit([]map[string]any{
		{"ts": "2026-12-10T10:00", "p_thuc_phat_mw": 1}, // ended → the automatic system's, rejected
		{"ts": "2026-12-10T10:30", "p_thuc_phat_mw": 20},
		{"ts": "2026-12-10T10:30", "p_thuc_phat_mw": 99},
	}, now)
	if err != nil || rc.OK != 1 || rc.Rejected != 2 || rc.Report[0].Index != 0 || rc.Report[1].Index != 2 {
		t.Fatalf("receipt %+v %v", rc, err)
	}
	h := time.Date(2026, 12, 10, 10, 30, 0, 0, ict)
	if _, ok := f.manual[h.Unix()]; !ok || len(f.manual) != 1 {
		t.Fatalf("manual %v", f.manual)
	}
	// Automatic loop once the period ends: it was sent by the plant → nothing pushed, progress moves on.
	f.synced, f.last = true, h.Add(-slot)
	f.step(h.Add(slot + time.Minute))
	if calls != 1 || !f.last.Equal(h) {
		t.Fatalf("calls %d last %v", calls, f.last)
	}
}
