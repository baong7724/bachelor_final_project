"use client";
// The plant's side: an operator sends one 30-minute period (or a pasted table) by form. The form goes
// through the plant's own system (the feeder) to the public ingest API under the plant's key, so the
// automatic sender never sends that period again.
import * as React from "react";
import { toast } from "sonner";
import { ClipboardPaste, Pause, Play, Send, Wand2 } from "lucide-react";
import { useFeeder, useFeederSubmit, feederDraft, useIngestContract, useMeasurements, useSite, type Measurement, type FeederReceipt } from "@/lib/queries";
import { Card, CardBody, CardHeader, Alert, Badge, Button, Field, Input, Select, Skeleton, Th, Td, TableWrap } from "@/lib/ui";
import { DatePicker } from "@/components/DatePicker";
import { todayISO, fmtDate } from "@/lib/datetime";
import { nf2, cn } from "@/lib/utils";
import { SLOTS, CURTAIL, slotMs, hasEnded, slotEnd, check, payload, parseTable, normTs, type ContractField, type Row } from "@/lib/plantForm";

const NOT_WEATHER = new Set(["ts", "p_thuc_phat_mw", "cos_zenith", CURTAIL]);
const EMPTY: Row = {};

function useNow(ms = 30_000) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

type SlotState = { hhmm: string; ts: string; ended: boolean; p: number | null; curtailed: boolean; hand: boolean };

/** Every period of the day with what the platform already holds for it. */
function useDay(day: string, now: number) {
  const feeder = useFeeder();
  const m = useMeasurements(day, day, true, 30_000);
  const slots = React.useMemo<SlotState[]>(() => {
    const got = new Map<number, Measurement>((m.data?.rows ?? []).map((r) => [Date.parse(r.ts), r]));
    const hand = new Set(Object.keys(feeder.data?.manual ?? {}).map((k) => Date.parse(k)));
    return SLOTS.map((hhmm) => {
      const ts = `${day}T${hhmm}`, ms = slotMs(ts), r = got.get(ms);
      return { hhmm, ts, ended: hasEnded(ts, now), p: r?.p_thuc_phat_mw ?? null, curtailed: !!r?.curtailed, hand: hand.has(ms) };
    });
  }, [m.data, feeder.data?.manual, day, now]);
  return { slots, feeder, loading: m.isPending || feeder.isPending };
}

const firstOpen = (slots: SlotState[]) =>
  slots.find((s) => s.ended && s.p == null)?.hhmm ?? slots.findLast((s) => s.ended)?.hhmm ?? slots[0].hhmm;

export default function PlantPortal() {
  const now = useNow();
  const [day, setDay] = React.useState(todayISO);
  const { slots, feeder, loading } = useDay(day, now);
  const contract = useIngestContract();
  const site = useSite();
  const [picked, setPicked] = React.useState<{ day: string; hhmm: string } | null>(null);
  const hhmm = picked?.day === day ? picked.hhmm : firstOpen(slots);
  const pick = (h: string) => setPicked({ day, hhmm: h });
  const fields = contract.data?.fields ?? [];
  const pmax = contract.data?.pmax_mw || feeder.data?.pmax_mw || site.pmax_mw; // ingestion reports 0 when unset
  const ready = !!feeder.data?.configured;

  return (
    <div className="space-y-5">
      <AutoSender feeder={feeder} />
      {feeder.isError && <Alert>Không kết nối được hệ thống của nhà máy: {String(feeder.error?.message ?? "")}</Alert>}
      {feeder.data && !ready && <Alert tone="warn">Hệ thống của nhà máy chưa có khoá API nên chưa gửi được. Quản trị nền tảng cấp khoá tại trang Nhập liệu.</Alert>}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          {contract.isPending || loading ? <Skeleton className="h-[30rem] w-full" />
            : <OneSlot key={`${day}T${hhmm}`} day={day} setDay={setDay} slot={slots.find((s) => s.hhmm === hhmm)!} slots={slots}
                fields={fields} pmax={pmax} now={now} disabled={!ready} onSent={() => setPicked(null)} onPick={pick} />}
        </div>
        <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-stretch">
          <DayList day={day} slots={slots} selected={hhmm} onPick={pick} loading={loading} />
        </div>
        <div className="min-w-0 lg:col-start-1">
          <FromTable fields={fields} pmax={pmax} now={now} day={day} slots={slots} disabled={!ready || !fields.length} />
        </div>
      </div>
    </div>
  );
}

