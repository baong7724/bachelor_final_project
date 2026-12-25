"use client";
import * as React from "react";
import { X } from "lucide-react";
import { Badge } from "@/lib/ui";
import { SearchInput } from "@/components/DataTable";
import { useSavedState } from "@/hooks/usePersisted";
import { cn, fmtDate } from "@/lib/utils";
import { matchesSearch, searchText } from "@/lib/search";
import { useModelFiles, type ModelVersion } from "@/lib/queries";
import { STAGE, mape, pct, family } from "../mo-hinh/shared";

/** Groups shown as filters, in the order a comparison usually needs them: what runs now first. */
const GROUPS = [
  { key: "running", label: "Đang chạy", stages: ["champion", "shadow"] },
  { key: "candidate", label: "Chờ chạy song song", stages: ["candidate"] },
  { key: "experiment", label: "Thử nghiệm", stages: ["experiment"] },
  { key: "retired", label: "Lưu trữ", stages: ["retired"] },
  { key: "all", label: "Tất cả", stages: ["champion", "shadow", "candidate", "experiment", "retired"] },
] as const;
type GroupKey = (typeof GROUPS)[number]["key"];
const ORDER: Record<string, number> = { champion: 0, shadow: 1, candidate: 2, experiment: 3, retired: 4 };
const PAGE = 8;
const monthYear = (v: string) => fmtDate(v).slice(3); // dd/MM/yyyy → MM/yyyy
const COLS = "sm:grid-cols-[auto_minmax(0,1fr)_9rem_7rem_8.5rem]";

/**
 * Pick up to `max` model versions to compare. The list grows with every retrain, so it opens on the
 * models that run now, can be narrowed by group or search, and shows for each one what decides
 * whether it is worth comparing: its role, its holdout error against the threshold and its data.
 */
