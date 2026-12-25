"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { CalendarRange, Database, Trash2, X } from "lucide-react";
import {
  useBounds, useStatusReport, useDatasetVersions, useCreateDataset, useDeleteDataset,
  type DatasetVersion, type StatusDay, type DayRange,
} from "@/lib/queries";
import { Card, CardBody, CardHeader, Alert, EmptyState, Badge, Skeleton, Button, Field, Select, Input } from "@/lib/ui";
import { DatePicker } from "@/components/DatePicker";
import { DataTable, SearchInput, RANGE_FIELD, RANGE_INPUT, type Column } from "@/components/DataTable";
import { useTableState, tablePage, pageRows } from "@/hooks/useTable";
import { nf, nf0, fmtDateTime, cn } from "@/lib/utils";
import { toISODate, setRangeEnd, fmtDate } from "@/lib/datetime";
import { addDays, dayCount, eachDay, toSpans, fromSpans, summarize, sparseDays, splitHoldout, suggestName } from "@/lib/datasets";
import { STAGE, errMsg } from "./shared";
import { matchesSearch, searchText } from "@/lib/search";

const EMPTY: StatusDay[] = [];
const NO_DATASETS: DatasetVersion[] = [];
const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Data span (first → last local day with measurements) and the per-day status over it. */
function useDataDays() {
  const b = useBounds();
  const span = b.data?.from && b.data?.to ? { from: toISODate(b.data.from), to: toISODate(b.data.to) } : null;
  const q = useStatusReport(span?.from ?? "", span?.to ?? "");
  return { span, rows: q.data?.rows ?? EMPTY, pending: b.isPending || (!!span && q.isPending), error: b.error ?? q.error };
}

export function DatasetsView({ type }: { type: string }) {
  const data = useDataDays();
  const params = useSearchParams();
  // A template (from the list or from Dữ liệu ?from&to) remounts the builder with that selection.
  const [template, setTemplate] = React.useState<{ key: number; from?: string; to?: string; exclude?: DayRange[]; name?: string }>(() => {
    const from = params.get("from"), to = params.get("to");
    return isDay(from) && isDay(to) ? { key: 0, from, to } : { key: 0 };
  });
  const builderRef = React.useRef<HTMLDivElement>(null);
  return (
    <div className="space-y-5">
      <div ref={builderRef}>
        {data.error ? <Alert>Không tải được số liệu theo ngày: {errMsg(data.error)}</Alert>
          : data.pending || !data.span ? <Skeleton className="h-96 w-full" />
            : <Builder key={template.key} type={type} span={data.span} rows={data.rows} template={template} />}
      </div>
      <VersionList type={type} span={data.span} onTemplate={(d) => {
        setTemplate({ key: Date.now(), from: d.spec.from, to: d.spec.to, exclude: d.spec.exclude, name: `${d.name} (bản sửa)` });
        builderRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }} />
    </div>
  );
}

// ── Builder ──────────────────────────────────────────────────────────────────

const PRESETS = [
  { key: "90", label: "90 ngày" },
  { key: "180", label: "6 tháng" },
  { key: "365", label: "12 tháng" },
  { key: "year", label: "Năm nay" },
  { key: "all", label: "Toàn bộ" },
] as const;

function preset(key: (typeof PRESETS)[number]["key"], span: DayRange): DayRange {
  const clip = (from: string) => ({ from: from < span.from ? span.from : from, to: span.to });
  if (key === "all") return span;
  if (key === "year") return clip(`${span.to.slice(0, 4)}-01-01`);
  return clip(addDays(span.to, -Number(key) + 1));
}

