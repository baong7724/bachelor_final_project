"use client";
import * as React from "react";
import { useState } from "react";
import { usePersisted } from "@/hooks/usePersisted";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Upload, FileSpreadsheet, Cloud, ListChecks, Download, Satellite, Pause, Play } from "lucide-react";
import { useIngestExcel, useIngestContract, useSourcesStatus, useFeeder } from "@/lib/queries";
import { apiBase } from "@/lib/api";
import { PageTitle, Card, CardBody, CardHeader, Button, Badge, Alert, Skeleton, Th, Td, Input, Field } from "@/lib/ui";
import { nf, nf2, fmtDateTime, fmtRelative } from "@/lib/utils";
import { DatePicker } from "@/components/DatePicker";
import { DateRangePicker } from "@/components/DataTable";

type JobResult = { job_id?: string; rows_ok?: number; rows_rejected?: number; dataset_version?: string; late_days?: string[] };
const isJobResult = (value: unknown): value is JobResult => {
  const job = value as JobResult | null;
  return !!job && typeof job === "object" && !Array.isArray(job)
    && (job.job_id === undefined || typeof job.job_id === "string")
    && (job.rows_ok === undefined || typeof job.rows_ok === "number")
    && (job.rows_rejected === undefined || typeof job.rows_rejected === "number");
};

export default function NhapLieu() {
  return (
    <div className="space-y-5">
      <PageTitle title="Nhập liệu & Nguồn" desc="Hệ thống của nhà máy gửi số liệu đo qua API mỗi 30 phút hoặc mỗi ngày một lần. Tệp Excel dùng để nạp lịch sử hoặc bổ sung khi API gián đoạn. Cả hai cùng một hợp đồng dữ liệu." />
      <Sources />
      <div className="grid gap-4 lg:grid-cols-2">
        <ExcelUpload />
        <ApiExample />
      </div>
      <Contract />
      <Feeder />
    </div>
  );
}

