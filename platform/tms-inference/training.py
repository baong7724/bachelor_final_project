"""Continuous-learning job: cumulative retrain → challenger → compare on the same
chronological holdout → (optional) promotion.

ExtraTrees has no partial_fit, so "continue training" = refit on all data to date.
Two weather modes for the future block:
- oracle: observed weather (research protocol; optimistic).
- forecast:<provider>: for lead k the newest vintage issued <= origin, exactly the
  rule inference uses — the model learns the real forecast error.
"""
from __future__ import annotations

import os
import time
import uuid

import joblib
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.ensemble import ExtraTreesRegressor

import datasets
import features as ft
from adapters import champion

STEP = pd.Timedelta(minutes=ft.RESOLUTION_MIN)
THRESHOLD = {"D": float(os.getenv("TMS_MAPE_INTRADAY", "11.5"))}
AHEAD = float(os.getenv("TMS_MAPE_AHEAD", "15"))
MARGIN = float(os.getenv("TMS_PROMOTE_MARGIN", "0.1"))
ISSUE_GAP = {"D": 0, "D1": 9 * 60, "D2": 33 * 60}
_job: str | None = None  # the job the trainer is running, for progress lines


class NoNewData(ValueError):
    """Scheduled retrain skipped: not enough data arrived since the champion's."""


def _progress(text: str) -> None:
    if _job:
        from adapters import db
        db.set_progress(_job, text)


def threshold(ftype: str) -> float:
    return THRESHOLD.get(ftype, AHEAD)


def future_blocks(df: pd.DataFrame, horizon: int, vintages: pd.DataFrame | None,
                  issue_gap: int = 0) -> list[np.ndarray]:
    """Per lead k (1..horizon): array aligned to df rows holding FUTURE_COLS as
    known k steps earlier, from a vintage issued `issue_gap` minutes before that
    origin — the same rule as an anchored D1/D2 issue at 14:30 for a 23:30 origin.
    Oracle → the same observed array for every lead."""
    base = df[ft.FUTURE_COLS].to_numpy(np.float32)
    if vintages is None:
        return [base] * horizon
    w = vintages.copy()
    w["valid"] = ft.to_local_naive(pd.DatetimeIndex(w["valid_at"]))
    w["issued"] = ft.to_local_naive(pd.DatetimeIndex(w["issued_at"]))
    w = w.sort_values("issued")
    weather_cols = [c for c in ft.FUTURE_COLS if c in w.columns]
    hour = df.index.hour + df.index.minute / 60.0
    outside = np.asarray((hour < 6) | (hour > 19))
    zero = [ft.FUTURE_COLS.index(c) for c in ["ghi", "dni", "dhi", "gti", "cos_zenith", "precipitation_rate"]]
    pw = ft.FUTURE_COLS.index("precipitable_water")
    gap = pd.Timedelta(minutes=issue_gap)
    out = []
    for k in range(1, horizon + 1):
        left = pd.DataFrame({"valid": df.index, "cutoff": df.index - STEP * k - gap}).sort_values("cutoff")
        sel = pd.merge_asof(left, w, left_on="cutoff", right_on="issued", by="valid",
                            direction="backward").set_index("valid").reindex(df.index)
        arr = base.copy()
        for c in weather_cols:
            arr[:, ft.FUTURE_COLS.index(c)] = sel[c].to_numpy(np.float32)
        missing = sel["issued"].isna().to_numpy()
        # Same treatment as an operational frame: night window zero, pw carried
        # forward from the origin row (vintage has none).
        arr[np.ix_(outside, zero)] = 0.0
        arr[:, pw] = np.roll(base[:, pw], k)
        arr[missing] = np.nan
        out.append(arr)
    return out


