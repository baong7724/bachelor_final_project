-- 0002_report_views.sql — daytime MAPE views for reports.
-- QĐ67: APE = |pred - actual| / Pđm × 100, daytime mask cos_zenith > 0.
-- ponytail: plain VIEWs, not Timescale continuous aggregates — a continuous
-- aggregate cannot JOIN two hypertables (forecasts + measurements). If the
-- actuals↔forecast join gets slow, denormalize actuals onto `forecasts` at
-- write time and make THAT single hypertable a continuous aggregate.
-- Pđm injected at deploy via :pmax (psql var); defaults to 40.
\if :{?pmax}
\else
  \set pmax 40
\endif

CREATE OR REPLACE VIEW daily_mape AS
SELECT
  time_bucket('1 day', f.valid_ts)                         AS day,
  r.forecast_type                                          AS forecast_type,
  count(*)                                                 AS n,
  avg( abs(f.p_pred_mw - m.p_thuc_phat_mw) / :pmax * 100 ) AS mape
FROM forecasts f
JOIN forecast_runs r ON r.id = f.run_id
JOIN measurements  m ON m.ts = f.valid_ts AND m.is_observed
WHERE m.p_thuc_phat_mw > 0            -- daytime mask (mirror train_evaluate)
GROUP BY day, r.forecast_type;

CREATE OR REPLACE VIEW monthly_mape AS
SELECT
  time_bucket('1 month', day) AS month,
  forecast_type,
  sum(n)                      AS n,
  avg(mape)                   AS mape
FROM daily_mape
GROUP BY month, forecast_type;
