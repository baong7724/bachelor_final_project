"use client";
import * as React from "react";
import { useSavedState } from "@/hooks/usePersisted";
import { toast } from "sonner";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Cpu, CalendarClock, PackagePlus } from "lucide-react";
import { Overview } from "./Overview";
import { DatasetsView } from "./Datasets";
import { Storage } from "./Storage";
import { mape, pct, day, STAGE, JOB, family, verdict, shortIds, usePromoteAction, useStageAction } from "./shared";
import {
  useModelVersions, useDatasetVersions, useTrainingJobs, useStartTraining, useUploadModel, useBounds, useSite,
  useSchedules, useSaveSchedule, scheduleCadence, productLabel, usePipelineSettings, useSavePipelineSettings, type PipelineSettings,
  FORECAST_TYPES, useModelFiles, type ModelVersion, type Schedule,
} from "@/lib/queries";
import { PageTitle, Card, CardBody, CardHeader, Alert, EmptyState, Badge, Skeleton, Button, Field, Select, Input } from "@/lib/ui";
import { fmtDateTime, fmtTime } from "@/lib/utils";
import { fmtDate } from "@/lib/datetime";
import { splitHoldout } from "@/lib/datasets";
import { DataTable, SearchInput, type Column } from "@/components/DataTable";
import { useTableState, tablePage, pageRows } from "@/hooks/useTable";
import { matchesSearch, searchText } from "@/lib/search";

const FAMILIES = [
  { v: 48, label: "Công suất đo 24 giờ gần nhất + thời tiết dự báo" },
  { v: 0, label: "Chỉ thời tiết dự báo" },
];
// The manual MLOps flow, left to right: pick data → train → compare versions → choose the champion.
const VIEWS = [
  { v: "tong-quan", label: "Tổng quan" },
  { v: "du-lieu", label: "Dữ liệu huấn luyện" },
  { v: "huan-luyen", label: "Huấn luyện" },
  { v: "phien-ban", label: "Phiên bản mô hình" },
  { v: "tu-dong", label: "Tự động hoá" },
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
      <PageTitle title="Mô hình & MLOps" desc="Quản lý mô hình dự báo công suất của nhà máy: theo dõi sai số, huấn luyện lại khi có số liệu mới và quyết định khi nào đổi mô hình chính."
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
      {view === "tong-quan" ? <Summary type={type} /> : view === "du-lieu" ? <DatasetsView type={type} />
        : view === "huan-luyen" ? <Training type={type} /> : view === "tu-dong" ? <div className="space-y-4"><PipelineForm /><Schedules type={type} /></div> : <Registry type={type} />}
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
  manual: "thủ công", schedule: "định kỳ", mape: "MAPE 7 ngày vượt ngưỡng", upload: "tải lên từ nhóm nghiên cứu", bootstrap: "khởi tạo", drift: "thời tiết khác dữ liệu đã học",
};

function Registry({ type }: { type: string }) {
  const q = useModelVersions();
  const rows = React.useMemo(() => (q.data?.rows ?? []).filter((r) => r.forecast_type === type), [q.data, type]);
  return q.isError ? <Alert>Không tải được phiên bản mô hình. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert>
    : q.isPending ? <Skeleton className="h-48 w-full" />
      : rows.length === 0 ? <EmptyState title="Chưa có phiên bản cho kỳ dự báo này" hint="Vào Huấn luyện để tạo phiên bản đầu tiên." />
        : <div className="space-y-4"><Versions rows={rows} /><Storage /></div>;
}

/** Training split shown as a bar: learned days, then the last N days kept for testing. */
function SplitBar({ range, holdout }: { range: { from: string; to: string }; holdout: number }) {
  const s = splitHoldout(range, holdout);
  const total = Math.max(1, (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 + 1);
  const test = Math.min(100, (holdout / total) * 100);
  return <div className="space-y-1.5">
    <div className="flex h-2.5 overflow-hidden rounded-full" aria-hidden>
      <div style={{ width: `${100 - test}%`, background: "var(--chart-1)" }} />
      <div style={{ width: `${test}%`, background: "var(--chart-2)" }} />
    </div>
    <p className="flex flex-wrap justify-between gap-x-3 text-xs tabular-nums">
      <span><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: "var(--chart-1)" }} />Học {fmtDate(s.train.from)} – {fmtDate(s.train.to)}</span>
      <span><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: "var(--chart-2)" }} />Kiểm tra {fmtDate(s.test.from)} – {fmtDate(s.test.to)}</span>
    </p>
    {!s.ok && <Alert tone="warn">Phiên bản quá ngắn cho {holdout} ngày kiểm tra: cần thêm ít nhất 30 ngày để học.</Alert>}
  </div>;
}

