"use client";
import * as React from "react";
import { useSavedState } from "@/hooks/usePersisted";
import { useSite, usePeriod, PRODUCTS, thresholdOf, type PeriodRow } from "@/lib/queries";
import { PageTitle, Card, CardBody, Field, Select, EmptyState, Badge, Alert, Tabs, TabsList, TabTrigger, KeptTabContent, Skeleton, Busy } from "@/lib/ui";
import { nf, VN_TZ, addDaysISO } from "@/lib/utils";
import { snapRange } from "@/lib/datetime";
import { FilterBar, DateRangePicker } from "@/components/DataTable";
import { cn } from "@/lib/utils";
import { useRange, dmy, DayChart, biasText, biasHint, pctText } from "./shared";
import { StatusTab } from "./StatusTab";
import { TargetTab } from "./TargetTab";
import { AccuracyTab } from "./AccuracyTab";

const TABS = [
  { v: "status", label: "Hiện trạng" },
  { v: "target", label: "Dự báo theo mục tiêu" },
  { v: "day", label: "Sai số theo ngày" },
  { v: "week", label: "Theo tuần" },
  { v: "month", label: "Theo tháng" },
] as const;

export default function BaoCao() {
  const [tab, setTab] = useSavedState("bao-cao:tab:v2", "day");
  const current = TABS.some((t) => t.v === tab) ? tab : "day";
  const body: Record<string, React.ReactNode> = {
    status: <StatusTab />, target: <TargetTab />, day: <AccuracyTab />, week: <PeriodTab unit="week" />, month: <PeriodTab unit="month" />,
  };
  return (
    <div className="space-y-5">
      <PageTitle title="Báo cáo" desc={`Mọi báo cáo chỉ dùng bản chính thức, tức bản của mô hình chính (bản dự phòng được ghi rõ). Sai số QĐ67 chốt tự động lúc 00:30 mỗi ngày (giờ ${VN_TZ}); ngày thiếu dự báo được ghi nhận và không được tính là chính thức.`} />
      <Tabs value={current} onValueChange={setTab}>
        <TabsList className="flex-wrap">
          {TABS.map((t) => <TabTrigger key={t.v} value={t.v}>{t.label}</TabTrigger>)}
        </TabsList>
        {/* Panels stay mounted (hidden) so filters, the open day and the picked target survive a tab switch. */}
        {TABS.map((t) => <KeptTabContent key={t.v} value={t.v} active={current === t.v} className="space-y-4 pt-4">{body[t.v]}</KeptTabContent>)}
      </Tabs>
    </div>
  );
}

function PeriodTab({ unit }: { unit: "week" | "month" }) {
  const site = useSite();
  const [picked, setRange, end] = useRange(unit, unit === "week" ? 77 : 334);
  const range = snapRange(picked, unit);
  const [type, setType] = useSavedState(`bao-cao:${unit}:type:v2`, "D1");
  const q = usePeriod(unit, range.from, range.to, type);
  const rows = q.data?.rows ?? [];
  const label = (p: string) => unit === "month" ? `T${+p.slice(5, 7)}/${p.slice(0, 4)}` : `${dmy(p).slice(0, 5)}–${dmy(addDaysISO(p, 6)).slice(0, 5)}`;
  const thr = thresholdOf(site, type);
  const noun = unit === "week" ? "tuần" : "tháng";
  return (
    <>
      <FilterBar>
        <Field label="Sản phẩm"><Select value={type} onChange={(e) => setType(e.target.value)}>{PRODUCTS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</Select></Field>
        <DateRangePicker from={range.from} to={range.to} onChange={setRange} end={end} />
      </FilterBar>
      <p className="text-sm text-fg-muted">Khoảng được nới ra trọn {unit === "week" ? "tuần (thứ Hai–Chủ nhật)" : "tháng"}. Sai số của {noun} tính trên toàn bộ mốc được chấm trong {noun} (tổng APE chia số mốc), không phải trung bình các ngày.</p>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.isPending ? <Skeleton className="h-48 w-full" /> : rows.length === 0 ? <EmptyState title="Chưa có ngày nào được chốt trong khoảng này" hint="Thử chọn khoảng dài hơn." />
        : <Busy busy={q.isPlaceholderData} className="space-y-4">
          <Card><CardBody><DayChart data={[...rows].reverse().map((r) => ({ x: label(r.period), y: r.mape, tone: r.mape == null ? "muted" : r.mape <= thr ? "ok" : "danger" }))} unit="%" threshold={thr} barName={`Sai số ${noun}`} /></CardBody></Card>
          <Card><CardBody className="overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-left text-xs text-fg-muted"><tr>
                <th className="px-4 py-2.5">Kỳ</th><th className="px-4 text-right">Sai số</th><th className="px-4">Ngưỡng {nf.format(thr)}%</th>
                <th className="px-4 text-right">Lệch TB</th><th className="px-4 text-right">APE lớn nhất</th>
                <th className="px-4 text-right">Ngày đạt / đã chốt</th><th className="px-4 text-right">Ngày thiếu dự báo</th><th className="px-4 text-right">Phủ dự báo</th>
                <th className="px-4 text-right">Mốc dự phòng</th><th className="px-4 text-right">Sản lượng DB / TT (MWh)</th></tr></thead>
              <tbody>{rows.map((r: PeriodRow) => {
                const cov = r.n_expected ? Math.min(1, (r.n_points + r.n_curtailed) / r.n_expected) : null;
                return (
                  <tr key={r.period} className="border-t border-border tabular-nums">
                    <td className="px-4 py-2">{label(r.period)}</td>
                    <td className="px-4 text-right font-medium">{pctText(r.mape)}</td>
                    <td className="px-4">{r.mape == null ? "—" : <Badge tone={r.mape <= thr ? "ok" : "danger"}>{r.mape <= thr ? "đạt" : "vượt"}</Badge>}</td>
                    <td className="px-4 text-right" title={biasHint(r.bias_mw)}>{biasText(r.bias_mw)}</td>
                    <td className="px-4 text-right">{pctText(r.max_ape)}</td>
                    <td className="px-4 text-right">{r.days_pass}/{r.days}</td>
                    <td className={cn("px-4 text-right", r.days_incomplete && "font-medium text-[var(--brand-strong)]")}>{r.days_incomplete ?? 0}</td>
                    <td className="px-4 text-right">{cov == null ? "—" : `${nf.format(Math.round(cov * 100))}%`}</td>
                    <td className="px-4 text-right">{r.fallback_slots}</td>
                    <td className="px-4 text-right">{r.energy_pred_mwh != null ? nf.format(Math.round(r.energy_pred_mwh)) : "—"} / {r.energy_actual_mwh != null ? nf.format(Math.round(r.energy_actual_mwh)) : "—"}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </CardBody></Card>
        </Busy>}
    </>
  );
}
