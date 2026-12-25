"use client";
import { useState } from "react";
import Link from "next/link";
import {
  scheduleCadence, useOnlineGate, useModelHistory, usePipelineSettings, useModelFiles,
  type useBounds, type useModelVersions, type useSchedules, type useTrainingJobs, type Site, type ModelVersion, type OnlineRow, type HistoryRow,
} from "@/lib/queries";
import { Card, CardBody, CardHeader, Badge, Alert, Button, Skeleton, Field, Select } from "@/lib/ui";
import { fmtDateTime, fmtBytes } from "@/lib/utils";
import { fmtDate } from "@/lib/datetime";
import { mape, pct, day, family, verdict, dec, shortIds, JOB, STAGE, usePromoteAction, useStageAction } from "./shared";

const ACTOR: Record<string, string> = { ui: "người dùng", "online-gate": "cổng trực tuyến", "offline-gate": "cổng offline", auto: "tự động", system: "hệ thống" };

/** The model's road to serving: each column is a stage, left to right (DESIGN_PLAN §3.5). */
export function Overview({ type, site, models, jobs, schedules, bounds }: {
  type: string; site: Site; models: ReturnType<typeof useModelVersions>; jobs: ReturnType<typeof useTrainingJobs>;
  schedules: ReturnType<typeof useSchedules>; bounds: ReturnType<typeof useBounds>;
}) {
  const online = useOnlineGate();
  const settings = usePipelineSettings().data?.settings;
  const versions = (models.data?.rows ?? []).filter((m) => m.forecast_type === type);
  const by = (stage: string) => versions.filter((m) => m.stage === stage);
  const champion = by("champion")[0];
  const gate = new Map((online.data?.rows ?? []).map((r) => [r.version, r]));
  const job = (jobs.data?.rows ?? []).find((j) => j.forecast_type === type);
  const weekly = (schedules.data?.rows ?? []).find((s) => s.kind === "retrain" && s.forecast_type === type);
  const trig = online.data?.triggers?.[type];
  const threshold = type === "D" ? site.mape_threshold_intraday : site.mape_threshold_ahead;
  const href = (tab: string) => `/mo-hinh?tab=${tab}&type=${type}`;
  const issues = [{ q: models, label: "phiên bản mô hình" }, { q: jobs, label: "lượt huấn luyện" }, { q: online, label: "cổng trực tuyến" }].filter(({ q }) => q.isError);
  const worstPsi = trig?.drift_psi ? Object.entries(trig.drift_psi).sort((a, b) => b[1] - a[1])[0] : undefined;

  return <div className="space-y-5">
    {issues.length > 0 && <Alert>Không tải được {issues.map(({ label }) => label).join(", ")}. <Button size="sm" variant="outline" onClick={() => issues.forEach(({ q }) => void q.refetch())}>Thử lại</Button></Alert>}
    <Card>
      <CardHeader title="Đường đi của một mô hình" desc={`Mô hình mới chỉ phục vụ sau khi chạy song song đủ ${settings?.gate.min_shadow_days ?? "…"} ngày và tốt hơn bản chính thức trên cùng các mốc. Ngưỡng QĐ67 của kỳ này: ${threshold}%.`} />
      {models.isPending ? <CardBody><Skeleton className="h-56" /></CardBody> : <ol className="grid gap-px bg-border md:grid-cols-2 xl:grid-cols-4">
        <Column n={1} title="Thử nghiệm" hint="Huấn luyện tay; chưa phát hành." models={by("experiment")} empty="Chưa có. Huấn luyện tay sẽ vào đây." action="shadow" />
        <Column n={2} title="Chờ chạy song song" hint="Đã qua cổng offline, chờ chỗ trống." models={by("candidate")} empty="Không có mô hình nào đang chờ." action="shadow" />
        <li className="min-w-0 bg-surface p-4">
          <StageHead n={3} title="Chạy song song" hint={`Cổng trực tuyến: tối thiểu ${settings?.gate.min_shadow_days ?? "…"} ngày, tối đa ${settings?.gate.max_shadow_days ?? "…"} ngày.`} count={by("shadow").length} />
          <ul className="mt-3 space-y-3">
            {by("shadow").length === 0 ? <li className="text-xs text-fg-subtle">Không có mô hình chạy song song.</li>
              : by("shadow").map((m) => <ShadowCard key={m.version} m={m} g={gate.get(m.version)} />)}
          </ul>
        </li>
        <li className="min-w-0 bg-surface p-4">
          <StageHead n={4} title="Mô hình chính" hint="Phát hành dự báo chính thức." />
          {champion ? <div className="mt-3 space-y-1.5 rounded-lg border-l-4 border-l-brand bg-surface-2 p-3 text-sm">
            <p className="break-all font-mono text-xs font-semibold">{champion.version}</p>
            <p className="text-xs text-fg-muted">{family(champion)} · dữ liệu {champion.dataset_name ?? `đến ${day(champion.train_to)}`}</p>
            <p className="text-xs">Kiểm tra offline <strong className="tabular-nums">{pct(mape(champion))}</strong>{champion.promoted_at && <> · dùng từ {fmtDateTime(champion.promoted_at).slice(0, 10)}</>}</p>
            {trig?.official_mape != null && <p className="text-xs">7 ngày chính thức <strong className="tabular-nums">{pct(trig.official_mape)}</strong> trên {trig.official_n} mốc</p>}
          </div> : <p className="mt-3 text-xs text-fg-muted">Chưa có mô hình chính.</p>}
          <ChampionPicker key={champion?.version ?? ""} versions={versions} />
        </li>
      </ol>}
      {by("rejected").length > 0 && <details className="border-t border-border px-5 py-3 text-xs">
        <summary className="cursor-pointer text-fg-muted">{by("rejected").length} mô hình bị loại</summary>
        <ul className="mt-2 space-y-1">{by("rejected").slice(0, 8).map((m) => <li key={m.version}><span className="font-mono">{m.version}</span>: {m.reject_reason ?? "không rõ lý do"}</li>)}</ul>
      </details>}
    </Card>

    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Khi nào hệ thống tự huấn luyện lại" desc="Mỗi lần kích hoạt tạo một ứng viên trên dữ liệu theo chính sách; không bao giờ đổi mô hình chính ngay." />
        <CardBody className="space-y-2 text-sm">
          <Trigger on={!!weekly?.enabled} label="Định kỳ" value={weekly ? `${scheduleCadence(weekly)}${weekly.next_at ? `, lần tới ${fmtDateTime(weekly.next_at).slice(0, 16)}` : ""}` : "chưa có lịch"}
            note={shortIds(weekly?.last_message) || undefined} />
          <Trigger on={!!settings?.triggers.mape.enabled} label="Sai số chính thức vượt ngưỡng"
            value={trig?.official_mape != null ? `${settings?.triggers.mape.window_days ?? 7} ngày gần nhất ${pct(trig.official_mape)} / ngưỡng ${dec(trig.threshold)}%` : "chưa có báo cáo đã chốt"}
            alarm={trig?.official_mape != null && trig.official_mape > trig.threshold} />
          <Trigger on={!!settings?.triggers.drift.enabled} label="Thời tiết khác dữ liệu đã học"
            value={worstPsi ? `PSI lớn nhất ${worstPsi[0]} = ${dec(worstPsi[1])} / ngưỡng ${dec(settings?.triggers.drift.psi)}` : "mô hình chính chưa có phiên bản dữ liệu đóng băng"}
            alarm={!!worstPsi && worstPsi[1] > (settings?.triggers.drift.psi ?? 1)} />
          <p className="text-xs text-fg-muted">Dữ liệu: {settings?.policy.kind === "sliding" ? `${settings.policy.months} tháng gần nhất` : "toàn bộ số liệu"}; cần ít nhất {settings?.triggers.min_new_days ?? "…"} ngày số liệu mới. Mốc mới nhất: {bounds.data?.to ? fmtDateTime(bounds.data.to).slice(0, 16) : "—"}.</p>
          <Link href={href("tu-dong")} className="inline-block font-medium underline">Chỉnh tự động hoá</Link>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Lượt huấn luyện gần nhất" />
        <CardBody className="space-y-2 text-sm">
          {jobs.isPending ? <Skeleton className="h-12" /> : !job ? <p>Chưa có lượt huấn luyện cho kỳ này.</p> : <>
            <p><Badge tone={JOB[job.status].tone}>{JOB[job.status].label}</Badge> <span className="text-fg-muted">{fmtDateTime(job.created_at).slice(0, 16)}</span>
              {job.status === "running" && job.progress && <span className="ml-2 text-xs text-fg-muted">{job.progress}</span>}</p>
            {job.result && <p><strong>{verdict(job.result).text}.</strong> Sai số kiểm tra {pct(job.result.mape_daytime)}{job.result.champion_mape_daytime != null && <>, mô hình chính trên cùng mốc {pct(job.result.champion_mape_daytime)}</>}.</p>}
            {job.error && <p className="break-words text-danger">{job.error}</p>}
          </>}
          <Link href={href("huan-luyen")} className="inline-block font-medium underline">Huấn luyện / xem tất cả</Link>
        </CardBody>
      </Card>
    </div>
    <History type={type} />
  </div>;
}

