package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/gorilla/websocket"
	"tms/gateway/internal/cache"
	"tms/gateway/internal/proxy"
	"tms/go-kernel/auth"
	"tms/go-kernel/config"
	"tms/go-kernel/httpx"
	"tms/go-kernel/logx"
)

var upgrader = websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

type hub struct {
	mu sync.Mutex
	cs map[*websocket.Conn]struct{}
}

func (h *hub) add(c *websocket.Conn) { h.mu.Lock(); h.cs[c] = struct{}{}; h.mu.Unlock() }
func (h *hub) del(c *websocket.Conn) { h.mu.Lock(); delete(h.cs, c); h.mu.Unlock() }

func main() {
	log := logx.New("gateway")
	secret := config.Str("TMS_JWT_SECRET", "change-me-32-chars-min")
	issuer := auth.NewIssuer(secret, 24*time.Hour)
	ingestionURL := config.Str("TMS_INGESTION_URL", "http://ingestion:8081")
	forecastURL := config.Str("TMS_FORECAST_URL", "http://forecast:8082")
	reportingURL := config.Str("TMS_REPORTING_URL", "http://reporting:8083")
	simulatorURL := config.Str("TMS_SIMULATOR_URL", "http://simulator:8090")

	// Site identity is 100% config-driven so one build deploys for any plant.
	site := map[string]any{
		"name":                    config.Str("TMS_SITE_NAME", "Nền tảng dự báo điện mặt trời"),
		"pmax_mw":                 config.Float("TMS_PMAX_MW", 0),
		"resolution_min":          config.Int("TMS_RESOLUTION_MIN", 30),
		"timezone":                config.Str("TMS_SITE_TIMEZONE", "Asia/Ho_Chi_Minh"),
		"mape_threshold_intraday": config.Float("TMS_MAPE_INTRADAY", 11.5),
		"mape_threshold_ahead":    config.Float("TMS_MAPE_AHEAD", 15.0),
	}

	r := chi.NewRouter()
	r.Use(middleware.RequestID, middleware.Recoverer, middleware.Logger)
	// CORS: FE (Next.js) runs on a different origin than the gateway in dev and
	// in the swarm demo, so the browser needs these headers or every fetch fails.
	// TMS_CORS_ORIGIN="*" (default) reflects any origin; set a fixed origin in prod.
	corsOrigin := config.Str("TMS_CORS_ORIGIN", "*")
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			origin := corsOrigin
			if corsOrigin == "*" && req.Header.Get("Origin") != "" {
				origin = req.Header.Get("Origin") // reflect so credentials stay allowed
			}
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization,Content-Type,X-API-Key")
			w.Header().Set("Access-Control-Max-Age", "86400")
			if req.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, req)
		})
	})
	// Short-lived memory cache for the read-only report endpoints the dashboard polls (package cache):
	// a write through the gateway empties it, the TTL bounds changes made inside the services.
	// TMS_API_CACHE=off turns it off.
	if config.Str("TMS_API_CACHE", "on") != "off" {
		r.Use(cache.New([]cache.Rule{
			{Prefix: "/api/v1/reports", TTL: 30 * time.Second},
			{Prefix: "/api/v1/forecasts", TTL: 20 * time.Second},
			{Prefix: "/api/v1/measurements", TTL: 15 * time.Second},
			{Prefix: "/api/v1/sources/status", TTL: 15 * time.Second},
			{Prefix: "/api/v1/ingest/jobs", TTL: 15 * time.Second, Exact: true}, // not /ingest/jobs/{id}, which clients poll
			{Prefix: "/api/v1/ingest/contract", TTL: 5 * time.Minute},
			{Prefix: "/api/v1/weather/coverage", TTL: time.Minute},
		}).Middleware)
	}
	h := &hub{cs: map[*websocket.Conn]struct{}{}}

	r.Get("/health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })

	r.Get("/api/v1/site", func(w http.ResponseWriter, _ *http.Request) {
		httpx.JSON(w, 200, site)
	})

	r.Post("/api/v1/auth/login", func(w http.ResponseWriter, req *http.Request) {
		var body struct {
			Email    string `json:"email"`
			Password string `json:"password"`
		}
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			httpx.Fail(w, http.StatusBadRequest, "JSON không hợp lệ")
			return
		}
		if body.Email == "" {
			httpx.Fail(w, http.StatusBadRequest, "Thiếu email")
			return
		}
		tok, _ := issuer.Issue("demo-uid", body.Email, "admin")
		httpx.JSON(w, 200, map[string]string{"token": tok})
	})

	r.Handle("/api/v1/measurements", proxy.New(ingestionURL, ""))
	r.Handle("/api/v1/measurements/*", proxy.New(ingestionURL, ""))
	r.Handle("/api/v1/ingest/*", proxy.New(ingestionURL, ""))
	r.Handle("/api/v1/sources/*", proxy.New(ingestionURL, ""))
	r.Handle("/api/v1/dataset-versions", proxy.New(ingestionURL, ""))
	r.Handle("/api/v1/model-versions", proxy.New(ingestionURL, ""))
	r.Handle("/api/v1/reports/*", proxy.New(reportingURL, ""))
	r.Handle("/api/v1/export/*", proxy.New(reportingURL, ""))
	r.HandleFunc("/api/v1/forecasts", func(w http.ResponseWriter, req *http.Request) {
		proxy.New(forecastURL, "").ServeHTTP(w, req)
	})
	r.Handle("/api/v1/forecasts/*", proxy.New(forecastURL, ""))
	r.Handle("/api/v1/schedules", proxy.New(forecastURL, ""))
	r.Handle("/api/v1/schedules/*", proxy.New(forecastURL, ""))
	r.Handle("/api/v1/simulator", proxy.New(simulatorURL, ""))
	r.Handle("/api/v1/simulator/*", proxy.New(simulatorURL, ""))
	// MLOps endpoints live on inference (it owns the model registry + weather adapter).
	inferenceURL := config.Str("TMS_INFERENCE_URL", "http://inference:8100")
	for _, p := range []string{"/api/v1/weather/*", "/api/v1/training/*", "/api/v1/models/*", "/api/v1/datasets", "/api/v1/datasets/*", "/api/v1/pipeline/*"} {
		r.Handle(p, proxy.New(inferenceURL, "/api/v1"))
	}

	r.Group(func(gr chi.Router) {
		gr.Use(issuer.Middleware)
		gr.Get("/api/v1/auth/me", func(w http.ResponseWriter, req *http.Request) {
			httpx.JSON(w, 200, auth.From(req.Context()))
		})
		gr.With(auth.RequireRole("admin")).Handle("/api/v1/admin/*", proxy.New(ingestionURL, ""))
	})

	r.Get("/api/v1/stream", func(w http.ResponseWriter, req *http.Request) {
		c, err := upgrader.Upgrade(w, req, nil)
		if err != nil {
			return
		}
		h.add(c)
		defer func() { h.del(c); c.Close() }()
		for {
			if _, _, err := c.ReadMessage(); err != nil {
				return
			}
		}
	})

	addr := ":" + config.Str("PORT", "8080")
	srv := &http.Server{Addr: addr, Handler: r}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go func() {
		log.Info().Str("addr", addr).Msg("gateway listening")
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal().Err(err).Msg("gateway error")
		}
	}()
	<-ctx.Done()
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutCtx)
	_ = os.Stdout.Sync()
}
