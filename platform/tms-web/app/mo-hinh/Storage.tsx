"use client";
import * as React from "react";
import { toast } from "sonner";
import { HardDrive } from "lucide-react";
import { useModelStorage, useCleanupModels, productLabel, type ModelFile } from "@/lib/queries";
import { Card, CardBody, CardHeader, Alert, Button, Skeleton } from "@/lib/ui";
import { cn, fmtBytes } from "@/lib/utils";
import { fmtDate } from "@/lib/datetime";
import { errMsg } from "./shared";

const sum = (rows: ModelFile[]) => rows.reduce((s, r) => s + (r.bytes ?? 0), 0);
const ORDER = ["D", "D1", "D2"];
const COLS = "sm:grid-cols-[auto_minmax(0,1fr)_6rem_minmax(0,18rem)_5.5rem]";

/**
 * Model files on the registry volume and the retention rule (retention.py). Records are kept
 * for good; a file goes only after a person has seen the list and pressed the button.
 */
export function Storage() {
  const q = useModelStorage();
  const cleanup = useCleanupModels();
  const [open, setOpen] = React.useState(false);
  const [kept, setKept] = React.useState<ReadonlySet<string>>(() => new Set());
  const listId = React.useId();

  if (q.isPending) return <Skeleton className="h-40 w-full" />;
  if (q.isError) return <Card><CardBody><Alert tone="warn">Chưa đọc được dung lượng file mô hình. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert></CardBody></Card>;

  const { rows, policy, disk, datasets_bytes } = q.data;
  const present = rows.filter((r) => r.present);
  const removable = rows.filter((r) => r.reason)
    .sort((a, b) => ORDER.indexOf(a.forecast_type) - ORDER.indexOf(b.forecast_type) || (b.bytes ?? 0) - (a.bytes ?? 0));
  const chosen = removable.filter((r) => !kept.has(r.version));
  const removed = rows.filter((r) => !r.present && r.deleted_at);
  const toggle = (v: string) => setKept((s) => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n; });

  async function run() {
    const size = fmtBytes(sum(chosen));
    if (!window.confirm(`Xoá vĩnh viễn ${chosen.length} file mô hình (${size})?\n\nHồ sơ của các phiên bản này vẫn giữ (sai số, dữ liệu, mã nguồn, dự báo đã phát), nhưng chúng sẽ không chạy lại hay khôi phục được nữa.`)) return;
    try {
      const out = await cleanup.mutateAsync(chosen.map((r) => r.version));
      toast.success(`Đã dọn ${out.deleted.length} file, giải phóng ${fmtBytes(out.freed_bytes)}`);
      if (out.skipped.length) toast.info(`${out.skipped.length} file được giữ lại vì phiên bản vừa đổi trạng thái`);
      setOpen(false);
      setKept(new Set());
    } catch (e) { toast.error(errMsg(e)); }
  }

  return <Card>
    <CardHeader title="Dung lượng file mô hình" icon={<HardDrive className="h-4 w-4" />}
      desc="Mọi kỳ dự báo. Hồ sơ của từng phiên bản (sai số, dữ liệu, mã nguồn, dự báo đã phát) được giữ mãi; chỉ file của bản sẽ không chạy lại mới được dọn, và chỉ khi bạn bấm." />
    <CardBody className="space-y-4">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Stat label="File mô hình" value={fmtBytes(sum(present))} note={`${present.length} file`} />
        <Stat label="Có thể dọn" value={fmtBytes(sum(removable))} note={removable.length ? `${removable.length} file` : "không có"} strong={removable.length > 0} />
        <Stat label="Dữ liệu huấn luyện đã chốt" value={fmtBytes(datasets_bytes)} note="không dọn" />
        <Stat label="Ổ đĩa còn trống" value={disk ? fmtBytes(disk.free) : "—"} note={disk ? `trên ${fmtBytes(disk.total)}` : undefined} />
      </dl>
      <p className="max-w-3xl text-xs text-fg-muted">
        Được dọn: file của bản bị loại hoặc thử nghiệm quá {policy.stale_days} ngày, và bản lưu trữ ngoài {policy.keep_retired} bản gần nhất của mỗi kỳ (các bản này vẫn khôi phục được).
        Không bao giờ dọn: mô hình chính, bản chạy song song, bản chờ chạy song song và file gốc của nhóm nghiên cứu.
        {removed.length > 0 && ` Đã dọn trước đây ${removed.length} file.`}
      </p>
      {removable.length === 0 ? <p className="text-sm text-fg-muted">Chưa có file nào cần dọn.</p> : <>
        <Button variant="outline" size="sm" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
          {open ? "Ẩn danh sách" : `Xem trước ${removable.length} file sẽ dọn`}
        </Button>
        {open && <div id={listId} className="space-y-3">
          <ul aria-label="File mô hình có thể dọn; bỏ chọn để giữ lại lần này" className="divide-y divide-border rounded-lg border border-border">
            <li aria-hidden className={cn("hidden gap-x-3 bg-surface-2 px-3 py-2 text-xs font-medium text-fg-muted sm:grid", COLS)}>
              <span className="w-4" /><span>Phiên bản</span><span>Kỳ</span><span>Vì sao dọn được</span><span className="text-right">Dung lượng</span>
            </li>
            {removable.map((r) => {
              const on = !kept.has(r.version);
              const why = <>{r.reason}{r.since && <span className="text-fg-muted">, từ {fmtDate(r.since)}</span>}</>;
              return <li key={r.version}>
                <label className={cn("grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm hover:bg-surface-2/60", COLS, !on && "text-fg-subtle")}>
                  <input type="checkbox" className="row-span-2 h-4 w-4 cursor-pointer accent-[var(--brand)] sm:row-span-1" checked={on} onChange={() => toggle(r.version)} />
                  <span className="min-w-0 truncate font-mono text-xs" title={r.version}>{r.version}</span>
                  <span className="hidden text-xs sm:block">{productLabel(r.forecast_type)}</span>
                  <span className="hidden text-xs sm:block">{why}</span>
                  <span className="text-right tabular-nums">{fmtBytes(r.bytes)}</span>
                  <span className="col-span-2 text-xs sm:hidden">{productLabel(r.forecast_type)}: {why}</span>
                </label>
              </li>;
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="danger" size="sm" disabled={!chosen.length} loading={cleanup.isPending} onClick={run}>
              Dọn {chosen.length} file ({fmtBytes(sum(chosen))})
            </Button>
            {kept.size > 0 && <span className="text-xs text-fg-muted">Giữ lại lần này: {kept.size} file</span>}
          </div>
        </div>}
      </>}
    </CardBody>
  </Card>;
}

function Stat({ label, value, note, strong }: { label: string; value: string; note?: string; strong?: boolean }) {
  return <div className="min-w-0">
    <dt className="text-xs text-fg-muted">{label}</dt>
    <dd className={`mt-0.5 text-lg font-semibold tabular-nums ${strong ? "text-[var(--brand-strong)]" : ""}`}>{value}</dd>
    {note && <dd className="text-xs text-fg-subtle">{note}</dd>}
  </div>;
}