def make_samples(df: pd.DataFrame, horizon: int, futures: list[np.ndarray],
                 lookback: int = ft.LOOKBACK, cols: list[str] = ft.FUTURE_COLS):
    """Vectorised train_evaluate.make_samples: origins at observed rows only.
    lookback=0 (weather-only): any origin, day or night — it needs no measurement —
    but every daytime target step must be a real observation, not a gap fill."""
    lb = lookback
    target = df["p_thuc_phat_mw"].to_numpy(np.float32)
    cz = df["cos_zenith"].to_numpy(np.float32)
    curtailed = df["curtailed"].fillna(0).to_numpy(bool) if "curtailed" in df else np.zeros(len(df), bool)
    graded = (cz > 0) & ~curtailed
    observed = df["is_observed_row"].to_numpy(bool)
    idx = np.arange(max(lb - 1, 48) if lb else 0, len(df) - horizon)
    steps = idx[:, None] + np.arange(1, horizon + 1)
    if lb:
        idx = idx[observed[idx]]
        steps = idx[:, None] + np.arange(1, horizon + 1)
        hist = df[ft.HIST_COLS].to_numpy(np.float32)
        win = np.lib.stride_tricks.sliding_window_view(hist, lb, axis=0)  # (n-lb+1, ncol, lb)
        x_hist = win[idx - lb + 1].transpose(0, 2, 1).reshape(len(idx), -1)
    else:
        hour = df.index.hour + df.index.minute / 60.0
        known = observed | np.asarray((hour < 6) | (hour > 19))  # night target is 0 by physics
        full = known[steps].all(axis=1)
        idx, steps = idx[full], steps[full]
        x_hist = np.empty((len(idx), 0), np.float32)
    x_fut = np.concatenate([futures[k - 1][idx + k] for k in range(1, horizon + 1)], axis=1)
    x = np.concatenate([x_hist, x_fut], axis=1)
    ok = ~np.isnan(x).any(axis=1)
    fut_cz = x_fut.reshape(len(idx), horizon, -1)[:, :, cols.index("cos_zenith")]
    return x[ok], target[steps][ok], df.index[idx][ok], graded[steps][ok], fut_cz[ok]


def samples_for(df: pd.DataFrame, horizon: int, futures: list[np.ndarray], lookback: int, cols: list[str],
                excluded: set | None = None):
    """make_samples for a model family; `futures` hold all FUTURE_COLS. Samples whose
    history window or targets touch an excluded day are dropped: those days are gaps
    in the dataset, and the grid would otherwise fill them with zeros."""
    ci = [ft.FUTURE_COLS.index(c) for c in cols]
    s = make_samples(df, horizon, [f[:, ci] for f in futures], lookback, cols)
    if not excluded:
        return s
    origins = s[2]
    bad = np.zeros(len(origins), bool)
    days = pd.DatetimeIndex(sorted(excluded))
    for edge in (-STEP * max(lookback - 1, 0), pd.Timedelta(0), STEP * horizon):  # spans ≤ 28 h: 3 probes cover every day
        bad |= np.asarray((origins + edge).normalize().isin(days))
    return tuple(a[~bad] for a in s)


def evaluate(y: np.ndarray, pred: np.ndarray, daytime: np.ndarray, origins: pd.DatetimeIndex) -> dict:
    """QĐ67: APE = |pred - actual| / Pđm × 100 over daytime (cos_zenith > 0), not
    curtailed steps, plus a 90% CI from a day-block bootstrap."""
    ape = np.abs(pred - y) / ft.PMAX_MW * 100
    err = pred - y
    m = daytime
    days = pd.DatetimeIndex(origins).normalize()
    per_day = pd.Series([ape[i][m[i]].mean() if m[i].any() else np.nan for i in range(len(y))],
                        index=days).groupby(level=0).mean().dropna().to_numpy()
    rng = np.random.default_rng(42)
    boots = [rng.choice(per_day, len(per_day)).mean() for _ in range(300)] if len(per_day) else [np.nan]
    return {
        "mape_daytime": float(ape[m].mean()),
        "mae_mw": float(np.abs(err[m]).mean()),
        "rmse_mw": float(np.sqrt((err[m] ** 2).mean())),
        "bias_mw": float(err[m].mean()),
        "ci90_mape": [float(np.percentile(boots, 5)), float(np.percentile(boots, 95))],
        "n_points": int(m.sum()),
        "n_origins": int(len(y)),
        "n_days": int(len(per_day)),
        "breach_rate": float((ape[m] > 15).mean()),
    }


