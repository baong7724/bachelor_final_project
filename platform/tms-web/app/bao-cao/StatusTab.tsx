"use client";
import * as React from "react";
import { Download } from "lucide-react";
import { apiBase } from "@/lib/api";
import { useSite, useStatusReport, useDailyReports, useMeasurements, type StatusDay } from "@/lib/queries";
import { Card, CardBody, CardHeader, Button, EmptyState, Stat, Badge, Alert, Skeleton, Busy } from "@/lib/ui";
import { DataTable, FilterBar, DateRangePicker, type Column } from "@/components/DataTable";
import { useTableState, tablePage, pageRows } from "@/hooks/useTable";
import { nf, nf2, fmtDate, fmtDateTime, fmtTime, toISODate } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { useRange, dmy, DayChart } from "./shared";

/** The plant's reporting grid: 30-min slots starting 06:00 … 19:00 local. */
const SLOTS = Array.from({ length: 27 }, (_, i) => `${String(6 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
const HEATMAP_MAX_DAYS = 92;

type Row = StatusDay & { committed: number | null; gap: number | null };

export function StatusTab() {
  const site = useSite();
  const [range, setRange, end] = useRange("status", 29);
  const q = useStatusReport(range.from, range.to);
  const d1 = useDailyReports(range.from, range.to, "D1");
  const s = q.data?.summary;
  const rows: Row[] = React.useMemo(() => {
    const committed = new Map((d1.data?.rows ?? []).map((r) => [r.report_date, r.energy_pred_mwh]));
    return (q.data?.rows ?? []).map((r) => {
      const c = committed.get(r.day) ?? null;
      return { ...r, committed: c, gap: c != null && r.energy_mwh > 0 ? ((c - r.energy_mwh) / r.energy_mwh) * 100 : null };
    });
  }, [q.data, d1.data]);
  const withCommit = rows.filter((r) => r.committed != null);
  const commitE = withCommit.reduce((a, r) => a + (r.committed ?? 0), 0);
  const commitA = withCommit.reduce((a, r) => a + r.energy_mwh, 0);
  const curtailed = rows.reduce((a, r) => a + r.n_curtailed, 0);
  const temps = rows.filter((r) => r.avg_air_temp != null);

  return (
    <>
      <FilterBar>
        <DateRangePicker from={range.from} to={range.to} onChange={setRange} end={end} />
        <Button variant="outline" className="ml-auto" onClick={() => window.open(`${apiBase()}/api/v1/export/status?from=${range.from}&to=${range.to}`, "_blank")}><Download className="h-4 w-4" />Xuất CSV</Button>
      </FilterBar>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.error ? null : !s ? <Skeleton className="h-48 w-full" /> : rows.length === 0 ? <EmptyState title="Không có số liệu đo trong khoảng này" hint="Chọn khoảng ngày khác, hoặc kiểm tra nguồn gửi số liệu ở trang Nhập liệu & Nguồn." /> : <Busy busy={q.isPlaceholderData} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
          <Stat label="Sản lượng" value={`${nf.format(Math.round(s.energy_mwh))} MWh`}
            sub={withCommit.length ? `Ngày tới đã cam kết ${nf.format(Math.round(commitE))} MWh (${signed(((commitE - commitA) / commitA) * 100)}%) trên ${withCommit.length} ngày` : `${s.days} ngày có số liệu`} />
          <Stat label="Đỉnh công suất" value={s.peak_mw != null ? `${nf2.format(s.peak_mw)} MW` : "—"} sub={s.peak_ts ? `${fmtDateTime(s.peak_ts).slice(0, 16)}, ${nf.format(Math.round(((s.peak_mw ?? 0) / site.pmax_mw) * 100))}% Pđm` : undefined} />
          <Stat label="Bức xạ tích lũy" value={`${nf.format(Math.round(s.insolation_kwh_m2))} kWh/m²`}
            sub={temps.length ? `nhiệt độ TB ${nf.format(Math.round((temps.reduce((a, r) => a + (r.avg_air_temp ?? 0), 0) / temps.length) * 10) / 10)} °C` : "GHI"} />
          <Stat label="Giới hạn công suất" value={`${nf.format(curtailed / 2)} giờ`} tone={curtailed ? "warn" : "default"}
            sub={curtailed ? `${curtailed} mốc trong ${rows.filter((r) => r.n_curtailed).length} ngày, không tính vào sai số` : "không có mốc bị điều độ giới hạn"} />
          <Stat label="Độ đầy đủ" value={`${nf.format(Math.round(s.completeness_pct * 10) / 10)}%`} sub={s.days_missing > 0 ? `thiếu ${s.days_missing} ngày` : "không thiếu ngày"} tone={s.days_missing > 0 || s.completeness_pct < 95 ? "warn" : "ok"} />
        </div>
        <Card>
          <CardHeader title="Sản lượng theo ngày (MWh)" desc="Cột là sản lượng thực tế; đường là sản lượng của bản Ngày tới đã cam kết cho ngày đó (bản 14:30 hôm trước)." />
          <CardBody><DayChart data={rows.map((r) => ({ x: fmtDate(r.day).slice(0, 5), y: r.energy_mwh, tone: r.n_curtailed ? "warn" : "pred", line: r.committed }))} unit="MWh" barName="Thực tế (vàng: có giới hạn công suất)" lineName="Ngày tới đã cam kết" /></CardBody>
        </Card>
        <Heatmap from={range.from} to={range.to} days={rows.length} pmax={site.pmax_mw} />
        <StatusTable rows={rows} />
      </Busy>}
    </>
  );
}

const signed = (v: number) => `${v >= 0 ? "+" : "−"}${nf.format(Math.abs(Math.round(v * 10) / 10))}`;

function Heatmap({ from, to, days, pmax }: { from: string; to: string; days: number; pmax: number }) {
  const fits = days <= HEATMAP_MAX_DAYS;
  const q = useMeasurements(from, to, fits);
  const grid = React.useMemo(() => {
    const m = new Map<string, Map<string, { p: number | null; curtailed: boolean }>>();
    for (const r of q.data?.rows ?? []) {
      if (!r.is_observed) continue;
      const d = toISODate(r.ts);
      if (!m.has(d)) m.set(d, new Map());
      m.get(d)!.set(fmtTime(r.ts), { p: r.p_thuc_phat_mw, curtailed: !!r.curtailed });
    }
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [q.data]);
  const dense = grid.length > 45;
  return (
    <Card>
      <CardHeader title="Công suất theo giờ" desc="Mỗi hàng là một ngày, mỗi ô là một mốc 30 phút từ 06:00 đến 19:00. Màu càng đậm công suất càng cao; viền vàng là mốc bị giới hạn công suất; ô trống là thiếu số liệu." />
      <CardBody>
        {!fits ? <p className="py-6 text-center text-sm text-fg-muted">Chọn khoảng tối đa {HEATMAP_MAX_DAYS} ngày để xem bản đồ này.</p>
          : q.isPending ? <Skeleton className="h-48 w-full" />
          : <div className="overflow-x-auto">
            <div className="min-w-[640px] space-y-px">
              <div className="flex gap-2 pb-1">
                <span className="w-14 shrink-0" />
                <div className="grid flex-1 gap-px" style={{ gridTemplateColumns: "repeat(27, minmax(0, 1fr))" }}>
                  {SLOTS.map((s, i) => <span key={s} className="text-center text-[11px] tabular-nums text-fg-subtle">{i % 4 === 0 ? s.slice(0, 2) + "h" : ""}</span>)}
                </div>
              </div>
              {grid.map(([day, slots]) => (
                <div key={day} className="flex items-center gap-2">
                  <span className={cn("w-14 shrink-0 text-right tabular-nums text-fg-muted", dense ? "text-[10px] leading-none" : "text-[11px]")}>{dmy(day).slice(0, 5)}</span>
                  <div className="grid flex-1 gap-px" style={{ gridTemplateColumns: "repeat(27, minmax(0, 1fr))" }}>
                    {SLOTS.map((s) => {
                      const c = slots.get(s);
                      const share = c?.p != null && pmax > 0 ? Math.max(0, Math.min(1, c.p / pmax)) : null;
                      return (
                        <span key={s} title={`${dmy(day)} ${s}: ${c?.p != null ? `${nf2.format(c.p)} MW` : "thiếu số liệu"}${c?.curtailed ? ", giới hạn công suất" : ""}`}
                          className={cn("rounded-[2px]", dense ? "h-2.5" : "h-4", share == null && "border border-dashed border-border", c?.curtailed && "ring-2 ring-inset ring-warn")}
                          style={share == null ? undefined : { background: `color-mix(in oklab, var(--chart-1) ${Math.round(8 + share * 92)}%, var(--surface-2))` }} />
                      );
                    })}
                  </div>
                </div>
              ))}
              <div className="flex items-center gap-2 pt-3 text-xs text-fg-muted">
                <span className="w-14 shrink-0" />
                <span>0 MW</span>
                <span className="h-2.5 w-32 rounded-sm" style={{ background: "linear-gradient(90deg, color-mix(in oklab, var(--chart-1) 8%, var(--surface-2)), var(--chart-1))" }} />
                <span>{nf.format(pmax)} MW (Pđm)</span>
                <span className="ml-4 inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm ring-2 ring-inset ring-warn" />giới hạn công suất</span>
                <span className="ml-2 inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border border-dashed border-border" />thiếu số liệu</span>
              </div>
            </div>
          </div>}
      </CardBody>
    </Card>
  );
}

function StatusTable({ rows }: { rows: Row[] }) {
  const { state, dispatch } = useTableState({ pageSize: 15, sortKey: "day", sortDir: "desc" }, "bao-cao:status:table:v2");
  const cols: Column<Row>[] = [
    { key: "day", header: "Ngày", sortable: true, render: (r) => <span className="tabular-nums">{dmy(r.day)}</span> },
    { key: "energy_mwh", header: "Sản lượng (MWh)", sortable: true, className: "whitespace-nowrap text-right tabular-nums font-medium", render: (r) => nf2.format(r.energy_mwh) },
    { key: "committed", header: "Ngày tới cam kết", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => r.committed == null ? "—" : nf2.format(r.committed) },
    { key: "gap", header: "Lệch cam kết", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => r.gap == null ? "—" : <span className={Math.abs(r.gap) > 10 ? "font-medium text-danger" : undefined}>{signed(r.gap)}%</span> },
    { key: "peak_mw", header: "Đỉnh (MW)", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => r.peak_mw != null ? `${nf2.format(r.peak_mw)} lúc ${r.peak_ts ? fmtTime(r.peak_ts) : ""}` : "—" },
    { key: "insolation_kwh_m2", header: "Bức xạ (kWh/m²)", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => nf2.format(r.insolation_kwh_m2) },
    { key: "avg_air_temp", header: "Nhiệt độ TB", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => r.avg_air_temp == null ? "—" : `${nf.format(Math.round(r.avg_air_temp * 10) / 10)} °C` },
    { key: "capacity_factor_pct", header: "Hệ số công suất", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => `${nf2.format(r.capacity_factor_pct)}%` },
    { key: "n_curtailed", header: "Giới hạn CS", sortable: true, className: "whitespace-nowrap text-right tabular-nums", render: (r) => r.n_curtailed ? <Badge tone="warn">{nf.format(r.n_curtailed / 2)} giờ</Badge> : "—" },
    { key: "completeness_pct", header: "Đủ số liệu", sortable: true, className: "text-right", render: (r) => <Badge tone={r.completeness_pct >= 99 ? "ok" : r.completeness_pct >= 80 ? "warn" : "danger"}>{nf.format(Math.round(r.completeness_pct))}%</Badge> },
  ];
  return <DataTable columns={cols} rows={pageRows(rows, state)} keyField="day" sortKey={state.sortKey} sortDir={state.sortDir} onSort={(k) => dispatch({ type: "SET_SORT", key: k })} page={tablePage(rows.length, state)} pageSize={state.pageSize} total={rows.length} onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />;
}
