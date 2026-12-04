# Design

## Context

See `proposal.md` for motivation. Currently `src/SubtitleAssetPanel.tsx` blocks `generateSrt()` on line 76 whenever `linkedShots.length === 0`, even if `srtBody` or `promptNote` already has content. `src/subtitleCard.ts` only provides `subtitleLlmUserPrompt(shots, field, note)` which assumes shot timing windows.

## Goals / Non-Goals

**Goals:**
- Allow `SubtitleAssetPanel` to run `callText` in standalone mode (no linked shots) using `srtBody` and `promptNote` as input.
- Keep the single-textarea UX (Option A) so existing card layout, persistence (`srtBody`), and downstream timed-voice pairing (`parseSrtBlocks(srtBody)`) stay unchanged.
- Keep shot-linked generation behavior identical when `linkedShots.length > 0`.

**Non-Goals:**
- Splitting the panel into separate draft and preview textareas.
- Adding a dedicated duration number input field (users can specify target duration in `promptNote`; default relies on natural speaking pace ~4-5 CJK chars/sec).
- Changing how timed-voice cards consume `srtBody`.

## Decisions

- **Branch inside `generateSrt` on `linkedShots.length > 0`**:
  - When `linkedShots.length > 0`: use `subtitleLlmSrtSystemPrompt()` + `subtitleLlmUserPrompt(linkedShots, promptSource, promptNote)`.
  - When `linkedShots.length === 0` and `(srtBody.trim() || promptNote.trim())`: use `subtitleLlmStandaloneSrtSystemPrompt()` + `subtitleLlmStandaloneUserPrompt(srtBody, promptNote)`.
  - When `linkedShots.length === 0` and both `srtBody.trim()` and `promptNote.trim()` are empty: show a clear error guiding the user to either enter text or link shots (and if `sourceShotIds.length > 0`, still note that previously linked shots are missing from the canvas).
  - *Alternative*: Always merge `srtBody` into shot-linked prompts. Rejected to avoid unintentionally feeding stale generated SRT back into a fresh shot-linked regeneration.

## Risks / Trade-offs

- [LLM generates invalid timestamps in standalone mode without shot duration bounds] → Existing `normalizeSrtFromLlm` + `isValidSubtitleSrt` gate remains in place and rejects invalid output with a retry message without overwriting `srtBody`.
