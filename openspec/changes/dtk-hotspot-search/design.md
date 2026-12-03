# Design

## Context

See `proposal.md` for motivation. Currently `server/hotspot.mjs` only invokes `vendor/MediaCrawler`, while `server/ingest.mjs` already contains `dtkBaseCandidates()` and DTK configuration reading (`settings.ingest.dtk`). On this machine, a local DTK Docker service is running at `http://127.0.0.1:8000` exposing `/api/v1/{platform}/search/posts`, `/api/v1/{platform}/popular`, and `/api/v1/{platform}/trending`.

## Goals / Non-Goals

**Goals:**
- Integrate DTK keyword search, popular list, and trending list into `/api/hotspot/status` and `/api/hotspot/search`.
- Reuse DTK base URL / API Key resolution from `settings.ingest.dtk` (with fallback to `http://127.0.0.1:8000` probe when enabled).
- Add source switching (`DTK` vs `MediaCrawler`) and one-click import into project assets in `src/hotspot/HotspotTab.tsx`.

**Non-Goals:**
- Replacing `MediaCrawler` for Xiaohongshu / Weibo / Zhihu / Kuaishou / Tieba (DTK only covers Douyin, TikTok, and Bilibili).
- Modifying the external DTK Docker container itself.

## Decisions

- **Reuse `server/hotspot.mjs` as the unified hotspot gateway**: Instead of adding a separate `/api/dtk/*` route tree, add a `source: 'dtk' | 'mediacrawler'` parameter to `POST /api/hotspot/search` and expose DTK availability in `GET /api/hotspot/status`.
  - *Alternative*: Calling DTK directly from the browser. Rejected because DTK API keys and `host.docker.internal` / `127.0.0.1` candidate resolution live on the Node server.
- **Reuse existing `ingest` pipeline for video import**: When importing a hotspot item, invoke `ingestMedia` (DTK adapter or direct download) into the active project's `assets/`.

## Risks / Trade-offs

- [DTK API Key lacks search scope or is unset] → Surface clear HTTP status / error message from DTK (`401`/`403`) in the UI banner so the user knows to check the key scopes in DTK console.
- [Douyin CDN SNI blocking on local network] → Handled by existing `server/ingest.mjs` candidate fallback and error classification.