def _predict(model, x: np.ndarray, fut_cz: np.ndarray) -> np.ndarray:
    pred = np.clip(model.predict(x), 0.0, ft.PMAX_MW)
    pred[fut_cz <= 0] = 0.0  # same physical constraint as forecast_core
    return pred


def run(job_id: str, ftype: str, params: dict) -> None:
    """One claimed job, in the trainer process (worker.py); the job row is the result channel."""
    global _job
    from adapters import db
    _job = job_id
    try:
        result = (_evaluate_upload if params.get("kind") == "upload" else _train)(ftype, params)
        db.update_job(job_id, "succeeded", result=result, model_version=result["version"])
        db.set_progress(job_id, "Xong")
    except Exception as e:  # job record is the error channel
        db.update_job(job_id, "failed", error=f"{type(e).__name__}: {e}")
        if params.get("_auto_dataset"):  # a failed run leaves no system version behind
            try:
                datasets.delete(params["_auto_dataset"])
            except (LookupError, ValueError):
                pass
    finally:
        _job = None


def _prepare(ftype: str, weather: str, issue_gap: int, hist: pd.DataFrame):
    from adapters import db
    if hist.empty:
        raise ValueError("Phiên bản dữ liệu không có số liệu đo")
    df = ft.prepare_from_records(hist)
    vintages = None
    if weather.startswith("forecast:"):
        vintages = db.load_weather_all(weather.split(":", 1)[1], hist["timestamp"].min(), hist["timestamp"].max())
        if vintages.empty:
            raise ValueError(f"Chưa có thời tiết dự báo {weather} để huấn luyện")
    return hist, df, vintages, future_blocks(df, champion.HORIZON[ftype], vintages, issue_gap)


def _gap(ftype: str, value) -> int:
    return ISSUE_GAP[ftype] if value is None else int(value)


def _champion(ftype: str):
    try:
        return champion.load_champion(ftype)
    except ValueError:
        return None, None


def _dataset(ftype: str, params: dict) -> tuple[dict, pd.DataFrame]:
    """The frozen data version to learn from: the one the user picked, else a new
    system version holding everything observed so far (scheduled retrains, uploads)."""
    version = params.get("dataset_version")
    if not version:
        _progress("Tạo phiên bản dữ liệu theo chính sách huấn luyện")
        version = params["_auto_dataset"] = datasets.auto(ftype, params.get("trigger", "manual"))["version"]
    _progress("Đọc phiên bản dữ liệu (kiểm tra sha256)")
    return datasets.load(version)


def _versus(art, df, horizon, futures, s, family, test, model, excluded=None):
    """Champion vs candidate on the SAME holdout origins, each fed its own feature
    family (history+weather vs weather-only) under the same weather mode."""
    if art is None:
        return None, None
    x, y, origins, graded, fut_cz = s
    fam = ft.config_of(art)
    xc, yc, oc, gc, fc = s if fam == family else samples_for(df, horizon, futures, *fam, excluded)
    if getattr(art["model"], "n_features_in_", xc.shape[1]) != xc.shape[1]:
        return None, None
    tc = np.isin(oc, origins[test])
    common = test & np.isin(origins, oc[tc])
    if not tc.any():
        return None, None
    return (evaluate(yc[tc], _predict(art["model"], xc[tc], fc[tc]), gc[tc], oc[tc]),
            evaluate(y[common], _predict(model, x[common], fut_cz[common]), graded[common], origins[common]))


