// Command tms-forecast orchestrates forecast requests: calls inference, persists
// runs, and joins actuals for charts/reports.
package main

import (
	"context"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	httpapi "tms/forecast/internal/http"
	"tms/forecast/internal/inference"
	"tms/forecast/internal/pg"
	"tms/go-kernel/config"
	"tms/go-kernel/logx"
)

func main() {
	log := logx.New("forecast")
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	dsn := config.Str("TMS_PG_DSN", "postgresql://tms:tms@postgres:5432/tms")
	dialCtx, dialCancel := context.WithTimeout(ctx, 60*time.Second)
	store, err := pg.New(dialCtx, dsn)
	dialCancel()
	if err != nil {
		log.Fatal().Err(err).Msg("kết nối Postgres thất bại")
	}
	defer store.Pool.Close()

	infClient := inference.New(config.Str("TMS_INFERENCE_URL", "http://inference:8100"))

	r := chi.NewRouter()
	r.Use(middleware.RequestID, middleware.Recoverer)
	r.Get("/health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	h := &httpapi.Handler{Store: store, Inference: infClient,
		Weather:    config.Str("TMS_WEATHER_SOURCE", "forecast:openmeteo"),
		MaxDataAge: config.Duration("TMS_MAX_DATA_AGE", time.Hour),
		MaxShadow:  config.Int("TMS_MAX_SHADOW", 3)}
	h.Routes(r)

	// Continuous pipeline, configured in forecast_schedules (UI: Mô hình → Lịch tự động).
	if config.Str("TMS_SCHEDULER", "on") != "off" {
		go h.RunScheduler(ctx, log)
	}

	addr := ":" + config.Str("PORT", "8082")
	srv := &http.Server{Addr: addr, Handler: r}
	go func() {
		log.Info().Str("addr", addr).Msg("forecast listening")
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal().Err(err).Msg("server lỗi")
		}
	}()

	<-ctx.Done()
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutCancel()
	_ = srv.Shutdown(shutCtx)
}
