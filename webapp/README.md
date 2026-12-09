# Webapp — Dự báo điện mặt trời Thác Mơ

Website chất lượng cao, tiếng Việt, giao trước các tính năng lõi (theo
`IMPLEMENTATION_PLAN.md`, sprint S0–S4). Kiến trúc phân lớp sạch trong một app
FastAPI (model là sklearn Python → nạp `.joblib` in-process, không cross-language).

## Tính năng đã có
- **Dữ liệu**: hiển thị + lọc theo khoảng ngày, đổi đại lượng, xuất CSV.
- **Dự báo**: D (4h) / D+1 (24h) / D+2 (48h) theo model champion.
- **Báo cáo**: hiện trạng (theo khoảng ngày), dự báo theo chỉ tiêu, độ chính xác QĐ67 (MAPE + cờ vượt ngưỡng).
- **Nhập dữ liệu**: import Excel/CSV có kiểm tra hợp lệ, hoặc luồng API JSON.
- **Quản lý phiên bản**: dataset_versions + model_versions (champion/challenger, promote).

## Phân lớp
```
config.py       cấu hình nhà máy (Pđm, ngưỡng, loại dự báo)
db.py           SQLite schema (bám DESIGN_PLAN §3.1) — đổi sang Postgres/Timescale sau
repository.py   truy cập dữ liệu (measurements, versions, forecasts, jobs)
features.py     TÁI DÙNG train_evaluate.py verbatim (windowing, night-zero)
forecasting.py  nạp champion .joblib, sinh dự báo
reports.py      QĐ67 MAPE + 3 họ báo cáo
ingestion.py    import Excel/API + kiểm tra hợp lệ
seed.py         nạp CSV gốc + đăng ký model
main.py         FastAPI: REST /api/v1/* + trang HTML
```

## Chạy
```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r webapp/requirements.txt

# 1) Train model gốc (sinh solarpower/models/extra_trees_oracle_weather.joblib)
python solarpower/scripts/train_evaluate.py

# 2) Nạp dữ liệu + đăng ký champion
python -m webapp.seed

# 3) Chạy web
uvicorn webapp.main:app --reload
# → http://127.0.0.1:8000
```

## Chưa làm (các sprint sau, thêm khi tới giai đoạn)
Auth/RBAC, model 24h/48h chi tiết (phần Hương: `long_horizon_experiment.py`),
xuất Excel NSMO/PDF, MLOps loop (retrain/promote tự động, drift, live-MAPE),
chuyển Postgres/TimescaleDB. Bỏ so với plan gốc: NATS, MLflow, DVC, Prefect,
Go plane, Swarm — thêm khi thực sự cần quy mô đó.
