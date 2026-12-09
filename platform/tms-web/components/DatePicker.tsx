"use client";
// dd/MM/yyyy (+ HH:mm) picker. Value stays ISO ("yyyy-MM-dd" or "yyyy-MM-ddTHH:mm")
// so query params are unchanged; native <input type=date> follows browser locale, hence this.
import * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Input, Select } from "@/lib/ui";
import { todayISO } from "@/lib/datetime";
import { cn } from "@/lib/utils";

const DOW = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const pad = (n: number) => String(n).padStart(2, "0");

export function toVN(v: string): string {
  if (!v) return "";
  return `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)}${v.length > 10 ? " " + v.slice(11, 16) : ""}`;
}

/** "28/10/2026" or "28/10/2026 19:30" → ISO; null if not a real date. */
export function parseVN(s: string, withTime: boolean): string | null {
  const m = s.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (!m) return null;
  const [, d, mo, y, h = "0", mi = "0"] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d));
  if (dt.getUTCDate() !== +d || dt.getUTCMonth() !== +mo - 1 || +h > 23 || +mi > 59) return null;
  const date = `${y}-${pad(+mo)}-${pad(+d)}`;
  return withTime ? `${date}T${pad(+h)}:${pad(+mi)}` : date;
}

export function DatePicker({ value, onChange, withTime = false, stepMin = 30, disabled, className }: {
  value: string; onChange: (v: string) => void;
  withTime?: boolean; stepMin?: number; disabled?: boolean; className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => ({ y: +(value || todayISO()).slice(0, 4), m: +(value || todayISO()).slice(5, 7) - 1 }));
  const box = useRef<HTMLDivElement>(null);
  const calendar = useRef<HTMLDivElement>(null);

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
  }, [open, view]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const date = value.slice(0, 10);
  const time = withTime ? value.slice(11, 16) || "00:00" : "";
  const emit = (d: string, t = time) => onChange(withTime ? `${d}T${t}` : d);

  function commit() {
    if (draft == null) return;
    const v = parseVN(draft, withTime);
    if (v) onChange(v);
    setDraft(null);
  }

  function toggle() {
    if (!open && date) setView({ y: +date.slice(0, 4), m: +date.slice(5, 7) - 1 });
    setOpen(!open);
  }

  const shift = (k: number) => setView(({ y, m }) => ({ y: y + Math.floor((m + k) / 12), m: (m + k + 12) % 12 }));
  const lead = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7;
  const nDays = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const today = todayISO();
  const times = withTime ? Array.from({ length: (24 * 60) / stepMin }, (_, i) => `${pad(Math.floor((i * stepMin) / 60))}:${pad((i * stepMin) % 60)}`) : [];

  return (
    <div ref={box} className={cn("relative", withTime ? "w-48" : "w-40", className)}>
      <Input
        value={draft ?? toVN(value)}
        placeholder={withTime ? "dd/mm/yyyy hh:mm" : "dd/mm/yyyy"}
        inputMode="numeric"
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
        aria-invalid={draft != null && !parseVN(draft, withTime)}
        className="w-full pr-10 tabular-nums aria-[invalid=true]:border-danger"
      />
      <button
        type="button" onClick={toggle} disabled={disabled} aria-label="Mở lịch" aria-expanded={open}
        className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-50"
      >
        <CalendarDays className="h-4 w-4" />
      </button>
      {open && (
        <div ref={calendar} role="dialog" aria-label="Chọn ngày" className="absolute left-0 top-full z-50 mt-1.5 w-64 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-border bg-surface p-3 text-fg shadow-[var(--shadow-lg)]">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => shift(-1)} aria-label="Tháng trước" className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-surface-2"><ChevronLeft className="h-4 w-4" /></button>
            <span className="text-sm font-semibold tabular-nums">Tháng {view.m + 1}/{view.y}</span>
            <button type="button" onClick={() => shift(1)} aria-label="Tháng sau" className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-surface-2"><ChevronRight className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center">
            {DOW.map((d) => <span key={d} className="py-1 text-xs font-medium text-fg-subtle">{d}</span>)}
            {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
            {Array.from({ length: nDays }, (_, i) => {
              const d = `${view.y}-${pad(view.m + 1)}-${pad(i + 1)}`;
              const sel = d === date;
              return (
                <button
                  key={d} type="button" aria-label={toVN(d)} aria-pressed={sel}
                  onClick={() => { emit(d); setDraft(null); if (!withTime) setOpen(false); }}
                  className={cn("h-8 rounded-md text-sm tabular-nums transition-colors",
                    sel ? "bg-brand font-semibold text-brand-fg" : "hover:bg-surface-2",
                    !sel && d === today && "ring-1 ring-inset ring-brand")}
                >
                  {i + 1}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
            {withTime ? (
              <Select aria-label="Giờ" value={time} onChange={(e) => { if (date) emit(date, e.target.value); }} className="h-8 flex-1 tabular-nums">
                {!times.includes(time) && <option value={time}>{time}</option>}
                {times.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            ) : (
              <button type="button" onClick={() => { emit(today); setOpen(false); }} className="text-sm font-medium text-brand-strong hover:underline">Hôm nay</button>
            )}
            <button type="button" onClick={() => setOpen(false)} className="text-sm text-fg-muted hover:text-fg">Đóng</button>
          </div>
        </div>
      )}
    </div>
  );
}
