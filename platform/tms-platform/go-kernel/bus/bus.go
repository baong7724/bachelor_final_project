// Package bus wraps NATS JetStream pub/sub with typed JSON payloads.
// Subjects mirror DESIGN_PLAN §3.2.
package bus

import (
	"context"
	"encoding/json"
	"time"

	"github.com/nats-io/nats.go"
)

// Subjects (DESIGN_PLAN §3.2).
const (
	SubjIngestCompleted  = "ingest.completed"
	SubjForecastRequest  = "forecast.requested"
	SubjForecastProduced = "forecast.produced"
	SubjTrainCompleted   = "train.completed"
	SubjModelPromoted    = "model.promoted"
	SubjMonitorMAPE      = "monitor.mape"
	SubjMonitorDrift     = "monitor.drift"
)

// Bus is a thin NATS connection wrapper.
type Bus struct{ nc *nats.Conn }

// Connect dials NATS with retries.
func Connect(url string) (*Bus, error) {
	nc, err := nats.Connect(url,
		nats.RetryOnFailedConnect(true),
		nats.MaxReconnects(-1),
		nats.ReconnectWait(2*time.Second),
	)
	if err != nil {
		return nil, err
	}
	return &Bus{nc: nc}, nil
}

// Close drains and closes the connection.
func (b *Bus) Close() { _ = b.nc.Drain() }

// Publish marshals v as JSON and publishes it on subject.
func (b *Bus) Publish(subject string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return b.nc.Publish(subject, data)
}

// Request does a JSON request/reply round-trip, decoding the reply into out.
func (b *Bus) Request(ctx context.Context, subject string, req, out any) error {
	data, err := json.Marshal(req)
	if err != nil {
		return err
	}
	msg, err := b.nc.RequestWithContext(ctx, subject, data)
	if err != nil {
		return err
	}
	return json.Unmarshal(msg.Data, out)
}

// Subscribe registers an async handler decoding each message into a fresh T.
func Subscribe[T any](b *Bus, subject string, fn func(T)) (*nats.Subscription, error) {
	return b.nc.Subscribe(subject, func(m *nats.Msg) {
		var v T
		if json.Unmarshal(m.Data, &v) == nil {
			fn(v)
		}
	})
}

// Reply registers a request/reply responder: fn maps a decoded T to a response.
func Reply[T any, R any](b *Bus, subject string, fn func(T) (R, error)) (*nats.Subscription, error) {
	return b.nc.Subscribe(subject, func(m *nats.Msg) {
		var v T
		if json.Unmarshal(m.Data, &v) != nil {
			return
		}
		resp, err := fn(v)
		if err != nil {
			_ = m.Respond([]byte(`{"error":"` + err.Error() + `"}`))
			return
		}
		data, _ := json.Marshal(resp)
		_ = m.Respond(data)
	})
}
