"use client";
import * as React from "react";
import { FileBarChart, Download } from "lucide-react";
import { apiBase } from "@/lib/api";
import { useSite, useDailyReports, useReportDetail, useCompare, PRODUCTS, productLabel, thresholdOf, type DailyReport } from "@/lib/queries";
import { Card, CardBody, CardHeader, Button, EmptyState, Alert, Skeleton, Busy } from "@/lib/ui";
import { TimeSeriesChart, SERIES } from "@/components/Chart";
import { DataTable, FilterBar, DateRangePicker, type Column } from "@/components/DataTable";
import { useTableState, tablePage, pageRows } from "@/hooks/useTable";
import { useSavedState } from "@/hooks/usePersisted";
import { nf, nf2, fmtDate, fmtDateTime, fmtTime, addDaysISO } from "@/lib/utils";
import { cn } from "@/lib/utils";
import {
  useRange, dmy, DayChart, aggregate, coverage, biasText, biasHint, pctText, StatusBadge, dayTone, TONE, SlotErrorChart, type Tone,
} from "./shared";

function daysOf(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDaysISO(d, 1)) out.push(d);
  return out;
}

export function AccuracyTab() {
  const site = useSite();
  const [range, setRange, end] = useRange("day", 29);
  const [type, setType] = useSavedState("bao-cao:day:type:v2", "D1");
  const [open, setOpen] = useSavedState("bao-cao:day:open:v1", "", true);
  const q = useDailyReports(range.from, range.to); // every product: the cards compare them
  const all = React.useMemo(() => q.data?.rows ?? [], [q.data]);
  const byType = React.useMemo(() => {
    const m = new Map<string, Map<string, DailyReport>>(PRODUCTS.map((p) => [p.v, new Map()]));
    for (const r of all) m.get(r.forecast_type)?.set(r.report_date, r);
    return m;
  }, [all]);
  const rows = React.useMemo(() => all.filter((r) => r.forecast_type === type), [all, type]);
  const thr = thresholdOf(site, type);
  const days = daysOf(range.from, range.to);
  const select = (t: string, day = "") => { setType(t); setOpen(day); };

  return (
    <>
      <FilterBar>
        <DateRangePicker from={range.from} to={range.to} onChange={(v) => { setRange(v); setOpen(""); }} end={end} />
        <Button variant="outline" className="ml-auto" onClick={() => window.open(`${apiBase()}/api/v1/export/report?from=${range.from}&to=${range.to}&type=${type}`, "_blank")}>
          <Download className="h-4 w-4" />Xuất CSV {productLabel(type).toLowerCase()}
        </Button>
      </FilterBar>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.isPending ? <Skeleton className="h-64 w-full" /> : all.length === 0
        ? <EmptyState icon={<FileBarChart className="h-7 w-7" />} title="Chưa có ngày nào được chốt trong khoảng này" hint="Mỗi ngày được chốt lúc 00:30 hôm sau, khi đã có bản dự báo chính thức cho ngày đó. Thử chọn khoảng ngày khác." />
        : <Busy busy={q.isPlaceholderData} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3" role="radiogroup" aria-label="Sản phẩm dự báo">
            {PRODUCTS.map((p) => <ProductCard key={p.v} type={p.v} rows={[...(byType.get(p.v)?.values() ?? [])]} threshold={thresholdOf(site, p.v)} selected={type === p.v} onSelect={() => select(p.v)} />)}
          </div>

          <Card>
            <CardHeader title="Lịch đạt / vượt ngưỡng" desc="Mỗi ô là một ngày. Bấm vào ô để xem chi tiết ngày đó." action={<Legend />} />
            <CardBody className="space-y-2">
              {PRODUCTS.map((p) => <Strip key={p.v} label={p.label} days={days} reports={byType.get(p.v)!} active={type === p.v} openDay={type === p.v ? open : ""} onPick={(d) => select(p.v, d)} />)}
              <DayTicks days={days} />
            </CardBody>
          </Card>

          {rows.length === 0 ? <EmptyState title={`Chưa có ngày nào của ${productLabel(type).toLowerCase()} được chốt trong khoảng này`} /> : <>
            <Card>
              <CardHeader title={`Sai số theo ngày, ${productLabel(type).toLowerCase()}`} desc="Cột xanh: đạt; đỏ: vượt ngưỡng; vàng: thiếu dự báo (chỉ chấm các mốc có dự báo). Đường đen là trung bình 7 ngày gần nhất." />
              <CardBody><DayChart data={dailySeries(rows, days)} unit="%" threshold={thr} barName="Sai số ngày" lineName="Trung bình 7 ngày" /></CardBody>
            </Card>
            <Breakdown type={type} from={range.from} to={range.to} threshold={thr} />
            <DailyTable rows={rows} threshold={thr} open={open} onOpen={setOpen} />
            {open && byType.get(type)?.has(open) && <DayDetail key={open + type} date={open} type={type} />}
          </>}
        </Busy>}
    </>
  );
}