function StageHead({ n, title, hint, count }: { n: number; title: string; hint: string; count?: number }) {
  return <div>
    <p className="flex items-center gap-2 text-sm font-semibold"><span className="flex size-5 items-center justify-center rounded-full bg-brand-weak text-[11px] text-brand-strong">{n}</span>{title}
      {count != null && count > 0 && <span className="text-xs font-normal text-fg-muted">({count})</span>}</p>
    <p className="mt-1 text-xs text-fg-muted">{hint}</p>
  </div>;
}

function Column({ n, title, hint, models, empty, action }: { n: number; title: string; hint: string; models: ModelVersion[]; empty: string; action: "shadow" }) {
  const stage = useStageAction();
  const [all, setAll] = useState(false);
  const shown = all ? models : models.slice(0, 3);
  return <li className="min-w-0 bg-surface p-4">
    <StageHead n={n} title={title} hint={hint} count={models.length} />
    <ul className="mt-3 space-y-2">
      {models.length === 0 ? <li className="text-xs text-fg-subtle">{empty}</li> : shown.map((m) => <li key={m.version} className="rounded-lg border border-border p-2.5 text-xs">
        <p className="break-all font-mono font-medium">{m.version}</p>
        <p className="mt-0.5 text-fg-muted">kiểm tra {pct(mape(m))}{m.metrics?.champion_same_holdout && <> · chính {pct(m.metrics.champion_same_holdout.mape_daytime)}</>}{m.dataset_name && <> · {m.dataset_name}</>}</p>
        <Button className="mt-1.5" size="sm" variant="ghost" disabled={!!stage.pendingVersion} loading={stage.pendingVersion === m.version} onClick={() => stage.run(m.version, action)}>Cho chạy song song</Button>
      </li>)}
      {models.length > 3 && <li><button type="button" className="text-xs underline" onClick={() => setAll(!all)}>{all ? "Thu gọn" : `Xem thêm ${models.length - 3}`}</button></li>}
    </ul>
  </li>;
}

