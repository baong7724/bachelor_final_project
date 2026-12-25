"use client";
import { useMemo } from "react";
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { apiGet, apiPost, apiSend, apiUpload } from "./api";
import { toISODate } from "./datetime";

// ── Shared types (mirror gateway JSON shapes) ───────────────────────────────
export type Site = {
  name: string;
  pmax_mw: number;
  resolution_min: number;
  timezone: string;
  mape_threshold_intraday: number;
  mape_threshold_ahead: number;
};

export const FALLBACK_SITE: Site = {
  name: "Nền tảng dự báo điện mặt trời",
  pmax_mw: 40,
  resolution_min: 30,
  timezone: "Asia/Ho_Chi_Minh",
  mape_threshold_intraday: 11.5,
  mape_threshold_ahead: 15.0,
};

export type Bounds = { from?: string; to?: string; count?: number };
export type Measurement = {
  ts: string;
  p_thuc_phat_mw: number | null;
  ghi: number | null;
  air_temp?: number | null;
  cloud_opacity?: number | null;
  curtailed?: boolean;
  is_observed: boolean;
};
export type Purpose = "official" | "shadow" | "analysis";
export type ForecastRun = {
  id: string;
  forecast_type: string;
  origin_ts: string;
  model_version: string;
  weather_source: string;
  status: "running" | "succeeded" | "failed";
  error?: string | null;
  trigger: string;
  horizon_steps?: number | null;
  weather_issued_at?: string | null;
  data_cutoff_at?: string | null;
  created_at: string;
  finished_at?: string | null;
  purpose: Purpose;
  slot_ts?: string | null;
  fallback_reason?: string | null;
  n_actual: number;
};
/** One step of a stream: the official forecast, or one model's shadow/analysis forecast. */
export type SeriesPoint = {
  series: string; purpose: Purpose; model_version: string; run_id: string; issued_at: string;
  fallback_reason: string | null; valid_ts: string; p_pred_mw: number; p10_mw: number | null; p90_mw: number | null;
  p_actual_mw: number | null; cos_zenith: number | null; curtailed: boolean;
};
export type Schedule = {
  id: number;
  kind: "forecast" | "retrain" | "weather";
  forecast_type: string | null;
  every_minutes: number | null;
  at_times: string | null;
  params: Record<string, unknown>;
  enabled: boolean;
  last_run_at: string | null;
  last_status: "succeeded" | "failed" | "skipped" | "unchanged" | null;
  last_message: string | null;
  next_at?: string | null;
};
export type StatusDay = {
  day: string; n_observed: number; completeness_pct: number; energy_mwh: number; peak_mw: number | null;
  peak_ts: string | null; insolation_kwh_m2: number; avg_air_temp: number | null; capacity_factor_pct: number; n_curtailed: number;
};
export type StatusReport = {
  summary: { days: number; energy_mwh: number; insolation_kwh_m2: number; completeness_pct: number; days_missing: number; peak_mw?: number; peak_ts?: string };
  rows: StatusDay[];
};
export type DailyReport = {
  report_date: string; forecast_type: string; revision: number; status: "provisional" | "final" | "incomplete"; completeness: number;
  n_forecast: number; n_points: number; n_curtailed: number; sum_ape: number | null; mape: number | null; threshold: number;
  pass: boolean | null; energy_pred_mwh: number | null; energy_actual_mwh: number | null; model_versions: string[];
  fallback_slots: number; generated_at: string;
  /** Daytime slots with an actual (null on reports closed before coverage was stored). */
  n_expected: number | null; sum_err: number | null; max_ape: number | null; max_ape_ts: string | null;
  detail?: {
    rows: { valid_ts: string; issued_at: string; run_id: string; model_version: string; p_pred_mw: number; p_actual_mw: number | null; ape_pct?: number; curtailed: boolean }[];
    runs: { id: string; origin_ts: string; slot_ts: string | null; model_version: string; weather_source: string; weather_issued_at: string | null; data_cutoff_at: string | null; fallback_reason: string | null }[];
  } | null;
};
export type PeriodRow = {
  period: string; forecast_type: string; days: number; n_points: number; mape: number | null; threshold: number;
  days_pass: number; days_final: number; fallback_slots: number; energy_pred_mwh: number | null; energy_actual_mwh: number | null;
  days_incomplete: number; n_curtailed: number; n_expected: number | null; bias_mw: number | null; max_ape: number | null;
};
export type LeaderRow = { model_version: string; purpose: Purpose; stage: string | null; days: number; n_points: number; mape: number | null; first_day: string; last_day: string };
export type Metrics = {
  mape_daytime?: number; mae_mw?: number; rmse_mw?: number; ci90_mape?: [number, number]; n_points?: number;
  n_days?: number; n_train?: number; threshold?: number; fit_seconds?: number; protocol?: string; note?: string;
  better_than_champion?: boolean; champion_same_holdout?: { mape_daytime: number } | null;
  candidate_same_holdout?: { mape_daytime: number } | null;
  /** The champion had learned (some of) the holdout days: its score there is optimistic. */
  champion_saw_holdout?: boolean | null;
};
export type Stage = "experiment" | "candidate" | "shadow" | "champion" | "retired" | "rejected";
export type ModelVersion = {
  version: string;
  algo?: string;
  forecast_type?: string;
  horizon_steps?: number;
  stage?: Stage;
  metrics?: Metrics | null;
  threshold_pass?: boolean | null;
  dataset_version?: string | null;
  dataset_name?: string | null;
  dataset_spec?: DatasetSpec | null;
  weather_mode?: string | null;
  train_from?: string | null; train_to?: string | null;
  holdout_from?: string | null; holdout_to?: string | null;
  parent_version?: string | null;
  lookback_steps?: number | null;
  issue_gap_minutes?: number | null;
  promoted_at?: string | null;
  shadow_since?: string | null;
  retired_at?: string | null;
  reject_reason?: string | null;
  code_commit?: string | null;
  notes?: string | null;
  created_at?: string;
};
/** Local days, inclusive. */
export type DayRange = { from: string; to: string };
export type DatasetSpec = DayRange & { exclude: DayRange[] };
export type DatasetStats = {
  days_in_range: number; days_excluded: number; days_with_data: number; days_missing: number; rows: number;
  coverage_pct: number; curtailed: number; energy_mwh: number;
};
/** A frozen training data version (migration 0010): a range of days minus excluded days. */
export type DatasetVersion = {
  version: string; name: string; description?: string | null; spec: DatasetSpec; stats: DatasetStats;
  created_by: string; row_count: number; dvc_hash: string; created_at: string;
  models: { version: string; forecast_type: string; stage: Stage }[];
};
export type TrainingJob = {
  id: string; forecast_type: string; status: "queued" | "running" | "succeeded" | "failed";
  params: Record<string, unknown>; error?: string | null; model_version?: string | null; progress?: string | null;
  result?: {
    version: string; mape_daytime: number; champion_mape_daytime: number | null; threshold_pass: boolean; better_than_champion: boolean;
    promoted: boolean; dataset_version?: string; champion_saw_holdout?: boolean | null; stage?: Stage; reject_reason?: string | null;
  } | null;
  created_at: string; started_at?: string | null; finished_at?: string | null;
};
export type WeatherCoverage = { provider: string; n: number; valid_from: string; valid_to: string; latest_issue: string };
export type SourceClient = {
  id: string; name: string; created_at: string; revoked_at: string | null; last_seen_at: string | null; last_ts: string | null;
  pushes_today: number; rejected_today: number; median_gap_s: number | null;
};
export type SourcesStatus = { now: string; clients: SourceClient[]; expected_today: number; received_today: number; missing_today: number };
export type FeederState = {
  configured: boolean; client: string; paused: boolean; mode: "realtime" | "batch"; pushes: number;
  last_error: string; last_ts?: string; last_push_at?: string; start: string; library_rows: number; weather: string;
  library: string; plant_rows: number; plant_from?: string; plant_to?: string; sent: Record<string, number>; resending?: string;
  pmax_mw: number; manual: Record<string, string>; // period (RFC3339) → when the operator sent it by form
};
export type FeederReceipt = { rows_ok: number; rows_rejected: number; job_id?: string; report: { index: number; field: string; reason: string }[] | null };

