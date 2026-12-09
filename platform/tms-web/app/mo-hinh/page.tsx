"use client";
import * as React from "react";
import { useSavedState } from "@/hooks/usePersisted";
import { toast } from "sonner";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Cpu, Database, CalendarClock, PackagePlus } from "lucide-react";
import { Overview } from "./Overview";
import { mape, pct, day, STAGE, JOB, family, verdict, usePromoteAction, useStageAction } from "./shared";
import {
  useModelVersions, useDatasetVersions, useTrainingJobs, useStartTraining, useUploadModel, useBounds, useSite,
  useSchedules, useSaveSchedule, scheduleCadence, productLabel,
  FORECAST_TYPES, type ModelVersion, type DatasetVersion, type Schedule,
} from "@/lib/queries";
import { PageTitle, Card, CardBody, CardHeader, Alert, EmptyState, Badge, Skeleton, Button, Field, Select, Input } from "@/lib/ui";
import { nf, fmtDateTime, fmtTime } from "@/lib/utils";
import { DataTable, SearchInput, type Column } from "@/components/DataTable";
import { useTableState, tablePage, pageRows } from "@/hooks/useTable";

const FAMILIES = [
  { v: 48, label: "Công suất đo 24 giờ gần nhất + thời tiết dự báo" },
  { v: 0, label: "Chỉ thời tiết dự báo" },
];
const VIEWS = [
  { v: "tong-quan", label: "Tổng quan" },
  { v: "huan-luyen", label: "Huấn luyện" },
  { v: "lich", label: "Lịch tự động" },
  { v: "phien-ban", label: "Phiên bản" },
];

export default function MoHinh() {
  return <React.Suspense fallback={<Skeleton className="h-48 w-full" />}><Workspace /></React.Suspense>;
}

function Workspace() {
  const params = useSearchParams();
  const [savedType, setType] = useSavedState("pipeline:type:v1", "D1");
  const requestedType = params.get("type");
  const type = FORECAST_TYPES.find((t) => t.v === requestedType)?.v ?? FORECAST_TYPES.find((t) => t.v === savedType)?.v ?? "D1";
  const view = VIEWS.find((v) => v.v === params.get("tab"))?.v ?? "tong-quan";
  const href = (tab: string, horizon = type) => `/mo-hinh?tab=${tab}&type=${horizon}`;

  return (
    <div className="min-w-0 space-y-5">
      <PageTitle title="Mô hình & MLOps" desc="Quản lý mô hình dự báo công suất Thác Mơ: theo dõi sai số, huấn luyện lại khi có số liệu mới và quyết định khi nào đổi mô hình chính."
        right={<Field label="Kỳ dự báo"><Select value={type} onChange={(e) => {
          setType(e.target.value);
          window.history.pushState(null, "", href(view, e.target.value));
        }}>{FORECAST_TYPES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</Select></Field>} />
      <nav aria-label="Quản lý mô hình" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-border">
        {VIEWS.map((v) => <Link key={v.v} href={href(v.v)} scroll={false} aria-current={view === v.v ? "page" : undefined}
          className={`border-b-2 py-2 text-sm font-medium ${view === v.v ? "border-brand text-fg" : "border-transparent text-fg-muted hover:text-fg"}`}>
          {v.label}
        </Link>)}
      </nav>
      {view === "tong-quan" ? <Summary type={type} /> : view === "huan-luyen" ? <Training type={type} />
        : view === "lich" ? <Schedules type={type} /> : <Registry type={type} />}
    </div>
  );
}

function Summary({ type }: { type: string }) {
  const models = useModelVersions();
  const jobs = useTrainingJobs();
  const schedules = useSchedules();
  const bounds = useBounds();
  const site = useSite();
  return <Overview type={type} site={site} models={models} jobs={jobs} schedules={schedules} bounds={bounds} />;
}

function Training({ type }: { type: string }) {
  const requestedData = useSearchParams().get("data") ?? "";
  return <div className="grid gap-4 xl:grid-cols-[minmax(0,23rem)_minmax(0,1fr)]">
    <div className="min-w-0 space-y-4"><TrainForm key={type + requestedData} type={type} requestedData={requestedData} /><UploadModel type={type} /></div>
    <Jobs type={type} />
  </div>;
}

function UploadModel({ type }: { type: string }) {
  const upload = useUploadModel();
  const [file, setFile] = React.useState<File | null>(null);
  const [error, setError] = React.useState("");
  return <Card>
    <CardHeader title="Đăng ký mô hình từ nhóm nghiên cứu" icon={<PackagePlus className="h-4 w-4" />}
      desc="Tệp .joblib dạng {model, configuration}. Hệ thống kiểm tra cấu hình, chấm trên dữ liệu sau khoảng huấn luyện của mô hình, rồi lưu làm ứng viên." />
    <CardBody>
      <form className="space-y-3" onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        setError("");
        try { await upload.mutateAsync({ type, file }); toast.success(`Đã nhận ${file.name}, đang đánh giá`); setFile(null); }
        catch (e) { setError(e instanceof Error ? e.message : String(e)); }
      }}>
        <Field label={`Tệp mô hình cho kỳ ${type}`} hint="configuration cần horizon_steps đúng kỳ dự báo; nên khai báo train_to để đánh giá không bị lạc quan.">
          <Input type="file" accept=".joblib" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Alert tone="warn">Chỉ tải tệp do nhóm nghiên cứu cung cấp: tệp .joblib có thể chạy mã khi được mở.</Alert>
        {error && <div role="alert"><Alert>{error}</Alert></div>}
        <Button type="submit" disabled={!file} loading={upload.isPending}>Tải lên và đánh giá</Button>
      </form>
    </CardBody>
  </Card>;
}