function ProductCard({ type, rows, threshold, selected, onSelect }: { type: string; rows: DailyReport[]; threshold: number; selected: boolean; onSelect: () => void }) {
  const a = aggregate(rows);
  const energyGap = a.pred != null && a.actual ? ((a.pred - a.actual) / a.actual) * 100 : null;
  return (
    <button role="radio" aria-checked={selected} onClick={onSelect}
      className={cn("rounded-xl border p-4 text-left transition-colors", selected ? "border-brand bg-brand-weak/40" : "border-border bg-surface hover:bg-surface-2")}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">{productLabel(type)}</span>
        <span className="text-xs text-fg-muted">ngưỡng {nf.format(threshold)}%</span>
      </div>
      <div className={cn("mt-2 text-3xl font-semibold tabular-nums", a.mape == null ? "text-fg-subtle" : a.mape <= threshold ? "text-ok" : "text-danger")}>{pctText(a.mape)}</div>
      {a.days === 0 ? <div className="mt-1 text-xs text-fg-muted">Chưa có ngày nào được chốt.</div> : (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          <dt className="text-fg-muted">Ngày đạt</dt><dd className="tabular-nums">{a.pass}/{a.graded}{a.incomplete ? `, ${a.incomplete} ngày thiếu dự báo` : ""}</dd>
          <dt className="text-fg-muted">Phủ dự báo</dt><dd className="tabular-nums">{a.coverage == null ? "—" : `${nf.format(Math.round(a.coverage * 100))}% mốc ban ngày`}</dd>
          <dt className="text-fg-muted">Lệch TB</dt><dd className="tabular-nums">{biasText(a.bias)}, {biasHint(a.bias)}</dd>
          <dt className="text-fg-muted">Sản lượng</dt><dd className="tabular-nums">{a.pred == null ? "—" : `${nf.format(Math.round(a.pred))} / ${nf.format(Math.round(a.actual ?? 0))} MWh`}{energyGap != null && ` (${energyGap >= 0 ? "+" : "−"}${nf.format(Math.abs(Math.round(energyGap * 10) / 10))}%)`}</dd>
        </dl>
      )}
    </button>
  );
}

function Legend() {
  const items: [Tone, string][] = [["ok", "đạt"], ["danger", "vượt"], ["warn", "thiếu dự báo"], ["muted", "chưa chấm / chưa chốt"]];
  return (
    <div className="flex flex-wrap gap-3 text-xs text-fg-muted">
      {items.map(([t, l]) => <span key={t} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: TONE[t], opacity: t === "muted" ? 0.35 : 1 }} />{l}</span>)}
    </div>
  );
}

function Strip({ label, days, reports, active, openDay, onPick }: {
  label: string; days: string[]; reports: Map<string, DailyReport>; active: boolean; openDay: string; onPick: (d: string) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className={cn("w-20 shrink-0 text-xs", active ? "font-semibold text-fg" : "text-fg-muted")}>{label}</span>
      <div className="flex h-7 min-w-0 flex-1 gap-px">
        {days.map((d) => {
          const r = reports.get(d);
          const t = dayTone(r);
          const text = `${dmy(d)}: ${!r ? "chưa chốt" : r.mape == null ? "chưa chấm" : `${nf2.format(r.mape)}%${r.status === "incomplete" ? ", thiếu dự báo" : r.pass ? ", đạt" : ", vượt"}`}`;
          return (
            <button key={d} type="button" disabled={!r} title={text} aria-label={`${label} ${text}`} onClick={() => onPick(d)}
              className={cn("min-w-0 flex-1 rounded-[2px] transition-opacity hover:opacity-80 disabled:cursor-default", openDay === d && "outline outline-2 outline-offset-1 outline-fg")}
              style={{ background: TONE[t], opacity: t === "muted" ? 0.25 : 1 }} />
          );
        })}
      </div>
    </div>
  );
}

function DayTicks({ days }: { days: string[] }) {
  const step = Math.max(1, Math.ceil(days.length / 8));
  return (
    <div className="flex items-start gap-3">
      <span className="w-20 shrink-0" />
      <div className="flex min-w-0 flex-1 gap-px">
        {days.map((d, i) => <span key={d} className="relative min-w-0 flex-1">{i % step === 0 && <span className={cn("absolute left-0 whitespace-nowrap text-[11px] tabular-nums text-fg-subtle", i % (2 * step) !== 0 && "hidden sm:inline")}>{dmy(d).slice(0, 5)}</span>}</span>)}
      </div>
    </div>
  );
}