/** What the user receives; the model behind it is the system's business. */
export const PRODUCTS = [
  { v: "D", label: "Trong ngày", hint: "4 giờ tới, cập nhật mỗi 30 phút" },
  { v: "D1", label: "Ngày tới", hint: "cả ngày mai, phát hành 07:30 và 14:30" },
  { v: "D2", label: "Ngày kia", hint: "cả ngày kia, phát hành 07:30 và 14:30" },
] as const;
export const productLabel = (v: string) => PRODUCTS.find((p) => p.v === v)?.label ?? v;
/** A product's timing as a sentence ("Cả ngày mai, phát hành 07:30 và 14:30"). */
export const productHint = (v: string) => { const h = PRODUCTS.find((p) => p.v === v)?.hint ?? ""; return h.charAt(0).toUpperCase() + h.slice(1); };
/** Weather providers as their owners write them. */
export const providerLabel = (p: string) => ({ openmeteo: "Open-Meteo", solcast: "Solcast", solcast_replay: "Solcast" } as Record<string, string>)[p.replace(/^forecast:/, "")] ?? p;
export const FORECAST_TYPES: { v: string; label: string }[] = PRODUCTS.map((p) => ({ v: p.v, label: `${p.label} (${p.v})` }));

const STALE = 60_000;

// ── Queries ─────────────────────────────────────────────────────────────────
export function useSite() {
  const q = useQuery({
    queryKey: ["site"],
    queryFn: () => apiGet<Partial<Site>>("/api/v1/site"),
    staleTime: Infinity,
    retry: false,
  });
  return { ...FALLBACK_SITE, ...(q.data ?? {}) } as Site;
}

