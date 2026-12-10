"use client";
// dd/MM/yyyy (+ HH:mm) picker. Value stays ISO ("yyyy-MM-dd" or "yyyy-MM-ddTHH:mm")
// so query params are unchanged; native <input type=date> follows browser locale, hence this.
import * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Input, Select } from "@/lib/ui";
import { todayISO } from "@/lib/datetime";
import { cn } from "@/lib/utils";

const DOW = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const pad = (n: number) => String(n).padStart(2, "0");

export function toVN(v: string): string {
  if (!v) return "";
  return `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)}${v.length > 10 ? " " + v.slice(11, 16) : ""}`;
}

/** "28/10/2026", "28-10-2026", "28.10.2026", "28102026" (+ " 19:30") → ISO; null if not a real date. */
export function parseVN(s: string, withTime: boolean): string | null {
  const m = s.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s+(\d{1,2})[:h]?(\d{2}))?$/)
    ?? s.trim().match(/^(\d{2})(\d{2})(\d{4})(?:\s+(\d{1,2})[:h]?(\d{2}))?$/);
  if (!m) return null;
  const [, d, mo, y, h = "0", mi = "0"] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d));
  if (dt.getUTCDate() !== +d || dt.getUTCMonth() !== +mo - 1 || +h > 23 || +mi > 59) return null;
  const date = `${y}-${pad(+mo)}-${pad(+d)}`;
  return withTime ? `${date}T${pad(+h)}:${pad(+mi)}` : date;
}

type Level = "day" | "month" | "year";

const monthStart = (iso: string) => ({ y: +iso.slice(0, 4), m: +iso.slice(5, 7) - 1 });
const isoOf = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** Move an ISO date by days, keeping it a plain calendar date. */
function shiftDay(iso: string, days: number) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Same day of another month, clamped (31/01 + 1 month → 28/02). */
function shiftMonth(iso: string, months: number) {
  const { y, m } = monthStart(iso);
  const t = new Date(Date.UTC(y, m + months, 1));
  const ty = t.getUTCFullYear(), tm = t.getUTCMonth();
  return isoOf(ty, tm, Math.min(+iso.slice(8, 10), daysIn(ty, tm)));
}

/**
 * Click the field or the icon to open. Header: click "Tháng m, yyyy" to pick a month, then the
 * year to pick a year. Arrow keys move the focused day (±1 / ±7), PageUp/PageDown change month,
 * Enter picks, Escape closes. `highlight` shades a range (the other end of a range picker).
 */
