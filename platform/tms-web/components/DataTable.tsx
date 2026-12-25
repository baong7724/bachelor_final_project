"use client";
import * as React from "react";
import { ChevronLeft, ChevronRight, ChevronsUpDown, ChevronUp, ChevronDown, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card, Field, Select, inputCls } from "@/lib/ui";
import { DatePicker } from "@/components/DatePicker";
import { RANGE_PRESETS, rangePreset, setRangeEnd } from "@/lib/datetime";

// ── Types ───────────────────────────────────────────────────────────────────
export type Column<T=unknown> = {
  key: string;
  header: string;
  sortable?: boolean;
  className?: string;
  // render cell value; fallback là String(row[key])
  render?: (row: T, index: number) => React.ReactNode;
  // accessor for sorting
  accessor?: (row: T) => string | number | null | undefined;
};

// ── DataTable ───────────────────────────────────────────────────────────────
type Props<T> = {
  columns: Column<T>[];
  rows: T[];
  keyField: string; // field dùng làm React key
  sortKey: string | null;
  sortDir: "asc" | "desc";
  onSort: (key: string) => void;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  loading?: boolean;
  emptyText?: string;
  // responsive: card view dưới breakpoint
  cardRender?: (row: T) => React.ReactNode;
};

export function DataTable<T extends Record<string, unknown>>({
  // T may be any; columns handle render
  columns, rows, keyField, sortKey, sortDir, onSort,
  page, pageSize, total, onPageChange, onPageSizeChange,
  loading, emptyText = "Không có dữ liệu", cardRender,
}: Props<T>) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <>
      {/* Desktop table */}
      <Card className="hidden overflow-hidden md:block">
        <div className="scroll-thin overflow-auto">
          <table className="w-full text-sm">
            <thead className="bg-surface-2">
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    className={cn(
                      "whitespace-nowrap px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wide text-fg-muted",
                      col.sortable && "cursor-pointer select-none hover:text-fg",
                      col.className,
                    )}
                    onClick={() => col.sortable && onSort(col.key)}
                    aria-sort={col.sortable ? (sortKey === col.key ? (sortDir === "asc" ? "ascending" : "descending") : "none") : undefined}
                  >
                    <span className="inline-flex items-center gap-1">
                      {col.header}
                      {col.sortable && (
                        sortKey === col.key
                          ? (sortDir === "asc" ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />)
                          : <ChevronsUpDown className="h-3.5 w-3.5 opacity-40" />
                      )}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr><td colSpan={columns.length} className="px-4 py-10 text-center text-fg-muted">Đang tải…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={columns.length} className="px-4 py-10 text-center text-fg-muted">{emptyText}</td></tr>
              ) : (
                rows.map((row, i) => (
                  <tr key={String(row[keyField] ?? i)} className="hover:bg-surface-2/60">
                    {columns.map((col) => (
                      <td key={col.key} className={cn("px-4 py-2.5", col.className)}>
                        {col.render ? col.render(row, i) : String((row as Record<string, unknown>)[col.key] ?? "—")}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar page={page} totalPages={totalPages} total={total} pageSize={pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />
      </Card>

      {/* Mobile cards */}
      <div className="space-y-3 md:hidden">
        {loading ? (
          <Card className="p-6 text-center text-sm text-fg-muted">Đang tải…</Card>
        ) : rows.length === 0 ? (
          <Card className="p-6 text-center text-sm text-fg-muted">{emptyText}</Card>
        ) : cardRender ? (
          rows.map((row, i) => <div key={String(row[keyField] ?? i)}>{cardRender(row)}</div>)
        ) : (
          rows.map((row, i) => (
            <Card key={String(row[keyField] ?? i)} className="p-4">
              <dl className="space-y-1.5">
                {columns.map((col) => (
                  <div key={col.key} className="flex justify-between gap-2 text-sm">
                    <dt className="text-fg-muted">{col.header}</dt>
                    <dd className="text-right font-medium tabular-nums">
                      {col.render ? col.render(row, i) : String((row as Record<string, unknown>)[col.key] ?? "—")}
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>
          ))
        )}
        <Card className="p-3">
          <PaginationBar page={page} totalPages={totalPages} total={total} pageSize={pageSize} onPageChange={onPageChange} onPageSizeChange={onPageSizeChange} />
        </Card>
      </div>
    </>
  );
}

function PaginationBar({ page, totalPages, total, pageSize, onPageChange, onPageSizeChange }: {
  page: number; totalPages: number; total: number; pageSize: number;
  onPageChange: (p: number) => void; onPageSizeChange?: (s: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
      <span className="text-fg-muted">
        {total === 0 ? "0 bản ghi" : <>Hiển thị <span className="font-medium text-fg">{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}</span> / {total}</>}
      </span>
      <div className="flex items-center gap-2">
        {onPageSizeChange && (
          <Select
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            aria-label="Số dòng mỗi trang"
            className="h-8 rounded-md pl-2.5"
          >
            {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n}/trang</option>)}
          </Select>
        )}
        <button
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border disabled:opacity-40"
          aria-label="Trang trước"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="tabular-nums text-sm">{page} / {totalPages}</span>
        <button
          onClick={() => onPageChange(page + 1)}
          disabled={page >= totalPages}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border disabled:opacity-40"
          aria-label="Trang sau"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

// ── Search input ────────────────────────────────────────────────────────────
/** Same height and border as the other fields, so it lines up with selects and date fields in one row. */
export function SearchInput({ value, onChange, placeholder = "Tìm kiếm…", label }: {
  value: string; onChange: (v: string) => void; placeholder?: string;
  /** Read by screen readers; the placeholder alone disappears once typing starts. */
  label?: string;
}) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && value) { e.preventDefault(); onChange(""); } }}
        placeholder={placeholder}
        aria-label={label ?? placeholder.replace(/…$/, "")}
        autoComplete="off"
        spellCheck={false}
        className={cn(inputCls, "w-full pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden")}
      />
      {value && (
        <button type="button" onClick={() => onChange("")} className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="Xoá nội dung tìm kiếm">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

// ── Date range picker (ISO values, dd/MM/yyyy display) ─────────────────────
/** On a phone the two dates share one row at equal width; from sm up they keep the usual field width. */
export const RANGE_FIELD = "min-w-[9.5rem] flex-1 sm:flex-none";
export const RANGE_INPUT = "w-full sm:w-40";

/** Keeps from ≤ to (editing one end drags the other); `end` adds quick ranges counted back from it. */
export function DateRangePicker({ from, to, onChange, end }: {
  from: string; to: string;
  onChange: (v: { from: string; to: string }) => void;
  end?: string;
}) {
  const r = { from, to };
  return (
    <>
      <Field label="Từ ngày" className={RANGE_FIELD}><DatePicker value={from} highlight={r} onChange={(v) => onChange(setRangeEnd(r, "from", v))} className={RANGE_INPUT} /></Field>
      <Field label="Đến ngày" className={RANGE_FIELD}><DatePicker value={to} highlight={r} onChange={(v) => onChange(setRangeEnd(r, "to", v))} className={RANGE_INPUT} /></Field>
      {end && (
        <div role="group" aria-label="Khoảng nhanh" className="flex h-10 flex-wrap items-center gap-1">
          {RANGE_PRESETS.map((p) => {
            const v = rangePreset(p.key, end);
            const on = v.from === from && v.to === to;
            return (
              <button key={p.key} type="button" aria-pressed={on} onClick={() => onChange(v)}
                className={cn("h-8 rounded-md px-2.5 text-xs font-medium transition-colors",
                  on ? "bg-brand-weak text-brand-strong" : "text-fg-muted hover:bg-surface-2 hover:text-fg")}>
                {p.label}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

// ── Filter bar shell ────────────────────────────────────────────────────────
export function FilterBar({ children, onReset }: { children: React.ReactNode; onReset?: () => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-3">
      {children}
      {onReset && (
        <button onClick={onReset} className="ml-auto h-10 text-sm text-fg-muted hover:text-fg hover:underline">
          Đặt lại
        </button>
      )}
    </div>
  );
}
