package cache

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

// upstream counts the GETs that reach the service and answers with the count, so a cached
// answer is recognisable by its body.
func setup(t *testing.T, status int) (*Cache, *clock, http.Handler, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	svc := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			hits.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"n":` + string(rune('0'+hits.Load())) + `}`))
	})
	c := New([]Rule{{Prefix: "/api/v1/reports", TTL: 30 * time.Second}, {Prefix: "/api/v1/forecasts", TTL: 20 * time.Second}})
	clk := &clock{t: time.Date(2026, 12, 25, 5, 0, 0, 0, time.UTC)}
	c.now = clk.now
	return c, clk, c.Middleware(svc), &hits
}

func do(h http.Handler, method, target string) *httptest.ResponseRecorder {
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, httptest.NewRequest(method, target, nil))
	return rr
}

func TestRepeatedGetIsServedFromMemoryUntilItExpires(t *testing.T) {
	_, clk, h, hits := setup(t, 200)
	a := do(h, "GET", "/api/v1/reports/daily?from=2026-12-01&to=2026-12-24")
	clk.add(10 * time.Second)
	b := do(h, "GET", "/api/v1/reports/daily?from=2026-12-01&to=2026-12-24")
	if hits.Load() != 1 || a.Header().Get("X-Cache") != "MISS" || b.Header().Get("X-Cache") != "HIT" || b.Body.String() != a.Body.String() {
		t.Fatalf("second request should be a hit: hits=%d %s/%s %q %q", hits.Load(), a.Header().Get("X-Cache"), b.Header().Get("X-Cache"), a.Body, b.Body)
	}
	if b.Header().Get("Age") != "10" || b.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("hit should keep the service headers and say its age: %v", b.Header())
	}
	clk.add(21 * time.Second)
	if c := do(h, "GET", "/api/v1/reports/daily?from=2026-12-01&to=2026-12-24"); c.Header().Get("X-Cache") != "MISS" || hits.Load() != 2 {
		t.Fatalf("after the time to live the service is asked again, got %s hits=%d", c.Header().Get("X-Cache"), hits.Load())
	}
}

func TestQueryStringIsPartOfTheKey(t *testing.T) {
	_, _, h, hits := setup(t, 200)
	do(h, "GET", "/api/v1/forecasts?type=D&target_date=2026-12-24")
	do(h, "GET", "/api/v1/forecasts?type=D1&target_date=2026-12-24")
	if hits.Load() != 2 {
		t.Fatalf("different products must not share an answer, hits=%d", hits.Load())
	}
}

func TestAWriteEmptiesTheCache(t *testing.T) {
	_, _, h, hits := setup(t, 200)
	do(h, "GET", "/api/v1/reports/status?from=2026-12-01&to=2026-12-24")
	do(h, "POST", "/api/v1/forecasts/backfill")
	if r := do(h, "GET", "/api/v1/reports/status?from=2026-12-01&to=2026-12-24"); r.Header().Get("X-Cache") != "MISS" || hits.Load() != 2 {
		t.Fatalf("a POST through the gateway must drop cached answers, got %s hits=%d", r.Header().Get("X-Cache"), hits.Load())
	}
	do(h, "OPTIONS", "/api/v1/reports/status")
	if r := do(h, "GET", "/api/v1/reports/status?from=2026-12-01&to=2026-12-24"); r.Header().Get("X-Cache") != "HIT" {
		t.Fatalf("a CORS preflight changes nothing and must keep the cache, got %s", r.Header().Get("X-Cache"))
	}
}

func TestOnlyListedPathsAndSuccessfulAnswersAreKept(t *testing.T) {
	_, _, h, hits := setup(t, 200)
	do(h, "GET", "/api/v1/training/jobs")
	do(h, "GET", "/api/v1/training/jobs")
	do(h, "GET", "/api/v1/reportsx")
	do(h, "GET", "/api/v1/reportsx")
	if hits.Load() != 4 {
		t.Fatalf("paths outside the rules (or merely sharing a prefix) are never cached, hits=%d", hits.Load())
	}
	_, _, h, hits = setup(t, 502)
	do(h, "GET", "/api/v1/reports/daily")
	if r := do(h, "GET", "/api/v1/reports/daily"); r.Code != 502 || hits.Load() != 2 {
		t.Fatalf("an error answer is passed on but not kept, code=%d hits=%d", r.Code, hits.Load())
	}
}

func TestLongestRuleWinsAndExactStopsAtThePath(t *testing.T) {
	c := New([]Rule{{Prefix: "/api/v1/ingest"}, {Prefix: "/api/v1/ingest/contract", TTL: 5 * time.Minute},
		{Prefix: "/api/v1/ingest/jobs", TTL: 15 * time.Second, Exact: true}})
	if c.TTL("/api/v1/ingest/contract") != 5*time.Minute || c.TTL("/api/v1/ingest/excel") != 0 || c.TTL("/api/v1/stream") != 0 {
		t.Fatal("the most specific rule decides")
	}
	if c.TTL("/api/v1/ingest/jobs") != 15*time.Second || c.TTL("/api/v1/ingest/jobs/42") != 0 {
		t.Fatal("an exact rule covers the list, not the status of one job a client polls")
	}
}

// Requests that arrive while the first one is being answered share its answer: the service is asked once.
func TestConcurrentIdenticalRequestsReachTheServiceOnce(t *testing.T) {
	var hits atomic.Int32
	release := make(chan struct{})
	svc := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		<-release
		_, _ = w.Write([]byte(`{"rows":[]}`))
	})
	c := New([]Rule{{Prefix: "/api/v1/forecasts", TTL: 20 * time.Second}})
	h := c.Middleware(svc)
	const n = 8
	var wg sync.WaitGroup
	states := make(chan string, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			states <- do(h, "GET", "/api/v1/forecasts/runs?from=2026-12-24&limit=500").Header().Get("X-Cache")
		}()
	}
	for deadline := time.Now().Add(2 * time.Second); hits.Load() == 0 && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(20 * time.Millisecond) // let the others queue behind the first
	close(release)
	wg.Wait()
	close(states)
	if hits.Load() != 1 {
		t.Fatalf("service asked %d times, want 1", hits.Load())
	}
	count := map[string]int{}
	for s := range states {
		count[s]++
	}
	if count["MISS"] != 1 || count["SHARED"]+count["HIT"] != n-1 {
		t.Fatalf("one miss, the rest shared: %v", count)
	}
}

// An answer fetched while a write went through may already be stale: it is sent but not kept.
func TestAnswerStartedBeforeAWriteIsNotKept(t *testing.T) {
	var hits atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	svc := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			return
		}
		if hits.Add(1) == 1 {
			close(started)
			<-release
		}
		_, _ = w.Write([]byte(`{}`))
	})
	c := New([]Rule{{Prefix: "/api/v1/reports", TTL: 30 * time.Second}})
	h := c.Middleware(svc)
	done := make(chan struct{})
	go func() { do(h, "GET", "/api/v1/reports/daily"); close(done) }()
	<-started
	do(h, "PUT", "/api/v1/pipeline/settings")
	close(release)
	<-done
	if r := do(h, "GET", "/api/v1/reports/daily"); r.Header().Get("X-Cache") != "MISS" || hits.Load() != 2 {
		t.Fatalf("got %s hits=%d, want a fresh answer", r.Header().Get("X-Cache"), hits.Load())
	}
}

func TestFullCacheDropsTheAnswerClosestToExpiry(t *testing.T) {
	c, clk, h, _ := setup(t, 200)
	c.maxItems = 2
	do(h, "GET", "/api/v1/forecasts?a=1") // expires at +20 s
	do(h, "GET", "/api/v1/reports/x")     // expires at +30 s
	clk.add(time.Second)
	do(h, "GET", "/api/v1/reports/y")
	if _, ok := c.items["/api/v1/forecasts?a=1"]; ok || len(c.items) != 2 {
		t.Fatalf("expected the forecasts answer to be dropped, have %d items", len(c.items))
	}
}
