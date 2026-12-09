// Command tms-ingestion serves measurement queries + Excel/API ingestion.
package main

import (
	"context"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"tms/go-kernel/config"
	"tms/go-kernel/logx"
	httpapi "tms/ingestion/internal/http"
	"tms/ingestion/internal/pg"
)

func main() {
	log := logx.New("ingestion")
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

	r := chi.NewRouter()
	r.Use(middleware.RequestID, middleware.Recoverer)
	r.Get("/health", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	(&httpapi.Handler{Store: store, PmaxMW: config.Float("TMS_PMAX_MW", 0)}).Routes(r)

	addr := ":" + config.Str("PORT", "8081")
	srv := &http.Server{Addr: addr, Handler: r}
	go func() {
		log.Info().Str("addr", addr).Msg("ingestion listening")
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal().Err(err).Msg("server lỗi")
		}
	}()

	<-ctx.Done()
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutCancel()
	_ = srv.Shutdown(shutCtx)
	_ = os.Stdout.Sync()
}
