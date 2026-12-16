# 统一 API 中转计费平台部署与运维手册（Web + 桌面端）

本文档说明如何在线上部署统一 API 中转计费网关（对接 `https://apib.ai/`），以及如何配置 **Web 版** 与 **桌面版** 接入同一套线上账号与动态加价计费系统。

---

## 1. 双端部署架构

- **线上云端平台（Docker Compose）**：
  - 统一承载账号登录、钱包余额、动态加价计费引擎（`price_rules` / `price_audit_logs`）、管理员 Web 费率后台（`#/billing-admin`）与上游 `https://apib.ai/` 中转网关。
  - **密钥隔离原则**：仅线上云端持有 `APIB_API_KEY`（或 `APIMART_API_KEY`），桌面端零存储、零暴露上游密钥。
  - **Web 版**：直接访问线上域名，前后端同域运行，复用同一套账号与计费模块。
- **桌面版（Electron）**：
  - 本地运行项目文件、内置知识库（`node:sqlite`，零外部 Docker 依赖）、Blender 与 `dsh` 宿主。
  - 通过 `SB_BILLING_BASE` 指向线上计费中转地址，所有外部 AI 出口（文本、生图、生视频、配音、视频分析、参考媒体上传、DSH/Bots 群聊推理）统一携带用户 Session 走线上中转计费网关。

---

## 2. 线上环境变量配置

在服务器项目根目录复制模板并编辑 `.env`（权限建议 `chmod 600 .env`）：

```bash
cp deploy/.env.example .env
```

核心必填/推荐配置项如下：

```env
# 1. 应用监听（配合 docker-compose.auth.yml 反代时绑定回环）
APP_BIND_ADDR=127.0.0.1
APP_PORT=5274

# 2. 上游 API 中转密钥（仅线上配置，桌面端严禁配置）
APIB_API_KEY=sk-your-apib-key
# 若使用 APIMart 兼容环境变量，可二选一
# APIMART_API_KEY=

# 3. 计费数据库与管理员账号
BILLING_DB_PATH=/data/projects/billing.sqlite
# 拥有管理员权限的邮箱：可在 Web 端 #/billing-admin 动态配置各模型固定加价/费率加成
BILLING_ADMIN_EMAIL=admin@example.com

# 4. 生产环境安全项（严禁在生产开启模拟入账或测试档位）
BILLING_ALLOW_SIMULATE=0
BILLING_TEST_PACK=0

# 5. 注册/验证邮件（桌面端与 Web 端注册必须配置真实 SMTP）
BILLING_EMAIL_DRIVER=smtp
BILLING_SMTP_HOST=smtp.example.com
BILLING_SMTP_PORT=465
BILLING_SMTP_SECURE=1
BILLING_SMTP_USER=no-reply@example.com
BILLING_SMTP_PASS=your-smtp-password
BILLING_EMAIL_FROM=短剧创作台 <no-reply@example.com>

# 6. 虎皮椒支付（在线充值回调）
XUNHUPAY_APPID=
XUNHUPAY_SECRET=
XUNHUPAY_GATEWAY=https://api.xunhupay.com
XUNHUPAY_NOTIFY_URL=https://your-domain.com/api/billing/xunhupay/notify
```

> **增量更新远端 `.env`**：可使用仓库内置的 `deploy/merge-env.sh`，避免覆盖已有密钥：
> ```bash
> printf 'BILLING_ADMIN_EMAIL=admin@example.com\nAPIB_API_KEY=sk-xxx\n' | bash deploy/merge-env.sh /opt/storyboard/.env
> ```

---

## 3. 线上启动与运维命令（Docker Compose）

### 3.1 准备公网反代证书与口令（使用 `docker-compose.auth.yml` 时）

确保宿主机已放置以下非入库文件：
- `deploy/ssl/`：HTTPS 证书与私钥
- `deploy/proxy/.htpasswd`：Nginx 基础认证文件（如需）

### 3.2 启动 / 重建线上服务

```bash
# 公网入口模式（app + nginx 反向代理）
docker compose -f docker-compose.yml -f docker-compose.auth.yml up -d --build app proxy

# 仅启动应用本体（前侧已有独立 Nginx / Cloudflare Tunnel 等反代时）
docker compose up -d --build app
```

### 3.3 健康检查与日志排查

```bash
# 查看容器状态
docker compose -f docker-compose.yml -f docker-compose.auth.yml ps

# 健康检查（容器内默认监听 5273，宿主机映射为 APP_PORT）
curl -fsS http://127.0.0.1:${APP_PORT:-5274}/api/health

# 查看应用实时日志
docker compose logs -f --tail=200 app
```

### 3.4 管理员费率后台初始化与热生效

1. 使用 `.env` 中 `BILLING_ADMIN_EMAIL` 对应的邮箱在 Web 端注册并完成邮箱验证登录。
2. 登录后在 Web 端顶栏进入 **`#/billing-admin`（费率管理后台）**：
   - 支持按能力类型（文本 / 图像 / 视频 / 语音）为各模型独立设置上游成本价与加价模式：
     - `fixed_add`：按次固定加价（如生图三方价 + `¥0.10`/张）
     - `rate_add`：按用量费率加成（如文本三方费率 + `0.1` 费率）
     - `hybrid`：混合加价
   - 保存后**免重启热生效**，并自动写入 `price_audit_logs` 审计表。
3. **数据备份**：计费 SQLite 文件位于宿主机 `./data/projects/billing.sqlite`（容器内 `/data/projects/billing.sqlite`），建议每日定时备份（使用 `sqlite3 billing.sqlite ".backup 'billing-YYYYMMDD.sqlite'"` 避免 WAL 热备损坏）。

---

## 4. 桌面端接入线上中转计费网关

桌面端通过环境变量 `SB_BILLING_BASE` 指定线上中转计费网关地址，且**禁止**在桌面端环境或打包产物中注入 `APIB_API_KEY` / `APIMART_API_KEY`。

### 4.1 本地开发模式对接线上计费

```bash
# 确保未设置上游密钥，仅指向线上计费网关
unset APIB_API_KEY APIMART_API_KEY
SB_BILLING_BASE=https://your-domain.com npm run desktop:dev
```

### 4.2 桌面端打包分发

```bash
unset APIB_API_KEY APIMART_API_KEY
SB_BILLING_BASE=https://your-domain.com npm run desktop:dmg
```

### 4.3 桌面端接入验收清单

1. 桌面端启动后，顶栏余额徽标显示「登录云端账号」，登录后实时同步线上钱包余额。
2. 发起文本、生图、生视频、配音及 Bots 群聊请求时，请求经本地 `remote-billing.mjs` 携带用户 Session 转发至 `SB_BILLING_BASE`，线上按管理员配置的加价规则扣费并记账。
3. 桌面端不展示 `#/billing-admin` 管理员费率配置入口（仅 Web 端管理员可见）。
