"use client";
import * as React from "react";
import Link from "next/link";
import { CalendarRange, Database, Download } from "lucide-react";
import { useMeasurements, useBounds, type Measurement } from "@/lib/queries";
import { PageTitle, Card, CardBody, CardHeader, Button, Badge, Alert, EmptyState, Skeleton, Busy } from "@/lib/ui";
import { TimeSeriesChart, SERIES } from "@/components/Chart";
import { nf, nf2, fmtDateTime, fmtDateShort, fmtTime } from "@/lib/utils";
import { matchesSearch, numberForms, searchText } from "@/lib/search";
import { DataTable, FilterBar, SearchInput, DateRangePicker, type Column } from "@/components/DataTable";
import { tableReducer, sortRows, type TableState } from "@/hooks/useTable";
import { todayISO, addDaysISO, toISODate } from "@/lib/datetime";
import { usePersisted } from "@/hooks/usePersisted";

type Range = { from: string; to: string };
const isISO = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && toISODate(x) === x;
const isRange = (v: unknown): v is Range => !!v && typeof v === "object" && isISO((v as Range).from) && isISO((v as Range).to);
const isTable = (v: unknown): v is TableState => {
  const t = v as TableState;
  return !!t && typeof t === "object" && Number.isInteger(t.page) && t.page >= 1 && [10, 20, 50, 100].includes(t.pageSize)
    && (t.sortKey === null || typeof t.sortKey === "string") && (t.sortDir === "asc" || t.sortDir === "desc") && typeof t.search === "string";
};
const TABLE_DEFAULT: TableState = { page: 1, pageSize: 20, sortKey: "ts", sortDir: "desc", search: "" };
const EMPTY_ROWS: Measurement[] = [];

