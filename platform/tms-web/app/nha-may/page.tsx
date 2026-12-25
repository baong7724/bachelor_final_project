"use client";
// The plant's side: while a 30-minute period is in progress, the operator may send that period's figures
// themselves. The form goes through the plant's own system (the feeder) to the public ingest API under the
// plant's key; a period the plant sent is never sent by the automatic system — the plant's figures stand.
import * as React from "react";
import { toast } from "sonner";
import { Send, Wand2 } from "lucide-react";
import { useFeeder, useFeederSubmit, feederDraft, useIngestContract, useMeasurements, useSite, type Measurement, type FeederReceipt } from "@/lib/queries";
import { Card, CardBody, CardHeader, Alert, Skeleton, Button, Input } from "@/lib/ui";
import { fmtDate, fmtTime } from "@/lib/datetime";
import { nf2, cn } from "@/lib/utils";
import { useNow } from "@/hooks/useNow";
import { SLOTS, CURTAIL, slotMs, endMs, slotEnd, plantDay, openSlot, check, payload, type ContractField, type Row } from "@/lib/plantForm";

const NOT_WEATHER = new Set(["ts", "p_thuc_phat_mw", "cos_zenith", CURTAIL]);
const EMPTY: Row = {};
const span = (ts: string) => `${ts.slice(11)}–${slotEnd(ts.slice(11))}`;


type SlotState = { ts: string; p: number | null; curtailed: boolean; handAt: string | null };

/** Today's periods with what the platform holds and whether the plant sent them. */
function useToday(day: string) {
  const feeder = useFeeder();
  const m = useMeasurements(day, day, true, 30_000);
  const slots = React.useMemo<SlotState[]>(() => {
    const got = new Map<number, Measurement>((m.data?.rows ?? []).map((r) => [Date.parse(r.ts), r]));
    const hand = new Map(Object.entries(feeder.data?.manual ?? {}).map(([k, at]) => [Date.parse(k), at]));
    return SLOTS.map((hhmm) => {
      const ts = `${day}T${hhmm}`, ms = slotMs(ts), r = got.get(ms);
      return { ts, p: r?.p_thuc_phat_mw ?? null, curtailed: !!r?.curtailed, handAt: hand.get(ms) ?? null };
    });
  }, [m.data, feeder.data?.manual, day]);
  return { slots, feeder, loading: m.isPending || feeder.isPending };
}

export default function PlantPortal() {
  // The clock is only read in the browser: a server-rendered period would not match the one the operator lives in.
  const now = useNow(15_000);
  return now == null ? <Skeleton className="h-[26rem] w-full" /> : <Portal now={now} />;
}

function Portal({ now }: { now: number }) {
  const open = openSlot(now);
  const day = plantDay(now);
  const { slots, feeder, loading } = useToday(day);
  const contract = useIngestContract();
  const site = useSite();
  const fields = contract.data?.fields ?? [];
  const pmax = contract.data?.pmax_mw || feeder.data?.pmax_mw || site.pmax_mw; // ingestion reports 0 when unset
  const ready = !!feeder.data?.configured;

  // At the bell the form moves on to the next period; say so rather than silently clearing it.
  const prev = React.useRef(open);
  React.useEffect(() => {
    if (prev.current && prev.current !== open) toast.info(`Kỳ ${span(prev.current)} đã kết thúc${open ? `, biểu mẫu chuyển sang kỳ ${span(open)}` : ""}.`);
    prev.current = open;
  }, [open]);

  return (
    <div className="space-y-5">
      {feeder.isError && <Alert>Không kết nối được hệ thống của nhà máy: {String(feeder.error?.message ?? "")}</Alert>}
      {feeder.data && !ready && <Alert tone="warn">Hệ thống của nhà máy chưa có khoá API nên chưa gửi được. Quản trị nền tảng cấp khoá tại trang Nhập liệu.</Alert>}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          {contract.isPending || loading ? <Skeleton className="h-[26rem] w-full" />
            : open ? <OpenSlot key={open} slot={slots.find((s) => s.ts === open)!} fields={fields} pmax={pmax} now={now} disabled={!ready} />
              : <Closed now={now} />}
        </div>
        <DayList day={day} slots={slots} open={open} loading={loading} />
      </div>
    </div>
  );
}

