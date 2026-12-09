import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** vi-VN number formatting */
export const nf = new Intl.NumberFormat("vi-VN");
export const nf2 = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const nf0 = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
export const pct = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// Re-export chuẩn VN (Asia/Ho_Chi_Minh) — dùng thay cho toLocaleString trực tiếp
export {
  fmtDateTime,
  fmtDate,
  fmtDateShort,
  fmtTime,
  fmtTimeSec,
  fmtMonthYear,
  fmtWeekdayDate,
  fmtRange,
  fmtRelative,
  toISODate,
  todayISO,
  addDaysISO,
  defaultRangeISO,
  isoDateToUTCStart,
  isoDateToUTCEnd,
  VN_TZ,
  VN_LOCALE,
} from "./datetime";