function Builder({ type, span, rows, template }: {
  type: string; span: DayRange; rows: StatusDay[];
  template: { from?: string; to?: string; exclude?: DayRange[]; name?: string };
}) {
  const router = useRouter();
  const create = useCreateDataset();
  const [range, setRange] = React.useState<DayRange>(() => {
    const from = template.from && template.from > span.from ? template.from : span.from;
    const to = template.to && template.to < span.to ? template.to : span.to;
    return template.from && template.to && from <= to ? { from, to } : preset("365", span);
  });
  const [excluded, setExcluded] = React.useState<Set<string>>(() => new Set(fromSpans(template.exclude ?? [])));
  const [mode, setMode] = React.useState<"range" | "exclude">("range");
  const [name, setName] = React.useState(template.name ?? "");
  const [desc, setDesc] = React.useState("");
  const [error, setError] = React.useState("");

  const inRange = React.useMemo(() => new Set([...excluded].filter((d) => d >= range.from && d <= range.to)), [excluded, range]);
  const stats = React.useMemo(() => summarize(rows, range, inRange), [rows, range, inRange]);
  const spans = React.useMemo(() => toSpans(inRange), [inRange]);
  const sparse = React.useMemo(() => sparseDays(rows, range, 80).filter((d) => !inRange.has(d)), [rows, range, inRange]);
  const split = splitHoldout(range, 60);
  const suggested = suggestName(range);

  const toggle = React.useCallback((r: DayRange, add: boolean) => setExcluded((prev) => {
    const next = new Set(prev);
    for (const d of eachDay(r)) if (add) next.add(d); else next.delete(d);
    return next;
  }), []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const v = await create.mutateAsync({ name: name.trim() || suggested, description: desc, ...range, exclude: spans });
      toast.success(`Đã lưu phiên bản dữ liệu “${v.name}”`, {
        action: { label: "Huấn luyện ngay", onClick: () => router.push(`/mo-hinh?tab=huan-luyen&type=${type}&data=${encodeURIComponent(v.version)}`) },
      });
      setName(""); setDesc("");
    } catch (err) { setError(errMsg(err)); }
  }

  return (
    <Card>
      <CardHeader title="Tạo phiên bản dữ liệu huấn luyện" icon={<CalendarRange className="h-4 w-4" />}
        desc="Chọn những ngày mô hình được học. Phiên bản được đóng băng khi lưu: số liệu nhà máy gửi lại sau đó không làm thay đổi nó, nên kết quả huấn luyện luôn tái lập được." />
      <CardBody className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Từ ngày" className={RANGE_FIELD}><DatePicker value={range.from} highlight={range} min={span.from} max={span.to} onChange={(v) => v && setRange(setRangeEnd(range, "from", v))} className={RANGE_INPUT} /></Field>
            <Field label="Đến ngày" className={RANGE_FIELD}><DatePicker value={range.to} highlight={range} min={span.from} max={span.to} onChange={(v) => v && setRange(setRangeEnd(range, "to", v))} className={RANGE_INPUT} /></Field>
            <div role="group" aria-label="Khoảng nhanh" className="flex h-10 flex-wrap items-center gap-1">
              {PRESETS.map((p) => {
                const v = preset(p.key, span);
                const on = v.from === range.from && v.to === range.to;
                return <button key={p.key} type="button" aria-pressed={on} onClick={() => setRange(v)}
                  className={cn("h-8 rounded-md px-2.5 text-xs font-medium transition-colors", on ? "bg-brand-weak text-brand-strong" : "text-fg-muted hover:bg-surface-2 hover:text-fg")}>{p.label}</button>;
              })}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="radiogroup" aria-label="Thao tác trên lịch" className="inline-flex rounded-lg border border-border p-0.5 text-xs">
              {([["range", "Chọn khoảng"], ["exclude", "Loại / bỏ loại ngày"]] as const).map(([v, label]) =>
                <button key={v} type="button" role="radio" aria-checked={mode === v} onClick={() => setMode(v)}
                  className={cn("rounded-md px-3 py-1.5 font-medium", mode === v ? "bg-surface-2 text-fg" : "text-fg-muted hover:text-fg")}>{label}</button>)}
            </div>
            <Legend />
          </div>
          <DataCalendar span={span} rows={rows} range={range} excluded={excluded} mode={mode}
            onRange={setRange} onExclude={toggle} />
        </div>

        <form className="min-w-0 space-y-4" onSubmit={save}>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
            <dt className="text-fg-muted">Khoảng</dt><dd className="text-right tabular-nums">{nf.format(stats.days_in_range)} ngày</dd>
            <dt className="text-fg-muted">Có số liệu</dt><dd className="text-right tabular-nums">{nf.format(stats.days_with_data)} ngày</dd>
            <dt className="text-fg-muted">Loại trừ</dt><dd className="text-right tabular-nums">{nf.format(stats.days_excluded)} ngày</dd>
            <dt className="text-fg-muted">Không có số liệu</dt><dd className="text-right tabular-nums">{nf.format(stats.days_missing)} ngày</dd>
            <dt className="text-fg-muted">Độ đủ kỳ ban ngày</dt><dd className="text-right tabular-nums">{stats.coverage_pct.toLocaleString("vi-VN")}%</dd>
            <dt className="text-fg-muted">Kỳ giới hạn công suất</dt><dd className="text-right tabular-nums">{nf.format(stats.curtailed)}</dd>
            <dt className="text-fg-muted">Sản lượng</dt><dd className="text-right tabular-nums">{nf0.format(stats.energy_mwh)} MWh</dd>
          </dl>
          {!split.ok ? <Alert tone="warn">Dưới 90 ngày: không đủ 60 ngày kiểm tra cộng 30 ngày huấn luyện với thiết lập mặc định.</Alert>
            : <p className="text-xs text-fg-muted">Với 60 ngày kiểm tra mặc định: học {fmtDate(split.train.from)} – {fmtDate(split.train.to)}, kiểm tra {fmtDate(split.test.from)} – {fmtDate(split.test.to)}.</p>}
          {spans.length > 0 && <div>
            <p className="mb-1 text-xs font-medium text-fg-muted">Ngày loại trừ</p>
            <ul className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
              {spans.map((s) => <li key={s.from}><button type="button" onClick={() => toggle(s, false)} aria-label={`Bỏ loại trừ ${fmtSpan(s)}`}
                className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-2 py-0.5 text-xs tabular-nums hover:bg-danger-weak">{fmtSpan(s)}<X className="h-3 w-3" /></button></li>)}
            </ul>
          </div>}
          {sparse.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => setExcluded((p) => new Set([...p, ...sparse]))}>
            Loại {nf.format(sparse.length)} ngày thiếu số liệu (độ đủ dưới 80%)
          </Button>}
          <Field label="Tên phiên bản"><Input value={name} maxLength={80} placeholder={suggested} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Ghi chú" hint="Vì sao chọn khoảng này, ví dụ: bỏ tháng bảo trì inverter."><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
          {error && <div role="alert"><Alert>{error}</Alert></div>}
          <Button type="submit" loading={create.isPending} disabled={stats.days_with_data === 0}>Lưu phiên bản dữ liệu</Button>
        </form>
      </CardBody>
    </Card>
  );
}

