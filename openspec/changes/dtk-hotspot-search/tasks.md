# Tasks

## 1. Backend DTK Search & Hotspot Gateway

- [x] 1.1 Update `server/hotspot.mjs` and `server/hotspot.d.mts` to resolve DTK base URL / API key (from settings or `http://127.0.0.1:8000` fallback) and implement `runDtkHotspotSearch` supporting `search/posts`, `popular`, and `trending` for `douyin`, `tiktok`, and `bilibili`; verify with `./desktop/bin/node --check server/hotspot.mjs`.
- [x] 1.2 Update `server/app.ts` `/api/hotspot/status` and `/api/hotspot/search` to expose DTK availability and route `source: 'dtk'`, plus `/api/hotspot/import` to ingest a hotspot video URL into project assets; verify with `npm run build:server`.

## 2. Frontend HotspotTab Integration

- [x] 2.1 Update `src/hotspot/HotspotTab.tsx` to add a source selector (`DTK` / `MediaCrawler`), a quick "热榜/热门" fetch action without requiring a keyword, and an "导入素材" button on each item; verify with `npm run build`.
- [x] 2.2 Restart server and verify `GET /api/hotspot/status`, `POST /api/hotspot/search` (with `source: 'dtk'`), and UI rendering in `HotspotTab` without console errors.
