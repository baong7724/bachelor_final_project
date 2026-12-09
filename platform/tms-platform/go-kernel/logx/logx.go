// Package logx provides a shared zerolog logger.
package logx

import (
	"os"

	"github.com/rs/zerolog"
)

// New returns a JSON logger tagged with the service name.
func New(service string) zerolog.Logger {
	return zerolog.New(os.Stdout).With().
		Timestamp().Str("service", service).Logger()
}
