// Package contracts holds the shared bus payload types (DESIGN_PLAN §3.2).
package contracts

import "time"

// IngestCompleted — ingestion → training, monitoring.
type IngestCompleted struct {
	JobID          string    `json:"job_id"`
	DatasetVersion string    `json:"dataset_version"`
	RowFrom        time.Time `json:"row_from"`
	RowTo          time.Time `json:"row_to"`
}

// ForecastRequest — forecast svc → inference (request/reply).
type ForecastRequest struct {
	RunID         string `json:"run_id"`
	ForecastType  string `json:"forecast_type"`
	OriginTS      string `json:"origin_ts"`
	WeatherSource string `json:"weather_source"`
}

// ForecastRow is one predicted step.
type ForecastRow struct {
	ValidTS     string  `json:"valid_ts"`
	HorizonStep int     `json:"horizon_step"`
	PPredMW     float64 `json:"p_pred_mw"`
	P10MW       float64 `json:"p10_mw,omitempty"`
	P50MW       float64 `json:"p50_mw,omitempty"`
	P90MW       float64 `json:"p90_mw,omitempty"`
}

// ForecastProduced — inference → forecast svc, monitoring.
type ForecastProduced struct {
	RunID        string        `json:"run_id"`
	ForecastType string        `json:"forecast_type"`
	ModelVersion string        `json:"model_version"`
	OriginTS     string        `json:"origin_ts"`
	Rows         []ForecastRow `json:"rows"`
	Error        string        `json:"error,omitempty"`
}

// ModelPromoted — registry → inference, forecast.
type ModelPromoted struct {
	ModelVersion string `json:"model_version"`
	ForecastType string `json:"forecast_type"`
}

// MonitorMAPE — monitoring → gateway(WS).
type MonitorMAPE struct {
	Window       string  `json:"window"`
	ForecastType string  `json:"forecast_type"`
	MAPE         float64 `json:"mape"`
	Breach       bool    `json:"breach"`
}
