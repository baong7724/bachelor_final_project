"use client";
import { useSyncExternalStore } from "react";
import { toISODate } from "@/lib/datetime";

/** Wall clock floored to `everyMs`, ticking at that pace; null during server render. */
export function useNow(everyMs = 60_000): number | null {
  return useSyncExternalStore(
    (onChange) => { const id = setInterval(onChange, Math.min(everyMs, 60_000)); return () => clearInterval(id); },
    () => Math.floor(Date.now() / everyMs) * everyMs,
    () => null,
  );
}

/** Today's plant-local date (yyyy-MM-dd); "" during server render. */
export function useToday(): string {
  const now = useNow();
  return now == null ? "" : toISODate(new Date(now));
}
