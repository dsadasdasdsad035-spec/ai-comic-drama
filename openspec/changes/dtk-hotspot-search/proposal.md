# Proposal

## Why

当前「热点发现」模块（`HotspotTab`）仅接入了 `MediaCrawler`，在未提供平台 Cookie 时会因等待扫码而超时；而本机已运行的 DTK 服务（`http://127.0.0.1:8000`）原生提供免扫码的 `trending`（热搜榜）、`popular`（热门视频）与 `search/posts`（关键词搜索）接口，接入 DTK 搜索能力可大幅提升抖音、TikTok、B站热点的可用性与响应速度。

## What Changes

- 在后端热点模块（`server/hotspot.mjs`）新增 DTK 搜索与热榜适配器，调用本机或已配置的 DTK 服务（`/api/v1/{platform}/search/posts`、`/api/v1/{platform}/popular`、`/api/v1/{platform}/trending`）。
- 在 `server/app.ts` 扩展 `/api/hotspot/status` 与 `/api/hotspot/search`，支持选择数据源（`dtk` 或 `mediacrawler`），并支持将命中的视频一键通过现有 `ingest` 链路导入项目素材库。
- 在前端 `src/hotspot/HotspotTab.tsx` 增加数据源切换（DTK / MediaCrawler）、热榜直出按钮与一键导入项目视频库按钮。

## Capabilities

### New Capabilities
- `hotspot-dtk-search`: 通过 DTK 服务接口按平台检索热门视频、热搜榜单与关键词帖子，并支持一键导入项目素材库。

### Modified Capabilities

## Impact

- 后端：`server/hotspot.mjs`、`server/hotspot.d.mts`、`server/app.ts`（及 `server-build/app.mjs`）
- 前端：`src/hotspot/HotspotTab.tsx`
- 外部依赖：本机或配置好的 DTK 服务（`http://127.0.0.1:8000`）
