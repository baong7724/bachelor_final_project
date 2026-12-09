"use client";
import * as React from "react";
import { useSavedState } from "@/hooks/usePersisted";
import { useToday } from "@/hooks/useNow";
import { useQuery } from "@tanstack/react-query";
import { FileBarChart, Download, FileOutput } from "lucide-react";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, Cell } from "recharts";
import { apiBase, apiGet } from "@/lib/api";
import {
  useSite, useDataEnd, useDailyReports, useReportDetail, usePeriod, useTargets, useTargetReport, PRODUCTS, productLabel,
  type DailyReport, type PeriodRow, type StatusReport, type StatusDay,
} from "@/lib/queries";
import { PageTitle, Card, CardBody, CardHeader, Button, Field, Select, EmptyState, Stat, Badge, Alert, Tabs, TabsList, TabTrigger, TabContent, Skeleton } from "@/lib/ui";
import { TimeSeriesChart, SERIES, ChartWindow } from "@/components/Chart";
import { nf, nf2, fmtDate, fmtDateTime, fmtTime, VN_TZ, todayISO, addDaysISO } from "@/lib/utils";
import { DataTable, FilterBar, DateRangePicker, type Column } from "@/components/DataTable";
import { useTableState, tablePage, pageRows } from "@/hooks/useTable";
import { DatePicker } from "@/components/DatePicker";

const tick = { fontSize: 11, fill: "var(--fg-subtle)" };
const dmy = (d: string) => d.split("-").reverse().join("/");