export function DatePicker({ value, onChange, withTime = false, stepMin = 30, disabled, className, highlight, min, max }: {
  value: string; onChange: (v: string) => void;
  withTime?: boolean; stepMin?: number; disabled?: boolean; className?: string;
  highlight?: { from: string; to: string };
  /** Inclusive yyyy-MM-dd bounds: days outside are disabled and typed dates are clamped. */
  min?: string; max?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<Level>("day");
  const [focus, setFocus] = useState(() => (value || todayISO()).slice(0, 10));
  const box = useRef<HTMLDivElement>(null);
  const calendar = useRef<HTMLDivElement>(null);
  const view = monthStart(focus);

  useLayoutEffect(() => {
    if (!open) return;
    function placeCalendar() {
      if (!box.current || !calendar.current) return;
      const anchor = box.current.getBoundingClientRect();
      const popup = calendar.current;
      const viewportWidth = document.documentElement.clientWidth;
      const below = window.innerHeight - anchor.bottom - 14;
      const above = anchor.top - 14;
      const placeAbove = below < popup.scrollHeight + 2 && above > below;
      popup.style.left = `${Math.max(8, Math.min(anchor.left, viewportWidth - popup.offsetWidth - 8)) - anchor.left}px`;
      popup.style.top = placeAbove ? "auto" : "100%";
      popup.style.bottom = placeAbove ? "calc(100% + 6px)" : "auto";
      popup.style.maxHeight = `${Math.max(0, placeAbove ? above : below)}px`;
    }
    placeCalendar();
    window.addEventListener("resize", placeCalendar);
    return () => window.removeEventListener("resize", placeCalendar);
  }, [open, level, focus]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // Keyboard focus follows the focused day while the grid has focus.
  useEffect(() => {
    if (!open || level !== "day" || !calendar.current?.contains(document.activeElement)) return;
    calendar.current.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus();
  }, [open, level, focus]);

  const date = value.slice(0, 10);
  const time = withTime ? value.slice(11, 16) || "00:00" : "";
  const emit = (d: string, t = time) => onChange(withTime ? `${d}T${t}` : d);
  const today = todayISO();
  const outside = (d: string) => (!!min && d < min) || (!!max && d > max);
  const clamp = (d: string) => (min && d < min ? min : max && d > max ? max : d);

  function commit() {
    if (draft == null) return;
    const v = parseVN(draft, withTime);
    if (v) { const d = clamp(v.slice(0, 10)); onChange(v.length > 10 ? d + v.slice(10) : d); setFocus(d); }
    setDraft(null);
  }

  function show() {
    if (open) return;
    setFocus(date || today);
    setLevel("day");
    setOpen(true);
  }

  function pick(d: string) {
    emit(d);
    setDraft(null);
    setFocus(d);
    if (!withTime) setOpen(false);
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") { e.stopPropagation(); setOpen(false); box.current?.querySelector("input")?.focus(); return; }
    if (level !== "day" || (e.target as HTMLElement).tagName === "INPUT") return; // arrows in the field move the caret
    const move: Record<string, () => string> = {
      ArrowLeft: () => shiftDay(focus, -1), ArrowRight: () => shiftDay(focus, 1),
      ArrowUp: () => shiftDay(focus, -7), ArrowDown: () => shiftDay(focus, 7),
      PageUp: () => shiftMonth(focus, e.shiftKey ? -12 : -1), PageDown: () => shiftMonth(focus, e.shiftKey ? 12 : 1),
      Home: () => shiftDay(focus, -((new Date(`${focus}T00:00:00Z`).getUTCDay() + 6) % 7)),
      End: () => shiftDay(focus, 6 - ((new Date(`${focus}T00:00:00Z`).getUTCDay() + 6) % 7)),
    };
    if (move[e.key]) { e.preventDefault(); setFocus(move[e.key]()); }
  }

  const step = (k: number) => setFocus(level === "day" ? shiftMonth(focus, k) : level === "month" ? shiftMonth(focus, 12 * k) : shiftMonth(focus, 144 * k));
  const lead = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7;
  const nDays = daysIn(view.y, view.m);
  const decade = view.y - (view.y % 12);
  const times = withTime ? Array.from({ length: (24 * 60) / stepMin }, (_, i) => `${pad(Math.floor((i * stepMin) / 60))}:${pad((i * stepMin) % 60)}`) : [];
  const [lo, hi] = highlight && date ? [highlight.from < date ? highlight.from : date, highlight.to > date ? highlight.to : date] : ["", ""];
  const title = level === "day" ? `Tháng ${view.m + 1}, ${view.y}` : level === "month" ? `Năm ${view.y}` : `${decade}–${decade + 11}`;
  const cell = "flex items-center justify-center rounded-md text-sm tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand";

  return (
    <div ref={box} className={cn("relative", withTime ? "w-48" : "w-40", className)} onKeyDown={open ? onKey : undefined}>
      <Input
        value={draft ?? toVN(value)}
        placeholder={withTime ? "dd/mm/yyyy hh:mm" : "dd/mm/yyyy"}
        inputMode="numeric"
        disabled={disabled}
        onClick={show}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); commit(); }
          if (e.key === "ArrowDown" && !open) { e.preventDefault(); show(); }
        }}
        aria-invalid={draft != null && !parseVN(draft, withTime)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="w-full pr-10 tabular-nums aria-[invalid=true]:border-danger"
      />
      <button
        type="button" onClick={() => (open ? setOpen(false) : show())} disabled={disabled} aria-label={open ? "Đóng lịch" : "Mở lịch"} aria-expanded={open}
        className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-50"
      >
        <CalendarDays className="h-4 w-4" />
      </button>
      {open && (
        <div ref={calendar} role="dialog" aria-label="Chọn ngày" className="absolute left-0 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-surface p-3 font-normal text-fg shadow-[var(--shadow-lg)]">
          <div className="mb-2 flex items-center justify-between gap-1">
            <button type="button" onClick={() => step(-1)} aria-label={level === "day" ? "Tháng trước" : level === "month" ? "Năm trước" : "12 năm trước"} className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-surface-2"><ChevronLeft className="h-4 w-4" /></button>
            <button
              type="button" disabled={level === "year"} onClick={() => setLevel(level === "day" ? "month" : "year")}
              aria-label={level === "day" ? "Chọn tháng" : "Chọn năm"}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-md px-2 text-sm font-semibold tabular-nums hover:bg-surface-2 disabled:hover:bg-transparent"
            >
              {title}
              {level !== "year" && <ChevronDown className="h-3.5 w-3.5 text-fg-subtle" />}
            </button>
            <button type="button" onClick={() => step(1)} aria-label={level === "day" ? "Tháng sau" : level === "month" ? "Năm sau" : "12 năm sau"} className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-surface-2"><ChevronRight className="h-4 w-4" /></button>
          </div>

          {level === "day" && (
            <div role="grid" aria-label={title} className="grid grid-cols-7 gap-y-0.5 text-center">
              {DOW.map((d) => <span key={d} role="columnheader" className="py-1 text-xs font-medium text-fg-subtle">{d}</span>)}
              {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
              {Array.from({ length: nDays }, (_, i) => {
                const d = isoOf(view.y, view.m, i + 1);
                const sel = d === date;
                const inRange = lo !== "" && d > lo && d < hi;
                const end = lo !== "" && !sel && (d === lo || d === hi);
                return (
                  <button
                    key={d} type="button" data-day={d} tabIndex={d === focus ? 0 : -1}
                    aria-label={toVN(d)} aria-pressed={sel} aria-current={d === today ? "date" : undefined}
                    onClick={() => pick(d)} onFocus={() => setFocus(d)} disabled={outside(d)}
                    className={cn(cell, "h-8 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent",
                      sel ? "bg-brand font-semibold text-brand-fg"
                        : end ? "bg-brand-weak font-semibold text-brand-strong"
                        : inRange ? "rounded-none bg-brand-weak/50 hover:bg-surface-2" : "hover:bg-surface-2",
                      !sel && d === today && "ring-1 ring-inset ring-brand")}
                  >
                    {i + 1}
                  </button>
                );
              })}
            </div>
          )}

          {level === "month" && (
            <div className="grid grid-cols-3 gap-1">
              {Array.from({ length: 12 }, (_, m) => {
                const cur = date && +date.slice(0, 4) === view.y && +date.slice(5, 7) === m + 1;
                return (
                  <button key={m} type="button" aria-pressed={!!cur}
                    onClick={() => { setFocus(isoOf(view.y, m, Math.min(+focus.slice(8, 10), daysIn(view.y, m)))); setLevel("day"); }}
                    className={cn(cell, "h-11", cur ? "bg-brand font-semibold text-brand-fg" : m === view.m ? "bg-surface-2" : "hover:bg-surface-2")}>
                    Tháng {m + 1}
                  </button>
                );
              })}
            </div>
          )}

          {level === "year" && (
            <div className="grid grid-cols-3 gap-1">
              {Array.from({ length: 12 }, (_, i) => {
                const y = decade + i;
                const cur = date && +date.slice(0, 4) === y;
                return (
                  <button key={y} type="button" aria-pressed={!!cur}
                    onClick={() => { setFocus(shiftMonth(focus, (y - view.y) * 12)); setLevel("month"); }}
                    className={cn(cell, "h-11", cur ? "bg-brand font-semibold text-brand-fg" : y === view.y ? "bg-surface-2" : "hover:bg-surface-2",
                      y === +today.slice(0, 4) && !cur && "ring-1 ring-inset ring-brand")}>
                    {y}
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
            {withTime ? (
              <Select aria-label="Giờ" value={time} onChange={(e) => { if (date) emit(date, e.target.value); }} className="h-8 flex-1 tabular-nums">
                {!times.includes(time) && <option value={time}>{time}</option>}
                {times.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            ) : (
              <button type="button" onClick={() => pick(today)} disabled={outside(today)} className="text-sm font-medium text-brand-strong hover:underline disabled:invisible">Hôm nay</button>
            )}
            <button type="button" onClick={() => setOpen(false)} className="text-sm text-fg-muted hover:text-fg">Đóng</button>
          </div>
        </div>
      )}
    </div>
  );
}
