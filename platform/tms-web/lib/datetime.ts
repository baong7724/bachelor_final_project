// lib/datetime.ts — Chuẩn VN: Asia/Ho_Chi_Minh, dd/MM/yyyy HH:mm:ss
// BE trả ISO UTC (…Z) hoặc timestamptz; FE phải luôn hiển thị theo giờ VN.

export const VN_TZ = "Asia/Ho_Chi_Minh";
export const VN_LOCALE = "vi-VN";

// ── Formatters (cache, tránh tạo mới mỗi render) ────────────────────────────
const dtfDateTime = new Intl.DateTimeFormat(VN_LOCALE, {
  timeZone: VN_TZ,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const dtfDate = new Intl.DateTimeFormat(VN_LOCALE, {
  timeZone: VN_TZ,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
const dtfDateShort = new Intl.DateTimeFormat(VN_LOCALE, {
  timeZone: VN_TZ,
  day: "2-digit",
  month: "2-digit",
});
const dtfTime = new Intl.DateTimeFormat(VN_LOCALE, {
  timeZone: VN_TZ,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const dtfTimeSec = new Intl.DateTimeFormat(VN_LOCALE, {
  timeZone: VN_TZ,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const dtfMonthYear = new Intl.DateTimeFormat(VN_LOCALE, {
  timeZone: VN_TZ,
  month: "2-digit",
  year: "numeric",
});
const dtfISODate = new Intl.DateTimeFormat("en-CA", {
  timeZone: VN_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dtfWeekday = new Intl.DateTimeFormat(VN_LOCALE, {
  timeZone: VN_TZ,
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
});

// ── Helpers ─────────────────────────────────────────────────────────────────
function toDate(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ── Public API ──────────────────────────────────────────────────────────────

/** dd/MM/yyyy HH:mm:ss (giờ VN). Dùng cho timestamp chi tiết. */
export function fmtDateTime(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  if (!d) return "—";
  const p: Record<string, string> = {};
  for (const x of dtfDateTime.formatToParts(d)) p[x.type] = x.value;
  return `${p.day}/${p.month}/${p.year} ${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}`;
}

/** dd/MM/yyyy */
export function fmtDate(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  return d ? dtfDate.format(d) : "—";
}

/** dd/MM */
export function fmtDateShort(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  return d ? dtfDateShort.format(d) : "—";
}

/** HH:mm */
export function fmtTime(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  return d ? dtfTime.format(d) : "—";
}

/** HH:mm:ss */
export function fmtTimeSec(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  return d ? dtfTimeSec.format(d) : "—";
}

/** MM/yyyy */
export function fmtMonthYear(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  return d ? dtfMonthYear.format(d) : "—";
}

/** T2, 30/09 — weekday + date */
export function fmtWeekdayDate(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  return d ? dtfWeekday.format(d) : "—";
}

/** yyyy-MM-dd theo giờ VN — dùng cho input[type=date] và query param. */
export function toISODate(v: string | Date): string {
  const d = toDate(v);
  return d ? dtfISODate.format(d) : "";
}

/** yyyy-MM-dd hiện tại theo giờ VN */
export function todayISO(): string {
  return dtfISODate.format(new Date());
}

/** Trừ/cộng N ngày theo giờ VN, trả yyyy-MM-dd */
export function addDaysISO(baseISO: string, deltaDays: number): string {
  // Parse theo VN (tránh lệch UTC)
  const [y, m, d] = baseISO.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dtfISODate.format(dt);
}

/** Đặt một đầu của khoảng ngày; đầu còn lại bị kéo theo nếu không còn from <= to. */
export function setRangeEnd(r: { from: string; to: string }, end: "from" | "to", v: string) {
  if (!v) return { ...r, [end]: v };
  return end === "from" ? { from: v, to: r.to && r.to < v ? v : r.to } : { from: r.from && r.from > v ? v : r.from, to: v };
}

/** Khoảng mặc định cho filter: 7 ngày gần nhất */
export function defaultRangeISO(): { from: string; to: string } {
  const to = todayISO();
  return { from: addDaysISO(to, -7), to };
}

/** Parse yyyy-MM-dd (VN) -> Date 00:00 VN -> ISO UTC string cho API */
export function isoDateToUTCStart(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  // 00:00 VN = 17:00 UTC hôm trước
  const utc = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
  // Trừ 7h để ra UTC
  utc.setUTCHours(utc.getUTCHours() - 7);
  return utc.toISOString();
}
export function isoDateToUTCEnd(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  utc.setUTCHours(utc.getUTCHours() - 7);
  return utc.toISOString();
}

/** "từ dd/MM đến dd/MM/yyyy" */
export function fmtRange(from?: string | null, to?: string | null): string {
  if (!from && !to) return "—";
  if (from && to) return `${fmtDate(from)} – ${fmtDate(to)}`;
  return fmtDate((from ?? to) as string);
}

/** Relative: "3 giờ trước", "vừa xong" */
export function fmtRelative(v?: string | Date | null): string {
  const d = toDate(v ?? null);
  if (!d) return "—";
  const diffMs = Date.now() - d.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return "vừa xong";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} phút trước`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} giờ trước`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} ngày trước`;
  return fmtDate(d);
}
