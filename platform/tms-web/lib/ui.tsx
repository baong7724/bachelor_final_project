"use client";
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { button, buttonClass } from "./button";

export { buttonClass };
import * as TabsPrimitive from "@radix-ui/react-tabs";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { Loader2 } from "lucide-react";
import { cn } from "./utils";

type Div = React.HTMLAttributes<HTMLDivElement>;

// ── Card ────────────────────────────────────────────────────────────────────
export function Card({ className, ...p }: Div) {
  return <div className={cn("rounded-xl border border-border bg-surface shadow-[var(--shadow-sm)] transition-shadow", className)} {...p} />;
}
export function CardBody({ className, ...p }: Div) {
  return <div className={cn("p-5", className)} {...p} />;
}
export function CardHeader({ title, desc, action, icon }: { title: string; desc?: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
      <div className="flex min-w-[min(100%,14rem)] flex-1 items-start gap-3">
        {icon && <span className="mt-0.5 text-fg-subtle">{icon}</span>}
        <div>
          <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
          {desc && <p className="mt-0.5 text-xs text-fg-muted">{desc}</p>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function PageTitle({ title, desc, right }: { title: string; desc?: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {desc && <p className="mt-1 max-w-2xl text-sm text-fg-muted">{desc}</p>}
      </div>
      {right}
    </div>
  );
}

// ── Button ──────────────────────────────────────────────────────────────────
type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button> & { loading?: boolean };
export function Button({ variant, size, loading, className, children, disabled, ...p }: BtnProps) {
  return (
    <button className={cn(button({ variant, size }), className)} disabled={disabled || loading} {...p}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

// ── Form controls ─────────────────────────────────────────────────────────────
export function Field({ label, children, hint, className }: { label: string; children: React.ReactNode; hint?: string; className?: string }) {
  return (
    <label className={cn("flex flex-col gap-1.5 text-xs font-medium text-fg-muted", className)}>
      {label}
      {children}
      {hint && <span className="font-normal text-fg-subtle">{hint}</span>}
    </label>
  );
}
/** One look for every text field, select and search box: same height, border, hover and focus. */
export const inputCls =
  "h-10 rounded-lg border border-border bg-surface px-3 text-sm text-fg placeholder:text-fg-subtle transition-colors hover:border-border-strong focus:border-brand disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border";
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input(p, ref) {
  return <input ref={ref} {...p} className={cn(inputCls, p.className)} />;
});
export function Select(p: React.SelectHTMLAttributes<HTMLSelectElement>) {
  // The chevron sits where the date field's calendar icon sits (globals.css .select-field).
  return <select {...p} className={cn(inputCls, "select-field cursor-pointer pr-9", p.className)} />;
}

// ── Stat tile (dataviz figure contract) ───────────────────────────────────────
export function Stat({
  label, value, sub, tone = "default", icon, trend,
}: {
  label: string; value: React.ReactNode; sub?: string;
  tone?: "default" | "ok" | "warn" | "danger"; icon?: React.ReactNode; trend?: React.ReactNode;
}) {
  const bar = { default: "bg-brand", ok: "bg-ok", warn: "bg-warn", danger: "bg-danger" }[tone];
  return (
    <Card className="relative overflow-hidden hover:shadow-[var(--shadow)]">
      <span className={cn("absolute inset-y-0 left-0 w-1", bar)} />
      <CardBody className="pl-6">
        <div className="flex items-center justify-between">
          <div className="text-xs font-medium uppercase tracking-wide text-fg-muted">{label}</div>
          {icon && <span className="text-fg-subtle">{icon}</span>}
        </div>
        <div className="mt-1.5 text-3xl font-semibold leading-none">{value}</div>
        {sub && <div className="mt-1.5 text-xs text-fg-subtle">{sub}</div>}
        {trend && <div className="mt-2">{trend}</div>}
      </CardBody>
    </Card>
  );
}

// ── Badge ─────────────────────────────────────────────────────────────────────
const badge = cva("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", {
  variants: {
    tone: {
      default: "bg-surface-2 text-fg-muted",
      ok: "bg-ok-weak text-ok",
      warn: "bg-warn-weak text-[var(--brand-strong)]",
      danger: "bg-danger-weak text-danger",
      accent: "bg-brand-weak text-[var(--brand-strong)]",
    },
  },
  defaultVariants: { tone: "default" },
});
export function Badge({ tone, className, ...p }: Div & VariantProps<typeof badge>) {
  return <span className={cn(badge({ tone }), className)} {...p} />;
}

// ── Alert ─────────────────────────────────────────────────────────────────────
export function Alert({ tone = "danger", children }: { tone?: "danger" | "warn" | "accent" | "ok"; children: React.ReactNode }) {
  const styles = {
    danger: "border-danger/30 bg-danger-weak text-danger",
    warn: "border-warn/30 bg-warn-weak text-[var(--brand-strong)]",
    accent: "border-brand/30 bg-brand-weak text-[var(--brand-strong)]",
    ok: "border-ok/30 bg-ok-weak text-ok",
  }[tone];
  return <div className={cn("rounded-lg border px-4 py-3 text-sm", styles)}>{children}</div>;
}

// ── Empty & skeleton ──────────────────────────────────────────────────────────
export function EmptyState({ title, hint, icon, action }: { title: string; hint?: string; icon?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-surface/50 px-6 py-14 text-center">
      {icon && <div className="text-fg-subtle">{icon}</div>}
      <div className="text-sm font-medium">{title}</div>
      {hint && <div className="max-w-sm text-xs text-fg-muted">{hint}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton rounded-lg", className)} />;
}

/** Keeps the previous result on screen, dimmed, while a changed filter loads, instead of flashing a skeleton. */
export function Busy({ busy, className, ...p }: Div & { busy: boolean }) {
  return <div aria-busy={busy || undefined} className={cn("transition-opacity duration-200", busy && "opacity-60", className)} {...p} />;
}

// ── Tabs (radix) ──────────────────────────────────────────────────────────────
export const Tabs = TabsPrimitive.Root;
export function TabsList({ className, ...p }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn("inline-flex gap-1 rounded-lg border border-border bg-surface p-1", className)} {...p} />;
}
export function TabTrigger({ className, ...p }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        "rounded-md px-3 py-1.5 text-sm font-medium text-fg-muted transition-colors hover:text-fg",
        "data-[state=active]:bg-brand data-[state=active]:text-brand-fg data-[state=active]:shadow-[var(--shadow-sm)]",
        className,
      )}
      {...p}
    />
  );
}
export const TabContent = TabsPrimitive.Content;
/** A tab panel that keeps its state (filters, open details, scroll) while another tab is shown. */
export function KeptTabContent({ value, active, className, children }: { value: string; active: boolean; className?: string; children: React.ReactNode }) {
  return (
    <TabsPrimitive.Content value={value} forceMount className={cn("data-[state=inactive]:hidden", className)}>
      <React.Activity mode={active ? "visible" : "hidden"}>{children}</React.Activity>
    </TabsPrimitive.Content>
  );
}

// ── Tooltip (radix) ───────────────────────────────────────────────────────────
export function Tip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={200}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            sideOffset={6}
            className="z-50 rounded-md bg-fg px-2 py-1 text-xs font-medium text-bg shadow-[var(--shadow-md)] animate-in"
          >
            {label}
            <TooltipPrimitive.Arrow className="fill-fg" />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

// ── Table shells ──────────────────────────────────────────────────────────────
export function TableWrap({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <Card className="overflow-hidden">
      <div className={cn("scroll-thin overflow-auto", className)}>{children}</div>
    </Card>
  );
}
export function Th({ className, ...p }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return <th className={cn("whitespace-nowrap px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wide text-fg-muted", className)} {...p} />;
}
export function Td({ className, ...p }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn("whitespace-nowrap px-4 py-2 text-sm", className)} {...p} />;
}