function Bars({ data, x, y, unit, threshold, height = 220 }: { data: Record<string, unknown>[]; x: string; y: string; unit: string; threshold?: number; height?: number }) {
  return (
    <ChartWindow data={data}>
      {(visible) => (
        <ResponsiveContainer width="100%" height={height}>
          <BarChart data={visible} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
            <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
            <XAxis dataKey={x} tick={tick} tickLine={false} axisLine={{ stroke: "var(--chart-axis)" }} minTickGap={16} />
            <YAxis tick={tick} tickLine={false} axisLine={false} width={44} tickFormatter={(v) => nf.format(v as number)} />
            <Tooltip formatter={(v) => [`${nf2.format(v as number)} ${unit}`, ""]} contentStyle={{ fontSize: 12, borderRadius: 8, background: "var(--surface)", border: "1px solid var(--border)" }} cursor={{ fill: "var(--surface-2)" }} />
            {threshold != null && <ReferenceLine y={threshold} stroke="var(--danger)" strokeDasharray="4 4" />}
            <Bar dataKey={y} radius={[3, 3, 0, 0]} isAnimationActive={false}>
              {visible.map((d, i) => <Cell key={i} fill={threshold != null && (d[y] as number) > threshold ? "var(--danger)" : SERIES.pred} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      )}
    </ChartWindow>
  );
}

const TABS = ["status", "target", "day", "week", "month"] as const;

export default function BaoCao() {
  const [tab, setTab] = useSavedState("bao-cao:tab:v2", "day");
  const current = (TABS as readonly string[]).includes(tab) ? tab : "day";
  return (
    <div className="space-y-5">
      <PageTitle title="Báo cáo" desc={`Mọi báo cáo chỉ dùng bản chính thức, tức bản của mô hình chính (bản dự phòng được ghi rõ). Hiện trạng theo khoảng ngày; dự báo theo các mục tiêu định sẵn; sai số QĐ67 chốt tự động 00:30 mỗi ngày (giờ ${VN_TZ}).`} />
      <Tabs value={current} onValueChange={setTab}>
        <TabsList>
          <TabTrigger value="status">Hiện trạng</TabTrigger>
          <TabTrigger value="target">Dự báo theo mục tiêu</TabTrigger>
          <TabTrigger value="day">Sai số theo ngày</TabTrigger>
          <TabTrigger value="week">Theo tuần</TabTrigger>
          <TabTrigger value="month">Theo tháng</TabTrigger>
        </TabsList>
        <TabContent value="day" className="space-y-4 pt-4"><DailyTab /></TabContent>
        <TabContent value="week" className="space-y-4 pt-4"><PeriodTab unit="week" /></TabContent>
        <TabContent value="month" className="space-y-4 pt-4"><PeriodTab unit="month" /></TabContent>
        <TabContent value="status" className="space-y-4 pt-4"><StatusTab /></TabContent>
        <TabContent value="target" className="space-y-4 pt-4"><TargetTab /></TabContent>
      </Tabs>
    </div>
  );
}

function TargetTab() {
  const site = useSite();
  const targets = useTargets().data?.targets ?? [];
  const [type, setType] = useSavedState("bao-cao:target:type:v2", "D1");
  const [picked, setDate] = React.useState("");
  const today = useToday();
  const date = picked || (today ? addDaysISO(today, type === "D2" ? 2 : type === "D1" ? 1 : 0) : "");
  const q = useTargetReport(type, date);
  const r = q.data;
  const acc = r?.summary.accuracy;
  const data = (r?.rows ?? []).map((x) => ({ t: fmtTime(x.valid_ts), pred: x.p_pred_mw, actual: x.p_actual_mw }));
  const open = (path: string) => window.open(`${apiBase()}${path}?type=${type}&date=${date}`, "_blank");
  return (
    <>
      <div className="grid gap-3 md:grid-cols-3" role="radiogroup" aria-label="Mục tiêu dự báo">
        {targets.map((t) => (
          <button key={t.type} role="radio" aria-checked={type === t.type} onClick={() => { setType(t.type); setDate(""); }}
            className={`rounded-xl border p-4 text-left transition-colors ${type === t.type ? "border-brand bg-brand-weak/50" : "border-border bg-surface hover:bg-surface-2"}`}>
            <div className="text-sm font-semibold">{t.label}</div>
            <div className="mt-1 text-xs text-fg-muted">Dự báo {t.horizon}, phát hành {t.issue}.</div>
            <div className="mt-1 text-xs text-fg-subtle">Bản dùng để báo cáo: {t.rule}.</div>
          </button>
        ))}
      </div>
      <FilterBar>
        <Field label="Ngày được dự báo"><DatePicker value={date} onChange={setDate} /></Field>
        <Button variant="outline" disabled={!r?.rows.length} onClick={() => open("/api/v1/export/forecast")}><Download className="h-4 w-4" />Xuất báo cáo CSV</Button>
        <Button variant="outline" disabled={!r?.rows.length} onClick={() => open("/api/v1/export/nsmo")}><FileOutput className="h-4 w-4" />File nộp NSMO</Button>
      </FilterBar>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.isPending ? <Skeleton className="h-64 w-full" /> : !r?.rows.length
        ? <EmptyState icon={<FileBarChart className="h-7 w-7" />} title={`Chưa có bản ${productLabel(type).toLowerCase()} chính thức cho ngày ${dmy(date)}`}
          hint={type === "D" ? "Bản Trong ngày được phát hành mỗi 30 phút từ 05:35 của chính ngày đó." : `Bản ${productLabel(type).toLowerCase()} cho ngày này được phát hành lúc 07:30 và 14:30 ngày ${dmy(addDaysISO(date, type === "D2" ? -2 : -1))}.`} />
        : <>
          {r.summary.fallback_runs > 0 && <Alert tone="warn">{r.summary.fallback_runs} bản phát hành dùng cho ngày này là bản dự phòng (mô hình chính không chạy được lúc đó). Xem truy vết bên dưới.</Alert>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Sản lượng dự báo" value={`${nf2.format(r.summary.energy_pred_mwh)} MWh`} sub={`${r.summary.n_steps} mốc 30 phút`} />
            <Stat label="Đỉnh dự báo" value={`${nf2.format(r.summary.peak_pred_mw)} MW`} sub={r.summary.peak_ts ? `lúc ${fmtTime(r.summary.peak_ts)}` : undefined} />
            <Stat label="Đã có thực tế" value={`${r.summary.n_with_actual}/${r.summary.n_steps}`} sub="mốc" />
            <Stat label="Sai số đến nay" value={acc?.mape != null ? `${nf2.format(acc.mape)}%` : "—"} tone={acc?.pass == null ? "default" : acc.pass ? "ok" : "danger"}
              sub={acc?.mape != null ? `ngưỡng ${r.threshold}%, trên ${acc.n} mốc ban ngày` : "chờ số liệu thực tế"} />
          </div>
          <Card><CardHeader title={`${productLabel(type)} cho ngày ${dmy(date)}`} desc="Bản chính thức của mô hình chính theo quy tắc báo cáo, so với thực tế khi đã có." /><CardBody>
            <TimeSeriesChart data={data} series={[{ key: "pred", name: "Dự báo chính thức", color: SERIES.pred }, { key: "actual", name: "Thực tế", color: SERIES.actual, dashed: true }]} yMax={site.pmax_mw || undefined} unit="MW" height={280} />
          </CardBody></Card>
          <Card><CardHeader title="Bản phát hành được dùng" /><CardBody className="space-y-2 text-sm">
            {r.runs.map((x) => (
              <div key={x.id} className="border-b border-border pb-2 last:border-0">
                <div className="flex flex-wrap gap-x-4"><span className="tabular-nums">Phát hành {fmtDateTime(x.slot_ts ?? x.origin_ts).slice(0, 16)}</span><span className="font-mono text-xs text-fg-muted">{x.model_version}</span></div>
                <div className="text-xs text-fg-muted">Bản tin thời tiết {x.weather_issued_at ? fmtDateTime(x.weather_issued_at).slice(0, 16) : "—"}, số liệu đo đến {x.data_cutoff_at ? fmtDateTime(x.data_cutoff_at).slice(0, 16) : "không dùng"}</div>
                {x.fallback_reason && <div className="text-xs text-[var(--brand-strong)]">Dự phòng: {x.fallback_reason}</div>}
              </div>
            ))}
          </CardBody></Card>
        </>}
    </>
  );
}

function useRange(key: string, days: number) {
  const end = useDataEnd() ?? todayISO();
  return useSavedState(`bao-cao:${key}:range:v2`, { from: addDaysISO(end, -days), to: end });
}

function DailyTab() {
  const site = useSite();
  const [range, setRange] = useRange("day", 13);
  const [type, setType] = useSavedState("bao-cao:day:type:v2", "D1");
  const [open, setOpen] = React.useState<string | null>(null);
  const q = useDailyReports(range.from, range.to, type);
  const rows = q.data?.rows ?? [];
  const { state, dispatch } = useTableState({ pageSize: 15, sortKey: "report_date", sortDir: "desc" }, "bao-cao:day:table:v2");
  const cols: Column<DailyReport>[] = [
    { key: "report_date", header: "Ngày", sortable: true, render: (r) => <span className="tabular-nums">{dmy(r.report_date)}</span> },
    { key: "mape", header: "Sai số (MAPE)", sortable: true, className: "text-right tabular-nums font-medium", render: (r) => r.mape != null ? `${nf2.format(r.mape)}%` : "—" },
    { key: "pass", header: `Ngưỡng ${type === "D" ? site.mape_threshold_intraday : site.mape_threshold_ahead}%`, render: (r) => r.pass == null ? <span className="text-fg-subtle">chưa chấm</span> : <Badge tone={r.pass ? "ok" : "danger"}>{r.pass ? "đạt" : "vượt"}</Badge> },
    { key: "completeness", header: "Đủ số liệu", sortable: true, className: "text-right tabular-nums", render: (r) => `${nf.format(Math.round(r.completeness * 100))}%` },
    { key: "status", header: "Trạng thái", render: (r) => <span>{r.status === "final" ? "chính thức" : "tạm tính"}{r.revision > 1 && <Badge className="ml-2" tone="accent">bản {r.revision}</Badge>}</span> },
    { key: "fallback_slots", header: "Dự phòng", className: "text-right tabular-nums", render: (r) => r.fallback_slots ? <span className="text-[var(--brand-strong)]">{r.fallback_slots}</span> : "0" },
    { key: "energy_pred_mwh", header: "Sản lượng dự báo / thực tế (MWh)", className: "text-right tabular-nums", render: (r) => `${r.energy_pred_mwh != null ? nf.format(Math.round(r.energy_pred_mwh)) : "—"} / ${r.energy_actual_mwh != null ? nf.format(Math.round(r.energy_actual_mwh)) : "—"}` },
    { key: "__open", header: "", render: (r) => <Button size="sm" variant={open === r.report_date ? "outline" : "ghost"} onClick={() => setOpen(open === r.report_date ? null : r.report_date)}>Chi tiết</Button> },
  ];
  const chart = [...rows].sort((a, b) => a.report_date.localeCompare(b.report_date)).filter((r) => r.mape != null).map((r) => ({ d: fmtDate(r.report_date), m: r.mape }));
  return (
    <>
      <FilterBar>
        <Field label="Sản phẩm"><Select value={type} onChange={(e) => { setType(e.target.value); setOpen(null); }}>{PRODUCTS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</Select></Field>
        <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
        <Button variant="outline" onClick={() => window.open(`${apiBase()}/api/v1/export/report?from=${range.from}&to=${range.to}&type=${type}`, "_blank")}><Download className="h-4 w-4" />Xuất CSV</Button>
      </FilterBar>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.isPending ? <Skeleton className="h-48 w-full" /> : rows.length === 0
        ? <EmptyState icon={<FileBarChart className="h-7 w-7" />} title="Chưa có ngày nào được chốt trong khoảng này" hint="Mỗi ngày được chốt lúc 00:30 hôm sau, khi hệ thống đã có bản dự báo chính thức cho ngày đó." />
        : <>
          <Card><CardHeader title={`Sai số theo ngày, ${productLabel(type).toLowerCase()}`} desc="Cột đỏ là ngày vượt ngưỡng." /><CardBody><Bars data={chart} x="d" y="m" unit="%" threshold={type === "D" ? site.mape_threshold_intraday : site.mape_threshold_ahead} /></CardBody></Card>
          <DataTable columns={cols} rows={pageRows(rows, state)} keyField="report_date" sortKey={state.sortKey} sortDir={state.sortDir} onSort={(k) => dispatch({ type: "SET_SORT", key: k })} page={tablePage(rows.length, state)} pageSize={state.pageSize} total={rows.length} onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />
          {open && <DayDetail key={open + type} date={open} type={type} />}
        </>}
    </>
  );
}

function DayDetail({ date, type }: { date: string; type: string }) {
  const site = useSite();
  const q = useReportDetail(date, type);
  const r = q.data?.report;
  if (q.isPending) return <Skeleton className="h-64 w-full" />;
  if (!r) return <Alert>{q.error ? (q.error as Error).message : "Không tải được báo cáo"}</Alert>;
  const rows = r.detail?.rows ?? [];
  const data = rows.map((x) => ({ t: fmtTime(x.valid_ts), pred: x.p_pred_mw, actual: x.p_actual_mw }));
  return (
    <Card>
      <CardHeader title={`${productLabel(type)}, ngày ${dmy(date)}`} desc={`Bản ${r.revision}, chốt lúc ${fmtDateTime(r.generated_at).slice(0, 16)}. ${r.n_points} mốc được chấm${r.n_curtailed ? `, bỏ ${r.n_curtailed} mốc giới hạn công suất` : ""}.`}
        action={<Button size="sm" variant="outline" onClick={() => window.open(`${apiBase()}/api/v1/export/nsmo?type=${type}&date=${date}`, "_blank")}><Download className="h-4 w-4" />File NSMO</Button>} />
      <CardBody className="space-y-5">
        <TimeSeriesChart data={data} series={[{ key: "pred", name: "Dự báo hệ thống", color: SERIES.pred }, { key: "actual", name: "Thực tế", color: SERIES.actual, dashed: true }]} yMax={site.pmax_mw || undefined} unit="MW" height={260} />
        {(q.data?.revisions.length ?? 0) > 1 && <div>
          <h3 className="mb-2 text-sm font-semibold">Lịch sử phiên bản</h3>
          <ul className="space-y-1 text-sm">{q.data!.revisions.map((v) => (
            <li key={v.revision} className="flex flex-wrap gap-x-4 tabular-nums"><span className="w-14">Bản {v.revision}</span><span className="text-fg-muted">{fmtDateTime(v.generated_at).slice(0, 16)}</span>
              <span>{v.mape != null ? `${nf2.format(v.mape)}%` : "—"}</span><span className="text-fg-muted">đủ số liệu {nf.format(Math.round(v.completeness * 100))}%</span></li>
          ))}</ul>
        </div>}
        <details className="rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer font-medium">Truy vết bản dự báo dùng cho ngày này</summary>
          <ul className="mt-3 space-y-2">{(r.detail?.runs ?? []).map((x) => (
            <li key={x.id} className="border-b border-border pb-2 last:border-0">
              <div className="flex flex-wrap gap-x-4"><span className="tabular-nums">Phát hành {fmtDateTime(x.slot_ts ?? x.origin_ts).slice(0, 16)}</span><span className="font-mono text-xs text-fg-muted">{x.model_version}</span></div>
              <div className="text-xs text-fg-muted">Bản tin thời tiết {x.weather_issued_at ? fmtDateTime(x.weather_issued_at).slice(0, 16) : "—"}, số liệu đo đến {x.data_cutoff_at ? fmtDateTime(x.data_cutoff_at).slice(0, 16) : "không dùng"}</div>
              {x.fallback_reason && <div className="text-xs text-[var(--brand-strong)]">Dự phòng: {x.fallback_reason}</div>}
            </li>
          ))}</ul>
        </details>
      </CardBody>
    </Card>
  );
}

function PeriodTab({ unit }: { unit: "week" | "month" }) {
  const site = useSite();
  const [range, setRange] = useRange(unit, unit === "week" ? 83 : 364);
  const [type, setType] = useSavedState(`bao-cao:${unit}:type:v2`, "D1");
  const q = usePeriod(unit, range.from, range.to, type);
  const rows = q.data?.rows ?? [];
  const label = (p: string) => unit === "month" ? p.slice(5, 7) + "/" + p.slice(0, 4) : `tuần từ ${dmy(p)}`;
  const thr = type === "D" ? site.mape_threshold_intraday : site.mape_threshold_ahead;
  return (
    <>
      <FilterBar>
        <Field label="Sản phẩm"><Select value={type} onChange={(e) => setType(e.target.value)}>{PRODUCTS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</Select></Field>
        <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
      </FilterBar>
      <p className="text-sm text-fg-muted">Sai số của {unit === "week" ? "tuần" : "tháng"} tính trên toàn bộ mốc được chấm trong kỳ (tổng APE chia số mốc), không phải trung bình các ngày.</p>
      {q.isPending ? <Skeleton className="h-48 w-full" /> : rows.length === 0 ? <EmptyState title="Chưa có ngày nào được chốt trong khoảng này" />
        : <>
          <Card><CardBody><Bars data={[...rows].reverse().map((r) => ({ p: label(r.period), m: r.mape }))} x="p" y="m" unit="%" threshold={thr} /></CardBody></Card>
          <Card><CardBody className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr>
                <th className="px-4 py-2.5">Kỳ</th><th className="px-4 text-right">Sai số</th><th className="px-4">Ngưỡng {thr}%</th>
                <th className="px-4 text-right">Ngày đạt</th><th className="px-4 text-right">Ngày chính thức</th><th className="px-4 text-right">Mốc dự phòng</th><th className="px-4 text-right">Sản lượng dự báo / thực tế (MWh)</th></tr></thead>
              <tbody>{rows.map((r: PeriodRow) => (
                <tr key={r.period} className="border-t border-border tabular-nums">
                  <td className="px-4 py-2">{label(r.period)}</td>
                  <td className="px-4 text-right font-medium">{r.mape != null ? `${nf2.format(r.mape)}%` : "—"}</td>
                  <td className="px-4">{r.mape == null ? "—" : <Badge tone={r.mape <= thr ? "ok" : "danger"}>{r.mape <= thr ? "đạt" : "vượt"}</Badge>}</td>
                  <td className="px-4 text-right">{r.days_pass}/{r.days}</td>
                  <td className="px-4 text-right">{r.days_final}/{r.days}</td>
                  <td className="px-4 text-right">{r.fallback_slots}</td>
                  <td className="px-4 text-right">{r.energy_pred_mwh != null ? nf.format(Math.round(r.energy_pred_mwh)) : "—"} / {r.energy_actual_mwh != null ? nf.format(Math.round(r.energy_actual_mwh)) : "—"}</td>
                </tr>
              ))}</tbody>
            </table>
          </CardBody></Card>
        </>}
    </>
  );
}

function StatusTab() {
  const [range, setRange] = useRange("status", 29);
  const site = useSite();
  const qs = `from=${range.from}&to=${range.to}`;
  const q = useQuery({ queryKey: ["status", qs], queryFn: () => apiGet<StatusReport>(`/api/v1/reports/status?${qs}`), staleTime: 30_000, retry: false });
  const { state, dispatch } = useTableState({ pageSize: 15, sortKey: "day", sortDir: "asc" }, "bao-cao:status:table:v1");
  const rows = q.data?.rows ?? [];
  const s = q.data?.summary;
  const cols: Column<StatusDay>[] = [
    { key: "day", header: "Ngày", sortable: true, render: (r) => <span className="tabular-nums">{dmy(r.day)}</span> },
    { key: "energy_mwh", header: "Sản lượng (MWh)", sortable: true, className: "text-right tabular-nums font-medium", render: (r) => nf2.format(r.energy_mwh) },
    { key: "peak_mw", header: "Đỉnh (MW)", sortable: true, className: "text-right tabular-nums", render: (r) => r.peak_mw != null ? `${nf2.format(r.peak_mw)} lúc ${r.peak_ts ? fmtTime(r.peak_ts) : ""}` : "—" },
    { key: "insolation_kwh_m2", header: "Bức xạ (kWh/m²)", sortable: true, className: "text-right tabular-nums", render: (r) => nf2.format(r.insolation_kwh_m2) },
    { key: "capacity_factor_pct", header: "Hệ số công suất", sortable: true, className: "text-right tabular-nums", render: (r) => `${nf2.format(r.capacity_factor_pct)}%` },
    { key: "completeness_pct", header: "Đủ số liệu", sortable: true, className: "text-right", render: (r) => <Badge tone={r.completeness_pct >= 99 ? "ok" : r.completeness_pct >= 80 ? "warn" : "danger"}>{nf.format(Math.round(r.completeness_pct))}%</Badge> },
  ];
  return (
    <>
      <FilterBar>
        <DateRangePicker from={range.from} to={range.to} onChange={setRange} />
        <Button variant="outline" onClick={() => window.open(`${apiBase()}/api/v1/export/status?${qs}`, "_blank")}><Download className="h-4 w-4" />Xuất CSV</Button>
      </FilterBar>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {!s ? <Skeleton className="h-48 w-full" /> : rows.length === 0 ? <EmptyState title="Không có số liệu đo trong khoảng này" /> : <>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Sản lượng" value={`${nf.format(Math.round(s.energy_mwh))} MWh`} sub={`${s.days} ngày có số liệu`} />
          <Stat label="Đỉnh công suất" value={s.peak_mw != null ? `${nf2.format(s.peak_mw)} MW` : "—"} sub={s.peak_ts ? fmtDateTime(s.peak_ts) : undefined} />
          <Stat label="Bức xạ tích lũy" value={`${nf.format(Math.round(s.insolation_kwh_m2))} kWh/m²`} sub="GHI" />
          <Stat label="Độ đầy đủ" value={`${nf2.format(s.completeness_pct)}%`} sub={s.days_missing > 0 ? `thiếu ${s.days_missing} ngày` : "không thiếu ngày"} tone={s.days_missing > 0 || s.completeness_pct < 95 ? "warn" : "ok"} />
        </div>
        <Card><CardHeader title="Sản lượng theo ngày (MWh)" desc={site.pmax_mw > 0 ? `Pđm ${site.pmax_mw} MW` : undefined} /><CardBody><Bars data={rows.map((r) => ({ d: fmtDate(r.day), e: r.energy_mwh }))} x="d" y="e" unit="MWh" /></CardBody></Card>
        <DataTable columns={cols} rows={pageRows(rows, state)} keyField="day" sortKey={state.sortKey} sortDir={state.sortDir} onSort={(k) => dispatch({ type: "SET_SORT", key: k })} page={tablePage(rows.length, state)} pageSize={state.pageSize} total={rows.length} onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />
      </>}
    </>
  );
}