const TRIGGER: Record<string, string> = {
  manual: "thủ công", schedule: "định kỳ", mape: "MAPE 7 ngày vượt ngưỡng", upload: "tải lên từ nhóm nghiên cứu", bootstrap: "khởi tạo",
};

function Registry({ type }: { type: string }) {
  const q = useModelVersions();
  const rows = (q.data?.rows ?? []).filter((r) => r.forecast_type === type);
  return <>
    {q.isError ? <Alert>Không tải được phiên bản mô hình. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert>
      : q.isPending ? <Skeleton className="h-48 w-full" />
        : rows.length === 0 ? <EmptyState title="Chưa có phiên bản cho kỳ dự báo này" hint="Vào Huấn luyện để tạo phiên bản đầu tiên." />
          : <Versions rows={rows} />}
    <details className="rounded-xl border border-border bg-surface p-4">
      <summary className="cursor-pointer text-sm font-medium">Truy vết phiên bản dữ liệu</summary>
      <div className="mt-4"><Datasets type={type} /></div>
    </details>
  </>;
}


const dataLabel = (d: DatasetVersion) =>
  `${d.kind === "training_snapshot" ? "Dữ liệu đã dùng huấn luyện" : "Lần nạp"} ${d.version.slice(0, 28)}, tới kỳ ${d.row_to ? fmtDateTime(d.row_to).slice(0, 16) : "—"}`;

