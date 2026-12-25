"use client";
import * as React from "react";
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, Cell, Legend } from "recharts";
import { ChartWindow, ChartLegend, SERIES, type LegendItem } from "@/components/Chart";
import { useSavedState } from "@/hooks/usePersisted";
import { useDataEnd, type DailyReport } from "@/lib/queries";
export { StatusBadge } from "@/components/StatusBadge";
import { nf, nf2, todayISO, addDaysISO } from "@/lib/utils";

export const tick = { fontSize: 11, fill: "var(--fg-subtle)" };
export const dmy = (d: string) => d.split("-").reverse().join("/");
export const tooltipStyle = { fontSize: 12, borderRadius: 8, background: "var(--surface)", border: "1px solid var(--border)" };

/** Range relative to the latest data until the user picks one. The pick is kept for this browser
 *  tab (switching tabs or pages keeps it) but never outlives the visit, so it cannot go stale. */
export function useRange(key: string, days: number) {
  const end = useDataEnd() ?? todayISO();
  const [picked, setPicked] = useSavedState(`bao-cao:${key}:range:v3`, { from: "", to: "" }, true);
  const range = picked.from && picked.to ? picked : { from: addDaysISO(end, -days), to: end };
  return [range, setPicked, end] as const;
}

export const TONE = { ok: "var(--ok)", danger: "var(--danger)", warn: "var(--warn)", muted: "var(--fg-subtle)", pred: SERIES.pred } as const;
export type Tone = keyof typeof TONE;
const TONE_LABEL: Record<Tone, string> = { ok: "Đạt ngưỡng", danger: "Vượt ngưỡng", warn: "Thiếu dự báo", muted: "Chưa chốt", pred: "" };

