"use client";
import { useState } from "react";
import Link from "next/link";
import { Database, Cpu, ClipboardCheck, Radio } from "lucide-react";
import { scheduleCadence, type useBounds, type useModelVersions, type useSchedules, type useTrainingJobs, type Site, type ModelVersion } from "@/lib/queries";
import { Card, CardBody, CardHeader, Badge, Alert, Button, Skeleton, Field, Select } from "@/lib/ui";
import { fmtDateTime } from "@/lib/utils";
import { mape, pct, day, family, verdict, JOB, STAGE, usePromoteAction } from "./shared";

/** Pick the model that serves official forecasts from the next slot on; the current one is retired and can be restored. */
function ChampionPicker({ versions }: { versions: ModelVersion[] }) {
  const promote = usePromoteAction();
  const options = versions.filter((m) => m.stage !== "champion" && m.stage !== "rejected");
  const [pick, setPick] = useState("");
  const chosen = options.find((m) => m.version === pick);
  if (!options.length) return null;
  return (
    <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
      <Field label="Chọn mô hình chính khác">
        <Select className="min-w-0 max-w-80" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Chọn phiên bản</option>
          {options.map((m) => <option key={m.version} value={m.version}>{m.version}, {STAGE[m.stage as keyof typeof STAGE]?.label ?? m.stage}, kiểm tra {pct(mape(m))}</option>)}
        </Select>
      </Field>
      <Button variant="outline" disabled={!chosen || !!promote.pendingVersion} loading={!!chosen && promote.pendingVersion === chosen.version}
        onClick={() => chosen && promote.run(chosen)}>Đặt làm mô hình chính</Button>
      <p className="w-full text-xs text-fg-subtle">Có hiệu lực từ mốc phát hành tiếp theo. So sai số các phiên bản trước khi chọn ở trang So sánh dự báo.</p>
    </div>
  );
}