export default function DuLieu() {
  const bounds = useBounds();
  const end = (bounds.data?.to && toISODate(bounds.data.to)) || todayISO();
  // Changing a date loads at once, like the other pages; the previous rows stay (dimmed) until the new ones arrive.
  const [saved, setRange, ready] = usePersisted("du-lieu:range:v2", isRange);
  const [savedTable, setTable] = usePersisted("du-lieu:table:v2", isTable);
  const range = saved ?? { from: addDaysISO(end, -2), to: end };
  const waiting = !ready || (!saved && bounds.isPending);
  const q = useMeasurements(range.from, range.to, !waiting);
  const rawRows = q.data?.rows ?? EMPTY_ROWS;

  const state = savedTable ?? TABLE_DEFAULT;
  const dispatch = (a: Parameters<typeof tableReducer>[1]) => setTable(tableReducer(state, a));
  // Search what the table shows (VN time, 12,35 or 12.35 MW, source), not the raw UTC timestamps the API sends.
  const texts = React.useMemo(() => rawRows.map((r) => searchText([
    fmtDateTime(r.ts), fmtDateShort(r.ts), ...numberForms(r.p_thuc_phat_mw, nf2), r.ghi != null ? Math.round(r.ghi) : null,
    r.is_observed ? "thực đo" : "nội suy",
  ])), [rawRows]);
  const search = React.useDeferredValue(state.search);
  const filtered = React.useMemo(() => (search.trim() ? rawRows.filter((_, i) => matchesSearch(texts[i], search)) : rawRows), [rawRows, texts, search]);
  const sorted = React.useMemo(() => sortRows(filtered as unknown as Record<string, unknown>[], state.sortKey, state.sortDir) as unknown as Measurement[], [filtered, state.sortKey, state.sortDir]);
  const total = sorted.length;
  const page = Math.min(state.page, Math.max(1, Math.ceil(total / state.pageSize)));
  const paged = React.useMemo(() => {
    const start = (page - 1) * state.pageSize;
    return sorted.slice(start, start + state.pageSize);
  }, [sorted, page, state.pageSize]);

  const chartData = React.useMemo(() => rawRows.map((r) => ({
    t: `${fmtDateShort(r.ts)} ${fmtTime(r.ts)}`,
    p: r.p_thuc_phat_mw,
  })), [rawRows]);

  function exportCsv() {
    const head = "ts,p_thuc_phat_mw,ghi,is_observed";
    const body = sorted.map((r) => `${r.ts},${r.p_thuc_phat_mw ?? ""},${r.ghi ?? ""},${r.is_observed}`).join("\n");
    const url = URL.createObjectURL(new Blob([head + "\n" + body], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `measurements_${range.from}_${range.to}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  const columns: Column<Measurement>[] = [
    { key: "ts", header: "Thời điểm (VN)", sortable: true, render: (r) => <span className="tabular-nums">{fmtDateTime(r.ts)}</span> },
    { key: "p_thuc_phat_mw", header: "P (MW)", sortable: true, className: "text-right tabular-nums", render: (r) => r.p_thuc_phat_mw != null ? nf2.format(r.p_thuc_phat_mw) : "—" },
    { key: "ghi", header: "GHI", sortable: true, className: "text-right tabular-nums", render: (r) => r.ghi != null ? nf.format(Math.round(r.ghi)) : "—" },
    { key: "is_observed", header: "Nguồn", sortable: true, className: "text-center", render: (r) => r.is_observed ? <Badge tone="ok">thực đo</Badge> : <Badge>nội suy</Badge> },
  ];

  return (
    <div className="space-y-5">
      <PageTitle
        title="Dữ liệu"
        desc="Công suất thực phát và bức xạ mỗi kỳ 30 phút mà nhà máy đã gửi. Chọn khoảng ngày để xem, tải CSV hoặc tạo phiên bản dữ liệu huấn luyện."
        right={bounds.data?.count ? <Badge tone="accent">{nf.format(bounds.data.count)} điểm</Badge> : null}
      />

      <FilterBar onReset={() => { setRange(null); setTable(null); }}>
        <DateRangePicker from={range.from} to={range.to} end={end} onChange={(v) => { setRange(v); dispatch({ type: "SET_PAGE", page: 1 }); }} />
        {sorted.length > 0 && <Button variant="outline" onClick={exportCsv}><Download className="h-4 w-4" /> CSV</Button>}
        <Link href={`/mo-hinh?tab=du-lieu&from=${range.from}&to=${range.to}`}
          className="inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-fg-muted hover:bg-surface-2 hover:text-fg">
          <CalendarRange className="h-4 w-4" />Dùng khoảng này để huấn luyện</Link>
      </FilterBar>
      {(bounds.data?.from || bounds.data?.to) && (
        <p className="text-xs text-fg-subtle">Sẵn có: {fmtDateTime(bounds.data?.from)} → {fmtDateTime(bounds.data?.to)}. Giờ hiển thị là giờ Việt Nam (UTC+7).</p>
      )}

      {q.error && <Alert>{(q.error as Error).message}</Alert>}

      {q.isPending || !ready ? (
        <Card><CardBody><Skeleton className="h-64 w-full" /></CardBody></Card>
      ) : rawRows.length === 0 ? (
        <EmptyState icon={<Database className="h-7 w-7" />} title="Không có dữ liệu trong khoảng này" hint="Chọn khoảng ngày khác hoặc bấm 7 ngày." />
      ) : (
        <Busy busy={q.isPlaceholderData} className="space-y-5">
          <Card>
            <CardHeader title="Công suất thực phát" desc={`${nf.format(rawRows.length)} điểm · P (MW)`} />
            <CardBody>
              <TimeSeriesChart data={chartData} series={[{ key: "p", name: "P thực phát", color: SERIES.pred }]} unit="MW" height={280} />
            </CardBody>
          </Card>

          <Card>
            <CardBody className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-[min(100%,16rem)] flex-1">
                <SearchInput value={state.search} onChange={(v) => dispatch({ type: "SET_SEARCH", search: v })}
                  label="Tìm trong bảng số liệu" placeholder="Tìm theo ngày, giờ, công suất, ví dụ 24/12 10:30 hoặc 13,98…" />
              </div>
              <span className="text-xs tabular-nums text-fg-subtle" aria-live="polite">
                {state.search ? `${nf.format(total)} / ${nf.format(rawRows.length)} dòng khớp` : `${nf.format(total)} dòng`}
              </span>
            </CardBody>
          </Card>

          <DataTable
            columns={columns}
            rows={paged}
            keyField="ts"
            sortKey={state.sortKey}
            sortDir={state.sortDir}
            onSort={(k) => dispatch({ type: "SET_SORT", key: k })}
            page={page}
            pageSize={state.pageSize}
            total={total}
            onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })}
            onPageSizeChange={(s) => dispatch({ type: "SET_PAGE_SIZE", size: s })}
            emptyText={state.search ? `Không có dòng nào khớp “${state.search}”` : undefined}
            cardRender={(row) => {
              const r = row as unknown as Measurement;
              return (
                <Card className="p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium tabular-nums">{fmtDateTime(r.ts)}</span>
                    {r.is_observed ? <Badge tone="ok">thực đo</Badge> : <Badge>nội suy</Badge>}
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                    <div><dt className="text-fg-muted">P (MW)</dt><dd className="font-medium tabular-nums">{r.p_thuc_phat_mw != null ? nf2.format(r.p_thuc_phat_mw) : "—"}</dd></div>
                    <div><dt className="text-fg-muted">GHI</dt><dd className="tabular-nums">{r.ghi != null ? nf.format(Math.round(r.ghi)) : "—"}</dd></div>
                  </dl>
                </Card>
              );
            }}
          />
        </Busy>
      )}
    </div>
  );
}
