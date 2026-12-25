"use client";
import * as React from "react";
import { useMemo } from "react";
import { CalendarClock, Activity, CloudSun, ListChecks } from "lucide-react";
import { useSavedState } from "@/hooks/usePersisted";
import { useNow, useToday } from "@/hooks/useNow";
import {
  useSite, useMeasurements, useSeries, useSchedules, useSourcesStatus, useWeatherCoverage, useIngestJobs, useRunsSince, useModelVersions, productLabel, productHint, providerLabel, thresholdOf,
  PRODUCTS, type Purpose,
  type SeriesPoint,
} from "@/lib/queries";
import { PageTitle, Card, CardBody, CardHeader, Badge, Alert, Stat, Skeleton, Button, Tabs, TabsList, TabTrigger } from "@/lib/ui";
import { LiveChart, MODEL_COLORS } from "@/components/Chart";
import { nf, nf2, nf0, fmtTime, fmtDate, fmtDateShort, fmtDateTime, fmtRelative, fmtWeekdayDate, addDaysISO, toISODate } from "@/lib/utils";
import { daySlots, groupStreams, runningMape } from "@/lib/series";

const SLOT = 30 * 60_000;

const byTs = (rows: SeriesPoint[] | undefined) => new Map((rows ?? []).map((r) => [Date.parse(r.valid_ts), r]));

const DAYS = { D: 1, D1: 2, D2: 3 } as const;

/** Three fixed series hooks (one per day of the window); unused days pass "" and fetch nothing. */
function useStream(type: string, dates: string[], purpose: Purpose, enabled = true) {
  const a = useSeries(type, enabled ? dates[0] ?? "" : "", purpose, 60_000, true);
  const b = useSeries(type, enabled ? dates[1] ?? "" : "", purpose, 60_000, true);
  const c = useSeries(type, enabled ? dates[2] ?? "" : "", purpose, 60_000, true);
  const rows = useMemo(() => [...(a.data?.rows ?? []), ...(b.data?.rows ?? []), ...(c.data?.rows ?? [])], [a.data, b.data, c.data]);
  return { rows, loading: a.isPending && !!dates[0] && enabled };
}