export function Overview({ type, site, models, jobs, schedules, bounds }: {
  type: string; site: Site; models: ReturnType<typeof useModelVersions>; jobs: ReturnType<typeof useTrainingJobs>;
  schedules: ReturnType<typeof useSchedules>; bounds: ReturnType<typeof useBounds>;
}) {
  const versions = (models.data?.rows ?? []).filter((m) => m.forecast_type === type);
  const champion = versions.find((m) => m.stage === "champion");
  const job = (jobs.data?.rows ?? []).find((j) => j.forecast_type === type);
  const trainingSchedules = (schedules.data?.rows ?? []).filter((s) => s.kind === "retrain" && s.forecast_type === type);
  const threshold = type === "D" ? site.mape_threshold_intraday : site.mape_threshold_ahead;
  const href = (tab: string) => `/mo-hinh?tab=${tab}&type=${type}`;
  const result = job?.result;
  const reviewed = versions.find((m) => m.version === result?.version);
  const assessment = result ? verdict(result) : undefined;
  const issues = [
    { query: models, label: "phiên bản mô hình" }, { query: schedules, label: "lịch tự động" },
    { query: jobs, label: "lượt huấn luyện" }, { query: bounds, label: "mốc dữ liệu" },
  ].filter(({ query }) => query.isError);
  const steps = [
    { Icon: Database, name: "Dữ liệu", desc: "Công suất đo và thông tin thời tiết", href: "/du-lieu" },
    { Icon: Cpu, name: "Huấn luyện lại", desc: "Tạo ứng viên khi có đủ dữ liệu mới", href: href("huan-luyen") },
    { Icon: ClipboardCheck, name: "Đánh giá", desc: "So sai số trên các mốc kiểm tra chung", href: href("phien-ban") },
    { Icon: Radio, name: "Theo dõi", desc: "Đối chiếu dự báo với công suất thực tế", href: "/bao-cao" },
  ];
  return <div className="space-y-5">
    {issues.length > 0 && <Alert>Không tải được {issues.map(({ label }) => label).join(", ")}. <Button size="sm" variant="outline" onClick={() => issues.forEach(({ query }) => void query.refetch())}>Thử lại</Button></Alert>}
    <Card>
      <CardHeader title="Chu trình cập nhật mô hình" desc="Lịch tự động kiểm tra dữ liệu mới; huấn luyện xong không đồng nghĩa với việc đã đổi mô hình chính." />
      <ol className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4">
        {steps.map(({ Icon, name, desc, href }, i) => <li key={name} className="min-w-0 border-border sm:border-b xl:border-b-0 xl:border-r xl:last:border-r-0">
          <Link href={href} className="flex h-full gap-3 px-5 py-4 hover:bg-surface-2">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-weak text-brand-strong"><Icon aria-hidden="true" className="size-4" /></span>
            <div><p className="text-sm font-semibold">{i + 1}. {name}</p><p className="mt-1 text-xs text-fg-muted">{desc}</p></div>
          </Link>
        </li>)}
      </ol>
    </Card>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="border-l-4 border-l-brand">
        <CardHeader title="Mô hình chính" desc="Phiên bản được chọn để phát hành dự báo chính thức." />
        <CardBody className="space-y-3">
          {models.isPending ? <Skeleton className="h-24" /> : models.isError ? null : champion ? <>
            <p className="break-all font-mono text-lg font-semibold">{champion.version}</p>
            <p className="text-sm text-fg-muted">Đầu vào: {family(champion)}. Dữ liệu huấn luyện đến {day(champion.train_to)}.</p>
            <p className="text-sm">MAPE ban ngày trên tập kiểm tra: <strong className="tabular-nums">{mape(champion) == null ? "chưa có" : pct(mape(champion))}</strong>{champion.threshold_pass != null ? <> <Badge tone={champion.threshold_pass ? "ok" : "danger"}>{champion.threshold_pass ? "Đạt ngưỡng" : "Vượt ngưỡng"}</Badge></> : null}</p>
          </> : <p className="text-sm text-fg-muted">Chưa có mô hình chính cho kỳ này.</p>}
          {!models.isPending && <ChampionPicker key={champion?.version ?? ""} versions={versions} />}
          <Link href={href("phien-ban")} className="inline-block text-sm font-medium underline">Xem các phiên bản</Link>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Huấn luyện định kỳ" desc="Lịch kiểm tra, điều kiện dữ liệu và kết quả gần nhất." />
        <CardBody className="space-y-3 text-sm">
          <p className="text-fg-muted">Mốc mới nhất trong kho dữ liệu: {bounds.isPending ? "đang tải" : bounds.isError ? "không tải được" : bounds.data?.to ? fmtDateTime(bounds.data.to) : "chưa có"}</p>
          {schedules.isPending ? <Skeleton className="h-16" /> : schedules.isError ? null : trainingSchedules.length === 0 ? <p>Chưa có lịch huấn luyện lại cho kỳ này.</p> : trainingSchedules.map((s) => <div key={s.id} className="space-y-1">
            <p><Badge tone={s.enabled ? "accent" : "default"}>{s.enabled ? "Đã bật lịch" : "Đã tắt lịch"}</Badge> <span>{scheduleCadence(s)}</span></p>
            <p className="text-fg-muted">{Number(s.params.min_new_days) > 0 ? `Cần ít nhất ${String(s.params.min_new_days)} ngày dữ liệu mới.` : "Không đặt số ngày dữ liệu mới tối thiểu."} {s.params.auto_promote ? "Tự đổi mô hình nếu qua kiểm tra." : "Duyệt thủ công để đổi mô hình."}</p>
            <p className="break-words text-fg-muted">Lần kiểm tra gần nhất: {s.last_run_at ? fmtDateTime(s.last_run_at) : "chưa chạy"}{s.last_message ? ` — ${s.last_message}` : ""}</p>
          </div>)}
          <Link href={href("lich")} className="inline-block font-medium underline">Quản lý lịch tự động</Link>
        </CardBody>
      </Card>
    </div>
    <Card>
      <CardHeader title="Lượt huấn luyện gần nhất" desc={`Ngưỡng tham chiếu QĐ67 cho kỳ này: ${threshold}%. Sai số càng thấp càng tốt.`} />
      <CardBody className="space-y-2 text-sm">
        {jobs.isPending ? <Skeleton className="h-12" /> : jobs.isError ? null : !job ? <p>Chưa có lượt huấn luyện cho kỳ này.</p> : <>
          <p><Badge tone={JOB[job.status].tone}>{JOB[job.status].label}</Badge> <span className="text-fg-muted">{fmtDateTime(job.created_at)}</span></p>
          {assessment && <p><strong>{assessment.text}.</strong> Sai số của ứng viên trên tập kiểm tra: {pct(result?.mape_daytime)}.</p>}
          {reviewed?.metrics?.candidate_same_holdout && reviewed.metrics.champion_same_holdout && <p className="text-fg-muted">Trên cùng mốc kiểm tra: ứng viên {pct(reviewed.metrics.candidate_same_holdout.mape_daytime)}, mô hình chính lúc đánh giá {pct(reviewed.metrics.champion_same_holdout.mape_daytime)}.</p>}
          {job.error && <p className="break-words text-danger">{job.error}</p>}
        </>}
        <Link href={href("huan-luyen")} className="inline-block font-medium underline">Xem lịch sử huấn luyện</Link>
      </CardBody>
    </Card>
  </div>;
}
