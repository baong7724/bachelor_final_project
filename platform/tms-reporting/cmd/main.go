package main

import (
	"context"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
	"tms/go-kernel/config"
	"tms/go-kernel/logx"
	httpapi "tms/reporting/internal/http"
	"tms/reporting/internal/pg"
)

func main() {
	log := logx.New("reporting")
	dsn := config.Str("TMS_PG_DSN", "postgresql://tms:tms@postgres:5432/tms")
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	dialCtx, dialCancel := context.WithTimeout(ctx, 60*time.Second)
	store, err := pg.New(dialCtx, dsn)
	dialCancel()
	if err != nil {
		log.Fatal().Err(err).Msg("kết nối Postgres thất bại")
	}
	defer store.Pool.Close()
	r := chi.NewRouter()
	r.Use(middleware.RequestID, middleware.Recoverer)
	r.Get("/health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	h := &httpapi.Handler{Store: store, PmaxMW: config.Float("TMS_PMAX_MW", 40),
		Intraday: config.Float("TMS_MAPE_INTRADAY", 11.5), Ahead: config.Float("TMS_MAPE_AHEAD", 15)}
	h.Routes(r)
	if config.Str("TMS_DAY_CLOSE", "on") != "off" {
		go h.RunDayClose(ctx, log)
	}
	addr := ":" + config.Str("PORT", "8083")
	srv := &http.Server{Addr: addr, Handler: r}
	go func() {
		log.Info().Str("addr", addr).Msg("reporting listening")
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal().Err(err).Msg("server lỗi")
		}
	}()
	<-ctx.Done()
	shutCtx, cancel2 := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel2()
	_ = srv.Shutdown(shutCtx)
	_ = os.Stdout.Sync()
}