function TrainForm({ type, requestedData }: { type: string; requestedData: string }) {
  const start = useStartTraining();
  const datasets = (useDatasetVersions().data?.rows ?? []).filter((d) => d.row_to);
  const [data, setData] = React.useState(requestedData);
  const [f, setF] = useSavedState("mo-hinh:training:v3", { holdout_days: 60, n_estimators: 0, auto_promote: false, lookback: 48 });
  const [error, setError] = React.useState("");
  const anchored = type !== "D";
  const lookback = anchored ? 0 : f.lookback;
  return <Card>
    <CardHeader title="Huấn luyện thủ công" icon={<Cpu className="h-4 w-4" />} desc="Tạo một phiên bản mới cho sản phẩm đã chọn. Phiên bản mới là ứng viên; bật chạy song song ở tab Phiên bản để theo dõi trước khi dùng." />
    <CardBody>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try { await start.mutateAsync({ ...f, lookback, type, n_estimators: f.n_estimators || null, ...(data ? { dataset_version: data } : {}) }); toast.success("Đã đưa lượt huấn luyện vào hàng chờ"); }
        catch (e) { setError(e instanceof Error ? e.message : String(e)); }
      }}>
        <Field label="Đầu vào khi dự báo" hint={anchored ? "Ngày tới và ngày kia được dự báo cho cả ngày từ trước, nên chỉ dùng thời tiết dự báo." : "Chế độ chỉ thời tiết dùng làm dự phòng khi nhà máy chưa gửi công suất đo gần đây."}>
          <Select className="min-w-0 w-full" value={lookback} disabled={anchored} onChange={(e) => setF({ ...f, lookback: +e.target.value })}>{FAMILIES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</Select>
        </Field>
        <Field label="Phiên bản dữ liệu" hint={data ? "Huấn luyện trên dữ liệu đúng như lúc phiên bản này được tạo: mọi kỳ tới mốc cuối của nó, đã nạp trước thời điểm đó. 60 ngày cuối của phần này dùng để kiểm tra." : "Dùng toàn bộ số liệu đang có."}>
          <Select className="min-w-0 w-full" value={data} onChange={(e) => setData(e.target.value)}>
            <option value="">Toàn bộ dữ liệu hiện có</option>
            {data && !datasets.some((d) => d.version === data) && <option value={data}>{data}</option>}
            {datasets.map((d) => <option key={d.version} value={d.version}>{dataLabel(d)}</option>)}
          </Select>
        </Field>
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">Tuỳ chọn nâng cao</summary>
          <div className="mt-3 space-y-3">
            <Field label="Số ngày cuối dành để kiểm tra"><Input required type="number" min={14} max={180} value={f.holdout_days} onChange={(e) => setF({ ...f, holdout_days: +e.target.value })} /></Field>
            <Field label="Số cây" hint="Để trống: giữ tham số của mô hình đang dùng."><Input type="number" min={10} max={200} placeholder="theo mô hình đang dùng" value={f.n_estimators || ""} onChange={(e) => setF({ ...f, n_estimators: +e.target.value })} /></Field>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.auto_promote} onChange={(e) => setF({ ...f, auto_promote: e.target.checked })} />Tự dùng phiên bản mới nếu qua kiểm tra</label>
          </div>
        </details>
        {f.auto_promote ? <Alert tone="warn">Đang bật tự động đổi mô hình chính cho lần chạy này.</Alert> : <p className="text-xs text-fg-muted">Không tự đổi mô hình chính sau khi huấn luyện.</p>}
        {error && <div role="alert"><Alert>{error}</Alert></div>}
        <Button type="submit" loading={start.isPending}>Bắt đầu huấn luyện</Button>
      </form>
    </CardBody>
  </Card>;
}

function Jobs({ type }: { type: string }) {
  const q = useTrainingJobs();
  const jobs = (q.data?.rows ?? []).filter((j) => j.forecast_type === type);
  const [expanded, setExpanded] = React.useState(false);
  return <Card>
    <CardHeader title="Lịch sử huấn luyện" desc="Kết quả cập nhật tự động. Sai số ban ngày (MAPE) càng thấp càng tốt." />
    <CardBody className="space-y-3">
      {q.isError ? <Alert>Không tải được lượt huấn luyện. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert>
        : q.isPending ? <Skeleton className="h-32 w-full" /> : jobs.length === 0 ? <EmptyState title="Chưa có lượt huấn luyện" />
          : (expanded ? jobs : jobs.slice(0, 5)).map((j) => <article key={j.id} className="border-b border-border pb-3 text-sm">
            <div className="flex flex-wrap items-center gap-2"><Badge tone={JOB[j.status].tone}>{JOB[j.status].label}</Badge><span className="text-fg-muted">{fmtDateTime(j.created_at)}</span>
              <span className="text-xs text-fg-subtle">Lý do: {TRIGGER[String(j.params?.trigger ?? "manual")] ?? String(j.params?.trigger)}</span></div>
            {j.result && <p className="mt-2 break-words">{verdict(j.result).text}. <span className="text-fg-muted">Sai số kiểm tra: {pct(j.result.mape_daytime)}.</span></p>}
            {j.result && <Link className="mt-1 inline-block break-all text-xs underline" href={'/mo-hinh?tab=phien-ban&type=' + type}>{j.result.version} · xem phiên bản</Link>}
            {j.error && <p className="mt-2 break-words text-danger">{j.error}</p>}
          </article>)}
      {jobs.length > 5 && <Button variant="outline" size="sm" onClick={() => setExpanded(!expanded)}>{expanded ? "Thu gọn" : "Xem thêm lượt huấn luyện"}</Button>}
    </CardBody>
  </Card>;
}

