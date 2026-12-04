# Tasks

## 1. Standalone SRT Prompt Helpers

- [x] 1.1 Add `subtitleLlmStandaloneSrtSystemPrompt()` and `subtitleLlmStandaloneUserPrompt(srtBody, note)` in `src/subtitleCard.ts` (starting timestamps at `00:00:00,000`, estimating duration at natural speaking pace ~4–5 CJK chars/sec, honoring duration/style instructions in `note`, and enforcing strict SubRip SRT output), and add assertions covering raw dialogue input, existing SRT + note refinement, and note-only input in `verify-subtitle-card.mjs`; verify by running `node verify-subtitle-card.mjs`.

## 2. Subtitle Card Panel Standalone Flow & Copy

- [x] 2.1 Update `generateSrt()` in `src/SubtitleAssetPanel.tsx` so cards with `linkedShots.length > 0` keep existing shot-linked generation, cards with `linkedShots.length === 0` and non-empty `srtBody` or `promptNote` call `callText` with the standalone prompt helpers and validate via `normalizeSrtFromLlm` + `isValidSubtitleSrt`, and cards with neither linked shots nor text input block with an actionable error (noting missing shots if `sourceShotIds.length > 0`); update `downloadSrt` validation error text, header guidance, and `SRT 正文` placeholder so shot linking is optional; verify with `npm run build` (`tsc --noEmit`, `vite build`, and `build:server`).

## 3. End-to-End Integration Verification

- [x] 3.1 Verify on the running app canvas: (a) on a subtitle card with no linked shots, paste plain dialogue into `SRT 正文`, confirm `下载 SRT 文件` shows the updated missing-timestamp guidance, then click `生成 SRT` and confirm valid SubRip SRT starting from `00:00:00,000` is written back and downloadable; (b) confirm adding a `生成说明` note refines the existing SRT; (c) confirm an empty unlinked card blocks with the guidance error; and (d) confirm a shot-linked subtitle card still generates from linked shot fields as before.