const fmtSpan = (s: DayRange) => (s.from === s.to ? fmtDate(s.from) : `${fmtDate(s.from).slice(0, 5)} – ${fmtDate(s.to)}`);

// ── The data calendar: one row per month, one cell per day ──────────────────

const LEVELS = [18, 34, 52, 72, 92]; // % of brand colour by energy quintile of the plant's best day

function cellStyle(energy: number, max: number): React.CSSProperties {
  const i = Math.min(LEVELS.length - 1, Math.floor((energy / Math.max(1, max)) * LEVELS.length));
  return { background: `color-mix(in oklab, var(--brand) ${LEVELS[i]}%, var(--surface-2))` };
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted" aria-hidden>
      <span className="inline-flex items-center gap-1">Sản lượng thấp
        {LEVELS.map((l) => <span key={l} className="h-2.5 w-2.5 rounded-[3px]" style={{ background: `color-mix(in oklab, var(--brand) ${l}%, var(--surface-2))` }} />)}cao</span>
      <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-[3px] border border-dashed border-border-strong" />không có số liệu</span>
      <span className="inline-flex items-center gap-1"><span className="cal-excluded h-2.5 w-2.5 rounded-[3px]" />loại trừ</span>
    </div>
  );
}

function DataCalendar({ span, rows, range, excluded, mode, onRange, onExclude }: {
  span: DayRange; rows: StatusDay[]; range: DayRange; excluded: Set<string>; mode: "range" | "exclude";
  onRange: (r: DayRange) => void; onExclude: (r: DayRange, add: boolean) => void;
}) {
  const byDay = React.useMemo(() => new Map(rows.map((r) => [r.day, r])), [rows]);
  const max = React.useMemo(() => rows.reduce((m, r) => Math.max(m, r.energy_mwh), 0), [rows]);
  const months = React.useMemo(() => {
    const out: string[] = [];
    for (let m = span.from.slice(0, 7); m <= span.to.slice(0, 7); m = addDays(`${m}-28`, 7).slice(0, 7)) out.push(m);
    return out;
  }, [span]);
  const [drag, setDrag] = React.useState<{ anchor: string; at: string } | null>(null);
  // Range mode also works by clicks: the first click fixes one end, the second closes the range.
  const [start, setStart] = React.useState<string | null>(null);
  const [hover, setHover] = React.useState<string | null>(null);
  const [prevMode, setPrevMode] = React.useState(mode);
  if (prevMode !== mode) { setPrevMode(mode); setStart(null); } // switching tools drops a half-made range
  const pending = mode === "range" ? start : null;
  const scroller = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, []);

  const live = drag ? order(drag.anchor, drag.at) : null;
  const dragged = !!drag && drag.anchor !== drag.at;
  const shown = mode !== "range" ? range
    : dragged ? live! : pending ? order(pending, drag?.at ?? hover ?? pending) : live ?? range;
  const dayAt = (t: EventTarget | null) => (t instanceof HTMLElement ? t.closest<HTMLElement>("[data-day]")?.dataset.day : undefined);

  React.useEffect(() => {
    if (!drag) return;
    const end = () => {
      const r = order(drag.anchor, drag.at);
      if (mode === "exclude") onExclude(r, !excluded.has(drag.anchor));
      else if (drag.anchor !== drag.at) { onRange(r); setStart(null); }
      else if (pending) { onRange(order(pending, drag.at)); setStart(null); }
      else setStart(drag.at);
      setDrag(null);
    };
    window.addEventListener("pointerup", end);
    return () => window.removeEventListener("pointerup", end);
  }, [drag, mode, excluded, pending, onRange, onExclude]);

  React.useEffect(() => {
    if (!pending) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setStart(null); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [pending]);

  return (
    <div className="space-y-2">
    <p className="text-xs text-fg-muted" aria-live="polite">
      {mode === "exclude" ? "Bấm một ngày để loại hoặc bỏ loại, kéo để áp cho cả đoạn."
        : pending ? <>Ngày đầu: <b className="font-semibold text-fg tabular-nums">{fmtDate(pending)}</b>. Bấm ngày cuối để chốt khoảng, Esc để huỷ.</>
          : "Bấm ngày đầu rồi bấm ngày cuối, hoặc kéo qua các ngày."}
    </p>
    <div ref={scroller} className="max-h-[26rem] overflow-auto rounded-lg border border-border bg-surface p-3"
      aria-label="Lịch dữ liệu: mỗi hàng một tháng, mỗi ô một ngày. Dùng ô Từ ngày / Đến ngày nếu không dùng chuột.">
      <div className="inline-grid select-none gap-y-[3px] [touch-action:none]" style={{ gridTemplateColumns: "4.5rem repeat(31, 1rem)", columnGap: 3 }}
        onPointerDown={(e) => { const d = dayAt(e.target); if (d) { e.preventDefault(); setDrag({ anchor: d, at: d }); } }}
        onPointerMove={(e) => {
          const d = dayAt(document.elementFromPoint(e.clientX, e.clientY));
          if (!drag) { if (pending && d) setHover(d); return; }
          if (d && d !== drag.at) setDrag({ ...drag, at: d });
        }}
        onPointerLeave={() => setHover(null)}>
        <span />
        {Array.from({ length: 31 }, (_, i) => <span key={i} className="text-center text-[10px] tabular-nums text-fg-subtle">{(i + 1) % 5 === 0 || i === 0 ? i + 1 : ""}</span>)}
        {months.map((m) => {
          const last = Number(addDays(`${addDays(`${m}-28`, 7).slice(0, 7)}-01`, -1).slice(8));
          return <React.Fragment key={m}>
            <span className="pr-2 text-right text-xs leading-4 tabular-nums text-fg-muted">T{m.slice(5)}/{m.slice(0, 4)}</span>
            {Array.from({ length: 31 }, (_, i) => {
              const day = `${m}-${String(i + 1).padStart(2, "0")}`;
              if (i >= last || day < span.from || day > span.to) return <span key={i} />;
              const s = byDay.get(day);
              const has = !!s && s.n_observed > 0;
              const out = day < shown.from || day > shown.to;
              const exc = excluded.has(day) || (!!live && mode === "exclude" && day >= live.from && day <= live.to && !excluded.has(drag!.anchor));
              const unexc = !!live && mode === "exclude" && excluded.has(drag!.anchor) && day >= live.from && day <= live.to;
              return <span key={i} data-day={day}
                title={`${fmtDate(day)}: ${has ? `${nf0.format(s!.energy_mwh)} MWh, độ đủ ${nf0.format(s!.completeness_pct)}%` : "không có số liệu"}${excluded.has(day) ? " · loại trừ" : ""}`}
                className={cn("h-4 w-4 cursor-pointer rounded-[3px] transition-opacity",
                  !has && "border border-dashed border-border-strong",
                  exc && !unexc && "cal-excluded",
                  out && "opacity-25",
                  (day === shown.from || day === shown.to || day === pending) && "ring-2 ring-brand-strong ring-offset-1 ring-offset-surface")}
                style={has && !(exc && !unexc) ? cellStyle(s!.energy_mwh, max) : undefined} />;
            })}
          </React.Fragment>;
        })}
      </div>
    </div>
    </div>
  );
}