def _gate(ftype: str, metrics: dict, champ: dict | None, cand: dict | None, parent: str | None = None,
          holdout_from=None) -> dict:
    """Offline gate. `champion_saw_holdout`: the champion was trained on (some of) the
    holdout days, so its score there is optimistic and the comparison favours it."""
    from adapters import db
    thr = threshold(ftype)
    seen = None
    if parent and holdout_from is not None and champ is not None:
        trained_to = (db.model(parent) or {}).get("train_to")
        seen = trained_to is not None and not pd.isna(trained_to) and \
            ft.to_local_naive(pd.Timestamp(trained_to)) >= holdout_from
    return {"threshold": thr, "margin": MARGIN, "threshold_pass": metrics["mape_daytime"] <= thr,
            "better_than_champion": champ is None or cand["mape_daytime"] < champ["mape_daytime"] - MARGIN,
            "champion_same_holdout": champ, "candidate_same_holdout": cand, "champion_saw_holdout": seen}


def _finish(row: dict, gate: dict, result: str, parent: str | None) -> dict:
    """Register the model; the offline gate decides its stage (lifecycle.after_offline).
    Promotion is never decided here: only the online gate, or a person, makes a champion."""
    import lifecycle
    from adapters import db
    _progress("Đăng ký phiên bản mô hình")
    s = lifecycle.settings()
    stage, why = lifecycle.after_offline(row["forecast_type"], gate, result, db.count_stage(row["forecast_type"], "shadow"), s)
    db.insert_model_version({**row, "stage": stage, "reject_reason": why})
    champ, cand = gate["champion_same_holdout"], gate["candidate_same_holdout"]
    promoted = False
    return {"version": row["version"], "mape_daytime": row["metrics"]["mape_daytime"], "champion": parent,
            "champion_mape_daytime": champ and champ["mape_daytime"],
            "candidate_same_holdout_mape": cand and cand["mape_daytime"],
            "threshold_pass": gate["threshold_pass"], "better_than_champion": gate["better_than_champion"],
            "promoted": promoted, "dataset_version": row["dataset_version"],
            "champion_saw_holdout": gate.get("champion_saw_holdout"), "stage": stage, "reject_reason": why}


def _to_utc(t) -> str:
    return ft.to_utc(pd.Timestamp(t)).isoformat()