export const thresholdOf = (s: Site, type: string) => (type === "D" ? s.mape_threshold_intraday : s.mape_threshold_ahead);

const boundsQuery = { queryKey: ["bounds"], queryFn: () => apiGet<Bounds>("/api/v1/measurements/bounds"), retry: false } as const;

export function useBounds() {
  return useQuery({ ...boundsQuery, staleTime: STALE });
}

/** Last day (VN, yyyy-MM-dd) with plant data. */
export function useDataEnd() {
  const to = useBounds().data?.to;
  return to ? toISODate(to) : undefined;
}

/** Gateway reachability: polls the same request as useBounds (one cache entry), which keeps the data range fresh too. */
export function useHealth() {
  const q = useQuery({ ...boundsQuery, refetchInterval: 30_000 });
  return { online: q.isPending ? null : !q.isError, checkedAt: q.dataUpdatedAt || q.errorUpdatedAt };
}

export function useMeasurements(from: string, to: string, enabled: boolean, refetchInterval?: number) {
  return useQuery({
    queryKey: ["measurements", from, to],
    queryFn: () => apiGet<{ rows: Measurement[] }>(`/api/v1/measurements?from=${from}&to=${to}T23:59:59`),
    enabled,
    // Polled pages share this entry: a page opened within 15 s reuses it instead of fetching again.
    staleTime: refetchInterval ? 15_000 : STALE,
    refetchInterval,
    placeholderData: keepPreviousData,
  });
}

/** Every stream covering one day of a product; the D1/D2 deadline rule is applied server-side
 *  unless `live` asks for the newest issue. */
export function useSeries(type: string, date: string, purpose?: Purpose, refetchInterval?: number, live = false) {
  return useQuery({
    queryKey: ["series", type, date, purpose ?? "", live],
    queryFn: () => apiGet<{ rows: SeriesPoint[]; cutoff: string | null }>(`/api/v1/forecasts?type=${type}&target_date=${date}${purpose ? `&purpose=${purpose}` : ""}${live ? "&live=1" : ""}`),
    enabled: !!date,
    staleTime: 30_000,
    refetchInterval,
    // Another day of the same product stays on screen while loading; another product starts empty.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === type ? prev : undefined),
  });
}