const order = (a: string, b: string): DayRange => (a < b ? { from: a, to: b } : { from: b, to: a });

// ── Versions ─────────────────────────────────────────────────────────────────

function RangeBar({ spec, span }: { spec: DayRange; span: DayRange | null }) {
  if (!span) return null;
  const total = dayCount(span);
  const left = Math.max(0, dayCount({ from: span.from, to: spec.from }) - 1) / total * 100;
  const width = Math.max(1.5, (dayCount(spec) / total) * 100);
  return <div className="relative mt-1 h-1.5 w-40 rounded-full bg-surface-2" aria-hidden>
    <div className="absolute inset-y-0 rounded-full bg-brand" style={{ left: `${Math.min(left, 98.5)}%`, width: `${Math.min(width, 100 - left)}%` }} />
  </div>;
}

function VersionList({ type, span, onTemplate }: { type: string; span: DayRange | null; onTemplate: (d: DatasetVersion) => void }) {
  const q = useDatasetVersions();
  const del = useDeleteDataset();
  const [who, setWho] = React.useState<"user" | "system" | "all">("user");
  const { state, dispatch } = useTableState({ pageSize: 10, sortKey: "created_at", sortDir: "desc" }, "mo-hinh:datasets:v2");
  const all = q.data?.rows ?? NO_DATASETS;
  const texts = React.useMemo(() => new Map(all.map((d) => [d.version, searchText([d.name, d.description, d.version, fmtDate(d.spec.from), fmtDate(d.spec.to)])])), [all]);
  const search = React.useDeferredValue(state.search);
  const rows = all.filter((d) => (who === "all" || (who === "system") === (d.created_by === "system")) && matchesSearch(texts.get(d.version) ?? "", search));
  const cols: Column<DatasetVersion>[] = [
    { key: "name", header: "Phiên bản", sortable: true, render: (d) => <div className="min-w-44">
      <p className="font-medium">{d.name}</p>
      {d.description && <p className="text-xs text-fg-muted">{d.description}</p>}
      <p className="font-mono text-[11px] text-fg-subtle">{d.version}</p>
    </div> },
    { key: "__range", header: "Khoảng ngày", render: (d) => <div className="text-xs tabular-nums">
      {fmtDate(d.spec.from)} – {fmtDate(d.spec.to)}
      <RangeBar spec={d.spec} span={span} />
      {d.spec.exclude.length > 0 && <p className="mt-1 text-fg-muted">trừ {nf.format(d.stats.days_excluded)} ngày</p>}
    </div> },
    { key: "__data", header: "Số liệu", className: "text-xs tabular-nums", render: (d) => <>
      {nf.format(d.stats.days_with_data)} ngày · {nf0.format(d.stats.energy_mwh)} MWh
      <p className="text-fg-muted">độ đủ {d.stats.coverage_pct.toLocaleString("vi-VN")}%</p>
    </> },
    { key: "__models", header: "Mô hình đã học", render: (d) => d.models.length === 0 ? <span className="text-xs text-fg-subtle">chưa có</span>
      : <div className="flex max-w-56 flex-wrap gap-1">{d.models.map((m) => <Badge key={m.version} tone={STAGE[m.stage]?.tone} title={m.version}>{m.forecast_type} · {STAGE[m.stage]?.label ?? m.stage}</Badge>)}</div> },
    { key: "created_at", header: "Tạo lúc", sortable: true, render: (d) => <span className="text-xs tabular-nums text-fg-muted">{fmtDateTime(d.created_at).slice(0, 16)}<br />{d.created_by === "system" ? "hệ thống" : "người dùng"}</span> },
    { key: "__act", header: "", render: (d) => <div className="flex flex-col items-start gap-1 text-xs">
      <Link className="whitespace-nowrap font-medium underline" href={`/mo-hinh?tab=huan-luyen&type=${type}&data=${encodeURIComponent(d.version)}`}>Huấn luyện {type}</Link>
      <button type="button" className="whitespace-nowrap text-fg-muted underline hover:text-fg" onClick={() => onTemplate(d)}>Sửa thành bản mới</button>
      {d.models.length === 0 && <button type="button" className="inline-flex items-center gap-1 text-fg-muted hover:text-danger" disabled={del.isPending}
        onClick={async () => {
          if (!window.confirm(`Xoá phiên bản dữ liệu “${d.name}”?`)) return;
          try { await del.mutateAsync(d.version); toast.success(`Đã xoá “${d.name}”`); } catch (e) { toast.error(errMsg(e)); }
        }}><Trash2 className="h-3 w-3" />Xoá</button>}
    </div> },
  ];
  return (
    <Card>
      <CardHeader title="Các phiên bản dữ liệu" icon={<Database className="h-4 w-4" />}
        desc="Mỗi phiên bản là một lựa chọn ngày đã đóng băng. Phiên bản do hệ thống tạo là dữ liệu của các lượt huấn luyện định kỳ. Phiên bản đã có mô hình học thì không xoá được." />
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1"><SearchInput value={state.search} onChange={(search) => dispatch({ type: "SET_SEARCH", search })} placeholder="Tìm theo tên, ghi chú, mã, ngày…" /></div>
          <Field label="Người tạo"><Select value={who} onChange={(e) => { setWho(e.target.value as typeof who); dispatch({ type: "SET_PAGE", page: 1 }); }}>
            <option value="user">Người dùng</option><option value="system">Hệ thống</option><option value="all">Tất cả</option>
          </Select></Field>
        </div>
        {q.isError ? <Alert>Không tải được phiên bản dữ liệu. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert>
          : q.isPending ? <Skeleton className="h-40 w-full" />
            : rows.length === 0 ? <EmptyState title={all.length ? "Không có phiên bản khớp bộ lọc" : "Chưa có phiên bản dữ liệu"} hint="Chọn khoảng ngày trên lịch ở trên rồi lưu." />
              : <DataTable columns={cols} rows={pageRows(rows, state)} keyField="version" sortKey={state.sortKey} sortDir={state.sortDir}
                onSort={(key) => dispatch({ type: "SET_SORT", key })} page={tablePage(rows.length, state)} pageSize={state.pageSize} total={rows.length}
                onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />}
      </CardBody>
    </Card>
  );
}