def _train(ftype: str, params: dict) -> dict:
    from adapters import db
    horizon = champion.HORIZON[ftype]
    weather = params.get("weather_source", "oracle")
    holdout_days = int(params.get("holdout_days", 60))
    lookback = int(params.get("lookback", ft.LOOKBACK))
    cols = ft.FUTURE_COLS if lookback else ft.NWP_COLS
    gap = _gap(ftype, params.get("issue_gap_minutes"))
    ds, hist = _dataset(ftype, params)
    excluded = datasets.excluded_days(ds["spec"])

    _progress("Ghép thời tiết và tạo mẫu")
    hist, df, vintages, futures = _prepare(ftype, weather, gap, hist)
    s = samples_for(df, horizon, futures, lookback, cols, excluded)
    x, y, origins, graded, fut_cz = s
    if len(x) < 500:
        raise ValueError(f"Quá ít mẫu ({len(x)}) để huấn luyện trên “{ds['name']}”")

    holdout_from = origins.max() - pd.Timedelta(days=holdout_days)
    test = np.asarray(origins >= holdout_from)
    train = np.asarray(origins + STEP * horizon < holdout_from)  # no target overlap
    if train.sum() < 300 or test.sum() < 50:
        span = (origins.max() - origins.min()).days
        raise ValueError(f"“{ds['name']}” có {span} ngày dùng được; cần nhiều hơn {holdout_days} ngày kiểm tra"
                         " + khoảng 30 ngày huấn luyện. Chọn khoảng dài hơn hoặc giảm số ngày kiểm tra.")

    parent, art = _champion(ftype)
    same_family = art is not None and ft.config_of(art) == (lookback, cols)
    model = clone(art["model"]) if same_family else ExtraTreesRegressor(
        n_estimators=60, min_samples_leaf=4, max_features=0.7, n_jobs=-1, random_state=42)
    for k, cast in (("n_estimators", int), ("min_samples_leaf", int), ("max_features", float)):
        if params.get(k) and k in model.get_params():
            model.set_params(**{k: cast(params[k])})
    # Sliding-weighted policy: a sample's weight halves every `half_life` days of age.
    half_life = float(params.get("weight_half_life_days") or 0)
    weight = None
    if half_life > 0:
        age = (origins[train].max() - origins[train]).days.to_numpy(float)
        weight = 0.5 ** (age / half_life)
    _progress(f"Huấn luyện trên {int(train.sum()):,} mẫu".replace(",", "."))
    t0 = time.perf_counter()
    model.fit(x[train], y[train], sample_weight=weight)
    fit_s = time.perf_counter() - t0
    _progress("Chấm trên các ngày kiểm tra và so với mô hình chính")
    metrics = evaluate(y[test], _predict(model, x[test], fut_cz[test]), graded[test], origins[test])
    gate = _gate(ftype, metrics, *_versus(art, df, horizon, futures, s, (lookback, cols), test, model, excluded),
                 parent, origins[test].min())

    family = "" if lookback else "-nwp"
    version = f"mv-{ftype}{family}-{pd.Timestamp.now(tz='UTC'):%Y%m%d-%H%M%S}"
    champion.REGISTRY_DIR.mkdir(parents=True, exist_ok=True)
    path = champion.REGISTRY_DIR / f"{version}.joblib"
    names = [f"hist_lag_{lookback - j - 1}_{c}" for j in range(lookback) for c in ft.HIST_COLS]
    names += [f"future_h{j + 1}_{c}" for j in range(horizon) for c in cols]
    joblib.dump({"model": model, "feature_names": names, "configuration": {
        "horizon_steps": horizon, "lookback_steps": lookback, "future_cols": cols,
        "pmax_mw": ft.PMAX_MW, "weather_mode": weather, "issue_gap_minutes": gap}}, path, compress=3)

    recipe = f"tham số của {parent}" if same_family else "ExtraTrees mặc định"
    return _finish({
        "version": version, "artifact_path": str(path),
        "algo": type(model).__name__ + ("" if lookback else " (chỉ thời tiết)"),
        "forecast_type": ftype, "horizon_steps": horizon, "dataset_version": ds["version"],
        "code_commit": code_commit(),
        "metrics": {**metrics, **gate, "protocol": f"holdout {holdout_days} ngày cuối, mask cos_zenith>0, bỏ mốc cắt giảm"
                    + (f", bản tin phát hành trước gốc {gap // 60} giờ" if gap else ""),
                    "fit_seconds": round(fit_s, 1), "n_train": int(train.sum()), "lookback_steps": lookback},
        "threshold_pass": gate["threshold_pass"], "weather_mode": weather,
        "train_from": _to_utc(origins[train].min()), "train_to": _to_utc(origins[train].max()),
        "holdout_from": _to_utc(origins[test].min()), "holdout_to": _to_utc(origins[test].max()),
        "parent_version": parent, "notes": f"{recipe}; n_estimators={model.get_params().get('n_estimators')}"
        f"; dữ liệu “{ds['name']}”",
        "lookback_steps": lookback, "issue_gap_minutes": gap,
    }, gate, params.get("result", "candidate"), parent)


def check_artifact(art, horizon: int) -> None:
    if not isinstance(art, dict) or not hasattr(art.get("model"), "predict"):
        raise ValueError("cần dict {'model', 'configuration'} giống artifact của nhóm nghiên cứu")
    steps = art.get("configuration", {}).get("horizon_steps")
    if steps is None or int(steps) != horizon:
        raise ValueError(f"configuration.horizon_steps={steps}, kỳ dự báo này cần {horizon}")
    lookback, cols = ft.config_of(art)
    if lookback not in (0, ft.LOOKBACK):
        raise ValueError(f"lookback_steps={lookback}, chỉ nhận 0 hoặc {ft.LOOKBACK}")
    if lookback and horizon != champion.HORIZON["D"]:
        raise ValueError("D1/D2 neo theo ngày mục tiêu chỉ nhận mô hình chỉ thời tiết (lookback_steps=0)")
    unknown = sorted(set(cols) - set(ft.FUTURE_COLS))
    if unknown:
        raise ValueError(f"future_cols ngoài hợp đồng dữ liệu: {unknown}")
    want = lookback * len(ft.HIST_COLS) + horizon * len(cols)
    got = getattr(art["model"], "n_features_in_", want)
    if got != want:
        raise ValueError(f"model nhận {got} đặc trưng, cấu hình khai báo cần {want}")


