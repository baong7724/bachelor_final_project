"use client";
import * as React from "react";
import {
  ResponsiveContainer, LineChart, Line, Area, ComposedChart, XAxis, YAxis,
  CartesianGrid, Tooltip, Legend, ReferenceLine, RadialBarChart, RadialBar, PolarAngleAxis,
} from "recharts";
import { nf, nf2 } from "@/lib/utils";

/* Dataviz palette — validated (light + dark) against the app surfaces.
   Series carry identity via these; text/axes use ink tokens. */
export const SERIES = {
  pred: "var(--chart-1)",   // blue
  actual: "var(--chart-2)", // orange
  band: "var(--chart-1)",
} as const;

const axisTick = { fontSize: 11, fill: "var(--fg-subtle)" };

type Pt = Record<string, number | string | null>;

const WINDOW_POINTS = 36;

/** Keep the axes, legend and tooltip in view while browsing long series. */
export function ChartWindow<T>({ data, children, size = WINDOW_POINTS }: { data: T[]; children: (visible: T[]) => React.ReactNode; size?: number }) {
  const [start, setStart] = React.useState<number | null>(null);
  const maxStart = Math.max(0, data.length - size);
  const offset = Math.min(start ?? maxStart, maxStart);
  return (
    <div className="min-w-0">
      {children(maxStart ? data.slice(offset, offset + size) : data)}
      {maxStart > 0 ? (
        <label className="mt-2 flex items-center gap-3 text-xs text-fg-muted">
          <span>Cuộn ngang</span>
          <input
            type="range" min={0} max={maxStart} value={offset}
            onChange={(e) => setStart(e.currentTarget.valueAsNumber === maxStart ? null : e.currentTarget.valueAsNumber)}
            aria-valuetext={`Mốc ${offset + 1} đến ${offset + size} trên ${data.length}`}
            className="min-w-0 flex-1 accent-[var(--chart-1)]"
          />
        </label>
      ) : null}
    </div>
  );
}

export type LegendItem = { label: string; color: string; kind: "line" | "dashed" | "dotted-line" | "band" | "square" };

/** Legend drawn to match each mark: a band is a translucent swatch, actuals a line with a dot, other models dashed. */
export function ChartLegend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-fg-muted">
      {items.map((it) => (
        <li key={it.label} className="flex items-center gap-1.5">
          <svg width="18" height="10" aria-hidden className="shrink-0">
            {it.kind === "band" ? <rect x="0" y="1" width="18" height="8" rx="2" fill={it.color} fillOpacity={0.22} />
              : it.kind === "square" ? <rect x="4" y="0" width="10" height="10" rx="2" fill={it.color} />
                : <>
                  <line x1="0" y1="5" x2="18" y2="5" stroke={it.color} strokeWidth="2" strokeDasharray={it.kind === "dashed" ? "5 3" : undefined} />
                  {it.kind === "dotted-line" && <circle cx="9" cy="5" r="2.5" fill={it.color} />}
                </>}
          </svg>
          <span>{it.label}</span>
        </li>
      ))}
    </ul>
  );
}