function Versions({ rows }: { rows: ModelVersion[] }) {
  const promote = usePromoteAction();
  const stage = useStageAction();
  const busy = !!promote.pendingVersion || !!stage.pendingVersion;
  const { state, dispatch } = useTableState({ pageSize: 10, sortKey: "created_at", sortDir: "desc" }, "mo-hinh:models:v1");
  const filtered = rows.filter((r) => r.version.toLowerCase().includes(state.search.toLowerCase().trim()));
  const cols: Column<ModelVersion>[] = [
    { key: "version", header: "Phiên bản", sortable: true, render: (r) => <span className="break-all font-mono text-xs">{r.version}</span> },
    { key: "stage", header: "Vai trò", sortable: true, render: (r) => {
      const stage = STAGE[r.stage as keyof typeof STAGE];
      return <Badge tone={stage?.tone}>{stage?.label ?? "Chưa rõ"}</Badge>;
    } },
    { key: "__mape", header: "Sai số kiểm tra", className: "tabular-nums", render: (r) => <>
      {pct(mape(r))} {r.threshold_pass != null && <Badge tone={r.threshold_pass ? "ok" : "danger"}>{r.threshold_pass ? "Đạt ngưỡng" : "Vượt ngưỡng"}</Badge>}
    </> },
    { key: "__details", header: "Chi tiết", render: (r) => <details className="min-w-36">
      <summary className="cursor-pointer">Xem chi tiết</summary>
      <div className="mt-2 space-y-1 text-xs text-fg-muted">
        <p>Đầu vào: {family(r)}; nguồn: {r.weather_mode ?? "—"}</p>
        <p>Huấn luyện: {day(r.train_from)} – {day(r.train_to)}</p>
        <p>Kiểm tra: {day(r.holdout_from)} – {day(r.holdout_to)}</p>
        {r.metrics?.ci90_mape && <p>Khoảng tin cậy 90%: {r.metrics.ci90_mape.map(pct).join(" – ")}</p>}
        {r.metrics?.candidate_same_holdout && r.metrics.champion_same_holdout && <p>Cùng mốc kiểm tra: phiên bản này {pct(r.metrics.candidate_same_holdout.mape_daytime)}, mô hình chính lúc đánh giá {pct(r.metrics.champion_same_holdout.mape_daytime)}</p>}
        <p className="break-all">Dữ liệu: {r.dataset_version ?? "—"}</p>
        {r.parent_version && <p className="break-all">Phiên bản trước: {r.parent_version}</p>}
      </div>
      {r.stage !== "champion" && r.stage !== "rejected" && <div className="mt-3 flex flex-wrap gap-2">
        {r.stage === "shadow"
          ? <Button size="sm" variant="ghost" disabled={busy} loading={stage.pendingVersion === r.version} onClick={() => stage.run(r.version, "candidate")}>Ngừng chạy song song</Button>
          : <Button size="sm" variant="ghost" disabled={busy} loading={stage.pendingVersion === r.version} onClick={() => stage.run(r.version, "shadow")}>Chạy song song</Button>}
        <Button size="sm" variant="outline" disabled={busy} loading={promote.pendingVersion === r.version} onClick={() => promote.run(r)}>{r.stage === "retired" ? "Khôi phục làm mô hình chính" : "Dùng làm mô hình chính"}</Button>
        {r.stage !== "retired" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => stage.run(r.version, "retired")}>Lưu trữ</Button>}
      </div>}
    </details> },
  ];
  return <Card>
    <CardHeader title="Các phiên bản mô hình" desc="Mô hình chạy song song được phát hành ở mọi mốc cạnh mô hình chính và chấm điểm hằng ngày (xem Dự báo, Xếp hạng trực tuyến). Sai số kiểm tra của từng phiên bản không nhất thiết trên cùng mốc." />
    <CardBody className="space-y-3">
      <SearchInput value={state.search} onChange={(search) => dispatch({ type: "SET_SEARCH", search })} placeholder="Tìm theo mã phiên bản…" />
      <DataTable columns={cols} rows={pageRows(filtered, state)} keyField="version" sortKey={state.sortKey} sortDir={state.sortDir} onSort={(k) => dispatch({ type: "SET_SORT", key: k })} page={tablePage(filtered.length, state)} pageSize={state.pageSize} total={filtered.length} onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />
    </CardBody>
  </Card>;
}