def start_upload(ftype: str, data: bytes, filename: str, params: dict) -> str:
    from adapters import db
    horizon = champion.HORIZON.get(ftype)
    if not horizon:
        raise ValueError(f"Loại dự báo không hợp lệ: {ftype}")
    if not data:
        raise ValueError("Tệp rỗng")
    version = f"mv-{ftype}-up-{pd.Timestamp.now(tz='UTC'):%Y%m%d-%H%M%S}"
    champion.REGISTRY_DIR.mkdir(parents=True, exist_ok=True)
    path = champion.REGISTRY_DIR / f"{version}.joblib"
    path.write_bytes(data)
    try:
        check_artifact(joblib.load(path), horizon)
    except Exception as e:
        path.unlink(missing_ok=True)
        why = str(e) if isinstance(e, ValueError) else f"không đọc được tệp joblib ({type(e).__name__}: {e})"
        raise ValueError(f"Artifact không hợp lệ: {why}") from e
    params = {**params, "version": version, "artifact_path": str(path), "filename": filename, "trigger": "upload",
              "kind": "upload"}
    job_id = str(uuid.uuid4())
    db.create_job(job_id, ftype, params)  # the trainer worker picks it up
    return job_id


def _evaluate_upload(ftype: str, params: dict) -> dict:
    from adapters import db
    horizon = champion.HORIZON[ftype]
    art = joblib.load(params["artifact_path"])
    cfg = art.get("configuration", {})
    lookback, cols = ft.config_of(art)
    weather = cfg.get("weather_mode") or params.get("weather_source") or "oracle"
    gap = _gap(ftype, cfg.get("issue_gap_minutes"))
    ds, hist = _dataset(ftype, params)
    excluded = datasets.excluded_days(ds["spec"])
    hist, df, vintages, futures = _prepare(ftype, weather, gap, hist)
    s = samples_for(df, horizon, futures, lookback, cols, excluded)
    x, y, origins, graded, fut_cz = s
    train_to = cfg.get("train_to") or (f"{cfg['train_year']}-12-31T23:59:59+07:00" if cfg.get("train_year") else None)
    if train_to:
        test = np.asarray(origins > ft.to_local_naive(pd.Timestamp(train_to)))
        protocol = "các mốc sau khoảng huấn luyện của model"
    else:
        test = np.asarray(origins >= origins.max() - pd.Timedelta(days=int(params.get("holdout_days", 60))))
        protocol = f"holdout {params.get('holdout_days', 60)} ngày cuối (model không khai báo train_to)"
    if test.sum() < 50:
        raise ValueError("Không đủ mốc dữ liệu sau khoảng huấn luyện của model để đánh giá")
    metrics = evaluate(y[test], _predict(art["model"], x[test], fut_cz[test]), graded[test], origins[test])
    parent, champ = _champion(ftype)
    gate = _gate(ftype, metrics, *_versus(champ, df, horizon, futures, s, (lookback, cols), test, art["model"], excluded),
                 parent, origins[test].min())
    return _finish({
        "version": params["version"], "artifact_path": params["artifact_path"], "algo": type(art["model"]).__name__,
        "forecast_type": ftype, "horizon_steps": horizon, "dataset_version": ds["version"],
        "code_commit": cfg.get("code_commit", "nhóm nghiên cứu"),
        "metrics": {**metrics, **gate, "protocol": protocol + ", mask cos_zenith>0, bỏ mốc cắt giảm", "lookback_steps": lookback},
        "threshold_pass": gate["threshold_pass"], "weather_mode": weather,
        "train_from": cfg.get("train_from"), "train_to": train_to,
        "holdout_from": _to_utc(origins[test].min()), "holdout_to": _to_utc(origins[test].max()),
        "parent_version": parent, "notes": f"Tải lên: {params['filename']}" + ("" if train_to else "; không khai báo train_to, sai số có thể lạc quan"),
        "lookback_steps": lookback, "issue_gap_minutes": gap,
    }, gate, "candidate", parent)


