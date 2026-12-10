"""Training data versions the user curates: a range of local days minus excluded days,
frozen into /registry/datasets/<version>.csv.gz with its sha256.

A version is immutable: training reads the file, never the live table, so a model can be
rebuilt exactly even after the plant re-sends corrected measurements. Scheduled retrains
create one too (created_by = 'system'), so every model points to a named version.
"""
from __future__ import annotations

import gzip
import hashlib
import io
from datetime import date

import numpy as np
import pandas as pd

import features as ft
from adapters import champion

SLOTS_PER_DAY = 27  # 06:00–19:00 every 30 min, what the plant reports


def _dir():
    return champion.REGISTRY_DIR / "datasets"


def _day(v) -> date:
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError as e:
        raise ValueError(f"Ngày không hợp lệ: {v!r} (cần YYYY-MM-DD)") from e


def normalise_spec(start, end, exclude=()) -> dict:
    """Inclusive local days; excluded ranges clipped to the range, merged, sorted."""
    a, b = _day(start), _day(end)
    if b < a:
        raise ValueError("Ngày bắt đầu phải trước ngày kết thúc")
    spans = []
    for e in exclude or ():
        f, t = _day(e["from"]), _day(e.get("to") or e["from"])
        f, t = max(min(f, t), a), min(max(f, t), b)
        if f <= t:
            spans.append([f, t])
    spans.sort()
    merged: list[list[date]] = []
    for f, t in spans:
        if merged and (f - merged[-1][1]).days <= 1:
            merged[-1][1] = max(merged[-1][1], t)
        else:
            merged.append([f, t])
    return {"from": a.isoformat(), "to": b.isoformat(),
            "exclude": [{"from": f.isoformat(), "to": t.isoformat()} for f, t in merged]}


def excluded_days(spec: dict) -> set[date]:
    out = set()
    for e in spec.get("exclude", []):
        out.update(pd.date_range(e["from"], e["to"], freq="D").date)
    return out


def select(hist: pd.DataFrame, spec: dict) -> pd.DataFrame:
    """Rows of `hist` (UTC 'timestamp') whose plant-local day is in the spec."""
    local = ft.to_local_naive(pd.DatetimeIndex(hist["timestamp"]))
    days = local.normalize()
    keep = (days >= pd.Timestamp(spec["from"])) & (days <= pd.Timestamp(spec["to"]))
    keep &= ~days.isin(pd.DatetimeIndex(sorted(excluded_days(spec))))
    return hist[np.asarray(keep)].reset_index(drop=True)


def stats(hist: pd.DataFrame, spec: dict) -> dict:
    local = ft.to_local_naive(pd.DatetimeIndex(hist["timestamp"]))
    span = (_day(spec["to"]) - _day(spec["from"])).days + 1
    n_excl = len(excluded_days(spec))
    days = int(local.normalize().nunique())
    p = hist["p_thuc_phat_mw"]
    return {"days_in_range": span, "days_excluded": n_excl, "days_with_data": days,
            "days_missing": span - n_excl - days, "rows": int(len(hist)),
            "coverage_pct": round(100 * int(p.notna().sum()) / max(1, (span - n_excl) * SLOTS_PER_DAY), 1),
            "curtailed": int(hist["curtailed"].fillna(0).astype(float).sum()),
            "energy_mwh": round(float(p.fillna(0).sum()) * ft.RESOLUTION_MIN / 60, 1)}


def _serialise(hist: pd.DataFrame) -> bytes:
    out = hist.copy()
    out["timestamp"] = pd.DatetimeIndex(out["timestamp"]).tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")
    out["curtailed"] = out["curtailed"].map({True: 1.0, False: 0.0, 1.0: 1.0, 0.0: 0.0})
    return out.to_csv(index=False, float_format="%.6g").encode()


def _parse(raw: bytes) -> pd.DataFrame:
    df = pd.read_csv(io.BytesIO(raw))
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)
    return df


