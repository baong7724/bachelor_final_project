"use client";
import * as React from "react";
import { FileBarChart, Download, FileOutput, ChevronLeft, ChevronRight } from "lucide-react";
import { apiBase } from "@/lib/api";
import { useSite, useTargets, useTargetReport, productLabel, thresholdOf, type TargetReport } from "@/lib/queries";
import { useToday } from "@/hooks/useNow";
import { useSavedState } from "@/hooks/usePersisted";
import { Card, CardBody, CardHeader, Button, Field, EmptyState, Stat, Badge, Alert, Skeleton, Busy } from "@/lib/ui";
import { LiveChart, SERIES } from "@/components/Chart";
import { FilterBar } from "@/components/DataTable";
import { DatePicker } from "@/components/DatePicker";
import { daySlots } from "@/lib/series";
import { nf, nf2, fmtDateTime, fmtTime, addDaysISO } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { dmy, biasText, biasHint, pctText, SlotErrorChart } from "./shared";

const ISSUE_COLORS = ["var(--chart-7)", "var(--chart-3)", "var(--chart-5)"];
const hm = (ts: string) => fmtTime(ts);
const issueLabel = (ts: string) => `${hm(ts)} ngày ${fmtDateTime(ts).slice(0, 5)}`;

export function TargetTab() {
  const site = useSite();
  const targets = useTargets().data?.targets ?? [];
  const [type, setType] = useSavedState("bao-cao:target:type:v2", "D1");
  const [picked, setDate] = useSavedState("bao-cao:target:date:v1", "", true);
  const today = useToday();
  const lead = type === "D2" ? 2 : type === "D1" ? 1 : 0;
  const def = today ? addDaysISO(today, lead) : "";
  const date = picked || def;
  const q = useTargetReport(type, date);
  const r = q.data;
  const thr = thresholdOf(site, type);
  const open = (path: string) => window.open(`${apiBase()}${path}?type=${type}&date=${date}`, "_blank");

  return (
    <>
      <div className="grid gap-3 md:grid-cols-3" role="radiogroup" aria-label="Mục tiêu dự báo">
        {targets.map((t) => (
          <button key={t.type} role="radio" aria-checked={type === t.type} onClick={() => setType(t.type)}
            className={cn("rounded-xl border p-4 text-left transition-colors", type === t.type ? "border-brand bg-brand-weak/50" : "border-border bg-surface hover:bg-surface-2")}>
            <div className="text-sm font-semibold">{t.label}</div>
            <div className="mt-1 text-xs text-fg-muted">Dự báo {t.horizon}, phát hành {t.issue}.</div>
            <div className="mt-1 text-xs text-fg-subtle">Bản dùng để báo cáo: {t.rule}.</div>
          </button>
        ))}
      </div>
      <FilterBar>
        <Field label="Ngày được dự báo">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" className="h-10 w-10 p-0" aria-label="Ngày trước" disabled={!date} onClick={() => setDate(addDaysISO(date, -1))}><ChevronLeft className="h-4 w-4" /></Button>
            <DatePicker value={date} onChange={setDate} />
            <Button variant="outline" size="sm" className="h-10 w-10 p-0" aria-label="Ngày sau" disabled={!date} onClick={() => setDate(addDaysISO(date, 1))}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        </Field>
        {picked && picked !== def && <Button variant="ghost" className="h-10" onClick={() => setDate("")}>{lead === 0 ? "Về hôm nay" : lead === 1 ? "Về ngày mai" : "Về ngày kia"}</Button>}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" disabled={!r?.rows.length} onClick={() => open("/api/v1/export/forecast")}><Download className="h-4 w-4" />Xuất báo cáo CSV</Button>
          <Button variant="outline" disabled={!r?.rows.length} onClick={() => open("/api/v1/export/nsmo")}><FileOutput className="h-4 w-4" />File nộp NSMO</Button>
        </div>
      </FilterBar>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.isPending ? <Skeleton className="h-64 w-full" /> : !r?.rows.length
        ? <EmptyState icon={<FileBarChart className="h-7 w-7" />} title={`Chưa có bản ${productLabel(type).toLowerCase()} chính thức cho ngày ${dmy(date)}`}
          hint={type === "D" ? "Bản Trong ngày được phát hành mỗi 30 phút từ 05:35 của chính ngày đó." : `Bản ${productLabel(type).toLowerCase()} cho ngày này được phát hành lúc 07:30 và 14:30 ngày ${dmy(addDaysISO(date, -lead))}.`} />
        : <Busy busy={q.isPlaceholderData} className="space-y-4"><Report r={r} type={type} date={date} threshold={thr} pmax={site.pmax_mw} /></Busy>}
    </>
  );
}

