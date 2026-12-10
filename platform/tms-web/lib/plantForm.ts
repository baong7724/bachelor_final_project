// Pure helpers for the plant's send form (no imports: unit-tested with node --test).
// Rows hold raw text as typed; `ts` is plant time "yyyy-MM-ddTHH:mm". The plant sends the period it is
// living through; ended periods belong to the automatic system.

export type ContractField = { name: string; unit: string; required: boolean; min: number | null; max: number | null; desc: string };
export type Row = Record<string, string>;

export const CURTAIL = "che_do_dieu_khien";
const SLOT_MS = 30 * 60_000;
const GRACE_MS = 2 * 60_000; // same as the feeder: a click at the bell still lands
const pad = (n: number) => String(n).padStart(2, "0");

/** The 27 period starts of a plant day: 06:00 … 19:00. */
export const SLOTS = Array.from({ length: 27 }, (_, i) => `${String(6 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

/** Plant-local "yyyy-MM-ddTHH:mm" → epoch ms (UTC+7, no DST). */
export const slotMs = (ts: string) => Date.parse(`${ts}:00+07:00`);
/** End of period `ts` in epoch ms. */
export const endMs = (ts: string) => slotMs(ts) + SLOT_MS;

/** Plant-local date "yyyy-MM-dd" at `now`. */
export const plantDay = (now: number) => new Date(now + 7 * 3_600_000).toISOString().slice(0, 10);

/** The period in progress at `now` ("yyyy-MM-ddTHH:mm"), or null outside 06:00–19:30. */
export function openSlot(now: number): string | null {
  const l = new Date(now + 7 * 3_600_000);
  const m = l.getUTCHours() * 60 + l.getUTCMinutes();
  if (m < 360 || m >= 1170) return null;
  const s = m - (m % 30);
  return `${plantDay(now)}T${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}
export const slotEnd = (hhmm: string) => {
  const m = +hhmm.slice(0, 2) * 60 + +hhmm.slice(3) + 30;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
};

/** "2026-12-10 10:00", "2026-12-10T10:00", "10/12/2026 10:00" → "2026-12-10T10:00"; null if unreadable. */
export function normTs(s: string): string | null {
  const t = (s ?? "").trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4].padStart(2, "0")}:${m[5]}`;
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2})[:h](\d{2})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}T${m[4].padStart(2, "0")}:${m[5]}`;
  return null;
}

/** Field text → number; "" → null; comma decimals; control mode accepts Local/Remote. */
export function toNum(name: string, s: string | undefined): number | null {
  const v = (s ?? "").trim().replace(/\s/g, "");
  if (v === "") return null;
  if (name === CURTAIL) {
    const k = v.toLowerCase();
    if (["remote", "true", "1"].includes(k)) return 1;
    if (["local", "false", "0"].includes(k)) return 0;
    return NaN;
  }
  return Number(v.replace(",", "."));
}

/** Field → message for one row: the ingest contract plus the period rules (in progress, 06:00–19:00, :00/:30). */
export function check(row: Row, fields: ContractField[], pmax: number, now: number): Record<string, string> {
  const err: Record<string, string> = {};
  const ts = normTs(row.ts);
  if (!ts) err.ts = "Cần ngày giờ dạng dd/mm/yyyy hh:mm";
  else {
    const hm = +ts.slice(11, 13) * 60 + +ts.slice(14, 16);
    if (hm % 30) err.ts = "Kỳ bắt đầu ở phút :00 hoặc :30";
    else if (hm < 360 || hm > 1140) err.ts = "Chỉ nhận kỳ 06:00–19:00";
    else if (slotMs(ts) > now) err.ts = "Kỳ chưa bắt đầu";
    else if (endMs(ts) + GRACE_MS <= now) err.ts = `Kỳ đã kết thúc lúc ${slotEnd(ts.slice(11))}, chỉ nhận kỳ đang diễn ra`;
  }
  for (const f of fields) {
    if (f.name === "ts") continue;
    const v = toNum(f.name, row[f.name]);
    if (v === null) { if (f.required) err[f.name] = "Bắt buộc"; continue; }
    const max = f.name === "p_thuc_phat_mw" ? pmax * 1.05 : f.max; // same tolerance as the platform
    if (!Number.isFinite(v)) err[f.name] = f.name === CURTAIL ? "0 (Local) hoặc 1 (Remote)" : "Không phải số";
    else if (f.min != null && v < f.min) err[f.name] = `Tối thiểu ${f.min}`;
    else if (max != null && v > max) err[f.name] = f.name === "p_thuc_phat_mw" ? `Vượt Pđm ${pmax} MW` : `Tối đa ${max}`;
  }
  return err;
}

/** Row → API payload: filled fields as numbers, ts as plant time. */
export function payload(row: Row, fields: ContractField[]) {
  const out: Record<string, string | number> = { ts: normTs(row.ts) ?? row.ts };
  for (const f of fields) {
    if (f.name === "ts") continue;
    const v = toNum(f.name, row[f.name]);
    if (v !== null) out[f.name] = v;
  }
  return out;
}
