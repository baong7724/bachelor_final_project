"""Demo cut-over, after `make demo-reset` and with the feeder running with its API key:
wait until the feeder has onboarded the history, top up the Open-Meteo bulletins, train
the first models on that history and switch the timetable on. From then on nothing is manual."""
from __future__ import annotations

import argparse
import json
import os
import time
import urllib.request
from datetime import datetime, timedelta, timezone

GW = os.getenv("TMS_GATEWAY", "http://127.0.0.1:8080")


def call(method: str, path: str, body=None):
    req = urllib.request.Request(GW + path, method=method, headers={"Content-Type": "application/json"},
                                 data=None if body is None else json.dumps(body).encode())
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def wait_for_history(max_wait_s: int) -> None:
    deadline = time.time() + max_wait_s
    while True:
        feeder = call("GET", "/api/v1/simulator")
        if not feeder["configured"]:
            raise SystemExit("Feeder chưa có TMS_FEED_API_KEY: chạy `make api-key NAME=demo-feeder` rồi deploy lại simulator")
        last = feeder.get("last_ts")
        if last and datetime.now(timezone.utc) - datetime.fromisoformat(last.replace("Z", "+00:00")) < timedelta(hours=26):
            print(f"feeder đã gửi tới {last}")
            return
        if time.time() > deadline:
            raise SystemExit(f"feeder mới gửi tới {last}, chưa tới hôm nay")
        print(f"chờ feeder nạp lịch sử (đang ở {last})")
        time.sleep(15)


def train(ftype: str, lookback: int, n_estimators: int) -> dict:
    job = call("POST", "/api/v1/training/jobs", {"type": ftype, "lookback": lookback, "holdout_days": 60,
                                                 "n_estimators": n_estimators, "trigger": "bootstrap"})
    deadline = time.time() + 3600
    while time.time() < deadline:
        row = next(j for j in call("GET", "/api/v1/training/jobs")["rows"] if j["id"] == job["job_id"])
        if row["status"] == "failed":
            raise SystemExit(f"{ftype} lookback={lookback}: {row['error']}")
        if row["status"] == "succeeded":
            return row["result"]
        time.sleep(5)
    raise SystemExit(f"{ftype}: quá thời gian chờ")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n-estimators", type=int, default=60)
    ap.add_argument("--max-wait", type=int, default=1800)
    args = ap.parse_args()

    wait_for_history(args.max_wait)
    today = datetime.now(timezone(timedelta(hours=7))).date()
    print("bản tin lưu trữ:", call("POST", "/api/v1/weather/fetch", {"mode": "previous_runs", "date_from": str(today - timedelta(days=10)), "date_to": str(today)}))
    print("bản tin hiện tại:", call("POST", "/api/v1/weather/fetch", {"mode": "live"}))

    d = train("D", 48, args.n_estimators)
    call("POST", f"/api/v1/models/{d['version']}/promote", {})
    print(f"D: mô hình chính {d['version']} MAPE {d['mape_daytime']:.2f}%")
    fb = train("D", 0, args.n_estimators)
    call("POST", f"/api/v1/models/{fb['version']}/stage", {"stage": "shadow"})
    print(f"D: chỉ thời tiết {fb['version']} MAPE {fb['mape_daytime']:.2f}% chạy song song, làm dự phòng")
    for ftype in ("D1", "D2"):
        m = train(ftype, 0, args.n_estimators)
        call("POST", f"/api/v1/models/{m['version']}/promote", {})
        print(f"{ftype}: mô hình chính {m['version']} MAPE {m['mape_daytime']:.2f}%")

    for s in call("GET", "/api/v1/schedules")["rows"]:
        if not s["enabled"]:
            call("PUT", f"/api/v1/schedules/{s['id']}", {**s, "enabled": True})
            print(f"bật lịch #{s['id']} {s['kind']} {s.get('forecast_type') or ''}")


if __name__ == "__main__":
    main()
