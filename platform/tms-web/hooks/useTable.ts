"use client";
import { usePersisted } from "./usePersisted";

// ── Generic table state via reducer ─────────────────────────────────────────
export type SortDir = "asc" | "desc";
export type TableState = {
  page: number;
  pageSize: number;
  sortKey: string | null;
  sortDir: SortDir;
  search: string;
};

type Action =
  | { type: "SET_PAGE"; page: number }
  | { type: "SET_PAGE_SIZE"; size: number }
  | { type: "SET_SORT"; key: string }
  | { type: "SET_SEARCH"; search: string }
  | { type: "RESET" };

export function tableReducer(s: TableState, a: Action): TableState {
  switch (a.type) {
    case "SET_PAGE":
      return { ...s, page: a.page };
    case "SET_PAGE_SIZE":
      return { ...s, pageSize: a.size, page: 1 };
    case "SET_SORT":
      if (s.sortKey === a.key) return { ...s, page: 1, sortDir: s.sortDir === "asc" ? "desc" : "asc" };
      return { ...s, page: 1, sortKey: a.key, sortDir: "asc" as SortDir };
    case "SET_SEARCH":
      return { ...s, search: a.search, page: 1 };
    case "RESET":
      return { ...s, page: 1, sortKey: null, search: "" };
    default:
      return s;
  }
}

function isTableState(value: unknown): value is TableState {
  const t = value as TableState | null;
  return !!t && Number.isSafeInteger(t.page) && t.page > 0 && Number.isSafeInteger(t.pageSize) && t.pageSize > 0
    && (t.sortKey === null || typeof t.sortKey === "string") && (t.sortDir === "asc" || t.sortDir === "desc") && typeof t.search === "string";
}

export function useTableState(initial: Partial<TableState>, storageKey: string) {
  const [saved, set] = usePersisted(storageKey, isTableState);
  const state: TableState = saved ?? { page: 1, pageSize: 20, sortKey: null, sortDir: "asc", search: "", ...initial };
  return { state, dispatch: (action: Action) => set(tableReducer(state, action)) } as const;
}

export function tablePage(total: number, { page, pageSize }: Pick<TableState, "page" | "pageSize">) {
  return Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
}

// ── Derived helpers ─────────────────────────────────────────────────────────
export function usePaginated<T>(rows: T[], state: TableState) {
  const filtered = rows; // filtering should be done via search param externally
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  const page = tablePage(total, state);
  const start = (page - 1) * state.pageSize;
  const slice = filtered.slice(start, start + state.pageSize);
  return { slice, total, totalPages, page } as const;
}

export function sortRows<T>(rows: T[], key: string | null, dir: SortDir): T[] {
  // Accept any row shape; sort by key via string/number compare
  if (!key) return rows;
  return [...rows].sort((a, b) => {
    const av = (a as Record<string, unknown>)[key];
    const bv = (b as Record<string, unknown>)[key];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    let cmp = 0;
    if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
    else cmp = String(av).localeCompare(String(bv), "vi");
    return dir === "asc" ? cmp : -cmp;
  });
}

/** Sort + slice the current page in one call. */
export function pageRows<T>(rows: T[], s: Pick<TableState, "sortKey" | "sortDir" | "page" | "pageSize">): T[] {
  const sorted = sortRows(rows as unknown as Record<string, unknown>[], s.sortKey, s.sortDir) as unknown as T[];
  const start = (tablePage(rows.length, s) - 1) * s.pageSize;
  return sorted.slice(start, start + s.pageSize);
}
