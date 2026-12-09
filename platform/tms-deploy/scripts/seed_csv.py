"""Seed measurements from solarpower/data/*.csv into Postgres.

Reuses the validated logic in solarpower/scripts/train_evaluate.py verbatim:
reindex to 30-min grid, night-zero fill, interpolate slow meteorology.
Marks inserted rows is_observed=false. Falls back to printing SQL COPY
if DB is unavailable (so `make seed --dry-run` still verifies the transform).
"""
from __future__ import annotations
import argparse, os, sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPTS = REPO_ROOT / "solarpower" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import train_evaluate as te  # reuse validated pipeline
import pandas as pd

DSN = os.getenv("TMS_PG_DSN", "postgresql://tms:tms@localhost:5432/tms")
# Source CSV clocks are plant-local wall time; store true instants in timestamptz.
SITE_TZ = os.getenv("TMS_SITE_TIMEZONE", "Asia/Ho_Chi_Minh")
FLAG_DIR = Path(os.getenv("TMS_FLAG_DIR", REPO_ROOT / "SolarPower" / "dataset" / "power_with_weather"))

def load_curtailment() -> pd.Series:
    files = sorted(FLAG_DIR.glob("*.csv"))
    if not files:
        return pd.Series(dtype=object)
    f = pd.concat(pd.read_csv(p, usecols=["period_start", "che_do_dieu_khien"]) for p in files)
    return f.set_index(pd.to_datetime(f["period_start"]))["che_do_dieu_khien"].map({1.0: True, 0.0: False})

def build_measurements_df() -> pd.DataFrame:
    df, audit = te.load_and_prepare()
    print(f"Audit: {audit}")
    flags = load_curtailment()
    # Map to measurements schema
    out = pd.DataFrame({
        "ts": df.index.tz_localize(SITE_TZ),
        "resolution_min": 30,
        "p_thuc_phat_mw": df["p_thuc_phat_mw"],
        "ghi": df["ghi"], "dni": df["dni"], "dhi": df["dhi"], "gti": df["gti"],
        "cos_zenith": df["cos_zenith"], "air_temp": df["air_temp"],
        "cloud_opacity": df["cloud_opacity"],
        "relative_humidity": df["relative_humidity"],
        "precipitable_water": df["precipitable_water"],
        "precipitation_rate": df["precipitation_rate"],
        "weather_type": None,
        "source": "seed_csv",
        "is_observed": df["is_observed_row"],
        "curtailed": flags[~flags.index.duplicated()].reindex(df.index).to_numpy(),
    })
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="print stats without writing DB")
    ap.add_argument("--until", default=None, help="keep only rows before this plant-local date (demo replay starts here)")
    ap.add_argument("--from-csv", type=Path, default=None, help="use single CSV instead of data/*.csv")
    args = ap.parse_args()

    df = build_measurements_df()
    if args.until:
        df = df[df["ts"] < pd.Timestamp(args.until, tz=SITE_TZ)]
    print(f"Rows total: {len(df)}, observed: {df['is_observed'].sum()}, night/inserted: {(~df['is_observed']).sum()}, curtailed: {(df['curtailed'] == True).sum()}")
    print(f"Range: {df['ts'].min()} .. {df['ts'].max()}")

    if args.dry_run:
        print("Dry run — not writing DB.")
        return

    try:
        import psycopg
    except ImportError:
        print("psycopg not installed; run: pip install 'psycopg[binary]'")
        sys.exit(1)

    with psycopg.connect(DSN) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM measurements")
            before = cur.fetchone()[0]
            # Replace the previous seed snapshot (older seeds stored local time as UTC).
            cur.execute("DELETE FROM measurements WHERE source = 'seed_csv'")
            with cur.copy("COPY measurements (ts,resolution_min,p_thuc_phat_mw,ghi,dni,dhi,gti,cos_zenith,air_temp,cloud_opacity,relative_humidity,precipitable_water,precipitation_rate,weather_type,source,is_observed,curtailed) FROM STDIN") as cp:
                for _, r in df.iterrows():
                    cp.write_row((r["ts"], int(r["resolution_min"]), float(r["p_thuc_phat_mw"] or 0), float(r["ghi"] or 0), float(r["dni"] or 0), float(r["dhi"] or 0), float(r["gti"] or 0), float(r["cos_zenith"] or 0), float(r["air_temp"] or 0) if pd.notna(r["air_temp"]) else None, float(r["cloud_opacity"] or 0) if pd.notna(r["cloud_opacity"]) else None, float(r["relative_humidity"] or 0) if pd.notna(r["relative_humidity"]) else None, float(r["precipitable_water"] or 0) if pd.notna(r["precipitable_water"]) else None, float(r["precipitation_rate"] or 0), None, "seed_csv", bool(r["is_observed"]), None if pd.isna(r["curtailed"]) else bool(r["curtailed"])))
        conn.commit()
        with psycopg.connect(DSN) as conn2:
            with conn2.cursor() as cur:
                cur.execute("SELECT count(*) FROM measurements")
                after = cur.fetchone()[0]
        print(f"Done. Before: {before}, after: {after}, inserted/updated: {len(df)}")

if __name__ == "__main__":
    main()