function dailySeries(rows: DailyReport[], days: string[]) {
  const by = new Map(rows.map((r) => [r.report_date, r]));
  return days.map((d, i) => {
    const r = by.get(d);
    // 7-day mean, exact over points: Σ sum_ape / Σ n of the days that have one
    let s = 0, n = 0;
    for (let k = Math.max(0, i - 6); k <= i; k++) { const x = by.get(days[k]); if (x?.sum_ape != null) { s += x.sum_ape; n += x.n_points; } }
    return { x: fmtDate(d).slice(0, 5), y: r?.mape ?? null, tone: dayTone(r), line: n ? s / n : null };
  }).filter((p, i, all) => p.y != null || all.slice(0, i).some((q) => q.y != null)); // drop empty days before the first report
}

function Breakdown({ type, from, to, threshold }: { type: string; from: string; to: string; threshold: number }) {
  const q = useCompare(type, from, to, [], true, true);
  const s = q.data?.rows[0]?.own;
  if (q.isPending) return <Skeleton className="h-56 w-full" />;
  if (!s?.n) return null;
  const hours = s.hourly.map((h) => ({ x: `${String(h.hour).padStart(2, "0")}h`, y: h.mape, tone: (h.mape > threshold ? "danger" : "pred") as Tone, bias: h.bias_mw, n: h.n }));
  const worst = [...hours].sort((a, b) => b.y - a.y)[0];
  const cloud = (s.cloud ?? []).map((c) => ({ x: c.cloud, y: c.mape, tone: (c.mape > threshold ? "danger" : "pred") as Tone, bias: c.bias_mw, n: c.n }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Sai số theo giờ trong ngày" desc={worst ? `Sai nhiều nhất lúc ${worst.x}: ${nf2.format(worst.y)}%, ${biasHint(worst.bias)} (${biasText(worst.bias)}).` : undefined} />
        <CardBody><DayChart data={hours} unit="%" threshold={threshold} height={220} barName="MAPE" /></CardBody>
      </Card>
      <Card>
        <CardHeader title="Sai số theo mức mây" desc="Mây đo tại thời điểm dự báo (cloud opacity)." />
        <CardBody className="space-y-3">
          {cloud.length === 0 ? <p className="py-8 text-center text-sm text-fg-muted">Không có số liệu mây.</p> : <>
            <DayChart data={cloud} unit="%" threshold={threshold} height={170} barName="MAPE" />
            <ul className="space-y-1 text-xs text-fg-muted">
              {cloud.map((c) => <li key={c.x} className="flex justify-between gap-3 tabular-nums"><span>{c.x}</span><span>{nf.format(c.n)} mốc, {biasText(c.bias)}, {biasHint(c.bias)}</span></li>)}
            </ul>
          </>}
        </CardBody>
      </Card>
    </div>
  );
}

function DailyTable({ rows, threshold, open, onOpen }: { rows: DailyReport[]; threshold: number; open: string; onOpen: (d: string) => void }) {
  const { state, dispatch } = useTableState({ pageSize: 15, sortKey: "report_date", sortDir: "desc" }, "bao-cao:day:table:v3");
  const cols: Column<DailyReport>[] = [
    { key: "report_date", header: "Ngày", sortable: true, render: (r) => <span className="tabular-nums">{dmy(r.report_date)}</span> },
    { key: "mape", header: `Sai số (ngưỡng ${nf.format(threshold)}%)`, sortable: true, className: "whitespace-nowrap text-right tabular-nums",
      render: (r) => <span className={cn("font-medium", r.pass == null ? "text-fg-subtle" : r.pass ? "text-ok" : "text-danger")}>{pctText(r.mape)}</span> },
    { key: "sum_err", header: "Lệch TB", className: "whitespace-nowrap text-right tabular-nums", render: (r) => <span title={biasHint(r.sum_err != null && r.n_points ? r.sum_err / r.n_points : null)}>{biasText(r.sum_err != null && r.n_points ? r.sum_err / r.n_points : null)}</span> },
    { key: "max_ape", header: "APE lớn nhất", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => r.max_ape == null ? "—" : `${nf2.format(r.max_ape)}% lúc ${fmtTime(r.max_ape_ts)}` },
    { key: "n_expected", header: "Phủ dự báo", className: "whitespace-nowrap text-right tabular-nums", render: (r) => {
      const c = coverage(r);
      return c == null ? "—" : <span className={c < 0.95 ? "font-medium text-[var(--brand-strong)]" : undefined} title={`${r.n_points + r.n_curtailed}/${r.n_expected} mốc ban ngày có dự báo`}>{nf.format(Math.round(c * 100))}%</span>;
    } },
    { key: "completeness", header: "Số liệu thực tế", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => `${nf.format(Math.round(r.completeness * 100))}%` },
    { key: "status", header: "Trạng thái", render: (r) => <StatusBadge r={r} /> },
    { key: "fallback_slots", header: "Dự phòng", className: "whitespace-nowrap text-right tabular-nums", render: (r) => r.fallback_slots ? <span className="text-[var(--brand-strong)]">{r.fallback_slots}</span> : "0" },
    { key: "energy_pred_mwh", header: "Sản lượng DB / TT (MWh)", className: "whitespace-nowrap text-right tabular-nums", render: (r) => `${r.energy_pred_mwh != null ? nf.format(Math.round(r.energy_pred_mwh)) : "—"} / ${r.energy_actual_mwh != null ? nf.format(Math.round(r.energy_actual_mwh)) : "—"}` },
    { key: "__open", header: "", render: (r) => <Button size="sm" variant={open === r.report_date ? "outline" : "ghost"} onClick={() => onOpen(open === r.report_date ? "" : r.report_date)}>{open === r.report_date ? "Đóng" : "Chi tiết"}</Button> },
  ];
  return <DataTable columns={cols} rows={pageRows(rows, state)} keyField="report_date" sortKey={state.sortKey} sortDir={state.sortDir} onSort={(k) => dispatch({ type: "SET_SORT", key: k })} page={tablePage(rows.length, state)} pageSize={state.pageSize} total={rows.length} onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />;
}

function DayDetail({ date, type }: { date: string; type: string }) {
  const site = useSite();
  const q = useReportDetail(date, type);
  const r = q.data?.report;
  if (q.isPending) return <Skeleton className="h-64 w-full" />;
  if (!r) return <Alert>{q.error ? (q.error as Error).message : "Không tải được báo cáo"}</Alert>;
  const rows = r.detail?.rows ?? [];
  const data = rows.map((x) => ({ t: fmtTime(x.valid_ts), pred: x.p_pred_mw, actual: x.p_actual_mw }));
  const cov = coverage(r);
  return (
    <Card>
      <CardHeader title={`${productLabel(type)}, ngày ${dmy(date)}`}
        desc={`Bản ${r.revision}, chốt lúc ${fmtDateTime(r.generated_at).slice(0, 16)}. Chấm ${r.n_points} mốc${r.n_curtailed ? `, bỏ ${r.n_curtailed} mốc giới hạn công suất` : ""}${cov != null && cov < 0.95 ? `; thiếu dự báo ở ${Math.max(0, (r.n_expected ?? 0) - r.n_points - r.n_curtailed)} mốc ban ngày` : ""}.`}
        action={<Button size="sm" variant="outline" onClick={() => window.open(`${apiBase()}/api/v1/export/nsmo?type=${type}&date=${date}`, "_blank")}><Download className="h-4 w-4" />File NSMO</Button>} />
      <CardBody className="space-y-5">
        {r.status === "incomplete" && <Alert tone="warn">Ngày này thiếu bản dự báo chính thức ở một số mốc ban ngày. Sai số chỉ tính trên các mốc có dự báo, nên ngày không được ghi là chính thức.</Alert>}
        <TimeSeriesChart data={data} series={[{ key: "pred", name: "Dự báo hệ thống", color: SERIES.pred }, { key: "actual", name: "Thực tế", color: SERIES.actual, dashed: true }]} yMax={site.pmax_mw || undefined} unit="MW" height={260} />
        <div>
          <h3 className="mb-1 text-sm font-semibold">Sai số từng mốc (dự báo − thực tế)</h3>
          <p className="mb-2 text-xs text-fg-muted">Cột đỏ vượt ngưỡng {nf.format(thresholdOf(site, type))}% Pđm (đường đứt); cột xám là mốc giới hạn công suất, không chấm.</p>
          <SlotErrorChart rows={rows} thresholdPct={thresholdOf(site, type)} pmax={site.pmax_mw} />
        </div>
        {(q.data?.revisions.length ?? 0) > 1 && <div>
          <h3 className="mb-2 text-sm font-semibold">Lịch sử phiên bản</h3>
          <ul className="space-y-1 text-sm">{q.data!.revisions.map((v) => (
            <li key={v.revision} className="flex flex-wrap gap-x-4 tabular-nums"><span className="w-14">Bản {v.revision}</span><span className="text-fg-muted">{fmtDateTime(v.generated_at).slice(0, 16)}</span>
              <span>{pctText(v.mape)}</span><StatusBadge r={{ ...v, revision: 1 }} /><span className="text-fg-muted">số liệu thực tế {nf.format(Math.round(v.completeness * 100))}%</span></li>
          ))}</ul>
          <p className="mt-1 text-xs text-fg-muted">Bản mới được tạo khi số liệu đến muộn hoặc được sửa, hoặc khi cách chốt ngày thay đổi.</p>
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
