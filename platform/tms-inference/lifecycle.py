"""Model lifecycle (DESIGN_PLAN §3.5, §4.3–4.5), run by the trainer worker.

experiment ──(user: chạy song song)──▶ shadow
candidate ──offline gate──▶ shadow | rejected        (retrain triggers, uploads)
shadow ──online gate, ≥ min_shadow_days──▶ champion   (automatic) | rejected after max_shadow_days
champion ──replaced──▶ retired ──rollback──▶ champion

Offline gate: holdout MAPE ≤ QĐ67 threshold and better than the champion on the same
points — unless the champion had learned those days (then the comparison is biased and
only the online period, on days nobody has seen, can decide).
Online gate: over closed days since shadow start where the shadow covered ≥ 80% of the
official points, Σ shadow APE / Σ n ≤ official MAPE on those days − margin, and ≤ threshold.
"""
from __future__ import annotations

import copy

import numpy as np
import pandas as pd

import features as ft

DEFAULTS = {
    "policy": {"kind": "expanding", "months": 24},  # data for automatic retrains: all, or the last N months
    "triggers": {
        "min_new_days": 3,  # since the champion's data, and between two automatic runs
        "mape": {"enabled": True, "window_days": 7, "min_points": 30},
        "drift": {"enabled": True, "psi": 0.2, "days": 7},
    },
    "gate": {"auto_promote": True, "margin": 0.1, "min_shadow_days": 14, "max_shadow_days": 30,
             "max_shadow_per_type": 3, "min_day_coverage": 0.8},
    # Model files (retention.py): records are kept for good, only these files may be removed by hand.
    "retention": {"stale_days": 30, "keep_retired": 3},
}
DRIFT_COLS = ["ghi", "cloud_opacity", "air_temp"]