const KIND_LABEL = { forecast: "Dự báo", retrain: "Huấn luyện lại", weather: "Cập nhật thời tiết" } as const;
const LAST_TONE = { succeeded: "ok", failed: "danger", skipped: "default", unchanged: "default" } as const;
const LAST_LABEL = { succeeded: "thành công", failed: "lỗi", skipped: "bỏ qua", unchanged: "không đổi" } as const;

/** The continuous pipeline: every row is something the scheduler does on its own. */
function Schedules({ type }: { type: string }) {
  const q = useSchedules();
  const save = useSaveSchedule();
  const rows = (q.data?.rows ?? []).filter((s) => s.kind === "weather" || s.forecast_type === type);
  const act = async (p: Promise<unknown>, ok: string) => {
    try { await p; toast.success(ok); } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <Card>
      <CardHeader title="Lịch tự động" icon={<CalendarClock className="h-4 w-4" />}
        desc={`Mỗi mốc phát hành tạo một bản chính thức (mô hình chính, nếu lỗi thì dự phòng) và một bản cho mỗi mô hình chạy song song của ${productLabel(type).toLowerCase()}.`} />
      <CardBody className="space-y-4">
        {q.isError ? <Alert>Không tải được lịch. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert> : q.isPending ? <Skeleton className="h-32" /> : rows.length === 0 ? <EmptyState title="Chưa có lịch cho sản phẩm này" /> : <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Danh sách lịch tự động">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-fg-muted">
              <tr><th className="py-2 pr-3">Việc</th><th className="pr-3">Giờ chạy</th><th className="pr-3">Lần tiếp theo</th><th className="pr-3">Lần chạy gần nhất</th><th className="pr-3">Bật</th></tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="border-t border-border align-top">
                  <td className="py-2 pr-3 font-medium">{KIND_LABEL[s.kind]}{s.forecast_type ? ` ${productLabel(s.forecast_type).toLowerCase()}` : ""}
                    {s.kind === "retrain" && <span className="block text-xs font-normal text-fg-muted">{s.params.auto_promote ? "tự thay mô hình chính nếu tốt hơn" : "chờ duyệt"}, cần ít nhất {String(s.params.min_new_days ?? 0)} ngày dữ liệu mới</span>}</td>
                  <td className="pr-3"><CadenceEditor s={s} onSave={(patch) => act(save.mutateAsync({ ...s, ...patch }), "Đã lưu lịch")} /></td>
                  <td className="pr-3 tabular-nums text-fg-muted">{s.next_at ? fmtTime(s.next_at) : "—"}</td>
                  <td className="max-w-sm pr-3">
                    {s.last_status ? <Badge tone={LAST_TONE[s.last_status]}>{LAST_LABEL[s.last_status]}</Badge> : <Badge>chưa chạy</Badge>}
                    <span className="mt-1 block text-xs text-fg-muted">{s.last_run_at ? fmtDateTime(s.last_run_at).slice(0, 16) : ""} {s.last_message ?? ""}</span>
                  </td>
                  <td className="pr-3"><input type="checkbox" aria-label={"Bật lịch " + KIND_LABEL[s.kind] + " " + (s.forecast_type ?? "")} disabled={save.isPending} checked={s.enabled} onChange={(e) => act(save.mutateAsync({ ...s, enabled: e.target.checked }), e.target.checked ? "Đã bật" : "Đã tắt")} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
      </CardBody>
    </Card>
  );
}

function CadenceEditor({ s, onSave }: { s: Schedule; onSave: (p: Partial<Schedule>) => void }) {
  const [v, setV] = useSavedState(`mo-hinh:cadence:${s.id}:v2`, s.at_times ?? String(s.every_minutes ?? ""));
  const dirty = v !== (s.at_times ?? String(s.every_minutes ?? ""));
  const commit = () => onSave(/^\d+$/.test(v.trim()) ? { every_minutes: +v, at_times: null } : { at_times: v.trim(), every_minutes: null });
  return (
    <div className="flex items-center gap-1">
      <Input className="h-8 w-40" value={v} onChange={(e) => setV(e.target.value)} aria-label="Giờ chạy" title={s.kind === "forecast" ? "Giờ cố định, ví dụ 07:30,14:30" : "Số phút (ví dụ 60) hoặc giờ cố định"} />
      {dirty ? <Button size="sm" variant="outline" onClick={commit}>Lưu</Button> : <span className="text-xs text-fg-subtle">{scheduleCadence(s)}</span>}
    </div>
  );
}

function Datasets({ type }: { type: string }) {
  const q = useDatasetVersions();
  const rows = q.data?.rows ?? [];
  const { state, dispatch } = useTableState({ pageSize: 8, sortKey: "created_at", sortDir: "desc" }, "mo-hinh:datasets:v1");
  const cols: Column<DatasetVersion>[] = [
    { key: "version", header: "Phiên bản", sortable: true, render: (r) => <span className="font-mono text-xs">{r.version}</span> },
    { key: "kind", header: "Loại", sortable: true, render: (r) => r.kind === "training_snapshot" ? "ảnh chụp huấn luyện" : r.kind === "measurements" ? "nạp số liệu" : (r.kind ?? "—") },
    { key: "source", header: "Nguồn", className: "text-fg-muted" },
    { key: "__range", header: "Khoảng thời gian", render: (r) => <span className="text-xs tabular-nums text-fg-muted">{day(r.row_from)} → {day(r.row_to)}</span> },
    { key: "row_count", header: "Số dòng", sortable: true, className: "text-right tabular-nums", render: (r) => r.row_count != null ? nf.format(r.row_count) : "—" },
    { key: "rows_rejected", header: "Bị loại", className: "text-right tabular-nums", render: (r) => r.rows_rejected ? nf.format(r.rows_rejected) : "—" },
    { key: "created_at", header: "Tạo lúc", sortable: true, render: (r) => r.created_at ? fmtDateTime(r.created_at) : "—" },
    { key: "__train", header: "", render: (r) => r.row_to ? <Link className="whitespace-nowrap text-xs underline" href={`/mo-hinh?tab=huan-luyen&type=${type}&data=${encodeURIComponent(r.version)}`}>Huấn luyện từ phiên bản này</Link> : null },
  ];
  return (
    <Card>
      <CardHeader title="Phiên bản dữ liệu" desc="Mỗi lần nạp số liệu và mỗi ảnh chụp dùng để huấn luyện đều có phiên bản riêng." icon={<Database className="h-4 w-4" />} />
      <CardBody>
        {rows.length === 0 ? <Alert tone="accent">Chưa có phiên bản dữ liệu.</Alert>
          : <DataTable columns={cols} rows={pageRows(rows, state)} keyField="version" sortKey={state.sortKey} sortDir={state.sortDir} onSort={(k) => dispatch({ type: "SET_SORT", key: k })} page={tablePage(rows.length, state)} pageSize={state.pageSize} total={rows.length} onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />}
      </CardBody>
    </Card>
  );
}
