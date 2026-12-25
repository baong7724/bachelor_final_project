"use client";
import * as React from "react";
import Link from "next/link";
import { Radio, FileBarChart } from "lucide-react";
import {
  useSite, useMeasurements, useSeries, useDailyReports, useSourcesStatus, useSchedules, useWeatherCoverage, useModelVersions,
  PRODUCTS, thresholdOf, fmtPmax,
} from "@/lib/queries";
import { PageTitle, Card, CardBody, CardHeader, Badge, Skeleton } from "@/lib/ui";
import { buttonClass } from "@/lib/button";
import { StatusBadge } from "@/components/StatusBadge";
import { nf2, nf0, fmtTime, fmtDate, fmtDateTime, fmtRelative, addDaysISO } from "@/lib/utils";
import { runningMape } from "@/lib/series";
import { useNow, useToday } from "@/hooks/useNow";

export default function Home() {
  const site = useSite();
  const today = useToday();
  const yesterday = today ? addDaysISO(today, -1) : "";
  const meas = useMeasurements(today, today, !!today, 60_000);
  const latest = (meas.data?.rows ?? []).filter((m) => m.p_thuc_phat_mw != null).at(-1);

  return (
    <div className="space-y-6">
      <PageTitle title={site.name} desc={`Dự báo công suất phát của nhà máy (Pđm ${fmtPmax(site)}). Hệ thống tự nhận số liệu, tự phát hành dự báo theo lịch NSMO và tự chốt báo cáo mỗi ngày.`} />

      <Card>
        <CardBody className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <div className="text-sm text-fg-muted">Công suất hiện tại</div>
            <div className="mt-1 text-5xl font-semibold tabular-nums tracking-tight">{latest ? nf2.format(latest.p_thuc_phat_mw as number) : "—"}<span className="ml-2 text-xl font-normal text-fg-muted">MW</span></div>
            <div className="mt-1 text-sm text-fg-muted">{latest ? `${nf0.format(((latest.p_thuc_phat_mw as number) / site.pmax_mw) * 100)}% công suất định mức, kỳ bắt đầu ${fmtTime(latest.ts)}` : "Chưa nhận số liệu hôm nay"}</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/truc-tiep" className={buttonClass()}><Radio className="h-4 w-4" />Xem trực tiếp</Link>
            <Link href="/bao-cao" className={buttonClass({ variant: "outline" })}><FileBarChart className="h-4 w-4" />Báo cáo ngày</Link>
          </div>
        </CardBody>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Hôm nay, tạm tính" desc="Sai số QĐ67 trên các mốc ban ngày đã có thực tế, so với ngưỡng NSMO." />
          <CardBody className="divide-y divide-border p-0">
            {PRODUCTS.map((p) => <TodayRow key={p.v} type={p.v} label={p.label} date={today} pmax={site.pmax_mw} threshold={thresholdOf(site, p.v)} />)}
          </CardBody>
        </Card>
        <Yesterday date={yesterday} />
      </div>

      <SystemStatus />
    </div>
  );
}

function TodayRow({ type, label, date, pmax, threshold }: { type: string; label: string; date: string; pmax: number; threshold: number }) {
  const q = useSeries(type, date, "official", 300_000);
  const m = runningMape(q.data?.rows ?? [], pmax);
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
      <span className="font-medium">{label}</span>
      {q.isPending ? <Skeleton className="h-5 w-24" /> : !q.data?.rows.length ? <span className="text-fg-muted">chưa có bản phát hành cho hôm nay</span>
        : m.mape == null ? <span className="text-fg-muted">chờ số liệu thực tế</span>
          : <span className="flex items-center gap-3 tabular-nums">{nf2.format(m.mape)}%<Badge tone={m.mape <= threshold ? "ok" : "danger"}>{m.mape <= threshold ? "đạt" : "vượt"} {threshold}%</Badge></span>}
    </div>
  );
}

