# Spec Delta

## Purpose

Enables searching trending topics, popular posts, and keyword-matched videos across Douyin, TikTok, and Bilibili via a configured DTK service, and importing selected videos into the active project's media assets.

## ADDED Requirements

### Requirement: Search and browse hotspots via DTK
The system SHALL support querying DTK endpoints (`/api/v1/{platform}/search/posts`, `/api/v1/{platform}/popular`, and `/api/v1/{platform}/trending`) for `douyin`, `tiktok`, and `bilibili` when a DTK base URL is configured.

#### Scenario: Keyword search via DTK
- **WHEN** user selects DTK as the hotspot source, picks a supported platform, enters a keyword, and triggers search
- **THEN** system queries DTK `/api/v1/{platform}/search/posts` and returns normalized hotspot items with title, author, engagement metrics, and share URL

#### Scenario: Fetch trending or popular posts without keyword
- **WHEN** user triggers trending or popular fetch on DTK without entering a keyword
- **THEN** system queries DTK `/api/v1/{platform}/trending` or `/api/v1/{platform}/popular` and displays the ranked list

#### Scenario: DTK service unreachable or unconfigured
- **WHEN** DTK base URL is missing or the DTK service does not respond
- **THEN** system returns a structured error message explaining that DTK is unconfigured or unreachable without crashing the UI

### Requirement: Import DTK hotspot video into project assets
The system SHALL allow importing a selected DTK hotspot video URL into the active project's media assets.

#### Scenario: Successful import of hotspot video
- **WHEN** user clicks "导入素材" on a hotspot item while a project is open
- **THEN** system ingests the item's share URL into the active project's `assets/` directory and notifies the user upon completion