def _merge(base: dict, patch: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (patch or {}).items():
        if k in out and isinstance(out[k], dict) and isinstance(v, dict):
            out[k] = _merge(out[k], v)
        elif k in out and type(v) is type(out[k]) or (k in out and isinstance(out[k], float) and isinstance(v, int)):
            out[k] = v
    return out


def settings() -> dict:
    from adapters import db
    return _merge(DEFAULTS, db.pipeline_settings())


def validate(s: dict) -> dict:
    s = _merge(DEFAULTS, s)
    g, t = s["gate"], s["triggers"]
    checks = [
        (s["policy"]["kind"] in ("expanding", "sliding"), "policy.kind: expanding | sliding"),
        (6 <= s["policy"]["months"] <= 60, "policy.months trong 6–60"),
        (0 <= g["margin"] <= 5, "gate.margin trong 0–5 điểm %"),
        (1 <= g["min_shadow_days"] <= g["max_shadow_days"] <= 120, "1 ≤ số ngày chạy song song tối thiểu ≤ tối đa ≤ 120"),
        (1 <= g["max_shadow_per_type"] <= 5, "gate.max_shadow_per_type trong 1–5"),
        (0.5 <= g["min_day_coverage"] <= 1, "gate.min_day_coverage trong 0,5–1"),
        (0 <= t["min_new_days"] <= 60, "triggers.min_new_days trong 0–60"),
        (3 <= t["mape"]["window_days"] <= 60 and t["mape"]["min_points"] >= 1, "triggers.mape không hợp lệ"),
        (0.05 <= t["drift"]["psi"] <= 2 and 3 <= t["drift"]["days"] <= 60, "triggers.drift không hợp lệ"),
        (7 <= s["retention"]["stale_days"] <= 365, "retention.stale_days trong 7–365"),
        (1 <= s["retention"]["keep_retired"] <= 20, "retention.keep_retired trong 1–20"),
    ]
    bad = [msg for ok, msg in checks if not ok]
    if bad:
        raise ValueError("; ".join(bad))
    return s


def save(patch: dict) -> dict:
    from adapters import db
    s = validate(_merge(settings(), patch))
    db.save_pipeline_settings(s)
    return s


def threshold(ftype: str) -> float:
    import training
    return training.threshold(ftype)


# ── Offline gate → stage ─────────────────────────────────────────────────────

def after_offline(ftype: str, gate: dict, result: str, shadows: int, s: dict | None = None) -> tuple[str, str | None]:
    """Stage for a freshly trained/uploaded model and, when rejected, why."""
    s = s or DEFAULTS
    if result == "experiment":
        return "experiment", None
    if not gate["threshold_pass"]:
        return "rejected", f"Sai số kiểm tra vượt ngưỡng QĐ67 ({gate['threshold']:g}%)"
    if not gate["better_than_champion"] and not gate.get("champion_saw_holdout"):
        return "rejected", "Không tốt hơn mô hình chính trên cùng các mốc kiểm tra"
    if shadows >= s["gate"]["max_shadow_per_type"]:
        return "candidate", None  # waits for a free shadow slot
    return "shadow", None


# ── Online gate ──────────────────────────────────────────────────────────────

def online_status(days: pd.DataFrame, s: dict, now: pd.Timestamp, thresholds: dict[str, float]) -> list[dict]:
    """One verdict per shadow model from its closed-day scores (db.online_days)."""
    from adapters import db
    g = s["gate"]
    out = []
    shadows = db.models_in("shadow")
    for _, m in shadows.iterrows():
        d = days[days["version"] == m["version"]]
        d = d[(d["off_n"] > 0) & (d["n_points"] >= g["min_day_coverage"] * d["off_n"]) & d["sum_ape"].notna()]
        n, off_n = int(d["n_points"].sum()), int(d["off_n"].sum())
        mape = float(d["sum_ape"].sum() / n) if n else None
        off = float(d["off_sum"].sum() / off_n) if off_n else None
        since = pd.Timestamp(m["shadow_since"] if m["shadow_since"] is not None else m["created_at"])
        age = (now - since).days
        thr = thresholds[m["forecast_type"]]
        verdict = "waiting"
        if len(d) >= g["min_shadow_days"] and mape is not None and off is not None:
            verdict = "pass" if mape <= off - g["margin"] and mape <= thr else "behind"
        if verdict != "pass" and age >= g["max_shadow_days"]:
            verdict = "expired"
        out.append({"version": m["version"], "forecast_type": m["forecast_type"], "shadow_since": since.isoformat(),
                    "days": int(len(d)), "min_days": g["min_shadow_days"], "max_days": g["max_shadow_days"],
                    "expires_at": (since + pd.Timedelta(days=g["max_shadow_days"])).isoformat(),
                    "mape": mape, "official_mape": off, "n_points": n, "threshold": thr, "margin": g["margin"],
                    "verdict": verdict})
    return out


def run_online_gate() -> list[str]:
    """Promote the best passing shadow per product, reject expired ones, fill free shadow slots."""
    from adapters import champion, db
    s = settings()
    now = pd.Timestamp.now(tz="UTC")
    status = online_status(db.online_days(), s, now, {t: threshold(t) for t in champion.HORIZON})
    log = []
    for ftype in champion.HORIZON:
        mine = [r for r in status if r["forecast_type"] == ftype]
        passing = sorted((r for r in mine if r["verdict"] == "pass"), key=lambda r: r["mape"])
        if passing and s["gate"]["auto_promote"]:
            best = passing[0]
            db.promote(best["version"], actor="online-gate")
            champion.reload_cache()
            log.append(f"{ftype}: {best['version']} thành mô hình chính ({best['mape']:.2f}% vs {best['official_mape']:.2f}% "
                       f"trên {best['days']} ngày)")
        for r in mine:
            if r["verdict"] == "expired":
                db.set_stage(r["version"], "rejected", actor="online-gate",
                             reason=f"Sau {r['max_days']} ngày chạy song song vẫn không tốt hơn bản chính thức")
                log.append(f"{ftype}: {r['version']} bị loại (hết hạn chạy song song)")
        free = s["gate"]["max_shadow_per_type"] - db.count_stage(ftype, "shadow")
        if free > 0:
            waiting = db.models_in("candidate")
            for v in waiting[waiting["forecast_type"] == ftype]["version"].tolist()[:free]:
                gate = (waiting.set_index("version").loc[v, "metrics"] or {})
                if gate.get("threshold_pass") and (gate.get("better_than_champion") or gate.get("champion_saw_holdout")):
                    db.set_stage(v, "shadow", actor="offline-gate")
                    log.append(f"{ftype}: {v} vào chạy song song")
    return log


# ── Retrain triggers ─────────────────────────────────────────────────────────

def psi(ref: np.ndarray, cur: np.ndarray, bins: int = 10) -> float:
    """Population stability index of `cur` against `ref`, deciles of `ref`."""
    ref, cur = ref[~np.isnan(ref)], cur[~np.isnan(cur)]
    if len(ref) < 50 or len(cur) < 20:
        return 0.0
    edges = np.unique(np.quantile(ref, np.linspace(0, 1, bins + 1)))
    edges[0], edges[-1] = -np.inf, np.inf
    r = np.histogram(ref, edges)[0] / len(ref)
    c = np.histogram(cur, edges)[0] / len(cur)
    r, c = np.clip(r, 1e-4, None), np.clip(c, 1e-4, None)
    return float(np.sum((c - r) * np.log(c / r)))


def drift(ftype: str, s: dict) -> dict | None:
    """PSI of the last N daytime days vs the champion's training data version."""
    import datasets
    from adapters import db
    champ = db.champion(ftype)
    if not champ or not champ.get("dataset_version"):
        return None
    try:
        _, ref = datasets.load(champ["dataset_version"])
    except (ValueError, OSError):
        return None  # legacy model without a frozen data version
    hi = pd.Timestamp.now(tz="UTC")
    cur = db.load_measurements(hi - pd.Timedelta(days=s["triggers"]["drift"]["days"]), hi)
    if cur.empty:
        return None
    day = lambda df: df[df["cos_zenith"].fillna(0) > 0]
    vals = {c: psi(day(ref)[c].to_numpy(float), day(cur)[c].to_numpy(float)) for c in DRIFT_COLS if c in ref and c in cur}
    return vals or None


def trigger_reason(ftype: str, s: dict) -> tuple[str, str] | None:
    from adapters import db
    t = s["triggers"]
    if t["mape"]["enabled"]:
        n, mape = db.official_window(ftype, t["mape"]["window_days"])
        if n >= t["mape"]["min_points"] and mape is not None and mape > threshold(ftype):
            return "mape", f"MAPE chính thức {t['mape']['window_days']} ngày {mape:.2f}% > ngưỡng {threshold(ftype):g}%"
    if t["drift"]["enabled"]:
        vals = drift(ftype, s) or {}
        worst = max(vals.items(), key=lambda kv: kv[1], default=None)
        if worst and worst[1] > t["drift"]["psi"]:
            return "drift", f"Dữ liệu thời tiết trôi: PSI {worst[0]} = {worst[1]:.2f} > {t['drift']['psi']:g}"
    return None


def check_triggers() -> list[str]:
    """Performance and drift triggers (the weekly one is the 'retrain' schedule)."""
    import training
    from adapters import champion, db
    s = settings()
    log = []
    now = pd.Timestamp.now(tz="UTC")
    for ftype in champion.HORIZON:
        champ = db.champion(ftype)
        if not champ or db.active_job(ftype):
            continue
        last = db.last_triggered(ftype)
        if last is not None and now - last < pd.Timedelta(days=max(1, s["triggers"]["min_new_days"])):
            continue
        why = trigger_reason(ftype, s)
        if not why:
            continue
        params = {"trigger": why[0], "reason": why[1], "result": "candidate",
                  "min_new_days": s["triggers"]["min_new_days"], "weather_source": champ.get("weather_mode") or "oracle"}
        try:
            training.start(ftype, params)
            log.append(f"{ftype}: huấn luyện lại — {why[1]}")
        except training.NoNewData as e:
            log.append(f"{ftype}: bỏ qua kích hoạt ({why[1]}): {e}")
    return log


def demo() -> None:
    s = copy.deepcopy(DEFAULTS)
    gate = {"threshold": 15.0, "threshold_pass": True, "better_than_champion": False, "champion_saw_holdout": True}
    assert after_offline("D1", gate, "candidate", 0, s) == ("shadow", None)  # biased comparison → let the shadow period decide
    assert after_offline("D1", {**gate, "champion_saw_holdout": False}, "candidate", 0, s)[0] == "rejected"
    assert after_offline("D1", {**gate, "threshold_pass": False}, "candidate", 0, s)[0] == "rejected"
    assert after_offline("D1", gate, "candidate", 3, s) == ("candidate", None)
    assert after_offline("D1", gate, "experiment", 0, s) == ("experiment", None)
    rng = np.random.default_rng(0)
    a = rng.normal(500, 100, 2000)
    assert psi(a, rng.normal(500, 100, 500)) < 0.1 and psi(a, rng.normal(300, 100, 500)) > 0.5
    assert _merge(DEFAULTS, {"gate": {"min_shadow_days": 3, "bogus": 1}, "x": 2})["gate"]["min_shadow_days"] == 3
    try:
        validate({"gate": {"min_shadow_days": 40, "max_shadow_days": 30}})
        raise AssertionError("min > max must fail")
    except ValueError:
        pass
    print("lifecycle demo OK")


if __name__ == "__main__":
    demo()
