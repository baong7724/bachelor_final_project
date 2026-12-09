const ENV_BASE = process.env.NEXT_PUBLIC_API_BASE_URL;

/** Gateway URL as the browser must reach it. A baked-in "localhost" only works on
 *  the server itself, so from another machine (LAN IP, VS Code remote) use the host
 *  the page was opened on, port 8080. An explicit non-localhost URL always wins. */
export function apiBase(): string {
  if (ENV_BASE === "/") return typeof window !== "undefined" ? window.location.origin : "";
  if (ENV_BASE && !/\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(ENV_BASE)) return ENV_BASE;
  if (typeof window !== "undefined") return `${window.location.protocol}//${window.location.hostname}:8080`;
  return ENV_BASE || "http://localhost:8080";
}

// Go services send {message}, FastAPI sends {detail}, the gateway sends {error}.
async function fail(r: Response): Promise<never> {
  const text = await r.text();
  let msg = text;
  try {
    const j = JSON.parse(text);
    msg = j.message ?? (typeof j.detail === "string" ? j.detail : null) ?? j.error ?? text;
  } catch {}
  throw new Error(msg || `Lỗi ${r.status}`);
}

export async function apiGet<T = unknown>(path: string): Promise<T> {
  const r = await fetch(`${apiBase()}${path}`, { cache: "no-store" });
  if (!r.ok) return fail(r);
  return r.json();
}

export async function apiPost<T = unknown>(path: string, body: unknown): Promise<T> {
  const r = await fetch(`${apiBase()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) return fail(r);
  return r.json();
}

export async function apiSend<T = unknown>(method: "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${apiBase()}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) return fail(r);
  return (r.status === 204 ? undefined : await r.json()) as T;
}

export async function apiUpload<T = unknown>(path: string, body: FormData | Blob): Promise<T> {
  const r = await fetch(`${apiBase()}${path}`, { method: "POST", body });
  if (!r.ok) return fail(r);
  return r.json();
}