// ── The automatic sender ──────────────────────────────────────────────────────

function AutoSender({ feeder }: { feeder: ReturnType<typeof useFeeder> }) {
  const s = feeder.data;
  if (!s) return null;
  const toggle = () => feeder.control.mutate({ action: s.paused ? "resume" : "pause" }, {
    onSuccess: () => toast.success(s.paused ? "Đã bật lại gửi tự động; các kỳ còn thiếu sẽ được gửi bù" : "Đã tạm dừng gửi tự động"),
    onError: (e) => toast.error(e.message),
  });
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3">
      <div className="min-w-0 text-sm">
        <p className="flex items-center gap-2 font-medium">
          <span className={cn("h-2 w-2 rounded-full", s.paused ? "bg-warn" : "bg-ok")} aria-hidden />
          {s.paused ? "Gửi tự động đang tạm dừng" : "Hệ thống tự gửi mỗi kỳ ngay khi kỳ kết thúc"}
        </p>
        <p className="text-xs text-fg-muted">
          {s.paused ? "Chỉ những kỳ bạn gửi ở đây đến được nền tảng. Khi bật lại, hệ thống gửi bù các kỳ còn thiếu."
            : "Kỳ bạn gửi bằng biểu mẫu sẽ không bị gửi đè. Muốn tự nhập cả ngày, hãy tạm dừng gửi tự động."}
        </p>
      </div>
      <Button size="sm" variant="outline" disabled={!s.configured} loading={feeder.control.isPending} onClick={toggle}>
        {s.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}{s.paused ? "Bật lại gửi tự động" : "Tạm dừng gửi tự động"}
      </Button>
    </div>
  );
}

// ── One period ────────────────────────────────────────────────────────────────

function slotLabel(s: SlotState) {
  if (!s.ended) return "chưa đến giờ";
  if (s.p == null) return "chưa gửi";
  return s.hand ? "nhập tay" : "tự động";
}