function Report({ r, type, date, threshold, pmax }: { r: TargetReport; type: string; date: string; threshold: number; pmax: number }) {
  const s = r.summary;
  const acc = s.accuracy;
  const graded = r.rows.filter((x) => x.ape_pct != null);
  const actualMWh = r.rows.reduce((a, x) => a + (x.p_actual_mw ?? 0) * 0.5, 0);
  const predSoFar = r.rows.filter((x) => x.p_actual_mw != null).reduce((a, x) => a + x.p_pred_mw * 0.5, 0);
  const worst = graded.reduce<(typeof graded)[number] | null>((w, x) => (!w || (x.ape_pct ?? 0) > (w.ape_pct ?? 0) ? x : w), null);
  const reported = r.issues.at(-1);

  // Each issue graded on the same timestamps as the reported stream.
  const actualAt = new Map(graded.map((x) => [x.valid_ts, x.p_actual_mw as number]));
  const issues = r.issues.map((is) => {
    let e = 0, n = 0, peak = 0;
    for (const x of is.rows) {
      peak = Math.max(peak, x.p_pred_mw);
      const a = actualAt.get(x.valid_ts);
      if (a != null) { e += Math.abs(x.p_pred_mw - a); n++; }
    }
    return { ...is, energy: is.rows.reduce((a, x) => a + x.p_pred_mw * 0.5, 0), peak, mape: n && pmax > 0 ? (e / n / pmax) * 100 : null };
  });

  // Chart over the whole target day: reported stream bold, earlier issues dashed, P10–P90 of the reported one.
  const pred = new Map(r.rows.map((x) => [Date.parse(x.valid_ts), x]));
  const band = new Map((reported?.rows ?? []).map((x) => [Date.parse(x.valid_ts), x]));
  const others = issues.slice(0, -1);
  const byIssue = others.map((is) => new Map(is.rows.map((x) => [Date.parse(x.valid_ts), x.p_pred_mw])));
  const data = daySlots(date).map((t) => {
    const p = pred.get(t), b = band.get(t);
    const row: Record<string, number | string | null> = {
      t: fmtTime(new Date(t)), pred: p?.p_pred_mw ?? null, actual: p?.p_actual_mw ?? null,
      lo: b?.p10_mw ?? null, span: b?.p10_mw != null && b?.p90_mw != null ? b.p90_mw - b.p10_mw : null,
    };
    byIssue.forEach((m, i) => { row[`i${i}`] = m.get(t) ?? null; });
    return row;
  });
  const lines = [{ key: "pred", name: type === "D" ? "Dự báo chính thức (bản mới nhất trước mốc)" : `Bản báo cáo, ${reported ? issueLabel(reported.issued_at) : ""}`, color: SERIES.pred },
    ...others.map((is, i) => ({ key: `i${i}`, name: `Bản ${issueLabel(is.issued_at)}`, color: ISSUE_COLORS[i % ISSUE_COLORS.length] }))];

  // Plain-language summary, so the operator does not have to read every tile.
  const parts = [`${productLabel(type)} cho ngày ${dmy(date)}: ${reported ? `bản phát hành ${issueLabel(reported.issued_at)} ` : ""}dự báo ${nf.format(Math.round(s.energy_pred_mwh))} MWh, đỉnh ${nf2.format(s.peak_pred_mw)} MW${s.peak_ts ? ` lúc ${fmtTime(s.peak_ts)}` : ""}.`];
  if (acc.mape != null) {
    parts.push(`Trên ${acc.n} mốc ban ngày đã có thực tế, sai số ${nf2.format(acc.mape)}% (${acc.pass ? "đạt" : "vượt"} ngưỡng ${nf.format(threshold)}%), ${biasHint(acc.bias_mw)} trung bình ${nf2.format(Math.abs(acc.bias_mw ?? 0))} MW${worst ? `; sai nhiều nhất lúc ${fmtTime(worst.valid_ts)} (${nf2.format(worst.ape_pct ?? 0)}%)` : ""}.`);
  } else parts.push("Chưa có số liệu thực tế để chấm.");
  if (issues.length > 1) {
    const d = issues[issues.length - 1].energy - issues[0].energy;
    parts.push(`Bản ${hm(issues.at(-1)!.issued_at)} ${Math.abs(d) < 0.5 ? "gần như không đổi" : `${d > 0 ? "tăng" : "giảm"} ${nf.format(Math.round(Math.abs(d)))} MWh`} so với bản ${hm(issues[0].issued_at)}.`);
  }
  if (s.coverage < 0.95 && s.n_expected > 0) parts.push(`Thiếu dự báo ở ${Math.round((1 - s.coverage) * s.n_expected)} mốc ban ngày.`);

  return (
    <>
      <Card><CardBody className="text-sm leading-relaxed">{parts.join(" ")}</CardBody></Card>
      {s.fallback_runs > 0 && <Alert tone="warn">{s.fallback_runs} bản phát hành dùng cho ngày này là bản dự phòng (mô hình chính không chạy được lúc đó). Xem truy vết bên dưới.</Alert>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
        <Stat label="Sản lượng dự báo" value={`${nf.format(Math.round(s.energy_pred_mwh))} MWh`}
          sub={s.n_with_actual ? `thực tế đến nay ${nf.format(Math.round(actualMWh))} / dự báo ${nf.format(Math.round(predSoFar))} MWh` : `${s.n_steps} mốc 30 phút`} />
        <Stat label="Đỉnh dự báo" value={`${nf2.format(s.peak_pred_mw)} MW`} sub={s.peak_ts ? `lúc ${fmtTime(s.peak_ts)}` : undefined} />
        <Stat label="Sai số đến nay" value={pctText(acc.mape)} tone={acc.pass == null ? "default" : acc.pass ? "ok" : "danger"}
          sub={acc.mape != null ? `ngưỡng ${nf.format(threshold)}%, ${acc.n} mốc ban ngày` : "chờ số liệu thực tế"} />
        <Stat label="Lệch trung bình" value={biasText(acc.bias_mw)} sub={acc.mae_mw != null ? `${biasHint(acc.bias_mw)}; sai tuyệt đối TB ${nf2.format(acc.mae_mw)} MW` : "chờ số liệu thực tế"} />
        <Stat label="Phủ dự báo" value={s.n_expected ? `${nf.format(Math.round(s.coverage * 100))}%` : "—"} tone={s.n_expected && s.coverage < 0.95 ? "warn" : "default"}
          sub={s.n_expected ? `mốc ban ngày có thực tế được dự báo` : "chờ số liệu thực tế"} />
      </div>
      <Card>
        <CardHeader title={`${productLabel(type)} cho ngày ${dmy(date)}`}
          desc={others.length ? "Đường đậm là bản dùng để báo cáo; đường đứt là bản phát hành sớm hơn; vùng mờ là khoảng P10–P90 của bản báo cáo." : "Bản chính thức theo quy tắc báo cáo, so với thực tế khi đã có."} />
        <CardBody><LiveChart data={data} lines={lines} yMax={pmax || undefined} unit="MW" height={300} windowPoints={48} /></CardBody>
      </Card>
      {graded.length > 0 && (
        <Card>
          <CardHeader title="Sai số từng mốc (dự báo − thực tế)" desc={`Cột đỏ: APE vượt ${nf.format(threshold)}% Pđm (đường đứt); cột xám: mốc giới hạn công suất, không chấm.`} />
          <CardBody><SlotErrorChart rows={r.rows} thresholdPct={threshold} pmax={pmax} /></CardBody>
        </Card>
      )}
      {issues.length > 0 && (
        <Card>
          <CardHeader title="Các bản phát hành cho ngày này" desc="Sai số tính trên cùng các mốc đã có thực tế, để so sánh công bằng." />
          <CardBody className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr>
                <th className="px-4 py-2.5">Phát hành</th><th className="px-4 text-right">Sản lượng (MWh)</th><th className="px-4 text-right">Đỉnh (MW)</th>
                <th className="px-4 text-right">Sai số đến nay</th><th className="px-4">Ghi chú</th></tr></thead>
              <tbody>{issues.map((is, i) => (
                <tr key={is.run_id} className="border-t border-border tabular-nums">
                  <td className="px-4 py-2">{fmtDateTime(is.issued_at).slice(0, 16)}</td>
                  <td className="px-4 text-right">{nf2.format(is.energy)}</td>
                  <td className="px-4 text-right">{nf2.format(is.peak)}</td>
                  <td className={cn("px-4 text-right font-medium", is.mape == null ? "text-fg-subtle" : is.mape <= threshold ? "text-ok" : "text-danger")}>{pctText(is.mape)}</td>
                  <td className="px-4">{i === issues.length - 1 && <Badge tone="accent">dùng để báo cáo</Badge>}{is.fallback && <Badge tone="warn" className="ml-1">dự phòng</Badge>}</td>
                </tr>
              ))}</tbody>
            </table>
          </CardBody>
        </Card>
      )}
      <details className="rounded-xl border border-border bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-medium">Truy vết các bản phát hành được dùng ({r.runs.length})</summary>
        <ul className="mt-3 space-y-2">{r.runs.map((x) => (
          <li key={x.id} className="border-b border-border pb-2 last:border-0">
            <div className="flex flex-wrap gap-x-4"><span className="tabular-nums">Phát hành {fmtDateTime(x.slot_ts ?? x.origin_ts).slice(0, 16)}</span><span className="font-mono text-xs text-fg-muted">{x.model_version}</span></div>
            <div className="text-xs text-fg-muted">Bản tin thời tiết {x.weather_issued_at ? fmtDateTime(x.weather_issued_at).slice(0, 16) : "—"}, số liệu đo đến {x.data_cutoff_at ? fmtDateTime(x.data_cutoff_at).slice(0, 16) : "không dùng"}</div>
            {x.fallback_reason && <div className="text-xs text-[var(--brand-strong)]">Dự phòng: {x.fallback_reason}</div>}
          </li>
        ))}</ul>
      </details>
    </>
  );
}