function ChartTooltip({ active, payload, label, unit }: {
  active?: boolean; payload?: { name: string; value: number; color: string }[]; label?: string; unit?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-[var(--shadow-md)]">
      {label && <div className="mb-1 whitespace-nowrap font-medium tabular-nums text-fg">{label}</div>}
      <div className="space-y-0.5">
        {payload.map((p) => (
          <div key={p.name} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-fg-muted">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: p.color }} />
              {p.name}
            </span>
            <span className="tabular-nums font-medium text-fg">
              {p.value == null ? "—" : nf2.format(p.value)}{unit ? ` ${unit}` : ""}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Forecast-vs-actual (and any two-series) time series. Crosshair + tooltip + legend. */
export function TimeSeriesChart({
  data, series, xKey = "t", height = 260, unit = "MW", yMax,
}: {
  data: Pt[];
  series: { key: string; name: string; color: string; dashed?: boolean }[];
  xKey?: string; height?: number; unit?: string; yMax?: number;
}) {
  const single = series.length === 1;
  return (
    <ChartWindow data={data}>
      {(visible) => (
        <ResponsiveContainer width="100%" height={height}>
          <ComposedChart data={visible} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
            <defs>
              {series.map((s) => (
                <linearGradient key={s.key} id={`g-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={s.color} stopOpacity={0.14} />
                  <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid stroke="var(--chart-grid)" strokeWidth={1} vertical={false} />
            <XAxis dataKey={xKey} tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--chart-axis)" }} minTickGap={40} />
            <YAxis
              tick={axisTick} tickLine={false} axisLine={false} width={44}
              domain={[0, yMax ?? "auto"]} tickFormatter={(v) => nf2.format(v as number)}
            />
            <Tooltip content={<ChartTooltip unit={unit} />} cursor={{ stroke: "var(--chart-axis)", strokeWidth: 1 }} />
            {!single && <Legend content={() => <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color, kind: s.dashed ? "dashed" : "line" }))} />} />}
            {series.map((s) =>
              !s.dashed ? (
                <Area key={`a-${s.key}`} type="monotone" dataKey={s.key} name={s.name} stroke="none" fill={`url(#g-${s.key})`} isAnimationActive={false} legendType="none" />
              ) : null,
            )}
            {series.map((s) => (
              <Line
                key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2}
                strokeDasharray={s.dashed ? "5 4" : undefined} dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--chart-surface)" }} isAnimationActive={false} connectNulls
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </ChartWindow>
  );
}

/** Horizon band chart with P10/P50/P90 uncertainty envelope + point forecast. */
export function HorizonBandChart({
  data, height = 260, unit = "MW", yMax,
}: {
  data: (Pt & { p10?: number | null; p90?: number | null; pred: number })[];
  height?: number; unit?: string; yMax?: number;
}) {
  const hasBand = data.some((d) => d.p10 != null && d.p90 != null);
  const banded = data.map((d) => ({ ...d, lo: d.p10 ?? null, span: d.p10 != null && d.p90 != null ? d.p90 - d.p10 : null }));
  return (
    <ChartWindow data={banded}>
      {(visible) => (
        <ResponsiveContainer width="100%" height={height}>
          <ComposedChart data={visible} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} stackOffset="none">
            <CartesianGrid stroke="var(--chart-grid)" strokeWidth={1} vertical={false} />
            <XAxis dataKey="t" tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--chart-axis)" }} minTickGap={40} />
            <YAxis tick={axisTick} tickLine={false} axisLine={false} width={44} domain={[0, yMax ?? "auto"]} tickFormatter={(v) => nf2.format(v as number)} />
            <Tooltip content={<ChartTooltip unit={unit} />} cursor={{ stroke: "var(--chart-axis)", strokeWidth: 1 }} />
            {hasBand && (
              <>
                <Area type="monotone" dataKey="lo" stackId="band" stroke="none" fill="transparent" isAnimationActive={false} legendType="none" name="P10" />
                <Area type="monotone" dataKey="span" stackId="band" stroke="none" fill={SERIES.band} fillOpacity={0.14} isAnimationActive={false} legendType="none" name="Khoảng P10–P90" />
              </>
            )}
            <Line type="monotone" dataKey="pred" name="Dự báo" stroke={SERIES.pred} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--chart-surface)" }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </ChartWindow>
  );
}

/** MAPE gauge vs regulatory threshold. Status color by pass/breach. */
export function GaugeMAPE({ value, threshold, size = 150 }: { value: number; threshold: number; size?: number }) {
  const breach = value > threshold;
  const color = breach ? "var(--danger)" : "var(--ok)";
  const max = Math.max(threshold * 2, value * 1.2, 1);
  const data = [{ name: "mape", value, fill: color }];
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <ResponsiveContainer width="100%" height="100%">
        <RadialBarChart innerRadius="72%" outerRadius="100%" data={data} startAngle={220} endAngle={-40}>
          <PolarAngleAxis type="number" domain={[0, max]} tick={false} />
          <RadialBar background={{ fill: "var(--surface-2)" }} dataKey="value" cornerRadius={8} isAnimationActive={false} />
        </RadialBarChart>
      </ResponsiveContainer>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-semibold tabular-nums" style={{ color }}>{nf2.format(value)}%</span>
        <span className="text-[11px] text-fg-subtle">ngưỡng {nf.format(threshold)}%</span>
      </div>
    </div>
  );
}

/** 12-point sparkline for stat tiles. */
export function Sparkline({ data, color = "var(--chart-1)", height = 40 }: { data: number[]; color?: string; height?: number }) {
  const d = data.map((v, i) => ({ i, v }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={d} margin={{ top: 2, right: 2, left: 2, bottom: 2 }}>
        <Line type="monotone" dataKey="v" stroke={color} strokeWidth={1.5} dot={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Model colours for the live board: champion keeps the forecast blue. */
export const MODEL_COLORS = ["var(--chart-1)", "var(--chart-3)", "var(--chart-7)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"];

/**
 * Live board: several models' forecasts, the champion's P10–P90 band, actuals as
 * they arrive, and a "now" rule separating graded past from unverified future.
 * Rows: { t, lo, span, actual, [line.key]: value }.
 */
export function LiveChart({
  data, lines, now, height = 320, yMax, unit = "MW", windowPoints,
}: {
  data: Pt[];
  lines: { key: string; name: string; color: string }[];
  now?: string; height?: number; yMax?: number; unit?: string; windowPoints?: number;
}) {
  const hasBand = data.some((d) => d.span != null);
  const hasActual = data.some((d) => d.actual != null);
  return (
    <ChartWindow data={data} size={windowPoints}>
      {(visible) => (
        <ResponsiveContainer width="100%" height={height}>
          <ComposedChart data={visible} margin={{ top: 16, right: 12, left: 4, bottom: 0 }}>
            <CartesianGrid stroke="var(--chart-grid)" strokeWidth={1} vertical={false} />
            <XAxis dataKey="t" tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--chart-axis)" }} minTickGap={48} />
            <YAxis tick={axisTick} tickLine={false} axisLine={false} width={44} domain={[0, yMax ?? "auto"]} tickFormatter={(v) => nf2.format(v as number)} />
            <Tooltip content={<ChartTooltip unit={unit} />} cursor={{ stroke: "var(--chart-axis)", strokeWidth: 1 }} />
            <Legend content={() => <ChartLegend items={[
              ...(hasBand ? [{ label: "Khoảng P10–P90", color: SERIES.band, kind: "band" as const }] : []),
              ...lines.map((l, i) => ({ label: l.name, color: l.color, kind: i === 0 ? "line" as const : "dashed" as const })),
              ...(hasActual ? [{ label: "Thực tế", color: SERIES.actual, kind: "dotted-line" as const }] : []),
            ]} />} />
            {hasBand && (
              <>
                <Area type="monotone" dataKey="lo" stackId="band" stroke="none" fill="transparent" isAnimationActive={false} legendType="none" tooltipType="none" />
                <Area type="monotone" dataKey="span" stackId="band" stroke="none" fill={SERIES.band} fillOpacity={0.13} isAnimationActive={false} name="Khoảng P10–P90" tooltipType="none" />
              </>
            )}
            {now && <ReferenceLine x={now} stroke="var(--fg-muted)" strokeDasharray="3 3" label={{ value: "Bây giờ", position: "top", fontSize: 11, fill: "var(--fg-muted)" }} />}
            {lines.map((l, i) => (
              <Line key={l.key} type="monotone" dataKey={l.key} name={l.name} stroke={l.color} strokeWidth={i === 0 ? 2.25 : 1.5}
                strokeDasharray={i === 0 ? undefined : "6 3"} dot={false} isAnimationActive={false} connectNulls />
            ))}
            {hasActual && <Line type="monotone" dataKey="actual" name="Thực tế" stroke={SERIES.actual} strokeWidth={2}
              dot={{ r: 2, fill: SERIES.actual }} isAnimationActive={false} connectNulls={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      )}
    </ChartWindow>
  );
}

export { ReferenceLine };