function OneSlot({ day, setDay, slot, slots, fields, pmax, now, disabled, onSent, onPick }: {
  day: string; setDay: (d: string) => void; slot: SlotState; slots: SlotState[]; fields: ContractField[]; pmax: number; now: number;
  disabled: boolean; onSent: () => void; onPick: (hhmm: string) => void;
}) {
  const [v, setV] = React.useState<Row>(EMPTY);
  const [tried, setTried] = React.useState(false);
  const [drafting, setDrafting] = React.useState(false);
  const [receipt, setReceipt] = React.useState<FeederReceipt | null>(null);
  const submit = useFeederSubmit();
  const row = { ...v, ts: slot.ts };
  const err = check(row, fields, pmax, now);
  const shown = tried ? err : {};
  const set = (name: string, val: string) => setV((p) => ({ ...p, [name]: val }));
  const weather = fields.filter((f) => !NOT_WEATHER.has(f.name));
  const span = `${slot.hhmm}–${slotEnd(slot.hhmm)}`;
  const resend = slot.p != null;

  async function fill() {
    setDrafting(true);
    try {
      const { row: d } = await feederDraft(slot.ts);
      const next: Row = {};
      for (const [k, x] of Object.entries(d)) if (k !== "ts" && x != null) next[k] = String(x).replace(".", ",");
      setV(next);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setDrafting(false); }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    setReceipt(null);
    if (Object.keys(err).length) return;
    try {
      const rc = await submit.mutateAsync([payload(row, fields)]);
      if (rc.rows_ok) {
        toast.success(`Nền tảng đã nhận kỳ ${span} ngày ${fmtDate(day)}`);
        onSent();
      } else setReceipt(rc);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  }

  return (
    <Card>
      <CardHeader title="Gửi số liệu một kỳ" icon={<Send className="h-4 w-4" />}
        desc="Mỗi kỳ dài 30 phút, từ 06:00 đến 19:30. Chỉ gửi được kỳ đã kết thúc. Gửi lại một kỳ đã nhận là gửi bản sửa: nền tảng giữ giá trị mới nhất." />
      <CardBody>
        <form noValidate onSubmit={send} className="space-y-5">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Ngày"><DatePicker value={day} max={todayISO()} onChange={(d) => d && setDay(d)} /></Field>
            <Field label="Kỳ">
              <Select value={slot.hhmm} onChange={(e) => onPick(e.target.value)} className="w-60 tabular-nums">
                {slots.map((s) => <option key={s.hhmm} value={s.hhmm} disabled={!s.ended}>{s.hhmm}–{slotEnd(s.hhmm)} · {slotLabel(s)}</option>)}
              </Select>
            </Field>
            <Button type="button" variant="ghost" size="md" onClick={fill} loading={drafting} disabled={!slot.ended}>
              <Wand2 className="h-4 w-4" />Điền số của hệ thống tự động
            </Button>
          </div>

          <p className="text-sm text-fg-muted" aria-live="polite">
            {!slot.ended ? <>Kỳ {span} chưa kết thúc.</>
              : resend ? <>Nền tảng đã nhận <b className="font-semibold text-fg tabular-nums">{nf2.format(slot.p!)} MW</b>{slot.curtailed ? " (Remote)" : ""} cho kỳ này, {slot.hand ? "do bạn nhập" : "do hệ thống tự gửi"}. Gửi lại sẽ thay giá trị này.</>
                : <>Nền tảng chưa có số liệu cho kỳ {span}.</>}
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <NumField f={{ name: "p_thuc_phat_mw", unit: "MW", desc: "Công suất thực phát" }} required value={v.p_thuc_phat_mw} onChange={set}
              error={shown.p_thuc_phat_mw} placeholder={resend ? nf2.format(slot.p!) : `0 – ${pmax}`} hint={`Từ 0 đến Pđm ${pmax} MW`} />
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-xs font-medium text-fg-muted">Chế độ điều khiển</legend>
              <div role="radiogroup" className="inline-flex h-10 w-fit rounded-lg border border-border p-0.5 text-sm">
                {([["0", "Local · bình thường"], ["1", "Remote · bị giới hạn"]] as const).map(([val, label]) => {
                  const on = (v[CURTAIL] ?? "0") === val;
                  return <button key={val} type="button" role="radio" aria-checked={on} onClick={() => set(CURTAIL, val)}
                    className={cn("rounded-md px-3 font-medium", on ? (val === "1" ? "bg-warn-weak text-fg" : "bg-surface-2 text-fg") : "text-fg-muted hover:text-fg")}>{label}</button>;
                })}
              </div>
              <span className="text-xs text-fg-subtle">Remote: điều độ giới hạn công suất, kỳ này không bị chấm sai số dự báo.</span>
            </fieldset>
          </div>

          <details className="group rounded-lg border border-border" open={Object.keys(shown).some((k) => !NOT_WEATHER.has(k)) || undefined}>
            <summary className="cursor-pointer select-none px-3 py-2.5 text-sm font-medium">
              Khí tượng tại trạm <span className="font-normal text-fg-muted">· không bắt buộc, {weather.filter((f) => v[f.name]).length}/{weather.length} trường đã điền</span>
            </summary>
            <div className="grid gap-4 border-t border-border p-3 sm:grid-cols-2 lg:grid-cols-3">
              {weather.map((f) => <NumField key={f.name} f={f} value={v[f.name]} onChange={set} error={shown[f.name]}
                placeholder={f.min != null && f.max != null ? `${f.min} – ${f.max}` : ""} />)}
            </div>
          </details>

          {receipt && <Alert>Nền tảng không nhận kỳ này: {(receipt.report ?? []).map((r) => r.reason).join("; ")}</Alert>}
          {tried && err.ts && <Alert tone="warn">{err.ts}</Alert>}

          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <Button type="submit" loading={submit.isPending} disabled={disabled || !slot.ended}>
              <Send className="h-4 w-4" />{resend ? `Gửi bản sửa kỳ ${span}` : `Gửi kỳ ${span}`}
            </Button>
            {Object.keys(v).length > 0 && <Button type="button" variant="ghost" onClick={() => { setV(EMPTY); setTried(false); setReceipt(null); }}>Xoá các ô đã nhập</Button>}
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

function NumField({ f, value, onChange, error, placeholder, hint, required }: {
  f: Pick<ContractField, "name" | "unit" | "desc">; value?: string; onChange: (name: string, v: string) => void;
  error?: string; placeholder?: string; hint?: string; required?: boolean;
}) {
  const id = `f-${f.name}`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-fg-muted">{f.desc}{required && <span className="text-danger"> *</span>}</label>
      <div className="relative">
        <Input id={id} inputMode="decimal" autoComplete="off" value={value ?? ""} placeholder={placeholder}
          onChange={(e) => onChange(f.name, e.target.value)} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined}
          className="w-full pr-14 tabular-nums aria-[invalid=true]:border-danger" />
        {f.unit && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-fg-subtle">{f.unit}</span>}
      </div>
      {error ? <span id={`${id}-e`} className="text-xs text-danger">{error}</span> : hint && <span className="text-xs text-fg-subtle">{hint}</span>}
    </div>
  );
}

// ── The day at a glance ───────────────────────────────────────────────────────

function DayList({ day, slots, selected, onPick, loading }: {
  day: string; slots: SlotState[]; selected: string; onPick: (hhmm: string) => void; loading: boolean;
}) {
  const ended = slots.filter((s) => s.ended);
  const missing = ended.filter((s) => s.p == null).length;
  const hand = slots.filter((s) => s.hand && s.p != null).length;
  return (
    <Card className="lg:sticky lg:top-20">
      <CardHeader title={`Ngày ${fmtDate(day)}`}
        desc={ended.length === 0 ? "Chưa có kỳ nào kết thúc." : `${ended.length - missing}/${ended.length} kỳ đã kết thúc đã đến nền tảng${hand ? `, ${hand} kỳ nhập tay` : ""}.`}
        action={missing > 0 ? <Badge tone="warn">thiếu {missing}</Badge> : ended.length > 0 ? <Badge tone="ok">đủ</Badge> : undefined} />
      <CardBody className="p-2">
        {loading ? <Skeleton className="h-96 w-full" /> : (
          <ul className="max-h-[32rem] overflow-y-auto">
            {slots.map((s) => (
              <li key={s.hhmm}>
                <button type="button" disabled={!s.ended} onClick={() => onPick(s.hhmm)} aria-current={s.hhmm === selected || undefined}
                  className={cn("grid w-full grid-cols-[3.25rem_1fr_auto] items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm tabular-nums",
                    s.hhmm === selected ? "bg-brand-weak" : "hover:bg-surface-2", !s.ended && "cursor-default text-fg-subtle hover:bg-transparent")}>
                  <span className="font-medium">{s.hhmm}</span>
                  <span className={s.p == null ? "text-fg-subtle" : ""}>{s.p == null ? "—" : `${nf2.format(s.p)} MW`}{s.curtailed ? " · R" : ""}</span>
                  <span className={cn("text-xs", !s.ended ? "" : s.p == null ? "font-medium text-warn" : s.hand ? "text-brand-strong" : "text-fg-muted")}>
                    {!s.ended ? "" : s.p == null ? "chưa gửi" : s.hand ? "nhập tay" : "tự động"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

// ── Many periods from a CSV file or cells copied from Excel ───────────────────

function FromTable({ fields, pmax, now, day, slots, disabled }: {
  fields: ContractField[]; pmax: number; now: number; day: string; slots: SlotState[]; disabled: boolean;
}) {
  const [text, setText] = React.useState("");
  const [result, setResult] = React.useState<{ sent: number[]; rc: FeederReceipt } | null>(null);
  const submit = useFeederSubmit();
  const names = React.useMemo(() => fields.map((f) => f.name), [fields]);
  const table = React.useMemo(() => parseTable(text, names), [text, names]);
  const checked = table.rows.map((r) => check(r, fields, pmax, now));
  const valid = checked.flatMap((e, i) => (Object.keys(e).length ? [] : [i]));
  const reject = new Map((result?.rc.report ?? []).map((r) => [result!.sent[r.index], r.reason]));

  function template() {
    const cols = ["ts", "p_thuc_phat_mw", CURTAIL, ...names.filter((n) => !NOT_WEATHER.has(n))];
    const rows = slots.filter((s) => s.ended && s.p == null).map((s) => `${fmtDate(day)} ${s.hhmm}`);
    const csv = [cols.join(";"), ...(rows.length ? rows : [`${fmtDate(day)} 10:00`])].join("\n");
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" })), download: `so-lieu-${day}.csv` });
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function send() {
    setResult(null);
    try {
      const rc = await submit.mutateAsync(valid.map((i) => payload(table.rows[i], fields)));
      setResult({ sent: valid, rc });
      if (rc.rows_ok) toast.success(`Nền tảng đã nhận ${rc.rows_ok} kỳ`);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  }

  return (
    <Card>
      <CardHeader title="Gửi nhiều kỳ từ bảng" icon={<ClipboardPaste className="h-4 w-4" />}
        desc="Dán các ô copy từ Excel hoặc chọn tệp CSV. Dòng đầu là tên cột theo hợp đồng dữ liệu; bắt buộc có ts và p_thuc_phat_mw." />
      <CardBody className="space-y-3">
        <textarea value={text} onChange={(e) => { setText(e.target.value); setResult(null); }} rows={5} spellCheck={false}
          aria-label="Bảng số liệu" placeholder={"ts\tp_thuc_phat_mw\tche_do_dieu_khien\n10/12/2026 09:30\t27,5\t0"}
          className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs text-fg placeholder:text-fg-subtle hover:border-border-strong focus:border-brand" />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="inline-flex h-8 cursor-pointer items-center rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-2">
            Chọn tệp CSV
            <input type="file" accept=".csv,.txt,text/csv" className="sr-only" onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) { setText(await f.text()); setResult(null); }
              e.target.value = "";
            }} />
          </label>
          <button type="button" onClick={template} className="h-8 rounded-lg px-3 font-medium text-brand-strong hover:bg-brand-weak">Tải tệp mẫu cho các kỳ còn thiếu</button>
          {text && <button type="button" onClick={() => { setText(""); setResult(null); }} className="h-8 rounded-lg px-3 text-fg-muted hover:bg-surface-2">Xoá</button>}
        </div>

        {table.missing.length > 0 && text.trim() && <Alert tone="warn">Thiếu cột {table.missing.join(", ")} ở dòng đầu.</Alert>}
        {table.ignored.length > 0 && <p className="text-xs text-fg-muted">Bỏ qua cột không có trong hợp đồng: {table.ignored.join(", ")}.</p>}

        {table.rows.length > 0 && table.missing.length === 0 && <>
          <TableWrap className="max-h-80">
            <table className="w-full text-sm">
              <thead><tr><Th>Kỳ</Th><Th className="text-right">P (MW)</Th><Th>Chế độ</Th><Th>Khí tượng</Th><Th>Kiểm tra</Th></tr></thead>
              <tbody>
                {table.rows.map((r, i) => {
                  const e = checked[i], bad = Object.values(e), ts = normTs(r.ts);
                  const sentOk = result && result.sent.includes(i) && !reject.has(i);
                  return <tr key={i} className="border-t border-border">
                    <Td className="tabular-nums">{ts ? `${fmtDate(ts.slice(0, 10))} ${ts.slice(11)}` : r.ts || "—"}</Td>
                    <Td className="text-right tabular-nums">{r.p_thuc_phat_mw || "—"}</Td>
                    <Td>{r[CURTAIL] ? (["1", "remote", "true"].includes(r[CURTAIL].toLowerCase()) ? "Remote" : "Local") : "—"}</Td>
                    <Td className="text-fg-muted">{fields.filter((f) => !NOT_WEATHER.has(f.name) && r[f.name]).length} trường</Td>
                    <Td className={cn("text-xs", bad.length || reject.has(i) ? "text-danger" : sentOk ? "text-ok" : "text-fg-muted")}>
                      {reject.get(i) ?? (bad.length ? bad.join("; ") : sentOk ? "đã nhận" : "hợp lệ")}
                    </Td>
                  </tr>;
                })}
              </tbody>
            </table>
          </TableWrap>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={send} loading={submit.isPending} disabled={disabled || valid.length === 0}>
              <Send className="h-4 w-4" />Gửi {valid.length} kỳ hợp lệ
            </Button>
            {valid.length < table.rows.length && <span className="text-xs text-fg-muted">{table.rows.length - valid.length} dòng lỗi sẽ không được gửi.</span>}
          </div>
        </>}
      </CardBody>
    </Card>
  );
}
