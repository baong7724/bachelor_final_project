export type StreamPoint = {
  series: string; purpose: string; model_version: string; valid_ts: string; p_pred_mw: number;
  p10_mw?: number | null; p90_mw?: number | null; p_actual_mw: number | null; cos_zenith: number | null; curtailed: boolean;
};

export type Score = {
  series: string; purpose: string; model: string; n: number;
  mape: number | null; mae: number | null; bias: number | null; maxErr: number | null; pass: boolean | null;
};

const graded = (p: StreamPoint) => p.p_actual_mw != null && (p.cos_zenith ?? 0) > 0 && !p.curtailed;

/** Streams in display order: the official forecast first, then shadow, then analysis. */
export function groupStreams<T extends StreamPoint>(points: T[]): [string, T[]][] {
  const by = new Map<string, T[]>();
  for (const p of points) {
    const list = by.get(p.series);
    if (list) list.push(p); else by.set(p.series, [p]);
  }
  const rank = (s: string) => (s === "official" ? 0 : s.startsWith("shadow:") ? 1 : 2);
  return [...by].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}

/** QĐ67 scores per stream on the timestamps every stream has graded (daytime, actual, not curtailed),
 *  so no model is favoured by easier hours. */
export function scoreStreams(points: StreamPoint[], pmax: number, threshold: number): Score[] {
  const streams = groupStreams(points);
  const counts = new Map<string, number>();
  // A stream with nothing graded yet stays out of the intersection, or it would blank every score.
  const scored = streams.filter(([, pts]) => pts.some(graded)).length;
  for (const [, pts] of streams) for (const p of pts) if (graded(p)) counts.set(p.valid_ts, (counts.get(p.valid_ts) ?? 0) + 1);
  const common = new Set([...counts].filter(([, n]) => n === scored).map(([t]) => t));
  return streams.map(([series, pts]) => {
    let n = 0, abs = 0, bias = 0, max = 0;
    for (const p of pts) {
      if (!common.has(p.valid_ts) || !graded(p)) continue;
      const e = p.p_pred_mw - (p.p_actual_mw as number);
      n++; abs += Math.abs(e); bias += e; max = Math.max(max, Math.abs(e));
    }
    const mape = n && pmax > 0 ? (abs / n / pmax) * 100 : null;
    return { series, purpose: pts[0].purpose, model: pts[0].model_version, n, mape,
      mae: n ? abs / n : null, bias: n ? bias / n : null, maxErr: n ? max : null, pass: mape == null ? null : mape <= threshold };
  });
}

/** Running QĐ67 MAPE of one stream over its graded points so far. */
export function runningMape(points: StreamPoint[], pmax: number): { mape: number | null; n: number } {
  const g = points.filter(graded);
  if (!g.length || pmax <= 0) return { mape: null, n: 0 };
  return { mape: (g.reduce((s, p) => s + Math.abs(p.p_pred_mw - (p.p_actual_mw as number)), 0) / g.length / pmax) * 100, n: g.length };
}

/** The 48 half-hour starts of a plant-local day (VN, UTC+7), as epoch ms. */
export function daySlots(isoDate: string): number[] {
  const [y, m, d] = isoDate.split("-").map(Number);
  const start = Date.UTC(y, m - 1, d) - 7 * 3600_000;
  return Array.from({ length: 48 }, (_, i) => start + i * 1800_000);
}