function Yesterday({ date }: { date: string }) {
  const q = useDailyReports(date, date);
  const rows = q.data?.rows ?? [];
  return (
    <Card>
      <CardHeader title={date ? `Hôm qua, ${fmtDate(date)}` : "Hôm qua"} desc="Báo cáo đã chốt lúc 00:30 từ bản dự báo chính thức."
        action={<Link href="/bao-cao" className="text-sm font-medium text-brand-strong hover:underline">Chi tiết</Link>} />
      <CardBody className="divide-y divide-border p-0">
        {q.isPending ? <Skeleton className="m-5 h-16" /> : rows.length === 0 ? <p className="px-5 py-4 text-sm text-fg-muted">Ngày hôm qua chưa được chốt. Báo cáo có sau 00:30.</p>
          : PRODUCTS.map((p) => {
            const r = rows.find((x) => x.forecast_type === p.v);
            return (
              <div key={p.v} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <span className="font-medium">{p.label}</span>
                {!r ? <span className="text-fg-muted">không có dự báo</span> : (
                  <span className="flex items-center gap-3 tabular-nums">
                    {r.mape != null ? `${nf2.format(r.mape)}%` : "chưa chấm"}
                    {r.pass != null && <Badge tone={r.pass ? "ok" : "danger"}>{r.pass ? "đạt" : "vượt"}</Badge>}
                    <StatusBadge r={r} />
                  </span>
                )}
              </div>
            );
          })}
      </CardBody>
    </Card>
  );
}

function SystemStatus() {
  const sources = useSourcesStatus();
  const schedules = useSchedules();
  const weather = useWeatherCoverage();
  const models = useModelVersions();
  const today = useToday();
  const now = useNow();
  const closes = useDailyReports(today ? addDaysISO(today, -7) : "", today ? addDaysISO(today, -1) : "");
  const active = (sources.data?.clients ?? []).filter((c) => !c.revoked_at);
  const lastData = active.map((c) => c.last_ts).filter(Boolean).sort().at(-1);
  const realtime = active.some((c) => c.median_gap_s != null && c.median_gap_s < 7200);
  const nextIssue = (schedules.data?.rows ?? []).filter((s) => s.kind === "forecast" && s.next_at).map((s) => s.next_at!).sort()[0];
  const vintage = (weather.data?.rows ?? []).map((r) => r.latest_issue).sort().at(-1);
  const lastClose = (closes.data?.rows ?? []).map((r) => r.generated_at).sort().at(-1);
  const weekAgo = (now ?? 0) - 7 * 86400_000;
  const changed = (models.data?.rows ?? []).filter((m) => m.stage === "champion" && m.promoted_at && Date.parse(m.promoted_at) > weekAgo);
  const failing = (schedules.data?.rows ?? []).filter((s) => s.enabled && s.last_status === "failed");
  const item = (k: string, v: React.ReactNode) => <div className="flex justify-between gap-4 py-2"><span className="text-fg-muted">{k}</span><span className="text-right tabular-nums">{v}</span></div>;
  return (
    <Card>
      <CardHeader title="Trạng thái hệ thống" />
      <CardBody className="grid gap-x-10 text-sm md:grid-cols-2">
        <div className="divide-y divide-border">
          {item("Số liệu mới nhất", lastData ? `kỳ ${fmtDateTime(lastData).slice(0, 16)} (${realtime ? "gửi theo thời gian thực" : "gửi theo ngày"})` : "chưa nhận")}
          {item("Kỳ ban ngày còn thiếu hôm nay", sources.data ? sources.data.missing_today : "—")}
          {item("Bản tin thời tiết mới nhất", vintage ? fmtRelative(vintage) : "chưa có")}
        </div>
        <div className="divide-y divide-border">
          {item("Lần phát hành tiếp theo", nextIssue ? fmtTime(nextIssue) : "—")}
          {item("Lần chốt báo cáo gần nhất", lastClose ? fmtDateTime(lastClose).slice(0, 16) : "chưa có")}
          {item("Việc tự động bị lỗi", failing.length ? <Link href="/mo-hinh?tab=tu-dong" className="text-danger underline">{failing.length} lịch</Link> : "không có")}
        </div>
        {changed.length > 0 && <p className="pt-3 text-xs text-fg-muted md:col-span-2">
          Mô hình đứng sau dự báo hệ thống đã được thay ngày {[...new Set(changed.map((m) => fmtDate(m.promoted_at!)))].join(", ")}.{" "}
          <Link href="/mo-hinh" className="underline">Xem lý do</Link>
        </p>}
      </CardBody>
    </Card>
  );
}
