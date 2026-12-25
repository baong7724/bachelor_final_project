// Package cache keeps recent answers of read-only GET endpoints in the gateway's memory for a few seconds.
//
// The dashboard asks for the same reports from several pages, and every reload asks again, while most
// answers change only when the plant sends a slot (every 30 minutes) or someone acts. Three rules keep
// the cached answers correct:
//   - a short time to live per endpoint bounds how old an answer can be when the change did not pass
//     through the gateway (the plant feed, scheduled runs, the daily close);
//   - any write that does pass through it (POST, PUT, DELETE) empties the cache, so the page that
//     acted sees the result at once;
//   - identical requests that arrive while one is being answered wait for that answer instead of
//     reaching the service again.
//
// Only 200 answers up to maxBody bytes are kept. Responses carry X-Cache: MISS, HIT or SHARED.
package cache

import (
	"bytes"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Rule caches GET answers for a path and everything below it ("/api/v1/reports" covers
// "/api/v1/reports/daily") for TTL; with Exact, for that path only.
type Rule struct {
	Prefix string
	TTL    time.Duration
	Exact  bool
}

// Cache is safe for concurrent use. The zero value is not usable: call New.
type Cache struct {
	rules    []Rule
	maxBody  int
	maxItems int
	now      func() time.Time

	mu    sync.Mutex
	gen   uint64 // bumped by Flush; an answer fetched under an older generation is never stored
	items map[string]*entry
	calls map[string]*call
}

type entry struct {
	status  int
	header  http.Header
	body    []byte
	stored  time.Time
	expires time.Time
}

type call struct {
	done chan struct{}
	gen  uint64
	res  *entry // nil when the answer could not be shared (not 200, too large, aborted)
}

// New returns a cache for the given rules: at most 512 answers of at most 8 MiB each.
func New(rules []Rule) *Cache {
	return &Cache{rules: rules, maxBody: 8 << 20, maxItems: 512, now: time.Now,
		items: map[string]*entry{}, calls: map[string]*call{}}
}

// TTL is how long GET answers for path are kept; 0 means not cached.
func (c *Cache) TTL(path string) time.Duration {
	best, ttl := -1, time.Duration(0)
	for _, r := range c.rules {
		if (path == r.Prefix || !r.Exact && strings.HasPrefix(path, r.Prefix+"/")) && len(r.Prefix) > best {
			best, ttl = len(r.Prefix), r.TTL
		}
	}
	return ttl
}

// Flush forgets every answer, including those still being fetched.
func (c *Cache) Flush() {
	c.mu.Lock()
	c.gen++
	c.items = map[string]*entry{}
	c.mu.Unlock()
}

// Middleware serves cached GET answers and empties the cache after every other request except OPTIONS.
func (c *Cache) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			next.ServeHTTP(w, r)
			if r.Method != http.MethodOptions && r.Method != http.MethodHead {
				c.Flush()
			}
			return
		}
		ttl := c.TTL(r.URL.Path)
		if ttl <= 0 || r.Header.Get("Upgrade") != "" {
			next.ServeHTTP(w, r)
			return
		}
		key := r.URL.RequestURI()

		c.mu.Lock()
		now := c.now()
		if e, ok := c.items[key]; ok && now.Before(e.expires) {
			c.mu.Unlock()
			write(w, e, "HIT", now)
			return
		}
		if cl, ok := c.calls[key]; ok && cl.gen == c.gen {
			c.mu.Unlock()
			select {
			case <-cl.done:
			case <-r.Context().Done():
				return
			}
			if cl.res != nil {
				write(w, cl.res, "SHARED", c.now())
				return
			}
			next.ServeHTTP(w, r) // the first answer could not be shared: ask the service directly
			return
		}
		cl := &call{done: make(chan struct{}), gen: c.gen}
		c.calls[key] = cl
		c.mu.Unlock()

		rec := &recorder{header: http.Header{}, status: http.StatusOK}
		c.fetch(next, rec, r, key, cl, ttl)
		write(w, &entry{status: rec.status, header: rec.header, body: rec.body.Bytes()}, "MISS", time.Time{})
	})
}

// fetch asks the service once for key, shares the answer with the requests waiting on cl and keeps it
// when it is a 200 that fits and no write happened meanwhile. The deferred part runs even if the
// handler panics, so waiting requests are always released.
func (c *Cache) fetch(next http.Handler, rec *recorder, r *http.Request, key string, cl *call, ttl time.Duration) {
	defer func() {
		c.mu.Lock()
		if c.calls[key] == cl {
			delete(c.calls, key)
		}
		if cl.res != nil && cl.gen == c.gen {
			c.store(key, cl.res)
		}
		c.mu.Unlock()
		close(cl.done)
	}()
	next.ServeHTTP(rec, r)
	if rec.status == http.StatusOK && rec.body.Len() <= c.maxBody && r.Context().Err() == nil {
		now := c.now()
		cl.res = &entry{status: rec.status, header: rec.header.Clone(), body: bytes.Clone(rec.body.Bytes()), stored: now, expires: now.Add(ttl)}
	}
}

// store keeps e under key; when full it drops expired answers first, then the one closest to expiry. Caller holds mu.
func (c *Cache) store(key string, e *entry) {
	if len(c.items) >= c.maxItems {
		now := c.now()
		var oldest string
		for k, v := range c.items {
			if !now.Before(v.expires) {
				delete(c.items, k)
			} else if oldest == "" || v.expires.Before(c.items[oldest].expires) {
				oldest = k
			}
		}
		if len(c.items) >= c.maxItems && oldest != "" {
			delete(c.items, oldest)
		}
	}
	c.items[key] = e
}

// write sends e as the service sent it (headers added the way httputil.ReverseProxy adds them).
func write(w http.ResponseWriter, e *entry, state string, now time.Time) {
	h := w.Header()
	for k, vs := range e.header {
		for _, v := range vs {
			h.Add(k, v)
		}
	}
	h.Set("X-Cache", state)
	if !e.stored.IsZero() && !now.IsZero() {
		h.Set("Age", strconv.Itoa(int(now.Sub(e.stored)/time.Second)))
	}
	w.WriteHeader(e.status)
	_, _ = w.Write(e.body)
}

// recorder buffers one answer so it can be sent to every waiting request.
type recorder struct {
	header      http.Header
	status      int
	wroteHeader bool
	body        bytes.Buffer
}

func (r *recorder) Header() http.Header { return r.header }

func (r *recorder) WriteHeader(status int) {
	if !r.wroteHeader {
		r.status, r.wroteHeader = status, true
	}
}

func (r *recorder) Write(p []byte) (int, error) {
	r.wroteHeader = true
	return r.body.Write(p)
}