export function ModelPicker({ type, models, picked, onChange, official, onOfficial, max = 7 }: {
  type: string; models: ModelVersion[]; picked: string[]; onChange: (v: string[]) => void;
  official: boolean; onOfficial: (v: boolean) => void; max?: number;
}) {
  const [group, setGroup] = useSavedState<string>(`du-bao:picker:${type}:group:v1`, "running", true);
  const [query, setQuery] = React.useState("");
  const [more, setMore] = React.useState(false);
  const search = React.useDeferredValue(query);
  const files = useModelFiles();

  // By role, then the ones that can still run, newest first.
  const sorted = React.useMemo(() => {
    const gone = (m: ModelVersion) => (files.get(m.version)?.present === false ? 1 : 0);
    return [...models].sort((a, b) => (ORDER[a.stage ?? ""] ?? 9) - (ORDER[b.stage ?? ""] ?? 9) || gone(a) - gone(b)
      || (b.created_at ?? b.version).localeCompare(a.created_at ?? a.version));
  }, [models, files]);
  const texts = React.useMemo(() => new Map(sorted.map((m) => [m.version, searchText([
    m.version, STAGE[m.stage as keyof typeof STAGE]?.label, m.dataset_name, family(m),
  ])])), [sorted]);
  const counts = Object.fromEntries(GROUPS.map((g) => [g.key, sorted.filter((m) => (g.stages as readonly string[]).includes(m.stage ?? "")).length]));
  const active = GROUPS.find((g) => g.key === group) ?? GROUPS[0];
  // A search looks through every group: typing a version should find it wherever it is.
  const shown = sorted.filter((m) => (search.trim() ? true : (active.stages as readonly string[]).includes(m.stage ?? "")) && matchesSearch(texts.get(m.version) ?? "", search));
  const visible = more ? shown : shown.slice(0, PAGE);
  const full = picked.length >= max;
  const byVersion = new Map(models.map((m) => [m.version, m]));
  const running = sorted.filter((m) => m.stage === "champion" || m.stage === "shadow").map((m) => m.version);
  const toggle = (v: string) => onChange(picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v]);

  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">Mô hình cần so</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-fg-muted">Mô hình cần so: đã chọn {picked.length}/{max}</p>
        <div className="flex flex-wrap gap-1 text-xs">
          {running.length > 0 && <button type="button" onClick={() => onChange(running.slice(0, max))}
            className="h-8 rounded-md px-2.5 font-medium text-brand-strong hover:bg-surface-2">Chọn các mô hình đang chạy ({Math.min(running.length, max)})</button>}
          {picked.length > 0 && <button type="button" onClick={() => onChange([])} className="h-8 rounded-md px-2.5 text-fg-muted hover:bg-surface-2 hover:text-fg">Bỏ chọn tất cả</button>}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={official} onChange={(e) => onOfficial(e.target.checked)} />
        Dự báo hệ thống (bản chính thức đã phát hành, không chạy lại)
      </label>

      {picked.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Mô hình đã chọn">
          {picked.map((v) => {
            const m = byVersion.get(v);
            const stage = STAGE[m?.stage as keyof typeof STAGE];
            return (
              <li key={v} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface-2 py-0.5 pl-2 pr-0.5 text-xs">
                <span className="min-w-0 truncate font-mono" title={v}>{v}</span>
                {stage && <span className="shrink-0 text-fg-muted">· {stage.label}</span>}
                <button type="button" onClick={() => toggle(v)} aria-label={`Bỏ ${v}`}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface hover:text-fg"><X className="h-3.5 w-3.5" /></button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Nhóm mô hình" className="flex flex-wrap gap-1">
          {GROUPS.map((g) => (
            <button key={g.key} type="button" aria-pressed={!search.trim() && active.key === g.key}
              onClick={() => { setGroup(g.key as GroupKey); setQuery(""); setMore(false); }}
              className={cn("h-8 rounded-md px-2.5 text-xs font-medium transition-colors",
                !search.trim() && active.key === g.key ? "bg-brand-weak text-brand-strong" : "text-fg-muted hover:bg-surface-2 hover:text-fg")}>
              {g.label} <span className="tabular-nums opacity-70">{counts[g.key]}</span>
            </button>
          ))}
        </div>
        <div className="min-w-[min(100%,15rem)] flex-1">
          <SearchInput value={query} onChange={(v) => { setQuery(v); setMore(false); }} label="Tìm mô hình" placeholder="Tìm theo mã, vai trò, dữ liệu…" />
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-fg-muted">
          {search.trim() ? `Không có mô hình nào khớp “${search}”.` : "Không có mô hình nào trong nhóm này."}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          <li aria-hidden className={cn("hidden gap-x-3 bg-surface-2 px-3 py-2 text-xs font-medium text-fg-muted sm:grid", COLS)}>
            <span className="w-[13px]" /><span>Phiên bản</span><span>Vai trò</span><span>Sai số kiểm tra</span><span>Dữ liệu học</span>
          </li>
          {visible.map((m) => {
            const on = picked.includes(m.version);
            const gone = files.get(m.version)?.present === false; // record kept, file removed: cannot run again
            const locked = !on && (full || gone);
            const stage = STAGE[m.stage as keyof typeof STAGE];
            const err = mape(m);
            return (
              <li key={m.version}>
                <label className={cn("grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm hover:bg-surface-2/60",
                  COLS, locked && "cursor-not-allowed opacity-50")}>
                  <input type="checkbox" checked={on} disabled={locked} onChange={() => toggle(m.version)} className="row-span-2 sm:row-span-1" />
                  <span className="min-w-0 truncate font-mono text-xs" title={m.version}>{m.version}</span>
                  <span className="justify-self-end sm:justify-self-start"><Badge tone={stage?.tone}>{stage?.label ?? m.stage}</Badge></span>
                  <span className={cn("col-start-2 text-xs tabular-nums sm:col-start-auto sm:text-sm", m.threshold_pass === false ? "text-danger" : "text-fg")}
                    title="Sai số trên các ngày kiểm tra lúc huấn luyện">
                    {err != null ? <>{pct(err)}<span className="sm:hidden"> kiểm tra</span></> : "chưa có sai số"}
                  </span>
                  <span className="col-start-3 justify-self-end text-xs tabular-nums text-fg-muted sm:col-start-auto sm:justify-self-start"
                    title={gone ? "File mô hình đã được dọn: hồ sơ vẫn giữ nhưng không chạy lại được" : m.dataset_name ?? undefined}>
                    {gone ? "đã dọn file" : m.train_from && m.train_to ? `${monthYear(m.train_from)} – ${monthYear(m.train_to)}` : "—"}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {shown.length > PAGE && (
        <button type="button" onClick={() => setMore(!more)} className="text-sm font-medium text-brand-strong hover:underline">
          {more ? "Thu gọn" : `Xem thêm ${shown.length - PAGE} mô hình`}
        </button>
      )}
      {full && <p className="text-xs text-fg-subtle">Đã chọn đủ {max} mô hình; bỏ một mô hình để chọn thêm.</p>}
    </fieldset>
  );
}