const VERDICT: Record<OnlineRow["verdict"], { tone: "default" | "ok" | "danger" | "accent"; text: string }> = {
  waiting: { tone: "default", text: "đang thu thập" },
  pass: { tone: "ok", text: "đạt, sẽ thành mô hình chính" },
  behind: { tone: "accent", text: "chưa tốt hơn bản chính thức" },
  expired: { tone: "danger", text: "hết hạn, sẽ bị loại" },
};

function ShadowCard({ m, g }: { m: ModelVersion; g?: OnlineRow }) {
  const stage = useStageAction();
  const promote = usePromoteAction();
  const progress = g ? Math.min(100, (g.days / Math.max(1, g.min_days)) * 100) : 0;
  return <li className="rounded-lg border border-border p-2.5 text-xs">
    <p className="break-all font-mono font-medium">{m.version}</p>
    {g ? <>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={g.days} aria-valuemax={g.min_days} aria-label="Số ngày đã đánh giá">
        <div className="h-full bg-brand" style={{ width: `${progress}%` }} />
      </div>
      <p className="mt-1 tabular-nums text-fg-muted">{g.days}/{g.min_days} ngày · hạn {fmtDate(g.expires_at)}</p>
      <p className="mt-1 tabular-nums">Song song <strong>{pct(g.mape)}</strong> · chính thức {pct(g.official_mape)} <span className="text-fg-muted">(cần thấp hơn ít nhất {dec(g.margin)} điểm)</span></p>
      <Badge className="mt-1" tone={VERDICT[g.verdict].tone}>{VERDICT[g.verdict].text}</Badge>
    </> : <p className="mt-1 text-fg-muted">Từ {m.shadow_since ? fmtDateTime(m.shadow_since).slice(0, 10) : "—"}</p>}
    <div className="mt-1.5 flex flex-wrap gap-1">
      <Button size="sm" variant="ghost" disabled={!!stage.pendingVersion} loading={stage.pendingVersion === m.version} onClick={() => stage.run(m.version, "candidate")}>Ngừng</Button>
      <Button size="sm" variant="ghost" disabled={!!promote.pendingVersion} loading={promote.pendingVersion === m.version} onClick={() => promote.run(m)}>Dùng ngay</Button>
    </div>
  </li>;
}