def create(name: str, description: str, start, end, exclude=(), created_by: str = "ui") -> dict:
    from adapters import db
    name = (name or "").strip()
    if not name or len(name) > 80:
        raise ValueError("Cần tên phiên bản dữ liệu (tối đa 80 ký tự)")
    spec = normalise_spec(start, end, exclude)
    lo = ft.to_utc(pd.Timestamp(spec["from"]))
    hi = ft.to_utc(pd.Timestamp(spec["to"]) + pd.Timedelta(days=1)) - pd.Timedelta(seconds=1)
    raw_rows = db.load_measurements(lo, hi)
    hist = select(raw_rows, spec) if not raw_rows.empty else raw_rows
    if hist.empty:
        raise ValueError("Khoảng đã chọn không có số liệu đo")
    raw = _serialise(hist)
    digest = hashlib.sha256(raw).hexdigest()
    version = f"ds-{pd.Timestamp.now(tz=ft.SITE_TZ):%Y%m%d-%H%M%S}-{digest[:6]}"
    _dir().mkdir(parents=True, exist_ok=True)
    path = _dir() / f"{version}.csv.gz"
    with gzip.GzipFile(path, "wb", mtime=0) as f:
        f.write(raw)
    row = {"version": version, "hash": digest, "name": name, "description": (description or "").strip() or None,
           "spec": spec, "stats": stats(hist, spec), "path": str(path), "created_by": created_by,
           "row_from": hist["timestamp"].min().isoformat(), "row_to": hist["timestamp"].max().isoformat(),
           "row_count": int(len(hist))}
    try:
        db.insert_snapshot(row)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return row


def load(version: str) -> tuple[dict, pd.DataFrame]:
    """The frozen rows; refuses a file whose content no longer matches its hash."""
    from adapters import db
    row = db.dataset_version(version)
    if row is None:
        raise ValueError(f"Không có phiên bản dữ liệu {version}")
    if row.get("kind") != "snapshot" or not row.get("path"):
        raise ValueError(f"{version} là một lần nạp số liệu, không phải phiên bản dữ liệu huấn luyện")
    with gzip.open(row["path"], "rb") as f:
        raw = f.read()
    if hashlib.sha256(raw).hexdigest() != row["dvc_hash"]:
        raise ValueError(f"Tệp của {version} đã bị thay đổi (sai sha256), không dùng để huấn luyện")
    return row, _parse(raw)


def auto(ftype: str, trigger: str, policy: dict | None = None) -> dict:
    """The training-data policy (Mô hình → Tự động) applied now, for retrain triggers and
    uploads: everything observed (expanding) or the last N months (sliding)."""
    import lifecycle
    from adapters import db
    policy = policy or lifecycle.settings()["policy"]
    first, last = db.observed_bounds()
    if first is None:
        raise ValueError("Chưa có dữ liệu thực đo")
    lo, hi = ft.to_local_naive(first).date(), ft.to_local_naive(last).date()
    what = "Toàn bộ số liệu đo tới lúc huấn luyện"
    if policy.get("kind") == "sliding":
        lo = max(lo, (pd.Timestamp(hi) - pd.DateOffset(months=int(policy["months"])) + pd.Timedelta(days=1)).date())
        what = f"{policy['months']} tháng số liệu gần nhất"
    now = pd.Timestamp.now(tz=ft.SITE_TZ)
    return create(f"Tự động · {ftype} · {trigger} · {now:%d/%m/%Y %H:%M:%S}", what, lo, hi, created_by="system")


def delete(version: str) -> None:
    from adapters import db
    row = db.dataset_version(version)
    if row is None or row.get("kind") != "snapshot":
        raise LookupError(f"Không có phiên bản dữ liệu {version}")
    used = db.models_on_dataset(version)
    if used:
        raise ValueError(f"Đang được {used} mô hình dùng làm dữ liệu huấn luyện, không xoá được")
    db.delete_snapshot(version)
    from pathlib import Path
    Path(row["path"]).unlink(missing_ok=True)


def demo() -> None:
    spec = normalise_spec("2026-01-01", "2026-01-10", [{"from": "2026-01-05", "to": "2026-01-06"},
                                                       {"from": "2026-01-07"}, {"from": "2025-12-01", "to": "2026-01-01"}])
    assert spec["exclude"] == [{"from": "2026-01-01", "to": "2026-01-01"}, {"from": "2026-01-05", "to": "2026-01-07"}], spec
    ts = pd.date_range("2026-01-01 06:00", "2026-01-10 19:00", freq="30min", tz=ft.SITE_TZ).tz_convert("UTC")
    hist = pd.DataFrame({"timestamp": ts, "p_thuc_phat_mw": 1.0, "curtailed": None})
    hist = hist[ft.to_local_naive(pd.DatetimeIndex(hist["timestamp"])).hour.isin(range(6, 20))]
    kept = select(hist, spec)
    days = set(ft.to_local_naive(pd.DatetimeIndex(kept["timestamp"])).date)
    assert len(days) == 6 and date(2026, 1, 6) not in days, sorted(days)
    st = stats(kept, spec)
    assert st["days_excluded"] == 4 and st["days_with_data"] == 6 and st["days_missing"] == 0, st
    back = _parse(_serialise(kept))
    assert back["timestamp"].equals(kept["timestamp"].reset_index(drop=True)) and back["p_thuc_phat_mw"].eq(1).all()
    print("datasets demo OK")


if __name__ == "__main__":
    demo()
