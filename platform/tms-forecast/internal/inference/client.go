// Package inference is the HTTP client to the Python inference service.
package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

// Client calls tms-inference /predict.
type Client struct {
	BaseURL string
	HTTP    *http.Client
}

// New builds a client with a sane timeout.
func New(baseURL string) *Client {
	return &Client{BaseURL: baseURL, HTTP: &http.Client{Timeout: 120 * time.Second}}
}

// Row is one predicted step returned by inference.
type Row struct {
	ValidTS     string   `json:"valid_ts"`
	HorizonStep int      `json:"horizon_step"`
	PPredMW     float64  `json:"p_pred_mw"`
	P10MW       *float64 `json:"p10_mw"`
	P90MW       *float64 `json:"p90_mw"`
}

// Result is the inference /predict response.
type Result struct {
	ForecastType    string     `json:"forecast_type"`
	OriginTS        string     `json:"origin_ts"`
	WeatherSource   string     `json:"weather_source"`
	ModelVersion    string     `json:"model_version"`
	HorizonSteps    int        `json:"horizon_steps"`
	WeatherIssuedAt *time.Time `json:"weather_issued_at"`
	DataCutoffAt    *time.Time `json:"data_cutoff_at"`
	Rows            []Row      `json:"rows"`
}

// Predict issues a forecast request to the inference service. issuedBefore ("" = origin)
// is the newest weather vintage the run may use: the issue time.
func (c *Client) Predict(ctx context.Context, ftype, originTS, weatherSource, modelVersion, issuedBefore string) (*Result, error) {
	body := map[string]any{"type": ftype, "origin_ts": originTS, "weather_source": weatherSource}
	if modelVersion != "" {
		body["model_version"] = modelVersion
	}
	if issuedBefore != "" {
		body["issued_before"] = issuedBefore
	}
	var r Result
	return &r, c.post(ctx, "/predict", body, &r)
}

// FetchLiveWeather pulls the current provider forecast into weather_forecasts.
func (c *Client) FetchLiveWeather(ctx context.Context) error {
	return c.post(ctx, "/weather/fetch", map[string]string{"mode": "live"}, nil)
}

// ErrSkipped is a 409 from inference: nothing to do (e.g. no new data to retrain on).
type ErrSkipped struct{ Msg string }

func (e ErrSkipped) Error() string { return e.Msg }

// StartTraining queues a retrain job; returns the job id.
func (c *Client) StartTraining(ctx context.Context, body map[string]any) (string, error) {
	var r struct {
		JobID string `json:"job_id"`
	}
	return r.JobID, c.post(ctx, "/training/jobs", body, &r)
}

func (c *Client) post(ctx context.Context, path string, body, out any) error {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+path, bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		var e struct {
			Detail string `json:"detail"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&e)
		if e.Detail == "" {
			e.Detail = fmt.Sprintf("inference trả về %d", resp.StatusCode)
		}
		if resp.StatusCode == http.StatusConflict {
			return ErrSkipped{e.Detail}
		}
		return fmt.Errorf("%s", e.Detail)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}