def code_commit() -> str:
    """Git commit of the code that fits the model (lineage: model ← data + code).

    TMS_CODE_COMMIT is an explicit override (local runs); otherwise the commit baked
    into the image at build time (Dockerfile ARG GIT_SHA → TMS_BUILD_COMMIT)."""
    for var in ("TMS_CODE_COMMIT", "TMS_BUILD_COMMIT"):
        value = os.getenv(var, "").strip()
        if value and value != "unknown":
            return value
    return "unknown"


def start(ftype: str, params: dict) -> str:
    from adapters import db
    if ftype not in champion.HORIZON:
        raise ValueError(f"Loại dự báo không hợp lệ: {ftype}")
    champ = db.champion(ftype)
    if ftype in champion.ANCHORED:
        if params.get("lookback") not in (None, 0):
            raise ValueError(f"{ftype} neo theo ngày mục tiêu chỉ huấn luyện được mô hình chỉ thời tiết (lookback 0)")
        params["lookback"] = 0
    elif params.get("lookback") is None:  # retrain keeps the champion's family
        params["lookback"] = int(champ["lookback_steps"]) if champ else ft.LOOKBACK
    if params["lookback"] not in (0, ft.LOOKBACK):
        raise ValueError(f"lookback chỉ nhận 0 (chỉ thời tiết) hoặc {ft.LOOKBACK}")
    if params.get("dataset_version"):
        ds = db.dataset_version(params["dataset_version"])
        if ds is None or ds.get("kind") != "snapshot":
            raise ValueError(f"Không có phiên bản dữ liệu huấn luyện {params['dataset_version']}")
    need = int(params.get("min_new_days") or 0)
    data_to = champ and champ.get("data_to")
    if need and data_to is not None and not pd.isna(data_to):
        latest = db.latest_observed_ts()
        since = pd.Timestamp(data_to)
        if latest is None or latest - since < pd.Timedelta(days=need):
            raise NoNewData(f"Chưa đủ {need} ngày dữ liệu mới sau dữ liệu của champion "
                            f"({ft.to_local_naive(since):%d/%m/%Y}); mới nhất "
                            f"{'—' if latest is None else f'{ft.to_local_naive(latest):%d/%m/%Y %H:%M}'}")
    if params.get("result", "candidate") not in ("experiment", "candidate"):
        raise ValueError("result: experiment | candidate")
    if db.active_job(ftype) and params.get("trigger") not in (None, "manual"):
        raise NoNewData(f"Đang có lượt huấn luyện {ftype} chờ hoặc đang chạy")
    job_id = str(uuid.uuid4())
    db.create_job(job_id, ftype, params)  # the trainer worker picks it up
    return job_id


def demo() -> None:
    """Self-check: vectorised oracle samples == train_evaluate.make_samples (D)."""
    df, _ = ft.te.load_and_prepare()
    df = df.loc["2025-05-01":"2025-05-20"]
    x, y, origins, _, _ = make_samples(df, ft.te.HORIZON, future_blocks(df, ft.te.HORIZON, None))
    old = ft.te.HORIZON
    xr, yr, orr, _, _ = ft.te.make_samples(df)
    assert old == 8 and np.array_equal(pd.DatetimeIndex(orr), origins)
    assert np.allclose(x, xr) and np.allclose(y, yr)
    print(f"training demo OK ({len(x)} samples)")


if __name__ == "__main__":
    demo()
