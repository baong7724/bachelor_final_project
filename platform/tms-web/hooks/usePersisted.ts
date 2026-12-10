import * as React from "react";

const listeners = new Set<() => void>();
const fallback = new Map<string, string | null>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  window.addEventListener("storage", f);
  return () => { listeners.delete(f); window.removeEventListener("storage", f); };
};

const store = (session: boolean) => (session ? sessionStorage : localStorage);

/** The third value is false until browser storage can be read after hydration.
 *  `session` keeps the value for this browser tab only (filters that should not outlive a visit). */
export function usePersisted<T>(key: string, validate: (value: unknown) => value is T, session = false) {
  const raw = React.useSyncExternalStore(subscribe, () => {
    if (fallback.has(key)) return fallback.get(key);
    try { return store(session).getItem(key); } catch { return null; }
  }, () => undefined);
  const value = React.useMemo(() => {
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      return validate(parsed) ? parsed : null;
    } catch { return null; }
  }, [raw, validate]);
  const set = React.useCallback((v: T | null) => {
    const next = v == null ? null : JSON.stringify(v);
    try {
      if (next == null) store(session).removeItem(key); else store(session).setItem(key, next);
      fallback.delete(key);
    } catch { fallback.set(key, next); }
    listeners.forEach((f) => f());
  }, [key, session]);
  return [value, set, raw !== undefined] as const;
}

/** Persist simple form values; use usePersisted for values that need a custom guard. */
type FormValue<T> = T extends string ? string : T extends boolean ? boolean : T extends number ? number : T;

export function useSavedState<T extends string | number | boolean | object>(key: string, initial: T, session = false) {
  const [saved, set, ready] = usePersisted(key, (value): value is FormValue<T> => {
    if (value === null || typeof value !== typeof initial) return false;
    if (typeof initial !== "object") return typeof value !== "number" || Number.isFinite(value);
    if (Array.isArray(value)) return false;
    return Object.entries(initial).every(([name, field]) => typeof (value as Record<string, unknown>)[name] === typeof field);
  }, session);
  return [saved ?? (initial as FormValue<T>), set, ready] as const;
}
