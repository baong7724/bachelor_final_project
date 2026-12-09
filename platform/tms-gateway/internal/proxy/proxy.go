package proxy

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
)

// New returns a reverse proxy to target, stripping prefix.
func New(target, prefix string) http.Handler {
	u, _ := url.Parse(target)
	p := httputil.NewSingleHostReverseProxy(u)
	orig := p.Director
	p.Director = func(r *http.Request) {
		orig(r)
		r.URL.Path = strings.TrimPrefix(r.URL.Path, prefix)
		if r.URL.Path == "" {
			r.URL.Path = "/"
		}
	}
	// Return a JSON 502 (not a bare connection reset) when the upstream service
	// is down, so the browser gets a real response with CORS headers instead of
	// a "failed to fetch".
	p.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"error":"dịch vụ nội bộ không phản hồi: ` + u.Host + `"}`))
	}
	return p
}
