# Design

## Context

See `proposal.md` for motivation. Backend `server/voice-timeline.mjs` (`normalizeCuePerformance`) and `server/app.ts` (`synthesize()`) already accept and forward `performance.emphasis` (trimmed, max 60 chars). Only the frontend emotion director (`src/timedVoiceEmotion.ts`), audio card panel (`src/AudioAssetPanel.tsx`), and `src/App.tsx` / `src/data.ts` need to be extended.

## Goals / Non-Goals

**Goals:**
- Upgrade `directorNote` input in `AudioAssetPanel.tsx` from single-line `<input>` to multi-line `<textarea>` so users can paste multi-line `[台词与情绪指令]` scripts directly.
- Extend `CueVoicePerformance` with optional `emphasis?: string` (trimmed, max 60 chars), extracted by the AI emotion director and editable per cue.
- Ensure `hasNonDefaultCuePerformance()` and `App.tsx`'s `hasPerf` check treat non-empty `emphasis` as an active override.

**Non-Goals:**
- Automatically scraping upstream shot nodes' `video_prompt` (deferred to a separate change if needed).
- Changing backend TTS adapter mapping or adding new routes.

## Decisions

- **Reuse existing `performance.emphasis` field (max 60 chars)**:
  - Matches `server/voice-timeline.mjs` line 45 (`String(raw.emphasis ?? '').trim().slice(0, 60)`) and `server/app.ts`'s `synthesize()` without any backend schema change.
  - *Alternative*: Add a new `toneInstruction` field. Rejected to avoid duplicating `emphasis`.
- **Keep `emphasis` as a compact optional input inside each cue row**:
  - Displayed right below the 4 enum selects with placeholder `语气/重音说明（可选）`, so users immediately see what the AI extracted and can tweak it inline.

## Risks / Trade-offs

- [Enum-only TTS providers (e.g. MiniMax / Volc) ignore `emphasis`] → The AI director still outputs structured `emotion`/`intensity`/`pace`/`volume` alongside `emphasis`, so enum-only providers perform the macro emotion/pace/volume while instruction-capable providers also use `emphasis`.