function Closed({ now }: { now: number }) {
  const early = new Date(now + 7 * 3_600_000).getUTCHours() < 6;
  return (
    <Card>
      <CardBody className="py-10 text-center">
        <p className="font-medium">Ngoài giờ phát điện</p>
        <p className="mt-1 text-sm text-fg-muted">Mỗi ngày có 27 kỳ, từ 06:00 đến 19:30. Kỳ đầu tiên {early ? "hôm nay" : "ngày mai"} mở lúc 06:00.</p>
      </CardBody>
    </Card>
  );
}

// ── The period in progress ────────────────────────────────────────────────────

function OpenSlot({ slot, fields, pmax, now, disabled }: { slot: SlotState; fields: ContractField[]; pmax: number; now: number; disabled: boolean }) {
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
  const left = Math.max(1, Math.ceil((endMs(slot.ts) - now) / 60_000));
  const end = slotEnd(slot.ts.slice(11));
  const sent = slot.handAt != null;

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
      if (rc.rows_ok) toast.success(`Nền tảng đã nhận kỳ ${span(slot.ts)}. Hệ thống tự động sẽ không gửi kỳ này.`);
      else setReceipt(rc);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
  }

  return (
    <Card>
      <CardHeader title={`Kỳ ${span(slot.ts)}`} icon={<Send className="h-4 w-4" />}
        desc={`Đang diễn ra, ngày ${fmtDate(slot.ts.slice(0, 10))}. Còn ${left} phút để gửi.`} />
      <CardBody>
        <form noValidate onSubmit={send} className="space-y-5">
          <p className="text-sm text-fg-muted" aria-live="polite">
            {sent ? <>Bạn đã gửi <b className="font-semibold text-fg tabular-nums">{slot.p != null ? `${nf2.format(slot.p)} MW` : "số liệu"}</b>{slot.curtailed ? " (Remote)" : ""} lúc {fmtTime(slot.handAt!)}. Hệ thống tự động sẽ không gửi kỳ này. Gửi lại trước {end} để thay số.</>
              : <>Nếu bạn không gửi, hệ thống tự động sẽ gửi số của nó khi kỳ kết thúc lúc {end}.</>}
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <NumField f={{ name: "p_thuc_phat_mw", unit: "MW", desc: "Công suất thực phát" }} required value={v.p_thuc_phat_mw} onChange={set}
              error={shown.p_thuc_phat_mw} placeholder={`0 – ${pmax}`} hint={`Từ 0 đến Pđm ${pmax} MW`} />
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
            <Button type="submit" loading={submit.isPending} disabled={disabled}>
              <Send className="h-4 w-4" />{sent ? `Gửi lại kỳ ${span(slot.ts)}` : `Gửi kỳ ${span(slot.ts)}`}
            </Button>
            <Button type="button" variant="ghost" onClick={fill} loading={drafting}>
              <Wand2 className="h-4 w-4" />Điền số của hệ thống tự động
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

// ── Today at a glance (read-only) ─────────────────────────────────────────────

function DayList({ day, slots, open, loading }: { day: string; slots: SlotState[]; open: string | null; loading: boolean }) {
  const byPlant = slots.filter((s) => s.handAt).length;
  return (
    <Card className="lg:sticky lg:top-20">
      <CardHeader title={`Hôm nay, ${fmtDate(day)}`}
        desc={byPlant ? `Nhà máy tự gửi ${byPlant} kỳ, các kỳ còn lại do hệ thống tự động gửi.` : "Đến giờ, mọi kỳ đều do hệ thống tự động gửi."} />
      <CardBody className="p-2">
        {loading ? <Skeleton className="h-96 w-full" /> : (
          <ul className="max-h-[32rem] overflow-y-auto">
            {slots.map((s) => {
              const isOpen = s.ts === open, later = open ? s.ts > open : s.p == null;
              return (
                <li key={s.ts} aria-current={isOpen || undefined}
                  className={cn("grid grid-cols-[3.25rem_1fr_auto] items-center gap-2 rounded-md px-2 py-1.5 text-sm tabular-nums",
                    isOpen && "bg-brand-weak", later && "text-fg-subtle")}>
                  <span className="font-medium">{s.ts.slice(11)}</span>
                  <span className={s.p == null ? "text-fg-subtle" : ""}>{s.p == null ? "—" : `${nf2.format(s.p)} MW`}{s.curtailed ? " · R" : ""}</span>
                  <span className={cn("text-xs", s.handAt ? "font-medium text-brand-strong" : "text-fg-muted")}>
                    {s.handAt ? "nhà máy" : isOpen ? "đang mở" : s.p != null ? "tự động" : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