function TrainForm({ type, requestedData }: { type: string; requestedData: string }) {
  const start = useStartTraining();
  const dq = useDatasetVersions();
  const datasets = dq.data?.rows ?? [];
  const mine = datasets.filter((d) => d.created_by !== "system");
  const [picked, setData] = React.useState(requestedData);
  // Default: the newest version the user made; "" = everything observed so far (the system freezes it).
  const data = picked || (requestedData === "" && mine[0]?.version) || "";
  const ds = datasets.find((d) => d.version === data);
  const [f, setF] = useSavedState("mo-hinh:training:v5", { holdout_days: 60, lookback: 48, result: "experiment" as "experiment" | "candidate",
    n_estimators: 0, min_samples_leaf: 0, max_features: 0, weight_half_life_days: 0 });
  const [error, setError] = React.useState("");
  const anchored = type !== "D";
  const lookback = anchored ? 0 : f.lookback;
  return <Card>
    <CardHeader title="Huấn luyện thủ công" icon={<Cpu className="h-4 w-4" />}
      desc="Học trên một phiên bản dữ liệu, kiểm tra trên các ngày cuối của nó và so với mô hình chính trên cùng các mốc đó. Huấn luyện không bao giờ tự đổi mô hình chính." />
    <CardBody>
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try {
          await start.mutateAsync({ type, lookback, holdout_days: f.holdout_days, result: f.result, n_estimators: f.n_estimators || null, min_samples_leaf: f.min_samples_leaf || null,
            max_features: f.max_features || null, weight_half_life_days: f.weight_half_life_days || null, ...(data ? { dataset_version: data } : {}) });
          toast.success(`Đã đưa lượt huấn luyện ${type} trên “${ds?.name ?? "toàn bộ số liệu"}” vào hàng chờ`);
        } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
      }}>
        <Field label="Phiên bản dữ liệu">
          <Select className="min-w-0 w-full" value={data} onChange={(e) => setData(e.target.value)} disabled={dq.isPending}>
            <option value="">Toàn bộ số liệu đến hiện tại (hệ thống tự tạo phiên bản)</option>
            {data && !ds && <option value={data}>{data}</option>}
            {mine.length > 0 && <optgroup label="Do người dùng tạo">{mine.map((d) => <option key={d.version} value={d.version}>{d.name} · {fmtDate(d.spec.from)} – {fmtDate(d.spec.to)}</option>)}</optgroup>}
            {mine.length < datasets.length && <optgroup label="Do hệ thống tạo">{datasets.filter((d) => d.created_by === "system").map((d) => <option key={d.version} value={d.version}>{d.name}</option>)}</optgroup>}
          </Select>
        </Field>
        <p className="-mt-2 text-xs text-fg-muted">{ds
          ? <>{ds.stats.days_with_data} ngày có số liệu{ds.stats.days_excluded ? `, đã loại ${ds.stats.days_excluded} ngày` : ""}. {ds.description}</>
          : <>Chưa có khoảng phù hợp? <Link className="underline" href={`/mo-hinh?tab=du-lieu&type=${type}`}>Tạo phiên bản dữ liệu</Link> bằng cách chọn ngày trên lịch.</>}</p>
        <Field label="Số ngày cuối dành để kiểm tra" hint="Những ngày này không được học; mô hình mới và mô hình chính cùng được chấm trên đó.">
          <Input required type="number" min={14} max={180} value={f.holdout_days} onChange={(e) => setF({ ...f, holdout_days: +e.target.value })} />
        </Field>
        {ds && <SplitBar range={ds.spec} holdout={f.holdout_days} />}
        <Field label="Đầu vào khi dự báo" hint={anchored ? "Ngày tới và ngày kia được dự báo cho cả ngày từ trước, nên chỉ dùng thời tiết dự báo." : "Chế độ chỉ thời tiết dùng làm dự phòng khi nhà máy chưa gửi công suất đo gần đây."}>
          <Select className="min-w-0 w-full" value={lookback} disabled={anchored} onChange={(e) => setF({ ...f, lookback: +e.target.value })}>{FAMILIES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</Select>
        </Field>
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">Tuỳ chọn nâng cao</summary>
          <div className="mt-3 space-y-3">
            <Field label="Số cây" hint="Để trống: giữ tham số của mô hình đang dùng."><Input type="number" min={10} max={200} placeholder="theo mô hình đang dùng" value={f.n_estimators || ""} onChange={(e) => setF({ ...f, n_estimators: +e.target.value })} /></Field>
            <Field label="Số mẫu tối thiểu mỗi lá" hint="Lớn hơn: mô hình mượt hơn, ít học thuộc."><Input type="number" min={1} max={200} placeholder="theo mô hình đang dùng" value={f.min_samples_leaf || ""} onChange={(e) => setF({ ...f, min_samples_leaf: +e.target.value })} /></Field>
            <Field label="Tỉ lệ đặc trưng mỗi lần tách" hint="Từ 0,1 đến 1."><Input type="number" min={0.1} max={1} step={0.05} placeholder="theo mô hình đang dùng" value={f.max_features || ""} onChange={(e) => setF({ ...f, max_features: +e.target.value })} /></Field>
            <Field label="Ưu tiên dữ liệu gần đây (chu kỳ bán rã, ngày)" hint="Để trống: mọi ngày nặng như nhau. 180: ngày cách đây nửa năm chỉ nặng một nửa."><Input type="number" min={7} max={3650} placeholder="không" value={f.weight_half_life_days || ""} onChange={(e) => setF({ ...f, weight_half_life_days: +e.target.value })} /></Field>
          </div>
        </details>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-sm font-medium">Sau khi huấn luyện</legend>
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="result" className="mt-1" checked={f.result === "experiment"} onChange={() => setF({ ...f, result: "experiment" })} />
            <span>Lưu làm thử nghiệm<span className="block text-xs text-fg-muted">Chỉ để so sánh; bạn tự quyết định có cho chạy song song hay không.</span></span></label>
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="result" className="mt-1" checked={f.result === "candidate"} onChange={() => setF({ ...f, result: "candidate" })} />
            <span>Đề cử làm ứng viên<span className="block text-xs text-fg-muted">Nếu qua cổng offline, mô hình chạy song song rồi cổng trực tuyến quyết định có thay mô hình chính không.</span></span></label>
        </fieldset>
        {error && <div role="alert"><Alert>{error}</Alert></div>}
        <Button type="submit" loading={start.isPending}>Bắt đầu huấn luyện</Button>
      </form>
    </CardBody>
  </Card>;
}

