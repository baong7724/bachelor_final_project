import { Badge } from "@/lib/ui";
import type { DailyReport } from "@/lib/queries";

/** A closed day's status: final, provisional (actuals still missing) or incomplete (forecast missing), with its revision. */
export function StatusBadge({ r }: { r: Pick<DailyReport, "status" | "revision"> }) {
  const [tone, label] = r.status === "final" ? (["ok", "chính thức"] as const) : r.status === "incomplete" ? (["warn", "thiếu dự báo"] as const) : (["default", "tạm tính"] as const);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <Badge tone={tone}>{label}</Badge>
      {r.revision > 1 && <span className="text-xs text-fg-muted">bản {r.revision}</span>}
    </span>
  );
}
