# Context
App hiện cần `measurements` ở cả origin và mọi thời điểm tương lai để tạo feature; vì vậy endpoint Dự báo đang phụ thuộc vào dữ liệu thực tế tương lai. `weather_source` chỉ được ghi lại chứ inference không đọc `weather_forecasts`. Yêu cầu là forecast phải phát hành và lưu được trước khi actual tồn tại; khi actual đến, ghép về run bất biến để báo cáo QĐ67 và làm dữ liệu cho retraining có version/lineage.

Các model D/D1/D2 hiện có vẫn là baseline, không thay champion trong slice này. `SolarPower` mới nhất chưa đủ để promote: Open-Meteo lấy archive, issue time được gán giả; train 2025/test 2024, Pmax 40.8, schema 485 features không khớp app; chưa có artifact deployable. `solarpower` có D/D1/D2 artifacts nhưng D1/D2 metrics/artifacts cần đánh giá lại trước khi dùng làm champion. Không có provider credential hay archived issue-time weather xác nhận sẵn; do đó thiết kế phải fail-closed nếu chọn forecast weather mà không đủ vintage, không âm thầm dùng oracle.

# Recommended Implementation
Triển khai theo vertical slices, giữ stack/polyrepo hiện tại và tái sử dụng feature science `solarpower/scripts/train_evaluate.py`.

1. **Tạo forecast độc lập với actual (P0).** Refactor inference load riêng 48 bước lịch sử đã quan sát và future weather; `oracle` chỉ được phép trong benchmark/demo. `forecast:<provider>` đọc `weather_forecasts` với `issued_at <= origin_ts`, chọn issue mới nhất cho từng valid timestamp, map vào feature contract và tính solar/time features cần thiết. Thiếu weather coverage, lịch sử hoặc origin không quan sát thì trả lỗi rõ ràng. Không fallback sang actual tương lai. Giữ endpoint POST hiện có và D/D1/D2 30-min; W1 chỉ mở sau khi có model/forecast provider đủ horizon.

2. **Provider weather ingestion (P0 prerequisite for live mode).** Implement adapter cho provider được cấu hình; nhận credential qua env/secret, validate provider response, timezone, issue/valid times, required fields, idempotently upsert `weather_forecasts`, ghi job/error metadata. Không chọn thương mại provider thay người dùng: hỗ trợ schema/adapter và chế độ nạp CSV issue-time cho demo; kích hoạt API live chỉ khi credential được cấu hình. Dữ liệu Open-Meteo archive hiện có chỉ dùng backtest/oracle research, không nhập như forecast vintage.

3. **Persist issued runs and lineage.** Trước inference tạo run ID; lưu `model_version` thực, `dataset_version`, code commit, weather provider/issue vintage và status. Lưu forecast rows transactionally, không sửa prediction sau khi phát hành. Chỉ trả run thành công sau persist; idempotency theo request/run ID để retry không nhân bản. Thêm migration tương thích cho lineage/status và ràng buộc/index phù hợp; không sửa migration đã áp dụng.

4. **Attach actuals later and report.** Ingestion actual measurements giữ source/version, cập nhật đối chiếu bằng join theo timestamp + observed/source precedence, không ghi đè forecast. Báo cáo chỉ tính các actual quan sát có sẵn; cùng actual có thể đánh giá các run/origin riêng, nhưng màn hình chọn latest run cần quy tắc tường minh. Sửa correctness cùng slice: daytime mask thống nhất `cos_zenith > 0`, ngưỡng D 11.5% / D1-D2 15%, chọn run cụ thể/latest trước khi join để tránh duplicate `valid_ts`. Thêm kiểm tra report chưa có actual và khoảng ngày rỗng.

5. **Model/data version governance and retraining.** Đăng ký baseline D/D1/D2 vào `model_versions` bằng metadata thực, đánh dấu oracle/simulated và metric protocol; không gán metric 5.31/5.72 như QĐ67. Thêm writer cho dataset/model version, hash/source/date range/features/code commit. Thêm training job chạy cumulative data (ExtraTrees không có `partial_fit`), chronological holdout + daytime mask + CI; output challenger tách biệt, không thay artifact champion. Promotion chỉ sau cùng holdout, ngưỡng phù hợp horizon, so sánh champion và phê duyệt; lưu audit/rollback. Reuse `confidence_analysis.py` khi input/artifacts đầy đủ. Không bắt đầu với MLflow/Prefect nếu chưa deploy được; job/container cùng registry DB là lát cắt tối thiểu, sau đó bổ sung orchestration nếu môi trường sẵn sàng.

6. **Dashboard flows.** Trang Dự báo cho phép chọn nguồn forecast đã cấu hình, tạo run theo D/D1/D2 và hiển thị issued time, model/data version, weather vintage; chart/table hiển thị dự báo ngay, actual là nullable và tự xuất hiện khi ingestion tới. Báo cáo có filter date/type, chỉ tính coverage đã actual hóa, và phân biệt oracle benchmark với operational forecast. MLOps hiển thị versions/stages/metrics/lineage, retrain status, challenger; tránh tuyên bố confidence bands nếu chưa calibration. Giữ UI tiếng Việt và patterns hiện tại.

# Critical Files
- Inference: `platform/tms-inference/main.py`, `features.py`, `forecast_core.py`, `adapters/db.py`, `adapters/champion.py`, `test_forecast_core.py`.
- Forecast persistence/API: `platform/tms-forecast/internal/http/handler.go`, `internal/inference/client.go`, `internal/pg/store.go`.
- Weather and actual ingestion: `platform/tms-ingestion/internal/http/handler.go`, `internal/pg/store.go`.
- Reporting: `platform/tms-reporting/internal/http/handler.go`, `internal/pg/store.go`, `platform/tms-deploy/db/migrations/0002_report_views.sql`.
- Schema/deploy: add `platform/tms-deploy/db/migrations/0003_forecast_lineage.sql`, update `docker-compose.yml`, `docker-stack.yml`, `.env.example` only as needed for provider/feature config.
- Frontend: `platform/tms-web/app/du-bao/page.tsx`, `app/bao-cao/page.tsx`, `app/mo-hinh/page.tsx`, `lib/queries.ts`.
- Science sources to reuse/validate: `solarpower/scripts/train_evaluate.py`, `solarpower/scripts/long_horizon_experiment.py`, `solarpower/scripts/confidence_analysis.py`; research audit `SolarPower/notebooks/single_model/openmeteo_train.ipynb`, `SolarPower/dataset/weather_data_openmeteo/data_historical_pull.py`, `solarpower/result.md`.
- Append required session log to `platform/context.md` after implementation.

# Verification
- Unit tests for feature assembly: history only, selected issued forecast <= origin, latest eligible issue, missing/partial coverage rejected, future actual changes do not alter an already issued forecast, night-zero and 30-minute timestamp behavior.
- Go tests for transactional run + lineage persistence, idempotent retry, actual join returns one row per chosen run/valid timestamp, per-horizon threshold and mask.
- Migration apply/reapply against TimescaleDB; verify existing rows remain and new columns/status defaults are valid.
- API integration with seeded issue-time forecast rows: create D/D1/D2 when no future measurements exist; verify predictions persist with exact model/version/weather vintage; then ingest actuals and verify prior run gets reportable accuracy without prediction mutation.
- Verify no weather forecast path can read future `measurements`; oracle remains explicit benchmark only.
- Build each Go service, run inference self-check/tests with `.venv/bin/python`, run `npm run build`; run Docker Compose/Swarm migration and HTTP/UI interaction on live stack, then health-check all services. Record any unavailable provider credential/runtime limitation rather than claiming live API coverage.
