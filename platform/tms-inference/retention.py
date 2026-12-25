"""Model file retention: records stay, only files of models nobody will run again go.

Every row of model_versions is kept for good (errors, data version, code commit, and the
forecasts it issued point to it). What grows without bound is the .joblib file each
training run writes to the registry volume, tens to hundreds of MB apiece. A file is
removable when its model is

- rejected or experiment, and has been so for more than `stale_days`;
- retired, but not one of the `keep_retired` most recently retired of its product
  (those stay as rollback targets).

Never removed: champion, shadow and candidate files; files the platform did not write
(the research team's baselines, read-only); a file another kept version points to.
Nothing is removed on a timer: the Models page shows this list and a person presses
the button; the server checks every file against the rule again before it goes.
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import pandas as pd

from adapters import champion

STALE = {"rejected": "bị loại", "experiment": "thử nghiệm"}

# One pass over the audit log: when each model entered its current stage, and when its file went.
_ROWS = """WITH a AS (
  SELECT entity, max(at) FILTER (WHERE action IN ('model.stage', 'model.promote')) AS since,
         max(at) FILTER (WHERE action = 'model.file.delete') AS deleted_at
  FROM audit_log WHERE action IN ('model.stage', 'model.promote', 'model.file.delete') GROUP BY entity)
SELECT m.version, m.forecast_type, m.stage, m.artifact_path, m.created_at, m.retired_at,
       coalesce(a.since, m.created_at) AS since, a.deleted_at
FROM model_versions m LEFT JOIN a ON a.entity = m.version"""


def file_info(version: str, path: str | None) -> dict:
    """Size of a model's file, and whether the platform owns it (training writes <version>.joblib
    into the registry); a baseline from the research team is never ours to delete."""
    if not path:
        return {"present": False, "bytes": None, "managed": False}
    p = champion.resolve(path)
    try:
        own = p.name == f"{version}.joblib" and p.resolve().parent == champion.REGISTRY_DIR.resolve()
    except OSError:
        own = False
    try:
        size = p.stat().st_size
    except OSError:
        return {"present": False, "bytes": None, "managed": own}
    return {"present": True, "bytes": size, "managed": own}


def _ts(v) -> pd.Timestamp | None:
    return None if v is None or pd.isna(v) else pd.Timestamp(v)


def plan(rows: list[dict], policy: dict, now: pd.Timestamp) -> dict[str, str]:
    """version → why its file may go. rows need version, forecast_type, stage, artifact_path,
    since, retired_at, created_at, present, managed."""
    days, keep = int(policy["stale_days"]), int(policy["keep_retired"])
    cutoff = now - pd.Timedelta(days=days)
    out: dict[str, str] = {}
    for r in rows:
        since = _ts(r["since"]) or _ts(r["created_at"])
        if r["stage"] in STALE and r["present"] and since is not None and since < cutoff:
            out[r["version"]] = f"{STALE[r['stage']]} hơn {days} ngày"
    retired: dict[str, list[dict]] = {}
    for r in rows:
        if r["stage"] == "retired" and r["present"]:
            retired.setdefault(r["forecast_type"], []).append(r)
    for group in retired.values():
        group.sort(key=lambda r: _ts(r["retired_at"]) or _ts(r["since"]) or pd.Timestamp(0, tz="UTC"), reverse=True)
        for r in group[keep:]:
            out[r["version"]] = f"lưu trữ, ngoài {keep} bản gần nhất"
    kept = {str(champion.resolve(r["artifact_path"])) for r in rows
            if r["artifact_path"] and r["present"] and r["version"] not in out}
    by_version = {r["version"]: r for r in rows}
    return {v: why for v, why in out.items()
            if by_version[v]["managed"] and str(champion.resolve(by_version[v]["artifact_path"])) not in kept}


def policy() -> dict:
    import lifecycle
    return lifecycle.settings()["retention"]


def _rows(cur) -> list[dict]:
    cur.execute(_ROWS)
    cols = [d.name for d in cur.description]
    rows = [dict(zip(cols, t)) for t in cur.fetchall()]
    for r in rows:
        r.update(file_info(r["version"], r["artifact_path"]))
    return rows


def _dir_bytes(p: Path) -> int:
    try:
        return sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
    except OSError:
        return 0


def storage() -> dict:
    """Every model with its file size and, if removable, why; the volume's free space."""
    from adapters import db
    pol = policy()
    with db._connect() as conn, conn.cursor() as cur:
        rows = _rows(cur)
    why = plan(rows, pol, pd.Timestamp.now(tz="UTC"))
    try:
        du = shutil.disk_usage(champion.REGISTRY_DIR)
        disk = {"total": du.total, "free": du.free}
    except OSError:
        disk = None
    iso = lambda v: None if _ts(v) is None else _ts(v).isoformat()  # noqa: E731
    return {
        "policy": pol, "disk": disk, "datasets_bytes": _dir_bytes(champion.REGISTRY_DIR / "datasets"),
        "rows": [{"version": r["version"], "forecast_type": r["forecast_type"], "stage": r["stage"],
                  "present": r["present"], "bytes": r["bytes"], "managed": r["managed"],
                  "since": iso(r["since"]), "deleted_at": iso(r["deleted_at"]), "reason": why.get(r["version"])}
                 for r in rows],
    }


def cleanup(versions: list[str], actor: str = "ui") -> dict:
    """Delete the files of `versions` that the rule still allows, record each in the audit log.
    The chosen rows stay locked meanwhile, so a rollback cannot pick a file that is going."""
    from adapters import db
    wanted = sorted(set(versions))
    if not wanted:
        raise ValueError("Chưa chọn file nào để dọn")
    deleted, skipped = [], []
    with db._connect() as conn, conn.cursor() as cur:
        cur.execute("SELECT version FROM model_versions WHERE version = ANY(%s) ORDER BY version FOR UPDATE", [wanted])
        rows = _rows(cur)
        why = plan(rows, policy(), pd.Timestamp.now(tz="UTC"))
        by_version = {r["version"]: r for r in rows}
        for v in wanted:
            r = by_version.get(v)
            if r is None or v not in why:
                skipped.append(v)
                continue
            path = champion.resolve(r["artifact_path"])
            try:
                path.unlink()
            except FileNotFoundError:
                skipped.append(v)
                continue
            cur.execute("INSERT INTO audit_log (action, entity, detail) VALUES ('model.file.delete', %s, %s)",
                        [v, json.dumps({"forecast_type": r["forecast_type"], "stage": r["stage"], "bytes": r["bytes"],
                                        "file": path.name, "reason": why[v], "actor": actor})])
            deleted.append({"version": v, "bytes": r["bytes"]})
    champion.reload_cache()
    return {"deleted": deleted, "skipped": skipped, "freed_bytes": sum(d["bytes"] or 0 for d in deleted)}