/** Bars per x (coloured by `tone`), an optional line (e.g. 7-day mean, committed forecast) and threshold. */
export function DayChart({ data, unit, threshold, height = 240, barName, lineName }: {
  data: { x: string; y: number | null; tone?: Tone; line?: number | null }[];
  unit: string; threshold?: number; height?: number; barName: string; lineName?: string;
}) {
  const hasLine = data.some((d) => d.line != null);
  // Bars are coloured by outcome, so the legend names the outcomes rather than one bar colour.
  const legend: LegendItem[] = [
    ...(Object.entries(TONE_LABEL) as [Tone, string][]).filter(([t]) => data.some((d) => d.y != null && (d.tone ?? "pred") === t))
      .map(([t, label]) => ({ label: t === "pred" ? barName : label, color: TONE[t], kind: "square" as const })),
    ...(hasLine && lineName ? [{ label: lineName, color: "var(--fg)", kind: "line" as const }] : []),
  ];
  return (
    <ChartWindow data={data} size={62}>
      {(visible) => (
        <ResponsiveContainer width="100%" height={height}>
          <ComposedChart data={visible} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
            <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
            <XAxis dataKey="x" tick={tick} tickLine={false} axisLine={{ stroke: "var(--chart-axis)" }} minTickGap={16} />
            <YAxis tick={tick} tickLine={false} axisLine={false} width={44} tickFormatter={(v) => nf.format(v as number)} />
            <Tooltip formatter={(v, name) => [v == null ? "—" : `${nf2.format(v as number)} ${unit}`, name]} contentStyle={tooltipStyle} cursor={{ fill: "var(--surface-2)" }} />
            {legend.length > 1 && <Legend content={() => <ChartLegend items={legend} />} />}
            {threshold != null && <ReferenceLine y={threshold} stroke="var(--danger)" strokeDasharray="4 4" label={{ value: `ngưỡng ${nf.format(threshold)}${unit}`, position: "insideTopRight", fontSize: 11, fill: "var(--danger)" }} />}
            <Bar dataKey="y" name={barName} maxBarSize={44} radius={[3, 3, 0, 0]} isAnimationActive={false} legendType="square" fill={SERIES.pred}>
              {visible.map((d, i) => <Cell key={i} fill={TONE[d.tone ?? "pred"]} fillOpacity={d.tone === "muted" ? 0.45 : 1} />)}
            </Bar>
            {hasLine && <Line dataKey="line" name={lineName} stroke="var(--fg)" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </ChartWindow>
  );
}

/** Share of expected daytime slots the official forecast was graded on (null on old reports). */
export function coverage(r: Pick<DailyReport, "n_points" | "n_curtailed" | "n_expected">): number | null {
  if (r.n_expected == null) return null;
  return r.n_expected === 0 ? 1 : Math.min(1, (r.n_points + r.n_curtailed) / r.n_expected);
}

/** Exact range figures from stored days: MAPE = Σ sum_ape / Σ n (not a mean of daily MAPEs). */
export function aggregate(rows: DailyReport[]) {
  let sumApe = 0, n = 0, sumErr = 0, nErr = 0, covered = 0, expected = 0, pass = 0, graded = 0, incomplete = 0, pred = 0, actual = 0, nEnergy = 0;
  for (const r of rows) {
    if (r.sum_ape != null) { sumApe += r.sum_ape; n += r.n_points; }
    if (r.sum_err != null) { sumErr += r.sum_err; nErr += r.n_points; }
    if (r.n_expected != null) { covered += Math.min(r.n_points + r.n_curtailed, r.n_expected); expected += r.n_expected; }
    if (r.pass != null) { graded++; if (r.pass) pass++; }
    if (r.status === "incomplete") incomplete++;
    if (r.energy_pred_mwh != null && r.energy_actual_mwh != null) { pred += r.energy_pred_mwh; actual += r.energy_actual_mwh; nEnergy++; }
  }
  return {
    mape: n ? sumApe / n : null, n, bias: nErr ? sumErr / nErr : null, coverage: expected ? covered / expected : null,
    pass, graded, incomplete, days: rows.length, pred: nEnergy ? pred : null, actual: nEnergy ? actual : null,
  };
}

/** "+0,82 MW" with the direction in words. */
export function biasText(mw: number | null | undefined) {
  if (mw == null) return "—";
  return `${mw >= 0 ? "+" : "−"}${nf2.format(Math.abs(mw))} MW`;
}
export const biasHint = (mw: number | null | undefined) => (mw == null || Math.abs(mw) < 0.05 ? "không lệch hệ thống" : mw > 0 ? "dự báo cao hơn thực tế" : "dự báo thấp hơn thực tế");

export const pctText = (v: number | null | undefined, digits = 2) => (v == null ? "—" : `${(digits ? nf2 : nf).format(v)}%`);

/** Tone of one day: pass / fail / recorded gap / not graded yet. */
export function dayTone(r: DailyReport | undefined): Tone {
  if (!r) return "muted";
  if (r.status === "incomplete") return "warn";
  if (r.pass == null) return "muted";
  return r.pass ? "ok" : "danger";
}

/** Signed error per 30-min slot (forecast − actual, MW); red beyond the QĐ67 threshold, grey when curtailed. */
export function SlotErrorChart({ rows, thresholdPct, pmax, height = 200 }: {
  rows: { valid_ts: string; p_pred_mw: number; p_actual_mw: number | null; ape_pct?: number; curtailed: boolean }[];
  thresholdPct: number; pmax: number; height?: number;
}) {
  const fmt = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hour12: false });
  const data = rows.filter((r) => r.p_actual_mw != null && (r.ape_pct != null || r.curtailed)).map((r) => ({
    t: fmt.format(new Date(r.valid_ts)), e: r.p_pred_mw - (r.p_actual_mw as number), ape: r.ape_pct ?? null,
    tone: r.curtailed ? "muted" : (r.ape_pct ?? 0) > thresholdPct ? "danger" : "pred",
  }));
  if (!data.length) return <p className="py-8 text-center text-sm text-fg-muted">Chưa có mốc nào có số liệu thực tế để chấm.</p>;
  const lim = (thresholdPct * pmax) / 100;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis dataKey="t" tick={tick} tickLine={false} axisLine={{ stroke: "var(--chart-axis)" }} minTickGap={24} />
        <YAxis tick={tick} tickLine={false} axisLine={false} width={44} tickFormatter={(v) => nf.format(v as number)} />
        <Tooltip contentStyle={tooltipStyle} cursor={{ fill: "var(--surface-2)" }}
          formatter={(v, _n, item) => [`${biasText(v as number)}${item.payload.ape != null ? `, APE ${nf2.format(item.payload.ape)}%` : ", giới hạn công suất"}`, "Dự báo − thực tế"]} />
        <ReferenceLine y={0} stroke="var(--chart-axis)" />
        {pmax > 0 && <ReferenceLine y={lim} stroke="var(--danger)" strokeDasharray="4 4" />}
        {pmax > 0 && <ReferenceLine y={-lim} stroke="var(--danger)" strokeDasharray="4 4" />}
        <Bar dataKey="e" maxBarSize={18} isAnimationActive={false}>
          {data.map((d, i) => <Cell key={i} fill={TONE[d.tone as Tone]} fillOpacity={d.tone === "muted" ? 0.45 : 1} />)}
        </Bar>
      </ComposedChart>
    </ResponsiveContainer>
  );
}