export function useBacktest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { type: string; from: string; to: string; model_version: string }) =>
      apiPost<{ requested: number; issued: number; reused: number; failed: number; errors: { slot_ts: string; error: string }[] | null }>("/api/v1/forecasts/backfill", body),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["series"] }); qc.invalidateQueries({ queryKey: ["runs-since"] }); },
  });
}

export function useWeatherCoverage() {
  return useQuery({ queryKey: ["weather-coverage"], queryFn: () => apiGet<{ rows: WeatherCoverage[] }>("/api/v1/weather/coverage"), staleTime: STALE, retry: false });
}

export function useModelVersions() {
  return useQuery({ queryKey: ["model-versions"], queryFn: () => apiGet<{ rows: ModelVersion[] }>("/api/v1/model-versions"), staleTime: STALE, retry: false });
}
export function useDatasetVersions() {
  return useQuery({ queryKey: ["dataset-versions"], queryFn: () => apiGet<{ rows: DatasetVersion[] }>("/api/v1/dataset-versions"), staleTime: STALE, retry: false });
}
export function useCreateDataset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: DatasetSpec & { name: string; description: string }) => apiPost<DatasetVersion>("/api/v1/datasets", body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dataset-versions"] }),
  });
}
export function useDeleteDataset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => apiSend("DELETE", `/api/v1/datasets/${encodeURIComponent(version)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["dataset-versions"] }),
  });
}

export function useTrainingJobs() {
  return useQuery({
    queryKey: ["training-jobs"],
    queryFn: () => apiGet<{ rows: TrainingJob[] }>("/api/v1/training/jobs"),
    refetchInterval: (q) => (q.state.data?.rows.some((j) => j.status === "queued" || j.status === "running") ? 3000 : false),
    staleTime: 0, // scheduled retrains start on the server: check again whenever the list is shown
    retry: false,
  });
}

export function useStartTraining() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      type: string; holdout_days: number; lookback: number; dataset_version?: string; result: "experiment" | "candidate";
      n_estimators: number | null; min_samples_leaf: number | null; max_features: number | null; weight_half_life_days: number | null;
    }) =>
      apiPost<{ job_id: string }>("/api/v1/training/jobs", body),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["training-jobs"] }); qc.invalidateQueries({ queryKey: ["dataset-versions"] }); },
  });
}

/** Mô hình → Tự động: data policy for automatic retrains, retrain triggers, promotion gates. */
export type PipelineSettings = {
  policy: { kind: "expanding" | "sliding"; months: number };
  triggers: { min_new_days: number; mape: { enabled: boolean; window_days: number; min_points: number }; drift: { enabled: boolean; psi: number; days: number } };
  gate: { auto_promote: boolean; margin: number; min_shadow_days: number; max_shadow_days: number; max_shadow_per_type: number; min_day_coverage: number };
};
export function usePipelineSettings() {
  return useQuery({ queryKey: ["pipeline-settings"], queryFn: () => apiGet<{ settings: PipelineSettings; defaults: PipelineSettings }>("/api/v1/pipeline/settings"), staleTime: STALE, retry: false });
}
export function useSavePipelineSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: PipelineSettings) => apiSend<{ settings: PipelineSettings }>("PUT", "/api/v1/pipeline/settings", s),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pipeline-settings"] }); qc.invalidateQueries({ queryKey: ["pipeline-online"] }); },
  });
}
/** A shadow model against the online gate; `behind` = enough days but not better. */
export type OnlineRow = {
  version: string; forecast_type: string; shadow_since: string; days: number; min_days: number; max_days: number; expires_at: string;
  mape: number | null; official_mape: number | null; n_points: number; threshold: number; margin: number;
  verdict: "waiting" | "pass" | "behind" | "expired";
};
export type TriggerState = { official_n: number; official_mape: number | null; threshold: number; drift_psi: Record<string, number> | null };
export function useOnlineGate() {
  return useQuery({ queryKey: ["pipeline-online"], queryFn: () => apiGet<{ rows: OnlineRow[]; triggers: Record<string, TriggerState> }>("/api/v1/pipeline/online"), staleTime: 60_000, retry: false });
}
export type HistoryRow = { action: string; entity: string; at: string; detail: { from?: string | null; to?: string; actor?: string; reason?: string | null; previous?: string | null; forecast_type?: string; bytes?: number | null } };
export function useModelHistory() {
  return useQuery({ queryKey: ["model-history"], queryFn: () => apiGet<{ rows: HistoryRow[] }>("/api/v1/models/history"), staleTime: 30_000, retry: false });
}

export function useUploadModel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ type, file }: { type: string; file: File }) =>
      apiUpload<{ job_id: string }>(`/api/v1/models/upload?type=${type}&filename=${encodeURIComponent(file.name)}`, file),
    onSettled: () => qc.invalidateQueries({ queryKey: ["training-jobs"] }),
  });
}

export function usePromote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (version: string) => apiPost<{ version: string; previous: string | null }>(`/api/v1/models/${version}/promote`, {}),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["model-versions"] }); qc.invalidateQueries({ queryKey: ["model-history"] }); qc.invalidateQueries({ queryKey: ["pipeline-online"] }); qc.invalidateQueries({ queryKey: ["model-storage"] }); },
  });
}

export function useSetStage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, stage }: { version: string; stage: Stage }) => apiPost<{ version: string; from: Stage; to: Stage }>(`/api/v1/models/${version}/stage`, { stage }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["model-versions"] }); qc.invalidateQueries({ queryKey: ["model-history"] }); qc.invalidateQueries({ queryKey: ["pipeline-online"] }); qc.invalidateQueries({ queryKey: ["model-storage"] }); },
  });
}

/** A model's file on the registry volume. `reason` set: the retention rule lets it go. */
export type ModelFile = {
  version: string; forecast_type: string; stage: Stage; present: boolean; bytes: number | null; managed: boolean;
  since: string | null; deleted_at: string | null; reason: string | null;
};
export type ModelStorage = {
  policy: { stale_days: number; keep_retired: number }; disk: { total: number; free: number } | null;
  datasets_bytes: number; rows: ModelFile[];
};
export function useModelStorage() {
  return useQuery({ queryKey: ["model-storage"], queryFn: () => apiGet<ModelStorage>("/api/v1/models/storage"), staleTime: 60_000, retry: false });
}
const NO_FILES = new Map<string, ModelFile>();
/** version → file state; empty until known (or on an older server), so nothing is hidden by mistake. */
export function useModelFiles(): Map<string, ModelFile> {
  const q = useModelStorage();
  return useMemo(() => (q.data ? new Map(q.data.rows.map((r) => [r.version, r])) : NO_FILES), [q.data]);
}
export function useCleanupModels() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (versions: string[]) => apiPost<{ deleted: { version: string; bytes: number | null }[]; skipped: string[]; freed_bytes: number }>("/api/v1/models/storage/cleanup", { versions }),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["model-storage"] }); qc.invalidateQueries({ queryKey: ["model-history"] }); },
  });
}

export function useSchedules() {
  return useQuery({ queryKey: ["schedules"], queryFn: () => apiGet<{ now: string; rows: Schedule[] }>("/api/v1/schedules"), refetchInterval: 60_000 });
}

export function useSaveSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: Schedule) => apiSend<Schedule>("PUT", `/api/v1/schedules/${s.id}`, s),
    onSettled: () => qc.invalidateQueries({ queryKey: ["schedules"] }),
  });
}

export function useDailyReports(from: string, to: string, type = "", refetchInterval?: number) {
  return useQuery({
    queryKey: ["daily-reports", from, to, type],
    queryFn: () => apiGet<{ rows: DailyReport[] }>(`/api/v1/reports/daily?from=${from}&to=${to}${type ? `&type=${type}` : ""}`),
    enabled: !!from && !!to,
    staleTime: 60_000,
    refetchInterval,
    placeholderData: keepPreviousData,
  });
}

export function useReportDetail(date: string | null, type: string) {
  return useQuery({
    queryKey: ["daily-report", date, type],
    queryFn: () => apiGet<{ report: DailyReport; revisions: DailyReport[] }>(`/api/v1/reports/daily/${date}?type=${type}`),
    enabled: !!date,
    staleTime: 60_000,
  });
}

export function usePeriod(granularity: "week" | "month", from: string, to: string, type: string) {
  return useQuery({
    queryKey: ["period", granularity, from, to, type],
    queryFn: () => apiGet<{ rows: PeriodRow[] }>(`/api/v1/reports/period?granularity=${granularity}&from=${from}&to=${to}&type=${type}`),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

export function useLeaderboard(type: string, days: number) {
  return useQuery({
    queryKey: ["leaderboard", type, days],
    queryFn: () => apiGet<{ threshold: number; rows: LeaderRow[] }>(`/api/v1/reports/leaderboard?type=${type}&days=${days}`),
    staleTime: 60_000,
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === type ? prev : undefined),
  });
}

export type IngestJob = {
  id: string; created_at: string; source: string; status: string; rows_ok: number; rows_rejected: number;
  ts_from: string | null; ts_to: string | null; late_days: string[];
};

/** Batches received since the start of `date` (plant-local). */
export function useIngestJobs(date: string) {
  return useQuery({
    queryKey: ["ingest-jobs", date],
    queryFn: () => apiGet<{ rows: IngestJob[] }>(`/api/v1/ingest/jobs?since=${date}`),
    enabled: !!date,
    refetchInterval: 60_000,
    retry: false,
  });
}

/** Runs whose origin is on or after `date` (all products), newest first. */
export function useRunsSince(date: string) {
  return useQuery({
    queryKey: ["runs-since", date],
    // The activity log does not show how many steps have actuals; actuals=0 skips that count on the server.
    queryFn: () => apiGet<{ rows: ForecastRun[] }>(`/api/v1/forecasts/runs?from=${date}&limit=500&actuals=0`),
    enabled: !!date,
    refetchInterval: 60_000,
  });
}

export type CompareStats = {
  n: number; mape: number | null; mae_mw: number | null; bias_mw: number | null; max_err_mw: number | null; pass: boolean | null;
  daily: { day: string; n: number; mape: number; bias_mw: number }[]; hourly: { hour: number; n: number; mape: number; bias_mw: number }[];
  cloud?: { cloud: string; n: number; mape: number; bias_mw: number }[];
};
export type CompareRow = { model_version: string; official: boolean; n_forecast: number; n_curtailed: number; own: CompareStats; common: CompareStats };

/** Each model graded over a range by the reporting rules; `common` = only timestamps every model graded. */
export function useCompare(type: string, from: string, to: string, models: string[], official: boolean, enabled: boolean) {
  return useQuery({
    queryKey: ["compare", type, from, to, models.join(","), official],
    queryFn: () => apiGet<{ threshold: number; n_common: number; rows: CompareRow[] }>(
      `/api/v1/reports/compare?type=${type}&from=${from}&to=${to}&models=${encodeURIComponent(models.join(","))}&official=${official ? 1 : 0}`),
    enabled,
    staleTime: 30_000,
  });
}

export type Target = { type: string; label: string; horizon: string; issue: string; rule: string };
export type TargetReport = {
  targets: Target[]; type: string; threshold: number;
  summary: { n_steps: number; n_with_actual: number; energy_pred_mwh: number; peak_pred_mw: number; peak_ts: string | null; fallback_runs: number;
    accuracy: CompareStats; n_expected: number; coverage: number };
  /** D1/D2: every official issue before the deadline (07:30, 14:30); the last one is reported. */
  issues: { run_id: string; issued_at: string; model_version: string; fallback: boolean;
    rows: { valid_ts: string; p_pred_mw: number; p10_mw: number | null; p90_mw: number | null }[] }[];
  runs: NonNullable<DailyReport["detail"]>["runs"];
  rows: { valid_ts: string; issued_at: string; model_version: string; p_pred_mw: number; p_actual_mw: number | null; ape_pct?: number; curtailed: boolean }[];
};

export function useStatusReport(from: string, to: string) {
  return useQuery({
    queryKey: ["status", from, to],
    queryFn: () => apiGet<StatusReport>(`/api/v1/reports/status?from=${from}&to=${to}`),
    enabled: !!from && !!to,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useTargets() {
  return useQuery({ queryKey: ["targets"], queryFn: () => apiGet<{ targets: Target[] }>("/api/v1/reports/target"), staleTime: Infinity });
}

export function useTargetReport(type: string, date: string) {
  return useQuery({
    queryKey: ["target", type, date],
    queryFn: () => apiGet<TargetReport>(`/api/v1/reports/target?type=${type}&date=${date}`),
    enabled: !!date,
    staleTime: 30_000,
    // Another day of the same product can stay on screen while loading; another product has a different layout.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === type ? prev : undefined),
  });
}

export function useSourcesStatus() {
  return useQuery({ queryKey: ["sources"], queryFn: () => apiGet<SourcesStatus>("/api/v1/sources/status"), refetchInterval: 60_000, retry: false });
}

export function useFeeder() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["feeder"], queryFn: () => apiGet<FeederState>("/api/v1/simulator"), refetchInterval: 30_000, retry: false });
  const control = useMutation({
    mutationFn: (body: { action: "pause" | "resume" | "mode" | "resend"; mode?: string; from?: string; to?: string }) => apiPost<FeederState>("/api/v1/simulator", body),
    onSuccess: (data) => { qc.setQueryData(["feeder"], data); qc.invalidateQueries({ queryKey: ["sources"] }); },
  });
  return { ...q, control };
}

/** The plant's form → feeder → public ingest API. Accepted periods are never auto-sent again. */
export function useFeederSubmit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rows: Record<string, string | number>[]) => apiPost<FeederReceipt>("/api/v1/simulator", { action: "submit", rows }),
    onSuccess: () => ["feeder", "measurements", "sources", "bounds"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })),
  });
}

/** What the automatic system would send for a period (plant output + Open-Meteo weather). */
export const feederDraft = (ts: string) =>
  apiPost<{ row: Record<string, number | string>; source: string }>("/api/v1/simulator", { action: "draft", ts });

export type IngestField = { name: string; unit: string; required: boolean; min: number | null; max: number | null; desc: string };

export function useIngestContract() {
  return useQuery({
    queryKey: ["ingest-contract"],
    queryFn: () => apiGet<{ fields: IngestField[]; pmax_mw: number; resolution_min: number; max_rows: number; endpoint: string }>("/api/v1/ingest/contract"),
    staleTime: Infinity,
  });
}

export function useIngestExcel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      return apiUpload<{ job_id?: string; rows_ok?: number; rows_rejected?: number; dataset_version?: string; late_days?: string[] }>("/api/v1/ingest/excel", fd);
    },
    // New rows can move the data range, today's counts and closed days (re-closed as a new revision).
    onSuccess: () => ["measurements", "bounds", "sources", "ingest-jobs", "daily-reports", "dataset-versions"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })),
  });
}

export function scheduleCadence(s: Pick<Schedule, "at_times" | "every_minutes">) {
  if (s.at_times) {
    const t = s.at_times.split(",");
    return t.length > 4 ? `${t.length} lần/ngày, ${t[0]}–${t[t.length - 1]}` : `lúc ${t.join(", ")}`;
  }
  const m = s.every_minutes ?? 0;
  return m % 1440 === 0 ? `mỗi ${m / 1440} ngày` : m % 60 === 0 ? `mỗi ${m / 60} giờ` : `mỗi ${m} phút`;
}

export function fmtPmax(s: Site): string {
  return s.pmax_mw > 0 ? `${s.pmax_mw} MW` : "—";
}