function Sources() {
  const q = useSourcesStatus();
  const s = q.data;
  return (
    <Card>
      <CardHeader title="Nguồn gửi số liệu" icon={<Satellite className="h-4 w-4" />}
        desc={s ? `Hôm nay đã nhận ${s.received_today}/${s.expected_today} kỳ ban ngày đến giờ${s.missing_today ? `, thiếu ${s.missing_today}` : ""}.` : "Mỗi hệ thống gửi số liệu có một khoá API riêng."} />
      <CardBody className="overflow-x-auto p-0">
        {q.isPending ? <Skeleton className="m-5 h-16" /> : !s?.clients.length ? <p className="p-5 text-sm text-fg-muted">Chưa có nguồn nào. Quản trị viên tạo khoá API cho hệ thống của nhà máy, khoá chỉ hiện một lần lúc tạo.</p> : (
          <table className="w-full">
            <thead><tr className="border-b border-border"><Th>Nguồn</Th><Th>Kỳ mới nhất</Th><Th>Lần gửi gần nhất</Th><Th>Cách gửi</Th><Th className="text-right">Lần gửi hôm nay</Th><Th className="text-right">Dòng bị từ chối</Th></tr></thead>
            <tbody>{s.clients.map((c) => (
              <tr key={c.id} className="border-b border-border last:border-0">
                <Td className="font-medium">{c.name}{c.revoked_at && <Badge className="ml-2" tone="danger">đã thu hồi</Badge>}</Td>
                <Td className="tabular-nums">{c.last_ts ? fmtDateTime(c.last_ts).slice(0, 16) : "—"}</Td>
                <Td className="text-fg-muted">{c.last_seen_at ? fmtRelative(c.last_seen_at) : "chưa gửi"}</Td>
                <Td>{c.median_gap_s == null ? <span className="text-fg-subtle">chưa đủ dữ liệu</span> : c.median_gap_s < 7200 ? "thời gian thực" : "theo ngày"}</Td>
                <Td className="text-right tabular-nums">{c.pushes_today}</Td>
                <Td className={`text-right tabular-nums ${c.rejected_today ? "text-danger" : ""}`}>{c.rejected_today}</Td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </CardBody>
    </Card>
  );
}

function ExcelUpload() {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [job, setJob] = usePersisted("nhap-lieu:job:v2", isJobResult);
  const excel = useIngestExcel();
  async function upload() {
    if (!file) { toast.error("Chọn tệp trước."); return; }
    try {
      const j = await excel.mutateAsync(file);
      setJob({ job_id: j.job_id, rows_ok: j.rows_ok, rows_rejected: j.rows_rejected, dataset_version: j.dataset_version, late_days: j.late_days });
      qc.invalidateQueries({ queryKey: ["dataset-versions"] });
      toast.success(`Đã nạp ${j.rows_ok ?? 0} dòng, ${j.rows_rejected ?? 0} dòng bị từ chối`);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  }
  return (
    <Card>
      <CardHeader title="Tải tệp Excel hoặc CSV" desc="Sheet đầu tiên, dòng đầu là tên cột theo hợp đồng bên dưới." icon={<FileSpreadsheet className="h-4 w-4" />} />
      <CardBody className="space-y-3">
        <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); setFile(e.dataTransfer.files?.[0] || null); }}
          className={`rounded-lg border-2 border-dashed p-8 text-center transition-colors ${drag ? "border-brand bg-brand-weak/40" : "border-border"}`}>
          <Upload className="mx-auto h-7 w-7 text-fg-subtle" />
          <div className="mt-2 text-sm">Kéo thả tệp vào đây, hoặc</div>
          <label className="mt-2 inline-block cursor-pointer rounded-lg border border-border bg-surface px-3 py-1.5 text-sm transition-colors hover:bg-surface-2">
            Chọn tệp<input type="file" accept=".csv,.xlsx" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </label>
          {file && <div className="mt-2 text-xs text-fg-muted">{file.name}, {(file.size / 1024).toFixed(1)} KB</div>}
        </div>
        <Button onClick={upload} loading={excel.isPending} className="w-full">Nạp tệp</Button>
        {job && <Alert tone={job.rows_rejected ? "warn" : "ok"}>
          Lần nạp gần nhất: {job.rows_ok ?? 0} dòng hợp lệ, {job.rows_rejected ?? 0} dòng bị từ chối.
          {job.late_days?.length ? ` Các ngày đã chốt sẽ có báo cáo phiên bản mới: ${job.late_days.map((d) => d.split("-").reverse().join("/")).join(", ")}.` : ""}
        </Alert>}
      </CardBody>
    </Card>
  );
}

function ApiExample() {
  return (
    <Card>
      <CardHeader title="API gửi số liệu" desc="Cho SCADA, DCS gateway hoặc tác vụ ETL của nhà máy." icon={<Cloud className="h-4 w-4" />} />
      <CardBody className="space-y-3 text-sm">
        <pre suppressHydrationWarning className="scroll-thin overflow-auto rounded-lg bg-surface-2 p-3 text-xs">{`curl -X POST ${apiBase()}/api/v1/ingest/measurements \\
  -H 'X-API-Key: <khoá của nguồn>' \\
  -H 'Content-Type: application/json' \\
  -d '{"batch_id":"scada-2026-12-01T10:00",
       "rows":[{"ts":"2026-12-01T10:00:00+07:00",
                "p_thuc_phat_mw":21.4,"ghi":712,
                "che_do_dieu_khien":0}]}'`}</pre>
        <ul className="list-disc space-y-1 pl-5 text-fg-muted">
          <li>Gửi lại cùng <code>batch_id</code> trả về kết quả cũ, không ghi thêm. Dùng khi mạng lỗi giữa chừng.</li>
          <li>Gửi lại một mốc đã có để sửa số liệu: giá trị mới nhất được dùng. Nếu ngày đó đã chốt, báo cáo ngày được lập lại thành phiên bản mới.</li>
          <li>Phản hồi liệt kê từng dòng bị từ chối kèm cột và lý do.</li>
        </ul>
      </CardBody>
    </Card>
  );
}

function Contract() {
  const q = useIngestContract();
  const fields = q.data?.fields ?? [];
  const range = (min: number | null, max: number | null, name: string) =>
    name === "p_thuc_phat_mw" ? `0 – ${q.data?.pmax_mw || "Pđm"}` : min == null ? "—" : `${min} – ${max}`;
  function template() {
    const url = URL.createObjectURL(new Blob(["\uFEFF" + fields.map((f) => f.name).join(",") + "\n"], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "mau_nhap_lieu.csv" });
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <Card>
      <CardHeader title="Hợp đồng dữ liệu" icon={<ListChecks className="h-4 w-4" />}
        desc={`Mỗi dòng là một kỳ ${q.data?.resolution_min ?? 30} phút, tối đa ${nf.format(q.data?.max_rows ?? 10000)} dòng mỗi lần gửi. Dòng sai kiểu, ngoài khoảng hợp lệ, trùng mốc hoặc lệch lưới thời gian bị từ chối.`}
        action={<Button size="sm" variant="outline" disabled={!fields.length} onClick={template}><Download className="h-4 w-4" />Tải tệp mẫu</Button>} />
      <CardBody>
        {q.isError ? <Alert>Không tải được hợp đồng dữ liệu. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert>
          : q.isPending ? <Skeleton className="h-40 w-full" />
            : <div className="scroll-thin overflow-x-auto" tabIndex={0} role="region" aria-label="Các cột của hợp đồng dữ liệu">
              <table className="w-full">
                <thead><tr className="border-b border-border"><Th>Cột</Th><Th>Đơn vị</Th><Th>Bắt buộc</Th><Th>Khoảng hợp lệ</Th><Th>Ý nghĩa</Th></tr></thead>
                <tbody>
                  {fields.map((f) => (
                    <tr key={f.name} className="border-b border-border last:border-0">
                      <Td className="font-mono text-xs">{f.name}</Td>
                      <Td className="text-fg-muted">{f.unit || "—"}</Td>
                      <Td>{f.required ? <Badge tone="accent">bắt buộc</Badge> : <span className="text-fg-subtle">không</span>}</Td>
                      <Td className="tabular-nums text-fg-muted">{range(f.min, f.max, f.name)}</Td>
                      <Td className="whitespace-normal text-fg-muted">{f.desc}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>}
      </CardBody>
    </Card>
  );
}

/** Demo only: the fake plant system — real weather + the plant's own measured output (synthesised after it ends). */
function Feeder() {
  const f = useFeeder();
  const s = f.data;
  const [ts, setTs] = useState("");
  const [p, setP] = useState("");
  const [re, setRe] = useState({ from: "", to: "" });
  const send = (body: Parameters<typeof f.control.mutate>[0], ok: string) =>
    f.control.mutate(body, { onSuccess: () => toast.success(ok), onError: (e) => toast.error(e instanceof Error ? e.message : String(e)) });
  if (f.isError) return null;
  return (
    <Card>
      <CardHeader title="Nguồn mô phỏng (demo)" desc="Một hệ thống giả của nhà máy, gửi qua API ở trên mỗi 30 phút mà không cần kích hoạt. Thời tiết là số liệu thực tại vị trí nhà máy (Open-Meteo). Công suất là số đo thật của nhà máy cho đúng kỳ đó (SCADA 04/2024 – 12/2026); sau khi số đo hết, công suất được tổng hợp từ thời tiết bằng các kỳ tương tự trong số đo đó. Dùng để thử mất kết nối, gửi theo ngày, sửa và gửi lại số liệu."
        action={s && <Badge tone={!s.configured ? "danger" : s.paused ? "warn" : "ok"}>{!s.configured ? "chưa có khoá API" : s.paused ? "đang ngắt" : "đang gửi"}</Badge>} />
      <CardBody className="space-y-4 text-sm">
        {!s ? <Skeleton className="h-16" /> : <>
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
            <dt className="text-fg-muted">Công suất thật</dt>
            <dd>{s.plant_from && s.plant_to ? `${fmtDateTime(s.plant_from).slice(0, 10)} – ${fmtDateTime(s.plant_to).slice(0, 10)} (${nf.format(s.plant_rows)} kỳ)` : "không có tệp số đo, mọi kỳ là tổng hợp"}</dd>
            <dt className="text-fg-muted">Tổng hợp sau đó</dt><dd>{nf.format(s.library_rows)} kỳ tương tự: {s.library}</dd>
            <dt className="text-fg-muted">Đã gửi từ khi khởi động</dt>
            <dd>{s.pushes} lô · {nf.format(s.sent?.real ?? 0)} kỳ số đo thật, {nf.format(s.sent?.synthetic ?? 0)} kỳ tổng hợp{s.sent?.correction ? `, ${s.sent.correction} kỳ sửa tay` : ""}</dd>
            <dt className="text-fg-muted">Tiến độ</dt>
            <dd>Lịch sử từ {fmtDateTime(s.start).slice(0, 10)}{s.last_ts ? `, đã gửi đến kỳ ${fmtDateTime(s.last_ts).slice(0, 16)}` : ""}{s.resending ? ` · đang gửi lại ngày ${s.resending}` : ""}</dd>
          </dl>
          {s.last_error && <Alert>Lần gửi gần nhất lỗi: {s.last_error}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!s.configured} loading={f.control.isPending}
              onClick={() => send({ action: s.paused ? "resume" : "pause" }, s.paused ? "Đã nối lại, phần bị thiếu sẽ được gửi bù" : "Đã ngắt kết nối giả")}>
              {s.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}{s.paused ? "Nối lại" : "Ngắt kết nối"}
            </Button>
            <Button size="sm" variant="ghost" disabled={!s.configured}
              onClick={() => send({ action: "mode", mode: s.mode === "batch" ? "realtime" : "batch" }, s.mode === "batch" ? "Chuyển sang gửi mỗi 30 phút" : "Chuyển sang gửi cả ngày lúc 06:00")}>
              {s.mode === "batch" ? "Chuyển sang gửi mỗi 30 phút" : "Chuyển sang gửi theo ngày"}
            </Button>
          </div>
          <form className="flex flex-wrap items-end gap-2 border-t border-border pt-3" onSubmit={(e) => {
            e.preventDefault();
            send({ action: "correct", ts: `${ts.slice(0, 16)}:00+07:00`, p: Number(p.replace(",", ".")) }, `Đã gửi số liệu sửa cho ${fmtDateTime(`${ts.slice(0, 16)}:00+07:00`).slice(0, 16)}`);
          }}>
            <Field label="Sửa số liệu tại kỳ (giờ VN)"><DatePicker withTime value={ts} onChange={setTs} /></Field>
            <Field label="Công suất mới (MW)"><Input inputMode="decimal" className="w-32" value={p} onChange={(e) => setP(e.target.value)} placeholder={nf2.format(0)} /></Field>
            <Button type="submit" size="md" variant="outline" disabled={!s.configured || !ts || !p}>Gửi bản sửa</Button>
          </form>
          <form className="flex flex-wrap items-end gap-2 border-t border-border pt-3" onSubmit={(e) => {
            e.preventDefault();
            send({ action: "resend", ...re }, `Đang gửi lại ${fmtDateTime(re.from).slice(0, 10)} – ${fmtDateTime(re.to).slice(0, 10)}`);
          }}>
            <DateRangePicker from={re.from} to={re.to} onChange={setRe} />
            <Button type="submit" size="md" variant="outline" disabled={!s.configured || !re.from || !re.to || !!s.resending}>Gửi lại khoảng này</Button>
            <p className="w-full text-xs text-fg-muted">Gửi lại các ngày đã gửi với nguồn công suất hiện tại (ví dụ sau khi nhà máy gửi số đo mới). Nền tảng giữ giá trị mới nhất của mỗi kỳ; báo cáo 7 ngày gần nhất được chốt lại.</p>
          </form>
        </>}
      </CardBody>
    </Card>
  );
}