export default function TrucTiep() {
  const site = useSite();
  const now = useNow(60_000);
  const today = useToday();
  const [product, setProduct] = useSavedState("truc-tiep:product:v1", "D");
  const [showShadow, setShowShadow] = useSavedState("truc-tiep:shadow:v1", false);
  const type = product in DAYS ? product : "D";
  const dates = useMemo(() => (today ? Array.from({ length: DAYS[type as keyof typeof DAYS] }, (_, i) => addDaysISO(today, i)) : []), [today, type]);
  const meas = useMeasurements(today, today, !!today, 60_000);
  const main = useStream(type, dates, "official");
  const committed = useStream("D1", dates.slice(0, 1), "official", type === "D");
  const shadow = useStream(type, dates, "shadow", showShadow);
  const champion = (useModelVersions().data?.rows ?? []).find((m) => m.forecast_type === type && m.stage === "champion");

  const view = useMemo(() => {
    if (!today) return null;
    const actual = new Map((meas.data?.rows ?? []).filter((m) => m.p_thuc_phat_mw != null).map((m) => [Date.parse(m.ts), m.p_thuc_phat_mw as number]));
    const d = byTs(main.rows), d1 = byTs(committed.rows);
    const shadows = groupStreams(shadow.rows).map(([key, pts]) => ({ key, model: pts[0].model_version, at: byTs(pts) }));
    const multi = dates.length > 1;
    const rows: Record<string, number | string | null>[] = [];
    const covered: boolean[] = [];
    dates.forEach((date, di) => {
      let any = false;
      for (const ts of daySlots(date).slice(10, 42)) {
        const p = d.get(ts);
        any ||= p != null;
        const row: Record<string, number | string | null> = { t: multi ? `${fmtDateShort(new Date(ts))} ${fmtTime(new Date(ts))}` : fmtTime(new Date(ts)),
          actual: di === 0 ? actual.get(ts) ?? null : null, m0: p?.p_pred_mw ?? null, m1: d1.get(ts)?.p_pred_mw ?? null,
          lo: p?.p10_mw ?? null, span: p?.p10_mw != null && p?.p90_mw != null ? p.p90_mw - p.p10_mw : null };
        shadows.forEach((s, i) => { row[`s${i}`] = s.at.get(ts)?.p_pred_mw ?? null; });
        rows.push(row);
      }
      covered.push(any);
    });
    const lastTs = Math.max(-Infinity, ...actual.keys());
    const elapsed = [...actual].filter(([ts]) => ts <= lastTs);
    return {
      rows, shadows, actual, d, covered, multi, lastTs: Number.isFinite(lastTs) ? lastTs : null,
      energy: elapsed.reduce((s, [, p]) => s + p * 0.5, 0),
      forecastEnergy: elapsed.reduce((s, [ts]) => s + (d.get(ts)?.p_pred_mw ?? 0) * 0.5, 0),
      hasCommitted: rows.some((r) => r.m1 != null),
      sunny: rows.some((r) => ((r.m0 as number | null) ?? 0) > 0),
    };
  }, [today, dates, meas.data, main.rows, committed.rows, shadow.rows]);

  const schedules = useSchedules();
  if (!now || !view) return <Skeleton className="h-96 w-full" />;
  const label = productLabel(type);
  const nextAt = (t: string) => {
    const s = (schedules.data?.rows ?? []).find((x) => x.kind === "forecast" && x.forecast_type === t)?.next_at;
    return s ? `${fmtTime(s)} ${fmtDate(s) === fmtDate(new Date(now)) ? "hôm nay" : fmtDate(s)}` : "theo lịch";
  };
  const notes = [
    !view.actual.size && "Thực tế: chưa nhận số liệu nào của hôm nay (nhà máy gửi từ khoảng 06:31).",
    ...dates.map((date, i) => !view.covered[i] && (i === 0
      ? type === "D" ? `${label}: chưa có bản nào phủ ban ngày hôm nay; lần phát hành tiếp theo ${nextAt("D")}.`
        : `${label}: không có bản phát hành ${type === "D1" ? "hôm qua" : "hai ngày trước"} cho hôm nay (xảy ra khi hệ thống mới chạy).`
      : `${label} cho ngày ${fmtDate(date)}: chưa phát hành; lần phát hành tiếp theo ${nextAt(type)}.`)),
    view.covered.some(Boolean) && !view.sunny && `${label}: bản hiện có chỉ phủ giờ không có nắng nên nằm ở 0 MW; bản tiếp theo ${nextAt(type)}.`,
    type === "D" && !view.hasCommitted && "Ngày tới đã cam kết: không có bản phát hành hôm qua cho hôm nay.",
  ].filter(Boolean) as string[];

  const thr = thresholdOf(site, type);
  const nowLabel = view.multi ? `${fmtDateShort(new Date(now))} ${fmtTime(new Date(Math.floor(now / SLOT) * SLOT))}` : fmtTime(new Date(Math.floor(now / SLOT) * SLOT));
  const latest = view.lastTs != null ? { ts: view.lastTs, p: view.actual.get(view.lastTs) as number, f: view.d.get(view.lastTs) } : null;
  const todayRows = main.rows.filter((r) => toISODate(r.valid_ts) === today);
  const score = runningMape(todayRows, site.pmax_mw);
  const newest = main.rows.reduce<SeriesPoint | null>((b, r) => (!b || r.issued_at > b.issued_at ? r : b), null);
  const lines = [
    view.covered.some(Boolean) && { key: "m0", name: `${label}, mô hình chính`, color: MODEL_COLORS[0] },
    type === "D" && view.hasCommitted && { key: "m1", name: "Ngày tới đã cam kết", color: MODEL_COLORS[1] },
    ...view.shadows.map((s, i) => ({ key: `s${i}`, name: `${s.model} (song song)`, color: MODEL_COLORS[(i + 2) % MODEL_COLORS.length] })),
  ].filter(Boolean) as { key: string; name: string; color: string }[];
  const window = dates.length === 1 ? "hôm nay" : `${fmtDateShort(dates[0])}–${fmtDateShort(dates[dates.length - 1])}`;

  return (
    <div className="space-y-5">
      <PageTitle title="Trực tiếp" desc={`Số liệu nhà máy gửi về và dự báo mới nhất của mô hình chính, ${fmtWeekdayDate(new Date(now))}. Không phụ thuộc báo cáo; tự cập nhật mỗi phút.`}
        right={<div className="flex flex-wrap items-center gap-3">
          <Tabs value={type} onValueChange={setProduct}><TabsList>{PRODUCTS.map((p) => <TabTrigger key={p.v} value={p.v}>{p.label}</TabTrigger>)}</TabsList></Tabs>
          <label className="flex items-center gap-2 text-sm text-fg-muted"><input type="checkbox" checked={showShadow} onChange={(e) => setShowShadow(e.target.checked)} />Mô hình song song</label>
        </div>} />

      {newest?.fallback_reason && <Alert tone="warn">Bản {label.toLowerCase()} mới nhất (mốc {fmtTime(newest.issued_at)}) là bản dự phòng vì {newest.fallback_reason.replace(/(^|; )[\w.:-]+: /g, "$1")}. Hệ thống tự quay lại mô hình chính ở mốc sau.</Alert>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Công suất hiện tại" value={latest ? `${nf2.format(latest.p)} MW` : "—"} icon={<Activity className="h-4 w-4" />}
          sub={latest ? `${nf0.format((latest.p / site.pmax_mw) * 100)}% Pđm, kỳ bắt đầu ${fmtTime(new Date(latest.ts))}` : "Chưa nhận số liệu hôm nay"} />
        <Stat label={`Lệch so với ${label.toLowerCase()}`} value={latest?.f ? `${latest.p - latest.f.p_pred_mw > 0 ? "+" : ""}${nf2.format(latest.p - latest.f.p_pred_mw)} MW` : "—"}
          sub={latest?.f ? `dự báo ${nf2.format(latest.f.p_pred_mw)} MW, lệch ${nf2.format((Math.abs(latest.p - latest.f.p_pred_mw) / site.pmax_mw) * 100)}% Pđm` : "Chưa có cặp dự báo và thực tế"} />
        <Stat label="Sai số hôm nay" value={score.mape != null ? `${nf2.format(score.mape)}%` : "—"}
          tone={score.mape == null ? "default" : score.mape <= thr ? "ok" : "danger"}
          sub={score.mape == null ? `ngưỡng ${nf.format(thr)}%` : `${score.mape <= thr ? "đang đạt" : "đang vượt"} ngưỡng ${nf.format(thr)}%, trên ${score.n} mốc`} />
        <Stat label="Sản lượng đến giờ" value={`${nf2.format(view.energy)} MWh`} sub={view.forecastEnergy ? `${label.toLowerCase()} dự báo cùng khoảng: ${nf2.format(view.forecastEnergy)} MWh` : "chưa có dự báo để so"} />
      </div>

      <Card>
        <CardHeader title={`${label}: thực tế và dự báo, ${window}`}
          desc={`${productHint(type)}. Mỗi mốc lấy bản phát hành mới nhất của mô hình chính${champion ? ` (hiện là ${champion.version})` : ""}, kèm khoảng P10–P90.${type === "D" ? " Đường đứt là bản Ngày tới đã cam kết hôm qua (bản nộp NSMO)." : " Phần sau hôm nay chưa có thực tế để so."}`} />
        <CardBody className="space-y-3">
          {main.loading || meas.isPending ? <Skeleton className="h-80 w-full" />
            : <LiveChart data={view.rows} lines={lines} now={nowLabel} yMax={site.pmax_mw || undefined} height={340} windowPoints={100} />}
          {notes.length > 0 && <ul className="space-y-1 text-xs text-fg-muted">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        </CardBody>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Upcoming now={now} />
        <FeedHealth now={now} curtailedNow={!!(latest && view.d.get(latest.ts)?.curtailed)} />
        <WeatherNow />
      </div>
      <ActivityLog date={today} now={now} />
    </div>
  );
}

const PRODUCT_SHORT: Record<string, string> = { D: "Trong ngày", D1: "Ngày tới", D2: "Ngày kia" };

/** What the system did today on its own: batches received and forecasts issued. */
function ActivityLog({ date, now }: { date: string; now: number }) {
  const jobs = useIngestJobs(date);
  const runs = useRunsSince(addDaysISO(date, -1));
  const [all, setAll] = React.useState(false);
  const dayStart = Date.parse(`${date}T00:00:00+07:00`);
  type Item = { at: number; tone: "ok" | "warn" | "danger" | "default"; text: string };
  const items: Item[] = [];
  const groups = new Map<string, { at: number; n: number; rows: number; rej: number; from: string | null; to: string | null; source: string; late: number }>();
  for (const j of jobs.data?.rows ?? []) {
    const at = Date.parse(j.created_at);
    const key = `${j.source}|${Math.floor(at / 60_000)}`;
    const g = groups.get(key) ?? { at, n: 0, rows: 0, rej: 0, from: j.ts_from, to: j.ts_to, source: j.source, late: 0 };
    g.n++; g.rows += j.rows_ok; g.rej += j.rows_rejected; g.late += j.late_days.length;
    if (j.ts_from && (!g.from || j.ts_from < g.from)) g.from = j.ts_from;
    if (j.ts_to && (!g.to || j.ts_to > g.to)) g.to = j.ts_to;
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const span = g.from && g.to ? (g.from.slice(0, 10) === g.to.slice(0, 10) && g.n === 1 ? `kỳ ${fmtTime(g.from)}${g.from !== g.to ? `–${fmtTime(g.to)}` : ""}` : `từ ${fmtDate(g.from)} đến kỳ ${fmtDateTime(g.to).slice(0, 16)}`) : "";
    items.push({ at: g.at, tone: g.rej ? "warn" : "ok",
      text: `Nhận ${g.n > 1 ? `${g.n} lô, ` : ""}${nf0.format(g.rows)} kỳ từ ${g.source} (${span})${g.rej ? `, ${g.rej} dòng bị từ chối` : ""}${g.late ? ", có ngày đã chốt được lập lại báo cáo" : ""}` });
  }
  const official = (runs.data?.rows ?? []).filter((r) => r.purpose !== "analysis" && Date.parse(r.created_at) >= dayStart);
  for (const r of official.filter((r) => r.purpose === "official")) {
    const shadows = official.filter((s) => s.purpose === "shadow" && s.forecast_type === r.forecast_type && s.slot_ts === r.slot_ts).length;
    items.push({ at: Date.parse(r.created_at), tone: r.status === "failed" ? "danger" : r.fallback_reason ? "warn" : "ok",
      text: `${r.status === "failed" ? "Lỗi phát hành" : "Phát hành"} ${PRODUCT_SHORT[r.forecast_type] ?? r.forecast_type} mốc ${r.slot_ts ? fmtTime(r.slot_ts) : "—"}${r.trigger === "catch-up" ? " (phát hành bù)" : ""}${r.fallback_reason ? ", bản dự phòng" : ", mô hình chính"}${shadows ? `, kèm ${shadows} mô hình song song` : ""}` });
  }
  items.sort((a, b) => b.at - a.at);
  const lastAt = items[0]?.at;
  const quiet = lastAt == null || now - lastAt > 90 * 60_000;
  const hour = +fmtTime(new Date(now)).slice(0, 2);
  const night = hour >= 20 || hour < 6;
  const status = !quiet ? { tone: "ok" as const, label: "Đang hoạt động" } : night ? { tone: "default" as const, label: "Ngoài giờ phát điện" } : { tone: "danger" as const, label: "Không có hoạt động 90 phút" };
  return (
    <Card>
      <CardHeader title="Hoạt động hôm nay" icon={<ListChecks className="h-4 w-4" />}
        desc="Hệ thống tự nhận số liệu và tự phát hành theo lịch. Ban ngày cứ 30 phút phải có một lần nhận số liệu và một bản Trong ngày mới."
        action={<Badge tone={status.tone}>{status.label}</Badge>} />
      <CardBody className="p-0">
        {jobs.isPending || runs.isPending ? <Skeleton className="m-5 h-16" /> : items.length === 0
          ? <p className="px-5 py-4 text-sm text-fg-muted">Chưa có hoạt động nào hôm nay.</p>
          : <ul className="divide-y divide-border text-sm">
            {(all ? items : items.slice(0, 8)).map((it, i) => (
              <li key={i} className="flex gap-4 px-5 py-2">
                <span className="w-12 shrink-0 tabular-nums text-fg-muted">{fmtTime(new Date(it.at))}</span>
                <span className={it.tone === "danger" ? "text-danger" : it.tone === "warn" ? "text-[var(--brand-strong)]" : ""}>{it.text}</span>
              </li>
            ))}
          </ul>}
        {items.length > 8 && <div className="px-5 pb-4"><Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? "Thu gọn" : `Xem tất cả ${items.length} hoạt động`}</Button></div>}
      </CardBody>
    </Card>
  );
}

function nextDeadline(now: number) {
  const d = new Date(now);
  const vn = new Date(d.getTime() + 7 * 3600_000);
  for (const day of [0, 1]) for (const h of [8, 15]) {
    const t = Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate() + day, h) - 7 * 3600_000;
    if (t > now) return t;
  }
  return null;
}

