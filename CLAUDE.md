# CLAUDE — Thác Mơ Solar Forecasting Platform

> Đọc `platform/context.md` + `DESIGN_PLAN.md` + `IMPLEMENTATION_PLAN.md` trước khi làm việc.
> File này là project-level instructions được Claude Code tự động nạp mỗi phiên.

## Quy tắc Skills (BẮT BUỘC)

Mọi task chạm tới `platform/` **PHẢI** nạp skill tương ứng qua `Skill` tool **trước khi** đọc/sửa code.
Không tự suy đoán — skill là source of truth.

| Domain / Đường dẫn | Skill | Khi nào nạp |
|---|---|---|
| `platform/tms-web/**`, `*.tsx`, `*.ts` (FE) | `vercel-react-best-practices` | Mọi thay đổi React/Next.js |
| `platform/tms-web/**` component phức tạp, props phình | `vercel-composition-patterns` | Refactor component, boolean props, compound components |
| `platform/tms-web/**` giao diện mới / redesign | `frontend-design` | Tạo/sửa UI, chọn typography/màu/layout |
| `platform/tms-web/**` review a11y/UX | `web-design-guidelines` | Review UI, check accessibility |
| `platform/tms-deploy/db/**`, `*.sql`, migrations, queries, RLS, pgvector, TimescaleDB | `supabase-postgres-best-practices` | Mọi thay đổi DB/schema/migration/query/index |
| `platform/tms-platform/go-kernel/bus/**`, NATS subjects | `redis-core` / `redis-connections` | Tham chiếu pattern messaging/connection (adapt NATS) |
| Chưa rõ skill nào phù hợp | `find-skills` | Tìm skill bổ sung |

> Nếu task chạm nhiều domain → nạp **nhiều skill** (gọi `Skill` nhiều lần).

## Quy tắc Docs theo phiên

- **Mỗi phiên** làm việc với `platform/` phải cập nhật `platform/context.md`:
  - Thêm section `## Phiên YYYY-MM-DD — <tóm tắt>` ở cuối file, ghi: mục tiêu phiên, skills đã nạp, files đổi, lệnh verify đã chạy + kết quả.
- `CLAUDE.md` này là cấu hình bền vững (không ghi log phiên vào đây).
- `platform/context.md` là log tích lũy theo phiên — không xóa log cũ, chỉ append/sửa phần mới nhất.

## Quy tắc chung platform

- Go env: `go env -w GOINSECURE='*' GOSUMDB=off GOPROXY=direct`
- Python: dùng `.venv/bin/python`, không dùng `python3` hệ thống.
- Verify tối thiểu mỗi phiên: `go build ./...` từng service + `npm run build` cho web + `python -c "from main import _run_predict"` cho inference.
- Commit: kết thúc message bằng `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`
- PR: kết thúc description bằng `🤖 Generated with [Claude Code](https://claude.com/claude-code)`
