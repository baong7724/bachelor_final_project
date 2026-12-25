"use client";
import * as React from "react";
import { toast } from "sonner";
import { FlaskConical, Trophy } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { usePersisted, useSavedState } from "@/hooks/usePersisted";
import { useToday } from "@/hooks/useNow";
import {
  useSite, useSeries, useLeaderboard, useModelVersions, useBacktest, useCompare, PRODUCTS, productLabel, productHint, thresholdOf,
} from "@/lib/queries";
import { PageTitle, Card, CardBody, CardHeader, Button, Field, Select, EmptyState, Badge, Alert, Skeleton, Busy } from "@/lib/ui";
import { LiveChart, MODEL_COLORS } from "@/components/Chart";
import { nf, nf2, fmtTime, addDaysISO, cn } from "@/lib/utils";
import { setRangeEnd } from "@/lib/datetime";
import { DatePicker } from "@/components/DatePicker";
import { RANGE_FIELD, RANGE_INPUT } from "@/components/DataTable";
import { daySlots, groupStreams, scoreStreams } from "@/lib/series";

const STAGE_LABEL: Record<string, string> = { champion: "mô hình chính", shadow: "chạy song song", candidate: "ứng viên", experiment: "thử nghiệm", retired: "lưu trữ", rejected: "bị loại" };

function streamName(series: string, model: string) {
  if (series === "official") return "Dự báo hệ thống";
  return `${model} (${series.startsWith("shadow:") ? "song song" : "phân tích"})`;
}