function until(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m} phút nữa` : `${Math.floor(m / 60)} giờ ${m % 60} phút nữa`;
}

function Upcoming({ now }: { now: number }) {
  const q = useSchedules();
  const forecast = (q.data?.rows ?? []).filter((s) => s.kind === "forecast" && s.enabled && s.next_at);
  const deadline = nextDeadline(now);
  return (
    <Card>
      <CardHeader title="Sắp tới" icon={<CalendarClock className="h-4 w-4" />} desc="Hệ thống tự phát hành theo lịch, không cần thao tác." />
      <CardBody className="space-y-2 text-sm">
        {q.isPending ? <Skeleton className="h-16" /> : forecast.map((s) => (
          <div key={s.id} className="flex justify-between gap-3">
            <span>{productLabel(s.forecast_type ?? "")}</span>
            <span className="tabular-nums text-fg-muted">{fmtTime(s.next_at!)} ({until(Date.parse(s.next_at!) - now)})</span>
          </div>
        ))}
        {deadline && <div className="flex justify-between gap-3 border-t border-border pt-2 font-medium">
          <span>Hạn nộp NSMO {fmtTime(new Date(deadline))}</span><span className="tabular-nums">{until(deadline - now)}</span>
        </div>}
      </CardBody>
    </Card>
  );
}

function nextExpected(last: string) {
  const next = new Date(Date.parse(last) + 61 * 60_000);
  return fmtTime(next) > "19:31" || fmtTime(next) < "06:31" ? "06:31 sáng mai" : fmtTime(next);
}

function FeedHealth({ now, curtailedNow }: { now: number; curtailedNow: boolean }) {
  const q = useSourcesStatus();
  const s = q.data;
  const active = (s?.clients ?? []).filter((c) => !c.revoked_at);
  const last = active.map((c) => c.last_ts).filter(Boolean).sort().at(-1) ?? null;
  const rejected = active.reduce((n, c) => n + c.rejected_today, 0);
  const hm = fmtTime(new Date(now));
  const late = last != null && hm >= "06:30" && hm <= "20:00" && now - Date.parse(last) > 90 * 60_000;
  return (
    <Card>
      <CardHeader title="Số liệu nhà máy" desc="Dữ liệu đo gửi về qua API." />
      <CardBody className="space-y-2 text-sm">
        {q.isPending ? <Skeleton className="h-16" /> : !s ? <p className="text-fg-muted">Không tải được trạng thái nguồn.</p> : <>
          <div className="flex justify-between gap-3"><span>Kỳ mới nhất</span>
            <span className={late ? "text-danger" : "text-fg-muted"}>{last ? `${fmtTime(last)} (${fmtRelative(new Date(Date.parse(last) + 30 * 60_000))})` : "chưa có"}</span></div>
          <div className="flex justify-between gap-3"><span>Đã nhận hôm nay</span>
            <Badge tone={s.missing_today ? "warn" : "ok"}>{s.received_today}/{s.expected_today} kỳ ban ngày</Badge></div>
          <div className="flex justify-between gap-3"><span>Dòng bị từ chối hôm nay</span><span className={rejected ? "text-danger" : "text-fg-muted"}>{rejected}</span></div>
          {last && <div className="flex justify-between gap-3"><span>Kỳ tiếp theo dự kiến</span><span className="tabular-nums text-fg-muted">{nextExpected(last)}</span></div>}
          {curtailedNow && <Alert tone="warn">Đang giới hạn công suất theo điều độ (Remote): các mốc này không tính sai số.</Alert>}
        </>}
      </CardBody>
    </Card>
  );
}

function WeatherNow() {
  const q = useWeatherCoverage();
  const newest = (q.data?.rows ?? []).reduce<{ provider: string; latest_issue: string } | null>((b, r) => (!b || r.latest_issue > b.latest_issue ? r : b), null);
  return (
    <Card>
      <CardHeader title="Bản tin thời tiết" icon={<CloudSun className="h-4 w-4" />} desc="Dự báo dùng bản tin đã phát hành trước giờ phát hành dự báo." />
      <CardBody className="text-sm">
        {q.isPending ? <Skeleton className="h-10" /> : newest
          ? <p>Bản mới nhất phát hành {fmtDateTime(newest.latest_issue).slice(0, 16)} <span className="text-fg-muted">({providerLabel(newest.provider)})</span>.</p>
          : <p className="text-fg-muted">Chưa có bản tin nào.</p>}
      </CardBody>
    </Card>
  );
}
