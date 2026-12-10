// Pure helpers for training data versions (no imports: unit-tested with node --test).
// Days are local yyyy-MM-dd strings; ranges are inclusive.

export type Span = { from: string; to: string };
export type DayStat = { day: string; n_observed: number; energy_mwh: number; n_curtailed: number; completeness_pct: number };

const MS = 86_400_000;
const toUTC = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const fromUTC = (t: number) => new Date(t).toISOString().slice(0, 10);

export const addDays = (d: string, n: number) => fromUTC(toUTC(d) + n * MS);
export const dayCount = (r: Span) => Math.round((toUTC(r.to) - toUTC(r.from)) / MS) + 1;

export function eachDay(r: Span): string[] {
  const out: string[] = [];
  for (let t = toUTC(r.from), end = toUTC(r.to); t <= end; t += MS) out.push(fromUTC(t));
  return out;
}

/** Sorted, de-duplicated days → runs of consecutive days. */
export function toSpans(days: Iterable<string>): Span[] {
  const out: Span[] = [];
  for (const d of [...new Set(days)].sort()) {
    const last = out[out.length - 1];
    if (last && addDays(last.to, 1) === d) last.to = d;
    else out.push({ from: d, to: d });
  }
  return out;
}

export const fromSpans = (spans: Span[]) => spans.flatMap(eachDay);

/** Same numbers the server stores (datasets.stats), from the daily status rows. */
export function summarize(rows: DayStat[], r: Span, excluded: Set<string>) {
  let days = 0, slots = 0, energy = 0, curtailed = 0, excl = 0;
  for (const d of rows) {
    if (d.day < r.from || d.day > r.to) continue;
    if (excluded.has(d.day)) { excl++; continue; }
    if (d.n_observed > 0) days++;
    slots += d.n_observed; energy += d.energy_mwh; curtailed += d.n_curtailed;
  }
  const span = dayCount(r);
  const nExcluded = [...excluded].filter((d) => d >= r.from && d <= r.to).length;
  return {
    days_in_range: span, days_excluded: nExcluded, days_with_data: days, days_missing: span - nExcluded - days,
    coverage_pct: Math.round((1000 * slots) / Math.max(1, (span - nExcluded) * 27)) / 10,
    energy_mwh: Math.round(energy * 10) / 10, curtailed, excluded_with_data: excl,
  };
}

/** Days below `minPct` completeness (or with no data at all) inside the range. */
export function sparseDays(rows: DayStat[], r: Span, minPct: number): string[] {
  const have = new Map(rows.map((d) => [d.day, d.completeness_pct]));
  return eachDay(r).filter((d) => (have.get(d) ?? 0) < minPct);
}

/** Training uses the days before the last `holdoutDays` of the version; those are kept for testing. */
export function splitHoldout(r: Span, holdoutDays: number) {
  const testFrom = addDays(r.to, -holdoutDays);
  return { train: { from: r.from, to: addDays(testFrom, -1) }, test: { from: testFrom, to: r.to }, ok: testFrom > addDays(r.from, 29) };
}

/** A readable default name for a range: "01/2026 – 11/2026" or "01/03 – 30/09/2026". */
export function suggestName(r: Span): string {
  const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
  const whole = r.from.slice(8) === "01" && addDays(r.to, 1).slice(8) === "01";
  if (whole) return r.from.slice(0, 7) === r.to.slice(0, 7)
    ? `Tháng ${r.from.slice(5, 7)}/${r.from.slice(0, 4)}`
    : `${r.from.slice(5, 7)}/${r.from.slice(0, 4)} – ${r.to.slice(5, 7)}/${r.to.slice(0, 4)}`;
  return r.from.slice(0, 4) === r.to.slice(0, 4) ? `${dm(r.from)} – ${dm(r.to)}/${r.to.slice(0, 4)}` : `${dm(r.from)}/${r.from.slice(0, 4)} – ${dm(r.to)}/${r.to.slice(0, 4)}`;
}