function Jobs({ type }: { type: string }) {
  const q = useTrainingJobs();
  const names = new Map((useDatasetVersions().data?.rows ?? []).map((d) => [d.version, d.name]));
  const jobs = (q.data?.rows ?? []).filter((j) => j.forecast_type === type);
  const [expanded, setExpanded] = React.useState(false);
  return <Card>
    <CardHeader title="Lịch sử huấn luyện" desc="Kết quả cập nhật tự động. Sai số ban ngày (MAPE) càng thấp càng tốt." />
    <CardBody className="space-y-3">
      {q.isError ? <Alert>Không tải được lượt huấn luyện. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert>
        : q.isPending ? <Skeleton className="h-32 w-full" /> : jobs.length === 0 ? <EmptyState title="Chưa có lượt huấn luyện" />
          : (expanded ? jobs : jobs.slice(0, 5)).map((j) => <article key={j.id} className="border-b border-border pb-3 text-sm">
            <div className="flex flex-wrap items-center gap-2"><Badge tone={JOB[j.status].tone}>{JOB[j.status].label}</Badge><span className="text-fg-muted">{fmtDateTime(j.created_at)}</span>
              {j.status === "running" && j.progress && <span className="text-xs text-fg-muted">{j.progress}</span>}
              <span className="text-xs text-fg-subtle">Lý do: {TRIGGER[String(j.params?.trigger ?? "manual")] ?? String(j.params?.trigger)}</span></div>
            {(() => { const v = (j.result?.dataset_version ?? j.params?.dataset_version) as string | undefined; return v ? <p className="mt-1 text-xs text-fg-muted">Dữ liệu: {names.get(v) ?? v}</p> : null; })()}
            {j.result && <p className="mt-2 break-words">{verdict(j.result).text}. <span className="text-fg-muted">Sai số kiểm tra: {pct(j.result.mape_daytime)}.</span></p>}
            {j.result?.champion_saw_holdout && <p className="mt-1 text-xs text-brand-strong">Mô hình chính đã học các ngày kiểm tra này nên điểm của nó lạc quan; nên so trên Xếp hạng trực tuyến khi chạy song song.</p>}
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
  const files = useModelFiles();
  const { state, dispatch } = useTableState({ pageSize: 10, sortKey: "created_at", sortDir: "desc" }, "mo-hinh:models:v1");
  const texts = React.useMemo(() => new Map(rows.map((r) => [r.version, searchText([r.version, STAGE[r.stage as keyof typeof STAGE]?.label, r.dataset_name, r.dataset_version])])), [rows]);
  const search = React.useDeferredValue(state.search);
  const filtered = rows.filter((r) => matchesSearch(texts.get(r.version) ?? "", search));
  const cols: Column<ModelVersion>[] = [
    { key: "version", header: "Phiên bản", sortable: true, render: (r) => <span className="break-all font-mono text-xs">{r.version}</span> },
    { key: "stage", header: "Vai trò", sortable: true, render: (r) => {
      const stage = STAGE[r.stage as keyof typeof STAGE];
      return <div className="flex flex-wrap gap-1">
        <Badge tone={stage?.tone}>{stage?.label ?? "Chưa rõ"}</Badge>
        {files.get(r.version)?.present === false && <Badge>đã dọn file</Badge>}
      </div>;
    } },
    { key: "__mape", header: "Sai số kiểm tra", className: "tabular-nums", render: (r) => <>
      {pct(mape(r))} {r.threshold_pass != null && <Badge tone={r.threshold_pass ? "ok" : "danger"}>{r.threshold_pass ? "Đạt ngưỡng" : "Vượt ngưỡng"}</Badge>}
    </> },
    { key: "dataset_name", header: "Dữ liệu huấn luyện", render: (r) => r.dataset_name ? <div className="min-w-36 text-xs">
      <p className="font-medium">{r.dataset_name}</p>
      {r.dataset_spec && <p className="tabular-nums text-fg-muted">{fmtDate(r.dataset_spec.from)} – {fmtDate(r.dataset_spec.to)}</p>}
    </div> : <span className="break-all text-xs text-fg-subtle">{r.dataset_version ?? "—"}</span> },
    { key: "__details", header: "Chi tiết", render: (r) => <details className="min-w-36">
      <summary className="cursor-pointer">Xem chi tiết</summary>
      <div className="mt-2 space-y-1 text-xs text-fg-muted">
        <p>Đầu vào: {family(r)}; nguồn: {r.weather_mode ?? "—"}</p>
        <p>Huấn luyện: {day(r.train_from)} – {day(r.train_to)}</p>
        <p>Kiểm tra: {day(r.holdout_from)} – {day(r.holdout_to)}</p>
        {r.metrics?.ci90_mape && <p>Khoảng tin cậy 90%: {r.metrics.ci90_mape.map(pct).join(" – ")}</p>}
        {r.metrics?.candidate_same_holdout && r.metrics.champion_same_holdout && <p>Cùng mốc kiểm tra: phiên bản này {pct(r.metrics.candidate_same_holdout.mape_daytime)}, mô hình chính lúc đánh giá {pct(r.metrics.champion_same_holdout.mape_daytime)}</p>}
        {r.reject_reason && <p className="text-danger">Bị loại: {r.reject_reason}</p>}
        {r.shadow_since && r.stage === "shadow" && <p>Chạy song song từ {fmtDateTime(r.shadow_since).slice(0, 10)}</p>}
        {r.metrics?.champion_saw_holdout && <p className="text-brand-strong">Mô hình chính lúc đó đã học các ngày kiểm tra: so sánh thiên vị mô hình chính.</p>}
        <p className="break-all">Mã dữ liệu: {r.dataset_version ?? "—"}</p>
        {r.parent_version && <p className="break-all">Phiên bản trước: {r.parent_version}</p>}
      </div>
      {files.get(r.version)?.present === false && <p className="mt-2 text-xs text-fg-muted">
        {files.get(r.version)?.deleted_at ? `File đã dọn ngày ${day(files.get(r.version)?.deleted_at)}` : "Không còn file mô hình"}: hồ sơ vẫn giữ, nhưng không chạy lại hay khôi phục được.
      </p>}
      {r.stage !== "champion" && files.get(r.version)?.present !== false && <div className="mt-3 flex flex-wrap gap-2">
        {r.stage === "shadow"
          ? <Button size="sm" variant="ghost" disabled={busy} loading={stage.pendingVersion === r.version} onClick={() => stage.run(r.version, "candidate")}>Ngừng chạy song song</Button>
          : <Button size="sm" variant="ghost" disabled={busy} loading={stage.pendingVersion === r.version} onClick={() => stage.run(r.version, "shadow")}>Chạy song song</Button>}
        <Button size="sm" variant="outline" disabled={busy} loading={promote.pendingVersion === r.version} onClick={() => promote.run(r)}>{r.stage === "retired" ? "Khôi phục làm mô hình chính" : "Dùng làm mô hình chính"}</Button>
        {r.stage !== "retired" && r.stage !== "rejected" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => stage.run(r.version, "retired")}>Lưu trữ</Button>}
      </div>}
    </details> },
  ];
  return <Card>
    <CardHeader title="Các phiên bản mô hình" desc="Mô hình chạy song song được phát hành ở mọi mốc cạnh mô hình chính và chấm điểm hằng ngày (xem Dự báo, Xếp hạng trực tuyến). Sai số kiểm tra của từng phiên bản không nhất thiết trên cùng mốc." />
    <CardBody className="space-y-3">
      <SearchInput value={state.search} onChange={(search) => dispatch({ type: "SET_SEARCH", search })} placeholder="Tìm theo mã, vai trò, dữ liệu huấn luyện…" />
      <DataTable columns={cols} rows={pageRows(filtered, state)} keyField="version" sortKey={state.sortKey} sortDir={state.sortDir} onSort={(k) => dispatch({ type: "SET_SORT", key: k })} page={tablePage(filtered.length, state)} pageSize={state.pageSize} total={filtered.length} onPageChange={(p) => dispatch({ type: "SET_PAGE", page: p })} />
    </CardBody>
  </Card>;
}

/** Triggers, gates and the data policy the trainer worker follows for every forecast type (DESIGN_PLAN §4.3–4.5). */
function PipelineForm() {
  const q = usePipelineSettings();
  return q.isError ? <Alert>Không tải được cài đặt tự động hoá. <Button size="sm" variant="outline" onClick={() => q.refetch()}>Thử lại</Button></Alert>
    : !q.data ? <Skeleton className="h-64" /> : <PipelineEditor key={JSON.stringify(q.data.settings)} initial={q.data.settings} defaults={q.data.defaults} />;
}

function PipelineEditor({ initial, defaults }: { initial: PipelineSettings; defaults: PipelineSettings }) {
  const save = useSavePipelineSettings();
  const [s, set] = React.useState(initial);
  const num = (v: string) => (v === "" ? 0 : +v);
  const g = s.gate, t = s.triggers;
  const dirty = JSON.stringify(s) !== JSON.stringify(initial);
  return <Card>
    <CardHeader title="Tự động hoá" desc="Áp dụng cho mọi kỳ dự báo. Huấn luyện tự động chỉ tạo ứng viên; mô hình chính chỉ đổi khi cổng trực tuyến cho phép." />
    <CardBody>
      <form className="grid gap-6 lg:grid-cols-3" onSubmit={async (e) => {
        e.preventDefault();
        try { await save.mutateAsync(s); toast.success("Đã lưu cài đặt tự động hoá"); } catch (err) { toast.error(err instanceof Error ? err.message : String(err)); }
      }}>
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold">Dữ liệu cho huấn luyện tự động</legend>
          <Field label="Phạm vi"><Select className="w-full" value={s.policy.kind} onChange={(e) => set({ ...s, policy: { ...s.policy, kind: e.target.value as "expanding" | "sliding" } })}>
            <option value="expanding">Toàn bộ số liệu đến hiện tại</option><option value="sliding">Chỉ N tháng gần nhất</option>
          </Select></Field>
          {s.policy.kind === "sliding" && <Field label="Số tháng"><Input type="number" min={6} max={60} value={s.policy.months} onChange={(e) => set({ ...s, policy: { ...s.policy, months: num(e.target.value) } })} /></Field>}
          <Field label="Số ngày số liệu mới tối thiểu" hint="Ít hơn thì không huấn luyện lại."><Input type="number" min={0} max={60} value={t.min_new_days} onChange={(e) => set({ ...s, triggers: { ...t, min_new_days: num(e.target.value) } })} /></Field>
        </fieldset>
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold">Khi nào huấn luyện lại</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={t.mape.enabled} onChange={(e) => set({ ...s, triggers: { ...t, mape: { ...t.mape, enabled: e.target.checked } } })} />Sai số chính thức vượt ngưỡng QĐ67</label>
          <Field label="Cửa sổ (ngày)"><Input type="number" min={3} max={60} disabled={!t.mape.enabled} value={t.mape.window_days} onChange={(e) => set({ ...s, triggers: { ...t, mape: { ...t.mape, window_days: num(e.target.value) } } })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={t.drift.enabled} onChange={(e) => set({ ...s, triggers: { ...t, drift: { ...t.drift, enabled: e.target.checked } } })} />Thời tiết khác dữ liệu đã học</label>
          <Field label="Ngưỡng PSI" hint="0,1 lệch nhẹ; 0,2 lệch rõ; 0,25 trở lên lệch lớn."><Input type="number" min={0.05} max={2} step={0.05} disabled={!t.drift.enabled} value={t.drift.psi} onChange={(e) => set({ ...s, triggers: { ...t, drift: { ...t.drift, psi: num(e.target.value) } } })} /></Field>
        </fieldset>
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold">Cổng trực tuyến</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={g.auto_promote} onChange={(e) => set({ ...s, gate: { ...g, auto_promote: e.target.checked } })} />Tự đổi mô hình chính khi đạt</label>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Tối thiểu (ngày)"><Input type="number" min={1} max={90} value={g.min_shadow_days} onChange={(e) => set({ ...s, gate: { ...g, min_shadow_days: num(e.target.value) } })} /></Field>
            <Field label="Tối đa (ngày)"><Input type="number" min={g.min_shadow_days} max={120} value={g.max_shadow_days} onChange={(e) => set({ ...s, gate: { ...g, max_shadow_days: num(e.target.value) } })} /></Field>
          </div>
          <Field label="Phải tốt hơn ít nhất (điểm MAPE)"><Input type="number" min={0} max={5} step={0.05} value={g.margin} onChange={(e) => set({ ...s, gate: { ...g, margin: num(e.target.value) } })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Số bản song song tối đa"><Input type="number" min={1} max={5} value={g.max_shadow_per_type} onChange={(e) => set({ ...s, gate: { ...g, max_shadow_per_type: num(e.target.value) } })} /></Field>
            <Field label="Độ phủ mỗi ngày" hint="Tỉ lệ mốc chính thức có dự báo song song."><Input type="number" min={0.5} max={1} step={0.05} value={g.min_day_coverage} onChange={(e) => set({ ...s, gate: { ...g, min_day_coverage: num(e.target.value) } })} /></Field>
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-2 lg:col-span-3">
          <Button type="submit" disabled={!dirty} loading={save.isPending}>Lưu cài đặt</Button>
          <Button type="button" variant="ghost" disabled={!dirty} onClick={() => set(initial)}>Huỷ thay đổi</Button>
          <Button type="button" variant="ghost" onClick={() => set(defaults)}>Về mặc định</Button>
        </div>
      </form>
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
      <CardHeader title="Lịch chạy" icon={<CalendarClock className="h-4 w-4" />}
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
                    {s.kind === "retrain" && <span className="block text-xs font-normal text-fg-muted">tạo ứng viên, cần ít nhất {String(s.params.min_new_days ?? 0)} ngày dữ liệu mới</span>}</td>
                  <td className="pr-3"><CadenceEditor s={s} onSave={(patch) => act(save.mutateAsync({ ...s, ...patch }), "Đã lưu lịch")} /></td>
                  <td className="pr-3 tabular-nums text-fg-muted">{s.next_at ? fmtTime(s.next_at) : "—"}</td>
                  <td className="max-w-sm pr-3">
                    {s.last_status ? <Badge tone={LAST_TONE[s.last_status]}>{LAST_LABEL[s.last_status]}</Badge> : <Badge>chưa chạy</Badge>}
                    <span className="mt-1 block text-xs text-fg-muted">{s.last_run_at ? fmtDateTime(s.last_run_at).slice(0, 16) : ""} {shortIds(s.last_message)}</span>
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