export default function DuBao() {
  const site = useSite();
  const [type, setType] = useSavedState("du-bao:product:v2", "D1");
  const [picked, setDate] = useSavedState("du-bao:date:v2", "");
  const today = useToday();
  const date = picked || (today ? addDaysISO(today, -1) : "");
  const q = useSeries(type, date);
  const thr = thresholdOf(site, type);

  const { rows, lines, scores } = React.useMemo(() => {
    const points = q.data?.rows ?? [];
    const streams = groupStreams(points);
    const actual = new Map<number, number>();
    for (const p of points) if (p.p_actual_mw != null) actual.set(Date.parse(p.valid_ts), p.p_actual_mw);
    const at = streams.map(([, pts]) => new Map(pts.map((p) => [Date.parse(p.valid_ts), p.p_pred_mw])));
    const slots = date ? daySlots(date) : [];
    const rows = slots.filter((_, i) => i >= 10 && i <= 41).map((ts) => {
      const r: Record<string, number | string | null> = { t: fmtTime(new Date(ts)), actual: actual.get(ts) ?? null };
      at.forEach((m, i) => { r[`s${i}`] = m.get(ts) ?? null; });
      return r;
    });
    const lines = streams.map(([key, pts], i) => ({ key: `s${i}`, name: streamName(key, pts[0].model_version), color: MODEL_COLORS[i % MODEL_COLORS.length] }));
    return { rows, lines, scores: scoreStreams(points, site.pmax_mw, thr) };
  }, [q.data, date, site.pmax_mw, thr]);

  return (
    <div className="space-y-5">
      <PageTitle title="So sánh dự báo" desc="Chọn mô hình, cho chúng dự báo lại trên một khoảng ngày đã qua (chỉ dùng số liệu và bản tin có tại từng mốc phát hành), rồi so sai số. Kết quả là bản phân tích, không vào báo cáo; dự báo chính thức chỉ do lịch phát hành tạo ra."
        right={<Field label="Sản phẩm"><Select value={type} onChange={(e) => setType(e.target.value)}>{PRODUCTS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</Select></Field>} />

      <ModelEvaluation key={type} type={type} />

      <div className="flex flex-wrap items-end gap-3 pt-2">
        <div className="mr-auto"><h2 className="text-base font-semibold">Xem chi tiết một ngày</h2>
          <p className="text-sm text-fg-muted">{productHint(type)}. {type === "D" ? "Mỗi mốc lấy bản phát hành mới nhất trước mốc đó." : "Mỗi đường là bản phát hành cuối cùng trước 15:00 hôm phát hành."}</p></div>
        <Field label="Ngày được dự báo"><DatePicker value={date} onChange={setDate} /></Field>
      </div>

      {q.isPending ? <Skeleton className="h-80 w-full" /> : !rows.length || !lines.length
        ? <EmptyState title={`Chưa có bản ${productLabel(type).toLowerCase()} nào cho ngày này`} hint="Chọn một ngày đã qua, hoặc chạy dự báo lại cho các mô hình ở phần đánh giá phía trên." />
        : <Busy busy={q.isPlaceholderData} className="space-y-5">
          <Card>
            <CardHeader title={`${productLabel(type)}, ngày ${date.split("-").reverse().join("/")}`} desc="Đường đậm là dự báo hệ thống; đường đứt là các mô hình khác." />
            <CardBody><LiveChart data={rows} lines={lines} yMax={site.pmax_mw || undefined} height={320} /></CardBody>
          </Card>
          <Card>
            <CardHeader title="Sai số trên các mốc chung" desc={`Chỉ tính các mốc ban ngày mà mọi đường đều có dự báo và đã có thực tế, bỏ mốc giới hạn công suất. Ngưỡng ${thr}%.`} />
            <CardBody className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr>
                  <th className="px-4 py-2.5">Đường dự báo</th><th className="px-4 text-right">MAPE</th><th className="px-4 text-right">MAE</th>
                  <th className="px-4 text-right">Lệch TB</th><th className="px-4 text-right">Sai lớn nhất</th><th className="px-4 text-right">Số mốc</th><th className="px-4" /></tr></thead>
                <tbody>{scores.map((s, i) => (
                  <tr key={s.series} className="border-t border-border tabular-nums">
                    <td className="px-4 py-2"><span className="mr-2 inline-block h-2 w-3 rounded-full align-middle" style={{ background: MODEL_COLORS[i % MODEL_COLORS.length] }} />
                      <span className={s.series === "official" ? "font-medium" : "font-mono text-xs"}>{streamName(s.series, s.model)}</span></td>
                    <td className="px-4 text-right font-medium">{s.mape != null ? `${nf2.format(s.mape)}%` : "—"}</td>
                    <td className="px-4 text-right">{s.mae != null ? `${nf2.format(s.mae)} MW` : "—"}</td>
                    <td className="px-4 text-right">{s.bias != null ? `${s.bias > 0 ? "+" : ""}${nf2.format(s.bias)} MW` : "—"}</td>
                    <td className="px-4 text-right">{s.maxErr != null ? `${nf2.format(s.maxErr)} MW` : "—"}</td>
                    <td className="px-4 text-right">{nf.format(s.n)}</td>
                    <td className="px-4">{s.pass == null ? null : <Badge tone={s.pass ? "ok" : "danger"}>{s.pass ? "đạt" : "vượt"}</Badge>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </CardBody>
          </Card>
        </Busy>}

      <Leaderboard type={type} />
    </div>
  );
}

function Leaderboard({ type }: { type: string }) {
  const [days, setDays] = useSavedState("du-bao:leader:days:v1", 14);
  const q = useLeaderboard(type, days);
  const rows = q.data?.rows ?? [];
  return (
    <Card>
      <CardHeader title="Xếp hạng trực tuyến" icon={<Trophy className="h-4 w-4" />} desc="Từ các ngày đã chốt: mỗi mô hình chấm trên đúng các mốc của dự báo hệ thống."
        action={<Select value={days} onChange={(e) => setDays(+e.target.value)} className="h-8" aria-label="Số ngày">{[7, 14, 30, 90].map((d) => <option key={d} value={d}>{d} ngày</option>)}</Select>} />
      <CardBody aria-busy={q.isPlaceholderData || undefined} className={cn("space-y-1 text-sm transition-opacity", q.isPlaceholderData && "opacity-60")}>
        {q.isPending ? <Skeleton className="h-24" /> : rows.length === 0 ? <p className="text-fg-muted">Chưa có ngày nào được chốt trong khoảng này.</p>
          : rows.map((r) => (
            <div key={r.model_version} className="flex flex-wrap items-center justify-between gap-2 border-b border-border py-1.5 last:border-0">
              <span className="min-w-0 break-all font-mono text-xs">{r.model_version}</span>
              <span className="flex items-center gap-2 tabular-nums">
                <Badge tone={r.stage === "champion" ? "ok" : r.stage === "shadow" ? "accent" : "default"}>{STAGE_LABEL[r.stage ?? ""] ?? "mô hình phụ"}</Badge>
                {r.mape != null ? `${nf2.format(r.mape)}%` : "—"}<span className="text-xs text-fg-subtle">{r.days} ngày</span>
              </span>
            </div>
          ))}
      </CardBody>
    </Card>
  );
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const CHUNK_DAYS: Record<string, number> = { D: 14, D1: 180, D2: 180 };

/** Pick models and a past range, re-issue them at every timetable slot (point-in-time), then grade
 *  them by the reporting rules — overall and on the timestamps all of them forecast. */
function ModelEvaluation({ type }: { type: string }) {
  const site = useSite();
  const qc = useQueryClient();
  const thr = thresholdOf(site, type);
  const models = (useModelVersions().data?.rows ?? []).filter((m) => m.forecast_type === type && m.stage !== "rejected");
  const today = useToday();
  const [range, setRange] = useSavedState(`du-bao:eval:${type}:range:v1`, { from: "", to: "" });
  const r = range.from ? range : { from: today ? addDaysISO(today, -7) : "", to: today ? addDaysISO(today, -1) : "" };
  const [savedPick, setPick] = usePersisted(`du-bao:eval:${type}:models:v1`, isStrings);
  const picked = (savedPick ?? []).filter((v) => models.some((m) => m.version === v));
  const [official, setOfficial] = useSavedState(`du-bao:eval:${type}:official:v1`, true);
  const [applied, setApplied] = React.useState<{ from: string; to: string; models: string[]; official: boolean } | null>(null);
  const [progress, setProgress] = React.useState("");
  const backtest = useBacktest();
  const cmp = useCompare(type, applied?.from ?? "", applied?.to ?? "", applied?.models ?? [], applied?.official ?? true, !!applied);
  const toggle = (v: string) => setPick(picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v]);
  const running = !!progress;

  async function run(reissue: boolean) {
    let failed = 0, issued = 0;
    try {
      if (reissue) {
        for (const m of picked) {
          for (let a = r.from; a <= r.to; a = addDaysISO(a, CHUNK_DAYS[type])) {
            const b = [addDaysISO(a, CHUNK_DAYS[type] - 1), r.to].sort()[0];
            setProgress(`Đang dự báo lại ${m}, ${a.split("-").reverse().join("/")} – ${b.split("-").reverse().join("/")}`);
            const j = await backtest.mutateAsync({ type, from: a, to: b, model_version: m });
            failed += j.failed; issued += j.issued + j.reused;
          }
        }
      }
      setApplied({ ...r, models: picked, official });
      await qc.invalidateQueries({ queryKey: ["compare"] });
      if (reissue) (failed ? toast.warning : toast.success)(`Đã có ${issued} bản dự báo${failed ? `, ${failed} mốc lỗi (thường do thiếu số liệu đo trước 06:00)` : ""}`);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setProgress(""); }
  }

  const rows = cmp.data?.rows ?? [];
  const name = (v: string) => v === "" ? "Dự báo hệ thống (chính thức)" : `${v}${models.find((m) => m.version === v)?.stage === "champion" ? " (mô hình chính)" : ""}`;
  const sorted = [...rows].sort((a, b) => (a.common.mape ?? 1e9) - (b.common.mape ?? 1e9));
  const days = [...new Set(rows.flatMap((x) => x.common.daily.map((d) => d.day)))].sort();
  const daily = days.map((d) => Object.fromEntries([["t", d.split("-").reverse().join("/").slice(0, 5)], ...rows.map((x, i) => [`s${i}`, x.common.daily.find((y) => y.day === d)?.mape ?? null])]));
  const hours = [...new Set(rows.flatMap((x) => x.common.hourly.map((h) => h.hour)))].sort((a, b) => a - b);
  const hourly = hours.map((h) => Object.fromEntries([["t", `${String(h).padStart(2, "0")}h`], ...rows.map((x, i) => [`s${i}`, x.common.hourly.find((y) => y.hour === h)?.mape ?? null])]));
  const lines = rows.map((x, i) => ({ key: `s${i}`, name: name(x.model_version), color: MODEL_COLORS[i % MODEL_COLORS.length] }));
  const pct = (v: number | null) => (v != null ? `${nf2.format(v)}%` : "—");
  const mw = (v: number | null, sign = false) => (v != null ? `${sign && v > 0 ? "+" : ""}${nf2.format(v)} MW` : "—");

  return (
    <Card>
      <CardHeader title="Đánh giá mô hình trên khoảng ngày" icon={<FlaskConical className="h-4 w-4" />}
        desc={`Chấm theo QĐ67 (ngưỡng ${thr}%), giờ có nắng, bỏ mốc giới hạn công suất. ${type === "D" ? "Mỗi mốc lấy bản phát hành mới nhất trước mốc đó." : "Mỗi ngày lấy bản phát hành cuối cùng trước 15:00 hôm trước, như báo cáo."}`} />
      <CardBody className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Từ ngày" className={RANGE_FIELD}><DatePicker value={r.from} highlight={r} onChange={(v) => setRange(setRangeEnd(r, "from", v))} className={RANGE_INPUT} /></Field>
          <Field label="Đến ngày" className={RANGE_FIELD}><DatePicker value={r.to} highlight={r} onChange={(v) => setRange(setRangeEnd(r, "to", v))} className={RANGE_INPUT} /></Field>
          <Button onClick={() => run(true)} disabled={!picked.length || !r.from || running} loading={running}>Chạy dự báo và đánh giá</Button>
          <Button variant="outline" onClick={() => run(false)} disabled={(!picked.length && !official) || !r.from || running}>Chỉ đánh giá bản đã có</Button>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-fg-muted">Mô hình cần so ({picked.length} đã chọn, tối đa 7)</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={official} onChange={(e) => setOfficial(e.target.checked)} />Dự báo hệ thống (bản chính thức đã phát hành, không chạy lại)</label>
          <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2 xl:grid-cols-3">
            {models.map((m) => (
              <label key={m.version} className="flex min-w-0 items-center gap-2 text-sm">
                <input type="checkbox" checked={picked.includes(m.version)} disabled={!picked.includes(m.version) && picked.length >= 7} onChange={() => toggle(m.version)} />
                <span className="min-w-0 truncate font-mono text-xs" title={m.version}>{m.version}</span>
                <Badge tone={m.stage === "champion" ? "ok" : m.stage === "shadow" ? "accent" : "default"}>{STAGE_LABEL[m.stage ?? ""] ?? m.stage}</Badge>
              </label>
            ))}
          </div>
        </fieldset>
        {progress && <Alert tone="accent">{progress}. Mỗi mốc phát hành được dự báo lại đúng như lúc đó; lượt đã chạy sẽ được dùng lại.</Alert>}
        {type === "D" && <p className="text-xs text-fg-subtle">Trong ngày có 27 mốc mỗi ngày nên mỗi mô hình chạy khoảng 1 phút cho 14 ngày.</p>}
        {!applied ? null : cmp.isPending ? <Skeleton className="h-40 w-full" /> : cmp.error ? <Alert>{(cmp.error as Error).message}</Alert> : <>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr>
                <th className="px-4 py-2.5">Mô hình</th><th className="px-4 text-right">MAPE mốc chung</th><th className="px-4 text-right">MAE</th>
                <th className="px-4 text-right">Lệch TB</th><th className="px-4 text-right">Sai lớn nhất</th><th className="px-4">Ngưỡng</th><th className="px-4 text-right">MAPE mọi mốc của mô hình</th></tr></thead>
              <tbody>{sorted.map((x) => (
                <tr key={x.model_version || "official"} className="border-t border-border tabular-nums">
                  <td className="px-4 py-2"><span className="mr-2 inline-block h-2 w-3 rounded-full align-middle" style={{ background: MODEL_COLORS[rows.indexOf(x) % MODEL_COLORS.length] }} />
                    <span className={x.official ? "font-medium" : "font-mono text-xs"}>{name(x.model_version)}</span></td>
                  <td className="px-4 text-right font-medium">{pct(x.common.mape)}<span className="block text-xs font-normal text-fg-subtle">{nf.format(x.common.n)} mốc</span></td>
                  <td className="px-4 text-right">{mw(x.common.mae_mw)}</td>
                  <td className="px-4 text-right">{mw(x.common.bias_mw, true)}</td>
                  <td className="px-4 text-right">{mw(x.common.max_err_mw)}</td>
                  <td className="px-4">{x.common.pass == null ? "—" : <Badge tone={x.common.pass ? "ok" : "danger"}>{x.common.pass ? "đạt" : "vượt"}</Badge>}</td>
                  <td className="px-4 text-right">{pct(x.own.mape)}<span className="block text-xs text-fg-subtle">{nf.format(x.own.n)} mốc{x.n_forecast === 0 ? ", chưa có dự báo" : ""}</span></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {rows.some((x) => x.own.n === 0) && cmp.data!.n_common > 0 && <p className="text-xs text-fg-muted">
            Chưa có dự báo đã có thực tế trong khoảng này nên không tính vào mốc chung: {rows.filter((x) => x.own.n === 0).map((x) => name(x.model_version)).join(", ")}. Bấm “Chạy dự báo và đánh giá” để tạo.</p>}
          {cmp.data && cmp.data.n_common === 0
            ? <Alert tone="warn">Các mô hình chưa có mốc chung đã có thực tế trong khoảng này. Bấm “Chạy dự báo và đánh giá” để các mô hình được chọn dự báo lại khoảng ngày này.</Alert>
            : <div className="grid gap-4 lg:grid-cols-2">
              <div><h3 className="mb-2 text-sm font-semibold">Sai số theo ngày (%)</h3><LiveChart data={daily} lines={lines} unit="%" height={240} windowPoints={120} /></div>
              <div><h3 className="mb-2 text-sm font-semibold">Sai số theo giờ trong ngày (%)</h3><LiveChart data={hourly} lines={lines} unit="%" height={240} /></div>
            </div>}
        </>}
      </CardBody>
    </Card>
  );
}
