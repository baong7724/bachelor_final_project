"use client";
import { toast } from "sonner";
import { usePromote, useSetStage, type ModelVersion, type Stage, type TrainingJob } from "@/lib/queries";
import { nf2, fmtDateTime } from "@/lib/utils";

export const mape = (m?: ModelVersion) => m?.metrics?.mape_daytime;
export const pct = (v?: number | null) => (v != null ? `${nf2.format(v)}%` : "—");
export const day = (v?: string | null) => (v ? fmtDateTime(v).slice(0, 10) : "—");
export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** "job 26c117e1-6210-4a5e-a0ac-dbaa782934f7" → "job 26c117e1": ids stay traceable without filling the line. */
export const shortIds = (s?: string | null) => (s ?? "").replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "$1");
/** Decimal in Vietnamese notation (0,1 not 0.1). */
export const dec = (v: number | null | undefined, digits = 2) => (v == null ? "—" : new Intl.NumberFormat("vi-VN", { maximumFractionDigits: digits }).format(v));

export const STAGE = {
  champion: { tone: "ok", label: "mô hình chính" },
  shadow: { tone: "accent", label: "chạy song song" },
  candidate: { tone: "default", label: "chờ chạy song song" },
  experiment: { tone: "default", label: "thử nghiệm" },
  retired: { tone: "default", label: "lưu trữ" },
  rejected: { tone: "danger", label: "bị loại" },
} as const;
export const JOB = {
  queued: { tone: "default", label: "đang chờ" },
  running: { tone: "accent", label: "đang chạy" },
  succeeded: { tone: "ok", label: "xong" },
  failed: { tone: "danger", label: "lỗi" },
} as const;

export const family = (m?: ModelVersion) => (m?.lookback_steps === 0 ? "chỉ thời tiết" : "lịch sử đo + thời tiết")
  + (m?.issue_gap_minutes ? `, bản tin trước ${Math.round(m.issue_gap_minutes / 60)} giờ` : "");

/** One plain sentence for what a training run decided, and why. */
export function verdict(r: NonNullable<TrainingJob["result"]>) {
  if (r.promoted) return { tone: "ok", text: "Đã thay mô hình đang dùng" } as const;
  if (r.stage === "experiment") return { tone: "default", text: "Lưu làm thử nghiệm: chưa phát hành, bạn quyết định có cho chạy song song không" } as const;
  if (r.stage === "shadow") return { tone: "accent", text: "Qua cổng offline, đang chạy song song để cổng trực tuyến đánh giá" } as const;
  if (r.stage === "candidate") return { tone: "accent", text: "Qua cổng offline, chờ chỗ chạy song song" } as const;
  if (r.stage === "rejected") return { tone: "danger", text: `Bị loại: ${r.reject_reason ?? "không qua cổng offline"}` } as const;
  if (!r.threshold_pass) return { tone: "danger", text: "Không dùng: sai số vượt ngưỡng QĐ67" } as const;
  if (r.better_than_champion) return { tone: "accent", text: r.champion_mape_daytime == null ? "Đạt ngưỡng, chưa có kết quả đối chiếu" : "Tốt hơn mô hình chính lúc đánh giá" } as const;
  return { tone: "default", text: "Giữ mô hình cũ: không tốt hơn" } as const;
}

/** Confirm, promote, and report: shared by the overview callout and the versions table. */
export function usePromoteAction() {
  const promote = usePromote();
  async function run(r: Pick<ModelVersion, "version" | "forecast_type">) {
    if (!window.confirm(`Dùng ${r.version} làm mô hình chính cho ${r.forecast_type}? Mô hình hiện tại được lưu trữ và có thể khôi phục.`)) return;
    try {
      const j = await promote.mutateAsync(r.version);
      toast.success(`${j.version} là mô hình chính mới${j.previous ? ` (thay ${j.previous})` : ""}`);
    } catch (e) { toast.error(errMsg(e)); }
  }
  return { run, pendingVersion: promote.isPending ? promote.variables : undefined };
}

const STAGE_DONE: Partial<Record<Stage, string>> = {
  shadow: "đang chạy song song từ mốc phát hành tiếp theo", candidate: "đã ngừng chạy song song", retired: "đã lưu trữ",
};

/** Move a model through its lifecycle without touching the champion. */
export function useStageAction() {
  const set = useSetStage();
  async function run(version: string, stage: Stage) {
    try {
      await set.mutateAsync({ version, stage });
      toast.success(`${version} ${STAGE_DONE[stage] ?? stage}`);
    } catch (e) { toast.error(errMsg(e)); }
  }
  return { run, pendingVersion: set.isPending ? set.variables?.version : undefined };
}
