# CD: tự triển khai lên server sau khi CI xanh

Luồng: push vào `main` → `platform-ci` (Go, Python, web, migration, build 7 image tag theo commit, push GHCR)
→ job `deploy` gọi `platform-cd` → SSH vào server bằng **deploy key riêng** → `scripts/cd-deploy.sh`:

1. kéo trước mọi image `ghcr.io/<owner>/tms-<svc>:<12 ký tự commit>`; thiếu image nào thì dừng, chưa chạm service nào;
2. cập nhật lần lượt từng service Swarm (`trainer` đi cùng `inference`); service không khởi động được thì Swarm tự quay lại image cũ;
3. kiểm tra sức khoẻ: `/health` của gateway, ingestion, forecast, reporting, inference, simulator + `/api/v1/site`, mọi task `Running`;
   lỗi → **rollback mọi service vừa cập nhật** về image trước đó, job đỏ;
4. từ GitHub kiểm tra lại gateway công khai `:8080`.

Chỉ cập nhật service có mã thay đổi so với commit đang chạy trên server. Nếu giữa hai commit có
đổi `db/migrations/` hoặc `docker-stack.yml` thì CD tự động **dừng** (đổi schema / cấu hình stack vẫn làm tay:
`make migrate`, `make server-deploy`), rồi chạy lại `platform-cd` bằng tay với `force`.
Web vẫn ở Vercel (`make web-deploy`). Mỗi lần chạy được ghi vào `/var/lib/tms-cd/deployments.log` trên server.

CD **tắt** cho đến khi biến `CD_ENABLED` = `true`.

## Cài đặt một lần

### 1. Tạo deploy key trên máy của bạn (không đặt passphrase, chỉ dùng cho GitHub Actions)

```bash
ssh-keygen -t ed25519 -N "" -C "github-actions-deploy@tms" -f ~/.ssh/tms_deploy
```

### 2. Cho server nhận key đó

```bash
ssh-copy-id -i ~/.ssh/tms_deploy.pub root@160.191.242.57
```

Khuyến nghị: trên server mở `/root/.ssh/authorized_keys`, thêm `restrict ` vào đầu dòng của key này
(`restrict ssh-ed25519 AAAA... github-actions-deploy@tms`) — key vẫn chạy được lệnh nhưng không mở được
port forwarding / agent / pty.

Thử: `ssh -i ~/.ssh/tms_deploy root@160.191.242.57 docker service ls`

### 3. Lấy host key của server (để GitHub không bị giả mạo server)

```bash
ssh-keyscan -t ed25519 160.191.242.57 > /tmp/tms_known_hosts
ssh-keygen -lf /tmp/tms_known_hosts                       # vân tay nhìn từ máy bạn
ssh root@160.191.242.57 ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub   # phải trùng
```

### 4. Token chỉ-đọc GHCR cho server kéo image

GitHub → Settings → Developer settings → Personal access tokens (classic) → Generate new token (classic):
chỉ tick **`read:packages`**, đặt hạn (vd 90 ngày).
Link nhanh: https://github.com/settings/tokens/new?scopes=read:packages&description=tms-ghcr-pull

### 5. Thêm secrets vào repo

Repo → Settings → Secrets and variables → Actions → **New repository secret**
(https://github.com/baong7724/bachelor_final_project/settings/secrets/actions):

| Secret | Giá trị |
|---|---|
| `DEPLOY_HOST` | `160.191.242.57` |
| `DEPLOY_SSH_KEY` | toàn bộ nội dung `~/.ssh/tms_deploy` (khoá **riêng**, gồm cả dòng BEGIN/END) |
| `DEPLOY_KNOWN_HOSTS` | nội dung `/tmp/tms_known_hosts` |
| `GHCR_PULL_TOKEN` | token ở bước 4 |
| `DEPLOY_USER` | (tuỳ chọn) mặc định `root` |

### 6. Bật CD

Tab **Variables** cùng trang → New repository variable: `CD_ENABLED` = `true`.

Tuỳ chọn — duyệt tay trước mỗi lần deploy (continuous delivery thay vì deployment):
Settings → Environments → `production` (tạo sau lần chạy đầu) → Required reviewers → chọn bạn.

### 7. Lần deploy đầu tiên (nên làm khi đang theo dõi)

Actions → **platform-cd** → Run workflow (để trống `sha`). Server hiện chạy image tự build `tms/*:latest`
nên lần đầu cập nhật đủ 6 service lên image CI của commit mới nhất trên `main`. Lần sau chỉ service đổi mã.

## Vận hành

- **Rollback về commit cũ:** Actions → platform-cd → Run workflow, `sha` = commit cũ, `services` = service cần lùi (hoặc để trống).
- **Trên server bằng tay:** `bash cd-deploy.sh ghcr.io/baong7724 <tag> gateway reporting` (cần `docker login ghcr.io` trước).
- `make server-deploy` vẫn dùng được (build trên server, chạy `tms/*:latest`); lần CD kế tiếp sẽ đưa các service về image CI.
- Tắt CD: xoá hoặc đổi `CD_ENABLED`.
