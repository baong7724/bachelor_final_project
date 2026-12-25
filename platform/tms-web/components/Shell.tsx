"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore } from "react";
import {
  LayoutDashboard, Database, LineChart, FileBarChart, Upload, Sun, Moon, SunMedium, Menu, X, Radio, Workflow, WifiOff,
} from "lucide-react";
import { useSite, useHealth, fmtPmax } from "@/lib/queries";
import { cn, fmtTime } from "@/lib/utils";

const groups = [
  { title: "Vận hành", items: [
    { href: "/", label: "Tổng quan", Icon: LayoutDashboard },
    { href: "/truc-tiep", label: "Trực tiếp", Icon: Radio },
    { href: "/bao-cao", label: "Báo cáo", Icon: FileBarChart },
  ] },
  { title: "Phân tích và quản trị", items: [
    { href: "/du-bao", label: "So sánh dự báo", Icon: LineChart },
    { href: "/mo-hinh", label: "Mô hình & MLOps", Icon: Workflow },
    { href: "/du-lieu", label: "Dữ liệu", Icon: Database },
    { href: "/nhap-lieu", label: "Nhập liệu & Nguồn", Icon: Upload },
  ] },
];
const nav = groups.flatMap((g) => g.items);

function NavLinks({ activeHref, roomy }: { activeHref?: string; roomy?: boolean }) {
  return (
    <nav className="flex flex-1 flex-col gap-4 p-3">
      {groups.map((g) => (
        <div key={g.title} className="flex flex-col gap-1">
          <div className="px-3 pb-1 text-xs text-fg-subtle">{g.title}</div>
          {g.items.map(({ href, label, Icon }) => {
            const on = activeHref === href;
            return (
              <Link key={href} href={href} aria-current={on ? "page" : undefined}
                className={cn("flex items-center gap-3 rounded-lg px-3 text-sm transition-colors", roomy ? "py-2.5" : "py-2",
                  on ? "bg-brand-weak font-medium text-[var(--brand-strong)]" : "text-fg-muted hover:bg-surface-2 hover:text-fg")}>
                <Icon className="h-[18px] w-[18px]" />{label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const site = useSite();
  const active = nav.find((n) => (n.href === "/" ? path === "/" : path.startsWith(n.href)));
  // The drawer belongs to the page it was opened on: navigating closes it without an effect.
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const mobileOpen = openedAt === path;
  const setMobileOpen = (open: boolean) => setOpenedAt(open ? path : null);

  // The plant's own page: no platform navigation, only who is sending and the theme switch.
  if (path.startsWith("/nha-may")) return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-border bg-surface/80 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 md:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-brand-fg"><SunMedium className="h-4 w-4" /></span>
            <div className="min-w-0 leading-tight">
              <div className="truncate text-sm font-semibold">Gửi số liệu vận hành</div>
              <div className="truncate text-xs text-fg-muted">{site.name}</div>
            </div>
          </div>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4 md:p-6">{children}</main>
    </div>
  );

  return (
    <div className="flex min-h-screen">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-surface md:flex">
        <div className="flex items-center gap-2.5 border-b border-border px-5 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand text-brand-fg shadow-[var(--shadow-sm)]">
            <SunMedium className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold leading-tight" title={site.name}>{site.name}</div>
            <div className="text-xs text-fg-muted">Dự báo &amp; MLOps</div>
          </div>
        </div>
        <NavLinks activeHref={active?.href} />
        <div className="border-t border-border px-5 py-3 text-xs text-fg-subtle">
          Pđm {fmtPmax(site)} · {site.resolution_min} phút
        </div>
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-fg/30 backdrop-blur-sm" onClick={() => setMobileOpen(false)} aria-hidden />
          <aside className="absolute left-0 top-0 flex h-full w-72 max-w-[80vw] flex-col border-r border-border bg-surface shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand text-brand-fg"><SunMedium className="h-5 w-5" /></span>
                <div><div className="text-sm font-semibold">{site.name}</div><div className="text-xs text-fg-muted">Dự báo &amp; MLOps</div></div>
              </div>
              <button onClick={() => setMobileOpen(false)} className="rounded-lg p-2 hover:bg-surface-2" aria-label="Đóng menu"><X className="h-5 w-5" /></button>
            </div>
            <NavLinks activeHref={active?.href} roomy />
            <div className="border-t border-border px-5 py-3 text-xs text-fg-subtle">Pđm {fmtPmax(site)} · {site.resolution_min} phút · {site.timezone}</div>
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-border bg-surface/80 px-4 backdrop-blur-md md:px-6">
          <div className="flex items-center gap-2">
            <button onClick={() => setMobileOpen(true)} className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-surface-2 md:hidden" aria-label="Mở menu">
              <Menu className="h-5 w-5" />
            </button>
            <span className="hidden text-fg-muted md:inline-flex"><SunMedium className="h-5 w-5 text-brand" /></span>
            <span className="text-sm font-medium text-fg-muted">{active?.label}</span>
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <HealthPill />
            <span className="hidden text-xs text-fg-subtle sm:inline">{site.timezone}</span>
            <ThemeToggle />
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6">
          <OfflineNotice />
          <div className="mx-auto max-w-[1400px] animate-in">{children}</div>
        </main>
      </div>
    </div>
  );
}

function HealthPill() {
  const { online } = useHealth();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium",
        online == null ? "bg-surface-2 text-fg-muted" : online ? "bg-ok-weak text-ok" : "bg-danger-weak text-danger",
      )}
      title={online == null ? "Đang kết nối" : online ? "Gateway trực tuyến" : "Gateway ngoại tuyến"}
    >
      <span className={cn("h-2 w-2 rounded-full", online == null ? "bg-fg-subtle" : online ? "bg-ok" : "bg-danger")} />
      <span className="hidden sm:inline">{online == null ? "Kết nối…" : online ? "Trực tuyến" : "Ngoại tuyến"}</span>
    </span>
  );
}

/** Says plainly that figures may be stale while the gateway cannot be reached, instead of leaving empty cards. */
function OfflineNotice() {
  const { online, checkedAt } = useHealth();
  if (online !== false) return null;
  return (
    <div role="status" className="mx-auto mb-4 flex max-w-[1400px] items-start gap-2 rounded-lg border border-danger/30 bg-danger-weak px-4 py-3 text-sm text-danger">
      <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>Không kết nối được máy chủ dữ liệu{checkedAt ? ` (kiểm tra lúc ${fmtTime(new Date(checkedAt))})` : ""}. Số liệu trên trang có thể đã cũ; trang tự thử lại sau 30 giây.</span>
    </div>
  );
}

const noSubscribe = () => () => {};
// false during SSR and hydration, true afterwards: the theme is only known on the client.
function useMounted() {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useMounted();
  const dark = resolvedTheme === "dark";
  return (
    <button
      onClick={() => setTheme(dark ? "light" : "dark")}
      className="flex h-9 w-9 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
      aria-label={dark ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối"}
    >
      {mounted && dark ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
    </button>
  );
}