function Trigger({ on, label, value, note, alarm }: { on: boolean; label: string; value: string; note?: string; alarm?: boolean }) {
  return <div className="flex gap-3">
    <Badge tone={!on ? "default" : alarm ? "danger" : "ok"} className="h-fit shrink-0">{on ? (alarm ? "kích hoạt" : "bật") : "tắt"}</Badge>
    <div className="min-w-0"><p className="font-medium">{label}</p><p className="text-xs tabular-nums text-fg-muted">{value}</p>{note && <p className="break-words text-xs text-fg-subtle">{note}</p>}</div>
  </div>;
}

/** Pick the model that serves official forecasts from the next slot on; the current one is retired and can be restored. */
function ChampionPicker({ versions }: { versions: ModelVersion[] }) {
  const promote = usePromoteAction();
  const files = useModelFiles();
  const options = versions.filter((m) => m.stage !== "champion" && m.stage !== "rejected" && files.get(m.version)?.present !== false);
  const [pick, setPick] = useState("");
  const chosen = options.find((m) => m.version === pick);
  if (!options.length) return null;
  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3">
      <Field label="Chọn tay (bỏ qua cổng trực tuyến)">
        <Select className="w-full min-w-0" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Chọn phiên bản</option>
          {options.map((m) => <option key={m.version} value={m.version}>{m.stage === "retired" ? "Khôi phục " : ""}{m.version} ({STAGE[m.stage as keyof typeof STAGE]?.label ?? m.stage}, {pct(mape(m))})</option>)}
        </Select>
      </Field>
      <Button size="sm" variant="outline" disabled={!chosen || !!promote.pendingVersion} loading={!!chosen && promote.pendingVersion === chosen.version}
        onClick={() => chosen && promote.run(chosen)}>Đặt làm mô hình chính</Button>
    </div>
  );
}

function describe(r: HistoryRow): string {
  const d = r.detail;
  const who = ACTOR[d.actor ?? ""] ?? d.actor ?? "";
  if (r.action === "model.promote") return `${r.entity} thành mô hình chính${d.previous ? `, thay ${d.previous}` : ""} (${who})`;
  if (r.action === "model.stage") return `${r.entity}: ${d.from ? `${STAGE[d.from as keyof typeof STAGE]?.label ?? d.from} → ` : ""}${STAGE[d.to as keyof typeof STAGE]?.label ?? d.to} (${who})${d.reason ? `: ${d.reason}` : ""}`;
  if (r.action === "dataset.delete") return `Xoá phiên bản dữ liệu ${r.entity}`;
  if (r.action === "model.file.delete") return `Dọn file ${r.entity}${d.bytes ? ` (${fmtBytes(d.bytes)})` : ""}, giữ hồ sơ (${who})`;
  if (r.action === "pipeline.settings") return "Đổi cài đặt tự động hoá";
  return `${r.action} ${r.entity}`;
}

function History({ type }: { type: string }) {
  const q = useModelHistory();
  const rows = (q.data?.rows ?? []).filter((r) => !r.detail?.forecast_type || r.detail.forecast_type === type).slice(0, 12);
  return <Card>
    <CardHeader title="Lịch sử thay đổi" desc="Mọi lần chuyển trạng thái mô hình, ai hoặc cổng nào quyết định, và lý do." />
    <CardBody>
      {q.isPending ? <Skeleton className="h-24" /> : q.isError ? <Alert>Không tải được lịch sử.</Alert> : rows.length === 0 ? <p className="text-sm text-fg-muted">Chưa có thay đổi.</p>
        : <ol className="space-y-1.5 text-sm">{rows.map((r, i) => <li key={i} className="flex gap-3">
          <span className="w-32 shrink-0 text-xs tabular-nums text-fg-muted">{fmtDateTime(r.at).slice(0, 16)}</span>
          <span className="min-w-0 break-words">{describe(r)}</span>
        </li>)}</ol>}
    </CardBody>
  </Card>;
}
